/* ==========================================================================
   Streaming (SSE) tests for functions/api/generate-study-deck.js.
   Gemini's streamGenerateContent?alt=sse is mocked with real Response
   bodies, so the parsing path is the one Cloudflare runs.
   ========================================================================== */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { onRequestPost } from '../functions/api/generate-study-deck.js';
import { createSseParser } from '../shared/sse.js';

const DECK = {
  title: 'Cells',
  subtitle: 'The basics',
  bullets: [{ label: 'Nucleus', content: 'Holds DNA.' }],
  takeaway: 'Cells are the unit of life.'
};

// Decks charged to visitors, ignoring the network and site attempt counters.
const visitorCharges = (env) => [...env.GUEST_USAGE.store.entries()]
  .filter(([key]) => key.startsWith('guest:'))
  .map(([, entry]) => entry.value ?? entry);

function makeEnv(overrides = {}) {
  const store = new Map();
  return {
    GUEST_MODE_ENABLED: 'true',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_GUEST_MODEL: 'test-guest-model',
    TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    RATE_LIMIT_SALT: 'salt',
    GUEST_DAILY_LIMIT: '5',
    GUEST_USAGE: {
      store,
      async get(key) { return store.has(key) ? store.get(key) : null; },
      async put(key, value) { store.set(key, value); }
    },
    ...overrides
  };
}

function streamRequest(body = {}) {
  return new Request('http://localhost/api/generate-study-deck', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ mode: 'summary', inputType: 'text', text: 'Cell notes.', turnstileToken: 'tok', ...body })
  });
}

// Builds a Gemini SSE reply whose text is split into `pieces`, delivered
// as separate network chunks (and one event split across two chunks).
function geminiStream(pieces, { finishReason = 'STOP', thought = false } = {}) {
  const events = pieces.map((piece, i) => {
    const parts = [{ text: piece }];
    if (thought && i === 0) parts.unshift({ text: 'THINKING', thought: true });
    const candidate = { content: { parts } };
    if (i === pieces.length - 1) candidate.finishReason = finishReason;
    return `data: ${JSON.stringify({ candidates: [candidate] })}\r\n\r\n`;
  });
  const raw = events.join('');
  const mid = Math.floor(raw.length / 2);
  const chunks = [raw.slice(0, mid), raw.slice(mid)];
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    }
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function collectEvents(res) {
  const events = [];
  const parser = createSseParser((e) => events.push({ event: e.event, data: JSON.parse(e.data) }));
  parser.feed(await res.text());
  parser.end();
  return events;
}

function split(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

describe('generate-study-deck streaming', () => {
  let calls;
  let queue;
  let originalFetch;

  beforeEach(() => {
    calls = [];
    queue = [];
    originalFetch = global.fetch;
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('siteverify')) return new Response(JSON.stringify({ success: true }));
      if (u.includes('generativelanguage')) {
        calls.push({ url: u, body: JSON.parse(init.body), headers: init.headers });
        const next = queue.shift();
        if (!next) throw new Error('no queued Gemini response');
        return typeof next === 'function' ? next() : next;
      }
      throw new Error(`unexpected fetch ${u}`);
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('streams deltas, then a validated done event, and charges quota once', async () => {
    const json = JSON.stringify(DECK);
    queue.push(geminiStream(split(json, 17)));
    const env = makeEnv();

    const res = await onRequestPost({ request: streamRequest(), env });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type'), /text\/event-stream/);
    assert.equal(res.headers.get('Cache-Control'), 'no-store, no-transform');

    const events = await collectEvents(res);
    const deltas = events.filter((e) => e.event === 'delta');
    assert.ok(deltas.length > 1, 'more than one delta');
    assert.equal(deltas.map((e) => e.data.text).join(''), json);

    const done = events.at(-1);
    assert.equal(done.event, 'done');
    assert.deepEqual(done.data.data, DECK);
    assert.equal(done.data.usage.remaining, 4);
    assert.equal(visitorCharges(env).length, 1);

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /:streamGenerateContent\?alt=sse$/);
    assert.equal(calls[0].headers['x-goog-api-key'], 'test-gemini-key');
    assert.ok(!calls[0].url.includes('test-gemini-key'), 'key never in the URL');
  });

  test('thought parts are not forwarded to the browser', async () => {
    queue.push(geminiStream([JSON.stringify(DECK)], { thought: true }));
    const events = await collectEvents(await onRequestPost({ request: streamRequest(), env: makeEnv() }));
    const text = events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
    assert.ok(!text.includes('THINKING'));
    assert.equal(events.at(-1).event, 'done');
  });

  test('a length cut-off sends reset, retries once compactly, then done', async () => {
    queue.push(geminiStream(['{"title":"Cells","bullets":[{"label":"N'], { finishReason: 'MAX_TOKENS' }));
    queue.push(geminiStream(split(JSON.stringify(DECK), 25)));
    const env = makeEnv();

    const events = await collectEvents(await onRequestPost({ request: streamRequest(), env }));
    const names = events.map((e) => e.event);
    const resetAt = names.indexOf('reset');
    assert.ok(resetAt > 0, 'reset sent after the first attempt’s deltas');
    assert.ok(names.slice(0, resetAt).every((n) => n === 'delta'));
    assert.equal(names.at(-1), 'done');
    assert.equal(calls.length, 2);
    assert.match(calls[1].body.contents[0].parts[1].text, /shorter than usual/);
    assert.equal(visitorCharges(env).length, 1, 'charged once');
  });

  test('invalid output ends with an error event and no quota charge', async () => {
    queue.push(geminiStream(['{"title":"x"}']));
    const env = makeEnv();
    const events = await collectEvents(await onRequestPost({ request: streamRequest(), env }));
    const last = events.at(-1);
    assert.equal(last.event, 'error');
    assert.equal(last.data.error.code, 'RESPONSE_INVALID_FORMAT');
    assert.equal(typeof last.data.error.message, 'string');
    assert.equal(visitorCharges(env).length, 0);
  });

  test('a prompt-level safety block ends with GEMINI_SAFETY_BLOCK and no retry', async () => {
    queue.push(new Response(`data: ${JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } })}\n\n`));
    const events = await collectEvents(await onRequestPost({ request: streamRequest(), env: makeEnv() }));
    assert.equal(events.at(-1).data.error.code, 'GEMINI_SAFETY_BLOCK');
    assert.equal(calls.length, 1);
  });

  test('an HTTP error from Gemini becomes an error event with the mapped code', async () => {
    queue.push(new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }), { status: 429 }));
    const env = makeEnv();
    const events = await collectEvents(await onRequestPost({ request: streamRequest(), env }));
    assert.equal(events.at(-1).data.error.code, 'GEMINI_QUOTA_EXCEEDED');
    assert.equal(visitorCharges(env).length, 0);
  });

  test('a stream that breaks mid-way is reported as service unavailable', async () => {
    queue.push(() => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"candidates":[{"content":{"parts":[{"text":"{\\"ti"}]}}]}\n\n'));
        controller.error(new Error('connection reset'));
      }
    })));
    const env = makeEnv();
    const events = await collectEvents(await onRequestPost({ request: streamRequest(), env }));
    assert.equal(events.at(-1).data.error.code, 'GEMINI_SERVICE_UNAVAILABLE');
    assert.equal(visitorCharges(env).length, 0);
  });

  test('checks before the quota still answer with plain JSON errors', async () => {
    const res = await onRequestPost({ request: streamRequest({ turnstileToken: '' }), env: makeEnv() });
    assert.equal(res.status, 400);
    assert.match(res.headers.get('Content-Type'), /application\/json/);
    assert.equal((await res.json()).error.code, 'TURNSTILE_REQUIRED');
    assert.equal(calls.length, 0);
  });

  test('registers the work with waitUntil when the runtime provides it', async () => {
    queue.push(geminiStream([JSON.stringify(DECK)]));
    const waited = [];
    const res = await onRequestPost({ request: streamRequest(), env: makeEnv(), waitUntil: (p) => waited.push(p) });
    await collectEvents(res);
    assert.equal(waited.length, 1);
    await waited[0];
  });

  test('stream logs carry no key, source text or generated content', async () => {
    const logged = [];
    const { log, error } = console;
    console.log = (...a) => logged.push(a.join(' '));
    console.error = (...a) => logged.push(a.join(' '));
    try {
      queue.push(geminiStream([JSON.stringify({ ...DECK, takeaway: 'GENERATED-SECRET' })]));
      const res = await onRequestPost({
        request: streamRequest({ text: 'PRIVATE-SOURCE' }),
        env: makeEnv({ GEMINI_API_KEY: 'SECRET-KEY' })
      });
      await res.text();
    } finally {
      console.log = log;
      console.error = error;
    }
    const all = logged.join('\n');
    assert.ok(all.includes('streamed=true'));
    for (const s of ['SECRET-KEY', 'PRIVATE-SOURCE', 'GENERATED-SECRET']) assert.ok(!all.includes(s), s);
  });
});
