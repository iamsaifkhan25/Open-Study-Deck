/* Bring-your-own Gemini key: one dialog, status shown in header, studio
   and settings. Session storage by default; local storage only on opt-in. */
import { validateApiKeyFormat } from '../shared/api-key-validation.js';
import { State, STORAGE } from './state.js';
import { showToast } from './toast.js';
import { closeDialog, openDialog } from './dialogs.js';
import { icon, safeStorage } from './dom.js';

const $id = (id) => document.getElementById(id);
const listeners = new Set();

export function onApiKeyChange(fn) {
  listeners.add(fn);
}

export function loadApiKey() {
  const local = safeStorage('local');
  const session = safeStorage('session');
  const persisted = local && local.getItem(STORAGE.apiKey);
  if (persisted) {
    State.apiKey = persisted;
    State.rememberKey = true;
  } else {
    State.apiKey = (session && session.getItem(STORAGE.apiKey)) || '';
    State.rememberKey = false;
  }
}

function setStatusPill(pill, hasKey) {
  if (!pill) return;
  const dot = pill.querySelector('.status-dot');
  const text = pill.querySelector('.status-text');
  // Format validation only — this does not confirm the key is active with Google.
  if (dot) dot.className = `status-dot ${hasKey ? 'is-ok' : 'is-missing'}`;
  if (text) text.textContent = hasKey ? 'Key saved' : 'No key saved';
}

export function syncApiKeyUI() {
  const hasKey = !!State.apiKey;
  const input = $id('api-key-input-modal');
  const remember = $id('remember-key-checkbox-modal');
  const warning = $id('api-key-remember-warning-modal');

  if (input) input.value = State.apiKey;
  if (remember) remember.checked = State.rememberKey;
  if (warning) warning.hidden = !State.rememberKey;

  const note = hasKey
    ? (State.rememberKey
      ? 'Remembered on this device until you remove it.'
      : 'Saved for this browser session only.')
    : '';
  document.querySelectorAll('.api-key-storage-note-class').forEach((n) => { n.textContent = note; });

  setStatusPill($id('api-status'), hasKey);
  setStatusPill($id('api-status-modal'), hasKey);

  const headerDot = $id('header-key-dot');
  if (headerDot) headerDot.className = `status-dot ${hasKey ? 'is-ok' : ''}`;
  const headerState = $id('header-key-state');
  if (headerState) headerState.textContent = hasKey ? 'Saved' : 'Not set';

  const byokDot = $id('byok-key-dot');
  if (byokDot) byokDot.className = `status-dot ${hasKey ? 'is-ok' : 'is-missing'}`;
  const byokText = $id('byok-key-text');
  if (byokText) byokText.textContent = hasKey ? 'Your Gemini key is saved' : 'No key saved yet';

  listeners.forEach((fn) => fn(hasKey));
}

export function saveApiKey(rawValue, remember) {
  const result = validateApiKeyFormat(rawValue);
  if (!result.valid) {
    showToast(result.reason, 'warning');
    $id('api-key-input-modal')?.focus();
    return false;
  }
  State.apiKey = result.value;
  State.rememberKey = !!remember;
  const local = safeStorage('local');
  const session = safeStorage('session');
  if (State.rememberKey) {
    local?.setItem(STORAGE.apiKey, State.apiKey);
    session?.removeItem(STORAGE.apiKey);
  } else {
    session?.setItem(STORAGE.apiKey, State.apiKey);
    local?.removeItem(STORAGE.apiKey);
  }
  syncApiKeyUI();
  showToast(State.rememberKey ? 'Key saved and remembered on this device.' : 'Key saved for this session.', 'success');
  closeDialog('api-modal');
  return true;
}

export function clearApiKey() {
  const had = !!State.apiKey;
  State.apiKey = '';
  State.rememberKey = false;
  safeStorage('local')?.removeItem(STORAGE.apiKey);
  safeStorage('session')?.removeItem(STORAGE.apiKey);
  syncApiKeyUI();
  if (had) showToast('API key removed from this browser.', 'info');
  closeDialog('api-modal');
}

export function openApiKeyDialog() {
  openDialog('api-modal');
  setTimeout(() => $id('api-key-input-modal')?.focus(), 30);
}

export function initApiKey() {
  loadApiKey();
  syncApiKeyUI();

  $id('api-modal-trigger')?.addEventListener('click', openApiKeyDialog);

  document.querySelectorAll('.btn-save-key-class').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $id(btn.dataset.sourceInput);
      const remember = $id(btn.dataset.rememberCheckbox);
      saveApiKey(input ? input.value : '', remember ? remember.checked : false);
    });
  });

  document.querySelectorAll('.btn-clear-key-class').forEach((btn) => btn.addEventListener('click', clearApiKey));

  document.querySelectorAll('.toggle-key-visibility-class').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $id(btn.dataset.targetInput);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide key' : 'Show key');
      btn.innerHTML = icon(show ? 'eye-off' : 'eye');
    });
  });

  const remember = $id('remember-key-checkbox-modal');
  remember?.addEventListener('change', () => {
    const warning = $id('api-key-remember-warning-modal');
    if (warning) warning.hidden = !remember.checked;
  });

  $id('api-key-input-modal')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveApiKey(e.target.value, remember ? remember.checked : false);
    }
  });

  // Re-sync the form with saved state whenever the dialog opens.
  $id('api-modal')?.addEventListener('dialog:open', () => {
    syncApiKeyUI();
    const input = $id('api-key-input-modal');
    if (input) input.type = 'password';
  });
}
