import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyProgress, isDue, buildSessionQueue, gradeCard, advanceQueue, masteredCount } from '../shared/review-scheduler.js';

const DAY = 86400000;

test('new cards are due and ordered by index', () => {
  const p = emptyProgress();
  assert.equal(isDue(p, 0, 0), true);
  assert.deepEqual(buildSessionQueue(3, p), [0, 1, 2]);
});

test('grading moves cards between boxes', () => {
  let p = emptyProgress();
  p = gradeCard(p, 0, true, 1000);
  assert.equal(p.cards[0].box, 2);
  p = gradeCard(p, 0, true, 1000);
  p = gradeCard(p, 0, true, 1000);
  p = gradeCard(p, 0, true, 1000);
  p = gradeCard(p, 0, true, 1000);
  assert.equal(p.cards[0].box, 5);
  p = gradeCard(p, 0, false, 2000);
  assert.equal(p.cards[0].box, 1);
});

test('due filtering respects intervals and falls back to all cards', () => {
  let p = emptyProgress();
  const t = 10 * DAY;
  p = gradeCard(p, 0, true, t); // box 2: 1 day
  p = gradeCard(p, 1, false, t); // box 1: due immediately
  assert.deepEqual(buildSessionQueue(3, p, { now: t + 1000 }), [1, 2]);
  assert.deepEqual(buildSessionQueue(3, p, { now: t + DAY }), [1, 2, 0]);
  p = gradeCard(gradeCard(p, 1, true, t), 2, true, t);
  assert.deepEqual(buildSessionQueue(3, p, { now: t + 1 }), [0, 1, 2]);
  assert.equal(masteredCount(p, 3), 0);
});

test('advanceQueue requeues missed cards', () => {
  assert.deepEqual(advanceQueue([1, 2, 3], false), [2, 3, 1]);
  assert.deepEqual(advanceQueue([1, 2, 3], true), [2, 3]);
  assert.deepEqual(advanceQueue([], true), []);
});

import { deckSizeBand, percentBand } from '../shared/review-scheduler.js';

test('deck size bands', () => {
  assert.deepEqual([0, 1, 5, 6, 10, 11, 20, 21, 500].map(deckSizeBand),
    ['1-5', '1-5', '1-5', '6-10', '6-10', '11-20', '11-20', '21-plus', '21-plus']);
});

test('percent bands round and never divide by zero', () => {
  assert.equal(percentBand(0, 0), '0-25');
  assert.equal(percentBand(1, 4), '0-25');
  assert.equal(percentBand(2, 4), '26-50');
  assert.equal(percentBand(3, 4), '51-75');
  assert.equal(percentBand(4, 4), '76-100');
  assert.equal(percentBand(9, 4), '76-100');
});
