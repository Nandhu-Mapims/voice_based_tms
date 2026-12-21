// Routing quality: live metrics from tickets, and evaluation of the rules against the corpus.
// Release thresholds are agreed with the pilot owners from these figures; none is built in.
import { Ticket } from '../models.js';
import { routeText } from './engine.js';

const MAX_TICKETS = 50000;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

const minutes = (values) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    count: sorted.length,
    medianMinutes: percentile(sorted, 0.5),
    p90Minutes: percentile(sorted, 0.9),
  };
};
const rate = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

/** Routing figures for tickets created in the last `days` days. */
export async function routingMetrics({ days, now = new Date() }) {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const tickets = await Ticket.find({ createdAt: { $gte: since } })
    .select(
      'routing status department createdAt firstAssignedAt routingDetail.reason routingDetail.overridden routingDetail.suggestion.department routingDetail.chosen routingDetail.review.verdict',
    )
    .limit(MAX_TICKETS)
    .lean();

  const auto = tickets.filter((t) => t.routing === 'AUTO');
  const byEmployee = tickets.filter((t) => t.routing === 'EMPLOYEE');
  // Employees shown a suggestion: how often they kept it. A low figure means the rules are off.
  const offered = tickets.filter(
    (t) => t.routingDetail?.chosen && t.routingDetail?.suggestion?.department,
  );
  const kept = offered.filter((t) => t.routingDetail.chosen.agreed);
  const triaged = tickets.filter((t) => t.routing === 'TRIAGE');
  const byReason = {};
  for (const t of triaged) {
    const reason = t.routingDetail?.reason ?? 'UNKNOWN';
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }

  // An automatic assignment is known to be wrong when an admin moved it or a reviewer said so.
  const overridden = auto.filter((t) => t.routingDetail?.overridden);
  const reviewed = auto.filter((t) => t.routingDetail?.review?.verdict);
  const checked = auto.filter(
    (t) => t.routingDetail?.overridden || t.routingDetail?.review?.verdict,
  );
  const wrong = checked.filter(
    (t) => t.routingDetail?.overridden || t.routingDetail?.review?.verdict === 'WRONG',
  );

  // In suggest mode: how often the person in triage chose the department the rules suggested.
  const decided = triaged.filter((t) => t.routingDetail?.suggestion?.department && t.department);
  const agreed = decided.filter(
    (t) => String(t.routingDetail.suggestion.department) === String(t.department),
  );

  const waits = (list) =>
    minutes(
      list
        .filter((t) => t.firstAssignedAt)
        .map((t) => Math.max(0, (t.firstAssignedAt - t.createdAt) / 60000)),
    );

  return {
    days,
    since,
    total: tickets.length,
    truncated: tickets.length === MAX_TICKETS,
    autoRouted: auto.length,
    autoPercent: rate(auto.length, tickets.length),
    employeeRouted: byEmployee.length,
    employeePercent: rate(byEmployee.length, tickets.length),
    employeeMoved: byEmployee.filter((t) => t.routingDetail?.overridden).length,
    suggestionsOffered: offered.length,
    suggestionKeptPercent: rate(kept.length, offered.length),
    triaged: triaged.length,
    triagePercent: rate(triaged.length, tickets.length),
    waitingInTriage: tickets.filter((t) => t.status === 'TRIAGE').length,
    triageReasons: byReason,
    overrides: overridden.length,
    overridePercent: rate(overridden.length, auto.length),
    reviewedAuto: reviewed.length,
    checkedAuto: checked.length,
    wrongOwner: wrong.length,
    wrongOwnerPercent: rate(wrong.length, checked.length),
    autoAccuracyPercent: checked.length
      ? rate(checked.length - wrong.length, checked.length)
      : null,
    suggestionsDecided: decided.length,
    suggestionAgreementPercent: rate(agreed.length, decided.length),
    timeToFirstAssignment: { all: waits(tickets), triaged: waits(triaged) },
  };
}

/**
 * Runs the corpus through compiled rules. An example counts as CORRECT or WRONG when the rules
 * would assign it, and TRIAGE otherwise (with whether the suggestion was right).
 */
export function evaluateCorpus(compiled, examples) {
  const rows = examples.map((example) => {
    const result = routeText(compiled, example.text);
    const expected = String(example.department);
    const proposed = result.suggestion?.departmentId ?? null;
    return {
      id: String(example._id),
      text: example.text,
      expected,
      proposed,
      proposedName: result.suggestion?.departmentName ?? null,
      outcome:
        result.decision === 'AUTO' ? (proposed === expected ? 'CORRECT' : 'WRONG') : 'TRIAGE',
      reason: result.reason,
      candidates: result.candidates.map((c) => `${c.departmentName} ${c.score}`).join(', '),
    };
  });
  const count = (outcome) => rows.filter((row) => row.outcome === outcome).length;
  const auto = count('CORRECT') + count('WRONG');
  const reasons = {};
  for (const row of rows) if (row.reason) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
  return {
    summary: {
      total: rows.length,
      auto,
      autoPercent: rate(auto, rows.length),
      correct: count('CORRECT'),
      wrong: count('WRONG'),
      accuracyPercent: rate(count('CORRECT'), auto),
      triage: count('TRIAGE'),
      triageReasons: reasons,
      suggestionRightPercent: rate(
        rows.filter((row) => row.proposed === row.expected).length,
        rows.length,
      ),
    },
    rows,
  };
}

export const REVIEW_KINDS = ['AUTO', 'TRIAGE'];

/** A random sample of not-yet-reviewed tickets routed automatically, or through triage. */
export async function reviewSample({ kind, days, size, now = new Date() }) {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const match = {
    createdAt: { $gte: since },
    routing: kind,
    'routingDetail.review.at': { $exists: false },
    // Reviewers read the text; restricted tickets (payroll and the like) stay out of the sample.
    restricted: { $ne: true },
  };
  // A triaged ticket is worth reviewing once someone has decided where it goes.
  if (kind === 'TRIAGE') match.department = { $exists: true };
  const sampled = await Ticket.aggregate([
    { $match: match },
    { $sample: { size } },
    { $project: { _id: 1 } },
  ]);
  return Ticket.find({ _id: { $in: sampled.map((t) => t._id) } })
    .select(
      'number description createdAt routing status department category routingDetail priority',
    )
    .populate('department', 'name')
    .populate('category', 'name')
    .populate('routingDetail.suggestion.department', 'name')
    .lean();
}
