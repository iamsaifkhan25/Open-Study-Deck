/* ==========================================================================
   ANALYTICS (Google Analytics 4 with Basic Consent Mode)
   Single shared module loaded on every page. It owns the only Google tag
   initializer (`loadGoogleAnalytics`) and the "Analytics Preferences"
   controls opened from the footer link. No banner is shown automatically.

   Whether gtag.js loads on page load:
   - A saved Decline: never. Decline always takes precedence.
   - A saved Allow: yes.
   - No saved choice: only where the deployment was built with
     VITE_ANALYTICS_LOAD_WITHOUT_CONSENT=true (exactly "true"). Without that
     explicit setting, Analytics stays off — no request, no cookies, no
     events — until the visitor allows it in Analytics Preferences.

   Advertising features, Google Signals and ad personalization stay off.
   Only an allow-listed set of aggregate events with short identifier
   values (study mode, input type, failure category…) can be sent, so study
   content, generated decks, API keys and personal data never reach the
   analytics payload. The page URL is reported without query or fragment.

   This module must never throw in a way that breaks the page, even if
   localStorage is unavailable or Analytics is blocked by an extension.
   ========================================================================== */

const CONSENT_KEY = 'openstudydeck_analytics_consent';
const CONSENT_VERSION_KEY = 'openstudydeck_analytics_consent_version';
const CURRENT_CONSENT_VERSION = '1';
const GA_MEASUREMENT_ID = 'G-LTBKKM734X';
const GA_DISABLE_KEY = `ga-disable-${GA_MEASUREMENT_ID}`;

// Only an explicit "true" enables loading without a prior choice.
export function isLoadWithoutConsentEnabled(value) {
  return value === 'true';
}

function readLoadWithoutConsentSetting() {
  try {
    return isLoadWithoutConsentEnabled(import.meta.env.VITE_ANALYTICS_LOAD_WITHOUT_CONSENT);
  } catch (err) {
    return false; // Not built by Vite (e.g. tests) — stay off.
  }
}

// Decline > Allow > deployment setting.
export function shouldLoadAnalytics(storedConsent, loadWithoutConsent) {
  if (storedConsent === 'denied') return false;
  if (storedConsent === 'granted') return true;
  return loadWithoutConsent === true;
}

// The existing aggregate events and the parameters each may carry.
const ALLOWED_EVENT_NAMES = new Set([
  'study_mode_selected',
  'theme_selected',
  'input_mode_selected',
  'generation_started',
  'generation_succeeded',
  'generation_failed',
  'guest_quota_exhausted',
  'deck_exported',
  'review_started',
  'review_completed',
  'review_abandoned'
]);
const ALLOWED_PARAM_KEYS = new Set([
  'study_mode',
  'theme_name',
  'input_type',
  'access_mode',
  'failure_category',
  'export_type',
  'delivery',
  'review_scope',
  'deck_size',
  'score_band',
  'progress_band'
]);
const SAFE_PARAM_VALUE = /^[a-z0-9_-]{1,40}$/;

// Returns { name, params } with only allow-listed keys whose values are
// short identifiers, or null for an event that is not allow-listed.
export function sanitizeAnalyticsEvent(eventName, params) {
  if (!ALLOWED_EVENT_NAMES.has(eventName)) return null;
  const clean = {};
  if (params && typeof params === 'object') {
    for (const [key, value] of Object.entries(params)) {
      if (ALLOWED_PARAM_KEYS.has(key) && typeof value === 'string' && SAFE_PARAM_VALUE.test(value)) {
        clean[key] = value;
      }
    }
  }
  return { name: eventName, params: clean };
}

let loadWithoutConsent = readLoadWithoutConsentSetting();
let initialized = false;
let gaLoaded = false;
let panelEl = null;
let lastFocusedBeforePanel = null;

function safeLocalStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    return null;
  }
}

function safeLocalStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    // Storage unavailable (private mode, quota, disabled) — the choice just won't persist.
  }
}

function getStoredConsent() {
  const version = safeLocalStorageGet(CONSENT_VERSION_KEY);
  if (version !== CURRENT_CONSENT_VERSION) return null;
  const value = safeLocalStorageGet(CONSENT_KEY);
  return value === 'granted' || value === 'denied' ? value : null;
}

function storeConsent(value) {
  safeLocalStorageSet(CONSENT_KEY, value);
  safeLocalStorageSet(CONSENT_VERSION_KEY, CURRENT_CONSENT_VERSION);
}

function analyticsPermitted() {
  return shouldLoadAnalytics(getStoredConsent(), loadWithoutConsent);
}

function removeAnalyticsCookies() {
  try {
    const names = document.cookie
      .split(';')
      .map((c) => c.trim().split('=')[0])
      .filter((name) => name === '_ga' || name.startsWith('_ga_') || name === '_gid' || name === '_gat');

    names.forEach((name) => {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=.${location.hostname}`;
    });
  } catch (err) {
    // Best-effort cleanup only — must never block the rest of the app.
  }
}

function pageLocationWithoutQuery() {
  try {
    return `${location.origin}${location.pathname}`;
  } catch (err) {
    return undefined;
  }
}

// The one Google tag initializer. Loads gtag.js at most once per page, for
// ordinary page-view and aggregate event measurement only.
export function loadGoogleAnalytics() {
  if (gaLoaded) return;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  gaLoaded = true;

  try {
    window[GA_DISABLE_KEY] = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'granted'
    });
    window.gtag('js', new Date());
    const config = {
      anonymize_ip: true,
      allow_google_signals: false,
      allow_ad_personalization_signals: false
    };
    const pageLocation = pageLocationWithoutQuery();
    if (pageLocation) config.page_location = pageLocation;
    window.gtag('config', GA_MEASUREMENT_ID, config);

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
    script.onerror = () => {
      // Blocked by an extension or network — the app must keep working.
    };
    document.head.appendChild(script);
  } catch (err) {
    // Analytics must never break the app.
  }
}

// Sends an allow-listed aggregate event only while Analytics is permitted
// and loaded. Safe to call at any time — otherwise it does nothing.
export function trackAnalyticsEvent(eventName, params = {}) {
  try {
    if (!gaLoaded || !analyticsPermitted()) return;
    if (typeof window === 'undefined' || typeof window.gtag !== 'function') return;
    const event = sanitizeAnalyticsEvent(eventName, params);
    if (!event) return;
    window.gtag('event', event.name, event.params);
  } catch (err) {
    // Never let analytics reporting throw into caller code.
  }
}

export function grantAnalyticsConsent() {
  storeConsent('granted');
  try {
    if (gaLoaded) {
      window[GA_DISABLE_KEY] = false;
      if (typeof window.gtag === 'function') window.gtag('consent', 'update', { analytics_storage: 'granted' });
    }
  } catch (err) { /* ignore */ }
  loadGoogleAnalytics();
  hidePanel();
}

export function denyAnalyticsConsent() {
  storeConsent('denied');
  try {
    if (typeof window !== 'undefined') {
      // Stops an already-loaded tag (direct loading) from sending more hits.
      window[GA_DISABLE_KEY] = true;
      if (gaLoaded && typeof window.gtag === 'function') {
        window.gtag('consent', 'update', { analytics_storage: 'denied' });
      }
    }
  } catch (err) { /* ignore */ }
  removeAnalyticsCookies();
  hidePanel();
}

function statusText() {
  const consent = getStoredConsent();
  if (consent === 'granted') return 'Analytics is on because you allowed it.';
  if (consent === 'denied') return 'Analytics is off because you declined it.';
  return loadWithoutConsent
    ? 'Analytics is on for this site. You can turn it off here.'
    : 'Analytics is off. It stays off unless you allow it.';
}

function buildPanel() {
  const panel = document.createElement('div');
  panel.className = 'analytics-consent-banner';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Analytics preferences');

  const text = document.createElement('p');
  text.className = 'analytics-consent-text';
  text.appendChild(document.createTextNode(
    'Open Study Deck can use Google Analytics to understand aggregate feature usage and improve the product. ' +
    'Study content, generated decks, API keys and personal data are never sent as analytics data. '
  ));
  const link = document.createElement('a');
  link.href = 'privacy';
  link.className = 'analytics-consent-link';
  link.textContent = 'Read the Privacy Policy';
  text.appendChild(link);
  text.appendChild(document.createTextNode('.'));

  const status = document.createElement('p');
  status.className = 'analytics-consent-text analytics-consent-status';
  status.setAttribute('data-analytics-status', '');
  status.textContent = statusText();

  const actions = document.createElement('div');
  actions.className = 'analytics-consent-actions';

  const declineBtn = document.createElement('button');
  declineBtn.type = 'button';
  declineBtn.className = 'btn btn-secondary analytics-consent-btn';
  declineBtn.textContent = 'Decline';
  declineBtn.addEventListener('click', denyAnalyticsConsent);

  const allowBtn = document.createElement('button');
  allowBtn.type = 'button';
  allowBtn.className = 'btn btn-primary analytics-consent-btn';
  allowBtn.textContent = 'Allow Analytics';
  allowBtn.addEventListener('click', grantAnalyticsConsent);

  actions.appendChild(declineBtn);
  actions.appendChild(allowBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'analytics-consent-close';
  closeBtn.setAttribute('aria-label', 'Close analytics preferences');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', hidePanel);

  panel.appendChild(text);
  panel.appendChild(status);
  panel.appendChild(actions);
  panel.appendChild(closeBtn);

  return panel;
}

function hidePanel() {
  if (panelEl) {
    panelEl.remove();
    panelEl = null;
    if (lastFocusedBeforePanel && typeof lastFocusedBeforePanel.focus === 'function') {
      lastFocusedBeforePanel.focus();
    }
    lastFocusedBeforePanel = null;
  }
}

function showPanel() {
  if (panelEl || typeof document === 'undefined' || !document.body) return;
  lastFocusedBeforePanel = document.activeElement;
  panelEl = buildPanel();
  document.body.appendChild(panelEl);
  const firstButton = panelEl.querySelector('.analytics-consent-actions button');
  if (firstButton) firstButton.focus();
}

// Opens the Analytics Preferences controls, regardless of any prior
// decision, so visitors can change their mind at any time.
export function reopenAnalyticsPreferences() {
  showPanel();
}

// `options.loadWithoutConsent` overrides the build setting (used by tests).
export function initializeAnalyticsConsent(options = {}) {
  if (initialized) return;
  initialized = true;
  if (typeof options.loadWithoutConsent === 'boolean') {
    loadWithoutConsent = options.loadWithoutConsent;
  }

  try {
    if (analyticsPermitted()) loadGoogleAnalytics();
  } catch (err) {
    // Analytics must never break the page.
  }

  // Any element with [data-analytics-preferences-trigger] opens (or, if
  // already open, closes) the preferences controls.
  document.addEventListener('click', (e) => {
    const trigger = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('[data-analytics-preferences-trigger]')
      : null;
    if (trigger) {
      e.preventDefault();
      if (panelEl) hidePanel();
      else reopenAnalyticsPreferences();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panelEl) hidePanel();
  });
}

if (typeof document !== 'undefined') initializeAnalyticsConsent();
