import { pipeline } from 'node:stream/promises';
import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { recordAudit } from '../audit.js';
import {
  Category,
  CLOSED_TICKET_STATUSES,
  Department,
  MAX_REQUESTER_ATTACHMENTS,
  MAX_TICKET_ATTACHMENTS,
  OPEN_TICKET_STATUSES,
  Ticket,
  TICKET_STATUSES,
  TranscriptionLog,
  TICKET_SERVICE_STOPPED,
  TICKET_STARTED_WHEN,
} from '../models.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { privacyFlags } from '../privacy.js';
import { emergencySettings } from '../routing/emergency.js';
import { isStaffed, staffedDepartments } from '../routing/staff.js';
import {
  employeePriority,
  employeeRouting,
  failedRouting,
  intakeDepartments,
  routeTicket,
  routingSettings,
  suggestForText,
} from '../routing/service.js';
import { askSummary } from '../routing/summary.js';
import { PRIORITIES } from '../routing/engine.js';
import { overdueFilter, resumeClock, slaContext, slaView, startClock } from '../sla/service.js';
import { linkRecordings, openRecording } from '../speech/recordings.js';
import { usableTranscriptions } from '../speech/service.js';
import { queueFilter, relationTo, sameId, visibleTicket, workAccess } from '../tickets/access.js';
import { applyAction, recordRoutingExample } from '../tickets/actions.js';
import { RESTRICTED_TEXT, ticketDetail } from '../tickets/detail.js';
import { nextTicketNumber } from '../tickets/numbers.js';

const LIST_FIELDS =
  'number description languageCode location status routing serviceStopped priority category department requester restricted createdAt updatedAt';
// Staff also see clocks, delegation, transfers and why a ticket waits in triage.
const QUEUE_FIELDS = `${LIST_FIELDS} routingDetail.reason assignee sla transfer.status transfer.toDepartment`;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
// One report may go to this many departments: a ticket each, linked to one another.
const MAX_DEPARTMENTS_PER_REPORT = 3;
// A 2-minute recording is sent as five pieces.
const MAX_VOICE_RECORDINGS = 30;
const WORKING = ['ASSIGNED', 'IN_PROGRESS', 'INFO_REQUESTED'];
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** The work-queue views: what each filter means. */
export const QUEUE_VIEWS = {
  // Waiting for someone on the department's staff to pick it up.
  unpicked: () => ({ assignee: { $exists: false }, status: { $in: WORKING } }),
  // Picked up by (or given to) the person looking.
  mine: (now, employee) => ({ assignee: employee._id, status: { $in: WORKING } }),
  new: () => ({ status: 'ASSIGNED' }),
  overdue: (now) => overdueFilter(now),
  in_progress: () => ({ status: 'IN_PROGRESS' }),
  waiting: () => ({ status: 'INFO_REQUESTED' }),
  resolved: () => ({ status: 'RESOLVED' }),
  team: () => ({ assignee: { $exists: true }, status: { $in: WORKING } }),
  transfers: () => ({ 'transfer.status': 'PENDING' }),
  escalated: () => ({ 'sla.escalationLevel': { $gte: 1 }, status: { $in: OPEN_TICKET_STATUSES } }),
  triage: () => ({ status: 'TRIAGE' }),
  open: () => ({ status: { $in: ['TRIAGE', ...OPEN_TICKET_STATUSES] } }),
  closed: () => ({ status: { $in: CLOSED_TICKET_STATUSES } }),
  all: () => ({}),
};

// The type is decided from the file's first bytes, never from the name or the browser's claim.
const ATTACHMENT_SIGNATURES = [
  { type: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    type: 'image/png',
    test: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    type: 'image/webp',
    test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  },
  { type: 'application/pdf', test: (b) => b.toString('latin1', 0, 5) === '%PDF-' },
];
export const detectAttachmentType = (buffer) =>
  ATTACHMENT_SIGNATURES.find((signature) => signature.test(buffer))?.type ?? null;

/** Keeps a readable file name without paths, control characters or quotes. */
export function safeFileName(name, type) {
  const base = String(name || '')
    .split(/[\\/]/)
    .pop()
    .replace(/[\p{Cc}"]/gu, '')
    .trim()
    .slice(-100);
  return base || `attachment.${type.split('/')[1]}`;
}

const attachmentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 5 },
});
const attachmentBucket = () =>
  new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'attachments' });

function optionalChoice(value, choices, name) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!choices.includes(value)) throw new HttpError(400, `${name} is not one of the choices`);
  return value;
}

/** { transcriptionIds, editedPercent } sent with a ticket whose text came from recordings. */
function readVoice(value) {
  if (value === undefined || value === null) return { ids: [] };
  const ids = value.transcriptionIds ?? [];
  if (
    !Array.isArray(ids) ||
    ids.length > MAX_VOICE_RECORDINGS ||
    !ids.every((id) => mongoose.isValidObjectId(id))
  )
    throw new HttpError(400, 'voice.transcriptionIds must be a short list of ids');
  const edited = value.editedPercent;
  if (edited !== undefined && !(typeof edited === 'number' && edited >= 0 && edited <= 100))
    throw new HttpError(400, 'voice.editedPercent must be between 0 and 100');
  return { ids: ids.map(String), editedPercent: edited };
}

function optionalText(value, max, name) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `${name} must be at most ${max} characters`);
  return trimmed || undefined;
}

async function detailFor(ticket, employee) {
  const { members } = await workAccess(employee);
  return ticketDetail(ticket, relationTo(ticket, employee, members), employee);
}

/** List rows; restricted tickets an uninvolved admin sees keep only their routing data. */
function listRow(ticket, employee, { members }, staffView, now) {
  const relation = relationTo(ticket, employee, members);
  const row = relation.masked
    ? { ...ticket, description: RESTRICTED_TEXT, location: undefined }
    : { ...ticket };
  if (staffView) row.slaState = slaView(ticket, now);
  delete row.sla;
  return row;
}

/**
 * How many AI suggestions each employee may still ask for in the current window. In memory, like
 * the other per-employee limits (one API instance).
 */
function allowance(limit, windowMs) {
  const used = new Map();
  const current = (id, now) => {
    const entry = used.get(id);
    return entry && entry.resetAt > now ? entry : null;
  };
  return {
    left: (id, now = Date.now()) => (current(id, now)?.count ?? 0) < limit,
    use(id, now = Date.now()) {
      const entry = current(id, now) ?? { count: 0, resetAt: now + windowMs };
      entry.count += 1;
      used.set(id, entry);
      // Expired windows are dropped now and then, so the map stays small.
      if (used.size > 5000) for (const [key, e] of used) if (e.resetAt <= now) used.delete(key);
    },
  };
}

/**
 * @param {{ requireAuth: Function, logger?: import('pino').Logger,
 *   routingClassifier?: { name: string, version: string, classify: Function } }} deps
 */
export function ticketRoutes({
  requireAuth,
  logger,
  routingClassifier,
  fileScanner,
  classifierLimit = 30,
}) {
  const router = express.Router();
  const aiAllowance = allowance(classifierLimit, 10 * 60 * 1000);
  const summaryAllowance = allowance(classifierLimit, 10 * 60 * 1000);

  // The English summary for the department, written after the ticket is saved so submitting
  // never waits for the AI. Usually answered from the cache: the form asked for the same text.
  async function summariseTickets(ids, text) {
    try {
      if (typeof routingClassifier?.summarize !== 'function') return;
      if (!(await routingSettings()).classifier?.enabled) return;
      const { summary, translation } = await askSummary(routingClassifier, text, logger);
      if (summary)
        await Ticket.updateMany(
          { _id: { $in: ids }, summary: { $exists: false } },
          { $set: { summary, ...(translation && { translation }) } },
        );
    } catch (err) {
      logger?.warn({ alert: 'classifier', err: err?.message }, 'ticket summary not saved');
    }
  }

  router.post(
    '/tickets',
    requireAuth,
    wrap(async (req, res) => {
      const body = req.body ?? {};
      const requester = req.employee._id;
      const clientRequestId = body.clientRequestId ?? undefined;
      if (clientRequestId !== undefined && !CLIENT_REQUEST_ID.test(String(clientRequestId)))
        throw new HttpError(400, 'clientRequestId must be 8–64 letters, digits or dashes');

      // A repeated submit of the same draft (double tap, retry after a lost response) returns the
      // tickets already created instead of new ones. Linked tickets for further departments use
      // the draft's id with ":2", ":3" (a colon never appears in an id the client chooses).
      const requestIdAt = (index) =>
        clientRequestId &&
        (index === 0 ? String(clientRequestId) : `${clientRequestId}:${index + 1}`);
      const findExisting = (index) =>
        requestIdAt(index) && Ticket.findOne({ requester, clientRequestId: requestIdAt(index) });

      // The departments the employee confirmed or chose: the first gets the ticket, each further
      // one a linked ticket for its part of the report. None ("not sure") leaves it to the rules
      // and triage.
      if (body.alsoDepartmentIds !== undefined && !Array.isArray(body.alsoDepartmentIds))
        throw new HttpError(400, 'alsoDepartmentIds must be a list');
      const requested = [
        ...(body.departmentId !== undefined && body.departmentId !== null
          ? [body.departmentId]
          : []),
        ...(body.alsoDepartmentIds ?? []),
      ].map(String);
      const departmentIds = [...new Set(requested)];
      if (departmentIds.length > MAX_DEPARTMENTS_PER_REPORT)
        throw new HttpError(
          400,
          `Choose at most ${MAX_DEPARTMENTS_PER_REPORT} departments`,
          'TOO_MANY_DEPARTMENTS',
        );

      const existing = await findExisting(0);
      if (existing) {
        const linked = await Promise.all(departmentIds.slice(1).map((_, i) => findExisting(i + 1)));
        if (linked.every(Boolean))
          return res.status(200).json(await detailFor(existing, req.employee));
      }

      const description = typeof body.description === 'string' ? body.description.trim() : '';
      if (description.length < 10 || description.length > 5000)
        throw new HttpError(400, 'Describe the issue in 10–5000 characters');
      // The language is the one Sarvam detected in the employee's own recordings, not a value the
      // browser claims; recordings that are not theirs, failed, old or used are ignored.
      const voice = readVoice(body.voice);
      const recordings = await usableTranscriptions(requester, voice.ids);
      const lastRecording = recordings.at(-1);
      const fields = {
        description,
        languageCode: lastRecording?.languageDetected ?? undefined,
        voice: recordings.length
          ? {
              transcriptions: recordings.map((r) => r._id),
              languageProbability: lastRecording.languageProbability ?? undefined,
              editedPercent:
                voice.editedPercent === undefined
                  ? undefined
                  : Math.round(voice.editedPercent * 10) / 10,
            }
          : undefined,
        location: optionalText(body.location, 200, 'Location'),
        privacyFlags: undefined,
        startedWhen: optionalChoice(body.startedWhen, TICKET_STARTED_WHEN, 'When it started'),
        serviceStopped: optionalChoice(
          body.serviceStopped,
          TICKET_SERVICE_STOPPED,
          'Service stopped',
        ),
        source: recordings.length
          ? 'VOICE'
          : (optionalChoice(body.source, ['VOICE', 'TEXT'], 'source') ?? 'TEXT'),
      };
      // The priority the employee confirmed or changed on the form (the SLA targets follow it).
      const chosenPriority = optionalChoice(body.priority, PRIORITIES, 'Priority');

      const flags = privacyFlags(`${description}
${fields.location ?? ''}`);
      if (flags.length) fields.privacyFlags = flags;

      const chosenDepartments = [];
      for (const id of departmentIds) {
        const department = mongoose.isValidObjectId(id) ? await Department.findById(id) : null;
        if (!department?.active || !department.receivesTickets)
          throw new HttpError(400, 'Choose a department from the list', 'BAD_DEPARTMENT');
        chosenDepartments.push(department);
      }

      // A routing failure must never lose the ticket: it goes to triage instead.
      let route;
      try {
        route = await routeTicket(description, {
          serviceStopped: fields.serviceStopped,
          classifier: routingClassifier,
          logger,
        });
      } catch (err) {
        logger?.error({ err, alert: 'routing' }, 'ticket routing failed; sent to triage');
        route = failedRouting(err, { serviceStopped: fields.serviceStopped });
      }
      route = employeePriority(route, chosenPriority);
      const now = new Date();
      const targets = chosenDepartments.length ? chosenDepartments : [null];

      const tickets = [];
      let created = false;
      for (const [index, department] of targets.entries()) {
        const found = await findExisting(index);
        if (found) {
          tickets.push(found);
          continue;
        }
        const ticketRoute = department ? await employeeRouting(route, department, { now }) : route;
        const ticket = new Ticket({
          number: await nextTicketNumber(),
          requester,
          ...fields,
          // The recordings belong to the first ticket; the others carry the same text.
          voice: index === 0 ? fields.voice : undefined,
          ...ticketRoute,
          clientRequestId: requestIdAt(index) || undefined,
          events: [
            {
              by: requester,
              at: now,
              action: 'CREATED',
              note:
                ticketRoute.status !== 'ASSIGNED'
                  ? 'Awaiting department review'
                  : ticketRoute.routing === 'EMPLOYEE'
                    ? 'Sent to the department the employee chose'
                    : 'Automatically sent to the department',
              // Set when it went straight to a department's queue: its staff are alerted.
              to: ticketRoute.status === 'ASSIGNED' ? String(ticketRoute.department) : undefined,
              privateNote: true,
            },
          ],
        });
        if (targets.length > 1) ticket.group = tickets[0]?.group ?? tickets[0]?._id ?? ticket._id;
        if (ticket.status === 'ASSIGNED') startClock(ticket, await slaContext(ticket), now);
        try {
          await ticket.save();
          created = true;
          tickets.push(ticket);
        } catch (err) {
          // Two identical submits raced past the check above; the unique index kept one.
          const winner = err.code === 11000 && (await findExisting(index));
          if (!winner) throw err;
          tickets.push(winner);
        }
      }
      const [first] = tickets;
      // A first ticket created alone by an earlier submit joins the group of its linked tickets.
      if (tickets.length > 1 && !first.group) {
        first.group = first._id;
        await Ticket.updateOne({ _id: first._id }, { $set: { group: first._id } });
      }
      if (recordings.length && created) {
        await TranscriptionLog.updateMany(
          { _id: { $in: fields.voice.transcriptions }, ticket: { $exists: false } },
          { $set: { ticket: first._id } },
        );
        // The audio is kept with the ticket, so the department can hear what was said.
        await linkRecordings(first._id, fields.voice.transcriptions);
      }
      if (created)
        void summariseTickets(
          tickets.map((t) => t._id),
          description,
        );
      res.status(created && !existing ? 201 : 200).json(await detailFor(first, req.employee));
    }),
  );

  // Which department the text would currently go to, as a hint while typing. POST keeps the
  // issue text out of URLs and therefore out of access logs.
  router.post(
    '/tickets/suggest',
    requireAuth,
    wrap(async (req, res) => {
      const text = optionalText(req.body?.text, 5000, 'Text') ?? '';
      if (text.length < 3) return res.json({ department: null, location: [], privacy: [] });
      // Shown whenever the rules point to one department, whatever the routing mode; when they
      // are unsure, the AI classifier's suggestion (if it is on), within the employee's limit.
      const employeeId = String(req.employee._id);
      const {
        department,
        category,
        source,
        alternative,
        more,
        location,
        emergency,
        priority,
        asked,
        aiUnavailable,
      } = await suggestForText(text, {
        classifier: routingClassifier,
        logger,
        allowClassifier: aiAllowance.left(employeeId),
      });
      if (asked) aiAllowance.use(employeeId);
      res.json({
        department,
        category: department ? category : undefined,
        // RULES or AI, so the form can say where the suggestion came from.
        source: source ?? undefined,
        // The keywords' department when the AI suggests another one: the form offers both.
        alternative: alternative ?? undefined,
        // Other departments for separate problems in the text: the form offers a linked ticket each.
        more,
        // Place words found in the text ("ward 3"), which fill an empty "Where?" field.
        location,
        // Sounds like an emergency: the form shows whom to call now, besides the ticket.
        emergency: emergency ? { ...emergency, ...(await emergencySettings()) } : null,
        // The priority a ticket with this text would get: preselected, the employee may change it.
        priority,
        // The form warns the employee to take patient details out before sending.
        privacy: privacyFlags(text),
        // The AI was asked but did not answer (busy or slow): the form asks once more shortly.
        aiUnavailable: aiUnavailable || undefined,
      });
    }),
  );

  // A short English summary of the text, shown under it on the intake form. Only when the AI is
  // on (admin Routing page) and within the employee's limit; text with possible patient details
  // is not sent. Not stored: the ticket keeps the employee's own words. POST keeps text out of logs.
  router.post(
    '/tickets/summary',
    requireAuth,
    wrap(async (req, res) => {
      const text = optionalText(req.body?.text, 5000, 'Text') ?? '';
      if (text.length < 10) return res.json({ summary: null, reason: 'TOO_SHORT' });
      if (typeof routingClassifier?.summarize !== 'function')
        return res.json({ summary: null, reason: 'UNAVAILABLE' });
      const settings = await routingSettings();
      if (!settings.classifier?.enabled) return res.json({ summary: null, reason: 'UNAVAILABLE' });
      const employeeId = String(req.employee._id);
      if (!summaryAllowance.left(employeeId)) return res.json({ summary: null, reason: 'LIMIT' });
      const result = await askSummary(routingClassifier, text, logger);
      if (result.reason !== 'PRIVACY') summaryAllowance.use(employeeId);
      // The form shows the summary only; the translation is for the ticket.
      res.json(result.summary ? { summary: result.summary } : result);
    }),
  );

  // The departments offered on the intake form (declared before /tickets/:id).
  router.get(
    '/tickets/departments',
    requireAuth,
    wrap(async (req, res) => res.json(await intakeDepartments())),
  );

  // scope=mine: the employee's own tickets (status=open for unfinished ones).
  // scope=queue: the work queue — tickets of the departments the employee works in, those they
  // picked up, and transfers their departments must decide on (admins: all), narrowed by view and, for admins, department.
  router.get(
    '/tickets',
    requireAuth,
    wrap(async (req, res) => {
      const { scope = 'mine', view = 'open', status, department } = req.query;
      const employee = req.employee;
      const now = new Date();
      const access = await workAccess(employee);
      let filter;
      let sort = { createdAt: -1 };
      const staffView = scope === 'queue';
      if (scope === 'mine') {
        filter = { requester: employee._id };
        if (status === 'open') filter.status = { $nin: CLOSED_TICKET_STATUSES };
        else if (TICKET_STATUSES.includes(status)) filter.status = status;
        else if (status) throw new HttpError(400, 'Unknown status filter');
      } else if (scope === 'queue') {
        if (!QUEUE_VIEWS[view]) throw new HttpError(400, 'Unknown view');
        const parts = [queueFilter(employee, access.members), QUEUE_VIEWS[view](now, employee)];
        if (department) {
          if (!mongoose.isValidObjectId(department)) throw new HttpError(400, 'Unknown department');
          parts.push({ department: new mongoose.Types.ObjectId(String(department)) });
        }
        filter = { $and: parts };
        if (view === 'overdue') sort = { 'sla.resolutionDueAt': 1 };
      } else throw new HttpError(400, 'Unknown scope');

      const tickets = await Ticket.find(filter)
        .select(staffView ? QUEUE_FIELDS : LIST_FIELDS)
        .sort(sort)
        .limit(200)
        .populate('department', 'name')
        .populate('requester', 'name employeeId')
        .populate(
          staffView
            ? [
                { path: 'assignee', select: 'name' },
                { path: 'transfer.toDepartment', select: 'name' },
              ]
            : [],
        )
        .lean();
      res.json(tickets.map((t) => listRow(t, employee, access, staffView, now)));
    }),
  );

  // Counts for the work-queue filters.
  router.get(
    '/tickets/queue-summary',
    requireAuth,
    wrap(async (req, res) => {
      const now = new Date();
      const { members } = await workAccess(req.employee);
      const base = queueFilter(req.employee, members);
      const views = [
        'unpicked',
        'mine',
        'new',
        'overdue',
        'in_progress',
        'waiting',
        'resolved',
        'team',
        'transfers',
        'escalated',
        'open',
      ];
      if (req.employee.role === 'ADMIN') views.push('triage');
      const counts = await Promise.all(
        views.map((view) =>
          Ticket.countDocuments({ $and: [base, QUEUE_VIEWS[view](now, req.employee)] }),
        ),
      );
      res.json(Object.fromEntries(views.map((view, i) => [view, counts[i]])));
    }),
  );

  router.get(
    '/tickets/:id',
    requireAuth,
    wrap(async (req, res) => {
      const { ticket, relation } = await visibleTicket(req.params.id, req.employee);
      res.json(await ticketDetail(ticket, relation, req.employee));
    }),
  );

  // Every workflow step: { action, text?, priority?, departmentId?, categoryId?, rating? }.
  router.post(
    '/tickets/:id/actions',
    requireAuth,
    wrap(async (req, res) => {
      const { ticket, relation } = await visibleTicket(req.params.id, req.employee);
      await applyAction({ ticket, relation, actor: req.employee, input: req.body ?? {} });
      res.json(await detailFor(ticket, req.employee));
    }),
  );

  // Departments the ticket could be transferred to: active, receiving tickets, with staff.
  router.get(
    '/tickets/:id/transfer-targets',
    requireAuth,
    wrap(async (req, res) => {
      const { ticket, relation } = await visibleTicket(req.params.id, req.employee);
      if (!(relation.member || relation.assignee || relation.admin))
        throw new HttpError(403, 'Not allowed');
      const departments = await Department.find({
        active: true,
        receivesTickets: true,
        _id: { $ne: ticket.department },
      })
        .sort({ name: 1 })
        .lean();
      const staffed = await staffedDepartments(departments);
      res.json(
        departments
          .filter((d) => staffed.has(String(d._id)))
          .map((d) => ({ _id: d._id, name: d.name })),
      );
    }),
  );

  // An admin assigns a triaged ticket, or moves one that is with a department (also how a
  // disputed transfer is settled). Moving a ticket that is already with a department needs a
  // reason. Every such decision becomes a routing example, so the rules can be checked against it.
  router.patch(
    '/tickets/:id/route',
    requireAuth,
    requireRole('ADMIN'),
    wrap(async (req, res) => {
      const { ticket } = await visibleTicket(req.params.id, req.employee);
      if (!['TRIAGE', ...WORKING].includes(ticket.status))
        throw new HttpError(409, 'Only tickets that are not resolved or closed may be routed');
      const department = mongoose.isValidObjectId(req.body?.departmentId)
        ? await Department.findById(req.body.departmentId)
        : null;
      if (!department || !(await isStaffed(department)))
        throw new HttpError(400, 'Choose an active department that has staff');

      const suggestion = ticket.routingDetail?.suggestion;
      let category = null;
      if (req.body?.categoryId) {
        category = mongoose.isValidObjectId(req.body.categoryId)
          ? await Category.findOne({ _id: req.body.categoryId, active: true })
          : null;
        if (!category || !sameId(category.department, department._id))
          throw new HttpError(400, 'Choose an active category of that department');
      } else if (suggestion?.category && sameId(suggestion.department, department._id)) {
        category = await Category.findOne({ _id: suggestion.category, active: true });
      } else if (ticket.category && sameId(ticket.department, department._id)) {
        category = await Category.findById(ticket.category);
      }

      const reason = optionalText(req.body?.reason, 500, 'Reason');
      const changesDepartment = !sameId(ticket.department, department._id);
      const moving = Boolean(ticket.department) && changesDepartment;
      if (moving && (!reason || reason.length < 3))
        throw new HttpError(400, 'Give a reason for moving the ticket to another department');
      if (!changesDepartment && ticket.status !== 'TRIAGE')
        throw new HttpError(409, 'The ticket is already with that department');

      const now = new Date();
      const fromDepartment = ticket.department
        ? (await Department.findById(ticket.department).select('name'))?.name
        : null;
      if (ticket.sla?.pausedAt && ticket.status === 'INFO_REQUESTED')
        resumeClock(ticket, await slaContext(ticket), now);
      ticket.department = department._id;
      ticket.category = category?._id ?? undefined;
      if (category) ticket.restricted = category.restricted;
      // It waits in the department's queue until one of its staff picks it up.
      if (changesDepartment) ticket.assignee = undefined;
      ticket.status = 'ASSIGNED';
      ticket.firstAssignedAt ??= now;
      if (ticket.transfer?.status === 'PENDING') {
        ticket.set(
          'transfer.status',
          sameId(ticket.transfer.toDepartment, department._id) ? 'ACCEPTED' : 'WITHDRAWN',
        );
        ticket.set('transfer.decidedBy', req.employee._id);
        ticket.set('transfer.decidedAt', now);
      }
      const overriding = ticket.routing !== 'TRIAGE' && moving;
      if (overriding) ticket.set('routingDetail.overridden', true);
      ticket.events.push({
        at: now,
        by: req.employee._id,
        action: 'ROUTED',
        note: [
          fromDepartment
            ? `${fromDepartment} → ${department.name}`
            : `Department: ${department.name}`,
          reason,
        ]
          .filter(Boolean)
          .join('. '),
        from: fromDepartment ?? undefined,
        to: department.name,
        privateNote: true,
      });
      startClock(ticket, await slaContext(ticket), now);
      await ticket.save();
      await recordRoutingExample(ticket, {
        department: department._id,
        category: category?._id,
        source: overriding ? 'OVERRIDE' : 'TRIAGE',
        note: reason,
        actor: req.employee._id,
      });
      res.json(await detailFor(ticket, req.employee));
    }),
  );

  // A photo or document. The requester may add a few; the department's staff may add more,
  // marked internal if the requester should not see them.
  router.post(
    '/tickets/:id/attachments',
    requireAuth,
    attachmentUpload.single('file'),
    wrap(async (req, res) => {
      const { ticket, relation } = await visibleTicket(req.params.id, req.employee);
      // The department's people (its staff, whoever picked it up, admins) and the requester.
      const team = relation.staff || relation.member;
      if (relation.masked || !(team || relation.requester))
        throw new HttpError(403, 'Not allowed to add files to this ticket');
      if (CLOSED_TICKET_STATUSES.includes(ticket.status))
        throw new HttpError(409, 'The ticket is closed');
      const mine = ticket.attachments.filter((a) => sameId(a.by, req.employee._id)).length;
      if (!team && mine >= MAX_REQUESTER_ATTACHMENTS)
        throw new HttpError(409, `At most ${MAX_REQUESTER_ATTACHMENTS} files per ticket`);
      if (ticket.attachments.length >= MAX_TICKET_ATTACHMENTS)
        throw new HttpError(409, `At most ${MAX_TICKET_ATTACHMENTS} files per ticket`);
      if (!req.file?.size) throw new HttpError(400, 'Choose a file to attach');
      const contentType = detectAttachmentType(req.file.buffer);
      if (!contentType) throw new HttpError(400, 'Attach a JPEG, PNG or WebP photo, or a PDF');
      const internal = team && req.body?.internal === 'true';
      const name = safeFileName(req.file.originalname, contentType);

      const verdict = await fileScanner.check(req.file.buffer);
      if (!verdict.clean) {
        logger.warn(
          { alert: 'malware', signature: verdict.signature, ticket: ticket.number },
          'Attachment refused by the virus check',
        );
        await recordAudit({
          actor: req.employee._id,
          action: 'ATTACHMENT_REFUSED',
          entity: 'Ticket',
          entityId: ticket._id,
          reason: `Virus check: ${verdict.signature}`,
          changes: { file: { from: null, to: name } },
        });
        throw new HttpError(
          422,
          'This file was refused because the virus check flagged it. Do not open it on other computers; tell IT.',
          'FILE_INFECTED',
        );
      }

      const bucket = attachmentBucket();
      const upload = bucket.openUploadStream(name, {
        metadata: { ticket: ticket._id, uploadedBy: req.employee._id, contentType },
      });
      await new Promise((resolve, reject) => {
        upload.once('finish', resolve).once('error', reject);
        upload.end(req.file.buffer);
      });

      // Re-check the limit and status atomically, in case two uploads raced.
      const { modifiedCount } = await Ticket.updateOne(
        {
          _id: ticket._id,
          status: { $nin: CLOSED_TICKET_STATUSES },
          [`attachments.${MAX_TICKET_ATTACHMENTS - 1}`]: { $exists: false },
        },
        {
          $push: {
            attachments: {
              fileId: upload.id,
              name,
              contentType,
              size: req.file.size,
              by: req.employee._id,
              internal: internal || undefined,
            },
            events: {
              by: req.employee._id,
              action: 'ATTACHMENT_ADDED',
              note: name,
              internal: internal || undefined,
            },
          },
        },
      );
      if (!modifiedCount) {
        await bucket.delete(upload.id);
        throw new HttpError(409, `At most ${MAX_TICKET_ATTACHMENTS} files per ticket`);
      }
      res.status(201).json({ fileId: upload.id, name, contentType, size: req.file.size, internal });
    }),
  );

  router.get(
    '/tickets/:id/attachments/:fileId',
    requireAuth,
    wrap(async (req, res) => {
      const { ticket, relation } = await visibleTicket(req.params.id, req.employee);
      const attachment = ticket.attachments.find((a) => sameId(a.fileId, req.params.fileId));
      const publicOnly =
        !relation.staff && !relation.member && !relation.admin && !relation.transferTarget;
      if (!attachment || relation.masked || (publicOnly && attachment.internal))
        throw new HttpError(404, 'File not found');
      const disposition = attachment.contentType.startsWith('image/') ? 'inline' : 'attachment';
      res.set({
        'Content-Type': attachment.contentType,
        'Content-Length': String(attachment.size),
        'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
        'Cache-Control': 'private, no-store',
      });
      await pipeline(attachmentBucket().openDownloadStream(attachment.fileId), res);
    }),
  );

  // The employee's recording, for whoever may read the ticket (never a masked admin).
  router.get(
    '/tickets/:id/recordings/:recordingId',
    requireAuth,
    wrap(async (req, res) => {
      const { ticket, relation } = await visibleTicket(req.params.id, req.employee);
      const recording = relation.masked
        ? null
        : await openRecording(ticket, req.params.recordingId);
      if (!recording) throw new HttpError(404, 'Recording not found');
      res.set({
        'Content-Type': recording.mediaType,
        'Content-Length': String(recording.length),
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store',
      });
      await pipeline(recording.stream(), res);
    }),
  );

  return router;
}
