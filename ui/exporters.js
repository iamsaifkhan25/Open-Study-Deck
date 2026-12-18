/* Deck exports: PNG (modern-screenshot), copy image, Markdown, Anki CSV, share. */
import { deckToMarkdown, deckToAnkiCsv, deckFileName } from '../shared/deck-export.js';
import { downloadBlob, downloadText } from './dom.js';

let screenshotLib = null;
async function loadScreenshot() {
  if (!screenshotLib) screenshotLib = await import('modern-screenshot');
  return screenshotLib;
}

async function renderCanvasBlob(canvasEl) {
  const { domToBlob } = await loadScreenshot();
  const flipped = Array.from(canvasEl.querySelectorAll('.flashcard-item.flipped'));
  flipped.forEach((c) => c.classList.remove('flipped'));
  canvasEl.classList.add('is-exporting');
  try {
    await document.fonts?.ready;
    return await domToBlob(canvasEl, {
      scale: 2.5,
      type: 'image/png',
      style: { borderRadius: '0', boxShadow: 'none' },
      filter: (node) => !(node.classList && node.classList.contains('study-card-expand-overlay'))
    });
  } finally {
    canvasEl.classList.remove('is-exporting');
    flipped.forEach((c) => c.classList.add('flipped'));
  }
}

export async function exportPng(canvasEl, deck) {
  const blob = await renderCanvasBlob(canvasEl);
  downloadBlob(blob, deckFileName(deck, 'png'));
}

export function canCopyImage() {
  return typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
}

export async function copyImage(canvasEl) {
  if (!canCopyImage()) throw new Error('unsupported');
  // Passing a promise keeps Safari's user-activation requirement satisfied.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': renderCanvasBlob(canvasEl) })]);
}

export function exportMarkdown(deck) {
  downloadText(deckToMarkdown(deck), deckFileName(deck, 'md'), 'text/markdown');
}

export function exportAnki(deck) {
  const csv = deckToAnkiCsv(deck);
  if (!csv) return false;
  downloadText(csv, deckFileName(deck, 'csv'), 'text/csv');
  return true;
}

export function canShare() {
  return typeof navigator.share === 'function';
}

/** Shares the PNG when the platform supports file sharing, else the Markdown text. */
export async function shareDeck(canvasEl, deck) {
  if (!canShare()) throw new Error('unsupported');
  try {
    const blob = await renderCanvasBlob(canvasEl);
    const file = new File([blob], deckFileName(deck, 'png'), { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ title: deck.title, files: [file] });
      return 'image';
    }
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
  }
  await navigator.share({ title: deck.title, text: deckToMarkdown(deck) });
  return 'text';
}
