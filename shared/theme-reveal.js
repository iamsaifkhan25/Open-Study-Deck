/* ==========================================================================
   LIGHT / DARK THEME CIRCULAR REVEAL
   Switches `body.dark-mode` from the sun/moon toggle. Where the browser
   supports the View Transition API and the visitor has not asked for
   reduced motion, the new theme is revealed by a circle that grows from the
   centre of the toggle button to the farthest viewport corner (based on
   MDN's circular-reveal example:
   https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API/Using).
   Otherwise the theme is applied instantly.

   Unlike the MDN example, the clip-path animation on
   ::view-transition-new(root) is a CSS animation (style.css,
   `theme-reveal` keyframes) driven by custom properties set here, not
   `element.animate()`: in Chromium 158, starting or skipping a view
   transition while a script-created animation runs on its pseudo-element
   crashed the renderer, which rapid presses triggered. Duration (400ms) and
   easing (ease-out) live in that CSS rule.

   Each page keeps its own initialization, storage key, icons and feedback;
   it passes them in as `apply(isDark)` (sync page state: class, icons,
   saved preference) and optional `onChange(isDark)` (feedback, once per
   press that takes effect). Only the light/dark mode is handled here —
   never the studio's named card themes.

   The `document` and `window` objects are injectable so the orchestration
   can be tested without a browser.
   ========================================================================== */

// Classes on <html>: one scopes the reveal-only ::view-transition styles,
// the other briefly disables CSS transitions so every element (background,
// text, borders) switches palette in the same frame.
export const THEME_REVEAL_ACTIVE_CLASS = 'theme-reveal-active';
export const THEME_SWITCHING_CLASS = 'theme-switching';

const DARK_CLASS = 'dark-mode';

// Circle origin (button centre, viewport coordinates) and the radius that
// reaches the farthest viewport corner from it.
export function computeRevealGeometry(rect, viewportWidth, viewportHeight) {
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(
    Math.max(x, viewportWidth - x),
    Math.max(y, viewportHeight - y)
  );
  return { x, y, radius };
}

// Custom properties read by the `theme-reveal` keyframes.
export const REVEAL_PROPERTIES = Object.freeze(['--theme-reveal-x', '--theme-reveal-y', '--theme-reveal-r']);

export function revealProperties({ x, y, radius }) {
  return {
    '--theme-reveal-x': `${x}px`,
    '--theme-reveal-y': `${y}px`,
    '--theme-reveal-r': `${radius}px`
  };
}

export function canAnimateThemeChange(doc, win) {
  if (!doc || typeof doc.startViewTransition !== 'function') return false;
  if (!doc.documentElement) return false;
  try {
    if (win && typeof win.matchMedia === 'function' &&
        win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
  } catch (err) {
    // matchMedia unavailable — fall through and animate.
  }
  return true;
}

// The most recent press per document: { id, target, settled }. Every press
// gets a unique id, and only the press holding the latest id may change the
// page, icons, saved preference or feedback. The record is kept after it
// settles, so a delayed update callback or `finished` handler from an older,
// superseded press (for example one overtaken by an instant switch under
// reduced motion) can never take control again. Comparing light/dark values
// would not be enough: an older press can request the same value a newer one
// has already undone.
const latestRequests = new WeakMap();
let requestSeq = 0;
const activeTransitions = new WeakMap();
const forwardedTriggers = new WeakMap();

// While a view transition is running, browsers hit-test pointer input to
// the document element instead of the page underneath, so a second click or
// tap on the toggle would be lost. Forward such clicks to the toggle when
// they land within its bounds. (Keyboard presses already target the focused
// button.) Installed once per document; uses the most recent trigger.
function forwardTriggerClicksDuringReveal(doc, trigger) {
  const installed = forwardedTriggers.has(doc);
  forwardedTriggers.set(doc, trigger);
  if (installed || typeof doc.addEventListener !== 'function') return;
  doc.addEventListener('click', (event) => {
    const root = doc.documentElement;
    if (!root.classList.contains(THEME_REVEAL_ACTIVE_CLASS) || event.target !== root) return;
    const target = forwardedTriggers.get(doc);
    if (!target || typeof target.click !== 'function') return;
    const rect = target.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
    event.preventDefault();
    event.stopPropagation();
    target.click();
  }, true);
}

function isDarkNow(doc) {
  return !!(doc.body && doc.body.classList.contains(DARK_CLASS));
}

// Applies the page state with CSS transitions suppressed, then forces a
// style flush so nothing fades afterwards.
function applyWithoutTransitions(doc, apply, isDark) {
  const root = doc.documentElement;
  root.classList.add(THEME_SWITCHING_CLASS);
  try {
    apply(isDark);
    // Reading layout commits the new computed styles before transitions
    // are re-enabled, so removing the class starts no transition.
    void (doc.body ? doc.body.offsetWidth : root.offsetWidth);
  } finally {
    root.classList.remove(THEME_SWITCHING_CLASS);
  }
}

// Toggles light/dark from `trigger`. Returns the new dark state.
export function toggleThemeWithReveal({ trigger, apply, onChange, doc = document, win = window }) {
  // While a press is in flight its requested state is the base, so rapid
  // presses alternate correctly before an earlier transition has applied.
  const previous = latestRequests.get(doc);
  const base = previous && !previous.settled ? previous.target : isDarkNow(doc);
  const target = !base;
  const request = { id: ++requestSeq, target, settled: false };
  latestRequests.set(doc, request);
  const isCurrent = () => latestRequests.get(doc) === request;

  let applied = false;
  const commit = () => {
    // A superseded press must not touch anything; the newer one owns state.
    if (applied || !isCurrent()) return;
    applyWithoutTransitions(doc, apply, target);
    applied = true;
    if (typeof onChange === 'function') {
      try { onChange(target); } catch (err) { /* feedback must never block the switch */ }
    }
  };

  // Whatever happens to the transition, page, icons and saved preference
  // end on the latest requested state. Only the latest press settles.
  const settle = () => {
    if (!isCurrent()) return;
    if (!applied) {
      try { commit(); } catch (err) { /* reported below via resync */ }
    }
    request.settled = true;
    if (isDarkNow(doc) !== target) applyWithoutTransitions(doc, apply, target);
  };

  if (!trigger || !canAnimateThemeChange(doc, win)) {
    try {
      commit();
    } finally {
      settle();
    }
    return target;
  }

  const root = doc.documentElement;
  let geometry;
  try {
    const rect = trigger.getBoundingClientRect();
    geometry = computeRevealGeometry(rect, win.innerWidth, win.innerHeight);
  } catch (err) {
    commit();
    settle();
    return target;
  }

  forwardTriggerClicksDuringReveal(doc, trigger);

  let transition;
  try {
    for (const [name, value] of Object.entries(revealProperties(geometry))) {
      root.style.setProperty(name, value);
    }
    root.classList.add(THEME_REVEAL_ACTIVE_CLASS);
    transition = doc.startViewTransition(commit);
  } catch (err) {
    // Leave the reveal styles to a transition that is still running.
    if (!activeTransitions.has(doc)) {
      root.classList.remove(THEME_REVEAL_ACTIVE_CLASS);
      for (const name of REVEAL_PROPERTIES) root.style.removeProperty(name);
    }
    commit();
    settle();
    return target;
  }

  activeTransitions.set(doc, transition);

  // A skipped or failed transition rejects these; settle() handles state.
  Promise.resolve(transition.updateCallbackDone).catch(() => {});
  Promise.resolve(transition.ready).catch(() => {});

  Promise.resolve(transition.finished)
    .catch(() => {})
    .then(() => {
      // Only the newest transition owns the reveal styles; an older one
      // that was skipped by a rapid second press must not remove them.
      if (activeTransitions.get(doc) === transition) {
        activeTransitions.delete(doc);
        root.classList.remove(THEME_REVEAL_ACTIVE_CLASS);
        for (const name of REVEAL_PROPERTIES) root.style.removeProperty(name);
      }
      settle();
    });

  return target;
}
