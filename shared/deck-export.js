/* ==========================================================================
   DECK EXPORT FORMATS (pure)
   Markdown and Anki-compatible CSV builders plus safe file names.
   No DOM access, so these run in Node tests and in the browser alike.
   ========================================================================== */

import { getModeLabel } from './study-config.js';

export function slugify(value, fallback = 'deck') {
  const slug = String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

export function deckFileName(deck, extension) {
  const title = slugify(deck && deck.title);
  const mode = deck && deck.mode ? `-${deck.mode}` : '';
  return `OpenStudyDeck-${title}${mode}.${extension}`;
}

const asText = (value) => (value === null || value === undefined ? '' : String(value));

export function deckToMarkdown(deck) {
  if (!deck || !deck.data) return '';
  const d = deck.data;
  const lines = [`# ${asText(deck.title)}`];
  if (deck.subtitle) lines.push(`_${asText(deck.subtitle)}_`);
  lines.push('', `**Study mode:** ${getModeLabel(deck.mode)}  `, '**Generated with:** Open Study Deck', '');

  if (deck.mode === 'summary') {
    (d.bullets || []).forEach((b) => lines.push(`- **${asText(b.label)}:** ${asText(b.content)}`));
    if (d.takeaway) lines.push('', '## Core takeaway', '', `> ${asText(d.takeaway)}`);
  } else if (deck.mode === 'eli5') {
    lines.push(`## Analogy: ${asText(d.analogyTitle)}`, '', asText(d.analogy), '');
    lines.push('## Simple explanation', '', asText(d.simpleExplanation), '');
    lines.push('## Fun fact', '', asText(d.funFact));
  } else if (deck.mode === 'notes') {
    (d.sections || []).forEach((sec) => {
      lines.push(`## ${asText(sec.header)}`, '');
      (sec.subsections || []).forEach((sub) => {
        lines.push(`### ${asText(sub.subHeader)}`);
        (sub.bullets || []).forEach((b) => lines.push(`- ${asText(b)}`));
        lines.push('');
      });
    });
  } else if (deck.mode === 'flashcards') {
    (d.cards || []).forEach((c, i) => {
      lines.push(`## Card ${i + 1}`, '', `**Q:** ${asText(c.question)}`, '', `**A:** ${asText(c.answer)}`, '');
    });
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function csvField(value) {
  const text = asText(value).replace(/\r\n?/g, '\n');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Front,Back rows. Anki's importer accepts this with "Fields separated by: Comma". */
export function deckToAnkiCsv(deck) {
  if (!deck || deck.mode !== 'flashcards' || !deck.data || !Array.isArray(deck.data.cards)) return '';
  const tag = slugify(deck.title, 'open-study-deck');
  const rows = ['#separator:comma', '#html:false', '#columns:Front,Back,Tags'];
  deck.data.cards.forEach((c) => {
    rows.push([csvField(c.question), csvField(c.answer), csvField(tag)].join(','));
  });
  return rows.join('\n') + '\n';
}

/** Flashcards as plain {question, answer} pairs, used by review mode. */
export function deckFlashcards(deck) {
  if (!deck || deck.mode !== 'flashcards' || !deck.data || !Array.isArray(deck.data.cards)) return [];
  return deck.data.cards
    .filter((c) => c && (c.question || c.answer))
    .map((c) => ({ question: asText(c.question), answer: asText(c.answer) }));
}
