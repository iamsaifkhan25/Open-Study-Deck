/* ==========================================================================
   GEMINI MODEL CONFIGURATION
   Single source of truth for:
     - the BYOK model catalog shown in the "Gemini Model" selector, its
       default, and migration of previously saved selector preferences;
     - validation of the server-only guest model setting
       (GEMINI_GUEST_MODEL), which the browser can never choose;
     - the per-model thinking level both request builders send.

   The BYOK catalog is deliberately curated. It is never populated from the
   list of models Google returns for a key.

   Model facts below were checked against Google's documentation on
   2026-12-09 (https://aistudio.google.com/docs/thinking,
   https://aistudio.google.com/docs/deprecations). Re-check them when
   changing the catalog: availability, defaults and pricing can change.
   ========================================================================== */

export const MODEL_PREFERENCE_STORAGE_KEY = 'openstudydeck_pref_model';

export const BYOK_MODEL_CATALOG = Object.freeze([
  Object.freeze({ id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite — economical' }),
  Object.freeze({ id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash — more capable' }),
  Object.freeze({ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen — newer generation' })
]);

export const DEFAULT_BYOK_MODEL = 'gemini-3.5-flash-lite';

// Saved selector values from earlier versions of the app, mapped to the
// catalog entry that replaces them.
export const LEGACY_BYOK_MODEL_MIGRATIONS = Object.freeze({
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-1.5-flash': 'gemini-3.5-flash-lite',
  'gemini-2.5-pro': 'gemini-3.8-flash',
  'gemini-3.5-flash': 'gemini-3.8-flash'
});

export function isSupportedByokModel(id) {
  return typeof id === 'string' && BYOK_MODEL_CATALOG.some(entry => entry.id === id);
}

// Returns a catalog model ID for any input: supported values are kept,
// known legacy values are migrated, and anything else (missing, unknown,
// malformed, non-string) becomes the default.
export function normalizeByokModelPreference(raw) {
  if (typeof raw !== 'string') return DEFAULT_BYOK_MODEL;
  const value = raw.trim();
  if (isSupportedByokModel(value)) return value;
  if (Object.prototype.hasOwnProperty.call(LEGACY_BYOK_MODEL_MIGRATIONS, value)) {
    return LEGACY_BYOK_MODEL_MIGRATIONS[value];
  }
  return DEFAULT_BYOK_MODEL;
}

// Reads the saved BYOK model preference, normalizes it, and writes the
// normalized value back when it differs from what was stored. Touches only
// MODEL_PREFERENCE_STORAGE_KEY. Storage errors (private mode, quota, a
// missing storage object) never break loading.
export function loadByokModelPreference(storage) {
  let stored = null;
  try {
    stored = storage ? storage.getItem(MODEL_PREFERENCE_STORAGE_KEY) : null;
  } catch (err) {
    stored = null;
  }
  const normalized = normalizeByokModelPreference(stored);
  if (stored !== normalized) {
    try {
      if (storage) storage.setItem(MODEL_PREFERENCE_STORAGE_KEY, normalized);
    } catch (err) {
      // Not fatal: the in-memory selection is still valid for this visit.
    }
  }
  return normalized;
}

// Normalizes and persists a new BYOK selection. Returns the value that was
// actually stored, so callers can keep State and the selector in sync.
export function saveByokModelPreference(storage, raw) {
  const normalized = normalizeByokModelPreference(raw);
  try {
    if (storage) storage.setItem(MODEL_PREFERENCE_STORAGE_KEY, normalized);
  } catch (err) {
    // Not fatal — see loadByokModelPreference.
  }
  return normalized;
}

/* ==========================================================================
   GUEST MODEL (server-only GEMINI_GUEST_MODEL)
   The owner must set an explicit model ID. There is no default, no "latest"
   alias substitution, no model discovery and no cross-model fallback.
   ========================================================================== */

// A plain model ID: lowercase letters, digits, dots, hyphens and
// underscores, starting with a letter. Rejects slashes, "models/" prefixes,
// query strings, whitespace inside the value and anything else that could
// change the request URL.
const GUEST_MODEL_ID_PATTERN = /^[a-z][a-z0-9._-]{0,127}$/;

// Returns the trimmed model ID, or null when the value is missing or
// malformed.
export function normalizeGuestModelId(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!GUEST_MODEL_ID_PATTERN.test(value)) return null;
  return value;
}

/* ==========================================================================
   THINKING LEVELS
   generateContent accepts generationConfig.thinkingConfig.thinkingLevel
   (REST) / config.thinkingConfig.thinkingLevel (@google/genai), with
   ThinkingLevel enum values "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | "XHIGH".
   Per Google's thinking documentation, "minimal" is supported on
   gemini-3.5-flash-lite only; gemini-3.8-flash and gemini-4-hydrogen reject
   it. Models not listed here get no thinkingConfig, so the model's own
   default applies (sending an unsupported level would cause an error).
   ========================================================================== */

export const THINKING_LEVEL_BY_MODEL = Object.freeze({
  'gemini-3.5-flash-lite': 'MINIMAL',
  'gemini-3.8-flash': 'LOW',
  'gemini-4-hydrogen': 'LOW'
});

export function getThinkingConfigForModel(model) {
  if (typeof model !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(THINKING_LEVEL_BY_MODEL, model)) return null;
  return { thinkingLevel: THINKING_LEVEL_BY_MODEL[model] };
}

/* ==========================================================================
   GUEST MODEL HINT
   Text for the existing "#model-selector-guest-note" hint. It names the
   model the server is configured to request, which is not proof of the
   exact model version Google served.
   ========================================================================== */

export function formatGuestModelNote(guestModel) {
  const model = normalizeGuestModelId(guestModel);
  if (!model) {
    return 'Guest model information is unavailable right now. Guest generations use the model configured on this site\'s server.';
  }
  return `Guest model: ${model} (the model this site's server is configured to request). Your own-key model choice is kept for BYOK.`;
}
