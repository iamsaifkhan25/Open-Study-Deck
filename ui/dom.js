/* Small DOM helpers shared by the UI modules. */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function escapeHtml(unsafe) {
  if (unsafe === null || unsafe === undefined) return '';
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function icon(name, extraClass = '') {
  return `<svg class="icon ${extraClass}" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text, fileName, type = 'text/plain') {
  downloadBlob(new Blob([text], { type: `${type};charset=utf-8` }), fileName);
}

export const isMac = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');

export const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Runs `update` inside a view transition when supported and motion is allowed. */
export function withViewTransition(update) {
  if (document.startViewTransition && !prefersReducedMotion()) {
    return document.startViewTransition(update);
  }
  update();
  return null;
}

export function safeStorage(kind = 'local') {
  try {
    const store = kind === 'session' ? window.sessionStorage : window.localStorage;
    const probe = '__osd_probe__';
    store.setItem(probe, '1');
    store.removeItem(probe);
    return store;
  } catch (err) {
    return null;
  }
}

export function readJson(key, fallback) {
  const store = safeStorage();
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

export function writeJson(key, value) {
  const store = safeStorage();
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    return false;
  }
}
