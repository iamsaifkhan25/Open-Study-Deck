# Open Study Deck

A privacy-conscious, zero-paywall AI study card studio for students. Try it instantly with no API key via Guest Access, or bring your own Google Gemini key (BYOK) for extra quota. Upload textbook/notes images or paste text, and it renders beautiful, exportable digital flashcards, bullet notes, and summaries.

---

## 💡 Why was it built?

Built after noticing students manually creating study notes with AI tools. Open Study Deck aims to provide a free, privacy-conscious alternative that lets you try it with zero setup (Guest Access) or connect your own Gemini key (BYOK).

---

## 🚀 Key Features & disruptions

1.  **Guest Access (no API key required):** Generate a limited number of study decks per day without any setup. Requests are routed through an Open Study Deck Cloudflare Function to a shared Gemini credential, protected by Cloudflare Turnstile. Open Study Deck does not retain your submitted content or generated decks.
2.  **Bring Your Own Key (BYOK):** For additional quota, use your own Google Gemini API key. Generation requests go directly from your browser to Google; usage is subject to your own Google AI project's quota, rate limits, and billing.
3.  **Browser-First, No Account Database:** No signup, no user authentication, and no Open Study Deck backend database for your decks. Your study deck history and preferences are stored in your browser's `localStorage`. In BYOK mode, your Gemini API key is stored in `sessionStorage` by default (cleared when the tab/session ends) unless you opt in to "Remember this key on this device," which stores it in `localStorage` instead — it is sent from your browser directly to Google, never to an Open Study Deck server.
4.  **Opt-In Google Analytics by Default:** No consent banner appears. Aggregate product analytics stays off until you allow it in **Analytics Preferences** (footer link), unless the deployment is explicitly configured to load it (see [Analytics](#-analytics)). A saved Decline always keeps it off. Study content, generated decks, API keys, and personal data are never sent as analytics data.
5.  **High-Fidelity presentation:** Clean, content-aware container cards with responsive typographic scales, rounded shapes, and stacked shadow levels.
6.  **Four Visual study Modes:**
    *   **Summarize:** Outputs structured bullet highlights with bold concepts and a highlighted core takeaway box.
    *   **ELI5 (Explain Like I'm 5):** Renders a creative analogy comparison, a simplified explanation, and a trivia "fun fact" callout.
    *   **Detailed Outline:** Outputs a hierarchical outline with main headers, sub-headers, and detailed bullet notes.
    *   **Flashcards:** Outputs interactive Q&A cards with full 3D flip card animations on click.
7.  **Multi-Theme Card Canvas:** Switch between 4 premium backgrounds:
    *   *Aura Mesh:* An ethereal, animated mesh gradient backdrop (Vercel-inspired cyan-blue-violet-pink).
    *   *Cyber Midnight:* A dark mode gradient (slate blue to indigo) with auto-adapting light typography.
    *   *Sunset Glow:* A warm energetic gradient (coral-to-amber).
    *   *Minimal Grid:* A stark blueprint-inspired grid.
8.  **High-Resolution PNG Export:** Capture the exact canvas styling and download it as a high-res PNG utilizing the modern `html2canvas-pro` engine.

---

## 🤖 Gemini Models

Guest Access and BYOK choose their models independently.

**Guest Access (set by the site owner on the server):**

*   The model comes only from the server environment variable `GEMINI_GUEST_MODEL`. It must be an explicit model ID; the recommended setting is `gemini-3.5-flash-lite`. There is no built-in default, no "latest" alias, no model discovery, and no automatic switch to another model.
*   The value is trimmed and validated. If it is missing or malformed, guest generation returns a controlled configuration error instead of guessing.
*   Visitors cannot override the model, API key, thinking settings, output budget, or retry behaviour; any such fields in a request are ignored.
*   Advanced Settings shows "Guest model: …" from `/api/public-config`. This is the model the server is configured to *request*, not proof of the exact model version Google served.
*   Guest Access uses the owner's Google project, so it consumes that project's quota and may cost the owner money.

**BYOK (chosen by the visitor in Advanced Settings):**

| Model ID | Selector label |
|---|---|
| `gemini-3.5-flash-lite` | Gemini 3.5 Flash-Lite — economical (default) |
| `gemini-3.8-flash` | Gemini 3.8 Flash — more capable |
| `gemini-4-hydrogen` | Gemini 4 Hydrogen — newer generation |

*   The list is curated in `shared/gemini-models.js`; it is not filled from the models Google lists for a key.
*   Saved selections from older versions are migrated once and saved again: `gemini-2.5-flash` and `gemini-1.5-flash` become `gemini-3.5-flash-lite`; `gemini-2.5-pro` and `gemini-3.5-flash` become `gemini-3.8-flash`. Missing or unknown values use the default. Saved decks and other preferences are not touched.
*   Requests go to the selected model only. Errors such as an invalid key, missing permission, quota, rate limits, safety blocks, network failures, or an unavailable model are shown to the visitor and never retried automatically.

**Both paths:**

*   At most two Gemini calls per generation. The second call happens only when the first response was cut off by its length limit; it uses a shorter prompt on the **same** model. Guest allowance is charged only for a successful generation.
*   Requests use JSON output with a JSON schema and a mode-specific output-token budget. They set Google's documented thinking level for each model (Flash-Lite `MINIMAL`, 3.8 Flash `LOW`, 4 Hydrogen `LOW`; other guest models use the model's default). They do not send `temperature`, `topP`, or `topK`, which Google has deprecated for current models.
*   Thought parts in responses are ignored; only the ordinary text parts are read, in order.

**Availability and cost:** Free-tier access, rate limits, and pricing depend on the Google project behind the key (its billing setup and location) and change over time. Check your own project in Google AI Studio rather than relying on this README. Official references, checked 2026-12-09:

*   Pricing: <https://aistudio.google.com/docs/pricing>
*   Deprecations and replacement models: <https://aistudio.google.com/docs/deprecations>
*   Model pages: [gemini-3.5-flash-lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [gemini-3.8-flash](https://aistudio.google.com/docs/models/gemini-3.8-flash), [gemini-4-hydrogen](https://aistudio.google.com/docs/models/gemini-4-hydrogen)
*   Thinking levels: <https://aistudio.google.com/docs/thinking>
*   Sampling-parameter deprecation: <https://aistudio.google.com/docs/whats-new-gemini-3.6.md>, <https://aistudio.google.com/docs/whats-new-gemini-3.8.md>

## 📊 Analytics

`analytics-consent.js` is loaded on every page. It holds the only Google tag initializer and the **Analytics Preferences** controls, opened from the footer link. No consent banner appears automatically.

| Visitor's saved choice | `VITE_ANALYTICS_LOAD_WITHOUT_CONSENT` unset (default) | `VITE_ANALYTICS_LOAD_WITHOUT_CONSENT=true` |
|---|---|---|
| None | Off: no request, cookies, or events | gtag.js loads once on page load |
| Allow | Loads once on page load | Loads once on page load |
| Decline | Off | Off (Decline always wins) |

*   **Turning on direct loading:** set `VITE_ANALYTICS_LOAD_WITHOUT_CONSENT=true` as a **build** environment variable (Cloudflare Pages: Settings → Variables and Secrets, for Production and/or Preview), then redeploy. Only the exact value `true` enables it. It is read at build time, so changing it needs a new build. Check whether your visitors' jurisdictions require prior consent before enabling it.
*   Analytics Preferences shows the current status and lets visitors Allow or Decline at any time. Declining after the tag has loaded stops further events, sets Google's `ga-disable` flag, and attempts to remove first-party `_ga` cookies.
*   Advertising features stay off: Consent Mode defaults deny `ad_storage`, `ad_user_data`, and `ad_personalization`; Google Signals and ad personalization signals are disabled.
*   Only allow-listed aggregate events are sent (`study_mode_selected`, `theme_selected`, `input_mode_selected`, `generation_started`, `generation_succeeded`, `generation_failed`, `guest_quota_exhausted`, `deck_exported`, `review_started`, `review_completed`, `review_abandoned`), with allow-listed parameters whose values must be short identifiers. Review events carry only coarse bands (deck size such as `6-10`, score or progress such as `51-75`), never card text or exact counts. The page URL is reported without its query string or fragment. Study content, generated decks, API keys, and personal data are never included.

---

## 🛠️ Tech Stack

*   **Frontend Core:** HTML5, CSS3, Vanilla ES6+ Javascript Modules.
*   **AI Engine (BYOK):** Official Google GenAI SDK (`@google/genai`), bundled from npm and loaded only when you generate. Replies stream in with `generateContentStream`.
*   **AI Engine (Guest):** A Cloudflare Pages Function (`functions/api/generate-study-deck.js`) calling the Gemini REST API with a server-side credential. It streams the reply to the browser as Server-Sent Events.
*   **Live output:** decks are drawn while the model writes them. `shared/partial-json.js` reads the unfinished JSON; the finished deck is always validated before it is saved.
*   **Bot Protection:** Cloudflare Turnstile for guest generation and donation order creation.
*   **Guest Quota:** Cloudflare KV (`GUEST_USAGE`), storing daily counts per browser, per network and for the whole site under salted hashes, never the raw IP. Limits: `GUEST_DAILY_LIMIT`, `GUEST_NETWORK_DAILY_LIMIT`, `GUEST_SITE_DAILY_LIMIT`.
*   **Donations:** Razorpay Standard Checkout with Cloudflare Pages Functions for order creation, server-side payment confirmation, and signed webhook tracking. Razorpay remains the payment ledger; no payment database is required.
*   **Analytics:** Google Analytics 4 via one shared initializer (`analytics-consent.js`); off until opted in unless `VITE_ANALYTICS_LOAD_WITHOUT_CONSENT=true`.
*   **Export Pipeline:** `modern-screenshot` for PNG and clipboard images, plus Markdown and Anki CSV exporters.
*   **Storage:** HTML5 LocalStorage & SessionStorage.

---

## 🌐 Live Demo

Live Site: [https://openstudydeck.com](https://openstudydeck.com)

---

## 📦 Getting Started

### Prerequisites

*   A web browser.
*   Optional (for BYOK): a Google Gemini API key from [Google AI Studio](https://aistudio.google.com/). Free-tier availability and limits depend on your Google project; see [Gemini Models](#-gemini-models).
*   Optional (for testing Guest Access locally): see [`docs/CLOUDFLARE_GUEST_AI_SETUP.md`](docs/CLOUDFLARE_GUEST_AI_SETUP.md).
*   Optional (for Razorpay Test Mode): see [`docs/RAZORPAY_DONATION_WORKFLOW.md`](docs/RAZORPAY_DONATION_WORKFLOW.md).

### Local Development

1.  Clone or download this repository.
2.  Install dependencies:
    ```bash
    npm install
    ```
3.  Copy `.env.example` to `.env` and fill in any values you need locally. Use Razorpay Test Mode credentials and a separate webhook signing secret; see `.dev.vars.example` for the production-parity variable list.
4.  Run the local development server:
    ```bash
    npm run dev
    ```
5.  Open the local address (typically `http://localhost:5173`) in your browser. `npm run dev` routes Guest Access and Razorpay API requests through the same Pages Function handlers used in production; external provider calls still require the corresponding local Test Mode credentials.

For production-parity Cloudflare testing, see `docs/CLOUDFLARE_GUEST_AI_SETUP.md` and `docs/RAZORPAY_DONATION_WORKFLOW.md`. Production normally deploys from the Git-connected `master` branch. `npm run deploy:manual` is reserved for an explicit manual recovery release so the same commit is not deployed twice.

---

## ✅ Testing & Quality Checks

| Command | What it checks |
|---|---|
| `npm test` | Unit and integration tests (Node test runner): prompts, validation, the guest function and its SSE stream, BYOK streaming, partial-JSON parsing, exports, library, review scheduler, analytics allow-list. |
| `npm run test:e2e` | Browser tests with Playwright against the production build: guest mode (streaming, quota, Turnstile, errors, fallbacks), BYOK streaming, review analytics. Every external service is mocked. |
| `npm run test:visual` | Screenshot tests: key screens in light and dark, desktop and mobile, each card theme, and the mid-stream preview. Baselines are in `e2e/__screenshots__/`. |
| `npm run test:visual:update` | Re-records the baselines locally. |
| `npm run lighthouse` | Builds, serves and audits five pages on mobile and desktop. Fails below the budgets in `scripts/lighthouse.mjs`; reports go to `reports/lighthouse/`. Set `LH_URL` to audit a deployed site. |

The first time, install a browser with `npx playwright install chromium`. CI (`.github/workflows/ci.yml`) runs all of these on every push and pull request.

Screenshot baselines are recorded on GitHub's Ubuntu runner, which CI compares against. Text anti-aliasing differs slightly between machines, so on macOS or Windows `npm run test:visual` reports small diffs even when nothing changed. After an intended design change, run the **Update screenshots** workflow from the Actions tab, download its `screenshot-baselines` artifact into `e2e/__screenshots__/`, check the images and commit them.

---

## 🔒 Privacy & Security

Open Study Deck uses a privacy-conscious, browser-first architecture. Your library and interface state stay in your browser; AI generation always requires sending content to Google Gemini, either directly (BYOK) or through Open Study Deck's protected guest gateway (Guest Access) — neither path is "fully local."

*   Open Study Deck does not operate an account database or a cloud database for your decks.
*   **Guest Access:** your text/image is sent from your browser to an Open Study Deck Cloudflare Function, which forwards it to Gemini using a shared server-side credential and returns the result. Nothing is intentionally retained. A random cookie that expires at midnight UTC, and salted hashes of it and of your IP + date stored temporarily in Cloudflare KV, are used only to enforce daily quotas — never your raw IP.
*   **BYOK:** your API key is stored in `sessionStorage` by default, or in `localStorage` only if you opt in via "Remember this key on this device." Your key and content are sent directly from your browser to Google Gemini; Open Study Deck never sees or proxies that request.
*   Google Analytics stays off until you allow it in Analytics Preferences, unless the deployment sets `VITE_ANALYTICS_LOAD_WITHOUT_CONSENT=true`; a saved Decline always prevents loading. No study content, generated decks, credentials, or personal data are ever sent as analytics data.
*   PNG exports are rendered programmatically inside your browser DOM (client-side canvas screenshotting).
*   The contact form and donation flow send data to FormSubmit and Razorpay respectively. Open Study Deck stores no payment database; payment state is verified server-side and Razorpay remains the durable ledger. See the [Privacy Policy](https://openstudydeck.com/privacy) for details.
*   AI-generated content can be inaccurate; verify anything important before academic use.

---

*Enjoy zero paywalls, a browser-first design, and beautiful study cards!*
