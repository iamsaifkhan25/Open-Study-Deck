// Bugs that once reached the site. Each test fails on the code that had it.
import { test, expect } from '@playwright/test';
import { DECKS, blockThirdParties, mockPublicConfig, stubTurnstile } from './helpers.js';

const HISTORY = 'openstudydeck_history';
const saved = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '[]'), HISTORY);

async function openSite(page, { reply = {}, delay = 0 } = {}) {
  await blockThirdParties(page);
  await mockPublicConfig(page);
  await stubTurnstile(page);
  await page.route('**/api/generate-study-deck', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    await route.fulfill({ json: { data: DECKS.summary, ...reply } });
  });
  await page.addInitScript(({ key, deck }) => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify([{ id: 'cells', title: deck.title, subtitle: '', mode: 'flashcards', data: deck, timestamp: Date.now() }]));
    }
  }, { key: HISTORY, deck: DECKS.flashcards });
  await page.goto('/');
  await expect(page.locator('.library-card')).toHaveCount(1);
}

async function generateFromText(page) {
  await page.locator('#tab-text').click();
  await page.locator('#text-input-field').fill('Notes about plants.');
  await expect(page.locator('.turnstile-stub')).toBeVisible();
  await page.locator('#generate-btn').click();
}

test('changing the study mode while a deck is written does not mislabel it', async ({ page }) => {
  await openSite(page, { delay: 600 });
  await generateFromText(page);
  await expect(page.locator('#generate-btn')).toBeDisabled();
  await page.locator('input[name="study-mode"][value="flashcards"]').check({ force: true });
  await expect(page.locator('.library-card')).toHaveCount(2);
  expect((await saved(page))[0]).toMatchObject({ title: 'Photosynthesis', mode: 'summary' });
  await expect(page.locator('#card-content-wrapper .summary-bullet-item')).toHaveCount(3);
});

test('opening a saved deck does not interrupt the one being written', async ({ page }) => {
  await openSite(page, { delay: 800 });
  await generateFromText(page);
  await page.locator('.library-card-open').first().click();
  await expect(page.locator('.toast', { hasText: 'still being written' })).toBeVisible();
  await expect(page.locator('#card-loading-state')).toBeVisible();
  await expect(page.locator('#deck-title-display')).toHaveText('Photosynthesis');
});

test('undoing "Clear all" keeps a deck made in the meantime', async ({ page }) => {
  await openSite(page);
  await page.locator('#clear-history-btn').click();
  await expect(page.locator('.library-card')).toHaveCount(0);
  await generateFromText(page);
  await expect(page.locator('.library-card')).toHaveCount(1);
  await page.locator('.toast-action', { hasText: 'Undo' }).click();
  await expect(page.locator('.library-card')).toHaveCount(2);
  expect((await saved(page)).map((d) => d.title)).toEqual(['Photosynthesis', 'Cell biology']);
});

test('a saved deck with an impossible date does not break the library', async ({ page }) => {
  await openSite(page);
  await page.evaluate((key) => {
    const decks = JSON.parse(localStorage.getItem(key));
    decks[0].timestamp = 1e18;
    localStorage.setItem(key, JSON.stringify(decks));
  }, HISTORY);
  await page.reload();
  await expect(page.locator('.library-card')).toHaveCount(1);
});

test('text copied from Word is pasted as text, a screenshot as an image', async ({ page }) => {
  await openSite(page);
  await page.locator('#tab-text').click();
  const paste = (withText) => page.evaluate((text) => {
    const clipboardData = new DataTransfer();
    if (text) clipboardData.setData('text/plain', 'Copied notes');
    clipboardData.items.add(new File([new Uint8Array(8)], 'picture.png', { type: 'image/png' }));
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    document.getElementById('text-input-field').dispatchEvent(event);
    return event.defaultPrevented;
  }, withText);
  expect(await paste(true)).toBe(false);
  await expect(page.locator('#text-workplace')).toBeVisible();
  expect(await paste(false)).toBe(true);
  await expect(page.locator('#drop-zone-preview')).toBeVisible();
});

test('study mode never grades a card that has not been shown', async ({ page }) => {
  await openSite(page);
  await page.locator('#review-btn').click();
  await expect(page.locator('#review-count')).toHaveText('1/4');
  await page.evaluate(() => {
    document.getElementById('review-good').click();
    document.getElementById('review-good').click();
  });
  await expect(page.locator('#review-question')).toHaveText('Where is DNA stored?');
  await expect(page.locator('#review-count')).toHaveText('2/4');
});

test('the first tap after a swipe flips the next card', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch only.');
  await openSite(page);
  await page.locator('#review-btn').click();
  const box = await page.locator('#review-card').boundingBox();
  const y = box.y + 100;
  const touch = await page.context().newCDPSession(page);
  const send = (type, points) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await send('touchStart', [{ x: 100, y }]);
  for (let x = 120; x <= 260; x += 20) await send('touchMove', [{ x, y }]);
  await send('touchEnd', []);
  await expect(page.locator('#review-question')).toHaveText('Where is DNA stored?');
  await expect(page.locator('#review-card')).not.toHaveClass(/is-flipped|swipe/);
  // Chrome itself drops taps for a moment after a swipe.
  await page.waitForTimeout(600);
  await page.touchscreen.tap(195, y);
  await expect(page.locator('#review-card')).toHaveClass(/is-flipped/);
});
