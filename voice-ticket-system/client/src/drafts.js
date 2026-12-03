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
    startedWhen: '',
    serviceStopped: '',
    voiceLanguage: 'unknown', // chosen for the recorder
    languageCode: '', // as detected by speech-to-text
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
