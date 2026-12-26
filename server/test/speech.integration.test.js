// Phase 4 acceptance scenarios through the HTTP API against a real MongoDB, with a stand-in for
// Sarvam: audio checks, vendor failures and the pause, the usage log (no audio or text), ticket
// language from the employee's own recordings, keyterms and the usage page.
// Skipped unless TEST_MONGO_URI is set (see README). Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Ticket, TranscriptionLog } from '../src/models.js';
import { deleteUnusedRecordings } from '../src/speech/recordings.js';
import { SpeechError } from '../src/speech/sarvam.js';
import { fixture, silentWav } from './audio-fixtures.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
let api;
const tokens = {};
const ids = {};

// Each test sets what the next Sarvam call does; every call is recorded.
const sarvam = {
  calls: [],
  reply: () => ({ transcript: 'AC not working in ward 5', languageCode: 'en-IN' }),
  async transcribe(request) {
    this.calls.push(request);
    const result = await this.reply(request);
    return { languageProbability: null, requestId: 'req-1', attempts: 1, ...result };
  },
};

before(async () => {
  if (skip) return;
  api = await startTestApi({
    env: { SARVAM_API_KEY: 'test-key', SARVAM_RATE_LIMIT_PER_EMPLOYEE: '40' },
    speechClient: sarvam,
  });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  await api.createAccount({ employeeId: 'E1', name: 'Anitha' });
  await api.createAccount({ employeeId: 'E2', name: 'Kumar' });
  tokens.admin = await api.login('ADMIN1');
  tokens.e1 = await api.login('E1');
  tokens.e2 = await api.login('E2');
});
after(async () => {
  if (!skip) await api.close();
});

function record(token, audio, fields = {}, name = 'clip.webm') {
  const form = new FormData();
  form.append('audio', new Blob([audio], { type: 'audio/webm' }), name);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return api.call('POST', '/transcribe', { token, form });
}

test(
  'a browser recording is checked, transcribed and logged without its content',
  { skip },
  async () => {
    assert.deepEqual((await api.call('GET', '/transcribe/status', { token: tokens.e1 })).data, {
      available: true,
    });
    sarvam.reply = () => ({
      transcript: 'வார்டு 5ல் ஏசி வேலை செய்யவில்லை',
      languageCode: 'ta-IN',
      languageProbability: 0.93,
    });
    const result = await record(tokens.e1, fixture('edge-tone-3s.webm'), {
      languageCode: 'unknown',
      mode: 'codemix',
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.transcript, 'வார்டு 5ல் ஏசி வேலை செய்யவில்லை');
    assert.equal(result.data.languageCode, 'ta-IN');
    ids.tamil = result.data.transcriptionId;

    const sent = sarvam.calls.at(-1);
    assert.deepEqual(
      [sent.mediaType, sent.extension, sent.languageCode, sent.mode],
      ['audio/webm', 'webm', 'unknown', 'codemix'],
    );

    const log = await TranscriptionLog.findById(ids.tamil).lean();
    assert.equal(log.outcome, 'OK');
    assert.ok(Math.abs(log.durationSeconds - 3) < 0.2);
    assert.equal(log.transcriptChars, 31);
    const stored = JSON.stringify(log);
    assert.ok(!stored.includes('ஏசி'), 'the transcript text is not kept');
    assert.ok(!('audio' in log) && !('transcript' in log));

    // The browser's label is not trusted: an MP4 named .webm is still measured as MP4.
    sarvam.reply = () => ({ transcript: 'Printer jam in OPD', languageCode: 'en-IN' });
    const mp4 = await record(tokens.e1, fixture('edge-tone-3s.m4a'), { languageCode: 'en-IN' });
    assert.equal(sarvam.calls.at(-1).mediaType, 'audio/mp4');
    ids.english = mp4.data.transcriptionId;
  },
);

test('recordings Sarvam would refuse never reach it', { skip }, async () => {
  const before = sarvam.calls.length;
  const long = await record(tokens.e1, silentWav(31));
  assert.deepEqual([long.status, long.data.code], [400, 'AUDIO_TOO_LONG']);
  const junk = await record(tokens.e1, Buffer.from('not audio at all, just text'));
  assert.deepEqual([junk.status, junk.data.code], [400, 'AUDIO_UNREADABLE']);
  assert.equal(sarvam.calls.length, before);
  assert.equal(await TranscriptionLog.countDocuments({ outcome: 'AUDIO_REJECTED' }), 2);
});

test('silence and vendor failures leave the employee a clear next step', { skip }, async () => {
  sarvam.reply = () => ({ transcript: ' . ' });
  const silent = await record(tokens.e1, silentWav(3));
  assert.deepEqual([silent.status, silent.data.code], [422, 'NO_SPEECH']);

  sarvam.reply = () => {
    throw new SpeechError('RATE_LIMIT', 'busy', { status: 429, attempts: 3 });
  };
  const busy = await record(tokens.e1, silentWav(3));
  assert.deepEqual([busy.status, busy.data.code], [503, 'VOICE_BUSY']);
  assert.match(busy.data.error, /type the issue/);
  assert.equal(
    (await api.call('GET', '/transcribe/status', { token: tokens.e1 })).data.available,
    true,
  );
});

test('an invalid key pauses voice for everyone until an admin resumes it', { skip }, async () => {
  sarvam.reply = () => {
    throw new SpeechError('AUTH', 'bad key', {
      status: 403,
      code: 'invalid_api_key_error',
      attempts: 1,
    });
  };
  const failed = await record(tokens.e1, silentWav(3));
  assert.deepEqual([failed.status, failed.data.code], [503, 'VOICE_UNAVAILABLE']);
  const status = (await api.call('GET', '/transcribe/status', { token: tokens.e2 })).data;
  assert.equal(status.available, false);
  assert.ok(new Date(status.until) > new Date());

  const calls = sarvam.calls.length;
  const paused = await record(tokens.e2, silentWav(3));
  assert.equal(paused.data.code, 'VOICE_UNAVAILABLE');
  assert.equal(sarvam.calls.length, calls, 'no further calls while paused');
  assert.equal(await TranscriptionLog.countDocuments({ outcome: 'PAUSED' }), 1);

  assert.equal((await api.call('POST', '/voice/resume', { token: tokens.e1 })).status, 403);
  const resumed = await api.call('POST', '/voice/resume', { token: tokens.admin });
  assert.equal(resumed.data.available, true);
  sarvam.reply = () => ({ transcript: 'Lift stuck on second floor', languageCode: 'en-IN' });
  assert.equal((await record(tokens.e2, silentWav(3))).status, 200);
});

test('the ticket language comes from the employee’s own recordings', { skip }, async () => {
  const create = (token, voice, clientRequestId) =>
    api.call('POST', '/tickets', {
      token,
      body: {
        clientRequestId,
        description: 'வார்டு 5ல் ஏசி வேலை செய்யவில்லை, room 12',
        source: 'VOICE',
        languageCode: 'hi-IN', // ignored: the server uses what Sarvam detected
        voice,
      },
    });
  const ticket = await create(
    tokens.e1,
    { transcriptionIds: [ids.english, ids.tamil], editedPercent: 12.34 },
    'voice-ticket-0001',
  );
  assert.equal(ticket.status, 201, JSON.stringify(ticket.data));
  assert.equal(ticket.data.languageCode, 'en-IN', 'the most recent recording decides');
  const stored = await Ticket.findById(ticket.data._id).lean();
  assert.equal(stored.voice.transcriptions.length, 2);
  assert.equal(stored.voice.editedPercent, 12.3);
  const linked = await TranscriptionLog.find({ ticket: stored._id }).lean();
  assert.equal(linked.length, 2);

  // Someone else's recording, or one already used, adds nothing.
  const other = await create(tokens.e2, { transcriptionIds: [ids.tamil] }, 'voice-ticket-0002');
  assert.equal(other.status, 201);
  assert.equal(other.data.languageCode, undefined);
  assert.equal(other.data.source, 'VOICE', 'the employee still said it was spoken');
  const reused = await create(tokens.e1, { transcriptionIds: [ids.tamil] }, 'voice-ticket-0003');
  assert.equal(reused.data.languageCode, undefined);

  const bad = await create(tokens.e1, { transcriptionIds: ['x'] }, 'voice-ticket-0004');
  assert.equal(bad.status, 400);
});

test('the recordings stay with the ticket, for those who may open it', { skip }, async () => {
  const files = mongoose.connection.db.collection('recordings.files');
  const ticket = await Ticket.findOne({ clientRequestId: 'voice-ticket-0001' }).lean();
  const detail = (await api.call('GET', `/tickets/${ticket._id}`, { token: tokens.e1 })).data;
  // In the order they were recorded.
  assert.deepEqual(
    detail.recordings.map((r) => r.id),
    [ids.tamil, ids.english],
  );
  assert.ok(detail.recordings.every((r) => r.seconds > 2.5));
  assert.ok(
    detail.recordings.every((r) => r.words === null),
    'the fake gave no word timings',
  );
  assert.equal(await files.countDocuments({ 'metadata.ticket': ticket._id }), 2);

  const path = `/tickets/${ticket._id}/recordings/${ids.tamil}`;
  const audio = await api.call('GET', path, { token: tokens.e1, raw: true });
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get('content-type'), 'audio/webm');
  assert.match(audio.headers.get('cache-control'), /no-store/);
  const bytes = Buffer.from(await audio.data.arrayBuffer());
  assert.ok(bytes.equals(fixture('edge-tone-3s.webm')), 'the exact recording comes back');

  // Someone who may not open the ticket, or a recording of another ticket, gets nothing.
  assert.equal((await api.call('GET', path, { token: tokens.e2 })).status, 404);
  const elsewhere = await Ticket.findOne({ clientRequestId: 'voice-ticket-0002' }).lean();
  const wrong = `/tickets/${elsewhere._id}/recordings/${ids.tamil}`;
  assert.equal((await api.call('GET', wrong, { token: tokens.e2 })).status, 404);
  assert.equal(
    (await api.call('GET', `/tickets/${ticket._id}/recordings/x`, { token: tokens.e1 })).status,
    404,
  );

  // Recordings never used on a ticket are deleted after a day; linked ones stay.
  const unused = await files.countDocuments({ 'metadata.ticket': { $exists: false } });
  assert.ok(unused > 0);
  assert.equal(await deleteUnusedRecordings(new Date()), 0, 'nothing is a day old yet');
  const removed = await deleteUnusedRecordings(new Date(Date.now() + 26 * 3_600_000));
  assert.equal(removed, unused);
  assert.equal(await files.countDocuments({}), 2);
});

test('admins set keyterms, which are sent with each recording', { skip }, async () => {
  const path = '/voice/settings';
  assert.equal((await api.call('GET', path, { token: tokens.e1 })).status, 403);
  const tooMany = await api.call('PUT', path, {
    token: tokens.admin,
    body: { keyterms: Array.from({ length: 51 }, (_, i) => `term ${i}`) },
  });
  assert.equal(tooMany.status, 400);
  const saved = await api.call('PUT', path, {
    token: tokens.admin,
    body: { keyterms: ['MAPIMS', ' Cath Lab ', 'mapims', 'Casualty'], reason: 'Local names' },
  });
  assert.deepEqual(saved.data.keyterms, ['MAPIMS', 'Cath Lab', 'Casualty']);
  assert.deepEqual((await api.call('GET', path, { token: tokens.admin })).data.keyterms, [
    'MAPIMS',
    'Cath Lab',
    'Casualty',
  ]);
  await record(tokens.e1, silentWav(3));
  assert.deepEqual(sarvam.calls.at(-1).keyterms, ['MAPIMS', 'Cath Lab', 'Casualty']);
});

test('the usage page counts requests, audio minutes, cost and failures', { skip }, async () => {
  assert.equal((await api.call('GET', '/voice/usage', { token: tokens.e1 })).status, 403);
  const usage = (await api.call('GET', '/voice/usage?days=7', { token: tokens.admin })).data;
  assert.equal(usage.days, 7);
  assert.equal(usage.status.available, true);
  // OK: tamil, english, lift, keyterms = 4; NO_SPEECH 1; rejected 2; RATE_LIMIT, AUTH, PAUSED.
  assert.deepEqual(
    {
      requests: usage.totals.requests,
      succeeded: usage.totals.succeeded,
      noSpeech: usage.totals.noSpeech,
      rejectedAudio: usage.totals.rejectedAudio,
      failed: usage.totals.failed,
    },
    { requests: 10, succeeded: 4, noSpeech: 1, rejectedAudio: 2, failed: 3 },
  );
  // Billed audio: 3 s webm + 3 s mp4 + 3 × 3 s WAV (lift, keyterms, silence).
  assert.ok(Math.abs(usage.totals.audioMinutes - 0.25) <= 0.01, String(usage.totals.audioMinutes));
  assert.equal(
    usage.totals.estimatedCost,
    Math.round(usage.totals.audioMinutes * 0.49 * 100) / 100,
  );
  assert.deepEqual(usage.recentFailures.map((f) => f.outcome).sort(), [
    'AUTH',
    'PAUSED',
    'RATE_LIMIT',
  ]);
  assert.ok(usage.languages.some((l) => l.detected === 'ta-IN' && l.mode === 'codemix'));
  assert.deepEqual(usage.edits, [
    { languageCode: 'en-IN', tickets: 1, averageEditedPercent: 12.3 },
  ]);
  assert.equal(usage.daily[0].requests, 10);
});

test('one employee cannot send unlimited recordings', { skip }, async () => {
  let reply;
  for (let i = 0; i < 40; i++) {
    reply = await record(tokens.e2, Buffer.from('x'));
    if (reply.status === 429) break;
  }
  assert.deepEqual([reply.status, reply.data.code], [429, 'VOICE_LIMIT']);
  assert.equal((await record(tokens.e1, silentWav(3))).status, 200, 'others are unaffected');
});
