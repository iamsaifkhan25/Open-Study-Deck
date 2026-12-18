/* Site light/dark theme. One storage key for every page
   ('openstudydeck_theme_mode': 'light' | 'dark' | 'system'), migrating the
   old subpage key ('theme') on first read. */
import { toggleThemeWithReveal } from '../shared/theme-reveal.js';
import { safeStorage } from './dom.js';

export const THEME_STORAGE_KEY = 'openstudydeck_theme_mode';
const LEGACY_KEY = 'theme';

const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

export function getThemePreference() {
  const store = safeStorage();
  if (!store) return 'system';
  let value = store.getItem(THEME_STORAGE_KEY);
  if (!value) {
    const legacy = store.getItem(LEGACY_KEY);
    if (legacy === 'dark' || legacy === 'light') {
      value = legacy;
      store.setItem(THEME_STORAGE_KEY, legacy);
    }
    store.removeItem(LEGACY_KEY);
  }
  return value === 'dark' || value === 'light' ? value : 'system';
}

function resolve(pref) {
  if (pref === 'dark') return true;
  if (pref === 'light') return false;
  return !!(media && media.matches);
}

function syncThemeColor(isDark) {
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    meta.setAttribute('content', isDark ? '#09090b' : '#fafafa');
  });
}

function applyDark(isDark) {
  document.body.classList.toggle('dark-mode', isDark);
  syncThemeColor(isDark);
  const toggle = document.getElementById('theme-toggle-btn');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(isDark));
    toggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  }
}

function syncRadios(pref) {
  document.querySelectorAll('input[name="appearance"]').forEach((radio) => {
    radio.checked = radio.value === pref;
  });
}

export function setThemePreference(pref, { trigger = null, animate = true } = {}) {
  const store = safeStorage();
  if (store) {
    if (pref === 'system') store.removeItem(THEME_STORAGE_KEY);
    else store.setItem(THEME_STORAGE_KEY, pref);
  }
  syncRadios(pref);
  const isDark = resolve(pref);
  if (document.body.classList.contains('dark-mode') === isDark) return;
  if (animate) {
    toggleThemeWithReveal({ trigger: trigger || document.getElementById('theme-toggle-btn') || document.body, apply: applyDark });
  } else {
    applyDark(isDark);
  }
}

export function initTheme() {
  const pref = getThemePreference();
  applyDark(resolve(pref));
  syncRadios(pref);

  const toggle = document.getElementById('theme-toggle-btn');
  if (toggle) {
    toggle.addEventListener('click', () => {
      const next = document.body.classList.contains('dark-mode') ? 'light' : 'dark';
      setThemePreference(next, { trigger: toggle });
    });
  }

  document.querySelectorAll('input[name="appearance"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (radio.checked) setThemePreference(radio.value, { trigger: radio.closest('label') });
    });
  });

  if (media) {
    media.addEventListener('change', () => {
      if (getThemePreference() === 'system') applyDark(media.matches);
    });
  }
}

export function toggleTheme() {
  const toggle = document.getElementById('theme-toggle-btn');
  setThemePreference(document.body.classList.contains('dark-mode') ? 'light' : 'dark', { trigger: toggle });
}
