// A long word in a deck title must stay whole on phones: the mode badge
// moves below it when the two don't fit on one line.
import { test, expect } from '@playwright/test';
import { DECKS, blockThirdParties, mockPublicConfig, stubTurnstile, seedStorage, libraryRecords } from './helpers.js';

const title = (page) => page.locator('#card-content-wrapper .card-main-title');

async function openDeck(page, text, width) {
  await page.setViewportSize({ width, height: 800 });
  await blockThirdParties(page);
  await mockPublicConfig(page);
  await stubTurnstile(page, { autoSolve: false });
  const [record] = libraryRecords(Date.now());
  await seedStorage(page, {
    openstudydeck_history: [{ ...record, title: text, data: { ...DECKS.flashcards, title: text } }]
  });
  await page.goto('/#studio');
  await expect(title(page)).toHaveText(text);
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [360, 390]) {
  test(`a long title word is not split at ${width}px`, async ({ page }) => {
    await openDeck(page, 'Photosynthesis', width);
    const lines = await title(page).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
  });
}

test('an unbreakable title string still breaks instead of overflowing', async ({ page }) => {
  await openDeck(page, 'x'.repeat(90), 360);
  const fits = await title(page).evaluate((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth);
  expect(fits).toBe(true);
});
