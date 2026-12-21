// The unsent ticket is kept in this browser so a failed submit, an expired session or a closed
// tab does not lose it. It is removed after a successful submit and on an explicit sign-out,
// because ward computers are shared.
const keyFor = (employeeId) => `vts-draft:${employeeId}`;

// crypto.randomUUID needs HTTPS; getRandomValues also works when testing over plain HTTP on a LAN.
const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');

export function newDraft() {
  return {
    // Sent with the ticket; the server returns the same ticket if this draft is submitted twice.
    clientRequestId: randomId(),
    description: '',
    location: '',
    locationAuto: false, // filled from place words in the description, not typed
    // Department step: '' or YES keeps the suggested department, NO picks departmentId instead,
    // UNSURE leaves it to the helpdesk. Without a suggestion, departmentId alone decides.
    departmentAnswer: '',
    departmentId: '',
    // Further departments for separate problems in the same report, a linked ticket each: the
    // employee's answer for each suggested one (true or false), and those they added themselves.
    alsoAnswers: {},
    alsoAdded: [],
    voiceChoice: 'unknown', // language chosen for the recorder
    // Transcripts added to the description: their ids link the ticket to the recordings, and the
    // text measures how much the employee corrected.
    recordings: [],
    source: 'TEXT',
  };
}

export function loadDraft(employeeId) {
  try {
    const saved = JSON.parse(localStorage.getItem(keyFor(employeeId)));
    if (saved?.clientRequestId) return { ...newDraft(), ...saved };
  } catch {
    // A damaged draft is dropped.
  }
  return newDraft();
}

export function saveDraft(employeeId, draft) {
  const empty = !draft.description.trim() && !draft.location.trim();
  if (empty) localStorage.removeItem(keyFor(employeeId));
  else localStorage.setItem(keyFor(employeeId), JSON.stringify(draft));
}

export const clearDraft = (employeeId) => localStorage.removeItem(keyFor(employeeId));

// Above this, measuring the edit would be slow on a phone; the figure is only a quality signal.
const MAX_COMPARED = 2000;

/**
 * How much of the transcribed text the employee changed before submitting: the character edit
 * distance as a percentage of the longer text. Undefined for very long texts.
 */
export function editedPercent(recordings, finalText) {
  const original = recordings.map((r) => r.text).join('\n');
  if (!original || original.length > MAX_COMPARED || finalText.length > MAX_COMPARED)
    return undefined;
  const a = [...original];
  const b = [...finalText];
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
  return Math.round((previous[b.length] / Math.max(a.length, b.length)) * 1000) / 10;
}
