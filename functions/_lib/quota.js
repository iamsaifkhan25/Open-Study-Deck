/* ==========================================================================
   GUEST DAILY QUOTAS (Cloudflare KV)
   Three counters, all reset at UTC midnight:

   1. visitor — successful decks per browser. The browser is recognised by a
      signed, random, HttpOnly cookie that expires at UTC midnight, so people
      sharing one school or hostel network each get their own allowance.
      Without a valid cookie the visitor falls back to a bucket for their IP,
      so blocking cookies never gives extra decks.
   2. network — attempts per IP. Higher than the visitor limit; it bounds
      what clearing cookies can gain.
   3. site — attempts across all guests, the owner's spending guard.

   Attempts (2 and 3) are counted before Gemini is called, because failed
   generations can still cost money. Raw IPs and cookie IDs are never
   stored: KV keys hold a salted SHA-256 hash that changes daily.

   KV is eventually consistent, so bursts can overshoot these limits. They
   are deterrents, not billing-grade limits; the hard stop is the quota or
   spend cap on the owner's Google project.
   ========================================================================== */

export const DEFAULT_VISITOR_LIMIT = 5;
export const DEFAULT_NETWORK_LIMIT = 50;
export const DEFAULT_SITE_LIMIT = 300;

// KV accepts about one write per second per key, so the site-wide count is
// spread over several keys and summed on read.
const SITE_SHARDS = 4;

const COOKIE_NAME = 'osd_guest';
const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function currentUtcDateString(now = new Date()) {
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

function nextUtcMidnight(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
}

function secondsUntilReset() {
  return Math.max(60, Math.ceil((nextUtcMidnight().getTime() - Date.now()) / 1000));
}

function positiveInteger(raw, fallback) {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function getGuestLimits(env) {
  const visitor = positiveInteger(env.GUEST_DAILY_LIMIT, DEFAULT_VISITOR_LIMIT);
  return {
    visitor,
    // A network allowance below one visitor's own would be meaningless.
    network: Math.max(visitor, positiveInteger(env.GUEST_NETWORK_DAILY_LIMIT, DEFAULT_NETWORK_LIMIT)),
    site: positiveInteger(env.GUEST_SITE_DAILY_LIMIT, DEFAULT_SITE_LIMIT)
  };
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hash(value, dateStr, salt) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${value}:${dateStr}:${salt}`)));
}

// One home or phone usually controls a whole IPv6 /64, so count that rather
// than the single address. IPv4 is returned unchanged.
export function normalizeIp(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  if (tail !== undefined) {
    const right = tail ? tail.split(':') : [];
    while (left.length + right.length < 8) left.push('0');
    left.push(...right);
  }
  return left.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

function clientIp(request) {
  return normalizeIp(
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('x-real-ip') ||
    '0.0.0.0'
  );
}

// --- Visitor cookie: "<uuid>.<HMAC of uuid + UTC date>" ----------------------
function cookieKey(salt) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const cookiePayload = (id, dateStr) => new TextEncoder().encode(`guest-cookie:${id}:${dateStr}`);

async function readVisitorId(request, dateStr, salt) {
  const cookie = (request.headers.get('Cookie') || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (!salt || !cookie) return null;
  const [id, signature = ''] = cookie.slice(COOKIE_NAME.length + 1).split('.');
  if (!UUID_PATTERN.test(id) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  const bytes = Uint8Array.from(signature.match(/../g), (pair) => parseInt(pair, 16));
  const valid = await crypto.subtle.verify('HMAC', await cookieKey(salt), bytes, cookiePayload(id, dateStr));
  return valid ? id : null;
}

async function createVisitorCookie(request, dateStr, salt) {
  const id = crypto.randomUUID();
  const signature = toHex(await crypto.subtle.sign('HMAC', await cookieKey(salt), cookiePayload(id, dateStr)));
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return {
    id,
    header: `${COOKIE_NAME}=${id}.${signature}; Path=/api/; Max-Age=${secondsUntilReset()}; HttpOnly; SameSite=Strict${secure}`
  };
}

/**
 * Works out which counters apply to a request. `setCookie` is a Set-Cookie
 * value to send when the browser has no valid visitor cookie, else null.
 * With `countNewCookie` the usage shown is that of the cookie being set, for
 * display only: a request that will generate must stay on the IP bucket, or
 * leaving out the cookie would bring a fresh allowance every time.
 */
export async function identifyGuest(request, salt = '', { countNewCookie = false } = {}) {
  const dateStr = currentUtcDateString();
  const ip = clientIp(request);
  const knownId = await readVisitorId(request, dateStr, salt);
  const newCookie = !knownId && salt ? await createVisitorCookie(request, dateStr, salt) : null;
  const visitorId = knownId || (countNewCookie && newCookie ? newCookie.id : null);
  const visitor = await hash(visitorId ? `visitor:${visitorId}` : ip, dateStr, salt);
  const network = await hash(`network:${ip}`, dateStr, salt);
  return {
    visitorKey: `guest:${dateStr}:${visitor}`,
    networkKey: `guest-network:${dateStr}:${network}`,
    siteKeys: Array.from({ length: SITE_SHARDS }, (_, i) => `guest-site:${dateStr}:${i}`),
    setCookie: newCookie ? newCookie.header : null
  };
}

async function readCount(kv, key) {
  try {
    return parseInt(await kv.get(key), 10) || 0;
  } catch (err) {
    // An unreadable counter counts as zero. If KV is really down, the write
    // in reserveGuestAttempt() fails and stops the generation.
    return 0;
  }
}

async function writeCount(kv, key, count) {
  try {
    await kv.put(key, String(count), { expirationTtl: secondsUntilReset() + 3600 }); // +1hr buffer
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Current usage. `remaining` is what this visitor can really still make,
 * and `limitCode` the error code of the limit that is used up, if any.
 */
export async function readGuestUsage(kv, guest, limits) {
  const [visitor, network, ...site] = await Promise.all(
    [guest.visitorKey, guest.networkKey, ...guest.siteKeys].map((key) => readCount(kv, key))
  );
  const left = {
    visitor: Math.max(0, limits.visitor - visitor),
    network: Math.max(0, limits.network - network),
    site: Math.max(0, limits.site - site.reduce((sum, n) => sum + n, 0))
  };
  let limitCode = null;
  if (left.visitor === 0) limitCode = 'GUEST_DAILY_LIMIT_REACHED';
  else if (left.network === 0) limitCode = 'GUEST_NETWORK_LIMIT_REACHED';
  else if (left.site === 0) limitCode = 'GUEST_SITE_LIMIT_REACHED';
  return {
    counts: { visitor, network, site },
    remaining: Math.min(left.visitor, left.network, left.site),
    limitCode,
    resetsAt: nextUtcMidnight().toISOString()
  };
}

/**
 * Counts an attempt against the site and network before Gemini is called.
 * Returns false when the site count cannot be saved: without it nothing
 * bounds spending (for example once KV's own daily write limit is used up),
 * so the caller must not generate.
 */
export async function reserveGuestAttempt(kv, guest, usage) {
  const first = Math.floor(Math.random() * SITE_SHARDS);
  const writeShard = (i) => writeCount(kv, guest.siteKeys[i], usage.counts.site[i] + 1);
  const reserved = await writeShard(first) || await writeShard((first + 1) % SITE_SHARDS);
  if (reserved) await writeCount(kv, guest.networkKey, usage.counts.network + 1);
  return reserved;
}

// Charges the visitor for a successful deck. Best-effort: a failed write
// must never block a deck that has already been generated.
export async function chargeGuestVisitor(kv, guest, usage) {
  await writeCount(kv, guest.visitorKey, usage.counts.visitor + 1);
  return Math.max(0, usage.remaining - 1);
}
