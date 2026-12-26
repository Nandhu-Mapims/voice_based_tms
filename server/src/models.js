import mongoose from 'mongoose';
import { NOTIFYING_EVENTS, NOTIFYING_MESSAGES } from './notifications/rules.js';
import { PRIORITIES, TRIAGE_REASONS } from './routing/engine.js';

const { Schema, model } = mongoose;
const { ObjectId, Mixed } = Schema.Types;
const opts = { timestamps: true };

// Index definitions here are for development (MONGO_AUTO_INDEX=true).
// Production indexes come from server/migrations; keep both in step.

// One collection holds HR home departments and service departments. Only departments with
// receivesTickets can own categories and tickets; their tickets wait in the department's queue
// until a member of its staff picks one up (there are no HoDs: migration 010).
export const Department = model(
  'Department',
  new Schema(
    {
      name: { type: String, required: true, trim: true, unique: true },
      code: { type: String, required: true, trim: true, uppercase: true, unique: true },
      receivesTickets: { type: Boolean, default: false },
      serviceHours: { type: String, trim: true, maxlength: 200 },
      // Working hours for SLA clocks (India time). Unset: the SLA policy's default hours.
      businessHours: {
        always: Boolean, // 24×7
        days: [{ type: Number, min: 0, max: 6 }], // 0 = Sunday
        start: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
        end: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/ },
      },
      escalationContact: { type: String, trim: true, maxlength: 200 },
      // A service department's staff: everyone whose home department is this one or one of
      // these (HR departments such as "Information Technology" for the IT service desk). Staff
      // see all the department's tickets and can pick one up.
      staffDepartments: [{ type: ObjectId, ref: 'Department' }],
      active: { type: Boolean, default: true },
    },
    opts,
  ),
);

export const Employee = model(
  'Employee',
  new Schema(
    {
      employeeId: { type: String, required: true, trim: true, unique: true },
      name: { type: String, required: true, trim: true },
      department: { type: ObjectId, ref: 'Department', index: true },
      designation: { type: String, trim: true },
      employmentType: { type: String, trim: true },
      email: { type: String, trim: true, lowercase: true },
      // Stored as +91XXXXXXXXXX. Not verified until a verification flow confirms it (Phase 7);
      // an HR file is not proof that a number reaches the employee.
      phone: String,
      phoneSource: { type: String, enum: ['HR_IMPORT', 'ADMIN', 'SELF'] },
      phoneVerified: { type: Boolean, default: false },
      // Who confirmed the number: the employee on the Account page, or an admin.
      phoneVerifiedBy: { type: String, enum: ['SELF', 'ADMIN', null] },
      // The employee does not want WhatsApp messages (in-app alerts still appear).
      whatsappOptOut: { type: Boolean, default: false },
      // No password of their own yet (new, imported, or reset by an admin): they sign in with the
      // default password (DEFAULT_PASSWORD) and must choose one first. activatedAt: the first time.
      passwordHash: { type: String, select: false },
      activatedAt: Date,
      // Incremented whenever existing sessions must end (password change, deactivation).
      sessionVersion: { type: Number, default: 0 },
      // Consecutive wrong passwords, and the lock they triggered (see LOGIN_LOCKOUT_*).
      failedLogins: { type: Number, default: 0 },
      lockedUntil: Date,
      // Two-step sign-in with an authenticator app (required for admins in production). The
      // secrets never leave the server after setup; lastStep blocks reuse of a code.
      mfa: {
        secret: { type: String, select: false },
        pendingSecret: { type: String, select: false },
        enabledAt: Date,
        lastStep: Number,
      },
      // Local to this application; HR imports never change it.
      role: { type: String, enum: ['EMPLOYEE', 'ADMIN'], default: 'EMPLOYEE' },
      active: { type: Boolean, default: true },
      deactivatedAt: Date,
      source: {
        system: { type: String, enum: ['HR_IMPORT', 'ADMIN'] },
        lastImportRun: { type: ObjectId, ref: 'ImportRun' },
        lastSyncedAt: Date,
      },
    },
    opts,
  ),
);

// access_codes (one-time activation codes, replaced by the default password) was dropped by
// migration 011.

// hod_assignments (HoD history from before migration 010) is kept in the database, unused.

export const Category = model(
  'Category',
  new Schema(
    {
      code: { type: String, required: true, trim: true, uppercase: true, unique: true },
      name: { type: String, required: true, trim: true, unique: true },
      keywords: [{ type: String, trim: true }],
      department: { type: ObjectId, ref: 'Department', required: true, index: true },
      // false: tickets matching this category always go to a person in triage (sensitive or
      // easily confused categories), even when automatic routing is on.
      autoRoute: { type: Boolean, default: true },
      // The starting priority of tickets in this category. It never decides the department.
      priority: { type: String, enum: PRIORITIES, default: 'NORMAL' },
      // Restricted (e.g. payroll): only the requester and the receiving department's staff read
      // these tickets; general admins can route them without seeing the details.
      restricted: { type: Boolean, default: false },
      // Overrides the SLA policy's targets (business minutes); see sla/policy.js.
      sla: { responseMinutes: Number, resolutionMinutes: Number },
      active: { type: Boolean, default: true },
    },
    opts,
  ),
);

// Notification outbox: a ticket change that should alert someone is marked PENDING in the same
// document write, so it cannot be lost; notifications/dispatch.js turns it into notifications.
const OUTBOX = { type: String, enum: ['PENDING', 'DONE'] };

const eventSchema = new Schema(
  {
    at: { type: Date, default: Date.now },
    outbox: OUTBOX,
    by: { type: ObjectId, ref: 'Employee' },
    action: String,
    note: String,
    // Old and new value: statuses, priorities, departments, the person who picked it up.
    from: String,
    to: String,
    // Hidden from the requester (delegation, transfers, escalation, priority changes).
    internal: Boolean,
    // The event is shown to the requester, but its note (e.g. a routing reason) is not.
    privateNote: Boolean,
  },
  { _id: false },
);

// With a department and not finished. RESOLVED stays open until the requester confirms.
export const OPEN_TICKET_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'INFO_REQUESTED', 'RESOLVED'];
export const CLOSED_TICKET_STATUSES = ['CLOSED', 'CANCELLED'];
export const TICKET_STATUSES = ['TRIAGE', ...OPEN_TICKET_STATUSES, ...CLOSED_TICKET_STATUSES];
export const TICKET_STARTED_WHEN = ['JUST_NOW', 'TODAY', 'YESTERDAY', 'EARLIER'];
export const TICKET_SERVICE_STOPPED = ['YES', 'NO', 'UNSURE'];
export const MAX_TICKET_ATTACHMENTS = 10;
// Of which the requester may add at most this many.
export const MAX_REQUESTER_ATTACHMENTS = 3;
export const MAX_MESSAGE_LENGTH = 2000;

// Files are kept in the GridFS bucket "attachments"; this is the ticket's index of them.
const attachmentSchema = new Schema(
  {
    fileId: { type: ObjectId, required: true },
    name: String,
    contentType: String,
    size: Number,
    at: { type: Date, default: Date.now },
    by: { type: ObjectId, ref: 'Employee' },
    // Added by staff for the department only; the requester does not see it.
    internal: Boolean,
  },
  { _id: false },
);

// Conversation on a ticket. REPLY, INFO_REQUEST, INFO and RESOLUTION are public; NOTE is a
// private work note for the department.
const messageSchema = new Schema({
  at: { type: Date, default: Date.now },
  by: { type: ObjectId, ref: 'Employee', required: true },
  kind: {
    type: String,
    enum: ['REPLY', 'NOTE', 'INFO_REQUEST', 'INFO', 'RESOLUTION'],
    required: true,
  },
  body: { type: String, required: true, maxlength: MAX_MESSAGE_LENGTH },
  internal: { type: Boolean, default: false },
  outbox: OUTBOX,
});

// How a new ticket reached its department: the rules (AUTO), the person reporting it (EMPLOYEE),
// or the triage queue (TRIAGE).
export const TICKET_ROUTINGS = ['AUTO', 'EMPLOYEE', 'TRIAGE'];

// How the routing rules saw the ticket when it was submitted, and what people did about it.
const routingDetailSchema = new Schema(
  {
    rulesetVersion: Number,
    mode: { type: String, enum: ['SUGGEST', 'AUTO'] },
    // AUTO: the rules assigned it; EMPLOYEE: the requester confirmed or chose the department.
    decision: { type: String, enum: TICKET_ROUTINGS },
    reason: { type: String, enum: TRIAGE_REASONS },
    // The department the requester picked on the form, and whether it was the suggested one. Kept
    // even when the ticket went to triage because that department had no owner.
    chosen: {
      department: { type: ObjectId, ref: 'Department' },
      agreed: Boolean,
    },
    // The single owner the rules (or the optional classifier) proposed, if there was one.
    suggestion: {
      category: { type: ObjectId, ref: 'Category' },
      department: { type: ObjectId, ref: 'Department' },
      source: { type: String, enum: ['RULES', 'CLASSIFIER'] },
    },
    // Departments suggested for other separate problems in the same text (a linked ticket each).
    also: {
      type: [
        {
          _id: false,
          department: { type: ObjectId, ref: 'Department' },
          category: { type: ObjectId, ref: 'Category' },
        },
      ],
      default: undefined,
    },
    // Departments with their score, categories and matched words (engine output).
    candidates: Mixed,
    issues: Number,
    location: [String],
    priorityReasons: [String],
    // The priority the form suggested and the one the employee sent (they may change it, but an
    // emergency stays urgent). Absent for tickets raised without the form's choice.
    priorityChoice: {
      suggested: { type: String, enum: PRIORITIES },
      chosen: { type: String, enum: PRIORITIES },
    },
    // It sounded like an emergency: the emergency words found, and whether the classifier said so.
    emergency: { terms: [String], ai: Boolean },
    classifier: Mixed,
    error: String,
    // An automatic or employee-chosen assignment that was moved to another department.
    overridden: Boolean,
    // A reviewer's verdict on the routing, from the review sample.
    review: {
      verdict: { type: String, enum: ['CORRECT', 'WRONG'] },
      department: { type: ObjectId, ref: 'Department' },
      by: { type: ObjectId, ref: 'Employee' },
      at: Date,
      note: String,
    },
  },
  { _id: false },
);

const ticketSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    requester: { type: ObjectId, ref: 'Employee', required: true },
    description: { type: String, required: true, maxlength: 5000 },
    // A short English summary of the description by the AI (routing/summary.js), written after
    // the ticket is saved; absent when the AI is off, failed, or the text may hold patient details.
    summary: { type: String, maxlength: 300 },
    // The whole description in English, from the same AI answer (for staff who read no Tamil).
    translation: { type: String, maxlength: 4000 },
    languageCode: String,
    location: { type: String, trim: true, maxlength: 200 },
    // Answers to the guided prompts on the intake form; all optional.
    startedWhen: { type: String, enum: TICKET_STARTED_WHEN },
    serviceStopped: { type: String, enum: TICKET_SERVICE_STOPPED },
    // The text looked like it held a patient identifier (privacy.js); staff see a warning.
    privacyFlags: { type: [String], default: undefined },
    // VOICE when the description started as a transcript the employee then reviewed.
    source: { type: String, enum: ['VOICE', 'TEXT'], default: 'TEXT' },
    // The recordings used for this ticket (their logs, never audio or transcript text), the
    // language Sarvam detected in the last one, and how much of the text the employee changed.
    voice: {
      transcriptions: [{ type: ObjectId, ref: 'TranscriptionLog' }],
      languageProbability: Number,
      editedPercent: Number,
    },
    // Chosen by the client once per draft, so a repeated submit returns the same ticket.
    clientRequestId: String,
    // Tickets sent together to several departments from one report share the first one's id.
    group: { type: ObjectId, ref: 'Ticket' },
    attachments: [attachmentSchema],
    category: { type: ObjectId, ref: 'Category' },
    department: { type: ObjectId, ref: 'Department' },
    // AUTO: assigned by the rules on submit; TRIAGE: sent to a person first.
    routing: { type: String, enum: TICKET_ROUTINGS, required: true },
    routingDetail: routingDetailSchema,
    priority: { type: String, enum: PRIORITIES, default: 'NORMAL' },
    firstAssignedAt: Date,
    status: { type: String, enum: TICKET_STATUSES, required: true },
    // Copied from the category; see Category.restricted.
    restricted: { type: Boolean, default: false },
    // The member of the department's staff who picked the ticket up and works on it.
    assignee: { type: ObjectId, ref: 'Employee' },
    // A pending (or the last) request to hand the ticket to another department.
    transfer: {
      status: { type: String, enum: ['PENDING', 'ACCEPTED', 'DECLINED', 'WITHDRAWN'] },
      fromDepartment: { type: ObjectId, ref: 'Department' },
      toDepartment: { type: ObjectId, ref: 'Department' },
      reason: String,
      requestedBy: { type: ObjectId, ref: 'Employee' },
      requestedAt: Date,
      decidedBy: { type: ObjectId, ref: 'Employee' },
      decidedAt: Date,
      decisionNote: String,
    },
    // SLA clocks in business minutes of the department's hours; see sla/clock.js.
    sla: {
      startedAt: Date,
      responseMinutes: Number,
      resolutionMinutes: Number,
      responseDueAt: Date,
      resolutionDueAt: Date,
      firstResponseAt: Date,
      pausedAt: Date, // set while waiting for the requester (information or confirmation)
      pausedMinutes: { type: Number, default: 0 },
      escalationLevel: { type: Number, default: 0 }, // 1: department staff, 2: also admins
      escalatedAt: Date,
      // When the department is warned that the resolution target is near (see warnAtPercent).
      warnAt: Date,
      warnedAt: Date,
    },
    resolution: { summary: String, by: { type: ObjectId, ref: 'Employee' }, at: Date },
    resolvedAt: Date,
    closedAt: Date,
    reopenCount: { type: Number, default: 0 },
    // The requester's optional rating (1–5) and comment when confirming the fix (pilot feedback).
    feedback: { rating: { type: Number, min: 1, max: 5 }, comment: String, at: Date },
    messages: [messageSchema],
    events: [eventSchema],
  },
  // Two people acting on the same ticket at once: the second save fails instead of silently
  // overwriting the first (answered with 409, reload and try again).
  { ...opts, optimisticConcurrency: true },
);
// Queue and list queries: requester's own tickets, department queue, triage/status views.
ticketSchema.index({ requester: 1, createdAt: -1 });
ticketSchema.index({ department: 1, status: 1, createdAt: -1 });
ticketSchema.index({ status: 1, createdAt: -1 });
ticketSchema.index({ createdAt: -1 });
// Work queue: delegated work, incoming transfers and the SLA sweep.
ticketSchema.index({ assignee: 1, status: 1 });
ticketSchema.index(
  { 'transfer.toDepartment': 1 },
  { partialFilterExpression: { 'transfer.status': 'PENDING' } },
);
ticketSchema.index({ status: 1, 'sla.resolutionDueAt': 1 });
// Linked tickets from one report.
ticketSchema.index({ group: 1 }, { partialFilterExpression: { group: { $type: 'objectId' } } });
// Reports: tickets closed in a period.
ticketSchema.index({ closedAt: 1 }, { partialFilterExpression: { closedAt: { $type: 'date' } } });
// The notification outbox (see OUTBOX).
ticketSchema.index(
  { 'events.outbox': 1 },
  { partialFilterExpression: { 'events.outbox': 'PENDING' } },
);
ticketSchema.index(
  { 'messages.outbox': 1 },
  { partialFilterExpression: { 'messages.outbox': 'PENDING' } },
);
// New events and messages that alert someone join the outbox in the same write.
ticketSchema.pre('save', function markOutbox() {
  for (const event of this.events)
    if (event.isNew && !event.outbox && NOTIFYING_EVENTS.has(event.action))
      event.outbox = 'PENDING';
  for (const message of this.messages)
    if (message.isNew && !message.outbox && NOTIFYING_MESSAGES.has(message.kind))
      message.outbox = 'PENDING';
});
ticketSchema.index(
  { requester: 1, clientRequestId: 1 },
  { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } },
);

// The API and worker register a listener that dispatches the outbox right after a save.
export const ticketHooks = { afterSave: null };
ticketSchema.post('save', (ticket) => {
  const waiting =
    ticket.events.some((e) => e.outbox === 'PENDING') ||
    ticket.messages.some((m) => m.outbox === 'PENDING');
  if (waiting) ticketHooks.afterSave?.(ticket._id);
});

export const Ticket = model('Ticket', ticketSchema);

// One run per uploaded HR file: the parsed rows, the column mapping, the preview shown to the
// admin and the committed result. Kept as the import's audit record.
export const ImportRun = model(
  'ImportRun',
  new Schema(
    {
      kind: { type: String, enum: ['EMPLOYEES'], required: true },
      status: {
        type: String,
        enum: ['UPLOADED', 'PREVIEWED', 'COMMITTING', 'COMMITTED', 'FAILED', 'DISCARDED'],
        required: true,
      },
      fileName: String,
      fileSize: Number,
      checksum: { type: String, required: true },
      headers: [String],
      rows: [[String]],
      rowNumbers: [Number],
      mapping: Mixed,
      options: Mixed,
      preview: Mixed,
      result: Mixed,
      failure: String,
      uploadedBy: { type: ObjectId, ref: 'Employee' },
      previewedBy: { type: ObjectId, ref: 'Employee' },
      committedBy: { type: ObjectId, ref: 'Employee' },
      committedAt: Date,
    },
    { ...opts, collection: 'import_runs' },
  )
    .index({ createdAt: -1 })
    .index({ checksum: 1, status: 1 }),
);

// Who changed which master record, when, and why.
export const AuditEvent = model(
  'AuditEvent',
  new Schema(
    {
      at: { type: Date, default: Date.now },
      actor: { type: ObjectId, ref: 'Employee' },
      action: { type: String, required: true },
      entity: { type: String, required: true },
      entityId: ObjectId,
      changes: Mixed,
      reason: String,
      importRun: { type: ObjectId, ref: 'ImportRun' },
    },
    { collection: 'audit_events' },
  )
    .index({ entity: 1, entityId: 1, at: -1 })
    .index({ at: -1 })
    .index({ action: 1, at: -1 }),
);

export const TRANSCRIPTION_OUTCOMES = [
  'OK',
  'NO_SPEECH',
  'AUDIO_REJECTED', // refused before calling Sarvam: unreadable, too long or too short
  'PAUSED', // not sent: voice paused after an invalid key or exhausted credits
  'NOT_CONFIGURED',
  'INVALID_AUDIO',
  'AUTH',
  'QUOTA',
  'RATE_LIMIT',
  'UPSTREAM',
  'REJECTED',
  'TIMEOUT',
  'NETWORK',
  'BAD_RESPONSE',
];

// One row per transcription request: operational metadata for the usage page and audits.
// Never the audio or the transcript text.
export const TranscriptionLog = model(
  'TranscriptionLog',
  new Schema(
    {
      at: { type: Date, default: Date.now },
      employee: { type: ObjectId, ref: 'Employee' },
      outcome: { type: String, enum: TRANSCRIPTION_OUTCOMES, required: true },
      mediaType: String,
      bytes: Number,
      durationSeconds: Number,
      languageRequested: String,
      mode: String,
      keyterms: Number,
      languageDetected: String,
      languageProbability: Number,
      transcriptChars: Number,
      attempts: Number,
      latencyMs: Number,
      vendorStatus: Number,
      vendorCode: String,
      vendorRequestId: String,
      ticket: { type: ObjectId, ref: 'Ticket' },
    },
    { collection: 'transcription_logs' },
  )
    .index({ at: -1 })
    .index({ employee: 1, at: -1 }),
);

// Small named settings changed by admins, e.g. the speech keyterms.
export const Setting = model(
  'Setting',
  new Schema(
    {
      _id: String,
      value: Mixed,
      updatedBy: { type: ObjectId, ref: 'Employee' },
    },
    { timestamps: true, collection: 'settings' },
  ),
);

// Every saved version of an admin setting, with who saved it and why (settings/store.js).
export const SettingVersion = model(
  'SettingVersion',
  new Schema(
    {
      setting: { type: String, required: true },
      version: { type: Number, required: true },
      value: Mixed,
      editor: { type: ObjectId, ref: 'Employee' },
      reason: String,
      at: { type: Date, default: Date.now },
    },
    { collection: 'setting_versions' },
  ).index({ setting: 1, version: -1 }, { unique: true }),
);

// A numbered snapshot of the routing settings and the active categories' rules. A new version
// is published whenever either changes; every ticket records the version that routed it.
export const RoutingRuleset = model(
  'RoutingRuleset',
  new Schema(
    {
      version: { type: Number, required: true, unique: true },
      hash: { type: String, required: true },
      settings: Mixed,
      categories: Mixed,
      createdBy: { type: ObjectId, ref: 'Employee' },
      reason: String,
      createdAt: { type: Date, default: Date.now },
    },
    { collection: 'routing_rulesets' },
  ),
);

export const ROUTING_EXAMPLE_SOURCES = [
  'TRIAGE',
  'OVERRIDE',
  'TRANSFER',
  'REVIEW',
  'IMPORT',
  'MANUAL',
];

// The test corpus: issue texts with the department that should receive them. Triage decisions,
// overrides and reviews add to it, so rule changes can be measured before they go live.
export const RoutingExample = model(
  'RoutingExample',
  new Schema(
    {
      text: { type: String, required: true, maxlength: 5000 },
      department: { type: ObjectId, ref: 'Department', required: true },
      category: { type: ObjectId, ref: 'Category' },
      source: { type: String, enum: ROUTING_EXAMPLE_SOURCES, required: true },
      ticket: { type: ObjectId, ref: 'Ticket' },
      note: { type: String, maxlength: 500 },
      addedBy: { type: ObjectId, ref: 'Employee' },
      active: { type: Boolean, default: true },
    },
    { ...opts, collection: 'routing_examples' },
  )
    .index(
      { ticket: 1 },
      { unique: true, partialFilterExpression: { ticket: { $type: 'objectId' } } },
    )
    .index({ createdAt: -1 }),
);

// One alert for one person: in the app (always) and on WhatsApp (when switched on, with an
// approved template and a verified number). WhatsApp rows track delivery through WATI.
export const NOTIFICATION_CHANNELS = ['IN_APP', 'WHATSAPP'];
export const WHATSAPP_STATUSES = [
  'PENDING', // waiting to be sent (or to be retried at nextAttemptAt)
  'SENDING', // claimed by the worker
  'UNCERTAIN', // the request timed out or WATI answered 5xx: it may or may not have been sent
  'ACCEPTED', // WATI accepted the request; not yet known to be sent or delivered
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'SKIPPED', // not sent: no verified number, opted out, or WhatsApp switched off
];
export const Notification = model(
  'Notification',
  new Schema(
    {
      // ticket + source record + kind + recipient + channel: dispatching twice creates nothing.
      dedupeKey: { type: String, required: true },
      kind: { type: String, required: true },
      channel: { type: String, enum: NOTIFICATION_CHANNELS, required: true },
      recipient: { type: ObjectId, ref: 'Employee', required: true },
      ticket: { type: ObjectId, ref: 'Ticket' },
      ticketNumber: String,
      department: String,
      // IN_APP rows are DELIVERED when created; readAt marks them read.
      status: { type: String, required: true },
      readAt: Date,
      // WhatsApp only.
      template: String,
      to: String,
      attempts: { type: Number, default: 0 },
      nextAttemptAt: Date,
      claimedAt: Date,
      lastAttemptAt: Date,
      error: String,
      provider: {
        broadcastId: String,
        whatsappMessageId: String,
        status: String,
        statusAt: Date,
        failedCode: String,
        failedDetail: String,
      },
      acceptedAt: Date,
      deliveredAt: Date,
      failedAt: Date,
    },
    { ...opts, collection: 'notifications' },
  )
    .index({ dedupeKey: 1 }, { unique: true })
    .index({ recipient: 1, channel: 1, createdAt: -1 })
    .index({ channel: 1, status: 1, nextAttemptAt: 1 })
    .index({ createdAt: -1 })
    .index(
      { 'provider.whatsappMessageId': 1 },
      { partialFilterExpression: { 'provider.whatsappMessageId': { $type: 'string' } } },
    ),
);

// Webhook deliveries already handled, so a repeated callback changes nothing. Kept 30 days.
export const WebhookEvent = model(
  'WebhookEvent',
  new Schema(
    {
      _id: String, // hash of the fields that identify the delivery report
      provider: { type: String, required: true },
      eventType: String,
      notification: { type: ObjectId, ref: 'Notification' },
      // true: applied to a message; false: a status report for no known message; unset: ignored.
      matched: Boolean,
      receivedAt: { type: Date, default: Date.now },
    },
    { collection: 'webhook_events' },
  ).index({ receivedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 }),
);
