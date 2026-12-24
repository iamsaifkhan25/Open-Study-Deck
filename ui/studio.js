/* Studio inputs: source tabs, image upload (click, drop anywhere, paste),
   text input, study mode and options. */
import {
  MAX_TEXT_INPUT_LENGTH,
  MAX_SUBJECT_CONTEXT_LENGTH,
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_GUEST_IMAGE_BYTES
} from '../shared/study-config.js';
import {
  BYOK_MODEL_CATALOG,
  loadByokModelPreference,
  saveByokModelPreference
} from '../shared/gemini-models.js';
import { trackAnalyticsEvent } from '../analytics-consent.js';
import { State, STORAGE } from './state.js';
import { showToast } from './toast.js';
import { safeStorage } from './dom.js';

const $id = (id) => document.getElementById(id);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_DIMENSION = 2400;

const listeners = { input: new Set() };
export function onInputChange(fn) {
  listeners.input.add(fn);
}
function emitInputChange() {
  listeners.input.forEach((fn) => fn());
}

export function hasInput() {
  return State.activeTab === 'image' ? !!State.uploadedImageBase64 : !!$id('text-input-field')?.value.trim();
}

// --- Tabs -------------------------------------------------------------------
export function switchInputTab(tab, { focus = false, track = true } = {}) {
  State.activeTab = tab === 'text' ? 'text' : 'image';
  const tabs = [$id('tab-image'), $id('tab-text')];
  tabs.forEach((el) => {
    const selected = el.id === `tab-${State.activeTab}`;
    el.setAttribute('aria-selected', String(selected));
    el.tabIndex = selected ? 0 : -1;
    if (selected && focus) el.focus();
  });
  $id('image-workplace').hidden = State.activeTab !== 'image';
  $id('text-workplace').hidden = State.activeTab !== 'text';
  if (track) trackAnalyticsEvent('input_mode_selected', { input_type: State.activeTab });
  emitInputChange();
}

// --- Images -------------------------------------------------------------------
function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Downscales very large photos so they stay under the guest limit and upload faster. */
async function maybeCompress(file) {
  if (typeof createImageBitmap !== 'function') return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (err) {
    return file;
  }
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
  const needsWork = scale < 1 || file.size > MAX_GUEST_IMAGE_BYTES * 0.9;
  if (!needsWork) {
    bitmap.close?.();
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  if (!blob || blob.size >= file.size) return file;
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}

export async function processUploadedFile(file) {
  if (!file) return;
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.type)) {
    showToast('That file type isn’t supported. Use a PNG, JPEG or WebP image.', 'error');
    return;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    showToast('That image is larger than 10 MB. Try a smaller photo or a screenshot.', 'error');
    return;
  }
  try {
    const prepared = await maybeCompress(file);
    const dataUrl = await readAsDataUrl(prepared);
    State.uploadedImageMimeType = prepared.type;
    State.uploadedImageFileName = file.name || 'pasted-image';
    State.uploadedImageBase64 = String(dataUrl).split(',')[1];

    $id('preview-image').src = dataUrl;
    $id('preview-filename').textContent = State.uploadedImageFileName;
    $id('drop-zone-preview').hidden = false;
    if (State.activeTab !== 'image') switchInputTab('image', { track: false });
    emitInputChange();
  } catch (err) {
    showToast('That image couldn’t be read. Please try another file.', 'error');
    clearUploadedImage();
  }
}

export function clearUploadedImage() {
  State.uploadedImageBase64 = null;
  State.uploadedImageMimeType = null;
  State.uploadedImageFileName = null;
  $id('file-input').value = '';
  $id('drop-zone-preview').hidden = true;
  $id('preview-image').removeAttribute('src');
  $id('preview-filename').textContent = '';
  emitInputChange();
}

function firstImageFile(list) {
  return Array.from(list || []).find((f) => f && f.type && f.type.startsWith('image/')) || null;
}

function initImageInput() {
  const dropZone = $id('drop-zone');
  const fileInput = $id('file-input');

  const pick = () => fileInput.click();
  dropZone.addEventListener('click', (e) => {
    if (e.target.closest('#btn-remove-file')) return;
    if (!$id('drop-zone-preview').hidden) return;
    pick();
  });
  dropZone.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === dropZone) {
      e.preventDefault();
      pick();
    }
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = ''; // so picking the same file again still counts as a change
    processUploadedFile(file);
  });

  $id('btn-remove-file').addEventListener('click', (e) => {
    e.stopPropagation();
    clearUploadedImage();
    dropZone.focus();
  });

  // Drop anywhere on the page.
  let dragDepth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth += 1;
    document.body.classList.add('is-dragging-file');
    dropZone.classList.add('drag-over');
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) {
      document.body.classList.remove('is-dragging-file');
      dropZone.classList.remove('drag-over');
    }
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('is-dragging-file');
    dropZone.classList.remove('drag-over');
    const file = firstImageFile(e.dataTransfer.files);
    if (file) {
      processUploadedFile(file);
      document.getElementById('studio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      showToast('Drop an image file (PNG, JPEG or WebP).', 'warning');
    }
  });

  // Paste an image from the clipboard. Word and Excel put a picture next to
  // copied text, so text pasted into a field stays text.
  document.addEventListener('paste', (e) => {
    const inField = e.target instanceof Element && e.target.closest('input, textarea');
    if (inField && e.clipboardData?.getData('text/plain')) return;
    const file = firstImageFile(Array.from(e.clipboardData?.items || [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile()));
    if (!file) return;
    e.preventDefault();
    processUploadedFile(file);
    showToast('Image pasted from clipboard.', 'success', 2000);
  });
}

// --- Text -----------------------------------------------------------------------
export function updateCharCounter() {
  const field = $id('text-input-field');
  const counter = $id('char-counter');
  const len = field.value.length;
  const guest = State.accessMode === 'guest';
  counter.textContent = guest
    ? `${len.toLocaleString()} / ${MAX_TEXT_INPUT_LENGTH.toLocaleString()}`
    : `${len.toLocaleString()} characters`;
  counter.classList.toggle('is-over', guest && len > MAX_TEXT_INPUT_LENGTH);
  $id('btn-clear-text').hidden = len === 0;
}

function initTextInput() {
  const field = $id('text-input-field');
  field.addEventListener('input', () => {
    updateCharCounter();
    emitInputChange();
  });
  $id('btn-clear-text').addEventListener('click', () => {
    field.value = '';
    updateCharCounter();
    emitInputChange();
    field.focus();
  });
}

// --- Mode & options ---------------------------------------------------------------
export function setStudyMode(mode) {
  const radio = document.querySelector(`input[name="study-mode"][value="${mode}"]`);
  if (!radio) return;
  radio.checked = true;
  State.selectedMode = mode;
}

function updateOptionsSummary() {
  const summary = $id('options-summary');
  if (!summary) return;
  const parts = [];
  if (State.accessMode === 'byok') {
    const entry = BYOK_MODEL_CATALOG.find((m) => m.id === State.selectedModel);
    if (entry) parts.push(entry.label.split(' — ')[0]);
  }
  if (State.focusSubjectContext) parts.push(State.focusSubjectContext);
  summary.textContent = parts.length ? parts.join(' · ') : 'Optional';
}

export function syncSelectedModel(raw) {
  State.selectedModel = saveByokModelPreference(safeStorage(), raw);
  const sel = $id('model-selector');
  if (sel && sel.value !== State.selectedModel) sel.value = State.selectedModel;
  updateOptionsSummary();
  return State.selectedModel;
}

function initModeAndOptions() {
  const checked = document.querySelector('input[name="study-mode"]:checked');
  State.selectedMode = checked ? checked.value : 'summary';
  document.querySelectorAll('input[name="study-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      State.selectedMode = radio.value;
      trackAnalyticsEvent('study_mode_selected', { study_mode: radio.value });
    });
  });

  const model = $id('model-selector');
  State.selectedModel = loadByokModelPreference(safeStorage());
  model.value = State.selectedModel;
  model.addEventListener('change', () => syncSelectedModel(model.value));

  const context = $id('system-context-input');
  context.maxLength = MAX_SUBJECT_CONTEXT_LENGTH;
  State.focusSubjectContext = safeStorage()?.getItem(STORAGE.context) || '';
  context.value = State.focusSubjectContext;
  context.addEventListener('input', () => {
    State.focusSubjectContext = context.value.trim();
    safeStorage()?.setItem(STORAGE.context, State.focusSubjectContext);
    updateOptionsSummary();
  });
  updateOptionsSummary();
}

function initTabs() {
  const tabs = [$id('tab-image'), $id('tab-text')];
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => switchInputTab(tab.id === 'tab-text' ? 'text' : 'image'));
    tab.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const next = State.activeTab === 'image' ? 'text' : 'image';
      const target = e.key === 'Home' ? 'image' : e.key === 'End' ? 'text' : next;
      switchInputTab(target, { focus: true });
    });
  });
}

export function initStudio() {
  initTabs();
  initImageInput();
  initTextInput();
  initModeAndOptions();
  switchInputTab('image', { track: false });
  updateCharCounter();
}

export { updateOptionsSummary };
