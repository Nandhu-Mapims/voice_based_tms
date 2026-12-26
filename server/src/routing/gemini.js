// Gemini as the optional routing classifier (see classifier.js for the adapter contract), which
// also writes the intake form's short English summary (summary.js). It is the only code that
// calls Gemini. It uses the Interactions API with `store: false`, so Google
// does not keep the interaction for later retrieval, and asks for JSON limited by a schema to
// the active category codes. Neither the ticket text nor Gemini's reply is ever logged.
//
// Re-check the endpoint, the Api-Revision header and the model names against Google's current
// documentation before changing this file (aistudio.google.com/docs/interactions).

import { INSTRUCTION, prompt, schema, toSuggestion } from './prompt.js';
import { SUMMARY_INSTRUCTION, summaryPrompt, summarySchema } from './summary.js';

const API_REVISION = '2026-05-20';

// A summary is not waited for by anyone (the form shows it when it comes; a ticket gets it after
// saving), and Tamil text takes longer to summarise: more time than for routing.
const SUMMARY_LIMITS = { timeoutMs: 12_000, tryMs: 6000 };

/** The answer text of a finished interaction, or null. */
export function interactionText(body) {
  if (body?.status && body.status !== 'completed') return null;
  if (typeof body?.output_text === 'string') return body.output_text;
  const outputs = (body?.steps ?? []).filter((step) => step?.type === 'model_output');
  const parts = outputs.at(-1)?.content ?? [];
  const text = parts
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
  return text || null;
}

/** Model names from GEMINI_MODEL: one, or several separated by commas, in order of preference. */
export function modelList(model) {
  const list = (Array.isArray(model) ? model : String(model ?? '').split(','))
    .map((m) => m.trim())
    .filter(Boolean);
  return [...new Set(list)];
}

/**
 * @param {{ apiKey: string, model: string | string[], url: string, fetchImpl?: typeof fetch,
 *   timeoutMs?: number, tryMs?: number, now?: () => number, pauseMs?: number }} settings
 *
 * With several models, the next one answers when one is over its limit (429), overloaded (503)
 * or refuses the request (other 4xx/5xx, for example a model the key cannot use). A wrong key
 * (401/403) stops at once: every model would refuse it. A model that has not answered within
 * `tryMs`, or cannot be reached, gives way to the next too. All tries share one `timeoutMs` budget.
 */
export function createGeminiClassifier({
  apiKey,
  model,
  url,
  fetchImpl = fetch,
  // Tamil text takes the models longer; 2.5 s a try (6 s in all) left the form without a
  // department while Gemini was busy, although the summary beside it came back.
  timeoutMs = 8000,
  tryMs = 4000,
  now = Date.now,
  pauseMs = 60 * 1000,
}) {
  const models = modelList(model);
  if (!models.length) throw new Error('No Gemini model configured');
  // After a 429 (quota or rate limit) that model is not asked again for a while; the next one
  // is. In memory, per API instance, like the voice pause.
  const pausedUntil = new Map();

  async function send(name, question, stopAt) {
    return fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': API_REVISION,
      },
      body: JSON.stringify({
        model: name,
        store: false,
        // Sorting one sentence needs no long reasoning; this keeps the answer near a second.
        generation_config: { thinking_level: 'minimal' },
        system_instruction: question.instruction,
        input: question.input,
        response_format: { type: 'text', mime_type: 'application/json', schema: question.schema },
      }),
      signal: AbortSignal.timeout(Math.max(1, stopAt - now())),
    });
  }

  async function read(response) {
    const answerText = interactionText(await response.json());
    if (!answerText) throw new Error('Gemini gave no finished answer');
    try {
      return JSON.parse(answerText);
    } catch {
      throw new Error('Gemini answer was not JSON');
    }
  }

  /** Puts one question to the models in turn; returns the parsed JSON answer and who gave it. */
  async function ask(question, limits = {}) {
    const ready = models.filter((name) => now() >= (pausedUntil.get(name) ?? 0));
    if (!ready.length) throw new Error('Gemini paused after a rate limit');
    const budget = limits.timeoutMs ?? timeoutMs;
    const perTry = limits.tryMs ?? tryMs;
    const deadline = now() + budget;
    const failures = [];
    for (const name of ready) {
      // Too little time left for another model to answer.
      if (failures.length && deadline - now() < 1000) break;
      // One slow model must not use the whole budget: the next one gets its turn.
      let response;
      try {
        response = await send(name, question, Math.min(deadline, now() + perTry));
      } catch (err) {
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        failures.push(`${name} ${timedOut ? 'timeout' : 'network error'}`);
        continue;
      }
      if (response.ok) return { answer: await read(response), name };
      if (response.status === 429) {
        const wait = Number(response.headers?.get?.('retry-after'));
        pausedUntil.set(name, now() + (wait > 0 ? Math.min(wait * 1000, 10 * pauseMs) : pauseMs));
      }
      // Only model and status go into the error: the body could echo the request.
      failures.push(`${name} ${response.status}`);
      if (response.status === 401 || response.status === 403) break;
    }
    throw new Error(`Gemini answered ${failures.join(', ')}`);
  }

  return {
    name: 'gemini',
    version: models.join(','),
    timeoutMs,
    summaryTimeoutMs: SUMMARY_LIMITS.timeoutMs,
    models,
    async classify({ text, options }) {
      const { answer, name } = await ask({
        instruction: INSTRUCTION,
        input: prompt(text, options),
        schema: schema(options.map((o) => o.category_code)),
      });
      return toSuggestion(answer, options, name);
    },
    async summarize({ text }) {
      const { answer } = await ask(
        { instruction: SUMMARY_INSTRUCTION, input: summaryPrompt(text), schema: summarySchema },
        SUMMARY_LIMITS,
      );
      return {
        summary: typeof answer?.summary === 'string' ? answer.summary : '',
        translation: typeof answer?.translation === 'string' ? answer.translation : '',
      };
    },
  };
}
