import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildGenerationConfig,
  buildRestGenerateContentBody,
  buildSdkGenerateContentParams,
  extractCandidateText,
  extractCandidateFinishReason
} from '../shared/gemini-request.js';
import { buildModeConfig, STUDY_MODES, getOutputTokenBudget } from '../shared/study-config.js';
import { BYOK_MODEL_CATALOG } from '../shared/gemini-models.js';

const DEPRECATED_SAMPLING = ['temperature', 'topP', 'topK', 'top_p', 'top_k', 'candidateCount'];

describe('buildGenerationConfig', () => {
  test('keeps JSON output, schema and the output budget; sends no sampling parameters', () => {
    for (const mode of STUDY_MODES) {
      const { schema } = buildModeConfig(mode);
      const config = buildGenerationConfig({ model: 'gemini-3.8-flash', schema, maxOutputTokens: getOutputTokenBudget(mode) });
      assert.equal(config.responseMimeType, 'application/json');
      assert.equal(config.responseJsonSchema, schema);
      assert.equal(config.maxOutputTokens, getOutputTokenBudget(mode));
      assert.equal(config.responseSchema, undefined);
      for (const field of DEPRECATED_SAMPLING) assert.equal(config[field], undefined, field);
    }
  });

  test('model-specific thinking levels', () => {
    const schema = buildModeConfig('summary').schema;
    assert.deepEqual(buildGenerationConfig({ model: 'gemini-3.5-flash-lite', schema, maxOutputTokens: 1 }).thinkingConfig, { thinkingLevel: 'MINIMAL' });
    assert.deepEqual(buildGenerationConfig({ model: 'gemini-3.8-flash', schema, maxOutputTokens: 1 }).thinkingConfig, { thinkingLevel: 'LOW' });
    assert.deepEqual(buildGenerationConfig({ model: 'gemini-4-hydrogen', schema, maxOutputTokens: 1 }).thinkingConfig, { thinkingLevel: 'LOW' });
    assert.equal('thinkingConfig' in buildGenerationConfig({ model: 'some-other-model', schema, maxOutputTokens: 1 }), false);
  });

  test('never sends MINIMAL to any catalog model other than Flash-Lite', () => {
    for (const { id } of BYOK_MODEL_CATALOG) {
      const level = buildGenerationConfig({ model: id, schema: {}, maxOutputTokens: 1 }).thinkingConfig.thinkingLevel;
      if (id !== 'gemini-3.5-flash-lite') assert.notEqual(level, 'MINIMAL', id);
    }
  });
});

describe('REST and SDK request builders', () => {
  test('REST body: system instruction, user content, generationConfig', () => {
    const modeConfig = buildModeConfig('flashcards', 'Biology', 100);
    const body = buildRestGenerateContentBody({
      model: 'gemini-3.5-flash-lite',
      contentPart: { inlineData: { data: 'AAAA', mimeType: 'image/png' } },
      modeConfig,
      maxOutputTokens: 6144
    });
    assert.deepEqual(body.systemInstruction, { parts: [{ text: modeConfig.systemInstruction }] });
    assert.deepEqual(body.contents, [{ role: 'user', parts: [{ inlineData: { data: 'AAAA', mimeType: 'image/png' } }, { text: modeConfig.userPrompt }] }]);
    assert.deepEqual(body.generationConfig, {
      responseMimeType: 'application/json',
      responseJsonSchema: modeConfig.schema,
      maxOutputTokens: 6144,
      thinkingConfig: { thinkingLevel: 'MINIMAL' }
    });
    assert.ok(!JSON.stringify(body).includes('temperature'));
  });

  test('SDK params: model, contents, config with systemInstruction', () => {
    const modeConfig = buildModeConfig('notes');
    const params = buildSdkGenerateContentParams({
      model: 'gemini-4-hydrogen',
      payloadObject: 'Some text',
      modeConfig,
      maxOutputTokens: 12288
    });
    assert.equal(params.model, 'gemini-4-hydrogen');
    assert.deepEqual(params.contents, ['Some text', modeConfig.userPrompt]);
    assert.deepEqual(params.config, {
      responseMimeType: 'application/json',
      responseJsonSchema: modeConfig.schema,
      maxOutputTokens: 12288,
      thinkingConfig: { thinkingLevel: 'LOW' },
      systemInstruction: modeConfig.systemInstruction
    });
  });
});

describe('extractCandidateText', () => {
  test('combines ordinary text parts in order and ignores thought parts', () => {
    const response = {
      candidates: [{
        finishReason: 'STOP',
        content: {
          parts: [
            { text: 'Thinking about the answer...', thought: true },
            { text: '{"title":"T",' },
            { thoughtSignature: 'opaque-signature' },
            { text: '"subtitle":"S"}', thoughtSignature: 'sig-on-text-part' },
            { text: 'more hidden reasoning', thought: true }
          ]
        }
      }]
    };
    assert.equal(extractCandidateText(response), '{"title":"T","subtitle":"S"}');
    assert.equal(extractCandidateFinishReason(response), 'STOP');
  });

  test('only thought parts or no parts yields null', () => {
    assert.equal(extractCandidateText({ candidates: [{ content: { parts: [{ text: 'x', thought: true }] } }] }), null);
    assert.equal(extractCandidateText({ candidates: [{ content: { parts: [] } }] }), null);
    assert.equal(extractCandidateText({ candidates: [{ finishReason: 'SAFETY' }] }), null);
    assert.equal(extractCandidateText({}), null);
    assert.equal(extractCandidateText(null), null);
  });

  test('reads only the first candidate', () => {
    const response = { candidates: [{ content: { parts: [{ text: 'first' }] } }, { content: { parts: [{ text: 'second' }] } }] };
    assert.equal(extractCandidateText(response), 'first');
  });

  test('an empty-string text part still counts as text', () => {
    assert.equal(extractCandidateText({ candidates: [{ content: { parts: [{ text: '' }] } }] }), '');
  });
});
