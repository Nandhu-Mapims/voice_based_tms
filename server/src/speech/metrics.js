// Error rates for comparing a transcript with the text staff expected. Character error rate
// suits Tamil, where word boundaries vary; word error rate suits English.

/** Lower case, no punctuation or symbols, single spaces. Tamil vowel signs are kept. */
export function normalizeForScoring(text) {
  return String(text ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    previous = row;
  }
  return previous[b.length];
}

const rate = (errors, length) => (length ? Math.round((errors / length) * 1000) / 1000 : null);

/** { cer, wer } of `actual` against `expected`, each 0 for a perfect match; null without expected text. */
export function errorRates(expected, actual) {
  const want = normalizeForScoring(expected);
  const got = normalizeForScoring(actual);
  if (!want) return { cer: null, wer: null };
  const chars = (text) => [...text.replace(/ /g, '')];
  const words = (text) => (text ? text.split(' ') : []);
  return {
    cer: rate(editDistance(chars(want), chars(got)), chars(want).length),
    wer: rate(editDistance(words(want), words(got)), words(want).length),
  };
}
