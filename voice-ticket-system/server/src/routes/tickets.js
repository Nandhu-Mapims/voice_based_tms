import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import {
  Category,
  Department,
  MAX_TICKET_ATTACHMENTS,
  OPEN_TICKET_STATUSES,
  RoutingExample,
  Ticket,
  TranscriptionLog,
  TICKET_SERVICE_STOPPED,
  TICKET_STARTED_WHEN,
} from '../models.js';
import { requireRole } from '../auth.js';
import { routeText } from '../routing/engine.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf } from '../routing/owner.js';
import { currentRules, failedRouting, routeTicket } from '../routing/service.js';
import { HttpError, wrap } from '../http.js';
import { usableTranscriptions } from '../speech/service.js';

const LIST_FIELDS =
  'number description languageCode location status routing serviceStopped category department hod requester createdAt updatedAt';
// Staff also see the priority and why a ticket is waiting in triage.
const QUEUE_FIELDS = `${LIST_FIELDS} priority routingDetail.reason`;
const ALL_STATUSES = ['TRIAGE', ...OPEN_TICKET_STATUSES, 'CLOSED'];
const CLIENT_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_VOICE_RECORDINGS = 10;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

// Allowed transitions for the receiving HoD or an admin. The requester may only close a resolved ticket.
const STAFF_TRANSITIONS = {
  ASSIGNED: ['IN_PROGRESS'],
  IN_PROGRESS: ['RESOLVED'],
  RESOLVED: ['IN_PROGRESS'],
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

function newTicketNumber() {
  return `TKT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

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

const sameId = (a, b) => a != null && String(a._id ?? a) === String(b);
const isStaffFor = (ticket, employee) =>
  employee.role === 'ADMIN' || (employee.role === 'HOD' && sameId(ticket.hod, employee.id));
const canView = (ticket, employee) =>
  sameId(ticket.requester, employee.id) || isStaffFor(ticket, employee);

/** Loads a ticket the employee may see; anything else is "not found", so ids reveal nothing. */
async function visibleTicket(id, employee) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Ticket not found');
  const ticket = await Ticket.findById(id);
  if (!ticket || !canView(ticket, employee)) throw new HttpError(404, 'Ticket not found');
  return ticket;
}

/** The ticket as shown on the receipt and detail screens. */
async function ticketDetail(ticket, employee) {
  await ticket.populate([
    {
      path: 'requester',
      select: 'employeeId name department',
      populate: { path: 'department', select: 'name' },
    },
    { path: 'department', select: 'name serviceHours' },
    { path: 'category', select: 'name' },
    { path: 'hod', select: 'name' },
    { path: 'events.by', select: 'name' },
    { path: 'routingDetail.suggestion.department', select: 'name' },
    { path: 'routingDetail.suggestion.category', select: 'name' },
    { path: 'routingDetail.review.by', select: 'name' },
    { path: 'routingDetail.review.department', select: 'name' },
  ]);
  const data = ticket.toObject();
  const staff = isStaffFor(ticket, employee);
  return {
    _id: data._id,
    number: data.number,
    status: data.status,
    routing: data.routing,
    description: data.description,
    languageCode: data.languageCode,
    location: data.location,
    startedWhen: data.startedWhen,
    serviceStopped: data.serviceStopped,
    source: data.source,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    requester: data.requester && {
      _id: data.requester._id,
      employeeId: data.requester.employeeId,
      name: data.requester.name,
      department: data.requester.department?.name ?? null,
    },
    department: data.department && {
      _id: data.department._id,
      name: data.department.name,
      serviceHours: data.department.serviceHours ?? null,
    },
    category: data.category && { _id: data.category._id, name: data.category.name },
    hod: data.hod && { _id: data.hod._id, name: data.hod.name },
    attachments: (data.attachments ?? []).map(({ fileId, name, contentType, size, at }) => ({
      fileId,
      name,
      contentType,
      size,
      at,
    })),
    events: (data.events ?? []).map(({ at, action, note, by }) => ({
      at,
      action,
      note,
      by: by?.name ?? null,
    })),
    canClose: sameId(data.requester, employee.id) && data.status === 'RESOLVED',
    canAttach:
      sameId(data.requester, employee.id) &&
      data.status !== 'CLOSED' &&
      (data.attachments?.length ?? 0) < MAX_TICKET_ATTACHMENTS,
    staffActions: staff ? (STAFF_TRANSITIONS[data.status] ?? []) : [],
    canRoute: employee.role === 'ADMIN' && ['TRIAGE', 'ASSIGNED'].includes(data.status),
    // Only the people handling the ticket see its priority and how it was routed.
    priority: staff ? (data.priority ?? 'NORMAL') : undefined,
    routingInfo: staff ? routingInfo(data) : undefined,
  };
}

function routingInfo(data) {
  const detail = data.routingDetail;
  if (!detail) return null;
  const { suggestion, review, classifier } = detail;
  return {
    rulesetVersion: detail.rulesetVersion ?? null,
    mode: detail.mode ?? null,
    decision: detail.decision ?? data.routing,
    reason: detail.reason ?? null,
    suggestion: suggestion?.department && {
      source: suggestion.source,
      department: { _id: suggestion.department._id, name: suggestion.department.name },
      category: suggestion.category && {
        _id: suggestion.category._id,
        name: suggestion.category.name,
      },
    },
    candidates: (detail.candidates ?? []).map((c) => ({
      departmentId: c.departmentId,
      departmentName: c.departmentName,
      score: c.score,
      categories: c.categories,
    })),
    issues: detail.issues ?? null,
    location: detail.location ?? [],
    priorityReasons: detail.priorityReasons ?? [],
    classifier: classifier ?? null,
    overridden: Boolean(detail.overridden),
    review: review?.at && {
      verdict: review.verdict ?? null,
      department: review.department?.name ?? null,
      by: review.by?.name ?? null,
      at: review.at,
      note: review.note ?? null,
    },
  };
}

function listFilter(employee, scope) {
  const { role, id } = employee;
  if (scope === 'mine') return { requester: id };
  if (scope === 'queue') {
    if (role === 'ADMIN') return {};
    if (role === 'HOD') return { hod: id };
    throw new HttpError(403, 'Not allowed');
  }
  // No scope: everything the employee may see.
  if (role === 'ADMIN') return {};
  if (role === 'HOD') return { $or: [{ requester: id }, { hod: id }] };
  return { requester: id };
}

/**
 * @param {{ requireAuth: Function, logger?: import('pino').Logger,
 *   routingClassifier?: { name: string, version: string, classify: Function } }} deps
 */
export function ticketRoutes({ requireAuth, logger, routingClassifier }) {
  const router = express.Router();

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
      // ticket already created instead of a second one.
      const findExisting = () =>
        clientRequestId && Ticket.findOne({ requester, clientRequestId: String(clientRequestId) });
      const existing = await findExisting();
      if (existing) return res.status(200).json(await ticketDetail(existing, req.employee));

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
      let ticket;
      try {
        ticket = await Ticket.create({
          number: newTicketNumber(),
          requester,
          ...fields,
          ...route,
          clientRequestId: clientRequestId && String(clientRequestId),
          events: [
            {
              by: requester,
              action: 'CREATED',
              note:
                route.status === 'ASSIGNED'
                  ? 'Automatically assigned'
                  : 'Awaiting department review',
              to: route.hod ? String(route.hod) : undefined,
            },
          ],
        });
      } catch (err) {
        // Two identical submits raced past the check above; the unique index kept one.
        const winner = err.code === 11000 && (await findExisting());
        if (!winner) throw err;
        return res.status(200).json(await ticketDetail(winner, req.employee));
      }
      if (recordings.length)
        await TranscriptionLog.updateMany(
          { _id: { $in: fields.voice.transcriptions }, ticket: { $exists: false } },
          { $set: { ticket: ticket._id } },
        );
      res.status(201).json(await ticketDetail(ticket, req.employee));
    }),
  );

  // Which department the text would currently go to, as a hint while typing. POST keeps the
  // issue text out of URLs and therefore out of access logs.
  router.post(
    '/tickets/suggest',
    requireAuth,
    wrap(async (req, res) => {
      const text = optionalText(req.body?.text, 5000, 'Text') ?? '';
      if (text.length < 3) return res.json({ department: null });
      const { compiled } = await currentRules();
      // Shown whenever the rules point to one department, whatever the routing mode.
      const { suggestion } = routeText(compiled, text);
      res.json(
        suggestion
          ? {
              department: { name: suggestion.departmentName },
              category: suggestion.categoryName ? { name: suggestion.categoryName } : null,
            }
          : { department: null },
      );
    }),
  );

  // Visibility is enforced by the filter: admin sees all, a HoD sees own + assigned, an employee
  // sees own. `scope=mine` is the employee's own tickets; `scope=queue` is the work queue.
  router.get(
    '/tickets',
    requireAuth,
    wrap(async (req, res) => {
      const filter = listFilter(req.employee, req.query.scope);
      const { status } = req.query;
      if (status === 'open') filter.status = { $in: ['TRIAGE', ...OPEN_TICKET_STATUSES] };
      else if (ALL_STATUSES.includes(status)) filter.status = status;
      else if (status) throw new HttpError(400, 'Unknown status filter');
      const staffView = req.query.scope === 'queue' && req.employee.role !== 'EMPLOYEE';
      res.json(
        await Ticket.find(filter)
          .select(staffView ? QUEUE_FIELDS : LIST_FIELDS)
          .sort({ createdAt: -1 })
          .limit(100)
          .populate('department', 'name')
          .populate('requester', 'name employeeId'),
      );
    }),
  );

  router.get(
    '/tickets/:id',
    requireAuth,
    wrap(async (req, res) => {
      const ticket = await visibleTicket(req.params.id, req.employee);
      res.json(await ticketDetail(ticket, req.employee));
    }),
  );

  router.patch(
    '/tickets/:id/status',
    requireAuth,
    wrap(async (req, res) => {
      const ticket = await visibleTicket(req.params.id, req.employee);
      const isRequester = sameId(ticket.requester, req.employee.id);
      const nextStatus = String(req.body?.status || '');
      const allowed =
        (isRequester && ticket.status === 'RESOLVED' && nextStatus === 'CLOSED') ||
        (isStaffFor(ticket, req.employee) &&
          (STAFF_TRANSITIONS[ticket.status] || []).includes(nextStatus));
      if (!allowed) throw new HttpError(403, 'This status change is not allowed');
      ticket.status = nextStatus;
      ticket.events.push({
        by: req.employee.id,
        action: nextStatus,
        note: String(req.body?.note || '').slice(0, 500),
      });
      await ticket.save();
      res.json(await ticketDetail(ticket, req.employee));
    }),
  );

  // An admin assigns a triaged ticket, or moves a new one to another department. Every such
  // decision becomes a routing example, so the rules can be checked against it later. Changing
  // an automatic assignment is an override and needs a reason.
  router.patch(
    '/tickets/:id/route',
    requireAuth,
    requireRole('ADMIN'),
    wrap(async (req, res) => {
      const ticket = await visibleTicket(req.params.id, req.employee);
      if (!['TRIAGE', 'ASSIGNED'].includes(ticket.status))
        throw new HttpError(409, 'Only new tickets may be routed');
      const department = mongoose.isValidObjectId(req.body?.departmentId)
        ? await Department.findById(req.body.departmentId).populate(DEPARTMENT_OWNER_POPULATE)
        : null;
      const owner = ownerOf(department);
      if (!owner)
        throw new HttpError(400, 'Choose an active department with an active HoD or backup HoD');

      const suggestion = ticket.routingDetail?.suggestion;
      let category = null;
      if (req.body?.categoryId) {
        category = mongoose.isValidObjectId(req.body.categoryId)
          ? await Category.findOne({ _id: req.body.categoryId, active: true })
          : null;
        if (!category || !sameId(category.department, department.id))
          throw new HttpError(400, 'Choose an active category of that department');
      } else if (suggestion?.category && sameId(suggestion.department, department.id)) {
        category = await Category.findOne({ _id: suggestion.category, active: true });
      }

      const reason = optionalText(req.body?.reason, 500, 'Reason');
      const changesDepartment = !sameId(ticket.department, department.id);
      const override =
        ticket.routing === 'AUTO' && ticket.status === 'ASSIGNED' && changesDepartment;
      if (override && (!reason || reason.length < 3))
        throw new HttpError(400, 'Give a reason for changing an automatic assignment');
      if (!changesDepartment && sameId(ticket.hod, owner))
        throw new HttpError(409, 'The ticket is already with that department');

      const fromDepartment = ticket.department
        ? (await Department.findById(ticket.department).select('name'))?.name
        : null;
      const previousOwner = ticket.hod;
      ticket.department = department.id;
      ticket.category = category?._id ?? undefined;
      ticket.hod = owner;
      ticket.status = 'ASSIGNED';
      ticket.firstAssignedAt ??= new Date();
      if (override) ticket.set('routingDetail.overridden', true);
      ticket.events.push({
        by: req.employee.id,
        action: 'ROUTED',
        note: [
          fromDepartment
            ? `${fromDepartment} → ${department.name}`
            : `Department: ${department.name}`,
          reason,
        ]
          .filter(Boolean)
          .join('. '),
        from: previousOwner ? String(previousOwner) : undefined,
        to: String(owner),
      });
      await ticket.save();

      // One example per ticket: a later correction replaces the earlier one.
      await RoutingExample.updateOne(
        { ticket: ticket._id },
        {
          $set: {
            text: ticket.description,
            department: department._id,
            category: category?._id ?? null,
            source: override ? 'OVERRIDE' : 'TRIAGE',
            note: reason ?? null,
            addedBy: req.employee._id,
            active: true,
          },
        },
        { upsert: true },
      );
      res.json(await ticketDetail(ticket, req.employee));
    }),
  );

  // A photo or document added by the requester (JPEG, PNG, WebP or PDF; 5 MB; 3 per ticket).
  router.post(
    '/tickets/:id/attachments',
    requireAuth,
    attachmentUpload.single('file'),
    wrap(async (req, res) => {
      const ticket = await visibleTicket(req.params.id, req.employee);
      if (!sameId(ticket.requester, req.employee.id))
        throw new HttpError(403, 'Only the person who raised the ticket can add files');
      if (ticket.status === 'CLOSED') throw new HttpError(409, 'The ticket is closed');
      if (ticket.attachments.length >= MAX_TICKET_ATTACHMENTS)
        throw new HttpError(409, `At most ${MAX_TICKET_ATTACHMENTS} files per ticket`);
      if (!req.file?.size) throw new HttpError(400, 'Choose a file to attach');
      const contentType = detectAttachmentType(req.file.buffer);
      if (!contentType) throw new HttpError(400, 'Attach a JPEG, PNG or WebP photo, or a PDF');

      const name = safeFileName(req.file.originalname, contentType);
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
          status: { $ne: 'CLOSED' },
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
            },
            events: { by: req.employee._id, action: 'ATTACHMENT_ADDED', note: name },
          },
        },
      );
      if (!modifiedCount) {
        await bucket.delete(upload.id);
        throw new HttpError(409, `At most ${MAX_TICKET_ATTACHMENTS} files per ticket`);
      }
      res.status(201).json({ fileId: upload.id, name, contentType, size: req.file.size });
    }),
  );

  router.get(
    '/tickets/:id/attachments/:fileId',
    requireAuth,
    wrap(async (req, res) => {
      const ticket = await visibleTicket(req.params.id, req.employee);
      const attachment = ticket.attachments.find((a) => sameId(a.fileId, req.params.fileId));
      if (!attachment) throw new HttpError(404, 'File not found');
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

  return router;
}
