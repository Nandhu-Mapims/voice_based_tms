// Routing settings: what admins can change on the Routing page. Every saved change publishes a
// new ruleset version. There is deliberately no confidence number here: the thresholds are
// keyword scores, set with the pilot owners after the corpus has been labelled.
import { HttpError } from '../http.js';

export const ROUTING_MODES = ['SUGGEST', 'AUTO'];
export const MAX_TERMS = 300;
export const MAX_TERM_LENGTH = 80;

export const DEFAULT_ROUTING_SETTINGS = Object.freeze({
  // SUGGEST: every ticket goes to triage with the rules' suggestion until pilot owners have
  // reviewed a sample and an admin switches to AUTO.
  mode: 'SUGGEST',
  minScore: 1,
  minLead: 1,
  locationTerms: [
    'ward',
    'room',
    'bed',
    'floor',
    'block',
    'wing',
    'icu',
    'nicu',
    'picu',
    'ccu',
    'ot',
    'theatre',
    'opd',
    'ipd',
    'lab',
    'laboratory',
    'casualty',
    'emergency',
    'pharmacy',
    'radiology',
    'reception',
    'counter',
    'nurses station',
    'corridor',
    'canteen',
    'வார்டு',
    'அறை',
    'படுக்கை',
    'மாடி',
    'ஆய்வகம்',
  ],
  urgentTerms: [
    'urgent',
    'urgently',
    'critical',
    'immediately',
    'asap',
    'patient waiting',
    'patients waiting',
    'patient care',
    'patient safety',
    'code blue',
    'life threatening',
    'அவசரம்',
    'உடனடியாக',
  ],
  // Words that suggest immediate danger or a failing life-critical service (catalogue P1): the
  // intake form shows the "call now" instructions and the ticket is marked urgent. They never
  // decide the department. Tamil words match words that start with them, so only phrases.
  emergencyTerms: [
    'fire',
    'smoke',
    'burning smell',
    'sparking',
    'sparks',
    'short circuit',
    'electric shock',
    'gas leak',
    'oxygen leak',
    'oxygen not coming',
    'no oxygen',
    'low oxygen pressure',
    'oxygen pressure low',
    'ventilator failed',
    'ventilator stopped',
    'ventilator not working',
    'violence',
    'violent',
    'assault',
    'attacking',
    'threatening',
    'ceiling falling',
    'collapsed',
    'தீப்பிடி',
    'புகை வருது',
    'புகை வருகிறது',
    'கரண்ட் ஷாக்',
    'ஆக்சிஜன் வரல',
    'ஆக்சிஜன் வரவில்லை',
  ],
  // Spelling and transliteration variants, replaced by the standard form before matching.
  variants: [
    { from: 'a c', to: 'ac' },
    { from: 'air con', to: 'aircon' },
    { from: 'ஏசி', to: 'ac' },
    { from: 'பிரிண்டர்', to: 'printer' },
    { from: 'பிரின்டர்', to: 'printer' },
    { from: 'கம்ப்யூட்டர்', to: 'computer' },
    { from: 'கணினி', to: 'computer' },
    { from: 'லைட்', to: 'light' },
    { from: 'ஃபேன்', to: 'fan' },
    { from: 'பேன்', to: 'fan' },
    { from: 'கரண்ட்', to: 'power' },
    { from: 'மின்சாரம்', to: 'power' },
    { from: 'current', to: 'power' },
    { from: 'wi fi', to: 'wifi' },
    { from: 'ஃபயர்', to: 'fire' },
    { from: 'எக்ஸ்டிங்விஷர்', to: 'extinguisher' },
    { from: 'எக்ஸ்டிங்குஷர்', to: 'extinguisher' },
    { from: 'அலாரம்', to: 'alarm' },
    { from: 'யுபிஎஸ்', to: 'ups' },
    { from: 'சிஸ்டம்', to: 'system' },
    { from: 'ஹேங்', to: 'hang' },
  ],
  classifier: { enabled: false },
});

function termList(value, name) {
  if (!Array.isArray(value)) throw new HttpError(400, `${name} must be a list`);
  const seen = new Set();
  const terms = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new HttpError(400, `${name} must be a list of text`);
    const term = item.trim().replace(/\s+/g, ' ');
    if (!term) continue;
    if (term.length > MAX_TERM_LENGTH)
      throw new HttpError(400, `${name}: "${term.slice(0, 20)}…" is too long`);
    const key = term.toLocaleLowerCase('en-IN');
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  if (terms.length > MAX_TERMS) throw new HttpError(400, `${name}: at most ${MAX_TERMS} entries`);
  return terms;
}

function score(value, name, min) {
  if (!Number.isInteger(value) || value < min || value > 20)
    throw new HttpError(400, `${name} must be a whole number from ${min} to 20`);
  return value;
}

/**
 * Validates a full or partial settings object on top of `base`; returns complete settings.
 * Unknown fields are ignored.
 */
export function cleanRoutingSettings(input, base = DEFAULT_ROUTING_SETTINGS) {
  const next = structuredClone({ ...DEFAULT_ROUTING_SETTINGS, ...base });
  if (input === null || typeof input !== 'object')
    throw new HttpError(400, 'Settings are required');
  if (input.mode !== undefined) {
    if (!ROUTING_MODES.includes(input.mode)) throw new HttpError(400, 'Unknown routing mode');
    next.mode = input.mode;
  }
  if (input.minScore !== undefined) next.minScore = score(input.minScore, 'Minimum score', 1);
  if (input.minLead !== undefined) next.minLead = score(input.minLead, 'Minimum lead', 1);
  if (input.locationTerms !== undefined)
    next.locationTerms = termList(input.locationTerms, 'Location words');
  if (input.urgentTerms !== undefined)
    next.urgentTerms = termList(input.urgentTerms, 'Urgent words');
  if (input.emergencyTerms !== undefined)
    next.emergencyTerms = termList(input.emergencyTerms, 'Emergency words');
  if (input.variants !== undefined) {
    if (!Array.isArray(input.variants)) throw new HttpError(400, 'Variants must be a list');
    const seen = new Set();
    next.variants = [];
    for (const item of input.variants) {
      const [from, to] = termList([item?.from ?? '', item?.to ?? ''], 'Variants');
      if (!from || !to)
        throw new HttpError(400, 'Each variant needs a spelling and a standard form');
      const key = from.toLocaleLowerCase('en-IN');
      if (seen.has(key)) throw new HttpError(400, `Variant "${from}" appears more than once`);
      seen.add(key);
      next.variants.push({ from, to });
    }
    if (next.variants.length > MAX_TERMS)
      throw new HttpError(400, `Variants: at most ${MAX_TERMS} entries`);
  }
  if (input.classifier !== undefined) {
    if (typeof input.classifier?.enabled !== 'boolean')
      throw new HttpError(400, 'classifier.enabled must be true or false');
    next.classifier = { enabled: input.classifier.enabled };
  }
  return next;
}
