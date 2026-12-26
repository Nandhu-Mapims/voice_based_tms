// Loads the live rules, keeps the numbered ruleset versions in step with them, and turns a
// routing decision into ticket fields.
import crypto from 'node:crypto';
import { Category, Department, RoutingRuleset, Setting } from '../models.js';
import { askClassifier } from './classifier.js';
import { compileRules, PRIORITIES, routeText } from './engine.js';
import { staffedDepartments } from './staff.js';
import { DEFAULT_ROUTING_SETTINGS } from './settings.js';
import { saveSetting } from '../settings/store.js';

const SETTINGS_ID = 'routing.settings';
// Reasons where a second opinion can help; the others are policy, not uncertainty.
// The rules found no single department. With several issues the classifier reads the whole text
// and may still see one problem ("no pipe damage, the water is standing: housekeeping").
const CLASSIFIER_REASONS = ['NO_MATCH', 'LOW_SCORE', 'AMBIGUOUS', 'MULTIPLE_ISSUES'];
const TAMIL_SCRIPT = /\p{Script=Tamil}/u;

export async function routingSettings() {
  const stored = await Setting.findById(SETTINGS_ID).lean();
  return { ...structuredClone(DEFAULT_ROUTING_SETTINGS), ...(stored?.value ?? {}) };
}

export async function saveRoutingSettings(settings, actor, reason) {
  await saveSetting(SETTINGS_ID, settings, { actor, reason });
}

/** Active categories with their department and whether it has staff, in engine form. */
async function liveCategories() {
  const categories = await Category.find({ active: true })
    .sort({ code: 1 })
    .populate('department')
    .lean();
  const staffed = await staffedDepartments(categories.map((c) => c.department).filter(Boolean));
  return categories
    .filter((c) => c.department)
    .map((c) => {
      return {
        id: String(c._id),
        code: c.code,
        name: c.name,
        keywords: c.keywords ?? [],
        autoRoute: c.autoRoute !== false,
        priority: c.priority ?? 'NORMAL',
        restricted: Boolean(c.restricted),
        department: {
          id: String(c.department._id),
          code: c.department.code,
          name: c.department.name,
          staffed: staffed.has(String(c.department._id)),
        },
      };
    });
}

// JSON with sorted keys, so the same rules always give the same hash.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}

// What a version captures. Whether a department has staff is not part of it: that changes with
// every HR import.
const snapshotOf = (categories) =>
  // Restriction decides who reads a ticket, not where it goes, so it is not part of the version.
  categories.map(({ id, code, name, keywords, autoRoute, priority, department }) => ({
    id,
    code,
    name,
    keywords,
    autoRoute,
    priority,
    department: department.id,
    departmentCode: department.code,
  }));

async function publishIfChanged({ settings, snapshot, actor, reason }) {
  const hash = crypto.createHash('sha256').update(canonical({ settings, snapshot })).digest('hex');
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await RoutingRuleset.findOne()
      .sort({ version: -1 })
      .select('version hash createdAt createdBy reason')
      .lean();
    if (latest?.hash === hash) return latest;
    try {
      const created = await RoutingRuleset.create({
        version: (latest?.version ?? 0) + 1,
        hash,
        settings,
        categories: snapshot,
        createdBy: actor,
        reason:
          reason ??
          (latest ? 'Categories changed outside the admin screens (e.g. a seed)' : 'First version'),
      });
      return created.toObject();
    } catch (err) {
      // Another request published the same or a newer version at the same moment.
      if (err.code !== 11000) throw err;
    }
  }
  throw new Error('Could not publish the routing rules');
}

/**
 * The rules in force now. If the settings or categories changed since the last version, a new
 * version is published first (with `actor` and `reason` when an admin made the change).
 */
export async function currentRules({ actor, reason } = {}) {
  const [settings, categories] = await Promise.all([routingSettings(), liveCategories()]);
  const ruleset = await publishIfChanged({
    settings,
    snapshot: snapshotOf(categories),
    actor,
    reason,
  });
  return { ruleset, settings, categories, compiled: compileRules({ settings, categories }) };
}

/**
 * The classifier is asked when the rules are unsure, and also when they found no place in English
 * (it writes the place in English). The intake form and the submitted ticket use the same test,
 * so the submit usually finds the form's answer in the cache.
 */
function wantsClassifier(result) {
  const places = result.location.filter((place) => !TAMIL_SCRIPT.test(place));
  return CLASSIFIER_REASONS.includes(result.reason) || !places.length;
}

/**
 * A classifier that read the whole text and points to another department than the keyword rules
 * wins: keywords miss negation ("no pipe damage") and the department the employee names. It is
 * still only a suggestion, which the employee confirms on the form.
 */
function classifierDisagrees(result, ai) {
  return Boolean(
    result.suggestion &&
    ai?.category &&
    String(ai.category.department.id) !== String(result.suggestion.departmentId),
  );
}

/**
 * Departments for other separate problems in the text, besides the main suggestion: those the
 * classifier listed, then those separate parts of the text point to by the rules. At most two.
 */
function extraSuggestions(result, ai, mainDepartmentId) {
  const seen = new Set(mainDepartmentId ? [String(mainDepartmentId)] : []);
  const list = [];
  const add = (departmentId, departmentName, categoryId, categoryName) => {
    if (seen.has(String(departmentId)) || list.length >= 2) return;
    seen.add(String(departmentId));
    list.push({ departmentId, departmentName, categoryId, categoryName });
  };
  for (const c of ai?.also ?? []) add(c.department.id, c.department.name, c.id, c.name);
  for (const d of result.issueDepartments ?? [])
    add(d.departmentId, d.departmentName, d.categoryId, d.categoryName);
  return list;
}

/**
 * Routes a new ticket's text. Returns the ticket fields to set; `status` is ASSIGNED only when
 * the rules found a single department with staff and automatic routing is switched on. The
 * ticket then waits in that department's queue until one of its staff picks it up.
 */
export async function routeTicket(text, { serviceStopped, classifier, logger, now = new Date() }) {
  const rules = await currentRules();
  const result = routeText(rules.compiled, text, { serviceStopped });
  const rulesAssign = result.decision === 'AUTO' && rules.settings.mode === 'AUTO';

  let classifierResult;
  if (classifier && rules.settings.classifier?.enabled && wantsClassifier(result))
    classifierResult = await askClassifier(classifier, text, rules.categories, logger);
  const overruled = classifierDisagrees(result, classifierResult);
  // A disagreement is uncertainty: even in AUTO mode the ticket waits for a person.
  const assign = rulesAssign && !overruled;

  // Emergency words, or the classifier's judgement, make the ticket urgent; nothing lowers it.
  const aiEmergency = Boolean(classifierResult?.emergency);
  let { priority, priorityReasons } = result;
  if (aiEmergency && !result.emergency.length) {
    priority = 'URGENT';
    priorityReasons = [...priorityReasons, 'Emergency (AI classifier)'];
  }

  let suggestion;
  if (result.suggestion && !overruled)
    suggestion = {
      category: result.suggestion.categoryId ?? undefined,
      department: result.suggestion.departmentId,
      source: 'RULES',
    };
  else if (classifierResult?.category && (overruled || !result.suggestion))
    suggestion = {
      category: classifierResult.category.id,
      department: classifierResult.category.department.id,
      source: 'CLASSIFIER',
    };

  return {
    category: assign ? (result.suggestion.categoryId ?? undefined) : undefined,
    department: assign ? result.suggestion.departmentId : undefined,
    routing: assign ? 'AUTO' : 'TRIAGE',
    status: assign ? 'ASSIGNED' : 'TRIAGE',
    priority,
    firstAssignedAt: assign ? now : undefined,
    // A suggested restricted category (e.g. payroll) hides the text from uninvolved admins even
    // while the ticket waits in triage.
    restricted: Boolean(
      suggestion?.category &&
      rules.categories.find((c) => String(c.id) === String(suggestion.category))?.restricted,
    ),
    routingDetail: {
      rulesetVersion: rules.ruleset.version,
      mode: rules.settings.mode,
      decision: assign ? 'AUTO' : 'TRIAGE',
      reason: assign ? undefined : overruled ? 'AI_DISAGREES' : (result.reason ?? 'SUGGEST_MODE'),
      suggestion,
      // Other departments the text also needs (separate problems); the employee may send a linked
      // ticket to each.
      also: extraSuggestions(result, classifierResult, suggestion?.department).map((extra) => ({
        department: extra.departmentId,
        category: extra.categoryId ?? undefined,
      })),
      candidates: result.candidates,
      issues: result.issues,
      location: result.location,
      priorityReasons,
      emergency:
        result.emergency.length || aiEmergency
          ? { terms: result.emergency, ai: aiEmergency }
          : undefined,
      classifier: classifierResult && {
        name: classifierResult.name,
        version: classifierResult.version,
        categoryCode: classifierResult.categoryCode,
        departmentCode: classifierResult.departmentCode,
        confidence: classifierResult.confidence,
        rationale: classifierResult.rationale,
        location: classifierResult.location ?? undefined,
        emergency: classifierResult.emergency || undefined,
        valid: classifierResult.valid,
        problem: classifierResult.problem,
      },
    },
  };
}

/**
 * The intake form's hint for a text: the department the rules point to or, when they are unsure
 * and the AI classifier is on, the one it suggests, plus the place words found. The classifier
 * is also asked for the place when the rules found none. `allowClassifier: false` (the
 * employee's limit is used up) keeps to the rules.
 */
export async function suggestForText(text, { classifier, logger, allowClassifier = true }) {
  const rules = await currentRules();
  const result = routeText(rules.compiled, text);
  const unsure = !result.suggestion && CLASSIFIER_REASONS.includes(result.reason);
  // Place words the rules found in Tamil script ("மாடி") read badly in the "Where?" box; the
  // classifier writes the place in English, so it is asked for one then too.
  const places = result.location.filter((place) => !TAMIL_SCRIPT.test(place));
  let ai = null;
  if (
    classifier &&
    allowClassifier &&
    rules.settings.classifier?.enabled &&
    wantsClassifier(result)
  )
    ai = await askClassifier(classifier, text, rules.categories, logger);
  const overruled = classifierDisagrees(result, ai);

  let department = null;
  let category = null;
  let source = null;
  if (result.suggestion && !overruled) {
    department = { _id: result.suggestion.departmentId, name: result.suggestion.departmentName };
    category = result.suggestion.categoryName ? { name: result.suggestion.categoryName } : null;
    source = 'RULES';
  } else if (ai?.category && (unsure || overruled)) {
    department = { _id: ai.category.department.id, name: ai.category.department.name };
    category = { name: ai.category.name };
    source = 'AI';
  }
  // Several separate problems and no AI answer: the first part's department is suggested, and the
  // others below as further tickets.
  if (!department && result.reason === 'MULTIPLE_ISSUES' && result.issueDepartments.length) {
    const [first] = result.issueDepartments;
    department = { _id: first.departmentId, name: first.departmentName };
    category = first.categoryName ? { name: first.categoryName } : null;
    source = 'RULES';
  }
  // Separate problems for other departments: the form suggests a linked ticket for each.
  const more = extraSuggestions(result, ai, department?._id).map((extra) => ({
    _id: extra.departmentId,
    name: extra.departmentName,
    category: extra.categoryName ? { name: extra.categoryName } : null,
  }));
  // When the AI's department is shown, the department the keywords pointed to (another one) is
  // offered as well, so the employee chooses between the two readings.
  const other =
    source === 'AI'
      ? result.candidates.find(
          (c) =>
            String(c.departmentId) !== String(department._id) &&
            !more.some((m) => String(m._id) === String(c.departmentId)),
        )
      : null;
  const alternative = other
    ? {
        _id: other.departmentId,
        name: other.departmentName,
        category: other.categories[0] ? { name: other.categories[0].name } : null,
      }
    : null;
  const location = places.length ? places : ai?.location ? [ai.location] : result.location;
  const emergency =
    result.emergency.length || ai?.emergency
      ? { terms: result.emergency, ai: Boolean(ai?.emergency) }
      : null;
  // The same priority a ticket with this text would get; the form preselects it.
  const priority = {
    level: emergency ? 'URGENT' : result.priority,
    reasons:
      ai?.emergency && !result.emergency.length
        ? [...result.priorityReasons, 'Emergency (AI classifier)']
        : result.priorityReasons,
    // An emergency stays urgent whatever the employee picks.
    locked: Boolean(emergency),
  };
  return {
    department,
    category,
    source,
    alternative,
    more,
    location,
    emergency,
    priority,
    asked: Boolean(ai),
    // The AI was asked and did not answer (busy, slow): the form asks once more a little later.
    aiUnavailable: ai?.problem === 'ERROR',
  };
}

/**
 * The employee's priority from the form. They may raise or lower what the rules worked out, except
 * that a ticket that sounds like an emergency stays URGENT. The rules' priority and reasons are
 * kept in routingDetail; the SLA targets follow the priority set here.
 */
export function employeePriority(route, chosen) {
  if (!chosen || !PRIORITIES.includes(chosen)) return route;
  const suggested = route.priority ?? 'NORMAL';
  const emergency = Boolean(route.routingDetail?.emergency);
  const priority = emergency ? 'URGENT' : chosen;
  const reasons = route.routingDetail?.priorityReasons ?? [];
  return {
    ...route,
    priority,
    routingDetail: {
      ...route.routingDetail,
      priorityChoice: { suggested, chosen },
      priorityReasons:
        priority === suggested ? reasons : [...reasons, `Set to ${priority} by the employee`],
    },
  };
}

/** Fields for a ticket whose routing failed: it is kept and sent to triage. */
export const failedRouting = (err, { serviceStopped } = {}) => ({
  routing: 'TRIAGE',
  status: 'TRIAGE',
  priority: serviceStopped === 'YES' ? 'HIGH' : 'NORMAL',
  routingDetail: {
    decision: 'TRIAGE',
    reason: 'ERROR',
    error: String(err?.message ?? err).slice(0, 200),
  },
});

/**
 * Applies the department the employee confirmed or chose on the form to the rules' result.
 * When the department has staff the ticket goes straight to its queue; without staff it waits in
 * triage (reason NO_OWNER) and the choice is kept for whoever routes it. The rules' priority and analysis stay as they were.
 */
export async function employeeRouting(route, department, { now = new Date() } = {}) {
  const suggestion = route.routingDetail?.suggestion;
  // Agreeing means the department was suggested, as the main one or for a separate problem.
  const extra = (route.routingDetail?.also ?? []).find(
    (item) => String(item.department) === String(department._id),
  );
  const main = Boolean(suggestion && String(suggestion.department) === String(department._id));
  const agreed = main || Boolean(extra);
  const categories = await Category.find({ department: department._id, active: true })
    .select('restricted')
    .lean();
  // The suggested category when the employee agreed; otherwise the department's only category.
  let category = main && suggestion.category ? String(suggestion.category) : undefined;
  if (!category && extra?.category) category = String(extra.category);
  if (!category && categories.length === 1) category = String(categories[0]._id);
  const restricted =
    Boolean(route.restricted) ||
    Boolean(category && categories.find((c) => String(c._id) === category)?.restricted) ||
    // A department that handles only restricted work (e.g. payroll) hides every ticket's text.
    (categories.length > 0 && categories.every((c) => c.restricted));
  const staffed = (await staffedDepartments([department])).has(String(department._id));
  const detail = {
    ...route.routingDetail,
    chosen: { department: department._id, agreed },
  };
  if (!staffed)
    return {
      ...route,
      category: undefined,
      department: undefined,
      routing: 'TRIAGE',
      status: 'TRIAGE',
      firstAssignedAt: undefined,
      restricted,
      routingDetail: { ...detail, decision: 'TRIAGE', reason: 'NO_OWNER' },
    };
  return {
    ...route,
    category,
    department: department._id,
    routing: 'EMPLOYEE',
    status: 'ASSIGNED',
    firstAssignedAt: now,
    restricted,
    routingDetail: { ...detail, decision: 'EMPLOYEE', reason: undefined },
  };
}

/** Departments an employee may send a ticket to: active, receiving tickets, with staff. */
export async function intakeDepartments() {
  const [departments, categories] = await Promise.all([
    Department.find({ active: true, receivesTickets: true }).sort({ name: 1 }).lean(),
    Category.find({ active: true }).select('name department').sort({ name: 1 }).lean(),
  ]);
  const staffed = await staffedDepartments(departments);
  return departments
    .filter((d) => staffed.has(String(d._id)))
    .map((d) => ({
      _id: d._id,
      name: d.name,
      // What the department handles, so the employee can tell departments apart.
      handles: categories.filter((c) => String(c.department) === String(d._id)).map((c) => c.name),
    }));
}
