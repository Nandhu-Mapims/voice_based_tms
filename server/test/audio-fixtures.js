// Audio for tests: two short tone recordings made by Edge's MediaRecorder (no speech), and
// generated silent WAV files of any length.
import { readFileSync } from 'node:fs';

export const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

/** A silent 8 kHz mono 16-bit WAV of the given length. */
export function silentWav(seconds) {
  const samples = Math.round(8000 * seconds);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(samples * 2, 40);
  return Buffer.concat([header, Buffer.alloc(samples * 2)]);
}
