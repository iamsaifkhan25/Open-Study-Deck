# Cloudflare Guest AI Setup

This document walks the repository owner through configuring **Guest Access**
(no-API-key study deck generation) on Cloudflare Pages. It only covers
infrastructure setup — the application code (`functions/api/generate-study-deck.js`,
`functions/api/public-config.js`, `shared/study-config.js`) is already in the
repository and needs no code changes to go live once these steps are done.

No real secret values are included anywhere in this document or the repo.
Every credential below is created and stored by you, outside of git.

---

## 1. Create a production Gemini API key

1. Go to [Google AI Studio](https://aistudio.google.com/).
2. Create (or choose) a Google Cloud project you're comfortable using for a
   shared, server-side credential — this is separate from any personal BYOK
   key a visitor might use.
3. Generate an API key for that project.
4. Set up billing and quota alerts on that project (see step 12) before
   enabling Guest Access in production — this key will serve every guest
   visitor, not just you.

## 2. Store the key as a Cloudflare Pages secret

1. Cloudflare dashboard → **Workers & Pages** → your Pages project →
   **Settings** → **Environment variables**.
2. Add a variable named `GEMINI_API_KEY`, set its value to the key from
   step 1, and mark it as **Secret** (encrypted, not visible after saving).
3. Do this separately for the **Production** and **Preview** environments
   (see step 10) — you may want a different, lower-quota key for Preview.

## 3. Configure the guest model

1. Add an environment variable named `GEMINI_GUEST_MODEL` in **each**
   Cloudflare environment that should serve Guest Access (Production and,
   if you use it, Preview).
2. Set it to an explicit model ID. Recommended:

   ```
   GEMINI_GUEST_MODEL=gemini-3.5-flash-lite
   ```

   This does **not** need to be marked secret.
3. Confirm in Google AI Studio that the project behind `GEMINI_API_KEY` can
   use that model, and check the project's quota and rate limits for it.
4. How the value is used:
   - It is trimmed and must be a plain model ID (lowercase letters, digits,
     `.`, `-`, `_`; no `models/` prefix, slashes or spaces). A missing or
     malformed value makes guest generation fail with
     `SERVER_CONFIGURATION_ERROR` before Turnstile, quota or Gemini are
     touched. There is no default model.
   - There is no "latest" alias substitution, no model discovery, and no
     automatic fallback to another model. If Google answers 404 for the
     model, guests get `MODEL_UNAVAILABLE` and no allowance is charged.
   - The browser cannot override the model, key, thinking settings, output
     budget or retry behaviour; such fields in a request body are ignored.
   - At most two Gemini calls per guest request, both on this model: the
     second is a shorter "compact" retry used only when the first response
     was cut off by its length limit.
   - Replies stream. The browser asks for `text/event-stream`; the function
     calls Gemini's `streamGenerateContent?alt=sse` and forwards the text as
     `delta` events, then sends `done` (the validated deck and the quota) or
     `error` (a controlled code). A `reset` event marks the compact retry.
     Input, Turnstile and quota checks still happen first and still answer
     with plain JSON errors. Requests without that Accept header get the
     original single JSON reply. Cloudflare Pages Functions stream responses
     without extra configuration.
   - The server sets Google's documented thinking level for the model
     (`gemini-3.5-flash-lite` → `MINIMAL`, `gemini-3.8-flash` → `LOW`,
     `gemini-4-hydrogen` → `LOW`; any other model ID gets no explicit
     thinking setting). It sends no `temperature`/`topP`/`topK`.
5. `/api/public-config` returns the normalized value as `guestModel` (or
   `null` when guest mode is disabled or the value is missing/invalid). The
   app shows it as "Guest model: …" under the model selector in Guest mode.
   It is the model the server is configured to request, not proof of the
   exact model version Google served.
6. Visitors' BYOK model selection is separate: it is stored in their browser
   and never affects the guest model.

Official references (checked 2026-12-09; availability, limits and prices
change, so re-check before relying on them):
[deprecations](https://aistudio.google.com/docs/deprecations),
[pricing](https://aistudio.google.com/docs/pricing),
[gemini-3.5-flash-lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite),
[thinking levels](https://aistudio.google.com/docs/thinking).

## 4. Create a Cloudflare Turnstile widget

1. Cloudflare dashboard → **Turnstile** → **Add site**.
2. Add the hostnames that will serve the app:
   - `openstudydeck.com`
   - `www.openstudydeck.com` (if that hostname is actually used)
3. Choose a managed/non-interactive challenge mode (or your preferred
   Turnstile mode).
4. Cloudflare will generate a **Site Key** (public) and a **Secret Key**
   (private) for this widget.

## 5. Store the Turnstile keys

1. Add `TURNSTILE_SITE_KEY` as a normal (non-secret) environment variable —
   the frontend needs to read this value via `/api/public-config` to render
   the widget, so it must not be marked Secret.
2. Add `TURNSTILE_SECRET_KEY` as a **Secret** environment variable — this is
   only ever used server-side in `functions/_lib/turnstile.js` to verify
   tokens against Cloudflare's siteverify endpoint.

## 6. Create a KV namespace

1. Cloudflare dashboard → **Workers & Pages** → **KV**.
2. Create a new namespace (e.g. `openstudydeck-guest-usage`).

## 7. Bind the KV namespace to the Pages project

1. Pages project → **Settings** → **Functions** → **KV namespace bindings**.
2. Add a binding with variable name exactly `GUEST_USAGE`, pointing at the
   namespace created in step 6.
3. `functions/_lib/quota.js` reads/writes this binding directly — no code
   changes are needed once it's bound.

## 8. Create the rate-limit salt

1. Generate a long, random secret (e.g. `openssl rand -hex 32`).
2. Add it as `RATE_LIMIT_SALT`, marked **Secret**.
3. This salt signs the visitor cookie and is mixed into the SHA-256 hashes
   (cookie ID or IP, plus UTC date) used as KV keys for guest quota tracking — it ensures the hash can't be
   brute-forced back to an IP address by a third party who doesn't know the
   salt. Rotating this value effectively resets everyone's daily quota
   bucket (a new hash space), so avoid rotating it casually.

## 9. Configure the remaining guest variables

Add these as normal (non-secret) environment variables:

| Variable | Example | Purpose |
|---|---|---|
| `GUEST_MODE_ENABLED` | `true` | Master on/off switch for Guest Access. |
| `GUEST_DAILY_LIMIT` | `5` | Successful guest generations allowed per browser per UTC day. |
| `GUEST_NETWORK_DAILY_LIMIT` | `50` | Attempts allowed per IP (per /64 for IPv6) per UTC day. Default 50; never lower than `GUEST_DAILY_LIMIT`. |
| `GUEST_SITE_DAILY_LIMIT` | `300` | Attempts allowed across all guests per UTC day, including failed ones. Default 300. |
| `ALLOWED_ORIGINS` | `https://openstudydeck.com,https://www.openstudydeck.com` | Comma-separated allowlist checked against the request's `Origin` header as a defense-in-depth measure (Turnstile + KV quota are the primary abuse controls). Include local dev origins (e.g. `http://localhost:5173`) only in non-production environments. |
| `GEMINI_GUEST_MAX_OUTPUT_TOKENS` | *(unset)* | Optional. Not secret. Overrides the mode-aware output-token budget (`shared/study-config.js` `OUTPUT_TOKEN_BUDGETS` — summary 4096, eli5 4096, flashcards 6144, notes 12288) for every guest generation, regardless of mode. Must be a safe integer between 256 and 16384; any missing or out-of-range value is ignored and the mode-aware default is used instead. The browser can never override this — it is only ever read from the server environment. |

How the limits work together:

- Each browser is recognised by a signed, random `osd_guest` cookie that
  expires at UTC midnight, so people sharing one network each get their own
  allowance. Without a valid cookie, a visitor shares one
  `GUEST_DAILY_LIMIT` bucket with other cookieless visitors on that IP. The
  cookie is signed with `RATE_LIMIT_SALT`; without a salt none is set.
- Network and site attempts are counted before Gemini is called. If the site
  attempt cannot be saved to KV, the generation is refused.
- KV is eventually consistent, so a burst can go somewhat over these limits.
  Set a quota or spend cap on the Google project as the hard stop.
- A successful guest generation makes three KV writes. Check your Cloudflare
  plan's daily KV write limit before raising `GUEST_SITE_DAILY_LIMIT`; on
  the free plan (1,000 writes a day when this was written) it allows about
  330 generations.

## 10. Configure Production and Preview environments separately

Cloudflare Pages lets you set different values per environment. Recommended
approach:

- **Production:** real `GEMINI_API_KEY`, real `TURNSTILE_SITE_KEY` /
  `TURNSTILE_SECRET_KEY` for your live domains, `ALLOWED_ORIGINS` limited to
  your real domains only.
- **Preview:** either a separate low-quota Gemini key, or set
  `GUEST_MODE_ENABLED=false` for Preview deployments if you don't want guest
  traffic hitting preview URLs at all.

## 11. Redeploy after creating bindings

Environment variable and KV binding changes take effect on the **next**
deployment — trigger a redeploy (push a commit, or use "Retry deployment")
after completing steps 2–10.

## 12. Configure Google API quotas and billing alerts

Guest Access runs on **your** Google project. Whether it stays within a free
tier depends on that project (its billing setup, location and the model you
chose) and on Google's current terms; it can incur costs for you. Free-tier
availability is not guaranteed — check your project in Google AI Studio
and the [pricing page](https://aistudio.google.com/docs/pricing).

Before enabling Guest Access for real traffic:

1. In Google Cloud Console, set a budget alert on the project tied to
   `GEMINI_API_KEY`.
2. Review Gemini API quota limits for the project and confirm they're
   appropriate for `GUEST_SITE_DAILY_LIMIT` (each attempt makes at most
   two Gemini calls).
3. Remember the guest limits are best-effort (see
   the limitations note in `functions/_lib/quota.js`) — it reduces abuse but
   is not a hard billing guarantee on its own.

## 13. Disable guest access instantly

Set `GUEST_MODE_ENABLED=false` (any value other than the exact string
`true`) and redeploy, or update the variable and it will apply on the next
deployment. `functions/api/generate-study-deck.js` returns a controlled
`GUEST_MODE_DISABLED` error immediately, before touching Gemini, Turnstile,
or KV. BYOK continues working normally — disabling guest access never
affects BYOK.

## 14. Local development

Two supported local setups:

**A. Plain `npm run dev` (fastest, no Wrangler required)**

- Copy `.env.example` to `.env` and fill in the guest-related variables you
  want to test (`GEMINI_API_KEY`, `GEMINI_GUEST_MODEL`, Turnstile keys,
  `RATE_LIMIT_SALT`, `GUEST_MODE_ENABLED`, `GUEST_DAILY_LIMIT`).
- `vite.config.js` mocks `/api/generate-study-deck` and `/api/public-config`
  by directly invoking the real handler functions from `functions/api/`,
  with an in-memory stand-in for the `GUEST_USAGE` KV namespace (state resets
  when the dev server restarts).
- For Turnstile, use Cloudflare's official testing keys so the widget works
  without needing a real registered site:
  - Always passes: site key `1x00000000000000000000AA`,
    secret key `1x0000000000000000000000000000AA`
  - Always blocks: site key `2x00000000000000000000AB`,
    secret key `2x0000000000000000000000000000AA`
  - Forces an interactive challenge: site key `3x00000000000000000000FF`
  - These still require internet access — the Turnstile widget script and
    verification call both talk to Cloudflare over the network even with
    test keys.

**B. `wrangler pages dev` (production-parity, real bindings)**

- Copy `.dev.vars.example` to `.dev.vars` (already gitignored — never
  commit it) and fill in the same variables.
- Run `npx wrangler pages dev -- npm run dev` to proxy Wrangler's Pages
  runtime (real KV bindings, real Functions routing) in front of the Vite
  dev server.
- This is the closest local approximation of production behavior, useful
  for verifying KV persistence and binding configuration before deploying.

## 15. Verify no server secret appears in the built frontend

After running `npm run build`:

- Search `dist/` for the literal values of `GEMINI_API_KEY`,
  `TURNSTILE_SECRET_KEY`, and `RATE_LIMIT_SALT` — they must not appear
  anywhere (Vite's client bundle never has access to these; they only exist
  as Cloudflare Pages environment variables read inside `functions/`, which
  run server-side and are never bundled into `dist/assets/*.js`).
- Only `TURNSTILE_SITE_KEY`, `GUEST_DAILY_LIMIT` and the normalized
  `GEMINI_GUEST_MODEL` ID (as `guestModel`) are intentionally visible to the
  browser, and only via the runtime `/api/public-config` response — never
  hardcoded into the built JS/HTML.
- If you ever add a new environment variable, remember: anything prefixed
  for Vite's client build (`VITE_*` in `import.meta.env`) would be publicly
  bundled — none of the guest/Turnstile/analytics secrets should ever be
  given that prefix or referenced from `app.js`.
