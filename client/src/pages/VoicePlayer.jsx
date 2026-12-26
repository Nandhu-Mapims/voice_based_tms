import { useEffect, useRef, useState } from 'react';

// The employee's recordings on the ticket page: one player for all the pieces (each piece is a
// separate file of up to 25 s), with a waveform drawn from the audio itself, seeking and speed,
// and the transcript below. When Sarvam gave word timings for every piece, the word being heard
// is highlighted; otherwise the text is shown as it is, without pretending to follow the audio.

const BARS = 120;
const BAR_KEYS = Array.from({ length: BARS }, (_, index) => `bar-${index}`);
const RATES = [0.75, 1, 1.25, 1.5, 2];
// Speech needs no more: the joined track stays small (about 3 MB for two minutes).
const SAMPLE_RATE = 24000;

export const clockText = (value) => {
  const seconds = Number.isFinite(value) ? Math.max(0, value) : 0;
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
};

async function decodePieces(blobs) {
  const Context = window.AudioContext ?? window.webkitAudioContext;
  const context = new Context();
  try {
    const buffers = [];
    for (const blob of blobs) buffers.push(await context.decodeAudioData(await blob.arrayBuffer()));
    return buffers;
  } finally {
    context.close?.();
  }
}

/** The pieces one after another, as one mono track. */
function joinPieces(buffers) {
  const total = buffers.reduce((sum, buffer) => sum + buffer.duration, 0);
  const length = Math.max(1, Math.ceil(total * SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, length, SAMPLE_RATE);
  let at = 0;
  for (const buffer of buffers) {
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start(at);
    at += buffer.duration;
  }
  return offline.startRendering();
}

/** 16-bit PCM WAV of a mono buffer, for one <audio> element that can seek and change speed. */
function wavBlob(buffer) {
  const data = buffer.getChannelData(0);
  const bytes = new ArrayBuffer(44 + data.length * 2);
  const view = new DataView(bytes);
  const text = (offset, value) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + data.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, data[i]));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

/** The loudest sample in each of `count` slices, scaled so the loudest slice is full height. */
function peaks(buffer, count) {
  const data = buffer.getChannelData(0);
  const size = Math.max(1, Math.floor(data.length / count));
  const found = [];
  for (let bar = 0; bar < count; bar += 1) {
    let loudest = 0;
    const end = Math.min(data.length, (bar + 1) * size);
    for (let i = bar * size; i < end; i += 1) loudest = Math.max(loudest, Math.abs(data[i]));
    found.push(loudest);
  }
  const top = Math.max(...found, 1e-6);
  return found.map((value) => Math.max(0.06, value / top));
}

/** Every piece's words on one timeline, or null when a piece has no timings. */
function timedWords(recordings, durations) {
  if (!recordings.length || !recordings.every((r) => r.words?.length)) return null;
  const words = [];
  let offset = 0;
  recordings.forEach((recording, index) => {
    recording.words.forEach((word, position) =>
      words.push({
        key: `${recording.id}-${position}`,
        text: word.text,
        start: word.start == null ? null : word.start + offset,
        end: word.end == null ? null : word.end + offset,
      }),
    );
    offset += durations[index] ?? recording.seconds ?? 0;
  });
  return words;
}

// Letters only, to see whether the employee changed the text after it was transcribed.
const letters = (value) => value.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();

export function VoicePlayer({ api, t, ticketId, recordings, description }) {
  // { url, peaks, durations } once joined; { pieces: [url] } when the browser cannot decode them.
  const [track, setTrack] = useState(null);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(() =>
    recordings.reduce((sum, r) => sum + (r.seconds ?? 0), 0),
  );
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const audioRef = useRef(null);
  const ids = recordings.map((r) => r.id).join(',');

  useEffect(() => {
    let alive = true;
    const urls = [];
    (async () => {
      let blobs;
      try {
        blobs = await Promise.all(
          ids.split(',').map((id) => api.blob(`/tickets/${ticketId}/recordings/${id}`)),
        );
      } catch {
        if (alive) setFailed(true);
        return;
      }
      try {
        const buffers = await decodePieces(blobs);
        const joined = await joinPieces(buffers);
        const url = URL.createObjectURL(wavBlob(joined));
        urls.push(url);
        if (alive)
          setTrack({ url, peaks: peaks(joined, BARS), durations: buffers.map((b) => b.duration) });
      } catch {
        // This browser cannot decode the recording format: offer the pieces as they are.
        const pieces = blobs.map((blob) => {
          const url = URL.createObjectURL(blob);
          urls.push(url);
          return url;
        });
        if (alive) setTrack({ pieces });
      }
    })();
    return () => {
      alive = false; // the <audio> element goes with the component, which stops it
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [api, ticketId, ids]);

  // Follows the audio smoothly while it plays (timeupdate alone comes only a few times a second).
  useEffect(() => {
    if (!playing) return undefined;
    let frame;
    const follow = () => {
      setTime(audioRef.current?.currentTime ?? 0);
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate, track]);

  const ready = Boolean(track?.url) && !failed;
  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => setFailed(true));
    else audio.pause();
  };
  const seek = (value) => {
    if (audioRef.current) audioRef.current.currentTime = value;
    setTime(value);
  };

  const words = ready ? timedWords(recordings, track.durations) : null;
  const spoken = words
    ? words.findIndex((w) => w.start != null && w.end != null && time >= w.start && time < w.end)
    : -1;
  const edited = words && letters(words.map((w) => w.text).join('')) !== letters(description);
  const played = duration ? time / duration : 0;

  return (
    <div className="voice-player">
      {track?.pieces ? (
        <div className="audio-pieces">
          {track.pieces.map((url, index) => (
            <audio key={url} controls preload="metadata" src={url}>
              {t('recordingPlayError')} {index + 1}
            </audio>
          ))}
        </div>
      ) : (
        <div className={`audio-player${playing ? ' is-playing' : ''}`}>
          {track?.url && (
            <audio
              ref={audioRef}
              src={track.url}
              preload="auto"
              onLoadedMetadata={(e) => {
                e.currentTarget.playbackRate = rate;
                if (Number.isFinite(e.currentTarget.duration))
                  setDuration(e.currentTarget.duration);
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => {
                setPlaying(false);
                setTime(0);
              }}
              onTimeUpdate={(e) => !playing && setTime(e.currentTarget.currentTime)}
              onError={() => setFailed(true)}
            />
          )}
          <button
            type="button"
            className="play-button"
            aria-label={playing ? t('pausePlayback') : t('playRecording')}
            disabled={!ready}
            onClick={toggle}
          >
            {!track && !failed ? (
              <span className="rec-spinner" aria-hidden="true" />
            ) : playing ? (
              <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <rect x="6" y="5" width="4" height="14" rx="1.5" fill="currentColor" />
                <rect x="14" y="5" width="4" height="14" rx="1.5" fill="currentColor" />
              </svg>
            ) : (
              <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path
                  d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"
                  fill="currentColor"
                />
              </svg>
            )}
          </button>
          <div className="audio-body">
            <div className="waveform">
              <div className="waveform-bars" aria-hidden="true">
                {BAR_KEYS.map((key, index) => (
                  <span
                    key={key}
                    className={
                      track?.peaks && (index + 0.5) / BARS <= played ? 'played' : undefined
                    }
                    style={{ height: `${Math.round((track?.peaks?.[index] ?? 0.06) * 100)}%` }}
                  />
                ))}
              </div>
              <input
                type="range"
                className="seek"
                aria-label={t('seekRecording')}
                aria-valuetext={`${clockText(time)} / ${clockText(duration)}`}
                min={0}
                max={duration || 0}
                step={0.05}
                value={Math.min(time, duration || 0)}
                disabled={!ready}
                onChange={(e) => seek(Number(e.target.value))}
              />
            </div>
            <div className="audio-meta">
              <span className="audio-time">
                {clockText(time)} / {clockText(duration)}
              </span>
              <label className="audio-rate">
                {t('playbackSpeed')}
                <select
                  value={rate}
                  disabled={!ready}
                  onChange={(e) => setRate(Number(e.target.value))}
                >
                  {RATES.map((value) => (
                    <option key={value} value={value}>
                      {value}×
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </div>
      )}
      {failed && (
        <p className="error" role="alert">
          {t('recordingPlayError')}
        </p>
      )}

      {words ? (
        <>
          <p className="description transcript">
            {words.map((word, index) => (
              <span key={word.key} className={index === spoken ? 'spoken' : undefined}>
                {word.text}{' '}
              </span>
            ))}
          </p>
          {edited && (
            <>
              <p className="as-submitted">{t('asSubmitted')}</p>
              <p className="description">{description}</p>
            </>
          )}
        </>
      ) : (
        <p className="description">{description}</p>
      )}
    </div>
  );
}
