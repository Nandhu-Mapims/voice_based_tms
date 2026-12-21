// Checks an uploaded recording before it is sent to Sarvam: the real container (from its first
// bytes, not the browser's label) and the real duration. The audio is only read in memory.
import { parseBuffer } from 'music-metadata';
import { HttpError } from '../http.js';

// Sarvam's synchronous endpoint refuses more than 30 seconds; the browser stops at 28.
export const MAX_AUDIO_SECONDS = 30;
export const MIN_AUDIO_SECONDS = 0.5;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

const CONTAINERS = [
  { mediaType: 'audio/webm', extension: 'webm', test: (b) => b.readUInt32BE(0) === 0x1a45dfa3 },
  { mediaType: 'audio/ogg', extension: 'ogg', test: (b) => b.toString('latin1', 0, 4) === 'OggS' },
  { mediaType: 'audio/mp4', extension: 'm4a', test: (b) => b.toString('latin1', 4, 8) === 'ftyp' },
  {
    mediaType: 'audio/wav',
    extension: 'wav',
    test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE',
  },
  {
    mediaType: 'audio/mpeg',
    extension: 'mp3',
    test: (b) => b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  },
];

/** The container named by the file's first bytes, or null. */
export function sniffAudio(buffer) {
  if (!buffer || buffer.length < 12) return null;
  return CONTAINERS.find((container) => container.test(buffer)) ?? null;
}

/**
 * @returns {Promise<{ mediaType: string, extension: string, durationSeconds: number }>}
 * @throws HttpError 400 for anything Sarvam would refuse, with a code the client can show.
 */
export async function inspectAudio(buffer) {
  const container = sniffAudio(buffer);
  if (!container)
    throw new HttpError(
      400,
      'The recording is not in a supported audio format',
      'AUDIO_UNREADABLE',
    );
  let durationSeconds;
  try {
    // duration: true makes the parser scan the file; browser WebM has no duration header.
    const metadata = await parseBuffer(
      buffer,
      { mimeType: container.mediaType, size: buffer.length },
      { duration: true, skipCovers: true },
    );
    durationSeconds = metadata.format.duration;
  } catch {
    durationSeconds = undefined;
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0)
    throw new HttpError(400, 'The recording could not be read. Record again.', 'AUDIO_UNREADABLE');
  if (durationSeconds > MAX_AUDIO_SECONDS)
    throw new HttpError(
      400,
      `Recordings can be at most ${MAX_AUDIO_SECONDS} seconds`,
      'AUDIO_TOO_LONG',
    );
  if (durationSeconds < MIN_AUDIO_SECONDS)
    throw new HttpError(400, 'The recording was too short', 'AUDIO_TOO_SHORT');
  return { mediaType: container.mediaType, extension: container.extension, durationSeconds };
}

/** True when a transcript has at least two letters: not empty, punctuation or a lone sound. */
export function isMeaningful(transcript) {
  return (String(transcript ?? '').match(/\p{L}/gu) ?? []).length >= 2;
}
