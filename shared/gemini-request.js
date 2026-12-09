/* ==========================================================================
   GEMINI REQUEST / RESPONSE HELPERS
   Shared by the Guest REST call (functions/api/generate-study-deck.js) and
   the BYOK @google/genai browser SDK call (shared/byok-generation.js), so
   both send the same generation settings and read responses the same way.

   Sampling parameters (temperature, topP, topK) are intentionally never
   sent: Google deprecated them for Gemini 3.6 Flash / 3.5 Flash-Lite and
   later models, which ignore them now and will reject them in future
   generations (https://aistudio.google.com/docs/whats-new-gemini-3.6.md).
   ========================================================================== */

import { getThinkingConfigForModel } from './gemini-models.js';

// Fields shared by REST `generationConfig` and SDK `config`. The REST and
// SDK field names are identical for these: responseMimeType,
// responseJsonSchema, maxOutputTokens, thinkingConfig.thinkingLevel.
export function buildGenerationConfig({ model, schema, maxOutputTokens }) {
  const config = {
    responseMimeType: 'application/json',
    // `responseJsonSchema` (full JSON Schema), not the older OpenAPI-subset
    // `responseSchema` — the latter rejects these schemas.
    responseJsonSchema: schema,
    maxOutputTokens
  };
  const thinkingConfig = getThinkingConfigForModel(model);
  if (thinkingConfig) config.thinkingConfig = thinkingConfig;
  return config;
}

// Request body for POST .../models/{model}:generateContent (REST).
export function buildRestGenerateContentBody({ model, contentPart, modeConfig, maxOutputTokens }) {
  const { schema, systemInstruction, userPrompt } = modeConfig;
  return {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [contentPart, { text: userPrompt }] }],
    generationConfig: buildGenerationConfig({ model, schema, maxOutputTokens })
  };
}

// Parameters for @google/genai `ai.models.generateContent()`.
export function buildSdkGenerateContentParams({ model, payloadObject, modeConfig, maxOutputTokens }) {
  const { schema, systemInstruction, userPrompt } = modeConfig;
  return {
    model,
    contents: [payloadObject, userPrompt],
    config: {
      ...buildGenerationConfig({ model, schema, maxOutputTokens }),
      systemInstruction
    }
  };
}

// Combines the ordinary text parts of the first candidate, in order,
// skipping thought parts (`thought: true`). Returns null when there is no
// ordinary text. Works on both the REST JSON payload and the SDK response
// object, which share the candidates/content/parts shape.
export function extractCandidateText(response) {
  const candidate = response && Array.isArray(response.candidates) ? response.candidates[0] : null;
  const parts = candidate && candidate.content && candidate.content.parts;
  if (!Array.isArray(parts)) return null;
  let text = '';
  let found = false;
  for (const part of parts) {
    if (!part || typeof part.text !== 'string') continue;
    if (part.thought === true) continue;
    text += part.text;
    found = true;
  }
  return found ? text : null;
}

export function extractCandidateFinishReason(response) {
  const candidate = response && Array.isArray(response.candidates) ? response.candidates[0] : null;
  return candidate ? candidate.finishReason : undefined;
}
