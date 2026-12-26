// Sarvam speech-to-text (synchronous REST). Checked against docs.sarvam.ai on 2026-12-03:
// POST /speech-to-text, header api-subscription-key, at most 30 s of audio, model saaras:v4,
// language_code ta-IN | en-IN | unknown, mode transcribe | codemix, keyterms (v4 only, up to 50
// terms of 64 characters). Errors are { error: { message, code } }; only 429 and 5xx are worth
// retrying, 402 and 429 seat_budget_exhausted_error mean no credits, 403 means a bad key.
export const SARVAM_URL = 'https://api.sarvam.ai/speech-to-text';
export const SPEECH_LANGUAGES = ['ta-IN', 'en-IN', 'unknown'];
export const SPEECH_MODES = ['transcribe', 'codemix'];
export const MAX_KEYTERMS = 50;
export const MAX_KEYTERM_LENGTH = 64;
// Word timings (`timestamp_granularity=word`) exist only on saaras:v4 in these modes; they let
// the ticket page highlight each word as the recording plays.
const WORD_TIMING_MODES = ['transcribe', 'codemix', 'verbatim', 'translit'];
export const MAX_TIMED_WORDS = 600;

/** Sarvam's word timings as `[{ text, start, end }]` (seconds; null when untimed), or null. */
export function wordTimings(body) {
  const list = Array.isArray(body?.words)
    ? body.words
    : Array.isArray(body?.timestamps?.words) && typeof body.timestamps.words[0] === 'object'
      ? body.timestamps.words
      : null;
  if (!list) return null;
  const time = (value) =>
    Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) / 1000 : null;
  const words = list
    .filter((w) => w && typeof w.text === 'string' && w.text.trim())
    .slice(0, MAX_TIMED_WORDS)
    .map((w) => ({ text: w.text.trim().slice(0, 100), start: time(w.start), end: time(w.end) }));
  return words.length ? words : null;
}

const BASE_BACKOFF_MS = 400;
const MAX_WAIT_MS = 4000;

/** A failed transcription. `kind` decides what the employee is told and whether voice pauses. */
export class SpeechError extends Error {
  /**
   * @param {'NOT_CONFIGURED'|'INVALID_AUDIO'|'AUTH'|'QUOTA'|'RATE_LIMIT'|'UPSTREAM'|'REJECTED'|'TIMEOUT'|'NETWORK'|'BAD_RESPONSE'} kind
   */
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'SpeechError';
    this.kind = kind;
    this.status = details.status ?? null;
    this.code = details.code ?? null;
    this.attempts = details.attempts ?? 0;
  }
}

/** Maps a Sarvam error reply to a kind and whether trying again can help. */
export function classifySarvamError(status, body) {
  const code = body?.error?.code ?? null;
  if (status === 400) return { kind: 'INVALID_AUDIO', retryable: false, code };
  if (status === 401 || status === 403) return { kind: 'AUTH', retryable: false, code };
  if (status === 402) return { kind: 'QUOTA', retryable: false, code };
  if (status === 429)
    return code === 'seat_budget_exhausted_error'
      ? { kind: 'QUOTA', retryable: false, code }
      : { kind: 'RATE_LIMIT', retryable: true, code };
  if (status >= 500) return { kind: 'UPSTREAM', retryable: true, code };
  return { kind: 'REJECTED', retryable: false, code };
}

/** Retry-After in milliseconds (seconds or an HTTP date), or null. */
export function retryAfterMs(header, now = Date.now()) {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{ apiKey: string, model: string, timeoutMs: number, maxAttempts: number }} settings
 * @param {{ fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>, random?: () => number }} [deps]
 */
export function createSarvamClient(
  settings,
  { fetchImpl = fetch, sleep = delay, random = Math.random } = {},
) {
  const timingsFor = (mode) => settings.model === 'saaras:v4' && WORD_TIMING_MODES.includes(mode);

  function buildForm({ audio, mediaType, extension, languageCode, mode, keyterms }, timings) {
    const form = new FormData();
    form.append('file', new Blob([audio], { type: mediaType }), `recording.${extension}`);
    form.append('model', settings.model);
    form.append('language_code', languageCode);
    form.append('mode', mode);
    if (keyterms?.length && settings.model === 'saaras:v4')
      form.append('keyterms', JSON.stringify(keyterms.slice(0, MAX_KEYTERMS)));
    if (timings) form.append('timestamp_granularity', 'word');
    return form;
  }

  /**
   * Transcribes one recording, retrying transient failures with backoff within a fixed budget.
   * @returns {Promise<{ transcript: string, words: Array|null, languageCode: string|null, languageProbability: number|null, requestId: string|null, attempts: number }>}
   */
  async function transcribe(request) {
    if (!settings.apiKey) throw new SpeechError('NOT_CONFIGURED', 'Sarvam API key is not set');
    const deadline = Date.now() + settings.timeoutMs * 2;
    let timings = timingsFor(request.mode);
    for (let attempt = 1; ; attempt++) {
      let failure;
      let wait = null;
      try {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw Object.assign(new Error('deadline'), { name: 'TimeoutError' });
        const response = await fetchImpl(settings.url ?? SARVAM_URL, {
          method: 'POST',
          headers: { 'api-subscription-key': settings.apiKey },
          body: buildForm(request, timings),
          signal: AbortSignal.timeout(Math.min(settings.timeoutMs, remaining)),
        });
        const body = await response.json().catch(() => null);
        if (response.ok) {
          if (typeof body?.transcript !== 'string')
            throw new SpeechError('BAD_RESPONSE', 'Sarvam reply had no transcript', {
              status: response.status,
              attempts: attempt,
            });
          return {
            transcript: body.transcript.trim(),
            words: timings ? wordTimings(body) : null,
            languageCode: body.language_code ?? null,
            languageProbability: body.language_probability ?? null,
            requestId: body.request_id ?? null,
            attempts: attempt,
          };
        }
        // Word timings are a nicety: if Sarvam refuses the request with them, ask once without.
        if (response.status === 400 && timings) {
          timings = false;
          continue;
        }
        const { kind, retryable, code } = classifySarvamError(response.status, body);
        failure = { kind, retryable, status: response.status, code };
        wait = retryAfterMs(response.headers.get('retry-after'));
      } catch (err) {
        if (err instanceof SpeechError) throw err;
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        failure = { kind: timedOut ? 'TIMEOUT' : 'NETWORK', retryable: true };
      }

      const fail = () =>
        new SpeechError(failure.kind, `Sarvam transcription failed (${failure.kind})`, {
          status: failure.status,
          code: failure.code,
          attempts: attempt,
        });
      if (!failure.retryable || attempt >= settings.maxAttempts) throw fail();
      wait ??= BASE_BACKOFF_MS * 3 ** (attempt - 1) + random() * 200;
      wait = Math.min(wait, MAX_WAIT_MS);
      if (Date.now() + wait >= deadline) throw fail();
      await sleep(wait);
    }
  }

  return { transcribe };
}
