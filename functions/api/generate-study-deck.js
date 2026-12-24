/* ==========================================================================
   POST /api/generate-study-deck
   Guest (no-API-key) study deck generation. The server uses its own Gemini
   credential (context.env.GEMINI_API_KEY) and a server-controlled model
   (context.env.GEMINI_GUEST_MODEL) — the browser cannot choose either, nor
   can it influence the output-token budget, thinking settings, or retry
   behaviour. Any such fields in the request body are ignored.

   GEMINI_GUEST_MODEL must be an explicit model ID (recommended:
   gemini-3.5-flash-lite). It is trimmed and validated before use; there is
   no default, no "latest" alias substitution, no model discovery and no
   cross-model fallback — both attempts below use the same configured model.

   Flow: validate input -> verify Turnstile -> check daily quota -> call
   Gemini (with at most one internal compact retry for length-driven
   failures) -> charge quota only on final success -> return the deck.

   Call policy: at most 2 Gemini calls per request — one normal attempt, and
   one compact retry ONLY when the failure is specifically a length problem
   (MAX_TOKENS / truncated JSON / incomplete-structure-at-the-limit). Invalid
   keys, quota exhaustion, safety blocks, rate limits, and ordinary 4xx
   errors are never retried.

   Streaming: when the request's Accept header includes text/event-stream,
   every check above still runs first and still answers with a JSON error.
   Past the quota check the reply is an SSE stream:
     event: delta  data: {"text": "..."}   — model text as it arrives
     event: reset  data: {}                — the compact retry is starting;
                                             drop the text so far
     event: done   data: {"data": ..., "usage": ...}
     event: error  data: {"error": {"code", "message"}}
   The streamed text is a preview only. The deck in "done" is the same
   validated object the JSON reply carries, and quota is charged only
   before "done" is sent.

   Never logs request/response content or the Gemini credential.
   ========================================================================== */

import {
  isValidStudyMode,
  sanitizeSubjectContext,
  buildModeConfig,
  resolveGuestOutputTokenBudget,
  classifyGeneratedResponse,
  isRetryableForLength,
  RESPONSE_ISSUE,
  MAX_TEXT_INPUT_LENGTH,
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_GUEST_IMAGE_BYTES
} from '../../shared/study-config.js';
import { normalizeGuestModelId } from '../../shared/gemini-models.js';
import {
  buildRestGenerateContentBody,
  extractCandidateText,
  extractCandidateFinishReason
} from '../../shared/gemini-request.js';
import { guestErrorResponse, guestErrorBody, SAFE_JSON_HEADERS, SAFE_SSE_HEADERS } from '../_lib/errors.js';
import { createSseParser, formatSseEvent } from '../../shared/sse.js';
import { verifyTurnstileToken } from '../_lib/turnstile.js';
import {
  getGuestLimits, identifyGuest, readGuestUsage, reserveGuestAttempt, chargeGuestVisitor
} from '../_lib/quota.js';

// Generous ceiling on the whole request body (JSON wrapper + base64 image
// overhead on top of the ~4MB raw-image cap). Guards against oversized
// payloads before we even attempt to parse them.
const MAX_BODY_BYTES = 6 * 1024 * 1024;

const GEMINI_ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function isAllowedOrigin(request, allowedOriginsEnv) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // same-origin requests often omit Origin — other defenses (Turnstile, quota) still apply
  if (!allowedOriginsEnv) return true; // not configured — don't block
  const allowed = allowedOriginsEnv.split(',').map(s => s.trim()).filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(origin);
}

function wantsEventStream(request) {
  return (request.headers.get('Accept') || '').includes('text/event-stream');
}

function base64ByteLength(base64) {
  const clean = base64.replace(/=+$/, '');
  return Math.floor((clean.length * 3) / 4);
}

function extractBase64Payload(rawData) {
  if (typeof rawData !== 'string') return null;
  const payload = rawData.includes(',') ? rawData.split(',').pop() : rawData;
  if (!payload || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return null;
  return payload;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    if (env.GUEST_MODE_ENABLED !== 'true') {
      return guestErrorResponse('GUEST_MODE_DISABLED');
    }

    const guestModel = normalizeGuestModelId(env.GEMINI_GUEST_MODEL);
    if (!env.GEMINI_API_KEY || !guestModel) {
      // Fail clearly rather than silently choosing a fallback model. The
      // configured value itself is not logged.
      console.error('generate-study-deck: SERVER_CONFIGURATION_ERROR — missing GEMINI_API_KEY, or missing/invalid GEMINI_GUEST_MODEL');
      return guestErrorResponse('SERVER_CONFIGURATION_ERROR');
    }

    if (!isAllowedOrigin(request, env.ALLOWED_ORIGINS)) {
      return guestErrorResponse('INVALID_INPUT');
    }

    const contentLength = Number(request.headers.get('Content-Length') || 0);
    if (contentLength && contentLength > MAX_BODY_BYTES) {
      return guestErrorResponse('INPUT_TOO_LARGE');
    }

    const rawBody = await request.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return guestErrorResponse('INPUT_TOO_LARGE');
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch (err) {
      return guestErrorResponse('INVALID_INPUT');
    }

    if (!body || typeof body !== 'object') {
      return guestErrorResponse('INVALID_INPUT');
    }

    // Only these fields are read. Client-supplied model, key, thinking,
    // token-budget or retry fields are ignored.
    const { mode, inputType, text, image, subjectContext, turnstileToken } = body;

    if (!isValidStudyMode(mode)) {
      return guestErrorResponse('INVALID_INPUT');
    }
    if (inputType !== 'image' && inputType !== 'text') {
      return guestErrorResponse('INVALID_INPUT');
    }

    let contentPart = null;

    if (inputType === 'text') {
      if (typeof text !== 'string' || !text.trim()) {
        return guestErrorResponse('INVALID_INPUT');
      }
      if (text.length > MAX_TEXT_INPUT_LENGTH) {
        return guestErrorResponse('INPUT_TOO_LARGE');
      }
      contentPart = { text: text.trim() };
    } else {
      if (!image || typeof image !== 'object' || typeof image.mimeType !== 'string') {
        return guestErrorResponse('INVALID_INPUT');
      }
      if (!ALLOWED_IMAGE_MIME_TYPES.includes(image.mimeType)) {
        return guestErrorResponse('UNSUPPORTED_FILE_TYPE');
      }
      const base64Data = extractBase64Payload(image.data);
      if (!base64Data) {
        return guestErrorResponse('INVALID_INPUT');
      }
      if (base64ByteLength(base64Data) > MAX_GUEST_IMAGE_BYTES) {
        return guestErrorResponse('INPUT_TOO_LARGE');
      }
      contentPart = { inlineData: { data: base64Data, mimeType: image.mimeType } };
    }

    const safeSubjectContext = sanitizeSubjectContext(subjectContext);

    // --- Turnstile: never treat client-side widget completion as validation ---
    if (!turnstileToken || typeof turnstileToken !== 'string') {
      return guestErrorResponse('TURNSTILE_REQUIRED');
    }
    if (!env.TURNSTILE_SECRET_KEY) {
      console.error('generate-study-deck: SERVER_CONFIGURATION_ERROR — missing TURNSTILE_SECRET_KEY');
      return guestErrorResponse('SERVER_CONFIGURATION_ERROR');
    }
    const remoteIp = request.headers.get('CF-Connecting-IP') || undefined;
    const turnstileResult = await verifyTurnstileToken(turnstileToken, env.TURNSTILE_SECRET_KEY, remoteIp);
    if (!turnstileResult.success) {
      return guestErrorResponse('TURNSTILE_FAILED');
    }

    // --- Daily quotas (checked before spending a Gemini call) ---
    if (!env.GUEST_USAGE) {
      console.error('generate-study-deck: SERVER_CONFIGURATION_ERROR — missing GUEST_USAGE KV binding');
      return guestErrorResponse('SERVER_CONFIGURATION_ERROR');
    }
    const limits = getGuestLimits(env);
    const guest = await identifyGuest(request, env.RATE_LIMIT_SALT);
    // Replaces a missing or expired visitor cookie, such as on a page left
    // open past midnight UTC.
    const withCookie = (response) => {
      if (guest.setCookie) response.headers.append('Set-Cookie', guest.setCookie);
      return response;
    };
    const usage = await readGuestUsage(env.GUEST_USAGE, guest, limits);
    if (usage.limitCode) {
      return withCookie(guestErrorResponse(usage.limitCode, {
        resetsAt: usage.resetsAt,
        usage: { remaining: 0, limit: limits.visitor, resetsAt: usage.resetsAt }
      }));
    }

    const sourceLength = inputType === 'text' ? contentPart.text.length : 0;
    const maxOutputTokens = resolveGuestOutputTokenBudget(mode, env.GEMINI_GUEST_MAX_OUTPUT_TOKENS);

    const generation = {
      apiKey: env.GEMINI_API_KEY,
      model: guestModel,
      contentPart,
      mode,
      safeSubjectContext,
      sourceLength,
      maxOutputTokens
    };

    // Counts the attempt towards the network and site limits, whatever the
    // outcome. Fails closed: see reserveGuestAttempt().
    if (!await reserveGuestAttempt(env.GUEST_USAGE, guest, usage)) {
      console.error('generate-study-deck: could not record the attempt in GUEST_USAGE; generation refused');
      return guestErrorResponse('GUEST_COUNTER_UNAVAILABLE');
    }

    // Charges the visitor after a successful generation and returns the
    // usage block for the reply. The compact retry never costs a second use.
    const chargeQuota = async () => ({
      remaining: await chargeGuestVisitor(env.GUEST_USAGE, guest, usage),
      limit: limits.visitor,
      resetsAt: usage.resetsAt
    });

    if (wantsEventStream(request)) {
      return withCookie(streamGuestDeck(context, generation, guestModel, mode, chargeQuota));
    }

    const geminiResult = await generateGuestDeck(generation);
    logOutcome(guestModel, mode, geminiResult, false);

    if (!geminiResult.ok) {
      return withCookie(guestErrorResponse(geminiResult.code));
    }

    return withCookie(new Response(JSON.stringify({
      data: geminiResult.data,
      usage: await chargeQuota()
    }), { status: 200, headers: SAFE_JSON_HEADERS }));

  } catch (err) {
    // Deliberately generic — never log request/response content or secrets.
    console.error('generate-study-deck: unhandled request error');
    return guestErrorResponse('UNKNOWN_ERROR');
  }
}

// Safe diagnostic metadata only — never prompt/source/generated content.
function logOutcome(model, mode, result, streamed) {
  console.log(`generate-study-deck: model=${model} mode=${mode} ok=${result.ok} completion=${result.completion || 'n/a'} retried=${result.retried} streamed=${streamed}`);
}

// Runs the generation while writing SSE events to the reply. The response
// is returned at once; the work continues until the stream closes.
function streamGuestDeck(context, generation, model, mode, chargeQuota) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  let open = true;
  const write = (text) => {
    if (!open) return;
    // A closed connection (the visitor left) makes writes fail; stop writing.
    writer.write(encoder.encode(text)).catch(() => { open = false; });
  };
  const send = (event, data) => write(formatSseEvent(event, data));

  const work = (async () => {
    // An early comment line opens the stream before the model's first token.
    write(': stream open\n\n');
    try {
      const result = await generateGuestDeck({
        ...generation,
        onDelta: (text) => send('delta', { text }),
        onReset: () => send('reset', {})
      });
      logOutcome(model, mode, result, true);
      if (!result.ok) {
        send('error', guestErrorBody(result.code).body);
      } else {
        send('done', { data: result.data, usage: await chargeQuota() });
      }
    } catch (err) {
      console.error('generate-study-deck: unhandled stream error');
      send('error', guestErrorBody('UNKNOWN_ERROR').body);
    } finally {
      open = false;
      try { await writer.close(); } catch { /* already closed */ }
    }
  })();

  if (typeof context.waitUntil === 'function') context.waitUntil(work);
  return new Response(readable, { status: 200, headers: SAFE_SSE_HEADERS });
}

// Any non-POST method to this route (GET, PUT, etc.) gets a controlled error
// instead of Cloudflare's default 405 page.
export async function onRequestGet() {
  return guestErrorResponse('INVALID_INPUT');
}

// Maps an internal response-classification issue to a guest-facing
// controlled error code. `completion` disambiguates issues that can arise
// both from a hard MAX_TOKENS cutoff and from other causes.
function mapResponseIssueToErrorCode(issue, completion) {
  switch (issue) {
    case RESPONSE_ISSUE.SAFETY_BLOCK:
      return 'GEMINI_SAFETY_BLOCK';
    case RESPONSE_ISSUE.EMPTY:
      return 'RESPONSE_EMPTY';
    case RESPONSE_ISSUE.MAX_TOKENS_NO_TEXT:
      return 'RESPONSE_TOO_LONG';
    case RESPONSE_ISSUE.TRUNCATED_JSON:
      return completion === 'max_tokens' ? 'RESPONSE_TOO_LONG' : 'RESPONSE_INCOMPLETE';
    case RESPONSE_ISSUE.INVALID_STRUCTURE:
    case RESPONSE_ISSUE.MALFORMED_JSON:
      return 'RESPONSE_INVALID_FORMAT';
    default:
      return 'UNKNOWN_ERROR';
  }
}

// Orchestrates the full guest generation attempt, including the single
// controlled compact retry. Returns { ok, data?, code?, retried, completion }.
async function generateGuestDeck({ apiKey, model, contentPart, mode, safeSubjectContext, sourceLength, maxOutputTokens, onDelta, onReset }) {
  let primaryConfig;
  try {
    primaryConfig = buildModeConfig(mode, safeSubjectContext, sourceLength);
  } catch (err) {
    return { ok: false, code: 'INVALID_INPUT', retried: false };
  }

  const firstAttempt = await fetchGeminiOnce({ apiKey, model, contentPart, modeConfig: primaryConfig, maxOutputTokens, onDelta });
  if (!firstAttempt.httpOk) {
    return { ok: false, code: firstAttempt.code, retried: false };
  }

  const firstClassification = classifyGeneratedResponse({
    mode,
    text: firstAttempt.text,
    finishReason: firstAttempt.finishReason
  });

  if (firstClassification.issue === RESPONSE_ISSUE.OK) {
    return { ok: true, data: firstClassification.data, retried: false, completion: firstClassification.completion };
  }

  if (!isRetryableForLength(firstClassification.issue)) {
    return {
      ok: false,
      code: mapResponseIssueToErrorCode(firstClassification.issue, firstClassification.completion),
      retried: false,
      completion: firstClassification.completion
    };
  }

  // --- One controlled compact retry, server-constructed instruction only ---
  let compactConfig;
  try {
    compactConfig = buildModeConfig(mode, safeSubjectContext, sourceLength, { compact: true });
  } catch (err) {
    return { ok: false, code: 'INVALID_INPUT', retried: false };
  }

  if (onReset) onReset();
  const retryAttempt = await fetchGeminiOnce({ apiKey, model, contentPart, modeConfig: compactConfig, maxOutputTokens, onDelta });
  if (!retryAttempt.httpOk) {
    return { ok: false, code: retryAttempt.code, retried: true };
  }

  const retryClassification = classifyGeneratedResponse({
    mode,
    text: retryAttempt.text,
    finishReason: retryAttempt.finishReason
  });

  if (retryClassification.issue === RESPONSE_ISSUE.OK) {
    return { ok: true, data: retryClassification.data, retried: true, completion: retryClassification.completion };
  }

  return {
    ok: false,
    code: mapResponseIssueToErrorCode(retryClassification.issue, retryClassification.completion),
    retried: true,
    completion: retryClassification.completion
  };
}

// A single Gemini REST call. Returns either { httpOk: false, code } for
// transport/HTTP/envelope-level failures, or { httpOk: true, text,
// finishReason } for anything that got a normal candidate response — content
// classification (empty/truncated/malformed/valid) happens one level up.
// With onDelta it uses streamGenerateContent and reports each piece of
// ordinary (non-thought) text as it arrives.
async function fetchGeminiOnce({ apiKey, model, contentPart, modeConfig, maxOutputTokens, onDelta }) {
  // Shared with the BYOK client: responseMimeType + responseJsonSchema,
  // server-owned maxOutputTokens, the model's documented thinking level,
  // and no deprecated sampling parameters.
  const requestBody = buildRestGenerateContentBody({ model, contentPart, modeConfig, maxOutputTokens });
  const url = onDelta
    ? `${GEMINI_ENDPOINT_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
    : `${GEMINI_ENDPOINT_BASE}/${encodeURIComponent(model)}:generateContent`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Header (not query string) so the credential never appears in a URL.
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(requestBody)
    });
  } catch (err) {
    console.error('generate-study-deck: network error calling Gemini');
    return { httpOk: false, code: 'GEMINI_SERVICE_UNAVAILABLE' };
  }

  if (!response.ok) {
    return { httpOk: false, code: await mapGeminiHttpError(response) };
  }

  if (onDelta) return readGeminiStream(response, onDelta);

  let payload;
  try {
    payload = await response.json();
  } catch (err) {
    return { httpOk: false, code: 'UNKNOWN_ERROR' };
  }

  // A prompt-level block (before any candidate is generated) surfaces here
  // rather than on a candidate's finishReason.
  if (payload && payload.promptFeedback && payload.promptFeedback.blockReason) {
    return { httpOk: true, text: null, finishReason: 'SAFETY' };
  }

  // Ordinary text parts combined in order; thought parts are ignored.
  const finishReason = extractCandidateFinishReason(payload);
  const text = extractCandidateText(payload);

  return { httpOk: true, text, finishReason };
}

// Reads a streamGenerateContent?alt=sse reply. Each event is a partial
// GenerateContentResponse; text parts are concatenated in order and the
// last finishReason wins.
async function readGeminiStream(response, onDelta) {
  let text = '';
  let sawText = false;
  let finishReason;
  let blocked = false;
  let streamError = false;

  const parser = createSseParser(({ data }) => {
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch (err) {
      return; // Ignore anything that isn't a JSON chunk.
    }
    if (chunk && chunk.error) {
      streamError = true;
      return;
    }
    if (chunk && chunk.promptFeedback && chunk.promptFeedback.blockReason) {
      blocked = true;
      return;
    }
    const piece = extractCandidateText(chunk);
    if (piece) {
      text += piece;
      sawText = true;
      onDelta(piece);
    }
    const reason = extractCandidateFinishReason(chunk);
    if (reason) finishReason = reason;
  });

  try {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.feed(decoder.decode(value, { stream: true }));
    }
    parser.feed(decoder.decode());
    parser.end();
  } catch (err) {
    console.error('generate-study-deck: Gemini stream interrupted');
    return { httpOk: false, code: 'GEMINI_SERVICE_UNAVAILABLE' };
  }

  if (blocked) return { httpOk: true, text: null, finishReason: 'SAFETY' };
  if (streamError) return { httpOk: false, code: 'GEMINI_SERVICE_UNAVAILABLE' };
  return { httpOk: true, text: sawText ? text : null, finishReason };
}

// Maps a non-2xx Gemini reply to a controlled error code, logging only the
// HTTP status, Google's short status and its (request-structure) message.
async function mapGeminiHttpError(response) {
  let errBody = null;
  try { errBody = await response.json(); } catch (err) { /* non-JSON error body */ }
  const message = ((errBody && errBody.error && errBody.error.message) || '').toLowerCase();
  // Safe to log: HTTP status and Google's short reason code. Never the
  // full message (could echo request specifics) or the API key.
  const googleStatus = (errBody && errBody.error && errBody.error.status) || 'unknown';
  // Google's 4xx validation messages describe OUR request's structure
  // (e.g. "Unknown name X at 'generationConfig'") — they do not echo
  // guest-submitted content, so this is safe to log. Capped defensively.
  const rawMessage = ((errBody && errBody.error && errBody.error.message) || '').slice(0, 300);
  console.error(`generate-study-deck: Gemini call failed — http=${response.status} googleStatus=${googleStatus} message=${rawMessage}`);

  if (response.status === 429) {
    return message.includes('quota') ? 'GEMINI_QUOTA_EXCEEDED' : 'GEMINI_RATE_LIMIT';
  }
  if (response.status === 404) return 'MODEL_UNAVAILABLE';
  if (response.status >= 500) return 'GEMINI_SERVICE_UNAVAILABLE';
  if (response.status === 400 || response.status === 403) {
    // Our own server-side key/config is the likely cause, not the guest's input.
    return 'SERVER_CONFIGURATION_ERROR';
  }
  return 'UNKNOWN_ERROR';
}
