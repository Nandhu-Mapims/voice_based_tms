// Stand-in for Sarvam's speech-to-text endpoint for the browser tests. POST /__mode with
// {"mode":"ok"|"error"} switches how it answers; GET /health is for Playwright's start-up check.
import http from 'node:http';
import { SARVAM_PORT, TRANSCRIPT } from './env.js';

let mode = 'ok';
let calls = 0;
http
  .createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const json = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/health') return json(200, { ok: true, calls, mode });
      if (req.url === '/__mode') {
        mode = JSON.parse(Buffer.concat(chunks).toString() || '{}').mode ?? 'ok';
        return json(200, { mode });
      }
      calls += 1;
      if (mode === 'error') return json(503, { error: { message: 'Service unavailable' } });
      // Word timings when asked (timestamp_granularity=word): 0.15 s a word from the start.
      const timed = Buffer.concat(chunks).includes('name="timestamp_granularity"');
      json(200, {
        request_id: `e2e-${calls}`,
        transcript: TRANSCRIPT,
        ...(timed && {
          words: TRANSCRIPT.split(' ').map((text, i) => ({
            text,
            start: i * 0.15,
            end: i * 0.15 + 0.14,
          })),
        }),
        language_code: 'en-IN',
        language_probability: 0.95,
      });
    });
  })
  .listen(SARVAM_PORT, '127.0.0.1');
