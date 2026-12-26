// Audio checks and the Sarvam client's error mapping and retries. No database or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectAudio, isMeaningful, sniffAudio } from '../src/speech/audio.js';
import {
  classifySarvamError,
  createSarvamClient,
  retryAfterMs,
  SpeechError,
  wordTimings,
} from '../src/speech/sarvam.js';
import { errorRates } from '../src/speech/metrics.js';
import { cleanKeyterms } from '../src/speech/service.js';
import { fixture, silentWav } from './audio-fixtures.js';

test('measures real browser recordings, which carry no duration header', async () => {
  const webm = await inspectAudio(fixture('edge-tone-3s.webm'));
  assert.equal(webm.mediaType, 'audio/webm');
  assert.ok(Math.abs(webm.durationSeconds - 3) < 0.2, String(webm.durationSeconds));
  const mp4 = await inspectAudio(fixture('edge-tone-3s.m4a'));
  assert.equal(mp4.mediaType, 'audio/mp4');
  assert.ok(Math.abs(mp4.durationSeconds - 3) < 0.2, String(mp4.durationSeconds));
});

test('refuses recordings Sarvam would refuse, before sending them', async () => {
  const code = async (buffer) => {
    try {
      await inspectAudio(buffer);
      return 'accepted';
    } catch (err) {
      return err.code;
    }
  };
  assert.equal(await code(silentWav(5)), 'accepted');
  assert.equal(await code(silentWav(31)), 'AUDIO_TOO_LONG');
  assert.equal(await code(silentWav(0.2)), 'AUDIO_TOO_SHORT');
  assert.equal(await code(Buffer.from('<html>not audio</html>')), 'AUDIO_UNREADABLE');
  assert.equal(await code(fixture('edge-tone-3s.webm').subarray(0, 120)), 'AUDIO_UNREADABLE');
  assert.equal(sniffAudio(Buffer.from('OggS\0\0\0\0\0\0\0\0')).mediaType, 'audio/ogg');
});

test('a transcript needs at least two letters to count as speech', () => {
  assert.equal(isMeaningful(''), false);
  assert.equal(isMeaningful(' . , ? '), false);
  assert.equal(isMeaningful('ம'), false);
  assert.equal(isMeaningful('மின்சாரம் இல்லை'), true);
  assert.equal(isMeaningful('AC not working'), true);
});

test('maps Sarvam errors to what we do next', () => {
  const kind = (status, code) => classifySarvamError(status, { error: { code } });
  assert.deepEqual(kind(400, 'invalid_request_error'), {
    kind: 'INVALID_AUDIO',
    retryable: false,
    code: 'invalid_request_error',
  });
  assert.equal(kind(403, 'invalid_api_key_error').kind, 'AUTH');
  assert.equal(kind(402, 'insufficient_quota_error').kind, 'QUOTA');
  assert.equal(kind(429, 'seat_budget_exhausted_error').kind, 'QUOTA');
  assert.equal(kind(429, 'seat_budget_exhausted_error').retryable, false);
  assert.equal(kind(429, 'rate_limit_exceeded_error').retryable, true);
  assert.equal(kind(429, 'audio_duration_busy_error').kind, 'RATE_LIMIT');
  assert.equal(kind(503, 'model_overloaded').retryable, true);
  assert.equal(kind(404, 'not_found_error').kind, 'REJECTED');
  assert.equal(retryAfterMs('2'), 2000);
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 7000), 3000);
  assert.equal(retryAfterMs('soon'), null);
});

function fakeSarvam(replies) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, form: Object.fromEntries(init.body.entries()) });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body ?? {}), {
      status: next.status ?? 200,
      headers: next.headers ?? {},
    });
  };
  return { calls, fetchImpl };
}
const settings = { apiKey: 'test-key', model: 'saaras:v4', timeoutMs: 5000, maxAttempts: 3 };
const request = {
  audio: Buffer.from('audio'),
  mediaType: 'audio/webm',
  extension: 'webm',
  languageCode: 'ta-IN',
  mode: 'codemix',
  keyterms: ['MAPIMS', 'Casualty'],
};
const ok = {
  body: { transcript: ' ஏசி வேலை செய்யவில்லை ', language_code: 'ta-IN', request_id: 'r1' },
};

test('sends the documented fields and returns the transcript', async () => {
  const { calls, fetchImpl } = fakeSarvam([ok]);
  const result = await createSarvamClient(settings, { fetchImpl }).transcribe(request);
  assert.equal(result.transcript, 'ஏசி வேலை செய்யவில்லை');
  assert.equal(result.languageCode, 'ta-IN');
  assert.equal(result.attempts, 1);
  assert.equal(calls[0].url, 'https://api.sarvam.ai/speech-to-text');
  assert.equal(calls[0].init.headers['api-subscription-key'], 'test-key');
  const { file, ...fields } = calls[0].form;
  assert.equal(file.name, 'recording.webm');
  assert.deepEqual(fields, {
    model: 'saaras:v4',
    language_code: 'ta-IN',
    mode: 'codemix',
    keyterms: '["MAPIMS","Casualty"]',
    timestamp_granularity: 'word',
  });
  assert.equal(result.words, null, 'no timings in this reply');
});

test('word timings are asked for on saaras:v4 and kept with the transcript', async () => {
  const timed = {
    body: {
      ...ok.body,
      words: [
        { text: 'ஏசி', start: 0.12, end: 0.5 },
        { text: 'வேலை', start: 0.5, end: 0.9 },
        { text: ' ', start: 1, end: 1.1 },
        { text: 'செய்யவில்லை', start: null, end: null },
      ],
    },
  };
  let fake = fakeSarvam([timed]);
  const result = await createSarvamClient(settings, fake).transcribe(request);
  assert.deepEqual(result.words, [
    { text: 'ஏசி', start: 0.12, end: 0.5 },
    { text: 'வேலை', start: 0.5, end: 0.9 },
    { text: 'செய்யவில்லை', start: null, end: null },
  ]);

  // Other models have no word timings: not asked for.
  fake = fakeSarvam([timed]);
  const older = await createSarvamClient({ ...settings, model: 'saaras:v3' }, fake).transcribe(
    request,
  );
  assert.equal(fake.calls[0].form.timestamp_granularity, undefined);
  assert.equal(older.words, null);

  // Refused with timings: asked once more without them, and the text still comes back.
  fake = fakeSarvam([{ status: 400, body: { error: { code: 'invalid_request_error' } } }, ok]);
  const retried = await createSarvamClient(settings, fake).transcribe(request);
  assert.equal(retried.transcript, 'ஏசி வேலை செய்யவில்லை');
  assert.equal(fake.calls[1].form.timestamp_granularity, undefined);

  assert.equal(wordTimings({ timestamps: { words: ['chunk'] } }), null, 'legacy chunks ignored');
  assert.equal(wordTimings({}), null);
});

test('retries only transient failures, with backoff and Retry-After', async () => {
  const waits = [];
  const sleep = async (ms) => void waits.push(ms);
  const random = () => 0;

  let fake = fakeSarvam([
    { status: 503, body: { error: { code: 'model_overloaded' } } },
    {
      status: 429,
      body: { error: { code: 'rate_limit_exceeded_error' } },
      headers: { 'Retry-After': '1' },
    },
    ok,
  ]);
  const result = await createSarvamClient(settings, { ...fake, sleep, random }).transcribe(request);
  assert.equal(result.attempts, 3);
  assert.deepEqual(waits, [400, 1000]);

  fake = fakeSarvam([{ status: 403, body: { error: { code: 'invalid_api_key_error' } } }]);
  await assert.rejects(createSarvamClient(settings, { ...fake, sleep }).transcribe(request), {
    kind: 'AUTH',
    attempts: 1,
    status: 403,
    code: 'invalid_api_key_error',
  });

  const refused = { status: 400, body: { error: { code: 'invalid_request_error' } } };
  fake = fakeSarvam([refused, refused]);
  await assert.rejects(createSarvamClient(settings, { ...fake, sleep }).transcribe(request), {
    kind: 'INVALID_AUDIO',
  });
  assert.equal(fake.calls.length, 2, 'once more without word timings, then no retry');

  fake = fakeSarvam([new TypeError('fetch failed'), { status: 502 }, { status: 500 }]);
  await assert.rejects(createSarvamClient(settings, { ...fake, sleep }).transcribe(request), {
    kind: 'UPSTREAM',
    attempts: 3,
  });

  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  fake = fakeSarvam([timeout, timeout, timeout]);
  await assert.rejects(createSarvamClient(settings, { ...fake, sleep }).transcribe(request), {
    kind: 'TIMEOUT',
  });
});

test('does not call Sarvam without a key', async () => {
  const fake = fakeSarvam([]);
  await assert.rejects(
    createSarvamClient({ ...settings, apiKey: '' }, fake).transcribe(request),
    (err) => err instanceof SpeechError && err.kind === 'NOT_CONFIGURED',
  );
  assert.equal(fake.calls.length, 0);
});

test('keyterms are trimmed, de-duplicated and limited', () => {
  assert.deepEqual(cleanKeyterms([' MAPIMS ', 'mapims', 'Cath  Lab', '']), ['MAPIMS', 'Cath Lab']);
  assert.throws(() => cleanKeyterms(['x'.repeat(65)]), /64 characters/);
  assert.throws(
    () => cleanKeyterms(Array.from({ length: 51 }, (_, i) => `term ${i}`)),
    /At most 50/,
  );
  assert.throws(() => cleanKeyterms('MAPIMS'), /list/);
});

test('scores a transcript against the expected text', () => {
  assert.deepEqual(
    errorRates('Printer in OPD is not printing.', 'printer in OPD is not printing'),
    {
      cer: 0,
      wer: 0,
    },
  );
  assert.deepEqual(errorRates('the lift is stuck', 'the left is stuck'), { cer: 0.071, wer: 0.25 });
  const tamil = errorRates('ஏசி வேலை செய்யவில்லை', 'ஏசி வேலை செய்யவில்ல');
  assert.ok(tamil.cer > 0 && tamil.cer < 0.1, String(tamil.cer));
  assert.deepEqual(errorRates('', 'anything'), { cer: null, wer: null });
});
