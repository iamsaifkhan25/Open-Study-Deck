# Open Study Deck — Design System

This is the working spec for Open Study Deck's interface. The code is the
source of truth: tokens live in `styles/tokens.css`, and every other style
file reads from them. If this document and the CSS disagree, fix one of them
in the same change.

## Principles

1. **The deck is the hero.** Chrome stays quiet (ink, neutrals, hairlines) so
   the generated study card carries the colour.
2. **One accent, used sparingly.** Indigo (`--accent`) marks focus, links,
   eyebrows and the active state. Primary actions are ink, not accent.
3. **Flat surfaces, soft depth.** Cards are a hairline border plus a stacked,
   low-opacity shadow. Blur is only for floating chrome: the sticky header,
   menus, dialogs and toasts.
4. **Token-driven dark mode.** Colours are written with `light-dark()`.
   `body.dark-mode` switches `color-scheme` and nothing else. Don't add
   per-component `body.dark-mode …` overrides; add or adjust a token instead.
5. **Respect the platform.** Use native `<dialog>`, `popover`, `<details>`,
   radio and fieldset semantics before custom widgets. Every motion has a
   `prefers-reduced-motion` fallback.

## Architecture

`style.css` is an entry file only. It declares the cascade layers in order
and imports each file into its layer:

| Layer        | File                    | Holds                                              |
|--------------|-------------------------|----------------------------------------------------|
| `tokens`     | `styles/tokens.css`     | Custom properties only                             |
| `base`       | `styles/base.css`       | Reset, element defaults, focus ring, utilities     |
| `components` | `styles/components.css` | Buttons, chips, badges, cards, forms, tabs, menus, dialogs, toasts, meters, skeletons, accordions |
| `layout`     | `styles/layout.css`     | Container, header, mobile tab bar, sections, footer |
| `sections`   | `styles/sections.css`   | Home page: hero, how-it-works, bento, studio, library, settings, FAQ, review and command dialogs |
| `canvas`     | `styles/canvas.css`     | The exported study card and its four themes        |
| `pages`      | `styles/pages.css`      | Subpages (about, legal, contact, projects, errors) |
| `widgets`    | `styles/widgets.css`    | Analytics consent, back-to-top, support options, theme reveal |

Later layers win regardless of specificity, so `!important` should not be
needed. Fonts (Geist / Geist Mono) are bundled with `@fontsource-variable`.

## Tokens

### Colour

| Token            | Light      | Dark       | Use                               |
|------------------|------------|------------|-----------------------------------|
| `--bg`           | `#fafafa`  | `#09090b`  | Page background                   |
| `--surface`      | `#ffffff`  | `#121215`  | Cards, dialogs                    |
| `--surface-2/3`  | zinc 100/200 | raised greys | Insets, hover fills            |
| `--border`       | `#e4e4e7`  | `#26262c`  | Hairlines                         |
| `--text`         | `#09090b`  | `#fafafa`  | Headings, primary text            |
| `--text-2`       | `#4b4b55`  | `#b4b4bd`  | Body                              |
| `--text-3`       | `#696973`  | `#8b8b96`  | Meta text (≥ 4.5:1 on surface)    |
| `--accent`       | `#4f46e5`  | `#8b8cf8`  | Focus, links, active states       |
| `--primary`      | = `--text` | = `--text` | Primary button fill (ink)         |
| `--success/warning/danger` | green/amber/red | lighter tints | Status, toasts      |

**Study modes** each own a hue, used for badges, library accents and the
mode picker (`[data-mode]`): summary `--mode-summary` (blue), ELI5
`--mode-eli5` (amber), notes `--mode-notes` (violet), flashcards
`--mode-flashcards` (pink).

### Type

- Sans: Geist Variable. Mono: Geist Mono Variable, **only** for eyebrows,
  keyboard hints, counters and code-like labels.
- Scale: `--text-xs` 12 → `--text-xl` 20, then fluid `--text-2xl`,
  `--text-3xl` and `--text-display` (`clamp()`).
- Headings use `text-wrap: balance`, tight leading (`--leading-tight`) and
  slight negative tracking. Body uses `--leading-normal` (1.55).

### Space, radius, elevation, motion

- 4px grid: `--space-1` (4px) through `--space-24` (96px). Sections use
  `--section-y`, horizontal padding uses `--gutter`, max width `--container`
  (1200px).
- Radius: `xs` 6, `sm` 8, `md` 12 (controls), `lg` 16 (cards), `xl` 24
  (panels, dialogs), `full` (pills).
- Shadows `--shadow-xs` → `--shadow-lg`, always paired with a border.
  Focus is `--ring` (3px accent at 38%).
- Motion: `--dur-fast` 140ms (hover), `--dur` 220ms (state), `--dur-slow`
  420ms (enter/reveal); easing `--ease-out`.

Legacy aliases at the bottom of `tokens.css` (`--space-md`, `--text-ink`, …)
exist for old markup. Don't use them in new code.

## Components

- **Buttons** — `.btn` plus one variant: `.btn-primary` (ink), `.btn-secondary`
  (surface and border), `.btn-ghost`, `.btn-danger`; sizes `.btn-sm`,
  `.btn-lg`; `.btn-icon` for square icon buttons, which must have an
  `aria-label`.
- **Chips / badges** — `.chip` for filters (`aria-pressed`), `.badge[data-mode]`
  for study-mode labels.
- **Forms** — `.field`, `.field-label`, `.field-hint`, `.input`, `.textarea`,
  `.select`; `.segmented` for 2–3 way radio switches.
- **Tabs** — `.tabs` with `role="tablist"`; `.tab[aria-selected]`; arrow keys
  move between tabs.
- **Menus** — `.menu[popover]`, positioned by `ui/menus.js`; items are
  buttons with `role="menuitem"`.
- **Dialogs** — `<dialog class="dialog">` opened through `ui/dialogs.js`
  (`[data-open-dialog]` / `[data-close-dialog]`). Backdrop click closes it and
  focus goes back to the trigger.
- **Toasts** — `showToast(message, type, duration, { action })` from
  `ui/toast.js`. At most 3 are shown, and an optional action (e.g. Undo) can
  be attached.
- **Feedback** — `.meter` (`--value` 0–1), `.skeleton`, `.status-dot`
  (`.is-ok` / `.is-missing`).
- **Icons** — a single sprite, `public/icons.svg`, referenced as
  `<svg class="icon"><use href="/icons.svg#name"/></svg>` or `icon('name')`
  from `ui/dom.js`. Icons are 1.75px stroke and use `currentColor`.

## The study card canvas

The canvas is what users export, so it has its own variables, defined on
`.card-canvas`: `--c-bg`, `--c-card`, `--c-ink`, `--c-body`, `--c-accent`, and
so on. The four themes override only those variables:

| Theme            | Scheme           |
|------------------|------------------|
| Aura Mesh        | Follows the site |
| Cyber Midnight   | Always dark      |
| Sunset Glow      | Always light     |
| Minimal Grid     | Always light     |

`.is-exporting` is added while the PNG is captured. It removes truncation,
animation and the 3D flashcard flip, so the export shows every question face
up. Any new deck content must look right with and without that class.

## Layout and navigation

- A sticky header holds the brand, section links (from 900px), ⌘K search
  (from 1080px), the theme toggle and the API-key button. It turns to glass
  once the page scrolls (`.is-scrolled`) and is always glass on subpages
  (`.page-sub`).
- Below 900px, a bottom `.tabbar` (Studio, Library, FAQ, Settings) replaces the
  header links.
- The home page sections are `#home`, `#how`, `#features`, `#studio`,
  `#library`, `#settings` and `#faq`. Each has `data-section` for scroll-spy.
- Section reveals use scroll-driven animation, only when supported and when
  motion is allowed.

## Accessibility checklist

- Every interactive element can be reached and used with the keyboard, and
  shows a visible `:focus-visible` ring.
- Icon-only controls have an `aria-label`. Toggle state uses `aria-pressed` or
  `aria-selected`. Groups of radios use `<fieldset>` and `<legend>`.
- Text contrast is at least 4.5:1, including `--text-3`. Never encode state by
  colour alone.
- Error toasts use `role="alert"`. Other toasts are polite.

## Adding something new

1. Reach for an existing component first. Add a variant only if none fits.
2. Use tokens. A raw hex value is allowed only inside `tokens.css` or a
   canvas theme.
3. Put the rule in the layer that owns it (see Architecture).
4. Check light, dark, and 390px mobile, and run `npm test` and `npm run build`.
