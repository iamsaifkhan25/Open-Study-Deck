/* Renders a saved deck record into the study-card markup.
   Every model-provided string goes through escapeHtml. */
import { getModeLabel } from '../shared/study-config.js';
import { escapeHtml, icon } from './dom.js';

const list = (value) => (Array.isArray(value) ? value : []);

/**
 * Escapes model text for display. Line breaks are kept (the CSS shows them
 * with white-space: pre-line), but Windows line endings, spaces around
 * line breaks and runs of blank lines are tidied first.
 */
export function text(value) {
  if (value === null || value === undefined) return '';
  const tidy = String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return escapeHtml(tidy);
}

function renderSummary(d) {
  const bullets = list(d.bullets).map((b) => `
    <li class="summary-bullet-item">
      <span class="bullet-label">${text(b.label)}</span>
      <span class="bullet-text">${text(b.content)}</span>
    </li>`).join('');
  const takeaway = d.takeaway ? `
    <div class="takeaway-container">
      <div class="takeaway-title">Core takeaway</div>
      <div class="takeaway-text">${text(d.takeaway)}</div>
    </div>` : '';
  return `<ul class="summary-bullets-list">${bullets}</ul>${takeaway}`;
}

function renderEli5(d) {
  // Each part is optional so a deck that is still streaming draws cleanly.
  const analogy = d.analogyTitle || d.analogy ? `
    <div class="eli5-analogy-box">
      <div class="analogy-header">${icon('bulb')}<span>Analogy${d.analogyTitle ? `: ${text(d.analogyTitle)}` : ''}</span></div>
      <div class="analogy-body">${text(d.analogy)}</div>
    </div>` : '';
  const explanation = d.simpleExplanation ? `<div class="eli5-explanation">${text(d.simpleExplanation)}</div>` : '';
  const funFact = d.funFact ? `<div class="eli5-funfact"><div class="funfact-title">Fun fact</div><div class="funfact-body">${text(d.funFact)}</div></div>` : '';
  return analogy + explanation + funFact;
}

function renderNotes(d) {
  const sections = list(d.sections).map((sec) => `
    <div class="outline-section">
      <h3 class="outline-section-header">${text(sec.header)}</h3>
      ${list(sec.subsections).map((sub) => `
        <div class="outline-subsection">
          <h4 class="outline-subsection-header">${text(sub.subHeader)}</h4>
          <ul class="outline-bullets-list">
            ${list(sub.bullets).map((b) => `<li class="outline-bullet-item">${text(b)}</li>`).join('')}
          </ul>
        </div>`).join('')}
    </div>`).join('');
  return `<div class="outline-sections-container">${sections}</div>`;
}

function renderFlashcards(d) {
  const cards = list(d.cards).map((c, i) => `
    <div class="flashcard-item" data-index="${i}" role="button" tabindex="0" aria-pressed="false" aria-label="Flashcard ${i + 1}: ${escapeHtml(c.question)}. Press to reveal the answer.">
      <div class="flashcard-inner">
        <div class="flashcard-front">
          <span class="flashcard-role-label">Question ${i + 1}</span>
          <p class="flashcard-text">${text(c.question)}</p>
          <span class="flip-hint">Tap to reveal</span>
        </div>
        <div class="flashcard-back">
          <span class="flashcard-role-label">Answer</span>
          <p class="flashcard-text">${text(c.answer)}</p>
          <span class="flip-hint">Tap to flip</span>
        </div>
      </div>
    </div>`).join('');
  return `<div class="flashcards-grid">${cards}</div>`;
}

const RENDERERS = { summary: renderSummary, eli5: renderEli5, notes: renderNotes, flashcards: renderFlashcards };

export function renderDeckHtml(deck) {
  const render = RENDERERS[deck.mode] || renderSummary;
  return `
    <div class="card-header">
      <div class="card-header-top">
        <h2 class="card-main-title">${text(deck.title)}</h2>
        <span class="mode-badge">${escapeHtml(getModeLabel(deck.mode))}</span>
      </div>
      ${deck.subtitle ? `<div class="card-subheader">${text(deck.subtitle)}</div>` : ''}
    </div>
    <div class="card-body">${render(deck.data || {})}</div>
    <div class="card-footer"><span>Open Study Deck</span><span>openstudydeck.com</span></div>`;
}

/** Click / Enter / Space flips a flashcard. Delegated, so clones work too. */
export function bindFlashcardFlips(root) {
  const flip = (card) => {
    const flipped = card.classList.toggle('flipped');
    card.setAttribute('aria-pressed', String(flipped));
  };
  root.addEventListener('click', (e) => {
    const card = e.target.closest('.flashcard-item');
    if (card && root.contains(card)) flip(card);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.flashcard-item');
    if (!card) return;
    e.preventDefault();
    flip(card);
  });
}
