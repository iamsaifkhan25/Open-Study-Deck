// Visual regression: key screens in light and dark, desktop and mobile.
// Baselines live in e2e/__screenshots__/. After an intended design change,
// re-record them with `npm run test:visual:update` and review the diffs.
import { test, expect } from '@playwright/test';
import {
  DECKS, chunk, blockThirdParties, mockPublicConfig, stubTurnstile, mockGuestGeneration,
  seedStorage, libraryRecords, pasteNotes
} from './helpers.js';

// A fixed clock keeps "5 min ago" and date groups stable.
const NOW = new Date('2026-06-15T10:00:00Z').getTime();

async function setUp(page, { scheme = 'light', history = false, cardTheme = 'aura-mesh' } = {}) {
  await page.clock.setFixedTime(NOW);
  await blockThirdParties(page);
  await mockPublicConfig(page);
  await stubTurnstile(page, { autoSolve: false });
  const values = {
    openstudydeck_theme_mode: scheme,
    openstudydeck_pref_theme: cardTheme,
    // Analytics choice made, so the consent panel stays out of the shot.
    openstudydeck_analytics_consent: 'denied',
    openstudydeck_analytics_consent_version: '1',
    openstudydeck_support_nudged: '1'
  };
  if (history) values.openstudydeck_history = libraryRecords(NOW);
  await seedStorage(page, values);
}

// Section shots hide fixed chrome; full-viewport shots keep it.
const SECTION = { stylePath: new URL('./section-shot.css', import.meta.url).pathname };

// Puts an element's top edge on a whole pixel near the top of the viewport,
// so fractional layout sizes always round the same way.
async function alignTop(locator) {
  await locator.evaluate((el) => {
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: Math.max(0, Math.floor(top) - 80), behavior: 'instant' });
  });
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  // Let reveal-on-scroll and view transitions finish.
  await page.waitForTimeout(150);
}

for (const scheme of ['light', 'dark']) {
  test.describe(`${scheme} mode`, () => {
    test('home hero', async ({ page }) => {
      await setUp(page, { scheme });
      await page.goto('/');
      await settle(page);
      await expect(page).toHaveScreenshot(`home-hero-${scheme}.png`);
    });

    test('studio with a deck', async ({ page }) => {
      await setUp(page, { scheme, history: true });
      await page.goto('/#studio');
      await expect(page.locator('#card-content-wrapper .flashcard-item')).toHaveCount(4);
      await settle(page);
      await expect(page.locator('#studio')).toHaveScreenshot(`studio-deck-${scheme}.png`, SECTION);
    });

    test('library', async ({ page }) => {
      await setUp(page, { scheme, history: true });
      await page.goto('/#library');
      await expect(page.locator('#history-list .library-card')).toHaveCount(2);
      await settle(page);
      await expect(page.locator('#library')).toHaveScreenshot(`library-${scheme}.png`, SECTION);
    });

    test('review dialog', async ({ page }) => {
      await setUp(page, { scheme, history: true });
      await page.goto('/#studio');
      await page.locator('#review-btn').click();
      await expect(page.locator('#review-dialog')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`review-${scheme}.png`);
    });

    test('about page', async ({ page }) => {
      await setUp(page, { scheme });
      await page.goto('/about');
      await settle(page);
      await expect(page).toHaveScreenshot(`about-${scheme}.png`);
    });

    test('404 page', async ({ page }) => {
      await setUp(page, { scheme });
      await page.goto('/404');
      await settle(page);
      await expect(page).toHaveScreenshot(`404-${scheme}.png`);
    });
  });
}

test('FAQ', async ({ page }) => {
  await setUp(page);
  await page.goto('/#faq');
  await settle(page);
  await expect(page.locator('#faq')).toHaveScreenshot('faq-light.png', SECTION);
});

test('streaming preview, mid-stream', async ({ page }) => {
  await setUp(page);
  await stubTurnstile(page); // solve at once
  // About half the deck arrives, then the stream stays open.
  const half = chunk(JSON.stringify(DECKS.summary), 180)[0];
  await mockGuestGeneration(page, { events: [['delta', { text: half }]], delayMs: 0, hold: true });
  await page.goto('/#studio');
  await pasteNotes(page);
  await page.locator('#generate-btn').click();
  await expect(page.locator('#study-card')).toHaveClass(/is-streaming/);
  await expect(page.locator('#card-content-wrapper .summary-bullet-item').first()).toBeVisible();
  await settle(page);
  await alignTop(page.locator('#studio-output'));
  await expect(page.locator('#studio-output')).toHaveScreenshot('studio-streaming.png', SECTION);
});

test.describe('card themes', () => {
  test.skip(({ isMobile }) => isMobile, 'Themes are checked once, on desktop.');
  for (const cardTheme of ['aura-mesh', 'cyber-midnight', 'sunset-glow', 'minimal-grid']) {
    test(cardTheme, async ({ page }) => {
      await setUp(page, { history: true, cardTheme });
      await page.goto('/#studio');
      await page.locator('#history-list .library-card').filter({ hasText: DECKS.summary.title }).locator('.library-card-open').click();
      await expect(page.locator('#card-content-wrapper .summary-bullet-item')).toHaveCount(3);
      await settle(page);
      await alignTop(page.locator('#card-canvas'));
      await expect(page.locator('#card-canvas')).toHaveScreenshot(`card-${cardTheme}.png`, SECTION);
    });
  }
});
