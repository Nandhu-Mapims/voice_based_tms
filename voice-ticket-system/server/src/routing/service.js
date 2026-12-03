// Loads the live rules, keeps the numbered ruleset versions in step with them, and turns a
// routing decision into ticket fields.
import crypto from 'node:crypto';
import { Category, RoutingRuleset, Setting } from '../models.js';
import { askClassifier } from './classifier.js';
import { compileRules, routeText } from './engine.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf } from './owner.js';
import { DEFAULT_ROUTING_SETTINGS } from './settings.js';

const SETTINGS_ID = 'routing.settings';
// Reasons where a second opinion can help; the others are policy, not uncertainty.
const CLASSIFIER_REASONS = ['NO_MATCH', 'LOW_SCORE', 'AMBIGUOUS'];

export async function routingSettings() {
  const stored = await Setting.findById(SETTINGS_ID).lean();
  return { ...structuredClone(DEFAULT_ROUTING_SETTINGS), ...(stored?.value ?? {}) };
}

export async function saveRoutingSettings(settings, actor) {
  await Setting.updateOne(
    { _id: SETTINGS_ID },
    { $set: { value: settings, updatedBy: actor } },
    { upsert: true },
  );
}

/** Active categories with their department and its current owner, in engine form. */
async function liveCategories() {
  const categories = await Category.find({ active: true })
    .sort({ code: 1 })
    .populate({ path: 'department', populate: DEPARTMENT_OWNER_POPULATE })
    .lean();
  return categories
    .filter((c) => c.department)
    .map((c) => {
      const owner = ownerOf(c.department);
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
          ownerId: owner ? String(owner) : null,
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

// What a version captures. Owners are not part of it: they change with HoD assignments, which
// have their own history.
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
 * Routes a new ticket's text. Returns the ticket fields to set; `status` is ASSIGNED only when
 * the rules found a single supported owner and automatic routing is switched on.
 */
export async function routeTicket(text, { serviceStopped, classifier, logger, now = new Date() }) {
  const rules = await currentRules();
  const result = routeText(rules.compiled, text, { serviceStopped });
  const assign = result.decision === 'AUTO' && rules.settings.mode === 'AUTO';

  let classifierResult;
  if (
    !assign &&
    classifier &&
    rules.settings.classifier?.enabled &&
    CLASSIFIER_REASONS.includes(result.reason)
  )
    classifierResult = await askClassifier(classifier, text, rules.categories, logger);

  let suggestion;
  if (result.suggestion)
    suggestion = {
      category: result.suggestion.categoryId ?? undefined,
      department: result.suggestion.departmentId,
      source: 'RULES',
    };
  else if (classifierResult?.valid)
    suggestion = {
      category: classifierResult.category.id,
      department: classifierResult.category.department.id,
      source: 'CLASSIFIER',
    };

  return {
    category: assign ? (result.suggestion.categoryId ?? undefined) : undefined,
    department: assign ? result.suggestion.departmentId : undefined,
    hod: assign ? result.suggestion.ownerId : undefined,
    routing: assign ? 'AUTO' : 'TRIAGE',
    status: assign ? 'ASSIGNED' : 'TRIAGE',
    priority: result.priority,
    firstAssignedAt: assign ? now : undefined,
    // A suggested restricted category (e.g. payroll) hides the text from uninvolved admins even
    // while the ticket waits in triage.
    restricted: Boolean(
      result.suggestion?.categoryId &&
      rules.categories.find((c) => c.id === result.suggestion.categoryId)?.restricted,
    ),
    routingDetail: {
      rulesetVersion: rules.ruleset.version,
      mode: rules.settings.mode,
      decision: assign ? 'AUTO' : 'TRIAGE',
      reason: assign ? undefined : (result.reason ?? 'SUGGEST_MODE'),
      suggestion,
      candidates: result.candidates,
      issues: result.issues,
      location: result.location,
      priorityReasons: result.priorityReasons,
      classifier: classifierResult && {
        name: classifierResult.name,
        version: classifierResult.version,
        categoryCode: classifierResult.categoryCode,
        departmentCode: classifierResult.departmentCode,
        confidence: classifierResult.confidence,
        rationale: classifierResult.rationale,
        valid: classifierResult.valid,
        problem: classifierResult.problem,
      },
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
