/* ==========================================================================
   Integration tests for functions/api/generate-study-deck.js.
   Mocks global fetch (Turnstile siteverify + Gemini generateContent) and a
   minimal in-memory KV namespace — no live network or paid Gemini calls.
   ========================================================================== */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { onRequestPost } from '../functions/api/generate-study-deck.js';

function createDevKvNamespace() {
  const store = new Map();
  return {
    store,
    async get(key) {
      const entry = store.get(key);
      return entry ? entry.value : null;
    },
    async put(key, value) {
      store.set(key, { value });
    }
  };
}

// Decks charged to visitors, ignoring the network and site attempt counters.
const visitorCharges = (env) => [...env.GUEST_USAGE.store.entries()]
  .filter(([key]) => key.startsWith('guest:'))
  .map(([, entry]) => entry.value ?? entry);

function makeEnv(overrides = {}) {
  return {
    GUEST_MODE_ENABLED: 'true',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_GUEST_MODEL: 'test-guest-model',
    TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    RATE_LIMIT_SALT: 'test-salt',
    GUEST_DAILY_LIMIT: '5',
    GUEST_USAGE: createDevKvNamespace(),
    ...overrides
  };
}

function makeRequest(body) {
  return new Request('http://localhost/api/generate-study-deck', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

const VALID_SUMMARY_DECK = {
  title: 'Test Deck',
  subtitle: 'Test Subtitle',
  bullets: [{ label: 'Concept', content: 'Detail.' }],
  takeaway: 'The takeaway.'
};

function geminiCandidateResponse({ text, finishReason = 'STOP' }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          finishReason,
          content: { parts: text === null ? [] : [{ text }] }
        }
      ]
    })
  };
}

function geminiHttpError(status, googleStatus, message) {
  return {
    ok: false,
    status,
    json: async () => ({ error: { status: googleStatus, message } })
  };
}

describe('generate-study-deck onRequestPost', () => {
  let fetchCalls;
  let geminiResponseQueue;
  let originalFetch;

  beforeEach(() => {
    fetchCalls = [];
    geminiResponseQueue = [];
    originalFetch = global.fetch;
    global.fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('siteverify')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (urlStr.includes('generateContent')) {
        fetchCalls.push({ url: urlStr, headers: init.headers, body: JSON.parse(init.body) });
        const next = geminiResponseQueue.shift();
        if (!next) throw new Error('test setup error: no queued Gemini response');
        return next;
      }
      throw new Error(`Unexpected fetch call in test: ${urlStr}`);
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('successful first attempt: one Gemini call, quota charged once, no retry', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some study material.', turnstileToken: 'tok'
      }),
      env
    });

    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.deepEqual(payload.data, VALID_SUMMARY_DECK);
    assert.equal(fetchCalls.length, 1, 'only one Gemini call expected on success');
    assert.equal(payload.usage.remaining, 4); // limit 5, minus this one successful generation

    // Quota charged exactly once.
    assert.equal(visitorCharges(env).length, 1);
    const [charged] = visitorCharges(env);
    assert.equal(charged, '1');
  });

  test('MAX_TOKENS on first attempt triggers exactly one compact retry, which succeeds', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: '{"title": "T", "subtitle": "S", "bullets": [{"label": "A", "conte', finishReason: 'MAX_TOKENS' }));
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK), finishReason: 'STOP' }));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some longer study material.', turnstileToken: 'tok'
      }),
      env
    });

    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.deepEqual(payload.data, VALID_SUMMARY_DECK);
    assert.equal(fetchCalls.length, 2, 'exactly one retry (2 total Gemini calls)');

    // The retry must use a compact prompt, distinct from the first attempt.
    const firstPrompt = fetchCalls[0].body.contents[0].parts[1].text;
    const secondPrompt = fetchCalls[1].body.contents[0].parts[1].text;
    assert.notEqual(firstPrompt, secondPrompt);
    assert.match(secondPrompt, /shorter than usual/);

    // Quota charged exactly once despite 2 Gemini calls.
    assert.equal(visitorCharges(env).length, 1);
    const [charged] = visitorCharges(env);
    assert.equal(charged, '1');
  });

  test('MAX_TOKENS on both attempts returns RESPONSE_TOO_LONG and never charges quota', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: null, finishReason: 'MAX_TOKENS' }));
    geminiResponseQueue.push(geminiCandidateResponse({ text: null, finishReason: 'MAX_TOKENS' }));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'notes', inputType: 'text', text: 'Very long material.', turnstileToken: 'tok'
      }),
      env
    });

    assert.equal(res.status, 422);
    const payload = await res.json();
    assert.equal(payload.error.code, 'RESPONSE_TOO_LONG');
    assert.equal(fetchCalls.length, 2, 'capped at exactly 2 calls total, never more');
    assert.equal(visitorCharges(env).length, 0, 'quota must not be charged on final failure');
  });

  test('safety block on first attempt does NOT trigger a retry', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: null, finishReason: 'SAFETY' }));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok'
      }),
      env
    });

    assert.equal(res.status, 422);
    const payload = await res.json();
    assert.equal(payload.error.code, 'GEMINI_SAFETY_BLOCK');
    assert.equal(fetchCalls.length, 1, 'safety block must not be retried');
    assert.equal(visitorCharges(env).length, 0);
  });

  test('an HTTP-level Gemini error (invalid key / 400) does NOT trigger a retry', async () => {
    geminiResponseQueue.push(geminiHttpError(400, 'INVALID_ARGUMENT', 'API key not valid'));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok'
      }),
      env
    });

    const payload = await res.json();
    assert.equal(payload.error.code, 'SERVER_CONFIGURATION_ERROR');
    assert.equal(fetchCalls.length, 1, 'HTTP-level failures (invalid key, etc.) must not be retried');
    assert.equal(visitorCharges(env).length, 0);
  });

  test('429 quota-exceeded does NOT trigger a retry', async () => {
    geminiResponseQueue.push(geminiHttpError(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded for this project'));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok'
      }),
      env
    });

    const payload = await res.json();
    assert.equal(payload.error.code, 'GEMINI_QUOTA_EXCEEDED');
    assert.equal(fetchCalls.length, 1);
  });

  test('valid JSON but wrong structure (STOP) maps to RESPONSE_INVALID_FORMAT without a retry', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify({ unexpected: 'shape' }), finishReason: 'STOP' }));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok'
      }),
      env
    });

    const payload = await res.json();
    assert.equal(payload.error.code, 'RESPONSE_INVALID_FORMAT');
    assert.equal(fetchCalls.length, 1, 'a non-length structural problem is not retried');
  });

  test('empty text with a normal STOP reason maps to RESPONSE_EMPTY without a retry', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: null, finishReason: 'STOP' }));

    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok'
      }),
      env
    });

    const payload = await res.json();
    assert.equal(payload.error.code, 'RESPONSE_EMPTY');
    assert.equal(fetchCalls.length, 1);
  });

  test('daily quota already exhausted short-circuits before any Gemini call', async () => {
    const env = makeEnv({ GUEST_DAILY_LIMIT: '1' });
    // Pre-seed usage at the limit for whatever key this request will hash to.
    // Easiest reliable way: run one successful generation first, then try a second.
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const first = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'First.', turnstileToken: 'tok' }),
      env
    });
    assert.equal(first.status, 200);

    const second = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Second.', turnstileToken: 'tok' }),
      env
    });
    const secondPayload = await second.json();
    assert.equal(secondPayload.error.code, 'GUEST_DAILY_LIMIT_REACHED');
    assert.equal(fetchCalls.length, 1, 'no Gemini call should happen once quota is exhausted');
  });

  test('sends the mode-aware maxOutputTokens by default, and honors a valid env override', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const env = makeEnv();
    await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok' }),
      env
    });
    assert.equal(fetchCalls[0].body.generationConfig.maxOutputTokens, 4096);

    fetchCalls.length = 0;
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const envWithOverride = makeEnv({ GEMINI_GUEST_MAX_OUTPUT_TOKENS: '2048' });
    await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Some more material.', turnstileToken: 'tok' }),
      env: envWithOverride
    });
    assert.equal(fetchCalls[0].body.generationConfig.maxOutputTokens, 2048);

    fetchCalls.length = 0;
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const envWithBadOverride = makeEnv({ GEMINI_GUEST_MAX_OUTPUT_TOKENS: '99999999' }); // out of range
    await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Even more material.', turnstileToken: 'tok' }),
      env: envWithBadOverride
    });
    assert.equal(fetchCalls[0].body.generationConfig.maxOutputTokens, 4096, 'invalid override falls back to mode default');
  });

  test('routes to the server-configured model despite hostile client overrides', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const env = makeEnv({ GEMINI_GUEST_MODEL: '  gemini-3.5-flash-lite  ' });
    const res = await onRequestPost({
      request: makeRequest({
        mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok',
        // None of these may influence the server request.
        model: 'gemini-4-hydrogen',
        geminiModel: 'gemini-3.8-flash',
        apiKey: 'attacker-key',
        key: 'attacker-key',
        thinkingConfig: { thinkingLevel: 'XHIGH' },
        thinkingLevel: 'XHIGH',
        maxOutputTokens: 999999,
        generationConfig: { maxOutputTokens: 999999, temperature: 2 },
        retry: true,
        retries: 10,
        compact: true
      }),
      env
    });

    assert.equal(res.status, 200);
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /\/models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(fetchCalls[0].headers['x-goog-api-key'], 'test-gemini-key');
    const generationConfig = fetchCalls[0].body.generationConfig;
    assert.deepEqual(generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });
    assert.equal(generationConfig.maxOutputTokens, 4096);
    assert.equal(generationConfig.temperature, undefined);
    assert.equal(generationConfig.responseMimeType, 'application/json');
    assert.ok(generationConfig.responseJsonSchema);
    assert.ok(!JSON.stringify(fetchCalls[0].body).includes('attacker-key'));
    assert.doesNotMatch(fetchCalls[0].body.contents[0].parts[1].text, /shorter than usual/);
  });

  test('missing or malformed GEMINI_GUEST_MODEL: controlled config error, no Gemini/Turnstile call, no quota', async () => {
    for (const value of [undefined, '', '   ', 'models/gemini-3.5-flash-lite', '../x', 'gemini-3.5-flash-lite?alt=sse', 'gemini 3.5']) {
      let siteverifyCalls = 0;
      const prevFetch = global.fetch;
      global.fetch = async (url, init) => {
        if (String(url).includes('siteverify')) siteverifyCalls++;
        return prevFetch(url, init);
      };
      const env = makeEnv({ GEMINI_GUEST_MODEL: value });
      const res = await onRequestPost({
        request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok', model: 'gemini-3.8-flash' }),
        env
      });
      global.fetch = prevFetch;
      assert.equal(res.status, 500, String(value));
      const payload = await res.json();
      assert.equal(payload.error.code, 'SERVER_CONFIGURATION_ERROR');
      assert.equal(siteverifyCalls, 0);
      assert.equal(visitorCharges(env).length, 0);
    }
    assert.equal(fetchCalls.length, 0);
  });

  test('404 from Gemini maps to MODEL_UNAVAILABLE with one call, no fallback model, no quota charge', async () => {
    geminiResponseQueue.push(geminiHttpError(404, 'NOT_FOUND', 'models/gemini-3.5-flash-lite is not found'));
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const env = makeEnv({ GEMINI_GUEST_MODEL: 'gemini-3.5-flash-lite' });
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok' }),
      env
    });
    assert.equal(res.status, 502);
    const payload = await res.json();
    assert.equal(payload.error.code, 'MODEL_UNAVAILABLE');
    assert.equal(fetchCalls.length, 1);
    assert.equal(visitorCharges(env).length, 0);
  });

  test('compact retry stays on the same configured model; charged once on success', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: null, finishReason: 'MAX_TOKENS' }));
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const env = makeEnv({ GEMINI_GUEST_MODEL: 'gemini-3.8-flash' });
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok' }),
      env
    });
    assert.equal(res.status, 200);
    assert.equal(fetchCalls.length, 2);
    for (const call of fetchCalls) {
      assert.match(call.url, /\/models\/gemini-3\.8-flash:generateContent$/);
      assert.deepEqual(call.body.generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
    }
    const [charged] = visitorCharges(env);
    assert.equal(charged, '1');
  });

  test('provider error on the compact retry: no third call and no quota charge', async () => {
    geminiResponseQueue.push(geminiCandidateResponse({ text: null, finishReason: 'MAX_TOKENS' }));
    geminiResponseQueue.push(geminiHttpError(503, 'UNAVAILABLE', 'overloaded'));
    geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(VALID_SUMMARY_DECK) }));
    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok' }),
      env
    });
    const payload = await res.json();
    assert.equal(payload.error.code, 'GEMINI_SERVICE_UNAVAILABLE');
    assert.equal(fetchCalls.length, 2);
    assert.equal(visitorCharges(env).length, 0);
  });

  test('rate limit (429 without quota wording) is not retried', async () => {
    geminiResponseQueue.push(geminiHttpError(429, 'RESOURCE_EXHAUSTED', 'Too many requests'));
    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok' }),
      env
    });
    const payload = await res.json();
    assert.equal(payload.error.code, 'GEMINI_RATE_LIMIT');
    assert.equal(fetchCalls.length, 1);
    assert.equal(visitorCharges(env).length, 0);
  });

  test('network failure calling Gemini is not retried and not charged', async () => {
    const prevFetch = global.fetch;
    let geminiAttempts = 0;
    global.fetch = async (url, init) => {
      if (String(url).includes('generateContent')) { geminiAttempts++; throw new TypeError('fetch failed'); }
      return prevFetch(url, init);
    };
    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok' }),
      env
    });
    global.fetch = prevFetch;
    const payload = await res.json();
    assert.equal(payload.error.code, 'GEMINI_SERVICE_UNAVAILABLE');
    assert.equal(geminiAttempts, 1);
    assert.equal(visitorCharges(env).length, 0);
  });

  test('combines multipart text and ignores thought parts in the REST response', async () => {
    const json = JSON.stringify(VALID_SUMMARY_DECK);
    const half = Math.floor(json.length / 2);
    geminiResponseQueue.push({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [
              { text: 'I should summarize this...', thought: true },
              { text: json.slice(0, half) },
              { text: json.slice(half), thoughtSignature: 'sig' }
            ]
          }
        }]
      })
    });
    const env = makeEnv();
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Material.', turnstileToken: 'tok' }),
      env
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.deepEqual(payload.data, VALID_SUMMARY_DECK);
  });

  test('image input: sent as inlineData with all four study modes', async () => {
    const decks = {
      summary: VALID_SUMMARY_DECK,
      eli5: { title: 'T', subtitle: 'S', analogyTitle: 'A', analogy: 'B', simpleExplanation: 'E', funFact: 'F' },
      notes: { title: 'T', subtitle: 'S', sections: [{ header: 'H', subsections: [{ subHeader: 'SH', bullets: ['b'] }] }] },
      flashcards: { title: 'T', subtitle: 'S', cards: [{ question: 'Q', answer: 'A' }] }
    };
    const env = makeEnv({ GEMINI_GUEST_MODEL: 'gemini-3.5-flash-lite', GUEST_DAILY_LIMIT: '10' });
    for (const mode of Object.keys(decks)) {
      fetchCalls.length = 0;
      geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify(decks[mode]) }));
      const res = await onRequestPost({
        request: makeRequest({ mode, inputType: 'image', image: { mimeType: 'image/png', data: 'data:image/png;base64,iVBORw0KGgo=' }, turnstileToken: 'tok' }),
        env
      });
      assert.equal(res.status, 200, mode);
      assert.deepEqual((await res.json()).data, decks[mode]);
      assert.deepEqual(fetchCalls[0].body.contents[0].parts[0], { inlineData: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } });
      assert.ok(fetchCalls[0].body.generationConfig.responseJsonSchema);
    }
  });

  test('logs never contain the key, source text, generated content or provider message bodies beyond the safe summary', async () => {
    const logged = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args) => logged.push(args.join(' '));
    console.error = (...args) => logged.push(args.join(' '));
    try {
      geminiResponseQueue.push(geminiCandidateResponse({ text: JSON.stringify({ ...VALID_SUMMARY_DECK, takeaway: 'GENERATED-SECRET-TAKEAWAY' }) }));
      await onRequestPost({
        request: makeRequest({ mode: 'summary', inputType: 'text', text: 'PRIVATE-SOURCE-TEXT', turnstileToken: 'tok' }),
        env: makeEnv({ GEMINI_API_KEY: 'SERVER-GEMINI-KEY-VALUE' })
      });
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    const all = logged.join('\n');
    assert.ok(!all.includes('SERVER-GEMINI-KEY-VALUE'));
    assert.ok(!all.includes('PRIVATE-SOURCE-TEXT'));
    assert.ok(!all.includes('GENERATED-SECRET-TAKEAWAY'));
  });

  test('guest mode disabled short-circuits before touching Gemini or Turnstile', async () => {
    const env = makeEnv({ GUEST_MODE_ENABLED: 'false' });
    const res = await onRequestPost({
      request: makeRequest({ mode: 'summary', inputType: 'text', text: 'Some material.', turnstileToken: 'tok' }),
      env
    });
    const payload = await res.json();
    assert.equal(payload.error.code, 'GUEST_MODE_DISABLED');
    assert.equal(fetchCalls.length, 0);
  });
});
