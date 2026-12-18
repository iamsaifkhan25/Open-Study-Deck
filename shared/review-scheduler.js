/* ==========================================================================
   FLASHCARD REVIEW SCHEDULER (pure)
   A light Leitner system. Each card sits in a box 1–5; "Got it" moves it
   up a box, "Again" sends it back to box 1. A card is due when the
   interval for its box has passed since it was last reviewed.
   Progress is a plain object so it can be stored in localStorage.
   ========================================================================== */

export const BOX_INTERVAL_DAYS = Object.freeze([0, 1, 3, 7, 14]);
export const MAX_BOX = BOX_INTERVAL_DAYS.length;
const DAY_MS = 86400000;

export function emptyProgress() {
  return { cards: {} };
}

function cardState(progress, index) {
  const entry = progress && progress.cards && progress.cards[index];
  return entry && Number.isInteger(entry.box) ? entry : { box: 1, last: 0 };
}

export function isDue(progress, index, now = Date.now()) {
  const { box, last } = cardState(progress, index);
  if (!last) return true;
  return now - last >= BOX_INTERVAL_DAYS[Math.min(box, MAX_BOX) - 1] * DAY_MS;
}

/**
 * Builds the card order for a session: due cards first (weakest box first,
 * stable by index), or every card when `all` is true or nothing is due.
 */
export function buildSessionQueue(cardCount, progress, { now = Date.now(), all = false } = {}) {
  const indexes = Array.from({ length: Math.max(0, cardCount) }, (_, i) => i);
  let pool = all ? indexes : indexes.filter((i) => isDue(progress, i, now));
  if (!pool.length) pool = indexes;
  return pool.sort((a, b) => cardState(progress, a).box - cardState(progress, b).box || a - b);
}

/** Returns new progress after grading card `index`. Does not mutate. */
export function gradeCard(progress, index, correct, now = Date.now()) {
  const current = cardState(progress, index);
  const box = correct ? Math.min(current.box + 1, MAX_BOX) : 1;
  return {
    ...progress,
    cards: { ...(progress && progress.cards), [index]: { box, last: now } }
  };
}

/** Session queue step: a missed card goes to the back of the queue. */
export function advanceQueue(queue, correct) {
  if (!queue.length) return queue;
  const [head, ...rest] = queue;
  return correct ? rest : [...rest, head];
}

export function masteredCount(progress, cardCount) {
  let n = 0;
  for (let i = 0; i < cardCount; i += 1) {
    if (cardState(progress, i).box >= 3) n += 1;
  }
  return n;
}

/* --- Analytics buckets -------------------------------------------------
   Review analytics only ever carry coarse bands, never card text, deck
   titles or exact counts. */

/** Deck size band: '1-5', '6-10', '11-20' or '21-plus'. */
export function deckSizeBand(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n <= 5) return '1-5';
  if (n <= 10) return '6-10';
  if (n <= 20) return '11-20';
  return '21-plus';
}

/** Percentage band for part/whole: '0-25', '26-50', '51-75' or '76-100'. */
export function percentBand(part, whole) {
  const total = Number(whole) || 0;
  if (total <= 0) return '0-25';
  const pct = Math.round((Math.max(0, Number(part) || 0) / total) * 100);
  if (pct <= 25) return '0-25';
  if (pct <= 50) return '26-50';
  if (pct <= 75) return '51-75';
  return '76-100';
}
