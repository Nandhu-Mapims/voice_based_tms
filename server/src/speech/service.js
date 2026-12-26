// Turns an employee's recording into text: checks the audio, applies the pause after key or
// credit failures, sends the admin's keyterms, logs safe metadata, and tells the employee what to
// do next. The audio buffer is never stored or logged.
import { recordAudit } from '../audit.js';
import { HttpError } from '../http.js';
import { Setting, TranscriptionLog } from '../models.js';
import { inspectAudio, isMeaningful } from './audio.js';
import { createSarvamClient, MAX_KEYTERM_LENGTH, MAX_KEYTERMS, SpeechError } from './sarvam.js';
import { saveSetting } from '../settings/store.js';
import { saveRecording } from './recordings.js';

const KEYTERMS_SETTING = 'speech.keyterms';
const KEYTERMS_CACHE_MS = 60_000;
// A recording can be used on a ticket for this long after it was transcribed.
export const TRANSCRIPTION_USABLE_MS = 24 * 3_600_000;

// What the employee is told for each failure. Every message points to typing instead.
const REPLIES = {
  NO_SPEECH: [422, 'No speech was heard. Record again or type the issue.', 'NO_SPEECH'],
  RATE_LIMIT: [
    503,
    'Voice input is busy. Wait a moment and try again, or type the issue.',
    'VOICE_BUSY',
  ],
  INVALID_AUDIO: [
    400,
    'The recording could not be used. Record again or type the issue.',
    'AUDIO_UNREADABLE',
  ],
  UNAVAILABLE: [
    503,
    'Voice input is not available right now. Please type the issue.',
    'VOICE_UNAVAILABLE',
  ],
};
const reply = (kind) => new HttpError(...(REPLIES[kind] ?? REPLIES.UNAVAILABLE));

/** Validates an admin's keyterm list: trimmed, de-duplicated, at most 50 of 64 characters. */
export function cleanKeyterms(value) {
  if (!Array.isArray(value) || value.some((term) => typeof term !== 'string'))
    throw new HttpError(400, 'Keyterms must be a list of text');
  const seen = new Set();
  const terms = [];
  for (const term of value.map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
    if (term.length > MAX_KEYTERM_LENGTH)
      throw new HttpError(400, `Each keyterm must be at most ${MAX_KEYTERM_LENGTH} characters`);
    if (seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    terms.push(term);
  }
  if (terms.length > MAX_KEYTERMS) throw new HttpError(400, `At most ${MAX_KEYTERMS} keyterms`);
  return terms;
}

/**
 * @param {{ settings: { apiKey: string, model: string, timeoutMs: number, maxAttempts: number, pauseMinutes: number }, logger: import('pino').Logger, client?: { transcribe: Function }, now?: () => number }} deps
 */
export function createSpeechService({
  settings,
  logger,
  client = createSarvamClient(settings),
  now = Date.now,
  storeRecording = saveRecording,
}) {
  let pausedUntil = 0;
  let pauseReason = null;
  let cachedKeyterms = null;

  function status() {
    if (!settings.apiKey) return { available: false, reason: 'NOT_CONFIGURED' };
    if (pausedUntil > now())
      return { available: false, reason: pauseReason, until: new Date(pausedUntil) };
    return { available: true };
  }

  async function keyterms() {
    if (cachedKeyterms && now() - cachedKeyterms.at < KEYTERMS_CACHE_MS)
      return cachedKeyterms.terms;
    const setting = await Setting.findById(KEYTERMS_SETTING).lean();
    cachedKeyterms = { at: now(), terms: setting?.value ?? [] };
    return cachedKeyterms.terms;
  }

  async function setKeyterms(value, actor, reason) {
    const terms = cleanKeyterms(value);
    const before = (await Setting.findById(KEYTERMS_SETTING).lean())?.value ?? [];
    await saveSetting(KEYTERMS_SETTING, terms, { actor, reason });
    await recordAudit({
      actor,
      action: 'SPEECH_KEYTERMS_UPDATED',
      entity: 'Setting',
      changes: { keyterms: { from: before, to: terms } },
      reason,
    });
    cachedKeyterms = null;
    return terms;
  }

  /** Lets an admin resume voice after fixing the key or adding credits. */
  function resume() {
    pausedUntil = 0;
    pauseReason = null;
  }

  async function transcribe({ employee, buffer, languageCode, mode }) {
    const started = now();
    const entry = {
      employee: employee._id,
      bytes: buffer.length,
      languageRequested: languageCode,
      mode,
    };
    const log = (outcome, extra = {}) =>
      TranscriptionLog.create({ ...entry, ...extra, outcome, latencyMs: now() - started });

    let audio;
    try {
      audio = await inspectAudio(buffer);
    } catch (err) {
      await log('AUDIO_REJECTED', { vendorCode: err.code });
      throw err;
    }
    entry.mediaType = audio.mediaType;
    entry.durationSeconds = Math.round(audio.durationSeconds * 100) / 100;

    const state = status();
    if (!state.available) {
      await log(state.reason === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'PAUSED');
      throw reply('UNAVAILABLE');
    }
    const terms = await keyterms();
    entry.keyterms = terms.length;

    let result;
    try {
      result = await client.transcribe({
        audio: buffer,
        ...audio,
        languageCode,
        mode,
        keyterms: terms,
      });
    } catch (err) {
      if (!(err instanceof SpeechError)) throw err;
      const details = { attempts: err.attempts, vendorStatus: err.status, vendorCode: err.code };
      await log(err.kind, details);
      if (err.kind === 'AUTH' || err.kind === 'QUOTA') {
        pausedUntil = now() + settings.pauseMinutes * 60_000;
        pauseReason = err.kind;
        // The alert field is for log-based alerting: someone must fix the key or add credits.
        logger.error(
          { alert: 'sarvam', kind: err.kind, ...details, pausedMinutes: settings.pauseMinutes },
          'Speech-to-text paused: check the Sarvam API key and credits',
        );
      } else {
        logger.warn({ kind: err.kind, ...details }, 'Transcription failed');
      }
      throw reply(err.kind);
    }

    const meaningful = isMeaningful(result.transcript);
    const saved = await log(meaningful ? 'OK' : 'NO_SPEECH', {
      attempts: result.attempts,
      languageDetected: result.languageCode,
      languageProbability: result.languageProbability,
      transcriptChars: result.transcript.length,
      vendorRequestId: result.requestId,
    });
    if (!meaningful) throw reply('NO_SPEECH');
    // Kept for the ticket's department to hear. If storing fails, the text still works.
    try {
      await storeRecording({
        transcriptionId: saved.id,
        employeeId: employee._id,
        buffer,
        mediaType: audio.mediaType,
        seconds: entry.durationSeconds,
        words: result.words,
      });
    } catch (err) {
      logger.warn({ err: err?.message }, 'Recording could not be stored');
    }
    return {
      transcriptionId: saved.id,
      transcript: result.transcript,
      languageCode: result.languageCode,
      languageProbability: result.languageProbability,
      durationSeconds: entry.durationSeconds,
    };
  }

  return { status, transcribe, keyterms, setKeyterms, resume };
}

/**
 * The employee's own successful, unused, recent transcriptions among `ids`, oldest first.
 * Anything else is ignored rather than refused: the ticket text is what matters.
 */
export async function usableTranscriptions(employeeId, ids, now = Date.now()) {
  if (!ids.length) return [];
  return TranscriptionLog.find({
    _id: { $in: ids },
    employee: employeeId,
    outcome: 'OK',
    ticket: { $exists: false },
    at: { $gt: new Date(now - TRANSCRIPTION_USABLE_MS) },
  })
    .sort({ at: 1 })
    .lean();
}
