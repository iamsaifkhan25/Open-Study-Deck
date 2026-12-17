/* ==========================================================================
   Tests for shared/byok-generation.js with a mocked @google/genai client.
   No network and no real keys.
   ========================================================================== */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { generateByokDeck, extractSdkResponseText, BYOK_MAX_PROVIDER_CALLS } from '../shared/byok-generation.js';
import { mapByokErrorToFailure } from '../shared/byok-error-mapping.js';
import { RESPONSE_ISSUE, STUDY_MODES, getOutputTokenBudget } from '../shared/study-config.js';
import { BYOK_MODEL_CATALOG } from '../shared/gemini-models.js';

const VALID_DECKS = {
  summary: { title: 'T', subtitle: 'S', bullets: [{ label: 'L', content: 'C' }], takeaway: 'K' },
  eli5: { title: 'T', subtitle: 'S', analogyTitle: 'A', analogy: 'B', simpleExplanation: 'E', funFact: 'F' },
  notes: { title: 'T', subtitle: 'S', sections: [{ header: 'H', subsections: [{ subHeader: 'SH', bullets: ['b'] }] }] },
  flashcards: { title: 'T', subtitle: 'S', cards: [{ question: 'Q', answer: 'A' }] }
};

function sdkResponse({ text, finishReason = 'STOP', parts }) {
  return {
    candidates: [{
      finishReason,
      content: { parts: parts || (text === null ? [] : [{ text }]) }
    }]
  };
}

function createMockAi(queue) {
  const calls = [];
  return {
    calls,
    models: {
      async generateContent(params) {
        calls.push(params);
        const next = queue.shift();
        if (!next) throw new Error('test setup error: no queued response');
        if (next instanceof Error) throw next;
        return next;
      }
    }
  };
}

function providerError(status, body) {
  const err = new Error(JSON.stringify(body));
  err.status = status;
  return err;
}

const baseArgs = { payloadObject: 'Source text', subjectContext: '', sourceLength: 11 };

describe('generateByokDeck — model routing', () => {
  for (const { id } of BYOK_MODEL_CATALOG) {
    test(`sends the selected model ${id}`, async () => {
      const ai = createMockAi([sdkResponse({ text: JSON.stringify(VALID_DECKS.summary) })]);
      const result = await generateByokDeck({ ai, model: id, mode: 'summary', ...baseArgs });
      assert.equal(ai.calls.length, 1);
      assert.equal(ai.calls[0].model, id);
      assert.equal(result.model, id);
      assert.deepEqual(result.data, VALID_DECKS.summary);
    });
  }

  test('a legacy or unknown model value is normalized before it reaches Google', async () => {
    const ai = createMockAi([
      sdkResponse({ text: JSON.stringify(VALID_DECKS.summary) }),
      sdkResponse({ text: JSON.stringify(VALID_DECKS.summary) })
    ]);
    await generateByokDeck({ ai, model: 'gemini-2.5-pro', mode: 'summary', ...baseArgs });
    await generateByokDeck({ ai, model: 'made-up-model', mode: 'summary', ...baseArgs });
    assert.deepEqual(ai.calls.map(c => c.model), ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  });

  test('request config: schema, budget and thinking level for each mode; no temperature', async () => {
    for (const mode of STUDY_MODES) {
      const ai = createMockAi([sdkResponse({ text: JSON.stringify(VALID_DECKS[mode]) })]);
      const result = await generateByokDeck({ ai, model: 'gemini-3.8-flash', mode, ...baseArgs });
      assert.deepEqual(result.data, VALID_DECKS[mode]);
      const { config } = ai.calls[0];
      assert.equal(config.responseMimeType, 'application/json');
      assert.ok(config.responseJsonSchema && config.responseJsonSchema.type === 'object');
      assert.equal(config.maxOutputTokens, getOutputTokenBudget(mode));
      assert.deepEqual(config.thinkingConfig, { thinkingLevel: 'LOW' });
      assert.equal(typeof config.systemInstruction, 'string');
      assert.equal(config.temperature, undefined);
    }
  });

  test('image input is passed through as inlineData', async () => {
    const ai = createMockAi([sdkResponse({ text: JSON.stringify(VALID_DECKS.flashcards) })]);
    const image = { inlineData: { data: 'AAAA', mimeType: 'image/png' } };
    await generateByokDeck({ ai, model: 'gemini-3.5-flash-lite', mode: 'flashcards', payloadObject: image, subjectContext: '', sourceLength: 0 });
    assert.deepEqual(ai.calls[0].contents[0], image);
    assert.deepEqual(ai.calls[0].config.thinkingConfig, { thinkingLevel: 'MINIMAL' });
  });
});

describe('generateByokDeck — provider failures make exactly one call', () => {
  const cases = [
    ['authentication', providerError(401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'x' } }), 'invalid_key'],
    ['permission', providerError(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'x' } }), 'invalid_key'],
    ['quota', providerError(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }), 'quota'],
    ['rate limit', providerError(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Too many requests' } }), 'rate_limit'],
    ['model unavailable', providerError(404, { error: { code: 404, status: 'NOT_FOUND', message: 'models/x is not found' } }), 'model_unavailable'],
    ['server error', providerError(503, { error: { code: 503, status: 'UNAVAILABLE', message: 'x' } }), 'unknown'],
    ['network', new TypeError('Failed to fetch'), 'network']
  ];

  for (const [name, error, category] of cases) {
    test(`${name}: original error rethrown, no fallback model, no retry`, async () => {
      const ai = createMockAi([error, sdkResponse({ text: JSON.stringify(VALID_DECKS.summary) })]);
      await assert.rejects(
        generateByokDeck({ ai, model: 'gemini-4-hydrogen', mode: 'summary', ...baseArgs }),
        (thrown) => {
          assert.equal(thrown, error, 'original failure is preserved');
          assert.equal(mapByokErrorToFailure(thrown).failureCategory, category);
          return true;
        }
      );
      assert.equal(ai.calls.length, 1);
      assert.equal(ai.calls[0].model, 'gemini-4-hydrogen');
    });
  }

  test('safety block response: not retried', async () => {
    const ai = createMockAi([sdkResponse({ text: null, finishReason: 'SAFETY' })]);
    await assert.rejects(
      generateByokDeck({ ai, model: 'gemini-3.8-flash', mode: 'summary', ...baseArgs }),
      (err) => err.responseIssue === RESPONSE_ISSUE.SAFETY_BLOCK
    );
    assert.equal(ai.calls.length, 1);
  });

  test('malformed (non-length) response: not retried', async () => {
    const ai = createMockAi([sdkResponse({ text: JSON.stringify({ wrong: true }) })]);
    await assert.rejects(
      generateByokDeck({ ai, model: 'gemini-3.8-flash', mode: 'summary', ...baseArgs }),
      (err) => err.responseIssue === RESPONSE_ISSUE.INVALID_STRUCTURE
    );
    assert.equal(ai.calls.length, 1);
  });
});

describe('generateByokDeck — same-model compact retry', () => {
  test('length failure then success: two calls on the same model, compact prompt', async () => {
    const ai = createMockAi([
      sdkResponse({ text: '{"title":"T","subtitle":"S","bullets":[{"label":"A","conte', finishReason: 'MAX_TOKENS' }),
      sdkResponse({ text: JSON.stringify(VALID_DECKS.summary) })
    ]);
    const result = await generateByokDeck({ ai, model: 'gemini-3.8-flash', mode: 'summary', ...baseArgs });
    assert.equal(result.retried, true);
    assert.deepEqual(ai.calls.map(c => c.model), ['gemini-3.8-flash', 'gemini-3.8-flash']);
    assert.notEqual(ai.calls[0].contents[1], ai.calls[1].contents[1]);
    assert.match(ai.calls[1].contents[1], /shorter than usual/);
    assert.equal(ai.calls[1].config.maxOutputTokens, ai.calls[0].config.maxOutputTokens);
  });

  test('length failure twice: capped at two calls', async () => {
    const ai = createMockAi([
      sdkResponse({ text: null, finishReason: 'MAX_TOKENS' }),
      sdkResponse({ text: null, finishReason: 'MAX_TOKENS' }),
      sdkResponse({ text: JSON.stringify(VALID_DECKS.notes) })
    ]);
    await assert.rejects(
      generateByokDeck({ ai, model: 'gemini-3.5-flash-lite', mode: 'notes', ...baseArgs }),
      (err) => err.responseIssue === RESPONSE_ISSUE.MAX_TOKENS_NO_TEXT
    );
    assert.equal(ai.calls.length, BYOK_MAX_PROVIDER_CALLS);
  });

  test('provider error on the compact retry is rethrown unchanged; still two calls', async () => {
    const quota = providerError(429, { error: { code: 429, message: 'Quota exceeded' } });
    const ai = createMockAi([sdkResponse({ text: null, finishReason: 'MAX_TOKENS' }), quota]);
    await assert.rejects(
      generateByokDeck({ ai, model: 'gemini-4-hydrogen', mode: 'eli5', ...baseArgs }),
      (err) => err === quota
    );
    assert.deepEqual(ai.calls.map(c => c.model), ['gemini-4-hydrogen', 'gemini-4-hydrogen']);
  });
});

describe('extractSdkResponseText', () => {
  test('combines non-thought text parts in order', () => {
    const response = sdkResponse({
      parts: [
        { text: 'private reasoning', thought: true },
        { text: '{"a":' },
        { text: '1}' }
      ]
    });
    assert.equal(extractSdkResponseText(response), '{"a":1}');
  });

  test('ignores a .text getter when candidates are present (manual extraction wins)', () => {
    const response = sdkResponse({ parts: [{ text: 'thought', thought: true }, { text: 'answer' }] });
    Object.defineProperty(response, 'text', { get() { return 'thoughtanswer'; } });
    assert.equal(extractSdkResponseText(response), 'answer');
  });

  test('falls back to the .text getter only without candidates, and survives a throwing getter', () => {
    assert.equal(extractSdkResponseText({ text: 'plain' }), 'plain');
    const throwing = {};
    Object.defineProperty(throwing, 'text', { get() { throw new Error('no text'); } });
    assert.equal(extractSdkResponseText(throwing), null);
    assert.equal(extractSdkResponseText(undefined), null);
  });

  test('thought-only response classifies as empty, not as content', async () => {
    const ai = createMockAi([sdkResponse({ parts: [{ text: JSON.stringify(VALID_DECKS.summary), thought: true }] })]);
    await assert.rejects(
      generateByokDeck({ ai, model: 'gemini-3.8-flash', mode: 'summary', ...baseArgs }),
      (err) => err.responseIssue === RESPONSE_ISSUE.EMPTY
    );
    assert.equal(ai.calls.length, 1);
  });
});

describe('generateByokDeck — streaming', () => {
  // Each queued entry is an array of chunks for one generateContentStream call,
  // or an Error thrown when the stream starts, or { chunks, failAfter } to
  // throw part-way through.
  function createStreamingAi(queue) {
    const calls = [];
    return {
      calls,
      models: {
        async generateContent() {
          throw new Error('non-streaming call should not be used when onDelta is given');
        },
        async generateContentStream(params) {
          calls.push(params);
          const next = queue.shift();
          if (!next) throw new Error('test setup error: no queued stream');
          if (next instanceof Error) throw next;
          const { chunks, failAfter } = Array.isArray(next) ? { chunks: next } : next;
          return (async function* () {
            for (let i = 0; i < chunks.length; i += 1) {
              if (failAfter === i) throw failAfter.error || providerError(503, { error: { status: 'UNAVAILABLE' } });
              yield chunks[i];
            }
            if (failAfter === chunks.length) throw providerError(503, { error: { status: 'UNAVAILABLE' } });
          })();
        }
      }
    };
  }

  const chunk = (text, finishReason, thought = false) => ({
    candidates: [{ ...(finishReason ? { finishReason } : {}), content: { parts: [{ text, ...(thought ? { thought: true } : {}) }] } }]
  });

  function chunksOf(text, size = 9, finishReason = 'STOP') {
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(chunk(text.slice(i, i + size)));
    out[out.length - 1].candidates[0].finishReason = finishReason;
    return out;
  }

  test('reports each text piece and returns the validated deck', async () => {
    const json = JSON.stringify(VALID_DECKS.flashcards);
    const ai = createStreamingAi([[chunk('ignored thinking', null, true), ...chunksOf(json)]]);
    const deltas = [];
    const result = await generateByokDeck({ ai, model: BYOK_MODEL_CATALOG[0].id, mode: 'flashcards', ...baseArgs, onDelta: (t) => deltas.push(t) });
    assert.deepEqual(result.data, VALID_DECKS.flashcards);
    assert.equal(deltas.join(''), json);
    assert.ok(deltas.length > 1);
    assert.equal(ai.calls.length, 1);
  });

  test('a length cut-off calls onReset and retries once with the compact prompt', async () => {
    const ai = createStreamingAi([
      [chunk('{"title":"T","bullets":[{"la', 'MAX_TOKENS')],
      chunksOf(JSON.stringify(VALID_DECKS.summary))
    ]);
    const log = [];
    const result = await generateByokDeck({
      ai, model: BYOK_MODEL_CATALOG[0].id, mode: 'summary', ...baseArgs,
      onDelta: () => log.push('delta'), onReset: () => log.push('reset')
    });
    assert.deepEqual(result.data, VALID_DECKS.summary);
    assert.equal(result.retried, true);
    assert.equal(ai.calls.length, 2);
    assert.equal(log[0], 'delta');
    assert.equal(log.filter((x) => x === 'reset').length, 1);
    assert.match(String(ai.calls[1].contents[1]), /shorter than usual/);
  });

  test('a prompt-level block is a safety block, not retried', async () => {
    const ai = createStreamingAi([[{ promptFeedback: { blockReason: 'SAFETY' } }]]);
    await assert.rejects(
      generateByokDeck({ ai, model: BYOK_MODEL_CATALOG[0].id, mode: 'summary', ...baseArgs, onDelta: () => {} }),
      (err) => err.responseIssue === RESPONSE_ISSUE.SAFETY_BLOCK
    );
    assert.equal(ai.calls.length, 1);
  });

  test('a provider error mid-stream is rethrown unchanged and maps like any other', async () => {
    const ai = createStreamingAi([{ chunks: chunksOf(JSON.stringify(VALID_DECKS.summary)), failAfter: 1 }]);
    let caught;
    try {
      await generateByokDeck({ ai, model: BYOK_MODEL_CATALOG[0].id, mode: 'summary', ...baseArgs, onDelta: () => {} });
    } catch (err) {
      caught = err;
    }
    assert.equal(caught.status, 503);
    assert.equal(mapByokErrorToFailure(caught).failureCategory, mapByokErrorToFailure(providerError(503, { error: { status: 'UNAVAILABLE' } })).failureCategory);
  });

  test('falls back to the plain call when the SDK has no streaming method', async () => {
    const ai = createMockAi([sdkResponse({ text: JSON.stringify(VALID_DECKS.summary) })]);
    const deltas = [];
    const result = await generateByokDeck({ ai, model: BYOK_MODEL_CATALOG[0].id, mode: 'summary', ...baseArgs, onDelta: (t) => deltas.push(t) });
    assert.deepEqual(result.data, VALID_DECKS.summary);
    assert.equal(deltas.length, 0);
  });
});
