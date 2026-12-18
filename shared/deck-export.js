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

/* --- Markdown helpers -----------------------------------------------------
   Model text can contain line breaks and characters that mean something in
   Markdown (`*`, `_`, `<tag>`, a leading `#` or `1.`). Without care these
   merge lines, start stray headings or list items, or vanish as HTML. */

// Splits text into tidy lines: \r\n normalised, edges trimmed, at most one
// blank line in a row.
function textLines(value) {
  const tidy = asText(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return tidy ? tidy.split('\n') : [];
}

// Escapes inline Markdown syntax so the text renders literally.
function escapeInline(line) {
  return line.replace(/([\\`*_[\]<])/g, '\\$1');
}

// Escapes a block marker at the start of a line (#, >, -, +, 1. or 1)).
function escapeLineStart(line) {
  return line
    .replace(/^([#>+-])/, '\\$1')
    .replace(/^(\d+)([.)])(?=\s|$)/, '$1\\$2');
}

const mdLine = (line) => escapeLineStart(escapeInline(line));

/** One line of text, for headings and labels: line breaks become spaces. */
export function mdInline(value) {
  return escapeInline(textLines(value).filter(Boolean).join(' '));
}

/**
 * Multi-line text as Markdown. Lines in a paragraph end with a hard break
 * (two spaces) so they stay on separate lines when rendered. Every line
 * after the first starts with `indent`, which keeps it inside a list item
 * or a blockquote.
 */
export function mdBlock(value, { indent = '', firstPrefix = '' } = {}) {
  const lines = textLines(value).map((line) => (line ? mdLine(line) : ''));
  return lines.map((line, i) => {
    const next = lines[i + 1];
    const hardBreak = line && next ? '  ' : '';
    if (i === 0) return `${firstPrefix}${line}${hardBreak}`;
    if (!line) return indent.trimEnd();
    return `${indent}${line}${hardBreak}`;
  }).join('\n');
}

export function deckToMarkdown(deck) {
  if (!deck || !deck.data) return '';
  const d = deck.data;
  const lines = [`# ${mdInline(deck.title)}`];
  if (deck.subtitle) lines.push('', `*${mdInline(deck.subtitle)}*`);
  lines.push('', `**Study mode:** ${getModeLabel(deck.mode)}  `, '**Generated with:** Open Study Deck', '');

  if (deck.mode === 'summary') {
    (d.bullets || []).forEach((b) => {
      lines.push(mdBlock(b.content, { firstPrefix: `- **${mdInline(b.label)}:** `, indent: '  ' }));
    });
    if (d.takeaway) lines.push('', '## Core takeaway', '', mdBlock(d.takeaway, { firstPrefix: '> ', indent: '> ' }));
  } else if (deck.mode === 'eli5') {
    lines.push(`## Analogy: ${mdInline(d.analogyTitle)}`, '', mdBlock(d.analogy), '');
    lines.push('## Simple explanation', '', mdBlock(d.simpleExplanation), '');
    if (d.funFact) lines.push('## Fun fact', '', mdBlock(d.funFact));
  } else if (deck.mode === 'notes') {
    (d.sections || []).forEach((sec) => {
      lines.push(`## ${mdInline(sec.header)}`, '');
      (sec.subsections || []).forEach((sub) => {
        lines.push(`### ${mdInline(sub.subHeader)}`, '');
        (sub.bullets || []).forEach((b) => lines.push(mdBlock(b, { firstPrefix: '- ', indent: '  ' })));
        lines.push('');
      });
    });
  } else if (deck.mode === 'flashcards') {
    (d.cards || []).forEach((c, i) => {
      lines.push(`## Card ${i + 1}`, '');
      lines.push(mdBlock(c.question, { firstPrefix: '**Q:** ' }), '');
      lines.push(mdBlock(c.answer, { firstPrefix: '**A:** ' }), '');
    });
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function csvField(value) {
  const text = asText(value).replace(/\r\n?/g, '\n').trim();
  // Quote anything with a separator, quote or line break, and anything
  // starting with "#": Anki reads a line that starts with # as a comment.
  return /[",\n]/.test(text) || text.startsWith('#') ? `"${text.replace(/"/g, '""')}"` : text;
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
