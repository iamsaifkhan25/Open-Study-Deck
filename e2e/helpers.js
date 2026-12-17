import { expect } from '@playwright/test';

// Shared fixtures for the browser tests. Everything outside the site is
// mocked: /api/*, Cloudflare Turnstile, Google Analytics and Gemini.

export const DECKS = {
  summary: {
    title: 'Photosynthesis',
    subtitle: 'How plants turn light into sugar',
    bullets: [
      { label: 'Light reactions', content: 'Chlorophyll absorbs light and splits water, releasing oxygen.' },
      { label: 'Calvin cycle', content: 'ATP and NADPH fix carbon dioxide into glucose.' },
      { label: 'Where', content: 'Both stages happen inside the chloroplast.' }
    ],
    takeaway: 'Light energy becomes chemical energy stored in glucose.'
  },
  flashcards: {
    title: 'Cell biology',
    subtitle: 'Organelles and their jobs',
    cards: [
      { question: 'What does the mitochondrion do?', answer: 'It makes ATP through cellular respiration.' },
      { question: 'Where is DNA stored?', answer: 'In the nucleus.' },
      { question: 'What do ribosomes build?', answer: 'Proteins.' },
      { question: 'What surrounds the cell?', answer: 'The cell membrane.' }
    ]
  }
};

/** One SSE event, as the guest function writes it. */
export function sseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Splits text into pieces of `size` characters. */
export function chunk(text, size = 24) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/** The guest SSE events for a successful streamed deck. */
export function guestStreamEvents(deck, { remaining = 4, limit = 5, size = 24 } = {}) {
  return [
    ...chunk(JSON.stringify(deck), size).map((text) => ['delta', { text }]),
    ['done', { data: deck, usage: { remaining, limit, resetsAt: '2030-01-01T00:00:00Z' } }]
  ];
}

/** Blocks Google Analytics and fonts/CDNs we never want to reach in tests. */
export async function blockThirdParties(page) {
  await page.route(/googletagmanager\.com|google-analytics\.com/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
}

/**
 * Serves /api/public-config. Defaults describe a site with guest mode on.
 */
export async function mockPublicConfig(page, overrides = {}) {
  await page.route('**/api/public-config', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      guestModeEnabled: true,
      turnstileSiteKey: 'test-site-key',
      guestDailyLimit: 5,
      guestModel: 'gemini-3.5-flash-lite',
      ...overrides
    })
  }));
}

/**
 * Replaces the Turnstile script with a stub. With autoSolve the widget
 * reports a token at once; otherwise it renders but never solves.
 */
export async function stubTurnstile(page, { autoSolve = true } = {}) {
  const script = `
    window.__turnstileResets = 0;
    window.turnstile = {
      render(container, options) {
        const el = document.createElement('div');
        el.className = 'turnstile-stub';
        el.textContent = 'Verification (test stub)';
        container.appendChild(el);
        ${autoSolve ? "setTimeout(() => options.callback('test-turnstile-token'), 0);" : ''}
        return 'stub-widget';
      },
      reset() { window.__turnstileResets += 1; },
      remove() {}
    };`;
  await page.route(/challenges\.cloudflare\.com/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: script }));
}

/**
 * Answers POST /api/generate-study-deck from inside the page with a
 * ReadableStream, so events arrive one by one (page.route can only send a
 * whole body at once). Requests are recorded on window.__guestRequests.
 *
 * `reply` is either { events: [[name, data], ...], delayMs, hold } for a
 * stream (hold: keep it open after the last event), or { status, json }
 * for a plain JSON reply.
 */
export async function mockGuestGeneration(page, reply) {
  await page.addInitScript((replyArg) => {
    window.__guestRequests = [];
    window.__guestReply = replyArg;
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.includes('/api/generate-study-deck')) return realFetch(input, init);
      const headers = new Headers(init.headers || {});
      window.__guestRequests.push({ accept: headers.get('Accept'), body: JSON.parse(init.body) });
      const r = window.__guestReply;
      if (r.json) {
        return new Response(JSON.stringify(r.json), { status: r.status || 200, headers: { 'Content-Type': 'application/json' } });
      }
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        async start(controller) {
          for (const [event, data] of r.events) {
            await new Promise((resolve) => setTimeout(resolve, r.delayMs ?? 30));
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          }
          if (!r.hold) controller.close();
        }
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
  }, reply);
}

/** Serves Gemini's streamGenerateContent (BYOK) as SSE chunks. */
export async function mockGeminiStream(page, deck, { size = 40 } = {}) {
  const requests = [];
  await page.route(/generativelanguage\.googleapis\.com/, async (route) => {
    const url = route.request().url();
    requests.push(url);
    if (!url.includes(':streamGenerateContent')) {
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":404}}' });
    }
    const pieces = chunk(JSON.stringify(deck), size);
    const body = pieces.map((text, i) => {
      const candidate = { content: { role: 'model', parts: [{ text }] } };
      if (i === pieces.length - 1) candidate.finishReason = 'STOP';
      return `data: ${JSON.stringify({ candidates: [candidate] })}\r\n\r\n`;
    }).join('');
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body });
  });
  return requests;
}

/** Sets localStorage before any page script runs (first load only). */
export async function seedStorage(page, values) {
  await page.addInitScript((entries) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    for (const [key, value] of Object.entries(entries)) {
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  }, values);
}

/** Saved-library records in the shape app.js writes. */
export function libraryRecords(now) {
  return [
    { id: 'deck-flash', title: DECKS.flashcards.title, subtitle: DECKS.flashcards.subtitle, mode: 'flashcards', data: DECKS.flashcards, sourceType: 'text', accessMode: 'byok', timestamp: now - 5 * 60_000 },
    { id: 'deck-sum', title: DECKS.summary.title, subtitle: DECKS.summary.subtitle, mode: 'summary', data: DECKS.summary, sourceType: 'text', accessMode: 'guest', timestamp: now - 26 * 3_600_000 }
  ];
}

export async function pasteNotes(page, text = 'Photosynthesis converts light energy into chemical energy in chloroplasts.') {
  await page.locator('#tab-text').click();
  await page.locator('#text-input-field').fill(text);
}

export async function chooseMode(page, mode) {
  // Click the visible option card, as a person would; the radio inside is
  // visually hidden.
  const radio = page.locator(`input[name="study-mode"][value="${mode}"]`);
  await page.locator('label.mode-option', { has: radio }).click();
  await expect(radio).toBeChecked();
}

export const toast = (page, type) => page.locator(`#toast-container .toast${type ? `.toast-${type}` : ''}`);
