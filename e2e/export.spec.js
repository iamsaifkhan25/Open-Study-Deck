// Exports of a generated deck: the PNG layout must show every answer
// without overlap, and line breaks in model text must survive.
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  blockThirdParties, mockPublicConfig, mockGeminiStream, seedStorage, pasteNotes, chooseMode
} from './helpers.js';

const DECK = {
  title: 'Glycolysis',
  subtitle: 'Source: https://example.com/a/very/long/path/to/some_lecture_notes_file_name_v2.pdf',
  cards: [
    { question: 'List the three phases?', answer: 'Step 1: Energy investment.\nStep 2: Cleavage.\nStep 3: Energy payoff.' },
    { question: '#1 product of glycolysis?', answer: 'Pyruvate.' },
    { question: 'Net ATP?', answer: 'Two.' }
  ]
};

test.beforeEach(async ({ page }) => {
  await blockThirdParties(page);
  await mockPublicConfig(page, { guestModeEnabled: false, turnstileSiteKey: null });
  await seedStorage(page, {
    openstudydeck_access_mode: 'byok',
    openstudydeck_api_key: 'AIzaTEST-not-a-real-key-000000000000000'
  });
  await mockGeminiStream(page, DECK);
  await page.goto('/#studio');
  await chooseMode(page, 'flashcards');
  await pasteNotes(page);
  await page.locator('#generate-btn').click();
  await expect(page.locator('#card-content-wrapper .flashcard-item')).toHaveCount(3);
});

test('export layout stacks each answer under its question', async ({ page }) => {
  const canvas = page.locator('#card-canvas');
  await canvas.evaluate((el) => el.classList.add('is-exporting'));

  const boxes = await canvas.evaluate((el) => Array.from(el.querySelectorAll('.flashcard-item')).map((item) => {
    const rect = (sel) => item.querySelector(sel).getBoundingClientRect();
    const front = rect('.flashcard-front');
    const back = rect('.flashcard-back');
    const card = item.getBoundingClientRect();
    return { front, back, card, backVisible: getComputedStyle(item.querySelector('.flashcard-back')).visibility !== 'hidden' };
  }));
  for (const { front, back, card, backVisible } of boxes) {
    expect(backVisible).toBe(true);
    expect(back.height).toBeGreaterThan(0);
    expect(back.top).toBeGreaterThanOrEqual(front.bottom - 1); // below, not on top
    expect(back.bottom).toBeLessThanOrEqual(card.bottom + 1);
  }

  // No content pokes out of the card, even the long source URL.
  const overflowing = await canvas.evaluate((el) => {
    const edge = el.getBoundingClientRect().right;
    return Array.from(el.querySelectorAll('#card-content-wrapper *')).filter((n) => n.getBoundingClientRect().right > edge + 1).map((n) => n.className + ':' + n.getBoundingClientRect().right + '>' + edge);
  });
  expect(overflowing).toEqual([]);
  await canvas.evaluate((el) => el.classList.remove('is-exporting'));
});

test('line breaks in answers are kept on screen and in the PNG export', async ({ page }) => {
  const answer = page.locator('#card-content-wrapper .flashcard-item').first().locator('.flashcard-back .flashcard-text');
  const lineHeight = await answer.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  const height = await answer.evaluate((el) => {
    el.closest('.card-canvas').classList.add('is-exporting');
    const h = el.getBoundingClientRect().height;
    el.closest('.card-canvas').classList.remove('is-exporting');
    return h;
  });
  expect(height).toBeGreaterThanOrEqual(lineHeight * 3 - 1);

  await page.locator('#export-menu-trigger').click();
  const download = page.waitForEvent('download');
  await page.locator('#export-png-btn').click();
  const file = await (await download).path();
  const png = await readFile(file);
  expect(png.subarray(1, 4).toString()).toBe('PNG');
  expect(png.readUInt32BE(20)).toBeGreaterThan(png.readUInt32BE(16) / 2); // tall enough to hold answers
});

test('markdown and anki exports keep cards separate', async ({ page }) => {
  await page.locator('#export-menu-trigger').click();
  let download = page.waitForEvent('download');
  await page.locator('[data-export="markdown"]').click();
  const md = await readFile(await (await download).path(), 'utf8');
  expect(md).toContain('**A:** Step 1: Energy investment.  \nStep 2: Cleavage.  \nStep 3: Energy payoff.');
  expect(md).toContain('**Q:** \\#1 product of glycolysis?');

  await page.locator('#export-menu-trigger').click();
  download = page.waitForEvent('download');
  await page.locator('[data-export="anki"]').click();
  const csv = await readFile(await (await download).path(), 'utf8');
  expect(csv).toContain('"#1 product of glycolysis?",Pyruvate.,glycolysis');
  expect(csv).toContain('"Step 1: Energy investment.\nStep 2: Cleavage.\nStep 3: Energy payoff."');
  expect(csv).toContain('Net ATP?,Two.,glycolysis');
});
