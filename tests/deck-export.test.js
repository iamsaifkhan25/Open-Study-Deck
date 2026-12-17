import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, deckFileName, deckToMarkdown, deckToAnkiCsv, deckFlashcards } from '../shared/deck-export.js';

const flash = {
  title: 'Cell "Biology", Part 1',
  subtitle: 'Source: notes',
  mode: 'flashcards',
  data: { cards: [{ question: 'What is ATP?', answer: 'Energy, "currency"\nof the cell' }, { question: 'Q2', answer: 'A2' }] }
};

test('slugify makes safe file stems', () => {
  assert.equal(slugify('Café Photosynthesis: Ch. 4!'), 'cafe-photosynthesis-ch-4');
  assert.equal(slugify('***'), 'deck');
  assert.equal(deckFileName(flash, 'csv'), 'OpenStudyDeck-cell-biology-part-1-flashcards.csv');
});

test('markdown covers every mode', () => {
  assert.match(deckToMarkdown({ title: 'T', mode: 'summary', data: { bullets: [{ label: 'L', content: 'C' }], takeaway: 'K' } }), /- \*\*L:\*\* C[\s\S]*> K/);
  assert.match(deckToMarkdown({ title: 'T', mode: 'eli5', data: { analogyTitle: 'A', analogy: 'B', simpleExplanation: 'S', funFact: 'F' } }), /## Analogy: A[\s\S]*## Fun fact\n\nF/);
  assert.match(deckToMarkdown({ title: 'T', mode: 'notes', data: { sections: [{ header: 'H', subsections: [{ subHeader: 'SH', bullets: ['x'] }] }] } }), /## H\n\n### SH\n- x/);
  assert.match(deckToMarkdown(flash), /## Card 2\n\n\*\*Q:\*\* Q2/);
  assert.equal(deckToMarkdown(null), '');
});

test('anki csv escapes quotes, commas and newlines', () => {
  const csv = deckToAnkiCsv(flash);
  const lines = csv.split('\n');
  assert.equal(lines[0], '#separator:comma');
  assert.ok(csv.includes('"Energy, ""currency""\nof the cell"'));
  assert.ok(csv.includes('Q2,A2,cell-biology-part-1'));
  assert.equal(deckToAnkiCsv({ mode: 'summary', data: {} }), '');
});

test('deckFlashcards returns plain pairs', () => {
  assert.deepEqual(deckFlashcards(flash)[1], { question: 'Q2', answer: 'A2' });
  assert.deepEqual(deckFlashcards({ mode: 'notes' }), []);
});
