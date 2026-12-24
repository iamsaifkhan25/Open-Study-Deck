/* Guest vs bring-your-own-key access: public config, Turnstile, quota meter
   and the guest error vocabulary. */
import { normalizeGuestModelId, formatGuestModelNote } from '../shared/gemini-models.js';
import { State, STORAGE } from './state.js';
import { showToast } from './toast.js';
import { safeStorage } from './dom.js';
import { openApiKeyDialog } from './api-key.js';

const $id = (id) => document.getElementById(id);
const changeListeners = new Set();
let explicitGuest = false;
// true while an outage, not the visitor, has put the studio in BYOK mode.
let switchedAutomatically = false;

export function onAccessModeChange(fn) {
  changeListeners.add(fn);
}

function storeMode() {
  safeStorage()?.setItem(STORAGE.accessMode, State.accessMode);
}

function setGuestMessage(text, isError = false) {
  const el = $id('guest-status-message');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', !!text && isError);
}

export function initAccessMode() {
  const stored = safeStorage()?.getItem(STORAGE.accessMode);
  State.accessMode = stored === 'byok' ? 'byok' : 'guest';
  // Only announce an automatic switch to people who chose guest themselves.
  explicitGuest = stored === 'guest';

  const guest = $id('access-mode-guest');
  const byok = $id('access-mode-byok');
  if (guest) guest.checked = State.accessMode === 'guest';
  if (byok) byok.checked = State.accessMode === 'byok';

  [guest, byok].forEach((radio) => {
    radio?.addEventListener('change', () => {
      if (!radio.checked) return;
      State.accessMode = radio.value === 'byok' ? 'byok' : 'guest';
      explicitGuest = State.accessMode === 'guest';
      switchedAutomatically = false;
      storeMode();
      syncAccessModeUI();
    });
  });

  $id('guest-config-retry-btn')?.addEventListener('click', fetchPublicConfig);
  $id('use-guest-btn')?.addEventListener('click', () => setAccessMode('guest'));
  $id('use-own-key-btn')?.addEventListener('click', () => {
    setAccessMode('byok');
    if (!State.apiKey) openApiKeyDialog();
  });

  syncAccessModeUI();
  fetchPublicConfig();
}

export function setAccessMode(mode) {
  const radio = $id(mode === 'byok' ? 'access-mode-byok' : 'access-mode-guest');
  if (!radio || radio.disabled) return false;
  radio.checked = true;
  State.accessMode = mode;
  switchedAutomatically = false;
  storeMode();
  syncAccessModeUI();
  return true;
}

export async function fetchPublicConfig() {
  const quota = $id('guest-quota-text');
  if (quota) quota.textContent = 'Checking guest availability…';
  const retry = $id('guest-config-retry-btn');
  if (retry) retry.hidden = true;
  State.guestConfigUnavailable = false;

  try {
    const res = await fetch('/api/public-config');
    if (!res.ok) throw new Error('public-config request failed');
    const data = await res.json();
    if (!data || typeof data !== 'object') throw new Error('malformed public-config response');
    State.guestConfig = {
      guestModeEnabled: !!data.guestModeEnabled,
      turnstileSiteKey: data.turnstileSiteKey || null,
      guestDailyLimit: Number(data.guestDailyLimit) > 0 ? Number(data.guestDailyLimit) : 5,
      guestModel: normalizeGuestModelId(data.guestModel)
    };
    if (typeof data.guestRemaining === 'number') {
      State.guestUsageRemaining = data.guestRemaining;
      State.guestLimitCode = data.guestLimitCode || null;
      State.guestResetsAt = data.guestResetsAt || null;
    }
  } catch (err) {
    // The config endpoint could not be reached or parsed — NOT the same as
    // the owner disabling guest access, so it is reported differently.
    State.guestConfig = { guestModeEnabled: false, turnstileSiteKey: null, guestDailyLimit: 5, guestModel: null };
    State.guestConfigUnavailable = true;
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
      console.info('[Open Study Deck] /api/public-config could not be reached. Plain `npm run dev` mocks this route already; for full Cloudflare Pages Functions parity use `npm run dev:cf`. See docs/CLOUDFLARE_GUEST_AI_SETUP.md.');
    }
  }

  State.guestConfigLoaded = true;
  // Guest access is back: undo the switch the outage caused.
  if (switchedAutomatically && !guestAvailability().unavailable) {
    switchedAutomatically = false;
    State.accessMode = 'guest';
    $id('access-mode-guest').checked = true;
  }
  syncAccessModeUI();
}

function guestAvailability() {
  const explicitlyDisabled = State.guestConfigLoaded && !State.guestConfigUnavailable && !State.guestConfig.guestModeEnabled;
  const configUnavailable = State.guestConfigLoaded
    && (State.guestConfigUnavailable || (State.guestConfig.guestModeEnabled && !State.guestConfig.turnstileSiteKey));
  return { explicitlyDisabled, configUnavailable, unavailable: explicitlyDisabled || configUnavailable };
}

function syncQuota() {
  const meter = $id('guest-quota-meter');
  const count = $id('guest-quota-count');
  const limit = State.guestConfig.guestDailyLimit;
  const remaining = State.guestUsageRemaining;
  if (!meter || !count) return;
  if (remaining === null || !State.guestConfig.guestModeEnabled) {
    meter.hidden = true;
    count.textContent = '';
    return;
  }
  const pct = Math.max(0, Math.min(100, (remaining / limit) * 100));
  meter.hidden = false;
  meter.querySelector('.meter-bar').style.setProperty('--value', `${pct}%`);
  meter.classList.toggle('is-low', remaining > 0 && remaining <= Math.ceil(limit / 5));
  meter.classList.toggle('is-empty', remaining === 0);
  meter.setAttribute('role', 'meter');
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', String(limit));
  meter.setAttribute('aria-valuenow', String(remaining));
  meter.setAttribute('aria-label', 'Guest generations left today');
  count.textContent = `${remaining}/${limit}`;
}

export function syncAccessModeUI() {
  const isGuest = State.accessMode === 'guest';
  const { explicitlyDisabled, configUnavailable, unavailable } = guestAvailability();

  const guestRadio = $id('access-mode-guest');
  const byokRadio = $id('access-mode-byok');
  if (guestRadio) {
    guestRadio.disabled = unavailable;
    guestRadio.closest('.access-mode-pill')?.classList.toggle('is-disabled', unavailable);
  }

  if (unavailable && isGuest) {
    State.accessMode = 'byok';
    // Not stored: the next visit should start with guest access again.
    switchedAutomatically = true;
    if (byokRadio) byokRadio.checked = true;
    if (guestRadio) guestRadio.checked = false;
    if (explicitGuest) showToast(
      explicitlyDisabled
        ? 'Guest access is turned off on this site, so your own API key will be used.'
        : 'Guest access is unavailable right now, so your own API key will be used.',
      'info'
    );
    return syncAccessModeUI();
  }

  const title = $id('access-mode-title');
  if (title) title.textContent = isGuest ? 'Free generations' : 'Your Gemini key';
  const desc = $id('access-mode-bar-desc');
  if (desc) {
    desc.textContent = isGuest
      ? 'Free, with no account or setup. Limited per day to keep the service running.'
      : 'Uses your own Gemini key, sent straight from this browser to Google.';
  }

  const retry = $id('guest-config-retry-btn');
  if (retry) retry.hidden = !configUnavailable;

  const guestPanel = $id('guest-panel');
  const byokPanel = $id('byok-panel');
  if (guestPanel) guestPanel.hidden = !isGuest;
  if (byokPanel) byokPanel.hidden = isGuest;

  const useGuest = $id('use-guest-btn');
  if (useGuest) useGuest.hidden = !State.guestConfigLoaded || unavailable;
  const useOwnKey = $id('use-own-key-btn');
  if (useOwnKey) useOwnKey.hidden = State.guestUsageRemaining !== 0;
  const headerKey = $id('api-modal-trigger');
  if (headerKey) headerKey.hidden = isGuest;

  // Guest generations use a server-controlled model.
  const model = $id('model-selector');
  if (model) model.disabled = isGuest;
  const note = $id('model-selector-guest-note');
  if (note) {
    note.textContent = formatGuestModelNote(State.guestConfig.guestModel);
    note.hidden = !isGuest;
  }

  changeListeners.forEach((fn) => fn(State.accessMode));

  if (!isGuest) {
    setGuestMessage('');
    return;
  }

  const quota = $id('guest-quota-text');
  if (!State.guestConfigLoaded) {
    if (quota) quota.textContent = 'Checking guest availability…';
    return;
  }
  if (explicitlyDisabled || configUnavailable) {
    // Unreachable in practice (we switched to BYOK above) but kept as a guard.
    const container = $id('turnstile-container');
    if (container) container.innerHTML = '';
    return;
  }

  const remaining = State.guestUsageRemaining;
  if (quota) {
    quota.textContent = remaining === null
      ? `Up to ${State.guestConfig.guestDailyLimit} free generations today`
      : remaining === 0
        ? 'No free generations left today'
        : `${remaining} free ${remaining === 1 ? 'generation' : 'generations'} left today`;
  }
  if (remaining === 0 && State.guestLimitCode) {
    setGuestMessage(guestErrorToUserMessage(State.guestLimitCode, { resetsAt: State.guestResetsAt }));
  }
  syncQuota();
  renderTurnstileWidget();
}

// --- Turnstile ---------------------------------------------------------------
let turnstileScriptPromise = null;
// Cloudflare's 'flexible' widget never gets narrower than this.
const TURNSTILE_FLEXIBLE_MIN_WIDTH = 300;

/** The full-width widget where it fits, the compact one on small screens. */
function turnstileSize() {
  // Measured on the access block: the container itself is hidden while empty.
  const available = $id('access-mode-bar')?.offsetWidth || 0;
  return available > 0 && available < TURNSTILE_FLEXIBLE_MIN_WIDTH ? 'compact' : 'flexible';
}

function loadTurnstileScript() {
  if (window.turnstile) return Promise.resolve();
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      turnstileScriptPromise = null;
      reject(new Error('Failed to load Turnstile'));
    };
    document.body.appendChild(script);
  });
  return turnstileScriptPromise;
}

async function renderTurnstileWidget() {
  const container = $id('turnstile-container');
  if (!container || State.turnstileWidgetId !== null || !State.guestConfig.turnstileSiteKey) return;
  try {
    await loadTurnstileScript();
    if (!window.turnstile || State.turnstileWidgetId !== null) return;
    const size = turnstileSize();
    container.dataset.size = size; // lets the CSS make room for the full-size widget
    State.turnstileWidgetId = window.turnstile.render(container, {
      sitekey: State.guestConfig.turnstileSiteKey,
      theme: document.body.classList.contains('dark-mode') ? 'dark' : 'light',
      size,
      callback: (token) => {
        State.turnstileToken = token;
        if (State.guestUsageRemaining !== 0) setGuestMessage('');
      },
      'expired-callback': () => { State.turnstileToken = null; },
      'error-callback': () => {
        State.turnstileToken = null;
        setGuestMessage('The verification check could not load. Refresh the page or use your own key.', true);
      }
    });
  } catch (err) {
    setGuestMessage('The verification check could not load. Refresh the page or use your own key.', true);
  }
}

export function resetTurnstileWidget() {
  State.turnstileToken = null;
  if (window.turnstile && State.turnstileWidgetId !== null) {
    try {
      window.turnstile.reset(State.turnstileWidgetId);
    } catch (err) {
      // Non-fatal — a reload re-renders the widget.
    }
  }
}

export { setGuestMessage };

// --- Guest error vocabulary ------------------------------------------------
export function mapGuestErrorToFailureCategory(code) {
  const map = {
    TURNSTILE_REQUIRED: 'invalid_input',
    TURNSTILE_FAILED: 'invalid_input',
    GUEST_DAILY_LIMIT_REACHED: 'quota',
    GUEST_NETWORK_LIMIT_REACHED: 'quota',
    GUEST_SITE_LIMIT_REACHED: 'quota',
    GUEST_COUNTER_UNAVAILABLE: 'service_unavailable',
    INVALID_INPUT: 'invalid_input',
    INPUT_TOO_LARGE: 'invalid_input',
    UNSUPPORTED_FILE_TYPE: 'invalid_input',
    MODEL_UNAVAILABLE: 'model_unavailable',
    GEMINI_RATE_LIMIT: 'rate_limit',
    GEMINI_QUOTA_EXCEEDED: 'quota',
    GEMINI_SAFETY_BLOCK: 'safety_block',
    GEMINI_SERVICE_UNAVAILABLE: 'service_unavailable',
    SERVER_CONFIGURATION_ERROR: 'service_unavailable',
    GUEST_MODE_DISABLED: 'service_unavailable',
    RESPONSE_TOO_LONG: 'response_too_long',
    RESPONSE_INCOMPLETE: 'invalid_response',
    RESPONSE_INVALID_FORMAT: 'invalid_response',
    RESPONSE_EMPTY: 'invalid_response'
  };
  return map[code] || 'unknown';
}

const LIMIT_CODES = ['GUEST_DAILY_LIMIT_REACHED', 'GUEST_NETWORK_LIMIT_REACHED', 'GUEST_SITE_LIMIT_REACHED'];
export const isGuestLimitCode = (code) => LIMIT_CODES.includes(code);

function resetSentence(resetsAt) {
  const reset = resetsAt ? new Date(resetsAt) : null;
  const when = reset && !Number.isNaN(reset.getTime())
    ? `at ${reset.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : 'within a day';
  return `More arrive ${when}. Your saved decks still work.`;
}

export function guestErrorToUserMessage(code, extra = {}) {
  switch (code) {
    case 'GUEST_MODE_DISABLED':
      return 'Guest access isn’t available right now. You can switch to your own API key instead.';
    case 'TURNSTILE_REQUIRED':
      return 'Please complete the verification check, then try again.';
    case 'TURNSTILE_FAILED':
      return 'Verification failed. Please retry the check.';
    case 'GUEST_DAILY_LIMIT_REACHED':
      return `You’ve used today’s free generations. ${resetSentence(extra.resetsAt)}`;
    case 'GUEST_NETWORK_LIMIT_REACHED':
      return `Your network has used today’s free generations. ${resetSentence(extra.resetsAt)}`;
    case 'GUEST_SITE_LIMIT_REACHED':
      return `Everyone’s free generations for today are used up. ${resetSentence(extra.resetsAt)}`;
    case 'GUEST_COUNTER_UNAVAILABLE':
      return 'Free generations are temporarily unavailable. Please try again later.';
    case 'INVALID_INPUT':
      return 'Your request could not be processed. Check your input and try again.';
    case 'INPUT_TOO_LARGE':
      return 'That image is too large for guest access. Try a smaller image or use your own key.';
    case 'UNSUPPORTED_FILE_TYPE':
      return 'That image type isn’t supported for guest access.';
    case 'MODEL_UNAVAILABLE':
      return 'The guest AI model is temporarily unavailable. Please try again shortly.';
    case 'GEMINI_RATE_LIMIT':
      return 'Too many requests right now. Wait a moment and try again.';
    case 'GEMINI_QUOTA_EXCEEDED':
      return 'The guest service has reached its usage quota. Try again later or use your own key.';
    case 'GEMINI_SAFETY_BLOCK':
      return 'The AI declined to process this content.';
    case 'GEMINI_SERVICE_UNAVAILABLE':
      return 'Google’s AI service is temporarily unavailable. Your material was not saved by Open Study Deck.';
    case 'SERVER_CONFIGURATION_ERROR':
      return 'Guest access is temporarily misconfigured. Please use your own Gemini key.';
    case 'RESPONSE_TOO_LONG':
      return 'The deck was too large to finish reliably. Try a shorter source, Summary mode, or split the material into smaller parts.';
    case 'RESPONSE_INCOMPLETE':
    case 'RESPONSE_INVALID_FORMAT':
      return 'The AI returned an incomplete deck. Please try again — for very long sources, use a shorter section.';
    case 'RESPONSE_EMPTY':
      return 'Google’s AI service didn’t return usable study content. Try again with clearer source material.';
    default:
      return 'Something went wrong. Please try again.';
  }
}
