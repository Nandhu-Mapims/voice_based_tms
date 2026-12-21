// The pilot and routing evaluation report (plan Phase 10): one Markdown page for the daily
// misroute review and for the go-live decision. It counts everything opened in the period; it
// never prints issue text, names or phone numbers, only ticket numbers, departments and figures.
// Feedback comments are shown only for unrestricted tickets, and withheld when they look like
// they contain a patient identifier.
import { privacyFlags } from '../privacy.js';
import {
  Department,
  OPEN_TICKET_STATUSES,
  RoutingRuleset,
  Ticket,
  TranscriptionLog,
} from '../models.js';
import { ticketReport } from '../reports/metrics.js';
import { istDate, parseReportQuery } from '../reports/query.js';
import { UNOWNED_REASONS, unownedTickets } from '../tickets/unowned.js';

const MAX_TICKETS = 20_000;
const rate = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
const pct = (value) => (value === null || value === undefined ? '–' : `${value} %`);
const hours = (value) => (value === null || value === undefined ? '–' : `${value} h`);

/**
 * @param {{ from?: string, to?: string, now?: Date }} options  YYYY-MM-DD in India time
 */
export async function pilotReport({ from, to, now = new Date() } = {}) {
  const parsed = parseReportQuery({ from, to }, now);
  const period = { createdAt: { $gte: parsed.from, $lt: parsed.to } };
  // The operator's view: every ticket, restricted ones included, as figures only.
  const scope = { admin: true, departments: [], filter: {} };

  const departments = await Department.find({ receivesTickets: true }).select('name code').lean();
  const names = new Map(departments.map((d) => [String(d._id), d.name]));
  const name = (id) => (id ? (names.get(String(id)) ?? '(inactive department)') : '–');

  const overall = await ticketReport(scope, parsed, now);
  const perDepartment = [];
  for (const department of departments) {
    const one = await ticketReport(
      scope,
      { ...parsed, dimensions: { ...parsed.dimensions, department: department._id } },
      now,
    );
    if (one.totals.opened) perDepartment.push({ department: department.name, ...one.totals });
  }

  const tickets = await Ticket.find(period)
    .select(
      'number status routing department restricted source createdAt routingDetail.reason routingDetail.overridden routingDetail.suggestion.department routingDetail.chosen routingDetail.review.verdict events.action feedback',
    )
    .sort({ createdAt: 1 })
    .limit(MAX_TICKETS)
    .lean();

  const triageReasons = {};
  for (const t of tickets.filter((x) => x.routing === 'TRIAGE')) {
    const reason = t.routingDetail?.reason ?? 'UNKNOWN';
    triageReasons[reason] = (triageReasons[reason] ?? 0) + 1;
  }

  // Misroutes: an admin moved an automatic or employee-chosen assignment, a reviewer marked it wrong, or the
  // department passed it on through an accepted transfer.
  const misroutes = tickets
    .map((t) => {
      const kinds = [];
      if (t.routingDetail?.overridden) kinds.push('admin moved it');
      if (t.routingDetail?.review?.verdict === 'WRONG') kinds.push('review: wrong');
      if (t.events?.some((e) => e.action === 'TRANSFER_ACCEPTED')) kinds.push('transferred');
      return kinds.length
        ? {
            number: t.number,
            date: istDate(t.createdAt),
            routing: t.routing,
            suggested: name(t.routingDetail?.suggestion?.department),
            now: name(t.department),
            how: kinds.join(', '),
          }
        : null;
    })
    .filter(Boolean);

  const rulesets = await RoutingRuleset.find(period)
    .select('version reason createdAt')
    .sort({ version: 1 })
    .lean();
  const unowned = await unownedTickets({ now, filter: period, limit: 500 });

  const rated = tickets.filter((t) => t.feedback?.rating);
  const distribution = [1, 2, 3, 4, 5].map(
    (n) => rated.filter((t) => t.feedback.rating === n).length,
  );
  const comments = tickets
    .filter((t) => t.feedback?.comment)
    .map((t) => ({
      number: t.number,
      rating: t.feedback.rating ?? null,
      text: t.restricted
        ? '(restricted ticket: comment not shown)'
        : privacyFlags(t.feedback.comment).length
          ? '(withheld: may contain a patient identifier)'
          : t.feedback.comment.replace(/\s+/g, ' ').slice(0, 300),
    }));
  const closedByEmployee = tickets.filter((t) => t.events?.some((e) => e.action === 'CLOSED'));

  const voiceLogs = await TranscriptionLog.aggregate([
    { $match: { at: { $gte: parsed.from, $lt: parsed.to } } },
    { $group: { _id: '$outcome', count: { $sum: 1 } } },
  ]);
  const voiceOutcomes = Object.fromEntries(voiceLogs.map((v) => [v._id, v.count]));
  const voiceRequests = voiceLogs.reduce((sum, v) => sum + v.count, 0);

  return {
    from: parsed.fromDate,
    to: parsed.toDate,
    generatedAt: now,
    truncated: tickets.length === MAX_TICKETS,
    totals: overall.totals,
    perDepartment,
    openNow: tickets.filter((t) => OPEN_TICKET_STATUSES.includes(t.status)).length,
    triageNow: tickets.filter((t) => t.status === 'TRIAGE').length,
    routing: {
      total: tickets.length,
      auto: tickets.filter((t) => t.routing === 'AUTO').length,
      employee: tickets.filter((t) => t.routing === 'EMPLOYEE').length,
      // Employees who kept the suggested department, of those who had one to keep or change.
      suggestionKept: tickets.filter((t) => t.routingDetail?.chosen?.agreed).length,
      suggestionChanged: tickets.filter(
        (t) =>
          t.routingDetail?.chosen && !t.routingDetail.chosen.agreed && t.routingDetail.suggestion,
      ).length,
      triage: tickets.filter((t) => t.routing === 'TRIAGE').length,
      triageReasons,
      misroutes,
      rulesets,
    },
    unowned,
    feedback: {
      closedByEmployee: closedByEmployee.length,
      rated: rated.length,
      average: rated.length
        ? Math.round((rated.reduce((s, t) => s + t.feedback.rating, 0) / rated.length) * 10) / 10
        : null,
      distribution,
      comments,
    },
    voice: { requests: voiceRequests, outcomes: voiceOutcomes },
    gate: { unownedCases: unowned.total, pass: unowned.total === 0 },
  };
}

const table = (head, rows) =>
  rows.length
    ? [
        `| ${head.join(' | ')} |`,
        `| ${head.map(() => '---').join(' | ')} |`,
        ...rows.map((r) => `| ${r.map((c) => String(c ?? '–').replace(/\|/g, '/')).join(' | ')} |`),
      ].join('\n')
    : '_None._';

export function pilotMarkdown(r) {
  const t = r.totals;
  const auto = rate(r.routing.auto, r.routing.total);
  return [
    `# Pilot report, ${r.from} to ${r.to}`,
    '',
    `Generated ${r.generatedAt.toISOString()} from the live database. Figures only: no issue text, names or phone numbers.${r.truncated ? ' **Only the first 20 000 tickets were read.**' : ''}`,
    '',
    '## Gate: unowned cases',
    '',
    r.gate.pass
      ? '**PASS**: every ticket opened in the period is with a department that has active staff, and none has waited in triage too long.'
      : `**FAIL**: ${r.gate.unownedCases} ticket(s) opened in the period have nobody working on them.`,
    '',
    table(
      ['Ticket', 'Department', 'Status', 'Why'],
      r.unowned.tickets.map((u) => [u.number, u.department, u.status, UNOWNED_REASONS[u.reason]]),
    ),
    '',
    '## Volume and service',
    '',
    `- Opened: ${t.opened} (${t.voice} by voice, ${rate(t.voice, t.opened) ?? 0} %); closed in the period: ${t.closed}; still open: ${r.openNow}; in triage now: ${r.triageNow}`,
    `- Median first response ${hours(t.firstResponseHours)}, median resolution ${hours(t.resolutionHours)}`,
    `- SLA: ${t.sla.met} met, ${t.sla.missed} missed of ${t.sla.withTargets} with targets (missed ${pct(t.sla.missedRate)}); overdue now: ${t.sla.overdue}`,
    `- Reopened: ${t.reopen.reopened} of ${t.reopen.resolved} resolved (${pct(t.reopen.rate)}); transferred: ${t.transfer.transferred}`,
    '',
    table(
      ['Department', 'Opened', 'Voice', 'SLA met', 'SLA missed', 'Reopened', 'Transferred'],
      r.perDepartment.map((d) => [
        d.department,
        d.opened,
        d.voice,
        d.sla.met,
        d.sla.missed,
        d.reopen.reopened,
        d.transfer.transferred,
      ]),
    ),
    '',
    '## Routing',
    '',
    `- Chosen by the employee: ${r.routing.employee}; automatic: ${r.routing.auto} (${pct(auto)}); triage: ${r.routing.triage}`,
    `- Suggested department kept by the employee: ${r.routing.suggestionKept}; changed: ${r.routing.suggestionChanged}`,
    `- Triage reasons: ${
      Object.entries(r.routing.triageReasons)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }`,
    `- Misroutes (moved by an admin, marked wrong in review, or transferred): ${r.routing.misroutes.length}`,
    '',
    table(
      ['Ticket', 'Opened', 'Routing', 'Rules suggested', 'Now with', 'How it was found'],
      r.routing.misroutes.map((m) => [m.number, m.date, m.routing, m.suggested, m.now, m.how]),
    ),
    '',
    `Routing rule versions published in the period: ${
      r.routing.rulesets
        .map((v) => `v${v.version} (${istDate(v.createdAt)}${v.reason ? `, ${v.reason}` : ''})`)
        .join('; ') || 'none'
    }`,
    '',
    '## Employee feedback',
    '',
    `- Closed by the employee's confirmation: ${r.feedback.closedByEmployee}; rated: ${r.feedback.rated}; average ${r.feedback.average ?? '–'} of 5`,
    `- Ratings 1–5: ${r.feedback.distribution.join(' / ')}`,
    '',
    table(
      ['Ticket', 'Rating', 'Comment'],
      r.feedback.comments.map((c) => [c.number, c.rating, c.text]),
    ),
    '',
    '## Voice',
    '',
    `- Transcription requests: ${r.voice.requests}; outcomes: ${
      Object.entries(r.voice.outcomes)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }`,
    '',
  ].join('\n');
}
