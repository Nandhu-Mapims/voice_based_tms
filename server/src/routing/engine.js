// Rule-based routing. Pure and deterministic, so every decision can be explained and replayed
// against the test corpus. It routes by what the issue is: location words never pick the
// department, urgency only raises the priority, and anything uncertain goes to triage with the
// candidates and the reason.

export const PRIORITIES = ['NORMAL', 'HIGH', 'URGENT'];
export const TRIAGE_REASONS = [
  'NO_MATCH', // no keyword of any active category
  'LOW_SCORE', // a match, but weaker than the minimum score
  'AMBIGUOUS', // two departments too close (an exact tie always is)
  'MULTIPLE_ISSUES', // separate parts of the text point to different departments
  'MANUAL_CATEGORY', // the category is set to be routed by a person
  'NO_OWNER', // the department has no active staff to pick the ticket up, or is inactive
  'SUGGEST_MODE', // the rules found a department, but automatic routing is switched off
  'AI_DISAGREES', // the AI classifier read the text and points to another department
  'ERROR', // routing failed; the ticket is kept and sent to triage
];

const TAMIL = /\p{Script=Tamil}/u;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const CLAUSE_BREAK = /[.!?;,\n\r]+/u;
// Joining words that start a new clause, so "printer jammed and AC not cooling" is two issues.
const CONJUNCTIONS = new Set(['and', 'also', 'plus', 'மற்றும்', 'மேலும்', 'அப்புறம்']);
const MAX_CANDIDATES = 5;

/** Lower case, compatibility forms folded, and "a/c", "a.c." or "h/w" joined into one word. */
function prepare(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('en-IN')
    .replace(/(?<![\p{L}\p{M}])(\p{L})[/.](\p{L})(?![\p{L}\p{M}])\.?/gu, '$1$2');
}

/** Words with the clause each belongs to. Conjunctions end a clause and are dropped. */
export function tokenize(text) {
  const tokens = [];
  let clause = 0;
  for (const piece of prepare(text).split(CLAUSE_BREAK)) {
    let open = false;
    for (const [word] of piece.matchAll(WORD)) {
      if (CONJUNCTIONS.has(word)) {
        if (open) clause += 1;
        open = false;
        continue;
      }
      tokens.push({ word, clause });
      open = true;
    }
    if (open) clause += 1;
  }
  return tokens;
}

const words = (text) => tokenize(text).map((token) => token.word);

// English plurals match the singular ("printers" ~ "printer"). Tamil adds case endings to the
// word itself ("ஏசியில்" = in the AC), so a Tamil term also matches words that start with it.
const stem = (word) =>
  /^[a-z]{4,}$/.test(word) && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
function wordMatches(textWord, termWord) {
  if (TAMIL.test(termWord)) return [...termWord].length >= 2 && textWord.startsWith(termWord);
  return textWord === termWord || stem(textWord) === stem(termWord);
}
function matchesAt(tokens, start, phrase) {
  if (!phrase.length || start + phrase.length > tokens.length) return false;
  return phrase.every((word, offset) => wordMatches(tokens[start + offset].word, word));
}

/** Replaces spelling and transliteration variants with their standard form, longest first. */
function applyVariants(tokens, variants) {
  if (!variants.length) return tokens;
  const out = [];
  for (let i = 0; i < tokens.length;) {
    const hit = variants.find((variant) => matchesAt(tokens, i, variant.from));
    if (!hit) {
      out.push(tokens[i]);
      i += 1;
      continue;
    }
    for (const word of hit.to) out.push({ word, clause: tokens[i].clause });
    i += hit.from.length;
  }
  return out;
}

const phraseOf = (text, variants) =>
  applyVariants(
    words(text).map((word) => ({ word, clause: 0 })),
    variants,
  ).map((token) => token.word);

/**
 * Prepares settings and categories once, so routing many texts (the corpus) is cheap.
 * @param {{ settings: object, categories: Array<{ id: string, code: string, name: string,
 *   keywords: string[], autoRoute?: boolean, priority?: string,
 *   department: { id: string, code: string, name: string, staffed: boolean } }> }} rules
 */
export function compileRules({ settings, categories }) {
  const variants = (settings.variants ?? [])
    .map(({ from, to }) => ({ from: words(from), to: words(to) }))
    .filter((variant) => variant.from.length && variant.to.length)
    .sort((a, b) => b.from.length - a.from.length);
  const locations = (settings.locationTerms ?? [])
    .map((term) => phraseOf(term, variants))
    .filter((phrase) => phrase.length)
    .sort((a, b) => b.length - a.length);
  const urgent = (settings.urgentTerms ?? [])
    .map((term) => ({ term, words: phraseOf(term, variants) }))
    .filter((item) => item.words.length);
  const emergency = (settings.emergencyTerms ?? [])
    .map((term) => ({ term, words: phraseOf(term, variants) }))
    .filter((item) => item.words.length);
  const isLocationWord = (phrase) =>
    phrase.length === 1 &&
    locations.some((location) => location.length === 1 && wordMatches(phrase[0], location[0]));

  return {
    settings,
    variants,
    locations,
    urgent,
    emergency,
    categories: categories.map((category) => {
      const phrases = [];
      const ignored = [];
      for (const term of category.keywords ?? []) {
        const phrase = phraseOf(term, variants);
        if (!phrase.length) continue;
        // A single place word ("lab", "ICU") says where, not what: it never decides the owner.
        if (isLocationWord(phrase)) ignored.push(term);
        else phrases.push({ term, words: phrase });
      }
      return { ...category, autoRoute: category.autoRoute !== false, phrases, ignored };
    }),
  };
}

/** Place words in the text, with a number right after them ("ward 5", "bed 12"). */
function findLocations(tokens, locations) {
  const found = [];
  for (let i = 0; i < tokens.length; i++) {
    const phrase = locations.find((location) => matchesAt(tokens, i, location));
    if (!phrase) continue;
    let end = i + phrase.length;
    if (end < tokens.length && /\p{N}/u.test(tokens[end].word) && tokens[end].word.length <= 6)
      end += 1;
    found.push(
      tokens
        .slice(i, end)
        .map((token) => token.word)
        .join(' '),
    );
    i = end - 1;
  }
  return [...new Set(found)];
}

/**
 * Keyword matches, where a longer phrase claims its words: in "lab report not printing" the
 * phrase "not printing" wins over "printing". A term counts once per category however often it
 * is repeated.
 */
function findMatches(tokens, categories) {
  const raw = [];
  categories.forEach((category, index) => {
    for (const phrase of category.phrases) {
      for (let start = 0; start + phrase.words.length <= tokens.length; start++)
        if (matchesAt(tokens, start, phrase.words))
          raw.push({ index, start, length: phrase.words.length, term: phrase.term });
    }
  });
  raw.sort((a, b) => b.length - a.length || a.start - b.start);

  const longest = new Array(tokens.length).fill(0);
  const usedByCategory = new Set();
  const seenTerms = new Set();
  const kept = [];
  for (const match of raw) {
    const span = Array.from({ length: match.length }, (_, k) => match.start + k);
    if (span.some((k) => longest[k] > match.length)) continue;
    if (span.some((k) => usedByCategory.has(`${match.index}:${k}`))) continue;
    const termKey = `${match.index}:${match.term}`;
    if (seenTerms.has(termKey)) continue;
    seenTerms.add(termKey);
    for (const k of span) {
      longest[k] = Math.max(longest[k], match.length);
      usedByCategory.add(`${match.index}:${k}`);
    }
    kept.push({ ...match, clause: tokens[match.start].clause });
  }
  return kept;
}

/** Department totals from matches, highest first, with each category's share. */
function rankDepartments(matches, categories) {
  const byDepartment = new Map();
  for (const match of matches) {
    const category = categories[match.index];
    const key = String(category.department.id);
    const entry = byDepartment.get(key) ?? {
      department: category.department,
      score: 0,
      categories: new Map(),
    };
    entry.score += match.length;
    const share = entry.categories.get(match.index) ?? { category, score: 0, terms: [] };
    share.score += match.length;
    share.terms.push(match.term);
    entry.categories.set(match.index, share);
    byDepartment.set(key, entry);
  }
  return [...byDepartment.values()]
    .map((entry) => ({
      ...entry,
      categories: [...entry.categories.values()].sort((a, b) => b.score - a.score),
    }))
    .sort((a, b) => b.score - a.score || a.department.code.localeCompare(b.department.code));
}

/**
 * The department a single clause points to, if any. Any lead counts here, so a stricter
 * minimum lead makes multiple-issue detection more sensitive, not less.
 */
function clauseWinner(ranked, minScore) {
  const [top, next] = ranked;
  if (!top || top.score < minScore || top.score === next?.score) return null;
  return String(top.department.id);
}

const raise = (current, to) =>
  PRIORITIES.indexOf(to) > PRIORITIES.indexOf(current) ? to : current;

const suggestionOf = (category, department) => ({
  categoryId: category?.id ?? null,
  categoryCode: category?.code ?? null,
  categoryName: category?.name ?? null,
  departmentId: department.id,
  departmentCode: department.code,
  departmentName: department.name,
  staffed: Boolean(department.staffed),
});

/**
 * Routes one text with compiled rules. The decision ignores the AUTO/SUGGEST mode; the caller
 * applies it. `serviceStopped` is the intake answer ('YES' raises the priority).
 */
export function routeText(compiled, text, { serviceStopped } = {}) {
  const { settings, categories } = compiled;
  const thresholds = { minScore: settings.minScore ?? 1, minLead: settings.minLead ?? 1 };
  const tokens = applyVariants(tokenize(text), compiled.variants);
  const matches = findMatches(tokens, categories);
  const ranked = rankDepartments(matches, categories);

  const clauses = new Map();
  for (const match of matches)
    clauses.set(match.clause, [...(clauses.get(match.clause) ?? []), match]);
  const clauseDepartments = new Set(
    [...clauses.values()]
      .map((clauseMatches) =>
        clauseWinner(rankDepartments(clauseMatches, categories), thresholds.minScore),
      )
      .filter(Boolean),
  );

  let reason = null;
  let suggestion = null;
  let category = null;
  const [top, next] = ranked;
  if (!top) reason = 'NO_MATCH';
  else if (clauseDepartments.size > 1) reason = 'MULTIPLE_ISSUES';
  else if (top.score < thresholds.minScore) reason = 'LOW_SCORE';
  else if (top.score - (next?.score ?? 0) < Math.max(1, thresholds.minLead)) reason = 'AMBIGUOUS';
  else {
    const [best, runnerUp] = top.categories;
    // Two categories of the same department tied: the department is clear, the category is not.
    category = runnerUp && runnerUp.score === best.score ? null : best.category;
    suggestion = suggestionOf(category, top.department);
    if (top.categories.some((share) => !share.category.autoRoute)) reason = 'MANUAL_CATEGORY';
    else if (!top.department.staffed) reason = 'NO_OWNER';
  }

  let priority = 'NORMAL';
  const priorityReasons = [];
  if (category && category.priority && category.priority !== 'NORMAL') {
    priority = raise(priority, category.priority);
    priorityReasons.push(`Category ${category.name}`);
  }
  if (serviceStopped === 'YES') {
    priority = raise(priority, 'HIGH');
    priorityReasons.push('Service stopped');
  }
  const urgentTerms = compiled.urgent
    .filter(({ words: phrase }) => tokens.some((_, start) => matchesAt(tokens, start, phrase)))
    .map(({ term }) => term);
  if (urgentTerms.length) {
    priority = 'URGENT';
    priorityReasons.push(`Urgent words: ${urgentTerms.join(', ')}`);
  }
  // A longer keyword claims an emergency word: "fire extinguisher is empty" or "fire exit
  // blocked" is a safety fault for the department, not a fire happening now.
  const claimed = new Array(tokens.length).fill(0);
  for (const match of matches)
    for (let k = match.start; k < match.start + match.length; k++)
      claimed[k] = Math.max(claimed[k], match.length);
  const heardAt = (phrase, start) =>
    matchesAt(tokens, start, phrase) && phrase.some((_, k) => claimed[start + k] <= phrase.length);
  const emergencyTerms = (compiled.emergency ?? [])
    .filter(({ words: phrase }) => tokens.some((_, start) => heardAt(phrase, start)))
    .map(({ term }) => term);
  if (emergencyTerms.length) {
    priority = 'URGENT';
    priorityReasons.push(`Emergency words: ${emergencyTerms.join(', ')}`);
  }

  return {
    decision: reason ? 'TRIAGE' : 'AUTO',
    reason,
    suggestion,
    candidates: ranked.slice(0, MAX_CANDIDATES).map((entry) => ({
      departmentId: entry.department.id,
      departmentCode: entry.department.code,
      departmentName: entry.department.name,
      score: entry.score,
      categories: entry.categories.map((share) => ({
        code: share.category.code,
        name: share.category.name,
        score: share.score,
        terms: share.terms,
      })),
    })),
    issues: Math.max(clauseDepartments.size, top ? 1 : 0),
    // With several issues, the department each separate part points to (best first), so the form
    // can suggest a ticket for each.
    issueDepartments:
      clauseDepartments.size > 1
        ? ranked
            .filter((entry) => clauseDepartments.has(String(entry.department.id)))
            .map((entry) => ({
              departmentId: entry.department.id,
              departmentName: entry.department.name,
              categoryId: entry.categories[0]?.category.id ?? null,
              categoryName: entry.categories[0]?.category.name ?? null,
            }))
        : [],
    location: findLocations(tokens, compiled.locations),
    priority,
    priorityReasons,
    // Emergency words found; the form shows the "call now" instructions.
    emergency: emergencyTerms,
  };
}
