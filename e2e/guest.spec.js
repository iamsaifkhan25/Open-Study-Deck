// Guest mode, end to end in the browser: config, Turnstile, streaming,
// the JSON fallback, quota, errors and the retry reset. The server side
// of the same contract is covered by tests/generate-study-deck*.test.js.
import { test, expect } from '@playwright/test';
import {
  DECKS, guestStreamEvents, blockThirdParties, mockPublicConfig, stubTurnstile,
  mockGuestGeneration, pasteNotes, chooseMode, toast
} from './helpers.js';

test.beforeEach(async ({ page }) => {
  await blockThirdParties(page);
});

async function openStudio(page) {
  await page.goto('/#studio');
  await expect(page.locator('#guest-panel')).toBeVisible();
  await expect(page.locator('#guest-quota-text')).toHaveText('Up to 5 free generations today');
}

test.describe('guest mode — available', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicConfig(page);
    await stubTurnstile(page);
  });

  test('streams a deck into the canvas, then saves it and updates the quota', async ({ page }) => {
    await mockGuestGeneration(page, { events: guestStreamEvents(DECKS.summary, { size: 12 }), delayMs: 60 });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    // The preview is visible while the reply is still arriving.
    const card = page.locator('#study-card');
    await expect(card).toHaveClass(/is-streaming/);
    await expect(page.locator('#generate-btn')).toContainText('Writing…');
    await expect(page.locator('#card-content-wrapper .card-main-title')).toHaveText(DECKS.summary.title);

    // Then the validated deck replaces it.
    await expect(card).not.toHaveClass(/is-streaming/);
    await expect(page.locator('#card-content-wrapper .summary-bullet-item')).toHaveCount(3);
    await expect(page.locator('#card-content-wrapper .takeaway-text')).toHaveText(DECKS.summary.takeaway);
    await expect(toast(page, 'success')).toContainText('Deck ready');
    await expect(page.locator('#history-list .library-card')).toHaveCount(1);
    await expect(page.locator('#guest-quota-text')).toHaveText('4 free generations left today');
    await expect(page.locator('#guest-quota-count')).toHaveText('4/5');

    const [request] = await page.evaluate(() => window.__guestRequests);
    expect(request.accept).toContain('text/event-stream');
    expect(request.body).toMatchObject({ mode: 'summary', inputType: 'text', turnstileToken: 'test-turnstile-token' });
    expect(request.body).not.toHaveProperty('model');
    // The widget is reset so the next generation needs a fresh token.
    expect(await page.evaluate(() => window.__turnstileResets)).toBeGreaterThan(0);
  });

  test('a reset event clears the preview and the retried deck is what gets saved', async ({ page }) => {
    const partial = JSON.stringify({ title: 'First try', bullets: [{ label: 'Too', content: 'long' }] });
    await mockGuestGeneration(page, {
      events: [
        ['delta', { text: partial.slice(0, 40) }],
        ['reset', {}],
        ...guestStreamEvents(DECKS.summary)
      ],
      delayMs: 40
    });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    await expect(page.locator('#card-content-wrapper .card-main-title')).toHaveText(DECKS.summary.title);
    await expect(page.locator('#study-card')).not.toHaveClass(/is-streaming/);
    await expect(page.locator('#history-list .library-card')).toHaveCount(1);
    await expect(page.locator('#history-list')).not.toContainText('First try');
  });

  test('falls back to a plain JSON reply from an older server', async ({ page }) => {
    await mockGuestGeneration(page, { json: { data: DECKS.flashcards, usage: { remaining: 2, limit: 5 } } });
    await openStudio(page);
    await chooseMode(page, 'flashcards');
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    await expect(page.locator('#card-content-wrapper .flashcard-item')).toHaveCount(4);
    await expect(page.locator('#review-btn')).toBeEnabled();
    await expect(page.locator('#guest-quota-count')).toHaveText('2/5');
  });

  test('an error event shows the message, saves nothing and restores the canvas', async ({ page }) => {
    await mockGuestGeneration(page, {
      events: [
        ['delta', { text: '{"title":"Half a de' }],
        ['error', { error: { code: 'RESPONSE_TOO_LONG', message: 'The generated study deck was too large.' } }]
      ]
    });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    await expect(toast(page, 'error')).toBeVisible();
    await expect(page.locator('#card-empty-state')).toBeVisible();
    await expect(page.locator('#study-card')).not.toHaveClass(/is-streaming/);
    await expect(page.locator('#history-list .library-card')).toHaveCount(0);
    await expect(page.locator('#generate-btn')).toBeEnabled();
  });

  test('a stream that ends early is reported as a network problem', async ({ page }) => {
    await mockGuestGeneration(page, { events: [['delta', { text: '{"title":"Cut' }]] });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    await expect(toast(page, 'error')).toContainText('Network error');
    await expect(page.locator('#history-list .library-card')).toHaveCount(0);
  });

  test('daily limit: says when more arrive, with your own key as a secondary choice', async ({ page }) => {
    await mockGuestGeneration(page, {
      status: 429,
      json: { error: { code: 'GUEST_DAILY_LIMIT_REACHED', message: "Guest access has reached today's allowance.", resetsAt: '2030-01-01T00:00:00Z', usage: { remaining: 0, limit: 5 } } }
    });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    await expect(toast(page, 'info')).toContainText('More arrive at 12:00 AM');
    await expect(page.locator('#guest-quota-text')).toHaveText('No free generations left today');
    await expect(page.locator('#guest-status-message')).toContainText('More arrive at 12:00 AM');
    await page.locator('#use-own-key-btn').click();
    await expect(page.locator('#access-mode-byok')).toBeChecked();
    await expect(page.locator('#api-modal')).toBeVisible();
  });

  test('server-side validation errors arrive as JSON and are shown', async ({ page }) => {
    await mockGuestGeneration(page, {
      status: 403,
      json: { error: { code: 'TURNSTILE_FAILED', message: 'Verification failed. Please retry the challenge.' } }
    });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();
    await expect(toast(page, 'error')).toBeVisible();
    await expect(page.locator('#guest-status-message')).not.toBeEmpty();
  });
});

test.describe('guest mode — allowance on page load', () => {
  test.beforeEach(({ page }) => stubTurnstile(page));

  test('shows what is left before anything is generated', async ({ page }) => {
    await mockPublicConfig(page, { guestRemaining: 3, guestLimitCode: null, guestResetsAt: '2030-01-01T00:00:00Z' });
    await page.goto('/#studio');
    await expect(page.locator('#guest-quota-text')).toHaveText('3 free generations left today');
    await expect(page.locator('#guest-quota-count')).toHaveText('3/5');
    await expect(page.locator('#use-own-key-btn')).toBeHidden();
  });

  test('explains a used-up site allowance, and it survives the verification check', async ({ page }) => {
    await mockPublicConfig(page, { guestRemaining: 0, guestLimitCode: 'GUEST_SITE_LIMIT_REACHED', guestResetsAt: '2030-01-01T00:00:00Z' });
    await page.goto('/#studio');
    await expect(page.locator('.turnstile-stub')).toBeVisible();
    await expect(page.locator('#guest-status-message')).toContainText('Everyone’s free generations for today are used up.');
    await expect(page.locator('#use-own-key-btn')).toBeVisible();
  });

  test('your own key is chosen under advanced options, and easy to leave', async ({ page }) => {
    await mockPublicConfig(page);
    await openStudio(page);
    await expect(page.locator('#api-modal-trigger')).toBeHidden();
    await expect(page.locator('label[for="access-mode-byok"]')).toBeHidden();
    await page.locator('details.options > summary').click();
    await page.locator('label[for="access-mode-byok"]').click();
    await expect(page.locator('#byok-panel')).toBeVisible();
    await expect(page.locator('#api-modal-trigger')).toBeVisible();
    await page.locator('#use-guest-btn').click();
    await expect(page.locator('#guest-panel')).toBeVisible();
    await expect(page.locator('#access-mode-guest')).toBeChecked();
  });
});

test.describe('guest mode — blocked before sending', () => {
  test('no request is sent until the verification check is solved', async ({ page }) => {
    await mockPublicConfig(page);
    await stubTurnstile(page, { autoSolve: false });
    await mockGuestGeneration(page, { events: guestStreamEvents(DECKS.summary) });
    await openStudio(page);
    await pasteNotes(page);
    await page.locator('#generate-btn').click();

    await expect(toast(page, 'warning')).toContainText('verification');
    expect(await page.evaluate(() => window.__guestRequests.length)).toBe(0);
  });

  test('empty notes are caught in the browser', async ({ page }) => {
    await mockPublicConfig(page);
    await stubTurnstile(page);
    await mockGuestGeneration(page, { events: guestStreamEvents(DECKS.summary) });
    await openStudio(page);
    await page.locator('#tab-text').click();
    await page.locator('#generate-btn').click();
    await expect(toast(page, 'warning')).toContainText('Paste some notes');
    expect(await page.evaluate(() => window.__guestRequests.length)).toBe(0);
  });
});

test.describe('guest mode — unavailable', () => {
  test('turned off by the site owner: guest is disabled and your own key is used', async ({ page }) => {
    await mockPublicConfig(page, { guestModeEnabled: false, turnstileSiteKey: null });
    await page.goto('/#studio');
    await expect(page.locator('#access-mode-guest')).toBeDisabled();
    await expect(page.locator('#access-mode-byok')).toBeChecked();
    await expect(page.locator('#byok-panel')).toBeVisible();
  });

  test('config endpoint down: offers a retry, which recovers', async ({ page }) => {
    let fail = true;
    await page.route('**/api/public-config', (route) => (fail
      ? route.fulfill({ status: 500, body: 'error' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ guestModeEnabled: true, turnstileSiteKey: 'k', guestDailyLimit: 5 }) })));
    await stubTurnstile(page);
    await page.goto('/#studio');
    const retry = page.locator('#guest-config-retry-btn');
    await expect(retry).toBeVisible();
    await expect(page.locator('#access-mode-guest')).toBeDisabled();

    fail = false;
    await retry.click();
    await expect(page.locator('#access-mode-guest')).toBeEnabled();
    // The outage caused the switch, so guest access comes back by itself.
    await expect(page.locator('#guest-panel')).toBeVisible();
    await expect(page.locator('#guest-quota-text')).toHaveText('Up to 5 free generations today');
  });
});
