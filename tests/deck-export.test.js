import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, deckFileName, deckToMarkdown, deckToAnkiCsv, deckFlashcards, mdInline, mdBlock } from '../shared/deck-export.js';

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
  assert.match(deckToMarkdown({ title: 'T', mode: 'notes', data: { sections: [{ header: 'H', subsections: [{ subHeader: 'SH', bullets: ['x'] }] }] } }), /## H\n\n### SH\n\n- x/);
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

test('markdown keeps multi-line text inside its list item or quote', () => {
  const md = deckToMarkdown({
    title: 'T',
    mode: 'summary',
    data: { bullets: [{ label: 'Steps', content: '1. Mix.\r\n2. Heat.\n\n\n\n3. Cool.' }, { label: 'Next', content: 'x' }], takeaway: 'Line one.\nLine two.' }
  });
  // Hard breaks between lines, continuation lines indented under the bullet,
  // and a leading "2." escaped so it doesn't start an ordered list.
  assert.ok(md.includes('- **Steps:** 1\\. Mix.  \n  2\\. Heat.\n\n  3\\. Cool.\n- **Next:** x'), md);
  assert.ok(md.includes('> Line one.  \n> Line two.'), md);
});

test('markdown escapes characters that would change formatting', () => {
  assert.equal(mdInline('snake_case *bold* <vector> [link]'), 'snake\\_case \\*bold\\* \\<vector> \\[link\\]');
  assert.equal(mdInline('two\nlines'), 'two lines');
  assert.equal(mdBlock('# not a heading\n> not a quote\n- not a list'), '\\# not a heading  \n\\> not a quote  \n\\- not a list');
  assert.equal(mdBlock(''), '');
  const md = deckToMarkdown({ title: 'Big_O *notes*', subtitle: 'a_b', mode: 'eli5', data: { analogyTitle: 'A', analogy: 'B', simpleExplanation: 'S' } });
  assert.match(md, /^# Big\\_O \\\*notes\\\*\n\n\*a\\_b\*/);
  assert.ok(!md.includes('Fun fact'), 'missing fun fact is left out');
});

test('markdown flashcards keep multi-line answers together', () => {
  const md = deckToMarkdown({ title: 'T', mode: 'flashcards', data: { cards: [{ question: 'Steps?', answer: 'One.\nTwo.' }] } });
  assert.ok(md.includes('**Q:** Steps?\n\n**A:** One.  \nTwo.'), md);
});

test('anki csv quotes fields starting with # and trims whitespace', () => {
  const csv = deckToAnkiCsv({ title: 'T', mode: 'flashcards', data: { cards: [{ question: '#include does what?', answer: '  Copies a file.  ' }] } });
  assert.ok(csv.includes('"#include does what?",Copies a file.,t'), csv);
});
