// Optional AI classifier, consulted only when the rules are unsure. No provider is wired in:
// sending ticket text to an outside service needs the organisation's approval first. An adapter
// is an object passed to createApp as `routingClassifier`:
//
//   { name: string, version: string,
//     classify({ text, options }) → Promise<{ category_code, department_code, confidence, rationale }> }
//
// `options` lists the active categories it may choose from. Whatever it returns is only a
// suggestion for the triage admin, checked against the active masters first; it never assigns
// a ticket by itself.

export const CLASSIFIER_TIMEOUT_MS = 5000;

/**
 * Checks a classifier answer against the active categories. A code that is not in the master,
 * a department that does not own the category, or a category routed by people is refused.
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
  };
  const category = categories.find((c) => c.code === base.categoryCode?.trim().toUpperCase());
  let problem = null;
  if (!category) problem = 'UNKNOWN_CATEGORY';
  else if (category.department.code !== base.departmentCode?.trim().toUpperCase())
    problem = 'DEPARTMENT_MISMATCH';
  else if (!category.autoRoute) problem = 'MANUAL_CATEGORY';
  return { ...base, valid: !problem, problem, category: problem ? null : category };
}

/** Asks the adapter, with a time limit. Failures are recorded, never thrown: the ticket is kept. */
export async function askClassifier(classifier, text, categories, logger) {
  const options = categories.map((c) => ({
    category_code: c.code,
    category_name: c.name,
    department_code: c.department.code,
    department_name: c.department.name,
  }));
  let timer;
  try {
    const answer = await Promise.race([
      classifier.classify({ text, options }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), CLASSIFIER_TIMEOUT_MS);
      }),
    ]);
    const checked = validateClassifierSuggestion(answer, categories);
    return { name: classifier.name, version: classifier.version, ...checked };
  } catch (err) {
    // The ticket text is not logged.
    logger?.warn({ alert: 'classifier', err: err?.message }, 'routing classifier failed');
    return { name: classifier.name, version: classifier.version, valid: false, problem: 'ERROR' };
  } finally {
    clearTimeout(timer);
  }
}
