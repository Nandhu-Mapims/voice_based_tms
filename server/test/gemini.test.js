// The Gemini adapter: what it sends, how it reads the answer, and the shared classifier helpers
// (cache, place, privacy) around it. No network: fetch is replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiClassifier, interactionText } from '../src/routing/gemini.js';
import {
  askClassifier,
  cachedClassifier,
  validateClassifierSuggestion,
} from '../src/routing/classifier.js';

const options = [
  {
    category_code: 'IT-EQ',
    category_name: 'IT equipment',
    department_code: 'IT',
    department_name: 'IT',
    keywords: ['printer'],
  },
  {
    category_code: 'FURN',
    category_name: 'Furniture',
    department_code: 'MAINT',
    department_name: 'Maintenance',
    keywords: [],
  },
];

function fakeFetch(reply, { status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => reply,
    };
  };
  return { calls, fetchImpl };
}

const settings = (fetchImpl) => ({
  apiKey: 'test-key',
  model: 'gemini-test',
  url: 'https://gemini.example/v1beta/interactions',
  fetchImpl,
});

const completed = (answer) => ({
  status: 'completed',
  steps: [
    { type: 'thought', content: [] },
    { type: 'model_output', content: [{ type: 'text', text: JSON.stringify(answer) }] },
  ],
});

test('asks for JSON limited to the category codes, without storing the interaction', async () => {
  const { calls, fetchImpl } = fakeFetch(
    completed({
      category_code: 'FURN',
      confidence: 0.82,
      location: '2nd floor office',
      emergency: false,
      rationale: 'A broken chair',
    }),
  );
  const gemini = createGeminiClassifier(settings(fetchImpl));
  const answer = await gemini.classify({ text: 'ஆஃபீஸ்ல சேர் டேமேஜ்', options });
  assert.deepEqual(answer, {
    category_code: 'FURN',
    department_code: 'MAINT',
    also: [],
    confidence: 0.82,
    location: '2nd floor office',
    emergency: false,
    rationale: 'A broken chair',
    model: 'gemini-test',
  });
  assert.equal(validateClassifierSuggestion({ emergency: 'yes' }, categories).emergency, false);
  const [{ url, init, body }] = calls;
  assert.equal(url, 'https://gemini.example/v1beta/interactions');
  assert.equal(init.headers['x-goog-api-key'], 'test-key');
  assert.equal(body.model, 'gemini-test');
  assert.equal(body.store, false);
  assert.equal(body.generation_config.thinking_level, 'minimal');
  assert.deepEqual(body.response_format.schema.properties.category_code.enum, [
    'IT-EQ',
    'FURN',
    'NONE',
  ]);
  assert.match(body.input, /ஆஃபீஸ்ல சேர் டேமேஜ்/);
  assert.match(body.input, /FURN: Furniture \(department: Maintenance\)/);
});

test('NONE, failures and unfinished answers', async () => {
  const none = createGeminiClassifier(
    settings(fakeFetch(completed({ category_code: 'NONE', confidence: 0.2 })).fetchImpl),
  );
  assert.equal((await none.classify({ text: 'hello', options })).category_code, null);

  const refused = createGeminiClassifier(
    settings(fakeFetch({ error: { message: 'echo of the request' } }, { status: 403 }).fetchImpl),
  );
  await assert.rejects(refused.classify({ text: 'x', options }), (err) => {
    assert.equal(
      err.message,
      'Gemini answered gemini-test 403',
      'the reply body is not carried along',
    );
    return true;
  });

  const cut = createGeminiClassifier(
    settings(fakeFetch({ ...completed({}), status: 'incomplete' }).fetchImpl),
  );
  await assert.rejects(cut.classify({ text: 'x', options }), /no finished answer/);

  assert.equal(interactionText({ output_text: '{"a":1}' }), '{"a":1}');
  assert.equal(interactionText({ steps: [] }), null);
});

const categories = [
  {
    code: 'FURN',
    name: 'Furniture',
    autoRoute: true,
    keywords: [],
    department: { id: 'm', code: 'MAINT', name: 'Maintenance' },
  },
];

test('the place is kept, trimmed and bounded; no category is its own problem', () => {
  const checked = validateClassifierSuggestion(
    { category_code: 'FURN', department_code: 'MAINT', location: '  Ward 3  ' },
    categories,
  );
  assert.equal(checked.valid, true);
  assert.equal(checked.location, 'Ward 3');
  assert.equal(validateClassifierSuggestion({ location: '' }, categories).problem, 'NO_CATEGORY');
  assert.equal(
    validateClassifierSuggestion({ category_code: 'FURN', location: 'x'.repeat(200) }, categories)
      .location.length,
    80,
  );
});

test('text with patient details is not sent; repeated questions are answered once', async () => {
  let calls = 0;
  const fake = {
    name: 'fake',
    version: '1',
    async classify() {
      calls += 1;
      return { category_code: 'FURN', department_code: 'MAINT' };
    },
  };
  const flagged = await askClassifier(fake, 'Chair broken near patient Mrs. Devi', categories);
  assert.equal(flagged.problem, 'PRIVACY');
  assert.equal(calls, 0);

  const cached = cachedClassifier(fake);
  await askClassifier(cached, 'The chair is broken', categories);
  const again = await askClassifier(cached, 'The chair is broken', categories);
  assert.equal(again.valid, true);
  assert.equal(calls, 1);

  let failures = 0;
  const flaky = cachedClassifier({
    name: 'flaky',
    version: '1',
    async classify() {
      failures += 1;
      throw new Error('down');
    },
  });
  await askClassifier(flaky, 'The chair is broken', categories);
  await askClassifier(flaky, 'The chair is broken', categories);
  assert.equal(failures, 2, 'a failure is not remembered');
});

test('the next model answers when one is over its limit or busy; a 429 pauses that model', async () => {
  let clock = 0;
  // What each model answers, in turn; the last entry repeats.
  const script = {
    first: [{ status: 429, retryAfter: '30' }, { status: 200 }],
    second: [{ status: 503 }, { status: 200 }],
    third: [{ status: 200 }],
  };
  const sent = [];
  const fetchImpl = async (url, init) => {
    const { model } = JSON.parse(init.body);
    sent.push(model);
    const queue = script[model];
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    return {
      ok: reply.status === 200,
      status: reply.status,
      headers: { get: (name) => (name === 'retry-after' ? reply.retryAfter : null) },
      json: async () => completed({ category_code: 'FURN', rationale: model }),
    };
  };
  const gemini = createGeminiClassifier({
    ...settings(fetchImpl),
    model: ' first, second ,third,first',
    now: () => clock,
  });
  assert.equal(gemini.version, 'first,second,third');

  const one = await gemini.classify({ text: 'chair', options });
  assert.deepEqual(sent, ['first', 'second', 'third'], '429, then 503, then an answer');
  assert.equal(one.model, 'third');
  assert.equal(one.category_code, 'FURN');

  sent.length = 0;
  assert.equal((await gemini.classify({ text: 'chair', options })).model, 'second');
  assert.deepEqual(sent, ['second'], 'the rate-limited model is skipped while paused');

  clock += 31 * 1000;
  sent.length = 0;
  assert.equal((await gemini.classify({ text: 'chair', options })).model, 'first');
  assert.deepEqual(sent, ['first'], 'asked again after Retry-After');
});

test('a wrong key stops at once; every model paused or failing is an error without text', async () => {
  const sent = [];
  const reply = (status, retryAfter) => async (url, init) => {
    sent.push(JSON.parse(init.body).model);
    return {
      ok: false,
      status,
      headers: { get: (name) => (name === 'retry-after' ? retryAfter : null) },
      json: async () => ({ error: { message: 'echo of the request' } }),
    };
  };
  const refused = createGeminiClassifier({ ...settings(reply(403)), model: 'a,b' });
  await assert.rejects(refused.classify({ text: 'x', options }), (err) => {
    assert.equal(err.message, 'Gemini answered a 403');
    return true;
  });
  assert.deepEqual(sent, ['a']);

  sent.length = 0;
  const limited = createGeminiClassifier({ ...settings(reply(429, '60')), model: 'a,b' });
  await assert.rejects(limited.classify({ text: 'x', options }), /a 429, b 429/);
  await assert.rejects(limited.classify({ text: 'x', options }), /paused/);
  assert.deepEqual(sent, ['a', 'b'], 'nothing is sent while every model is paused');
});

test('a model that does not answer in time gives way to the next', async () => {
  const sent = [];
  const fetchImpl = (url, init) => {
    const { model } = JSON.parse(init.body);
    sent.push(model);
    if (model === 'slow')
      return new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason)),
      );
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => completed({ category_code: 'FURN' }),
    });
  };
  const gemini = createGeminiClassifier({ ...settings(fetchImpl), model: 'slow,quick', tryMs: 20 });
  const answer = await gemini.classify({ text: 'chair', options });
  assert.deepEqual(sent, ['slow', 'quick']);
  assert.equal(answer.model, 'quick');
});

test('the model that answered is recorded as the classifier version', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => completed({ category_code: 'FURN' }),
  });
  const gemini = createGeminiClassifier({ ...settings(fetchImpl), model: 'lite,flash' });
  assert.equal(gemini.timeoutMs, 8000);
  const result = await askClassifier(gemini, 'The chair is broken', categories);
  assert.equal(result.valid, true);
  assert.equal(result.version, 'lite');
});
