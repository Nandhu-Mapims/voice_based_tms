import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons.jsx';

// Sarvam's synchronous endpoint takes at most 30 seconds, so a longer recording is cut into
// pieces of SEGMENT_SECONDS, each transcribed as soon as it ends and added in order.
export const MAX_RECORDING_SECONDS = 120;
export const SEGMENT_SECONDS = 25;
const MIN_RECORDING_MS = 1000;
const PREFERRED_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

// What the employee picks, and what is sent to Sarvam. "Mixed" is Tamil speech with English
// words, transcribed in Sarvam's code-mixed mode (to be confirmed with the staff test set).
const VOICE_CHOICES = {
  unknown: { languageCode: 'unknown', mode: 'transcribe', label: 'langAuto' },
  'ta-IN': { languageCode: 'ta-IN', mode: 'transcribe', label: 'langTa' },
  'en-IN': { languageCode: 'en-IN', mode: 'transcribe', label: 'langEn' },
  mixed: { languageCode: 'ta-IN', mode: 'codemix', label: 'langMixed' },
};

// Server reply codes, in words the employee can act on. Each one points to typing instead.
const ERROR_KEYS = {
  NO_SPEECH: 'noSpeech',
  VOICE_BUSY: 'voiceBusy',
  VOICE_UNAVAILABLE: 'voiceUnavailable',
  VOICE_LIMIT: 'tooManyRecordings',
  AUDIO_TOO_LONG: 'audioTooLong',
  AUDIO_TOO_SHORT: 'tooShort',
  AUDIO_UNREADABLE: 'audioUnreadable',
};

const canRecord = () =>
  typeof window.MediaRecorder === 'function' && Boolean(navigator.mediaDevices?.getUserMedia);

/** "1:05" for 65 seconds. */
export const clock = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * Records up to MAX_RECORDING_SECONDS in pieces Sarvam accepts and hands each piece's transcript
 * to onTranscript, in order (`continued` is true for every piece after the first). Every failure
 * leaves the typed path open; the audio is sent once and not kept.
 */
function useVoiceRecorder({ api, t, choice, onTranscript }) {
  const [phase, setPhase] = useState('idle'); // idle | recording | transcribing
  const [available, setAvailable] = useState(true);
  const [statusVersion, setStatusVersion] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [message, setMessage] = useState({ text: '', error: false });
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const sessionRef = useRef(null);

  const release = () => {
    clearInterval(timerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  // Voice may be paused (invalid key, no credits, not configured): then only typing is offered.
  useEffect(() => {
    let current = true;
    api
      .get('/transcribe/status')
      .then((status) => current && setAvailable(status.available))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [api, statusVersion]);

  // Leaving the page stops the microphone without sending anything more.
  useEffect(
    () => () => {
      if (sessionRef.current) sessionRef.current.cancelled = true;
      if (recorderRef.current) recorderRef.current.onstop = null;
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
      release();
    },
    [],
  );

  const fail = (key) => {
    release();
    setPhase('idle');
    setMessage({ text: t(key), error: true });
  };

  const errorKey = (err) =>
    err.status === 0
      ? 'networkError'
      : (ERROR_KEYS[err.code] ?? (err.status >= 500 ? 'voiceBusy' : undefined));

  /** Sends one piece; pieces are queued so their text arrives in the order spoken. */
  function queuePiece(session, blob) {
    session.queue = session.queue.then(async () => {
      if (session.cancelled || session.stopSending) return;
      try {
        const form = new FormData();
        const selected = VOICE_CHOICES[choice] ?? VOICE_CHOICES.unknown;
        form.append('audio', blob, 'recording');
        form.append('languageCode', selected.languageCode);
        form.append('mode', selected.mode);
        const result = await api.post('/transcribe', form);
        if (session.cancelled) return;
        onTranscript({ ...result, continued: session.done > 0 });
        session.done += 1;
      } catch (err) {
        // A quiet piece (a pause while speaking) is not worth a message when others worked.
        if (err.code === 'NO_SPEECH' || err.code === 'AUDIO_TOO_SHORT') session.quiet += 1;
        else session.failed = err;
        // Limits and a paused service will refuse the rest too.
        if (['VOICE_LIMIT', 'VOICE_UNAVAILABLE', 'VOICE_BUSY'].includes(err.code))
          session.stopSending = true;
        if (err.code === 'VOICE_UNAVAILABLE') setStatusVersion((v) => v + 1);
      }
    });
  }

  function finish(session) {
    setPhase('transcribing');
    session.queue.then(() => {
      if (session.cancelled) return;
      setPhase('idle');
      const failed = session.failed;
      if (!session.done) {
        const key = failed ? errorKey(failed) : 'noSpeech';
        setMessage({ text: key ? t(key) : failed.message, error: true });
      } else if (failed) setMessage({ text: t('voicePartFailed'), error: true });
      else setMessage({ text: t('voiceDone'), error: false });
    });
  }

  async function start() {
    setMessage({ text: '', error: false });
    if (!canRecord()) return fail('voiceUnsupported');
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      return fail(err?.name === 'NotAllowedError' ? 'micDenied' : 'micUnavailable');
    }
    const mimeType = PREFERRED_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    const session = { queue: Promise.resolve(), done: 0, quiet: 0, failed: null, stopping: false };
    sessionRef.current = session;
    const startedAt = Date.now();

    // Each piece is a recorder of its own, so every piece is a complete audio file.
    const recordPiece = () => {
      let recorder;
      try {
        recorder = new MediaRecorder(streamRef.current, mimeType ? { mimeType } : undefined);
      } catch {
        return false;
      }
      const chunks = [];
      const pieceStart = Date.now();
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const long = Date.now() - pieceStart >= MIN_RECORDING_MS && chunks.length > 0;
        const first = session.pieces === 1;
        if (long) queuePiece(session, new Blob(chunks, { type }));
        // The next piece starts at once; if the browser refuses, what was said so far is kept.
        if (!session.stopping && recordPiece()) return;
        release();
        // Only a recording that is too short as a whole is an error; a short last piece is not.
        if (!long && first) return fail('tooShort');
        finish(session);
      };
      recorder.start();
      recorderRef.current = recorder;
      session.pieces = (session.pieces ?? 0) + 1;
      session.pieceStart = pieceStart;
      return true;
    };
    if (!recordPiece()) return fail('voiceUnsupported');

    setSeconds(0);
    setPhase('recording');
    timerRef.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(Math.min(elapsed, MAX_RECORDING_SECONDS));
      const recorder = recorderRef.current;
      if (recorder?.state !== 'recording') return;
      if (elapsed >= MAX_RECORDING_SECONDS) {
        session.stopping = true;
        recorder.stop();
      } else if (Date.now() - session.pieceStart >= SEGMENT_SECONDS * 1000) recorder.stop();
    }, 250);
  }

  const stop = () => {
    if (recorderRef.current?.state !== 'recording') return;
    if (sessionRef.current) sessionRef.current.stopping = true;
    recorderRef.current.stop();
  };

  return { phase, available, seconds, message, start, stop };
}

/** The intake form's recorder: language, a large record button and the time used. */
export function Recorder({ api, t, choice, onChoice, onTranscript, disabled }) {
  const { phase, available, seconds, message, start, stop } = useVoiceRecorder({
    api,
    t,
    choice,
    onTranscript,
  });
  return (
    <fieldset className="voice-box">
      <legend>{t('voiceTitle')}</legend>
      <label className="compact">
        {t('voiceLanguage')}
        <select
          value={VOICE_CHOICES[choice] ? choice : 'unknown'}
          disabled={phase !== 'idle' || !available}
          onChange={(e) => onChoice(e.target.value)}
        >
          {Object.entries(VOICE_CHOICES).map(([value, option]) => (
            <option key={value} value={value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </label>
      {phase === 'recording' ? (
        <button type="button" className="big record on" onClick={stop}>
          ■ {t('stop')}
        </button>
      ) : (
        <button
          type="button"
          className="big record"
          disabled={disabled || phase === 'transcribing' || !available}
          onClick={start}
        >
          ● {t('record')}
        </button>
      )}
      {phase === 'recording' && (
        <div className="meter">
          <progress max={MAX_RECORDING_SECONDS} value={seconds} aria-hidden="true" />
          <span>{t('recording', { time: clock(seconds), max: clock(MAX_RECORDING_SECONDS) })}</span>
        </div>
      )}
      <p className={message.error ? 'error' : 'hint'} role="status" aria-live="polite">
        {phase === 'transcribing'
          ? t('transcribing')
          : message.text ||
            (available ? t('voiceLimit', { max: clock(MAX_RECORDING_SECONDS) }) : t('voicePaused'))}
      </p>
    </fieldset>
  );
}

const CHOICE_KEY = 'vts-voice-choice';
const savedChoice = () => {
  try {
    const value = localStorage.getItem(CHOICE_KEY);
    return VOICE_CHOICES[value] ? value : 'unknown';
  } catch {
    return 'unknown';
  }
};

/**
 * A compact "Speak" control for a text box: the transcript is handed to onText to add to what is
 * already typed. Hidden while voice is paused; typing always stays available.
 */
export function VoiceInput({ api, t, onText, disabled }) {
  const [choice, setChoice] = useState(savedChoice);
  const { phase, available, seconds, message, start, stop } = useVoiceRecorder({
    api,
    t,
    choice,
    onTranscript: ({ transcript, continued }) => onText(transcript, { continued }),
  });
  if (!available) return null;
  const pick = (value) => {
    setChoice(value);
    try {
      localStorage.setItem(CHOICE_KEY, value);
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  };
  return (
    <div className="voice-inline">
      {phase === 'recording' ? (
        <button type="button" className="secondary record on" onClick={stop}>
          ■ {t('stop')} · {clock(seconds)} / {clock(MAX_RECORDING_SECONDS)}
        </button>
      ) : (
        <button
          type="button"
          className="secondary record"
          disabled={disabled || phase === 'transcribing'}
          onClick={start}
        >
          <Icon name="mic" size={18} /> {t('speak')}
        </button>
      )}
      <select
        aria-label={t('voiceLanguage')}
        value={choice}
        disabled={phase !== 'idle'}
        onChange={(e) => pick(e.target.value)}
      >
        {Object.entries(VOICE_CHOICES).map(([value, option]) => (
          <option key={value} value={value}>
            {t(option.label)}
          </option>
        ))}
      </select>
      <small className={message.error ? 'error' : 'hint'} role="status" aria-live="polite">
        {phase === 'transcribing' ? t('transcribing') : message.text}
      </small>
    </div>
  );
}
