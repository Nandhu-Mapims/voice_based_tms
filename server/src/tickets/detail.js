// The ticket as each person may see it. The requester sees public messages and events only; the
// department sees everything; an admin not involved in a restricted ticket sees its routing data
// but not what it says.
import { MAX_REQUESTER_ATTACHMENTS, MAX_TICKET_ATTACHMENTS, Ticket } from '../models.js';
import { slaPolicy } from '../sla/policy.js';
import { slaView } from '../sla/service.js';
import { relationTo, sameId, workAccess } from './access.js';
import { allowedActions } from './workflow.js';
import { ticketRecordings } from '../speech/recordings.js';

export const RESTRICTED_TEXT = 'Restricted ticket: only the receiving department can read it.';

const POPULATE = [
  {
    path: 'requester',
    select: 'employeeId name department',
    populate: { path: 'department', select: 'name' },
  },
  { path: 'department', select: 'name serviceHours' },
  { path: 'category', select: 'name restricted' },
  { path: 'assignee', select: 'name employeeId' },
  { path: 'events.by', select: 'name' },
  { path: 'messages.by', select: 'name' },
  { path: 'transfer.toDepartment', select: 'name' },
  { path: 'transfer.fromDepartment', select: 'name' },
  { path: 'transfer.requestedBy', select: 'name' },
  { path: 'routingDetail.suggestion.department', select: 'name' },
  { path: 'routingDetail.suggestion.category', select: 'name' },
  { path: 'routingDetail.chosen.department', select: 'name' },
  { path: 'routingDetail.review.by', select: 'name' },
  { path: 'routingDetail.review.department', select: 'name' },
];

function routingInfo(detail, routing, masked) {
  if (!detail) return null;
  const { suggestion, review, classifier } = detail;
  return {
    rulesetVersion: detail.rulesetVersion ?? null,
    mode: detail.mode ?? null,
    decision: detail.decision ?? routing,
    reason: detail.reason ?? null,
    suggestion: suggestion?.department && {
      source: suggestion.source,
      department: { _id: suggestion.department._id, name: suggestion.department.name },
      category: suggestion.category && {
        _id: suggestion.category._id,
        name: suggestion.category.name,
      },
    },
    // The matched words and places would reveal what a restricted ticket says.
    candidates: masked
      ? []
      : (detail.candidates ?? []).map((c) => ({
          departmentId: c.departmentId,
          departmentName: c.departmentName,
          score: c.score,
          categories: c.categories,
        })),
    issues: detail.issues ?? null,
    location: masked ? [] : (detail.location ?? []),
    priorityReasons: masked ? [] : (detail.priorityReasons ?? []),
    emergency:
      !masked && (detail.emergency?.terms?.length || detail.emergency?.ai)
        ? { terms: [...(detail.emergency.terms ?? [])], ai: Boolean(detail.emergency.ai) }
        : null,
    classifier: masked ? null : (classifier ?? null),
    // The department the employee confirmed (agreed) or picked instead of the suggestion.
    chosen: detail.chosen?.department && {
      department: { _id: detail.chosen.department._id, name: detail.chosen.department.name },
      agreed: Boolean(detail.chosen.agreed),
    },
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

/**
 * @param {import('mongoose').Document} ticket
 * @param {ReturnType<typeof import('./access.js').relationTo>} relation
 * @param {object} employee
 */
/**
 * The other tickets sent from the same report to other departments. One the viewer may open is
 * linked; one they may not keeps its number, department and status, unless it is restricted.
 */
async function linkedTickets(ticket, employee) {
  const others = await Ticket.find({ group: ticket.group, _id: { $ne: ticket._id } })
    .sort({ createdAt: 1 })
    .select('number status department restricted requester assignee transfer')
    .populate('department', 'name');
  if (!others.length) return [];
  const { members } = await workAccess(employee);
  return others.flatMap((other) => {
    const relation = relationTo(other, employee, members);
    const open = relation.canRead && !relation.masked;
    if (!open && other.restricted) return [];
    return [
      {
        _id: open ? other._id : undefined,
        number: other.number,
        status: other.status,
        department: other.department?.name ?? null,
      },
    ];
  });
}

export async function ticketDetail(ticket, relation, employee, now = new Date()) {
  await ticket.populate(POPULATE);
  const policy = await slaPolicy();
  const data = ticket.toObject();
  const { masked } = relation;
  // The requester-only view: someone who is neither on the department's staff nor an admin.
  const publicOnly =
    !relation.staff && !relation.member && !relation.admin && !relation.transferTarget;
  const actions = allowedActions(ticket, relation, {
    now,
    reopenWindowDays: policy.reopenWindowDays,
  });
  const mine = (data.attachments ?? []).filter((a) => sameId(a.by, employee._id)).length;
  const linked = data.group ? await linkedTickets(ticket, employee) : [];

  const events = (data.events ?? [])
    .filter((event) => !(publicOnly && event.internal))
    .filter((event) => !(masked && event.internal))
    .map(({ at, action, note, by, from, to, internal, privateNote }) => ({
      at,
      action,
      by: by?.name ?? null,
      note: (publicOnly || masked) && (privateNote || internal) ? null : (note ?? null),
      // Old and new values are for the department's staff, not the requester.
      ...(publicOnly ? {} : { from: from ?? null, to: to ?? null }),
      internal: Boolean(internal),
    }));

  return {
    _id: data._id,
    number: data.number,
    status: data.status,
    routing: data.routing,
    restricted: Boolean(data.restricted),
    masked,
    description: masked ? RESTRICTED_TEXT : data.description,
    summary: masked ? null : (data.summary ?? null),
    translation: masked ? null : (data.translation ?? null),
    // The employee's own voice, in the order spoken: played on the ticket page.
    recordings: masked ? [] : await ticketRecordings(data),
    languageCode: data.languageCode,
    location: masked ? null : data.location,
    startedWhen: masked ? null : data.startedWhen,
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
    assignee: publicOnly
      ? undefined
      : data.assignee && { _id: data.assignee._id, name: data.assignee.name },
    transfer:
      publicOnly || !data.transfer?.status
        ? undefined
        : {
            status: data.transfer.status,
            from: data.transfer.fromDepartment?.name ?? null,
            to: data.transfer.toDepartment && {
              _id: data.transfer.toDepartment._id,
              name: data.transfer.toDepartment.name,
            },
            reason: masked ? null : data.transfer.reason,
            requestedBy: data.transfer.requestedBy?.name ?? null,
            requestedAt: data.transfer.requestedAt,
            decisionNote: masked ? null : (data.transfer.decisionNote ?? null),
          },
    resolution:
      data.resolution?.summary && !masked
        ? { summary: data.resolution.summary, at: data.resolution.at }
        : null,
    reopenCount: data.reopenCount ?? 0,
    feedback:
      data.feedback?.at && !masked
        ? {
            rating: data.feedback.rating ?? null,
            comment: data.feedback.comment ?? null,
            at: data.feedback.at,
          }
        : null,
    // The text looked like it held a patient identifier when it was sent.
    privacyFlags: masked ? [] : (data.privacyFlags ?? []),
    closedAt: data.closedAt ?? null,
    // When a resolved ticket will close by itself, if management switched that on.
    autoCloseAt:
      data.status === 'RESOLVED' && policy.autoCloseResolvedAfterDays && data.resolvedAt
        ? new Date(data.resolvedAt.getTime() + policy.autoCloseResolvedAfterDays * 86400000)
        : null,
    reopenUntil:
      data.status === 'CLOSED' && data.closedAt && policy.reopenWindowDays
        ? new Date(data.closedAt.getTime() + policy.reopenWindowDays * 86400000)
        : null,
    attachments: masked
      ? []
      : (data.attachments ?? [])
          .filter((a) => !(publicOnly && a.internal))
          .map(({ fileId, name, contentType, size, at, internal }) => ({
            fileId,
            name,
            contentType,
            size,
            at,
            internal: Boolean(internal),
          })),
    messages: masked
      ? []
      : (data.messages ?? [])
          // Internal notes never reach whoever raised the ticket, even when they are on the
          // department's staff or an admin (user decision, December 2026).
          .filter((m) => !((publicOnly || relation.requester) && m.internal))
          .map(({ _id, at, kind, body, internal, by }) => ({
            _id,
            at,
            kind,
            body,
            internal: Boolean(internal),
            by: by?.name ?? null,
          })),
    events,
    linked,
    actions,
    canAttach:
      !masked &&
      !['CLOSED', 'CANCELLED'].includes(data.status) &&
      (data.attachments?.length ?? 0) < MAX_TICKET_ATTACHMENTS &&
      (relation.staff ||
        relation.member ||
        (relation.requester && mine < MAX_REQUESTER_ATTACHMENTS)),
    canAttachInternal: (relation.staff || relation.member) && !masked,
    canRoute:
      relation.admin &&
      ['TRIAGE', 'ASSIGNED', 'IN_PROGRESS', 'INFO_REQUESTED'].includes(data.status),
    // The priority is the employee's own choice on the form (user decision, December 2026), so
    // they see it too; only the people handling the ticket see the clocks and the routing.
    priority: data.priority ?? 'NORMAL',
    sla: publicOnly ? undefined : slaView(ticket, now),
    routingInfo: publicOnly ? undefined : routingInfo(data.routingDetail, data.routing, masked),
  };
}
