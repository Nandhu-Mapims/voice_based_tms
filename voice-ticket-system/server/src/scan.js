// Virus check for attachments through ClamAV's clamd (INSTREAM over TCP). Off when CLAMAV_HOST is
// empty. When it is on, a file is stored only after clamd says it is clean: if clamd cannot be
// reached the upload is refused (fail closed), never stored unchecked. The ticket itself never
// depends on this.
import net from 'node:net';
import { HttpError } from './http.js';

const CHUNK = 64 * 1024;

/** Sends the bytes to clamd and returns its one-line answer, e.g. "stream: OK". */
export function clamdInstream(buffer, { host, port, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const replies = [];
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('clamd timed out')));
    socket.on('error', (error) => finish(error));
    socket.on('data', (data) => replies.push(data));
    socket.on('end', () =>
      finish(null, Buffer.concat(replies).toString('utf8').replace(/\0/g, '').trim()),
    );
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let offset = 0; offset < buffer.length; offset += CHUNK) {
        const chunk = buffer.subarray(offset, offset + CHUNK);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.end(Buffer.alloc(4));
    });
  });
}

/** Reads clamd's answer: clean, a named finding, or an error. */
export function readVerdict(reply) {
  const text = String(reply ?? '').replace(/^stream:\s*/, '');
  if (text === 'OK') return { clean: true };
  const found = /^(.+) FOUND$/.exec(text);
  if (found) return { clean: false, signature: found[1] };
  return { error: text || 'empty reply' };
}

/**
 * @param {{ host: string, port: number, timeoutMs: number }} settings
 * @returns {{ enabled: boolean, check(buffer: Buffer): Promise<{ clean: true } | { clean: false, signature: string }> }}
 */
export function createFileScanner(settings, logger) {
  if (!settings.host) return { enabled: false, check: async () => ({ clean: true }) };
  return {
    enabled: true,
    async check(buffer) {
      let verdict;
      try {
        verdict = readVerdict(await clamdInstream(buffer, settings));
      } catch (error) {
        verdict = { error: error.message };
      }
      if (verdict.error) {
        logger.error({ alert: 'clamav', reason: verdict.error }, 'Virus check unavailable');
        throw new HttpError(
          503,
          'Files cannot be checked for viruses right now. Try again later; the ticket itself is saved.',
          'SCAN_UNAVAILABLE',
        );
      }
      return verdict;
    },
  };
}
