// Applies one workflow action to a ticket: checks it is allowed for this person now, records the
// event with old and new values and the reason, keeps the SLA clocks in step, and saves.
import mongoose from 'mongoose';
import { HttpError } from '../http.js';
import { Category, Department, Employee, MAX_MESSAGE_LENGTH, RoutingExample } from '../models.js';
import { PRIORITIES } from '../routing/engine.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf } from '../routing/owner.js';
import { slaPolicy } from '../sla/policy.js';
import {
  markResponded,
  pauseClock,
  recomputeDue,
  resumeClock,
  slaContext,
  startClock,
} from '../sla/service.js';
import { sameId } from './access.js';
import { ACTIONS, allowedActions, TEXT_REQUIRED } from './workflow.js';

function readText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Text must be text');
  const text = value.trim();
  if (text.length > MAX_MESSAGE_LENGTH)
    throw new HttpError(400, `Text must be at most ${MAX_MESSAGE_LENGTH} characters`);
  return text;
}

/** Active staff a ticket can be delegated to: the department's employees and its HoDs. */
export async function eligibleAssignees(ticket) {
  if (!ticket.department) return [];
  const department = await Department.findById(ticket.department).select('hod backupHod').lean();
  return Employee.find({
    active: true,
    $or: [
      { department: ticket.department },
      { _id: { $in: [department?.hod, department?.backupHod].filter(Boolean) } },
    ],
  })
    .select('employeeId name designation')
    .sort({ name: 1 })
    .lean();
}

/** A department that can take tickets now, with its owner. */
async function receivingDepartment(id) {
  const department = mongoose.isValidObjectId(id)
    ? await Department.findById(id).populate(DEPARTMENT_OWNER_POPULATE)
    : null;
  const owner = ownerOf(department);
  if (!owner)
    throw new HttpError(400, 'Choose an active department with an active HoD or backup HoD');
  return { department, owner };
}

/** Records a human routing decision in the routing test corpus (never for restricted tickets). */
export async function recordRoutingExample(ticket, { department, category, source, note, actor }) {
  if (ticket.restricted) return;
  await RoutingExample.updateOne(
    { ticket: ticket._id },
    {
      $set: {
        text: ticket.description,
        department,
        category: category ?? null,
        source,
        note: note ?? null,
        addedBy: actor,
        active: true,
      },
    },
    { upsert: true },
  );
}

/**
 * @param {{ ticket: import('mongoose').Document, relation: object, actor: object,
 *   input: { action: string, text?: string, assigneeId?: string|null, priority?: string,
 *   departmentId?: string, categoryId?: string, rating?: number }, now?: Date }} args
 */
export async function applyAction({ ticket, relation, actor, input, now = new Date() }) {
  const policy = await slaPolicy();
  const action = input?.action;
  if (!ACTIONS.includes(action)) throw new HttpError(400, 'Unknown action');
  const allowed = allowedActions(ticket, relation, {
    now,
    reopenWindowDays: policy.reopenWindowDays,
  });
  if (!allowed.includes(action)) throw new HttpError(403, 'This action is not allowed now');
  const text = readText(input.text);
  if (TEXT_REQUIRED[action] && text.length < 2)
    throw new HttpError(400, `${TEXT_REQUIRED[action]} is required`);

  let context;
  const sla = async () => (context ??= await slaContext(ticket, policy));
  const by = actor._id;
  const event = (fields) => ticket.events.push({ at: now, by, ...fields });
  const message = (kind, internal = false) =>
    ticket.messages.push({ at: now, by, kind, body: text, internal });
  const moveTo = (status) => {
    const from = ticket.status;
    ticket.status = status;
    return { from, to: status };
  };

  switch (action) {
    case 'START':
      event({ action: 'IN_PROGRESS', ...moveTo('IN_PROGRESS') });
      markResponded(ticket, now);
      break;

    case 'ASSIGN': {
      const id = input.assigneeId || null;
      let assignee = null;
      if (id) {
        assignee = (await eligibleAssignees(ticket)).find((e) => sameId(e._id, id));
        if (!assignee)
          throw new HttpError(400, "Choose an active member of the department's staff");
      }
      if (sameId(ticket.assignee, assignee?._id) || (!ticket.assignee && !assignee))
        throw new HttpError(409, 'No change');
      event({
        action: 'ASSIGNEE_CHANGED',
        from: ticket.assignee ? String(ticket.assignee) : undefined,
        to: assignee ? String(assignee._id) : undefined,
        note: assignee ? `Assigned to ${assignee.name}` : 'Delegation removed',
        internal: true,
      });
      ticket.assignee = assignee?._id ?? undefined;
      break;
    }

    case 'NOTE':
      message('NOTE', true);
      break;

    case 'REPLY':
      message('REPLY');
      markResponded(ticket, now);
      break;

    case 'REQUEST_INFO':
      message('INFO_REQUEST');
      event({ action: 'INFO_REQUESTED', ...moveTo('INFO_REQUESTED') });
      markResponded(ticket, now);
      pauseClock(ticket, now);
      break;

    case 'ADD_INFO':
      message('INFO');
      if (ticket.status === 'INFO_REQUESTED') {
        event({ action: 'INFO_PROVIDED', ...moveTo('IN_PROGRESS') });
        resumeClock(ticket, await sla(), now);
      }
      break;

    case 'RESOLVE':
      message('RESOLUTION');
      ticket.resolution = { summary: text, by, at: now };
      ticket.resolvedAt = now;
      event({ action: 'RESOLVED', ...moveTo('RESOLVED') });
      markResponded(ticket, now);
      pauseClock(ticket, now);
      break;

    case 'CONFIRM': {
      const rating = input.rating ?? null;
      if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5))
        throw new HttpError(400, 'The rating must be a whole number from 1 to 5');
      if (rating !== null || text)
        ticket.feedback = { rating: rating ?? undefined, comment: text || undefined, at: now };
      ticket.closedAt = now;
      event({ action: 'CLOSED', note: text || undefined, ...moveTo('CLOSED') });
      break;
    }

    case 'REOPEN': {
      let next = 'IN_PROGRESS';
      if (ticket.status === 'CLOSED') {
        // Back to the same owner if they still own the department's work; otherwise to the
        // department's current owner, or to triage if it has none.
        const department = ticket.department
          ? await Department.findById(ticket.department).populate(DEPARTMENT_OWNER_POPULATE)
          : null;
        const owner = ownerOf(department);
        const holder =
          department && [department.hod, department.backupHod].find((h) => sameId(h, ticket.hod));
        if (!holder?.active) ticket.hod = owner ?? undefined;
        next = ticket.hod ? 'ASSIGNED' : 'TRIAGE';
        if (!ticket.hod) ticket.department = undefined;
      }
      ticket.reopenCount = (ticket.reopenCount ?? 0) + 1;
      ticket.closedAt = undefined;
      ticket.resolution = undefined;
      event({ action: 'REOPENED', note: text, ...moveTo(next) });
      if (next !== 'TRIAGE') resumeClock(ticket, await sla(), now);
      break;
    }

    case 'PRIORITY': {
      const priority = input.priority;
      if (!PRIORITIES.includes(priority)) throw new HttpError(400, 'Unknown priority');
      if (priority === ticket.priority) throw new HttpError(409, 'No change');
      event({
        action: 'PRIORITY_CHANGED',
        from: ticket.priority,
        to: priority,
        note: text,
        internal: true,
      });
      ticket.priority = priority;
      recomputeDue(ticket, await sla());
      break;
    }

    case 'TRANSFER_REQUEST': {
      const { department } = await receivingDepartment(input.departmentId);
      if (sameId(department._id, ticket.department))
        throw new HttpError(400, 'The ticket is already with that department');
      const from = await Department.findById(ticket.department).select('name').lean();
      ticket.transfer = {
        status: 'PENDING',
        fromDepartment: ticket.department,
        toDepartment: department._id,
        reason: text,
        requestedBy: by,
        requestedAt: now,
      };
      event({
        action: 'TRANSFER_REQUESTED',
        from: from?.name,
        to: department.name,
        note: text,
        internal: true,
      });
      break;
    }

    case 'TRANSFER_WITHDRAW':
      ticket.set('transfer.status', 'WITHDRAWN');
      ticket.set('transfer.decidedBy', by);
      ticket.set('transfer.decidedAt', now);
      event({ action: 'TRANSFER_WITHDRAWN', note: text || undefined, internal: true });
      break;

    case 'TRANSFER_DECLINE':
      ticket.set('transfer.status', 'DECLINED');
      ticket.set('transfer.decidedBy', by);
      ticket.set('transfer.decidedAt', now);
      ticket.set('transfer.decisionNote', text);
      event({ action: 'TRANSFER_DECLINED', note: text, internal: true });
      break;

    case 'TRANSFER_ACCEPT': {
      const { department, owner } = await receivingDepartment(ticket.transfer.toDepartment);
      let category = null;
      if (input.categoryId) {
        category = mongoose.isValidObjectId(input.categoryId)
          ? await Category.findOne({
              _id: input.categoryId,
              active: true,
              department: department._id,
            })
          : null;
        if (!category) throw new HttpError(400, 'Choose an active category of that department');
      }
      const from = await Department.findById(ticket.department).select('name').lean();
      if (ticket.sla?.pausedAt) resumeClock(ticket, await sla(), now);
      event({
        action: 'TRANSFER_ACCEPTED',
        from: ticket.hod ? String(ticket.hod) : undefined,
        to: String(owner),
        note: `${from?.name ?? '—'} → ${department.name}. ${ticket.transfer.reason}`,
        privateNote: true,
      });
      ticket.department = department._id;
      ticket.hod = owner;
      ticket.assignee = undefined;
      ticket.category = category?._id ?? undefined;
      if (category) ticket.restricted = category.restricted;
      ticket.set('transfer.status', 'ACCEPTED');
      ticket.set('transfer.decidedBy', by);
      ticket.set('transfer.decidedAt', now);
      ticket.set('transfer.decisionNote', text || undefined);
      ticket.status = 'ASSIGNED';
      if (ticket.routing === 'AUTO') ticket.set('routingDetail.overridden', true);
      context = undefined; // the new department's hours and category apply
      recomputeDue(ticket, await sla());
      await recordRoutingExample(ticket, {
        department: department._id,
        category: category?._id,
        source: 'TRANSFER',
        note: ticket.transfer.reason,
        actor: by,
      });
      break;
    }

    case 'CANCEL':
      ticket.closedAt = now;
      if (ticket.transfer?.status === 'PENDING') ticket.set('transfer.status', 'WITHDRAWN');
      event({ action: 'CANCELLED', note: text, ...moveTo('CANCELLED') });
      break;

    default:
      throw new HttpError(400, 'Unknown action');
  }

  await ticket.save();
  return ticket;
}

/** Starts the SLA clocks when a ticket first reaches a department (submit or triage). */
export async function onAssigned(ticket, now = new Date()) {
  startClock(ticket, await slaContext(ticket), now);
}
