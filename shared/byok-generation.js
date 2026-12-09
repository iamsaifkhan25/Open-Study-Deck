/* ==========================================================================
   BYOK GENERATION ORCHESTRATION
   Runs a BYOK (browser -> Google, visitor's own key) generation through an
   injected @google/genai client, so it can be tested without the DOM or the
   CDN-hosted SDK.

   Call policy (at most 2 provider calls per generation, always on the
   SAME selected model — there is no cross-model fallback):
     1. One normal attempt. If it throws (authentication, permission, quota,
        rate limit, network, model unavailable, ...), the original error is
        rethrown unchanged for app.js to map with mapByokErrorToFailure().
        It is never retried automatically.
     2. If the attempt succeeds but the response has a length-related issue
        (MAX_TOKENS / truncated JSON — see isRetryableForLength), ONE compact
        retry on the same model. Safety blocks, empty and malformed
        responses are not retried.

   Content-level failures throw an Error with `.responseIssue` and
   `.completion` set. Nothing here logs keys, source content, generated
   content or provider error bodies.
   ========================================================================== */

import {
  buildModeConfig,
  getOutputTokenBudget,
  classifyGeneratedResponse,
  isRetryableForLength,
  RESPONSE_ISSUE
} from './study-config.js';
import { normalizeByokModelPreference } from './gemini-models.js';
import {
  buildSdkGenerateContentParams,
  extractCandidateText,
  extractCandidateFinishReason
} from './gemini-request.js';

export const BYOK_MAX_PROVIDER_CALLS = 2;

export async function generateByokDeck({ ai, model, payloadObject, mode, subjectContext, sourceLength }) {
  // Never send anything outside the curated catalog, even if a caller
  // passes a stale or tampered value.
  const selectedModel = normalizeByokModelPreference(model);
  const maxOutputTokens = getOutputTokenBudget(mode);
  const primaryModeConfig = buildModeConfig(mode, subjectContext, sourceLength);

  const firstResponse = await callGeminiSdk(ai, selectedModel, payloadObject, primaryModeConfig, maxOutputTokens);

  const firstClassification = classifyGeneratedResponse({
    mode,
    text: extractSdkResponseText(firstResponse),
    finishReason: extractCandidateFinishReason(firstResponse)
  });

  if (firstClassification.issue === RESPONSE_ISSUE.OK) {
    return { data: firstClassification.data, retried: false, model: selectedModel };
  }

  if (!isRetryableForLength(firstClassification.issue)) {
    throw responseIssueError(firstClassification);
  }

  const compactModeConfig = buildModeConfig(mode, subjectContext, sourceLength, { compact: true });
  const retryResponse = await callGeminiSdk(ai, selectedModel, payloadObject, compactModeConfig, maxOutputTokens);

  const retryClassification = classifyGeneratedResponse({
    mode,
    text: extractSdkResponseText(retryResponse),
    finishReason: extractCandidateFinishReason(retryResponse)
  });

  if (retryClassification.issue === RESPONSE_ISSUE.OK) {
    return { data: retryClassification.data, retried: true, model: selectedModel };
  }

  throw responseIssueError(retryClassification);
}

export function responseIssueError(classification) {
  const err = new Error(`model_response_issue:${classification.issue}`);
  err.responseIssue = classification.issue;
  err.completion = classification.completion;
  return err;
}

export async function callGeminiSdk(ai, model, payloadObject, modeConfig, maxOutputTokens) {
  return await ai.models.generateContent(
    buildSdkGenerateContentParams({ model, payloadObject, modeConfig, maxOutputTokens })
  );
}

// Reads ordinary (non-thought) text parts of the first candidate directly,
// in order. Only when the response has no candidates array at all does it
// fall back to the SDK's `.text` getter, which can throw on some SDK
// versions and is therefore guarded.
export function extractSdkResponseText(response) {
  if (response && Array.isArray(response.candidates)) {
    return extractCandidateText(response);
  }
  try {
    if (response && typeof response.text === 'string') return response.text;
  } catch (err) {
    // Fall through.
  }
  return null;
}
