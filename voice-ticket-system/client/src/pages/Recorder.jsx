import { useEffect, useRef, useState } from 'react';

// Sarvam's synchronous endpoint takes at most 30 seconds; stop a little before that.
export const MAX_RECORDING_SECONDS = 28;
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

/**
 * Records up to MAX_RECORDING_SECONDS and returns the transcript through onTranscript. Every
 * failure leaves the typed path open; the audio is sent once and not kept.
 */
export function Recorder({ api, t, choice, onChoice, onTranscript, disabled }) {
  const [phase, setPhase] = useState('idle'); // idle | recording | transcribing
  const [available, setAvailable] = useState(true);
  const [statusVersion, setStatusVersion] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [message, setMessage] = useState({ text: '', error: false });
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);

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

  // Leaving the page stops the microphone without sending anything.
  useEffect(
    () => () => {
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

  async function transcribe(blob) {
    setPhase('transcribing');
    try {
      const form = new FormData();
      const selected = VOICE_CHOICES[choice] ?? VOICE_CHOICES.unknown;
      form.append('audio', blob, 'recording');
      form.append('languageCode', selected.languageCode);
      form.append('mode', selected.mode);
      const result = await api.post('/transcribe', form);
      onTranscript(result);
      setMessage({ text: t('voiceDone'), error: false });
    } catch (err) {
      const key = err.status === 0 ? 'networkError' : ERROR_KEYS[err.code];
      setMessage({ text: key ? t(key) : err.message, error: true });
      if (err.code === 'VOICE_UNAVAILABLE') setStatusVersion((v) => v + 1);
    } finally {
      setPhase('idle');
    }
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
    const chunks = [];
    const startedAt = Date.now();
    try {
      recorderRef.current = new MediaRecorder(
        streamRef.current,
        mimeType ? { mimeType } : undefined,
      );
    } catch {
      return fail('voiceUnsupported');
    }
    recorderRef.current.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorderRef.current.onstop = () => {
      const type = recorderRef.current.mimeType || mimeType || 'audio/webm';
      release();
      if (Date.now() - startedAt < MIN_RECORDING_MS || !chunks.length) return fail('tooShort');
      transcribe(new Blob(chunks, { type }));
    };
    recorderRef.current.start();
    setSeconds(0);
    setPhase('recording');
    timerRef.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(Math.min(elapsed, MAX_RECORDING_SECONDS));
      if (elapsed >= MAX_RECORDING_SECONDS && recorderRef.current?.state === 'recording')
        recorderRef.current.stop();
    }, 250);
  }

  const stop = () => recorderRef.current?.state === 'recording' && recorderRef.current.stop();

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
          <span>{t('recording', { seconds, max: MAX_RECORDING_SECONDS })}</span>
        </div>
      )}
      <p className={message.error ? 'error' : 'hint'} role="status" aria-live="polite">
        {phase === 'transcribing'
          ? t('transcribing')
          : message.text ||
            (available ? t('voiceLimit', { max: MAX_RECORDING_SECONDS }) : t('voicePaused'))}
      </p>
    </fieldset>
  );
}
