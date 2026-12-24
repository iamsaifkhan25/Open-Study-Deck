// Guest limits through the real handlers: per-browser cookie, network and
// site caps, and the fail-closed spending guard.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { onRequestPost } from '../functions/api/generate-study-deck.js';
import { onRequestGet } from '../functions/api/public-config.js';
import { getGuestLimits, normalizeIp } from '../functions/_lib/quota.js';

const DECK = { title: 'T', subtitle: 'S', bullets: [{ label: 'A', content: 'B' }], takeaway: 'C' };

function makeEnv(overrides = {}) {
  const store = new Map();
  return {
    GUEST_MODE_ENABLED: 'true',
    GEMINI_API_KEY: 'key',
    GEMINI_GUEST_MODEL: 'test-model',
    TURNSTILE_SITE_KEY: 'site',
    TURNSTILE_SECRET_KEY: 'secret',
    RATE_LIMIT_SALT: 'salt',
    GUEST_DAILY_LIMIT: '2',
    GUEST_USAGE: {
      store,
      async get(key) { return store.get(key) ?? null; },
      async put(key, value) { store.set(key, value); }
    },
    ...overrides
  };
}

const headers = (cookie, ip) => ({ 'CF-Connecting-IP': ip, ...(cookie ? { Cookie: cookie } : {}) });

async function visit(env, cookie, ip = '203.0.113.7') {
  const res = await onRequestGet({ env, request: new Request('https://example.test/api/public-config', { headers: headers(cookie, ip) }) });
  const setCookie = res.headers.get('Set-Cookie');
  return { body: await res.json(), setCookie, cookie: setCookie && setCookie.split(';')[0] };
}

async function generate(env, cookie, ip = '203.0.113.7') {
  const res = await onRequestPost({
    env,
    request: new Request('https://example.test/api/generate-study-deck', {
      method: 'POST',
      headers: headers(cookie, ip),
      body: JSON.stringify({ mode: 'summary', inputType: 'text', text: 'Notes', turnstileToken: 't' })
    })
  });
  const body = await res.json();
  return { status: res.status, code: body.error?.code, usage: body.usage, setCookie: res.headers.get('Set-Cookie') };
}

describe('guest quotas', () => {
  const realFetch = global.fetch;
  const realError = console.error;
  let geminiCalls;
  let geminiOk;

  beforeEach(() => {
    geminiCalls = 0;
    geminiOk = true;
    console.error = () => {};
    global.fetch = async (url) => {
      if (String(url).includes('siteverify')) return Response.json({ success: true });
      geminiCalls += 1;
      if (!geminiOk) return Response.json({ error: { status: 'INTERNAL', message: 'x' } }, { status: 500 });
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(DECK) }] } }] });
    };
  });
  afterEach(() => {
    global.fetch = realFetch;
    console.error = realError;
  });

  test('two browsers on one IP each get their own allowance', async () => {
    const env = makeEnv();
    const a = await visit(env);
    const b = await visit(env);
    assert.match(a.setCookie, /HttpOnly; SameSite=Strict; Secure$/);
    assert.equal((await generate(env, a.cookie)).usage.remaining, 1);
    assert.equal((await generate(env, a.cookie)).usage.remaining, 0);
    assert.equal((await generate(env, a.cookie)).code, 'GUEST_DAILY_LIMIT_REACHED');
    assert.equal((await generate(env, b.cookie)).status, 200);
  });

  test('page load reports what is really left, without a new cookie', async () => {
    const env = makeEnv();
    const first = await visit(env);
    assert.equal(first.body.guestRemaining, 2);
    await generate(env, first.cookie);
    await generate(env, first.cookie);
    const again = await visit(env, first.cookie);
    assert.equal(again.setCookie, null);
    assert.equal(again.body.guestRemaining, 0);
    assert.equal(again.body.guestLimitCode, 'GUEST_DAILY_LIMIT_REACHED');
    assert.ok(Date.parse(again.body.guestResetsAt) > Date.now());
  });

  test('missing and forged cookies share one bucket per IP and are given a real cookie', async () => {
    const env = makeEnv();
    const forged = `osd_guest=${crypto.randomUUID()}.${'a'.repeat(64)}`;
    const first = await generate(env, null);
    assert.equal(first.status, 200);
    assert.match(first.setCookie, /^osd_guest=/);
    assert.equal((await generate(env, forged)).status, 200);
    assert.equal((await generate(env, null)).code, 'GUEST_DAILY_LIMIT_REACHED');
  });

  test('clearing cookies is bounded by the network limit', async () => {
    const env = makeEnv({ GUEST_NETWORK_DAILY_LIMIT: '3' });
    for (let i = 0; i < 3; i += 1) assert.equal((await generate(env, (await visit(env)).cookie)).status, 200);
    assert.equal((await generate(env, (await visit(env)).cookie)).code, 'GUEST_NETWORK_LIMIT_REACHED');
    assert.equal((await generate(env, null, '198.51.100.1')).status, 200);
  });

  test('the site cap counts failed attempts and stops further Gemini calls', async () => {
    const env = makeEnv({ GUEST_SITE_DAILY_LIMIT: '2' });
    geminiOk = false;
    await generate(env, null, '198.51.100.1');
    await generate(env, null, '198.51.100.2');
    const calls = geminiCalls;
    assert.equal((await generate(env, null, '198.51.100.3')).code, 'GUEST_SITE_LIMIT_REACHED');
    assert.equal(geminiCalls, calls);
    assert.equal([...env.GUEST_USAGE.store.keys()].some((k) => k.startsWith('guest:')), false, 'failures cost visitors nothing');
  });

  test('refuses to generate when attempts cannot be recorded', async () => {
    const env = makeEnv();
    env.GUEST_USAGE.put = async () => { throw new Error('KV write limit'); };
    assert.equal((await generate(env, null)).code, 'GUEST_COUNTER_UNAVAILABLE');
    assert.equal(geminiCalls, 0);
  });

  test('works without a salt: no cookie, per-IP allowance only', async () => {
    const env = makeEnv({ RATE_LIMIT_SALT: undefined });
    assert.equal((await visit(env)).setCookie, null);
    assert.equal((await generate(env, null)).status, 200);
  });

  test('limits: defaults, invalid values, and a network limit never below the visitor limit', () => {
    assert.deepEqual(getGuestLimits({}), { visitor: 5, network: 50, site: 300 });
    assert.deepEqual(getGuestLimits({ GUEST_DAILY_LIMIT: '0', GUEST_SITE_DAILY_LIMIT: 'abc' }), { visitor: 5, network: 50, site: 300 });
    assert.equal(getGuestLimits({ GUEST_DAILY_LIMIT: '20', GUEST_NETWORK_DAILY_LIMIT: '10' }).network, 20);
  });

  test('IPv6 addresses are grouped by /64', () => {
    assert.equal(normalizeIp('2001:db8:1:2:aaaa::1'), '2001:db8:1:2');
    assert.equal(normalizeIp('2001:0DB8:0001:0002:ffff:0:0:9'), '2001:db8:1:2');
    assert.equal(normalizeIp('2001:db8::1'), '2001:db8:0:0');
    assert.equal(normalizeIp('203.0.113.7'), '203.0.113.7');
  });
});
