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

const canRecord = () =>
  typeof window.MediaRecorder === 'function' && Boolean(navigator.mediaDevices?.getUserMedia);

/**
 * Records up to MAX_RECORDING_SECONDS and returns the transcript through onTranscript. Every
 * failure leaves the typed path open; the audio is sent once and not kept.
 */
export function Recorder({ api, t, languageCode, onLanguageCode, onTranscript, disabled }) {
  const [phase, setPhase] = useState('idle'); // idle | recording | transcribing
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
      form.append('audio', blob, 'recording');
      form.append('languageCode', languageCode);
      const result = await api.post('/transcribe', form);
      onTranscript(result.transcript, result.languageCode);
      setMessage({ text: t('voiceDone'), error: false });
    } catch (err) {
      const key = { 0: 'networkError', 422: 'noSpeech', 503: 'voiceUnavailable' }[err.status];
      setMessage({ text: key ? t(key) : err.message, error: true });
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
          value={languageCode}
          disabled={phase !== 'idle'}
          onChange={(e) => onLanguageCode(e.target.value)}
        >
          <option value="unknown">{t('langAuto')}</option>
          <option value="ta-IN">{t('langTa')}</option>
          <option value="en-IN">{t('langEn')}</option>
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
          disabled={disabled || phase === 'transcribing'}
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
          : message.text || t('voiceLimit', { max: MAX_RECORDING_SECONDS })}
      </p>
    </fieldset>
  );
}
