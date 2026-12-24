import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterDecks, groupDecksByDate, renameDeck, duplicateDeck, buildLibraryExport,
  parseLibraryImport, mergeLibraries, isValidDeck, restoreDecks, safeTimestamp
} from '../shared/library-utils.js';

const now = new Date('2026-05-10T15:00:00').getTime();
const deck = (id, mode, title, ts, data) => ({ id, mode, title, subtitle: '', timestamp: ts, data });
const decks = [
  deck('a', 'summary', 'Photosynthesis', now - 1000, { bullets: [{ label: 'Light', content: 'chlorophyll' }], takeaway: '' }),
  deck('b', 'flashcards', 'Cell biology', now - 86400000, { cards: [{ question: 'ATP?', answer: 'energy' }] }),
  deck('c', 'eli5', 'Gravity', now - 3 * 86400000, { analogy: 'x', simpleExplanation: 'y' }),
  deck('d', 'notes', 'History', now - 30 * 86400000, { sections: [] })
];

test('filter by query (title and content) and mode', () => {
  assert.deepEqual(filterDecks(decks, { query: 'chloro' }).map((d) => d.id), ['a']);
  assert.deepEqual(filterDecks(decks, { mode: 'flashcards' }).map((d) => d.id), ['b']);
  assert.deepEqual(filterDecks(decks, { query: 'cell energy', mode: 'all' }).map((d) => d.id), ['b']);
  assert.equal(filterDecks(decks, { query: 'zzz' }).length, 0);
});

test('groups by date', () => {
  const groups = groupDecksByDate(decks, now);
  assert.deepEqual(groups.map((g) => [g.key, g.decks.length]), [['today', 1], ['yesterday', 1], ['week', 1], ['earlier', 1]]);
});

test('rename and duplicate do not mutate', () => {
  const renamed = renameDeck(decks, 'a', '  New name ');
  assert.equal(renamed[0].title, 'New name');
  assert.equal(decks[0].title, 'Photosynthesis');
  assert.equal(renameDeck(decks, 'a', '   '), decks);
  const { decks: next, copy } = duplicateDeck(decks, 'b', now);
  assert.equal(next.length, 5);
  assert.equal(copy.title, 'Cell biology (copy)');
  assert.notEqual(copy.id, 'b');
  copy.data.cards[0].question = 'changed';
  assert.equal(decks[1].data.cards[0].question, 'ATP?');
});

test('export round-trips through import and merge', () => {
  const file = JSON.stringify(buildLibraryExport(decks, now));
  const { decks: imported, skipped } = parseLibraryImport(file);
  assert.equal(imported.length, 4);
  assert.equal(skipped, 0);
  const { decks: merged, added } = mergeLibraries(decks.slice(0, 2), imported);
  assert.equal(added, 2);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged.map((d) => d.id), ['a', 'b', 'c', 'd']);
});

test('import rejects bad input and skips malformed decks', () => {
  assert.throws(() => parseLibraryImport('nope'), /not valid JSON/);
  assert.throws(() => parseLibraryImport('{"foo":1}'), /not an Open Study Deck/);
  const { decks: ok, skipped } = parseLibraryImport(JSON.stringify([decks[0], { title: 'x', mode: 'summary', data: {} }, { mode: 'hack' }]));
  assert.equal(ok.length, 1);
  assert.equal(skipped, 2);
  assert.equal(isValidDeck(decks[3]), true);
});

test('impossible dates are replaced so the library can still render', () => {
  assert.equal(safeTimestamp(1e18, 5), 5);
  assert.equal(safeTimestamp(undefined, 5), 5);
  assert.equal(safeTimestamp(now, 5), now);
  const { decks: [imported] } = parseLibraryImport(JSON.stringify([{ ...decks[0], timestamp: 1e18 }]));
  assert.doesNotThrow(() => new Date(imported.timestamp).toISOString());
});

test('undoing "Clear all" keeps decks made since', () => {
  const made = deck('new', 'summary', 'New', now, { bullets: [] });
  assert.deepEqual(restoreDecks([made], decks.slice(0, 2)).map((d) => d.id), ['new', 'a', 'b']);
  assert.deepEqual(restoreDecks([decks[0]], decks.slice(0, 2)).map((d) => d.id), ['a', 'b']);
});
