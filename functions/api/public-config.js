/* ==========================================================================
   GET /api/public-config
   Returns only non-secret values the frontend needs to decide whether guest
   mode is available and to render the Turnstile widget. Never include
   GEMINI_API_KEY, TURNSTILE_SECRET_KEY, RATE_LIMIT_SALT, or any other secret.

   `guestModel` is the non-secret, normalized GEMINI_GUEST_MODEL value — the
   model the server is configured to request, not proof of the model
   version Google served. It is null when guest mode is disabled or the
   setting is missing/invalid.

   With guest mode on, it also reports what this visitor has left today
   (`guestRemaining`, `guestLimitCode`, `guestResetsAt`) and gives browsers
   without one the signed visitor cookie (see functions/_lib/quota.js).
   ========================================================================== */

import { normalizeGuestModelId } from '../../shared/gemini-models.js';
import { getGuestLimits, identifyGuest, readGuestUsage } from '../_lib/quota.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const guestModeEnabled = env.GUEST_MODE_ENABLED === 'true';

  const limits = getGuestLimits(env);

  const body = {
    guestModeEnabled,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
    guestDailyLimit: limits.visitor,
    guestModel: guestModeEnabled ? normalizeGuestModelId(env.GEMINI_GUEST_MODEL) : null
  };
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };

  if (guestModeEnabled && env.GUEST_USAGE) {
    const guest = await identifyGuest(request, env.RATE_LIMIT_SALT, { countNewCookie: true });
    const usage = await readGuestUsage(env.GUEST_USAGE, guest, limits);
    body.guestRemaining = usage.remaining;
    body.guestLimitCode = usage.limitCode;
    body.guestResetsAt = usage.resetsAt;
    if (guest.setCookie) headers['Set-Cookie'] = guest.setCookie;
  }

  return new Response(JSON.stringify(body), { status: 200, headers });
}
