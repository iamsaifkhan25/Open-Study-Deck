/* Shared application state and storage keys. */
import { DEFAULT_BYOK_MODEL } from '../shared/gemini-models.js';

export const STORAGE = Object.freeze({
  apiKey: 'openstudydeck_api_key',
  accessMode: 'openstudydeck_access_mode',
  history: 'openstudydeck_history',
  cardTheme: 'openstudydeck_pref_theme',
  context: 'openstudydeck_pref_context',
  generations: 'openstudydeck_generation_count',
  supportNudged: 'openstudydeck_support_nudged'
});

export const CARD_THEMES = Object.freeze(['aura-mesh', 'cyber-midnight', 'sunset-glow', 'minimal-grid']);

export const State = {
  apiKey: '',
  rememberKey: false,
  activeTab: 'image', // 'image' | 'text'
  uploadedImageBase64: null,
  uploadedImageMimeType: null,
  uploadedImageFileName: null,
  selectedMode: 'summary',
  selectedTheme: 'aura-mesh',
  selectedModel: DEFAULT_BYOK_MODEL, // BYOK only — the guest model is chosen by the server
  focusSubjectContext: '',
  isGenerating: false,
  history: [],
  activeDeckId: null,

  accessMode: 'guest', // 'guest' | 'byok'
  guestConfig: { guestModeEnabled: false, turnstileSiteKey: null, guestDailyLimit: 5, guestModel: null },
  guestConfigLoaded: false,
  // true only when /api/public-config itself could not be reached/parsed —
  // distinct from the owner explicitly setting guestModeEnabled:false.
  guestConfigUnavailable: false,
  guestUsageRemaining: null,
  guestLimitCode: null, // which daily limit is used up, as a server error code
  guestResetsAt: null,
  turnstileWidgetId: null,
  turnstileToken: null
};

export function activeDeck() {
  return State.history.find((d) => d.id === State.activeDeckId) || null;
}
