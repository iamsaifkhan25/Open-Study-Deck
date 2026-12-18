import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const GTAG_SRC = 'https://www.googletagmanager.com/gtag/js?id=G-LTBKKM734X';
const CONSENT_KEY = 'openstudydeck_analytics_consent';
const VERSION_KEY = 'openstudydeck_analytics_consent_version';

let importCounter = 0;
// A fresh module instance per test (module state: loaded flag, panel).
// Imported while `document` is undefined, so it does not self-initialize.
async function freshModule() {
  importCounter += 1;
  return import(`../analytics-consent.js?case=${importCounter}`);
}

function createDom({ stored = null } = {}) {
  const doc = { listeners: {}, activeElement: null, cookie: '', readyState: 'complete' };
  function el(tag) {
    return {
      tagName: tag.toUpperCase(),
      children: [],
      attrs: {},
      listeners: {},
      className: '',
      textContent: '',
      parent: null,
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
      remove() {
        if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
        this.parent = null;
      },
      querySelector(selector) {
        if (selector !== '.analytics-consent-actions button') throw new Error(`unsupported selector ${selector}`);
        const actions = find(this, (n) => (n.className || '').includes('analytics-consent-actions'));
        return actions ? actions.children.find((c) => c.tagName === 'BUTTON') || null : null;
      },
      focus() { doc.activeElement = this; },
      click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {} }); }
    };
  }
  doc.createElement = el;
  doc.createTextNode = (text) => ({ text, textContent: text });
  doc.head = el('head');
  doc.body = el('body');
  doc.addEventListener = (t, fn) => { (doc.listeners[t] ||= []).push(fn); };
  doc.dispatch = (t, event) => { for (const fn of doc.listeners[t] || []) fn(event); };

  const store = new Map();
  if (stored) { store.set(CONSENT_KEY, stored); store.set(VERSION_KEY, '1'); }
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
  const win = {};
  const loc = { origin: 'https://example.test', pathname: '/privacy', hostname: 'example.test', search: '?q=private', hash: '#x' };

  for (const [name, value] of Object.entries({ document: doc, window: win, localStorage: storage, location: loc })) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return { doc, win, store };
}

afterEach(() => {
  for (const name of ['document', 'window', 'localStorage', 'location']) {
    delete globalThis[name];
  }
});

function find(node, pred) {
  for (const child of node.children || []) {
    if (pred(child)) return child;
    const hit = find(child, pred);
    if (hit) return hit;
  }
  return null;
}

const scripts = (doc) => doc.head.children.filter((n) => n.tagName === 'SCRIPT');
const panel = (doc) => doc.body.children.find((n) => n.className === 'analytics-consent-banner') || null;
const calls = (win) => (win.dataLayer || []).map((args) => Array.from(args));
const events = (win) => calls(win).filter((c) => c[0] === 'event');
const statusOf = (p) => find(p, (n) => n.attrs && 'data-analytics-status' in n.attrs).textContent;
const button = (p, label) => find(p, (n) => n.tagName === 'BUTTON' && n.textContent === label);
const openPreferences = (doc) => {
  const trigger = {};
  doc.dispatch('click', { target: { closest: (sel) => (sel === '[data-analytics-preferences-trigger]' ? trigger : null) }, preventDefault() {} });
};

describe('configuration and precedence', () => {
  test('only the exact value "true" enables loading without a prior choice', async () => {
    const m = await freshModule();
    assert.equal(m.isLoadWithoutConsentEnabled('true'), true);
    for (const v of [undefined, '', 'false', 'TRUE', 'True', '1', 'yes', ' true', true]) {
      assert.equal(m.isLoadWithoutConsentEnabled(v), false, String(v));
    }
  });

  test('Decline wins over Allow and the deployment setting', async () => {
    const m = await freshModule();
    assert.equal(m.shouldLoadAnalytics('denied', true), false);
    assert.equal(m.shouldLoadAnalytics('denied', false), false);
    assert.equal(m.shouldLoadAnalytics('granted', false), true);
    assert.equal(m.shouldLoadAnalytics('granted', true), true);
    assert.equal(m.shouldLoadAnalytics(null, true), true);
    assert.equal(m.shouldLoadAnalytics(null, false), false);
  });

  test('without Vite the module defaults to off', async () => {
    const m = await freshModule();
    const { doc, win } = createDom();
    m.initializeAnalyticsConsent();
    assert.equal(scripts(doc).length, 0);
    assert.equal(win.dataLayer, undefined);
  });
});

describe('event payloads', () => {
  test('only allow-listed events and identifier values pass', async () => {
    const m = await freshModule();
    assert.equal(m.sanitizeAnalyticsEvent('page_text', { text: 'x' }), null);
    assert.equal(m.sanitizeAnalyticsEvent('deck_content', {}), null);
    assert.deepEqual(
      m.sanitizeAnalyticsEvent('generation_started', {
        access_mode: 'byok', study_mode: 'flashcards', input_type: 'text',
        prompt: 'My lecture notes', api_key: 'AIza-secret', email: 'a@b.c'
      }),
      { name: 'generation_started', params: { access_mode: 'byok', study_mode: 'flashcards', input_type: 'text' } }
    );
    assert.deepEqual(
      m.sanitizeAnalyticsEvent('theme_selected', { theme_name: 'aura-mesh' }).params,
      { theme_name: 'aura-mesh' }
    );
    for (const bad of ['Has spaces', 'a@b.c', 'x'.repeat(41), '', 'UPPER', 42, null, { a: 1 }]) {
      assert.deepEqual(m.sanitizeAnalyticsEvent('generation_failed', { failure_category: bad }).params, {}, String(bad));
    }
  });
});

describe('review and delivery events', () => {
  test('review events pass with band parameters only', async () => {
    const m = await freshModule();
    assert.deepEqual(
      m.sanitizeAnalyticsEvent('review_started', { review_scope: 'due', deck_size: '6-10', card_count: 8, deck_title: 'Biology' }),
      { name: 'review_started', params: { review_scope: 'due', deck_size: '6-10' } }
    );
    assert.deepEqual(
      m.sanitizeAnalyticsEvent('review_completed', { deck_size: '21-plus', score_band: '76-100' }).params,
      { deck_size: '21-plus', score_band: '76-100' }
    );
    assert.deepEqual(
      m.sanitizeAnalyticsEvent('review_abandoned', { deck_size: '1-5', progress_band: '0-25', question: 'What is DNA?' }).params,
      { deck_size: '1-5', progress_band: '0-25' }
    );
  });

  test('generation_succeeded may say whether the deck was streamed', async () => {
    const m = await freshModule();
    assert.deepEqual(
      m.sanitizeAnalyticsEvent('generation_succeeded', { access_mode: 'guest', delivery: 'stream' }).params,
      { access_mode: 'guest', delivery: 'stream' }
    );
  });
});

describe('page-load behaviour', () => {
  test('default deployment, no choice: no banner, no tag, no events', async () => {
    const m = await freshModule();
    const { doc, win } = createDom();
    m.initializeAnalyticsConsent({ loadWithoutConsent: false });
    assert.equal(panel(doc), null, 'no banner on a fresh visit');
    assert.equal(doc.body.children.length, 0);
    assert.equal(scripts(doc).length, 0);
    m.trackAnalyticsEvent('study_mode_selected', { study_mode: 'summary' });
    assert.equal(win.dataLayer, undefined);
  });

  test('direct loading, no choice: tag loads exactly once with ads off', async () => {
    const m = await freshModule();
    const { doc, win } = createDom();
    m.initializeAnalyticsConsent({ loadWithoutConsent: true });
    m.initializeAnalyticsConsent({ loadWithoutConsent: true });
    m.loadGoogleAnalytics();
    assert.equal(panel(doc), null, 'no banner');
    assert.equal(scripts(doc).length, 1);
    assert.equal(scripts(doc)[0].src, GTAG_SRC);
    assert.equal(scripts(doc)[0].async, true);

    const c = calls(win);
    assert.deepEqual(c.find((x) => x[0] === 'consent'), ['consent', 'default', {
      ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted'
    }]);
    const config = c.find((x) => x[0] === 'config');
    assert.equal(config[1], 'G-LTBKKM734X');
    assert.equal(config[2].allow_google_signals, false);
    assert.equal(config[2].allow_ad_personalization_signals, false);
    assert.equal(config[2].page_location, 'https://example.test/privacy', 'no query or fragment');
    assert.equal(c.filter((x) => x[0] === 'config').length, 1, 'configured once');

    m.trackAnalyticsEvent('generation_succeeded', { access_mode: 'guest', study_mode: 'eli5', input_type: 'text', deck: 'secret' });
    assert.deepEqual(events(win), [['event', 'generation_succeeded', { access_mode: 'guest', study_mode: 'eli5', input_type: 'text' }]]);
  });

  test('direct loading with a saved Decline: no tag and no events', async () => {
    const m = await freshModule();
    const { doc, win } = createDom({ stored: 'denied' });
    m.initializeAnalyticsConsent({ loadWithoutConsent: true });
    assert.equal(scripts(doc).length, 0);
    m.trackAnalyticsEvent('study_mode_selected', { study_mode: 'summary' });
    assert.equal(win.dataLayer, undefined);
    assert.equal(panel(doc), null);
  });

  test('saved Allow loads once even without direct loading', async () => {
    const m = await freshModule();
    const { doc, win } = createDom({ stored: 'granted' });
    m.initializeAnalyticsConsent({ loadWithoutConsent: false });
    assert.equal(scripts(doc).length, 1);
    m.trackAnalyticsEvent('deck_exported', { export_type: 'png', study_mode: 'notes' });
    assert.equal(events(win).length, 1);
  });
});

describe('Analytics Preferences', () => {
  test('opens from the footer link and Allow loads the tag once', async () => {
    const m = await freshModule();
    const { doc, win, store } = createDom();
    m.initializeAnalyticsConsent({ loadWithoutConsent: false });

    openPreferences(doc);
    const p = panel(doc);
    assert.ok(p, 'panel opened');
    assert.equal(p.attrs['aria-label'], 'Analytics preferences');
    assert.match(statusOf(p), /off/i);
    assert.equal(doc.activeElement, button(p, 'Decline'), 'focus moves to the first choice');

    button(p, 'Allow Analytics').click();
    assert.equal(panel(doc), null, 'closes after a choice');
    assert.equal(store.get(CONSENT_KEY), 'granted');
    assert.equal(scripts(doc).length, 1);

    openPreferences(doc);
    assert.match(statusOf(panel(doc)), /on because you allowed/i);
    button(panel(doc), 'Allow Analytics').click();
    assert.equal(scripts(doc).length, 1, 'still loaded once');
    m.trackAnalyticsEvent('input_mode_selected', { input_type: 'image' });
    assert.equal(events(win).length, 1);
  });

  test('Decline after direct loading stops events and disables the tag', async () => {
    const m = await freshModule();
    const { doc, win, store } = createDom();
    m.initializeAnalyticsConsent({ loadWithoutConsent: true });
    openPreferences(doc);
    assert.match(statusOf(panel(doc)), /on for this site/i);
    button(panel(doc), 'Decline').click();

    assert.equal(store.get(CONSENT_KEY), 'denied');
    assert.equal(win['ga-disable-G-LTBKKM734X'], true);
    assert.deepEqual(calls(win).at(-1), ['consent', 'update', { analytics_storage: 'denied' }]);
    m.trackAnalyticsEvent('study_mode_selected', { study_mode: 'summary' });
    assert.equal(events(win).length, 0);
  });

  test('the panel closes from its close button, Escape, or the link again', async () => {
    const m = await freshModule();
    const { doc, store } = createDom();
    m.initializeAnalyticsConsent({ loadWithoutConsent: false });

    openPreferences(doc);
    button(panel(doc), '×').click();
    assert.equal(panel(doc), null);

    openPreferences(doc);
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(panel(doc), null);

    openPreferences(doc);
    openPreferences(doc);
    assert.equal(panel(doc), null, 'link toggles the panel');
    assert.equal(store.has(CONSENT_KEY), false, 'closing records no choice');
    assert.equal(scripts(doc).length, 0);
  });
});

describe('pages', () => {
  const pages = ['index', 'about', 'contact', 'projects', 'privacy', 'terms', '404', '500'];
  for (const page of pages) {
    test(`${page}.html loads the shared module and keeps the preferences link`, () => {
      const html = readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
      assert.equal((html.match(/<script type="module" src="analytics-consent\.js"><\/script>/g) || []).length, 1);
      assert.match(html, /data-analytics-preferences-trigger>Analytics Preferences</);
      assert.doesNotMatch(html, /googletagmanager\.com/, 'no second tag initializer');
      assert.doesNotMatch(html, /(on|via|see) the consent banner|banner shown/i, 'no copy says a banner appears');
    });
  }
});
