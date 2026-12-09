/* ==========================================================================
   GET /api/public-config
   Returns only non-secret values the frontend needs to decide whether guest
   mode is available and to render the Turnstile widget. Never include
   GEMINI_API_KEY, TURNSTILE_SECRET_KEY, RATE_LIMIT_SALT, or any other secret.

   `guestModel` is the non-secret, normalized GEMINI_GUEST_MODEL value — the
   model the server is configured to request, not proof of the model
   version Google served. It is null when guest mode is disabled or the
   setting is missing/invalid.
   ========================================================================== */

import { normalizeGuestModelId } from '../../shared/gemini-models.js';

export async function onRequestGet(context) {
  const { env } = context;
  const guestModeEnabled = env.GUEST_MODE_ENABLED === 'true';

  const body = {
    guestModeEnabled,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
    guestDailyLimit: Number(env.GUEST_DAILY_LIMIT) > 0 ? Number(env.GUEST_DAILY_LIMIT) : 5,
    guestModel: guestModeEnabled ? normalizeGuestModelId(env.GEMINI_GUEST_MODEL) : null
  };

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
