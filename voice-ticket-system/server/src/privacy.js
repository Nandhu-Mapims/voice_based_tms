// Spots text that looks like a patient identifier, so the intake form can warn the employee
// before the ticket is sent and staff can see the warning on the ticket. The helpdesk is for
// facilities and services: patient names, UHIDs and record numbers do not belong in tickets.
// A heuristic, not a guarantee; it warns and never blocks or changes the text.

const PATTERNS = [
  // "UHID 1234567", "MRN: A12345", "IP no. 2024/123", "patient ID 88812"
  {
    kind: 'RECORD_NUMBER',
    test: /\b(?:uhid|mrn|mr\s*no|ip\s*no|op\s*no|ipd\s*no|opd\s*no|reg(?:istration)?\s*no|hospital\s*no|patient\s*(?:id|no|number))\b[\s.:#-]*[a-z]{0,3}[\s/-]?\d{3,}/iu,
  },
  // "patient name", "patient Mrs. Lakshmi", "pt: Mr Kumar", Tamil "நோயாளியின் பெயர்"
  {
    kind: 'PATIENT_NAME',
    test: /\b(?:patient|pt)\.?\s*(?:name\b|[:-]?\s*(?:mr|mrs|ms|miss|master|baby|b\/o|thiru|tmt|selvi)\.?\s+\p{L})|நோயாளி(?:யின்)?\s*பெயர்/iu,
  },
];

/** The kinds of patient identifier the text seems to contain, e.g. ['RECORD_NUMBER']. */
export function privacyFlags(text) {
  const value = String(text ?? '');
  return PATTERNS.filter((pattern) => pattern.test.test(value)).map((pattern) => pattern.kind);
}
