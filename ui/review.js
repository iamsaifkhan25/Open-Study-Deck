/* Flashcard review ("Study") mode: one card at a time, flip with Space or
   a tap, grade with ←/→, the buttons, or a swipe. Progress per deck is kept
   in localStorage using the Leitner scheduler in shared/review-scheduler.js. */
import { deckFlashcards } from '../shared/deck-export.js';
import {
  emptyProgress, buildSessionQueue, gradeCard, advanceQueue, masteredCount,
  deckSizeBand, percentBand
} from '../shared/review-scheduler.js';
import { readJson, writeJson, prefersReducedMotion } from './dom.js';
import { openDialog } from './dialogs.js';

const PROGRESS_KEY = 'openstudydeck_review_progress';

function loadAll() {
  const all = readJson(PROGRESS_KEY, {});
  return all && typeof all === 'object' ? all : {};
}

export function forgetReviewProgress(deckId) {
  const all = loadAll();
  if (deckId in all) {
    delete all[deckId];
    writeJson(PROGRESS_KEY, all);
  }
}

export function createReview({ onTrack = () => {} } = {}) {
  const dialog = document.getElementById('review-dialog');
  if (!dialog) return { start() {} };

  const el = {
    subtitle: document.getElementById('review-subtitle'),
    meter: document.getElementById('review-meter'),
    count: document.getElementById('review-count'),
    card: document.getElementById('review-card'),
    question: document.getElementById('review-question'),
    answer: document.getElementById('review-answer'),
    done: document.getElementById('review-done'),
    summary: document.getElementById('review-summary'),
    actions: document.getElementById('review-actions'),
    hint: document.getElementById('review-hint'),
    again: document.getElementById('review-again'),
    good: document.getElementById('review-good'),
    restart: document.getElementById('review-restart')
  };

  let session = null;
  let advanceTimer = 0; // set while a graded card slides away

  function save() {
    const all = loadAll();
    all[session.deck.id] = session.progress;
    writeJson(PROGRESS_KEY, all);
  }

  function render() {
    clearTimeout(advanceTimer);
    advanceTimer = 0;
    const { queue, total, seen, correctFirstTry, cards } = session;
    const finished = queue.length === 0;
    const pct = total ? Math.round(((total - queue.length) / total) * 100) : 100;
    el.meter.style.setProperty('--value', `${pct}%`);
    el.count.textContent = finished ? `${total}/${total}` : `${total - queue.length + 1}/${total}`;

    el.card.hidden = finished;
    el.actions.hidden = finished;
    el.hint.hidden = finished;
    el.done.hidden = !finished;

    if (finished) {
      const mastered = masteredCount(session.progress, cards.length);
      el.summary.textContent = `You got ${correctFirstTry} of ${seen.size} right on the first try. ${mastered} of ${cards.length} cards are now well learned.`;
      el.restart.focus();
      return;
    }

    const card = cards[queue[0]];
    el.card.classList.remove('is-flipped', 'swipe-left', 'swipe-right');
    el.question.textContent = card.question.trim();
    el.answer.textContent = card.answer.trim();
    el.card.setAttribute('aria-label', `Question: ${card.question}. Press to show the answer.`);
  }

  function flip() {
    if (advanceTimer || !session || !session.queue.length) return;
    const flipped = el.card.classList.toggle('is-flipped');
    const card = session.cards[session.queue[0]];
    el.card.setAttribute('aria-label', flipped ? `Answer: ${card.answer}` : `Question: ${card.question}. Press to show the answer.`);
  }

  function grade(correct) {
    // Ignore input until the next card is showing, or it would be graded unseen.
    if (advanceTimer || !session || !session.queue.length) return;
    const index = session.queue[0];
    if (!session.seen.has(index)) {
      session.seen.add(index);
      if (correct) session.correctFirstTry += 1;
    }
    session.progress = gradeCard(session.progress, index, correct);
    save();
    session.queue = advanceQueue(session.queue, correct);

    if (prefersReducedMotion()) {
      render();
    } else {
      el.card.classList.add(correct ? 'swipe-right' : 'swipe-left');
      advanceTimer = setTimeout(render, 180);
    }
    if (!session.queue.length) {
      session.completed = true;
      onTrack('review_completed', {
        deck_size: deckSizeBand(session.cards.length),
        score_band: percentBand(session.correctFirstTry, session.seen.size)
      });
    }
  }

  function start(deck, { all = false, scope = all ? 'all' : 'due' } = {}) {
    const cards = deckFlashcards(deck);
    if (!cards.length) return false;
    const progress = loadAll()[deck.id] || emptyProgress();
    const queue = buildSessionQueue(cards.length, progress, { all });
    trackAbandon();
    session = { deck, cards, progress, queue, total: queue.length, seen: new Set(), correctFirstTry: 0, completed: false };
    el.subtitle.textContent = `${deck.title} · ${queue.length === cards.length ? `${cards.length} cards` : `${queue.length} of ${cards.length} cards due`}`;
    render();
    if (!dialog.open) openDialog(dialog);
    el.card.focus();
    onTrack('review_started', { review_scope: scope, deck_size: deckSizeBand(cards.length) });
    return true;
  }

  // A mouse drag ends in a click that must not flip the next card. Touch
  // swipes usually don't, so the flag is also cleared by the next press.
  let swiped = false;
  el.card.addEventListener('click', (e) => {
    const endOfSwipe = swiped && e.detail > 0;
    swiped = false;
    if (!endOfSwipe) flip();
  });
  el.again.addEventListener('click', () => grade(false));
  el.good.addEventListener('click', () => grade(true));
  el.restart.addEventListener('click', () => session && start(session.deck, { all: true, scope: 'restart' }));

  // Closing the dialog mid-session counts as abandoning it (once).
  function trackAbandon() {
    if (!session || session.completed || session.abandoned) return;
    session.abandoned = true;
    onTrack('review_abandoned', {
      deck_size: deckSizeBand(session.cards.length),
      progress_band: percentBand(session.total - session.queue.length, session.total)
    });
  }
  dialog.addEventListener('close', trackAbandon);

  dialog.addEventListener('keydown', (e) => {
    if (!session || !session.queue.length) return;
    // Buttons (including the card itself) activate natively on Space/Enter.
    if (e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      flip();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      grade(true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      grade(false);
    }
  });

  // Swipe: horizontal drag past 70px grades the card.
  let startX = null;
  el.card.addEventListener('pointerdown', (e) => {
    startX = e.clientX;
    swiped = false;
  });
  el.card.addEventListener('pointerup', (e) => {
    if (startX === null) return;
    const dx = e.clientX - startX;
    startX = null;
    if (Math.abs(dx) > 70) {
      e.preventDefault();
      swiped = true;
      grade(dx > 0);
    }
  });

  return { start };
}
