// Your-own-key generation streams straight from Gemini, and flashcard
// review sends only banded analytics events.
import { test, expect } from '@playwright/test';
import {
  DECKS, blockThirdParties, mockPublicConfig, mockGeminiStream, seedStorage,
  pasteNotes, chooseMode, toast
} from './helpers.js';

test.beforeEach(async ({ page }) => {
  await blockThirdParties(page);
  await mockPublicConfig(page, { guestModeEnabled: false, turnstileSiteKey: null });
  await seedStorage(page, {
    openstudydeck_access_mode: 'byok',
    openstudydeck_api_key: 'AIzaTEST-not-a-real-key-000000000000000',
    openstudydeck_analytics_consent: 'granted',
    openstudydeck_analytics_consent_version: '1'
  });
});

/** The analytics events sent so far, as [name, params]. */
const sentEvents = (page) => page.evaluate(() => (window.dataLayer || [])
  .filter((args) => args[0] === 'event')
  .map((args) => [args[1], args[2]]));

test('streams a flashcard deck from Gemini with your own key', async ({ page }) => {
  const requests = await mockGeminiStream(page, DECKS.flashcards, { size: 30 });
  await page.goto('/#studio');
  await expect(page.locator('#byok-panel')).toBeVisible();
  await chooseMode(page, 'flashcards');
  await pasteNotes(page);
  await page.locator('#generate-btn').click();

  await expect(page.locator('#card-content-wrapper .flashcard-item')).toHaveCount(4);
  await expect(toast(page, 'success')).toContainText('Deck ready');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain(':streamGenerateContent');
  expect(requests[0]).not.toContain('AIzaTEST'); // key goes in a header

  const events = await sentEvents(page);
  const succeeded = events.find(([name]) => name === 'generation_succeeded');
  expect(succeeded[1]).toMatchObject({ access_mode: 'byok', study_mode: 'flashcards' });
  expect(['stream', 'batch']).toContain(succeeded[1].delivery);
});

test('review sends started, completed and abandoned events with bands only', async ({ page }) => {
  await mockGeminiStream(page, DECKS.flashcards);
  await page.goto('/#studio');
  await chooseMode(page, 'flashcards');
  await pasteNotes(page);
  await page.locator('#generate-btn').click();
  await expect(page.locator('#review-btn')).toBeEnabled();

  // Finish a session: 3 right, 1 wrong then right.
  await page.locator('#review-btn').click();
  const dialog = page.locator('#review-dialog');
  await expect(dialog).toBeVisible();
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowRight']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(220);
  }
  await expect(page.locator('#review-done')).toBeVisible();

  // Start again and leave half-way.
  await page.locator('#review-restart').click();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(220);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const review = (await sentEvents(page)).filter(([name]) => name.startsWith('review_'));
  expect(review).toEqual([
    ['review_started', { review_scope: 'due', deck_size: '1-5' }],
    ['review_completed', { deck_size: '1-5', score_band: '51-75' }],
    ['review_started', { review_scope: 'restart', deck_size: '1-5' }],
    ['review_abandoned', { deck_size: '1-5', progress_band: '0-25' }]
  ]);
  // Never any card text.
  expect(JSON.stringify(review)).not.toContain('mitochondrion');
});

test('no analytics events without consent', async ({ page, context }) => {
  await context.addInitScript(() => {
    localStorage.setItem('openstudydeck_analytics_consent', 'denied');
  });
  await mockGeminiStream(page, DECKS.summary);
  await page.goto('/#studio');
  await pasteNotes(page);
  await page.locator('#generate-btn').click();
  await expect(toast(page, 'success')).toBeVisible();
  expect(await sentEvents(page)).toEqual([]);
});
