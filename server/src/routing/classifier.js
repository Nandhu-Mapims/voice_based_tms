// Optional AI classifier, consulted only when the rules are unsure. Gemini (gemini.js) is wired
// in when GEMINI_API_KEY is set; tests pass their own. An adapter is an object passed to
// createApp as `routingClassifier`:
//
//   { name: string, version: string,
//     classify({ text, options }) →
//       Promise<{ category_code, department_code, confidence, rationale, location?, emergency?, model? }> }
//   (`model` names the model that answered; it is recorded as the version)
//
// `options` lists the active categories it may choose from. Whatever it returns is only a
// suggestion (on the intake form, or for the triage admin), checked against the active masters
// first; it never assigns a ticket by itself. Text with possible patient details is not sent.
import crypto from 'node:crypto';
import { privacyFlags } from '../privacy.js';

export const CLASSIFIER_TIMEOUT_MS = 5000;

/**
 * Checks a classifier answer against the active categories. A code that is not in the master,
 * a department that does not own the category, or a category routed by people is refused (a
 * category routed by people is still returned as `category`, for a person to confirm). `also`
 * holds the categories of other separate problems, for other departments.
 */
export function validateClassifierSuggestion(answer, categories) {
  const base = {
    categoryCode:
      typeof answer?.category_code === 'string' ? answer.category_code.slice(0, 40) : null,
    departmentCode:
      typeof answer?.department_code === 'string' ? answer.department_code.slice(0, 40) : null,
    confidence:
      typeof answer?.confidence === 'number' && answer.confidence >= 0 && answer.confidence <= 1
        ? answer.confidence
        : null,
    rationale: typeof answer?.rationale === 'string' ? answer.rationale.slice(0, 300) : null,
    // Immediate danger, by the catalogue's P1 definition. It may only raise the urgency.
    emergency: answer?.emergency === true,
    // Where the problem is, as the classifier read it from the text ("2nd floor office").
    location:
      typeof answer?.location === 'string' && answer.location.trim()
        ? answer.location.trim().slice(0, 80)
        : null,
  };
  const category = categories.find((c) => c.code === base.categoryCode?.trim().toUpperCase());
  let problem = null;
  if (!base.categoryCode) problem = 'NO_CATEGORY';
  else if (!category) problem = 'UNKNOWN_CATEGORY';
  else if (category.department.code !== base.departmentCode?.trim().toUpperCase())
    problem = 'DEPARTMENT_MISMATCH';
  else if (!category.autoRoute) problem = 'MANUAL_CATEGORY';
  // A category routed by people (payroll) is still a fair suggestion for the employee to confirm
  // or for triage: `category` is kept, and `valid` stays false so nothing is assigned by it.
  const kept = !problem || problem === 'MANUAL_CATEGORY' ? category : null;
  // Other separate problems for other departments: each checked like the main one, one per
  // department, at most two.
  const also = [];
  const departments = new Set(kept ? [String(kept.department.id)] : []);
  for (const item of Array.isArray(answer?.also) ? answer.also : []) {
    const other = categories.find((c) => c.code === String(item?.category_code ?? ''));
    if (!other || other.department.code !== item?.department_code) continue;
    if (!kept || departments.has(String(other.department.id)) || also.length >= 2) continue;
    departments.add(String(other.department.id));
    also.push(other);
  }
  return { ...base, valid: !problem, problem, category: kept, also };
}

/** Asks the adapter, with a time limit. Failures are recorded, never thrown: the ticket is kept. */
export async function askClassifier(classifier, text, categories, logger) {
  // Patient names or record numbers stay in the hospital: the form asks the employee to take
  // them out, and until then only the rules look at the text.
  if (privacyFlags(text).length)
    return { name: classifier.name, version: classifier.version, valid: false, problem: 'PRIVACY' };
  const options = categories.map((c) => ({
    category_code: c.code,
    category_name: c.name,
    department_code: c.department.code,
    department_name: c.department.name,
    keywords: c.keywords ?? [],
  }));
  let timer;
  try {
    const answer = await Promise.race([
      classifier.classify({ text, options }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('timed out')),
          classifier.timeoutMs ?? CLASSIFIER_TIMEOUT_MS,
        );
      }),
    ]);
    const checked = validateClassifierSuggestion(answer, categories);
    return { name: classifier.name, version: answer?.model ?? classifier.version, ...checked };
  } catch (err) {
    // The ticket text is not logged.
    logger?.warn({ alert: 'classifier', err: err?.message }, 'routing classifier failed');
    return { name: classifier.name, version: classifier.version, valid: false, problem: 'ERROR' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Remembers recent answers by text and options, so the pauses while an employee types and the
 * submit that follows do not ask the same question twice. Failures are not remembered. Summaries
 * (when the adapter writes them) are remembered the same way, separately.
 */
export function cachedClassifier(classifier, { max = 500, ttlMs = 30 * 60 * 1000 } = {}) {
  const remember = (ask) => {
    const answers = new Map();
    return (input, keyParts) => {
      const key = crypto.createHash('sha256').update(JSON.stringify(keyParts)).digest('hex');
      const now = Date.now();
      const hit = answers.get(key);
      if (hit && hit.expires > now) return hit.answer;
      const answer = Promise.resolve(ask(input));
      answers.delete(key);
      answers.set(key, { answer, expires: now + ttlMs });
      // The oldest entry goes first (a Map keeps insertion order).
      if (answers.size > max) answers.delete(answers.keys().next().value);
      answer.catch(() => answers.delete(key));
      return answer;
    };
  };
  const classify = remember((input) => classifier.classify(input));
  const cached = {
    name: classifier.name,
    version: classifier.version,
    timeoutMs: classifier.timeoutMs,
    summaryTimeoutMs: classifier.summaryTimeoutMs,
    classify: (input) => classify(input, [input.text, input.options]),
  };
  if (typeof classifier.summarize === 'function') {
    const summarize = remember((input) => classifier.summarize(input));
    cached.summarize = (input) => summarize(input, ['summary', input.text]);
  }
  return cached;
}
