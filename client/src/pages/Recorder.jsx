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

// Sarvam detects the language (Tamil, English or both) itself: the employee does not choose.
const LANGUAGE = 'unknown';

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

// Below this loudness (0–1) the microphone counts as silent; after QUIET_MS of silence the
// employee is told that nothing is being heard.
const QUIET_LEVEL = 0.02;
const QUIET_MS = 4000;

/** "1:05" for 65 seconds. */
export const clock = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * Records up to MAX_RECORDING_SECONDS in pieces Sarvam accepts and hands each piece's transcript
 * to onTranscript, in order (`continued` is true for every piece after the first). Every failure
 * leaves the typed path open; the audio is sent once and not kept.
 */
function useVoiceRecorder({ api, t, onTranscript }) {
  const [phase, setPhase] = useState('idle'); // idle | recording | transcribing
  const [available, setAvailable] = useState(true);
  const [statusVersion, setStatusVersion] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [message, setMessage] = useState({ text: '', error: false });
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const sessionRef = useRef(null);
  const audioRef = useRef(null);
  // Reads the microphone's loudness for the moving bars; null where the browser has no Web Audio.
  const [analyser, setAnalyser] = useState(null);

  const release = () => {
    clearInterval(timerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    audioRef.current?.close().catch(() => {});
    audioRef.current = null;
    setAnalyser(null);
  };

  // Only the loudness is read, to show that the microphone hears the employee; nothing is kept.
  const listen = (stream) => {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      const context = new AudioContextClass();
      const node = context.createAnalyser();
      node.fftSize = 512;
      context.createMediaStreamSource(stream).connect(node);
      context.resume?.().catch(() => {});
      audioRef.current = context;
      setAnalyser(node);
    } catch {
      // No bars; recording still works.
    }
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
        form.append('audio', blob, 'recording');
        form.append('languageCode', LANGUAGE);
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

    listen(streamRef.current);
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

  return { phase, available, seconds, message, start, stop, analyser };
}

/** Loudness 0–1 of the latest sound the analyser heard. */
function loudness(analyser, buffer) {
  analyser.getByteTimeDomainData(buffer);
  let sum = 0;
  for (const value of buffer) sum += ((value - 128) / 128) ** 2;
  return Math.sqrt(sum / buffer.length);
}

/**
 * Bars that move with the employee's voice, newest on the right, so they can see they are being
 * heard. Drawn straight onto the elements (no React render per frame). Calls onQuiet(true) after
 * QUIET_MS without sound, and onQuiet(false) when sound returns.
 */
function LevelBars({ analyser, bars = 12, onQuiet, wave = false }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!analyser || !ref.current) return undefined;
    const buffer = new Uint8Array(analyser.fftSize);
    const elements = [...ref.current.children];
    const levels = new Array(elements.length).fill(0);
    let frame;
    let last = 0;
    let lastSound = performance.now();
    let quiet = false;
    const draw = (now) => {
      frame = requestAnimationFrame(draw);
      if (now - last < 70) return;
      last = now;
      const level = loudness(analyser, buffer);
      if (level > QUIET_LEVEL) lastSound = now;
      const isQuiet = now - lastSound > QUIET_MS;
      if (isQuiet !== quiet) {
        quiet = isQuiet;
        onQuiet?.(isQuiet);
      }
      levels.shift();
      levels.push(Math.min(1, Math.sqrt(level) * 2.2));
      elements.forEach((element, i) => {
        // The wave is highest in the middle and spreads outwards, newest sound at the centre.
        const index = wave
          ? levels.length - 1 - Math.abs(i - Math.floor(elements.length / 2)) * 2
          : i;
        const value = levels[Math.max(0, index)] ?? 0;
        element.style.transform = `scaleY(${Math.max(0.15, value)})`;
      });
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      onQuiet?.(false);
    };
  }, [analyser, onQuiet, wave]);
  // Without Web Audio the wave still moves (a steady animation), so listening is visible.
  if (!analyser && !wave) return null;
  return (
    <div
      className={`level-bars${wave ? ' wave' : ''}${analyser ? '' : ' idle'}`}
      ref={ref}
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

/** Two rounded bars: the pause sign on the big round button while listening. */
const PauseSign = () => (
  <svg width="56" height="56" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <rect x="6" y="4.5" width="4" height="15" rx="1.6" fill="currentColor" />
    <rect x="14" y="4.5" width="4" height="15" rx="1.6" fill="currentColor" />
  </svg>
);

/**
 * The intake form's recorder: a large round button (microphone; pause while listening, which
 * stops and converts what was said; tapping again adds more), waves that move with the voice and
 * the time used. The language is detected automatically.
 */
export function Recorder({ api, t, onTranscript, disabled, continuing }) {
  const { phase, available, seconds, message, start, stop, analyser } = useVoiceRecorder({
    api,
    t,
    onTranscript,
  });
  const [quiet, setQuiet] = useState(false);
  const recording = phase === 'recording';
  const working = phase === 'transcribing';
  return (
    <fieldset className={`voice-box mic-stage${recording ? ' is-recording' : ''}`}>
      <legend className="sr-only">{t('voiceTitle')}</legend>
      <div className="mic-ring">
        <button
          type="button"
          className={`mic-button${recording ? ' on' : ''}`}
          aria-label={recording ? t('pauseRecording') : t('record')}
          disabled={!recording && (disabled || working || !available)}
          onClick={recording ? stop : start}
        >
          {working ? (
            <span className="rec-spinner big-spinner" aria-hidden="true" />
          ) : recording ? (
            <PauseSign />
          ) : (
            <Icon name="mic" size={64} />
          )}
        </button>
      </div>
      {recording ? (
        <div className="mic-live">
          <p className="mic-caption">
            <span className="rec-dot" aria-hidden="true" /> {t('listening')}{' '}
            <span className="rec-time">
              {t('recordingTime', { time: clock(seconds), max: clock(MAX_RECORDING_SECONDS) })}
            </span>
          </p>
          <LevelBars analyser={analyser} bars={29} onQuiet={setQuiet} wave />
          <p className={quiet ? 'rec-quiet' : 'hint'} role="status" aria-live="polite">
            {quiet ? t('cantHear') : t('tapToPause')}
          </p>
        </div>
      ) : (
        <>
          <p className="mic-caption">
            {working ? t('transcribing') : continuing ? t('tapToContinue') : t('tapToSpeak')}
          </p>
          <p className={message.error ? 'error' : 'hint'} role="status" aria-live="polite">
            {working ? '' : message.text || (available ? '' : t('voicePaused'))}
          </p>
        </>
      )}
    </fieldset>
  );
}

/**
 * A compact "Speak" control for a text box: the transcript is handed to onText to add to what is
 * already typed. Hidden while voice is paused; typing always stays available.
 */
export function VoiceInput({ api, t, onText, disabled }) {
  const { phase, available, seconds, message, start, stop, analyser } = useVoiceRecorder({
    api,
    t,
    onTranscript: ({ transcript, continued }) => onText(transcript, { continued }),
  });
  const [quiet, setQuiet] = useState(false);
  if (!available) return null;
  return (
    <div className="voice-inline">
      {phase === 'recording' ? (
        <button type="button" className="secondary record on" onClick={stop}>
          <span className="rec-dot" aria-hidden="true" /> {t('stop')} · {clock(seconds)} /{' '}
          {clock(MAX_RECORDING_SECONDS)}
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
      {phase === 'recording' && <LevelBars analyser={analyser} bars={10} onQuiet={setQuiet} />}
      <small
        className={message.error || (phase === 'recording' && quiet) ? 'error' : 'hint'}
        role="status"
        aria-live="polite"
      >
        {phase === 'transcribing'
          ? t('transcribing')
          : phase === 'recording'
            ? quiet
              ? t('cantHear')
              : t('listening')
            : message.text}
      </small>
    </div>
  );
}
