/* ==========================================================================
   LIBRARY HELPERS (pure)
   Search, filtering, date grouping, rename/duplicate and JSON
   import/export validation for the locally stored deck library.
   ========================================================================== */

import { STUDY_MODES } from './study-config.js';

export const LIBRARY_EXPORT_FORMAT = 'open-study-deck-library';
export const LIBRARY_EXPORT_VERSION = 1;
export const MAX_LIBRARY_SIZE = 500;
const MAX_TITLE_LENGTH = 160;

function deckSearchText(deck) {
  const parts = [deck.title, deck.subtitle];
  try {
    parts.push(JSON.stringify(deck.data || ''));
  } catch (err) {
    /* ignore */
  }
  return parts.join(' ').toLowerCase();
}

export function filterDecks(decks, { query = '', mode = 'all' } = {}) {
  const list = Array.isArray(decks) ? decks : [];
  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((deck) => {
    if (mode && mode !== 'all' && deck.mode !== mode) return false;
    if (!terms.length) return true;
    const haystack = deckSearchText(deck);
    return terms.every((t) => haystack.includes(t));
  });
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Groups decks (already sorted newest first) into Today / Yesterday / This week / Earlier. */
export function groupDecksByDate(decks, now = Date.now()) {
  const today = startOfDay(now);
  const yesterday = today - 86400000;
  const weekAgo = today - 6 * 86400000;
  const groups = [
    { key: 'today', label: 'Today', decks: [] },
    { key: 'yesterday', label: 'Yesterday', decks: [] },
    { key: 'week', label: 'Previous 7 days', decks: [] },
    { key: 'earlier', label: 'Earlier', decks: [] }
  ];
  (decks || []).forEach((deck) => {
    const ts = Number(deck.timestamp) || 0;
    if (ts >= today) groups[0].decks.push(deck);
    else if (ts >= yesterday) groups[1].decks.push(deck);
    else if (ts >= weekAgo) groups[2].decks.push(deck);
    else groups[3].decks.push(deck);
  });
  return groups.filter((g) => g.decks.length > 0);
}

export function renameDeck(decks, id, title) {
  const clean = String(title || '').trim().slice(0, MAX_TITLE_LENGTH);
  if (!clean) return decks;
  return decks.map((d) => (d.id === id ? { ...d, title: clean } : d));
}

let idCounter = 0;
export function newDeckId(now = Date.now()) {
  idCounter = (idCounter + 1) % 1000;
  return `deck_${now}${String(idCounter).padStart(3, '0')}`;
}

export function duplicateDeck(decks, id, now = Date.now()) {
  const index = decks.findIndex((d) => d.id === id);
  if (index === -1) return { decks, copy: null };
  const source = decks[index];
  const copy = {
    ...structuredCloneSafe(source),
    id: newDeckId(now),
    title: `${source.title} (copy)`.slice(0, MAX_TITLE_LENGTH),
    timestamp: now
  };
  return { decks: [copy, ...decks], copy };
}

function structuredCloneSafe(value) {
  return JSON.parse(JSON.stringify(value));
}

export function buildLibraryExport(decks, now = Date.now()) {
  return {
    format: LIBRARY_EXPORT_FORMAT,
    version: LIBRARY_EXPORT_VERSION,
    exportedAt: new Date(now).toISOString(),
    decks: Array.isArray(decks) ? decks : []
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A usable time in ms. Dates outside JavaScript's range would break rendering. */
export function safeTimestamp(value, fallback = Date.now()) {
  const ms = Number(value);
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : fallback;
}

/** Minimal structural check so a rendered deck can't throw. */
export function isValidDeck(deck) {
  if (!isPlainObject(deck) || !isPlainObject(deck.data)) return false;
  if (typeof deck.title !== 'string' || !STUDY_MODES.includes(deck.mode)) return false;
  const d = deck.data;
  switch (deck.mode) {
    case 'summary':
      return Array.isArray(d.bullets) && d.bullets.every(isPlainObject);
    case 'eli5':
      return ['analogy', 'simpleExplanation'].every((k) => typeof d[k] === 'string');
    case 'notes':
      return Array.isArray(d.sections) && d.sections.every((s) => isPlainObject(s) && Array.isArray(s.subsections)
        && s.subsections.every((sub) => isPlainObject(sub) && Array.isArray(sub.bullets)));
    case 'flashcards':
      return Array.isArray(d.cards) && d.cards.every(isPlainObject);
    default:
      return false;
  }
}

/**
 * Parses an imported library file. Accepts our export envelope or a bare
 * array of decks. Returns { decks, skipped } or throws Error with a
 * user-readable message.
 */
export function parseLibraryImport(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error('That file is not valid JSON.');
  }
  const list = Array.isArray(parsed)
    ? parsed
    : isPlainObject(parsed) && parsed.format === LIBRARY_EXPORT_FORMAT && Array.isArray(parsed.decks)
      ? parsed.decks
      : null;
  if (!list) throw new Error('That file is not an Open Study Deck library backup.');

  const decks = [];
  let skipped = 0;
  list.forEach((raw) => {
    if (!isValidDeck(raw)) {
      skipped += 1;
      return;
    }
    decks.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 64) : newDeckId(),
      title: raw.title.slice(0, MAX_TITLE_LENGTH),
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle.slice(0, 300) : '',
      mode: raw.mode,
      data: raw.data,
      sourceType: raw.sourceType === 'image' ? 'image' : 'text',
      accessMode: raw.accessMode === 'guest' ? 'guest' : 'byok',
      timestamp: safeTimestamp(raw.timestamp)
    });
  });
  return { decks, skipped };
}

/** Undoes "Clear all": puts `backup` back after any decks added since. */
export function restoreDecks(current, backup) {
  const kept = new Set(current.map((d) => d.id));
  return [...current, ...backup.filter((d) => !kept.has(d.id))];
}

/** Adds imported decks, skipping ids already present. Newest first, capped. */
export function mergeLibraries(existing, imported) {
  const seen = new Set(existing.map((d) => d.id));
  const added = imported.filter((d) => !seen.has(d.id));
  const merged = [...existing, ...added]
    .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
    .slice(0, MAX_LIBRARY_SIZE);
  return { decks: merged, added: added.length };
}
