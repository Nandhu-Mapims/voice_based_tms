// The short English summary on the intake form: what is sent to Gemini, how the answer is
// tidied, and that patient details, a missing adapter and failures give no summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiClassifier } from '../src/routing/gemini.js';
import { cachedClassifier } from '../src/routing/classifier.js';
import {
  askSummary,
  cleanSummary,
  SUMMARY_MAX_LENGTH,
  summarySchema,
} from '../src/routing/summary.js';

const completed = (answer) => ({
  status: 'completed',
  steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(answer) }] }],
});

test('Gemini is asked for a summary only, without storing the interaction', async () => {
  const calls = [];
  const gemini = createGeminiClassifier({
    apiKey: 'test-key',
    model: 'gemini-test',
    url: 'https://gemini.example/v1beta/interactions',
    fetchImpl: async (url, init) => {
      calls.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        json: async () =>
          completed({
            summary: 'The printer is broken.',
            translation: 'The printer is not working.',
          }),
      };
    },
  });
  const summary = await gemini.summarize({ text: 'பிரிண்டர் வேலை செய்யவில்லை' });
  assert.deepEqual(summary, {
    summary: 'The printer is broken.',
    translation: 'The printer is not working.',
  });
  assert.deepEqual(
    await askSummary(gemini, 'பிரிண்டர் வேலை செய்யவில்லை'),
    { summary: 'The printer is broken.', translation: 'The printer is not working.' },
    'both come back from one answer',
  );
  assert.equal(calls.length, 2, 'one call each time: summary and translation together');
  assert.equal(calls[0].store, false);
  assert.deepEqual(calls[0].response_format.schema, summarySchema);
  assert.match(calls[0].system_instruction, /English/);
  assert.match(calls[0].input, /பிரிண்டர் வேலை செய்யவில்லை/);
});

test('the summary is tidied and cut to length', () => {
  assert.equal(
    cleanSummary({ summary: '  The fan\n is   not working. ' }),
    'The fan is not working.',
  );
  assert.equal(cleanSummary({ summary: '   ' }), null);
  assert.equal(cleanSummary({}), null);
  const long = cleanSummary({ summary: 'word '.repeat(200) });
  assert.equal(long.length, SUMMARY_MAX_LENGTH);
  assert.ok(long.endsWith('…'));
});

test('patient details, no adapter and failures give no summary', async () => {
  let calls = 0;
  const fake = {
    async summarize() {
      calls += 1;
      return 'A summary.';
    },
  };
  assert.deepEqual(await askSummary(fake, 'The AC in room 4 is not cooling'), {
    summary: 'A summary.',
  });
  const flagged = await askSummary(fake, 'Too warm in the room of patient Mrs. Lakshmi');
  assert.deepEqual(flagged, { summary: null, reason: 'PRIVACY' });
  assert.equal(calls, 1, 'text with patient details is not sent');

  assert.equal((await askSummary({ classify() {} }, 'Some text here')).reason, 'UNAVAILABLE');
  const failing = { summarize: async () => Promise.reject(new Error('down')) };
  assert.equal((await askSummary(failing, 'The AC is not cooling')).reason, 'ERROR');
  const slow = { timeoutMs: 20, summarize: () => new Promise(() => {}) };
  assert.equal((await askSummary(slow, 'The AC is not cooling')).reason, 'ERROR');
  const empty = { summarize: async () => '' };
  assert.equal((await askSummary(empty, 'The AC is not cooling')).reason, 'ERROR');
});

test('the cache remembers summaries apart from classifications', async () => {
  let summaries = 0;
  const cached = cachedClassifier({
    name: 'fake',
    version: '1',
    classify: async () => ({}),
    summarize: async () => {
      summaries += 1;
      return 'Same.';
    },
  });
  await cached.summarize({ text: 'one text' });
  await cached.summarize({ text: 'one text' });
  await cached.summarize({ text: 'another text' });
  assert.equal(summaries, 2);
  assert.equal(cachedClassifier({ name: 'x', version: '1', classify() {} }).summarize, undefined);
});
