/* ==========================================================================
   OPEN STUDY DECK — APPLICATION CONTROLLER
   Wires the UI modules in ui/ together and owns deck generation,
   the canvas, exports, the library and study mode.
   ========================================================================== */

import {
  MAX_TEXT_INPUT_LENGTH,
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_GUEST_IMAGE_BYTES,
  getModeLabel,
  RESPONSE_ISSUE
} from './shared/study-config.js';
import { generateByokDeck } from './shared/byok-generation.js';
import { parsePartialJson } from './shared/partial-json.js';
import { readSseStream } from './shared/sse.js';
import { mapByokErrorToFailure } from './shared/byok-error-mapping.js';
import { renameDeck, duplicateDeck, buildLibraryExport, parseLibraryImport, mergeLibraries, restoreDecks, safeTimestamp, newDeckId } from './shared/library-utils.js';
import { initializeAnalyticsConsent, trackAnalyticsEvent } from './analytics-consent.js';
import { initRazorpayDonationFlow } from './shared/razorpay-donations.js';

import { State, STORAGE, CARD_THEMES, activeDeck } from './ui/state.js';
import { $, $$, readJson, writeJson, safeStorage, downloadText, withViewTransition, isMac } from './ui/dom.js';
import { showToast } from './ui/toast.js';
import { initDialogs, openDialog, closeDialog } from './ui/dialogs.js';
import { initMenus } from './ui/menus.js';
import { initTheme, toggleTheme } from './ui/theme.js';
import { initNav, scrollToSection } from './ui/nav.js';
import { initCommandPalette } from './ui/command-palette.js';
import { initApiKey, openApiKeyDialog } from './ui/api-key.js';
import {
  initAccessMode, syncAccessModeUI, setAccessMode, onAccessModeChange, resetTurnstileWidget,
  setGuestMessage, guestErrorToUserMessage, isGuestLimitCode, mapGuestErrorToFailureCategory
} from './ui/access-mode.js';
import {
  initStudio, switchInputTab, setStudyMode, syncSelectedModel, updateCharCounter,
  updateOptionsSummary
} from './ui/studio.js';
import { renderDeckHtml, bindFlashcardFlips } from './ui/deck-render.js';
import { exportPng, copyImage, canCopyImage, exportMarkdown, exportAnki, canShare, shareDeck } from './ui/exporters.js';
import { createLibraryView } from './ui/library.js';
import { createReview, forgetReviewProgress } from './ui/review.js';

const $id = (id) => document.getElementById(id);
const TRUNCATE_HEIGHT = 460;

let library;
let review;

/* --------------------------------------------------------------------------
   History persistence
   -------------------------------------------------------------------------- */
function loadHistory() {
  const raw = readJson(STORAGE.history, []);
  State.history = Array.isArray(raw)
    ? raw.filter((d) => d && d.id && d.data).map((d) => ({ ...d, timestamp: safeTimestamp(d.timestamp) }))
    : [];
}

function saveHistory() {
  if (!writeJson(STORAGE.history, State.history)) {
    showToast('Your browser storage is full, so this change couldn’t be saved. Export or delete some decks.', 'error', 7000);
  }
  library?.render();
}

/* --------------------------------------------------------------------------
   Canvas
   -------------------------------------------------------------------------- */
function applyCardTheme(themeName, { track = false } = {}) {
  const theme = CARD_THEMES.includes(themeName) ? themeName : 'aura-mesh';
  State.selectedTheme = theme;
  safeStorage()?.setItem(STORAGE.cardTheme, theme);
  $$('.card-canvas:not(.hero-canvas)').forEach((canvas) => {
    canvas.classList.remove(...CARD_THEMES.map((t) => `theme-${t}`));
    canvas.classList.add(`theme-${theme}`);
  });
  $$('.theme-option').forEach((btn) => btn.setAttribute('aria-checked', String(btn.dataset.theme === theme)));
  if (track) trackAnalyticsEvent('theme_selected', { theme_name: theme });
}

function setCanvasState(stateName) {
  $id('card-empty-state').hidden = stateName !== 'empty';
  $id('card-loading-state').hidden = stateName !== 'loading';
  $id('card-content-wrapper').hidden = stateName !== 'content';
  $id('study-card').setAttribute('aria-busy', String(stateName === 'loading'));
}

function setDeckActionsEnabled(deck) {
  const enabled = !!deck;
  $id('export-menu-trigger').disabled = !enabled;
  $id('expand-fullscreen-btn').disabled = !enabled;
  $id('review-btn').disabled = !(deck && deck.mode === 'flashcards');
  const anki = $('[data-export="anki"]');
  if (anki) anki.disabled = !(deck && deck.mode === 'flashcards');
}

function setEmptyState() {
  State.activeDeckId = null;
  setCanvasState('empty');
  $id('deck-title-display').textContent = 'Untitled deck';
  $id('deck-mode-badge').hidden = true;
  $id('study-card').classList.remove('is-truncated');
  setDeckActionsEnabled(null);
  library?.setActive(null);
}

function setDeckHeader(title, mode) {
  $id('deck-title-display').textContent = title;
  const badge = $id('deck-mode-badge');
  badge.hidden = false;
  badge.dataset.mode = mode;
  badge.textContent = { summary: 'Summary', eli5: 'ELI5', notes: 'Outline', flashcards: 'Flashcards' }[mode] || 'Deck';
  $id('study-card').dataset.mode = mode;
}

function loadDeck(deckId) {
  const deck = State.history.find((d) => d.id === deckId);
  if (!deck) {
    setEmptyState();
    return;
  }
  State.activeDeckId = deckId;
  setDeckHeader(deck.title, deck.mode);

  const card = $id('study-card');
  const wrapper = $id('card-content-wrapper');
  try {
    wrapper.innerHTML = renderDeckHtml(deck);
  } catch (err) {
    console.error('Deck render failed', err);
    showToast('This deck couldn’t be displayed. It may be damaged.', 'error');
    setEmptyState();
    return;
  }
  setCanvasState('content');
  setDeckActionsEnabled(deck);
  library?.setActive(deckId);

  card.classList.remove('is-truncated');
  if (wrapper.scrollHeight > TRUNCATE_HEIGHT) card.classList.add('is-truncated');
}

/* --------------------------------------------------------------------------
   Generation
   -------------------------------------------------------------------------- */
let stepTimers = [];
function setGenerationLoadingState(active) {
  State.isGenerating = active;
  const btn = $id('generate-btn');
  btn.disabled = active;
  btn.setAttribute('aria-busy', String(active));
  btn.querySelector('.btn-generate-label').textContent = active ? 'Generating…' : 'Generate deck';
  btn.querySelector('.icon-sparkles').classList.toggle('spinning', active);

  stepTimers.forEach(clearTimeout);
  stepTimers = [];
  const steps = $$('#gen-steps li');

  if (active) {
    setCanvasState('loading');
    setDeckActionsEnabled(null);
    const setStep = (i) => steps.forEach((li, j) => {
      li.classList.toggle('is-done', j < i);
      li.classList.toggle('is-active', j === i);
    });
    setStep(0);
    stepTimers.push(setTimeout(() => setStep(1), 1400));
    stepTimers.push(setTimeout(() => setStep(2), 4200));
    if (window.matchMedia('(max-width: 1023px)').matches) {
      $id('studio-output').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } else {
    steps.forEach((li) => li.classList.remove('is-active', 'is-done'));
  }
}

/**
 * Draws the deck while the model is still writing it. Text pieces are
 * collected and, at most once per frame, parsed with the partial-JSON
 * reader and rendered with the normal deck renderer. The preview is never
 * saved: the finished, validated deck replaces it.
 */
function createStreamPreview(mode) {
  const card = $id('study-card');
  const wrapper = $id('card-content-wrapper');
  let text = '';
  let frame = 0;
  let started = false;

  function paint() {
    frame = 0;
    const partial = parsePartialJson(text);
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) return;
    if (!started) {
      started = true;
      stepTimers.forEach(clearTimeout);
      stepTimers = [];
      card.classList.remove('is-truncated');
      card.classList.add('is-streaming');
      setCanvasState('content');
      card.setAttribute('aria-busy', 'true');
      $id('generate-btn').querySelector('.btn-generate-label').textContent = 'Writing…';
    }
    setDeckHeader(partial.title || 'Writing…', mode);
    wrapper.innerHTML = renderDeckHtml({
      mode,
      title: typeof partial.title === 'string' ? partial.title : '',
      subtitle: typeof partial.subtitle === 'string' ? partial.subtitle : '',
      data: partial
    });
  }

  return {
    push(piece) {
      text += piece;
      if (!frame) frame = requestAnimationFrame(paint);
    },
    /** The server is retrying with a shorter prompt: start over. */
    reset() {
      text = '';
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (started) {
        started = false;
        card.classList.remove('is-streaming');
        setCanvasState('loading');
        $id('generate-btn').querySelector('.btn-generate-label').textContent = 'Shortening…';
      }
    },
    stop() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      card.classList.remove('is-streaming');
    },
    get started() { return started; }
  };
}

function gatherGenerationInput() {
  if (State.activeTab === 'image') {
    if (!State.uploadedImageBase64) {
      showToast('Add an image of your notes or textbook first.', 'warning');
      $id('drop-zone').focus();
      return null;
    }
    return {
      inputType: 'image',
      sourceContext: State.uploadedImageFileName || 'image',
      imageBase64: State.uploadedImageBase64,
      imageMimeType: State.uploadedImageMimeType
    };
  }
  const field = $id('text-input-field');
  const text = field.value.trim();
  if (!text) {
    showToast('Paste some notes or textbook text first.', 'warning');
    field.focus();
    return null;
  }
  return {
    inputType: 'text',
    sourceContext: text.length > 30 ? `${text.substring(0, 27)}…` : text,
    text
  };
}

function finishGeneration(parsedData, input, mode, accessMode, delivery = 'batch') {
  const deck = {
    id: newDeckId(),
    title: parsedData.title || 'Untitled study deck',
    subtitle: parsedData.subtitle || `Source: ${input.sourceContext}`,
    mode,
    data: parsedData,
    sourceType: input.inputType,
    accessMode,
    timestamp: Date.now()
  };
  State.history.unshift(deck);
  saveHistory();
  withViewTransition(() => loadDeck(deck.id));
  showToast(
    deck.mode === 'flashcards' ? 'Deck ready — press Study to review your flashcards.' : 'Deck ready and saved to your library.',
    'success'
  );
  trackAnalyticsEvent('generation_succeeded', { access_mode: accessMode, study_mode: mode, input_type: input.inputType, delivery });
  maybeNudgeSupport();
}

function restoreAfterFailure() {
  if (State.activeDeckId) loadDeck(State.activeDeckId);
  else setEmptyState();
}

function handleGenerateDeck() {
  if (State.isGenerating) return;
  const checked = $('input[name="study-mode"]:checked');
  State.selectedMode = checked ? checked.value : 'summary';
  if (State.accessMode === 'guest') handleGuestGeneration();
  else handleByokGeneration();
}

function mapResponseIssueToByokMessage(issue, completion) {
  const tooLong = {
    message: 'The deck was too large to finish reliably. Try a shorter source, Summary mode, or split the material into smaller parts.',
    failureCategory: 'response_too_long'
  };
  const invalidResponse = {
    message: 'The AI returned an incomplete deck. Please try again — for very long sources, use a shorter section.',
    failureCategory: 'invalid_response'
  };
  switch (issue) {
    case RESPONSE_ISSUE.SAFETY_BLOCK:
      return { message: 'The AI declined to process this content.', failureCategory: 'safety_block' };
    case RESPONSE_ISSUE.EMPTY:
      return { message: 'Google’s AI service didn’t return usable study content. Try again with clearer source material.', failureCategory: 'invalid_response' };
    case RESPONSE_ISSUE.MAX_TOKENS_NO_TEXT:
      return tooLong;
    case RESPONSE_ISSUE.TRUNCATED_JSON:
      return completion === 'max_tokens' ? tooLong : invalidResponse;
    case RESPONSE_ISSUE.INVALID_STRUCTURE:
    case RESPONSE_ISSUE.MALFORMED_JSON:
      return invalidResponse;
    default:
      return { message: 'Something went wrong. Please try again.', failureCategory: 'unknown' };
  }
}

// BYOK: browser -> Google Gemini directly.
async function handleByokGeneration() {
  if (!State.apiKey) {
    showToast('Add your Gemini API key to generate with your own quota.', 'info', 5000);
    openApiKeyDialog();
    return;
  }
  const input = gatherGenerationInput();
  if (!input) return;
  // Fixed for this run: the picker can change while the deck is being written.
  const mode = State.selectedMode;

  const payloadObject = input.inputType === 'image'
    ? { inlineData: { data: input.imageBase64, mimeType: input.imageMimeType } }
    : input.text;
  const sourceLength = input.inputType === 'text' ? input.text.length : 0;

  trackAnalyticsEvent('generation_started', { access_mode: 'byok', study_mode: mode, input_type: input.inputType });
  setGenerationLoadingState(true);
  const model = syncSelectedModel(State.selectedModel);

  const preview = createStreamPreview(mode);
  try {
    // Bundled from npm and loaded only when needed.
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey: State.apiKey });
    const result = await generateByokDeck({
      ai,
      model,
      payloadObject,
      mode,
      subjectContext: State.focusSubjectContext,
      sourceLength,
      onDelta: preview.push,
      onReset: preview.reset
    });
    const delivery = preview.started ? 'stream' : 'batch';
    preview.stop();
    setGenerationLoadingState(false);
    finishGeneration(result.data, input, mode, 'byok', delivery);
  } catch (err) {
    preview.stop();
    const mapped = err && err.responseIssue
      ? mapResponseIssueToByokMessage(err.responseIssue, err.completion)
      : mapByokErrorToFailure(err);
    // Safe diagnostic only — never the key, the raw Google error body, or content.
    console.error(`BYOK Gemini API error — category=${mapped.failureCategory} status=${err && typeof err.status === 'number' ? err.status : 'n/a'}`);
    showToast(mapped.message, 'error', 7000);
    trackAnalyticsEvent('generation_failed', { access_mode: 'byok', failure_category: mapped.failureCategory });
    setGenerationLoadingState(false);
    restoreAfterFailure();
  }
}

// Reads the guest SSE reply. Resolves to { data, usage } from "done", or
// { error } from "error". A stream that ends with neither (the connection
// dropped) throws, which the caller reports as a network error.
async function readGuestStream(body, preview) {
  let result = null;
  await readSseStream(body, ({ event, data }) => {
    let parsed;
    try { parsed = JSON.parse(data); } catch { return; }
    if (event === 'delta' && parsed && typeof parsed.text === 'string') preview.push(parsed.text);
    else if (event === 'reset') preview.reset();
    else if (event === 'done' || event === 'error') result = parsed;
  });
  if (!result) throw new Error('guest stream ended early');
  return result;
}

// Guest: browser -> Open Study Deck Cloudflare Function -> Google Gemini.
async function handleGuestGeneration() {
  if (!State.guestConfigLoaded) {
    showToast('Still checking guest availability — try again in a moment.', 'info');
    return;
  }
  if (!State.guestConfig.guestModeEnabled || !State.guestConfig.turnstileSiteKey) {
    // Authoritative guard: fail closed even if the UI hasn't switched yet.
    showToast(State.guestConfigUnavailable
      ? 'Guest access is unavailable right now. You can use your own Gemini key or try again later.'
      : 'Guest access is turned off on this site. You can use your own Gemini key.', 'error', 6000);
    return;
  }

  const input = gatherGenerationInput();
  if (!input) return;
  // Fixed for this run: the picker can change while the deck is being written.
  const mode = State.selectedMode;

  if (input.inputType === 'text' && input.text.length > MAX_TEXT_INPUT_LENGTH) {
    showToast(`Guest text is limited to ${MAX_TEXT_INPUT_LENGTH.toLocaleString()} characters. Shorten it or use your own key.`, 'warning');
    return;
  }
  if (input.inputType === 'image') {
    if (!ALLOWED_IMAGE_MIME_TYPES.includes(input.imageMimeType)) {
      showToast('That image type isn’t supported for guest access. Use JPEG, PNG or WebP.', 'warning');
      return;
    }
    if (Math.floor((input.imageBase64.length * 3) / 4) > MAX_GUEST_IMAGE_BYTES) {
      showToast('That image is too large for guest access. Try a smaller image or use your own key.', 'warning');
      return;
    }
  }

  if (!State.turnstileToken) {
    setGuestMessage('Complete the verification check above, then generate.', true);
    showToast('Please complete the verification check first.', 'warning');
    $id('turnstile-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const requestBody = {
    mode,
    inputType: input.inputType,
    subjectContext: State.focusSubjectContext,
    turnstileToken: State.turnstileToken
  };
  if (input.inputType === 'image') requestBody.image = { data: input.imageBase64, mimeType: input.imageMimeType };
  else requestBody.text = input.text;

  trackAnalyticsEvent('generation_started', { access_mode: 'guest', study_mode: mode, input_type: input.inputType });
  setGenerationLoadingState(true);

  const preview = createStreamPreview(mode);
  try {
    const res = await fetch('/api/generate-study-deck', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify(requestBody)
    });
    const streamed = res.ok && res.body && (res.headers.get('Content-Type') || '').includes('text/event-stream');
    const payload = streamed
      ? await readGuestStream(res.body, preview)
      : await res.json().catch(() => null);
    preview.stop();

    if (!res.ok || !payload || !payload.data) {
      const code = (payload && payload.error && payload.error.code) || 'UNKNOWN_ERROR';
      const message = guestErrorToUserMessage(code, (payload && payload.error) || {});
      trackAnalyticsEvent('generation_failed', { access_mode: 'guest', failure_category: mapGuestErrorToFailureCategory(code) });
      setGenerationLoadingState(false);

      const limitReached = isGuestLimitCode(code);
      if (limitReached) {
        State.guestUsageRemaining = 0;
        State.guestLimitCode = code;
        State.guestResetsAt = payload.error.resetsAt || null;
        trackAnalyticsEvent('guest_quota_exhausted', {});
        showToast(message, 'info', 9000, State.history.length
          ? { action: { label: 'View saved decks', onClick: () => scrollToSection('library') } }
          : {});
      } else {
        showToast(message, 'error', 7000);
      }
      setGuestMessage(message, !limitReached);
      syncAccessModeUI();
      restoreAfterFailure();
      return;
    }

    if (payload.usage && typeof payload.usage.remaining === 'number') {
      State.guestUsageRemaining = payload.usage.remaining;
      State.guestLimitCode = null;
      State.guestResetsAt = payload.usage.resetsAt || null;
    }
    setGuestMessage('');
    syncAccessModeUI();
    setGenerationLoadingState(false);
    finishGeneration(payload.data, input, mode, 'guest', preview.started ? 'stream' : 'batch');
  } catch (err) {
    preview.stop();
    showToast('Network error while contacting the guest service. Check your connection and try again.', 'error', 6000);
    trackAnalyticsEvent('generation_failed', { access_mode: 'guest', failure_category: 'network' });
    setGenerationLoadingState(false);
    restoreAfterFailure();
  } finally {
    resetTurnstileWidget();
  }
}

/* --------------------------------------------------------------------------
   Exports & full-screen view
   -------------------------------------------------------------------------- */
async function runExport(kind, canvasEl = $id('card-canvas')) {
  const deck = activeDeck();
  if (!deck) {
    showToast('Generate or open a deck first.', 'warning');
    return;
  }
  const track = (type) => trackAnalyticsEvent('deck_exported', { export_type: type, study_mode: deck.mode });
  try {
    if (kind === 'png') {
      showToast('Preparing a high-resolution PNG…', 'info', 2000);
      await exportPng(canvasEl, deck);
      showToast('PNG downloaded.', 'success');
      track('png');
    } else if (kind === 'copy-image') {
      await copyImage(canvasEl);
      showToast('Image copied to your clipboard.', 'success');
      track('copy_image');
    } else if (kind === 'markdown') {
      exportMarkdown(deck);
      showToast('Markdown downloaded.', 'success');
      track('markdown');
    } else if (kind === 'anki') {
      if (exportAnki(deck)) {
        showToast('Anki CSV downloaded. In Anki, choose File → Import.', 'success', 6000);
        track('anki_csv');
      } else {
        showToast('Anki export works with Flashcards decks.', 'info');
      }
    } else if (kind === 'share') {
      await shareDeck(canvasEl, deck);
      track('share');
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    console.error('Export failed', err && err.message);
    showToast(kind === 'copy-image' ? 'Your browser blocked copying the image. Try Download PNG instead.' : 'Export failed. Please try again.', 'error');
  }
}

function openFullscreenView() {
  const deck = activeDeck();
  if (!deck) return;
  const container = $id('fullscreen-canvas-container');
  container.innerHTML = '';
  const clone = $id('card-canvas').cloneNode(true);
  clone.id = 'fullscreen-card-canvas';
  clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  clone.querySelector('.study-card')?.classList.remove('is-truncated');
  clone.querySelector('.study-card-expand-overlay')?.remove();
  bindFlashcardFlips(clone);
  container.appendChild(clone);
  $id('fullscreen-title').textContent = deck.title;
  $id('fullscreen-review').hidden = deck.mode !== 'flashcards';
  openDialog('fullscreen-modal');
}

/* --------------------------------------------------------------------------
   Library actions
   -------------------------------------------------------------------------- */
function openDeckFromLibrary(id) {
  // The canvas belongs to the deck being written until it is finished.
  if (State.isGenerating) {
    showToast('Your new deck is still being written. Open this one when it’s done.', 'info');
    return;
  }
  withViewTransition(() => loadDeck(id));
  scrollToSection('studio');
}

/** Forgets the open deck, leaving the canvas alone while a new one is written. */
function closeActiveDeck() {
  if (State.isGenerating) State.activeDeckId = null;
  else setEmptyState();
}

function startReview(id = State.activeDeckId) {
  const deck = State.history.find((d) => d.id === id);
  if (!deck || deck.mode !== 'flashcards') {
    showToast('Study mode works with Flashcards decks.', 'info');
    return;
  }
  if (!review.start(deck)) showToast('This deck has no flashcards to study.', 'warning');
}

function renameInline(id) {
  const deck = State.history.find((d) => d.id === id);
  const card = $(`.library-card[data-id="${CSS.escape(id)}"]`);
  const title = card && card.querySelector('.library-card-title');
  if (!deck || !title) return;

  const input = document.createElement('input');
  input.className = 'input';
  input.value = deck.title;
  input.maxLength = 160;
  input.setAttribute('aria-label', 'Deck name');
  const openBtn = card.querySelector('.library-card-open');
  openBtn.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const commit = (save) => {
    if (done) return;
    done = true;
    if (save && input.value.trim() && input.value.trim() !== deck.title) {
      State.history = renameDeck(State.history, id, input.value);
      saveHistory();
      if (State.activeDeckId === id && !State.isGenerating) loadDeck(id);
      showToast('Deck renamed.', 'success', 2000);
    } else {
      library.render();
    }
    $(`.library-card[data-id="${CSS.escape(id)}"] [data-menu-for]`)?.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit(true);
    if (e.key === 'Escape') {
      e.preventDefault();
      commit(false);
    }
  });
  input.addEventListener('blur', () => commit(true));
}

function deleteDeck(id) {
  const index = State.history.findIndex((d) => d.id === id);
  if (index === -1) return;
  const [removed] = State.history.splice(index, 1);
  saveHistory();
  if (State.activeDeckId === id) closeActiveDeck();
  const toast = showToast(`Deleted “${removed.title}”.`, 'info', 6000, {
    action: {
      label: 'Undo',
      onClick: () => {
        State.history.splice(Math.min(index, State.history.length), 0, removed);
        saveHistory();
        showToast('Deck restored.', 'success', 2000);
      }
    }
  });
  // Review progress is dropped only once Undo is gone. Pointing at the toast
  // keeps it open, so check the toast itself rather than a fixed delay.
  const forgetWhenFinal = () => {
    if (toast.isConnected) setTimeout(forgetWhenFinal, 1000);
    else if (!State.history.some((d) => d.id === id)) forgetReviewProgress(id);
  };
  setTimeout(forgetWhenFinal, 1000);
}

function clearAllDecks() {
  if (!State.history.length) return;
  const backup = State.history;
  State.history = [];
  saveHistory();
  closeActiveDeck();
  showToast(`Cleared ${backup.length} ${backup.length === 1 ? 'deck' : 'decks'}.`, 'info', 8000, {
    action: {
      label: 'Undo',
      onClick: () => {
        // Keep decks made or imported since the library was cleared.
        State.history = restoreDecks(State.history, backup);
        saveHistory();
        showToast('Library restored.', 'success', 2000);
      }
    }
  });
}

function exportLibrary() {
  if (!State.history.length) {
    showToast('Your library is empty — nothing to back up yet.', 'info');
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  downloadText(JSON.stringify(buildLibraryExport(State.history), null, 2), `OpenStudyDeck-library-${stamp}.json`, 'application/json');
  showToast(`Backed up ${State.history.length} ${State.history.length === 1 ? 'deck' : 'decks'}.`, 'success');
}

async function importLibrary(file) {
  if (file.size > 20 * 1024 * 1024) {
    showToast('That file is too large to be a library backup.', 'error');
    return;
  }
  try {
    const { decks, skipped } = parseLibraryImport(await file.text());
    const { decks: merged, added } = mergeLibraries(State.history, decks);
    State.history = merged;
    saveHistory();
    const extra = skipped ? ` ${skipped} damaged ${skipped === 1 ? 'entry was' : 'entries were'} skipped.` : '';
    showToast(added ? `Imported ${added} ${added === 1 ? 'deck' : 'decks'}.${extra}` : `No new decks to import.${extra}`, added ? 'success' : 'info', 5000);
  } catch (err) {
    showToast(err.message || 'That file couldn’t be imported.', 'error');
  }
}

/* --------------------------------------------------------------------------
   FAQ search
   -------------------------------------------------------------------------- */
function initFaq() {
  const search = $id('faq-search');
  const items = $$('#faq-list details');
  const empty = $id('faq-empty');
  const chips = $$('[data-faq-filter]');
  if (!search || !items.length) return;
  let topic = 'all';

  const apply = () => {
    const terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    items.forEach((item) => {
      const text = item.textContent.toLowerCase();
      const topicOk = topic === 'all' || (item.dataset.faqTopic || '').split(' ').includes(topic);
      const match = topicOk && terms.every((t) => text.includes(t));
      item.hidden = !match;
      if (match) shown += 1;
      if (terms.length && match && shown <= 2) item.open = true;
    });
    empty.hidden = shown > 0;
  };

  search.addEventListener('input', apply);
  chips.forEach((chip) => chip.addEventListener('click', () => {
    topic = chip.dataset.faqFilter;
    chips.forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    apply();
  }));
}

/* --------------------------------------------------------------------------
   Support nudge, PWA, command palette
   -------------------------------------------------------------------------- */
function maybeNudgeSupport() {
  const store = safeStorage();
  if (!store) return;
  const count = (Number(store.getItem(STORAGE.generations)) || 0) + 1;
  store.setItem(STORAGE.generations, String(count));
  if (count >= 3 && !store.getItem(STORAGE.supportNudged)) {
    store.setItem(STORAGE.supportNudged, '1');
    setTimeout(() => {
      showToast('Enjoying Open Study Deck? It’s free and ad-free — a small tip keeps the guest service running.', 'info', 10000, {
        action: { label: 'Support', onClick: () => openDialog('support-modal') }
      });
    }, 2500);
  }
}

let deferredInstall = null;
function initPwa() {
  if (import.meta.env && import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* offline support is optional */ });
    });
  }
  const btn = $id('install-app-btn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    if (btn) btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    if (btn) btn.hidden = true;
    showToast('Open Study Deck installed.', 'success');
  });
  btn?.addEventListener('click', installApp);
}

async function installApp() {
  if (!deferredInstall) {
    showToast('Use your browser menu’s “Install” or “Add to Home Screen” option.', 'info', 6000);
    return;
  }
  deferredInstall.prompt();
  await deferredInstall.userChoice.catch(() => null);
  deferredInstall = null;
  $id('install-app-btn').hidden = true;
}

function commands() {
  const deck = State.isGenerating ? null : activeDeck();
  const go = (id) => () => scrollToSection(id);
  const mode = (m) => () => {
    setStudyMode(m);
    scrollToSection('studio');
    showToast(`Study mode: ${getModeLabel(m)}`, 'info', 1800);
  };
  return [
    { group: 'Actions', label: 'Generate deck', icon: 'sparkles', hint: isMac ? '⌘↵' : 'Ctrl+↵', keywords: 'create make run', run: () => { scrollToSection('studio'); handleGenerateDeck(); } },
    { group: 'Actions', label: 'Upload an image', icon: 'upload', keywords: 'photo picture file', run: () => { switchInputTab('image'); scrollToSection('studio'); $id('file-input').click(); } },
    { group: 'Actions', label: 'Paste text notes', icon: 'text', keywords: 'type write', run: () => { switchInputTab('text'); scrollToSection('studio'); setTimeout(() => $id('text-input-field').focus(), 400); } },
    { group: 'Actions', label: 'Study flashcards', icon: 'play', keywords: 'review quiz learn', when: () => deck && deck.mode === 'flashcards', run: () => startReview() },
    { group: 'Actions', label: 'View full deck', icon: 'maximize', when: () => !!deck, run: openFullscreenView },
    { group: 'Export', label: 'Download PNG', icon: 'image', when: () => !!deck, run: () => runExport('png') },
    { group: 'Export', label: 'Download Markdown', icon: 'text', when: () => !!deck, run: () => runExport('markdown') },
    { group: 'Export', label: 'Download Anki CSV', icon: 'cards', when: () => deck && deck.mode === 'flashcards', run: () => runExport('anki') },
    { group: 'Study mode', label: 'Summary', icon: 'summary', keywords: 'mode', run: mode('summary') },
    { group: 'Study mode', label: 'ELI5 — explain simply', icon: 'bulb', keywords: 'mode simple', run: mode('eli5') },
    { group: 'Study mode', label: 'Detailed outline', icon: 'outline', keywords: 'mode notes', run: mode('notes') },
    { group: 'Study mode', label: 'Flashcards', icon: 'cards', keywords: 'mode qa', run: mode('flashcards') },
    { group: 'Go to', label: 'Studio', icon: 'studio', run: go('studio') },
    { group: 'Go to', label: 'Library', icon: 'library', keywords: 'history decks saved', run: go('library') },
    { group: 'Go to', label: 'Settings', icon: 'settings', run: go('settings') },
    { group: 'Go to', label: 'FAQ', icon: 'help', keywords: 'help questions', run: go('faq') },
    { group: 'Preferences', label: 'Toggle dark mode', icon: 'moon', keywords: 'theme light', run: toggleTheme },
    { group: 'Preferences', label: 'Manage API key', icon: 'key', keywords: 'gemini byok', run: openApiKeyDialog },
    { group: 'Preferences', label: State.accessMode === 'guest' ? 'Use my own API key' : 'Use guest access', icon: 'shield', keywords: 'access mode', run: () => setAccessMode(State.accessMode === 'guest' ? 'byok' : 'guest') },
    ...CARD_THEMES.map((t) => ({ group: 'Card theme', label: `Card theme: ${t.replace('-', ' ').replace(/\b\w/g, (c) => c.toUpperCase())}`, icon: 'palette', run: () => applyCardTheme(t, { track: true }) })),
    { group: 'Data', label: 'Back up library', icon: 'download', keywords: 'export json', run: exportLibrary },
    { group: 'Data', label: 'Restore library from file', icon: 'upload', keywords: 'import json', run: () => $id('library-import-input').click() },
    { group: 'Data', label: 'Install app', icon: 'install', keywords: 'pwa offline', run: installApp },
    { group: 'More', label: 'Support the project', icon: 'heart', keywords: 'donate coffee', run: () => openDialog('support-modal') },
    { group: 'More', label: 'About Open Study Deck', icon: 'info', run: () => { location.href = '/about'; } }
  ];
}

/* --------------------------------------------------------------------------
   Wiring
   -------------------------------------------------------------------------- */
function initCanvasControls() {
  $$('.theme-option').forEach((btn) => btn.addEventListener('click', () => applyCardTheme(btn.dataset.theme, { track: true })));
  $$('[data-export]').forEach((btn) => btn.addEventListener('click', () => runExport(btn.dataset.export)));
  if (!canCopyImage()) $('[data-export="copy-image"]')?.setAttribute('hidden', '');
  if (!canShare()) {
    $('[data-export="share"]')?.setAttribute('hidden', '');
    $('#export-menu .menu-sep')?.setAttribute('hidden', '');
  }
  $id('expand-fullscreen-btn').addEventListener('click', openFullscreenView);
  $id('btn-card-expand-click').addEventListener('click', openFullscreenView);
  $id('review-btn').addEventListener('click', () => startReview());
  $id('fullscreen-review').addEventListener('click', () => {
    closeDialog('fullscreen-modal');
    startReview();
  });
  $id('fullscreen-download-png').addEventListener('click', () => runExport('png', $id('fullscreen-card-canvas')));
  $id('fullscreen-download-text').addEventListener('click', () => runExport('markdown'));
  bindFlashcardFlips($id('card-content-wrapper'));
}

function initShortcuts() {
  $id('generate-btn').addEventListener('click', handleGenerateDeck);
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      handleGenerateDeck();
    }
  });
}

function init() {
  initTheme();
  initDialogs();
  initMenus();
  initNav();
  initApiKey();
  loadHistory();

  library = createLibraryView({
    getDecks: () => State.history,
    getActiveId: () => State.activeDeckId,
    onOpen: openDeckFromLibrary,
    onStudy: startReview,
    onRename: renameInline,
    onDuplicate: (id) => {
      const { decks, copy } = duplicateDeck(State.history, id);
      if (!copy) return;
      State.history = decks;
      saveHistory();
      showToast('Deck duplicated.', 'success', 2000);
    },
    onDelete: deleteDeck,
    onClearAll: clearAllDecks,
    onExport: exportLibrary,
    onImport: importLibrary
  });
  review = createReview({ onTrack: trackAnalyticsEvent });

  initStudio();
  onAccessModeChange(() => {
    updateCharCounter();
    updateOptionsSummary();
  });
  initAccessMode();

  applyCardTheme(safeStorage()?.getItem(STORAGE.cardTheme) || 'aura-mesh');
  initCanvasControls();
  initShortcuts();
  initFaq();
  initCommandPalette(commands);
  initPwa();

  initializeAnalyticsConsent();
  initRazorpayDonationFlow({ notify: showToast });

  library.render();
  setEmptyState();
  // Open the most recent deck so returning visitors see their work.
  if (State.history.length) loadDeck(State.history[0].id);

  $$('[data-current-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
