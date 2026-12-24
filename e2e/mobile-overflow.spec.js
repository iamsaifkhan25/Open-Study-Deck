// The studio must fit the screen on phones. Cloudflare's Turnstile widget is
// at least 300px wide (150px when compact), which used to stretch the page.
import { test, expect } from '@playwright/test';
import { blockThirdParties, mockPublicConfig } from './helpers.js';

const WIDGET = `
  window.turnstile = {
    render(container, options) {
      window.__turnstileSize = options.size;
      const el = document.createElement('div');
      el.id = 'widget';
      el.style.cssText = options.size === 'compact'
        ? 'width:150px;height:140px'
        : 'width:100%;min-width:300px;height:65px';
      container.appendChild(el);
      return 'stub-widget';
    },
    reset() {},
    remove() {}
  };`;

// A phone's scrollbar floats over the page; a desktop one takes up width.
test.skip(({ isMobile }) => !isMobile, 'Phone widths only.');

for (const [width, size] of [[320, 'compact'], [360, 'compact'], [375, 'flexible'], [390, 'flexible']]) {
  test(`the verification widget fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await blockThirdParties(page);
    await mockPublicConfig(page);
    await page.route(/challenges\.cloudflare\.com/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/javascript', body: WIDGET }));
    await page.goto('/#studio');
    await expect(page.locator('#widget')).toBeVisible();

    expect(await page.evaluate(() => window.__turnstileSize)).toBe(size);
    const fit = await page.evaluate((width) => {
      const box = document.querySelector('#access-mode-bar').getBoundingClientRect();
      const widget = document.querySelector('#widget').getBoundingClientRect();
      return {
        page: document.documentElement.scrollWidth <= width,
        widget: widget.left >= box.left && widget.right <= box.right,
        inset: innerWidth < 370 ? widget.left - box.left >= 16 : true
      };
    }, width);
    expect(fit).toEqual({ page: true, widget: true, inset: true });
  });
}

for (const path of ['/about', '/contact', '/privacy', '/terms', '/projects']) {
  test(`${path} fits a 320px screen`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await blockThirdParties(page);
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
