/* ==========================================================================
   Tests for shared/theme-reveal.js with a mocked document/window.
   Browser rendering is covered separately; these check orchestration:
   fallbacks, the reveal animation request, rapid presses, and recovery
   from skipped or failed transitions.
   ========================================================================== */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  toggleThemeWithReveal,
  computeRevealGeometry,
  revealProperties,
  REVEAL_PROPERTIES,
  canAnimateThemeChange,
  THEME_REVEAL_ACTIVE_CLASS,
  THEME_SWITCHING_CLASS
} from '../shared/theme-reveal.js';

function classList(initial = []) {
  const set = new Set(initial);
  return {
    set,
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    }
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// A controllable stand-in for document.startViewTransition: the update
// callback runs on a microtask (as in browsers, after the old snapshot);
// starting a new transition skips the active one.
// `holdCallbacks`: transitions wait for the test to call startAnimation()
// instead of running their update callback on the next microtask.
// `media.reducedMotion` can be changed between presses.
function createEnv({ dark = false, supported = true, reducedMotion = false, rect, holdCallbacks = false } = {}) {
  const media = { reducedMotion };
  const animations = [];
  const transitions = [];
  const switchingDuringApply = [];
  const root = {
    classList: classList(),
    style: {
      props: new Map(),
      setProperty(k, v) { this.props.set(k, v); },
      removeProperty(k) { this.props.delete(k); }
    },
    offsetWidth: 100,
    animate(keyframes, options) { animations.push({ keyframes, options }); return {}; }
  };
  const body = { classList: classList(dark ? ['dark-mode'] : []), offsetWidth: 100 };
  const listeners = [];
  const doc = {
    documentElement: root,
    body,
    listeners,
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture }); }
  };

  if (supported) {
    doc.startViewTransition = (callback) => {
      const previous = transitions.find(t => !t.done);
      if (previous) previous.skip();

      const updateDone = deferred();
      const ready = deferred();
      const finished = deferred();
      const t = {
        done: false,
        callbackRan: false,
        updateCallbackDone: updateDone.promise,
        ready: ready.promise,
        finished: finished.promise,
        runCallback() {
          if (this.callbackRan) return;
          this.callbackRan = true;
          try { callback(); updateDone.resolve(); } catch (err) { updateDone.reject(err); throw err; }
        },
        skip() {
          if (this.done) return;
          try { this.runCallback(); } catch (err) { /* recorded via promise */ }
          this.done = true;
          ready.reject(new Error('AbortError'));
          finished.resolve();
        },
        startAnimation() {
          try { this.runCallback(); } catch (err) {
            this.done = true;
            ready.reject(err);
            finished.reject(err);
            return;
          }
          ready.resolve();
        },
        finish() {
          if (this.done) return;
          this.done = true;
          finished.resolve();
        }
      };
      transitions.push(t);
      if (!holdCallbacks) queueMicrotask(() => { if (!t.done) t.startAnimation(); });
      return t;
    };
  }

  const win = {
    innerWidth: 1000,
    innerHeight: 800,
    matchMedia: (q) => ({ matches: q.includes('reduced-motion') ? media.reducedMotion : false })
  };

  const r = rect || { left: 900, top: 20, width: 40, height: 40 };
  const trigger = {
    clicks: 0,
    click() { this.clicks++; },
    getBoundingClientRect: () => ({ ...r, right: r.left + r.width, bottom: r.top + r.height })
  };

  const saved = [];
  const feedback = [];
  const icons = { dark: dark };
  const apply = (isDark) => {
    switchingDuringApply.push(root.classList.contains(THEME_SWITCHING_CLASS));
    body.classList.toggle('dark-mode', isDark);
    icons.dark = isDark;
    saved.push(isDark ? 'dark' : 'light');
  };
  const onChange = (isDark) => feedback.push(isDark);

  return { doc, win, root, body, trigger, apply, onChange, saved, feedback, icons, animations, transitions, switchingDuringApply, media };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function press(env) {
  return toggleThemeWithReveal({ trigger: env.trigger, apply: env.apply, onChange: env.onChange, doc: env.doc, win: env.win });
}

function isDark(env) {
  return env.body.classList.contains('dark-mode');
}

describe('reveal geometry', () => {
  test('centre of the button and radius to the farthest viewport corner', () => {
    const g = computeRevealGeometry({ left: 900, top: 20, width: 40, height: 40 }, 1000, 800);
    assert.equal(g.x, 920);
    assert.equal(g.y, 40);
    assert.equal(g.radius, Math.hypot(920, 760)); // bottom-left corner
  });

  test('narrow mobile viewport', () => {
    const g = computeRevealGeometry({ left: 330, top: 12, width: 32, height: 32 }, 375, 667);
    assert.equal(g.radius, Math.hypot(346, 639));
  });

  test('custom properties carry the centre and end radius', () => {
    assert.deepEqual(revealProperties({ x: 10, y: 20, radius: 300 }), {
      '--theme-reveal-x': '10px',
      '--theme-reveal-y': '20px',
      '--theme-reveal-r': '300px'
    });
    assert.deepEqual(Object.keys(revealProperties({ x: 0, y: 0, radius: 0 })), [...REVEAL_PROPERTIES]);
  });
});

describe('reveal CSS (styles/widgets.css)', () => {
  const css = readFileSync(new URL('../styles/widgets.css', import.meta.url), 'utf8');

  test('400ms ease-out growing circle on ::view-transition-new(root), scoped to the reveal', () => {
    assert.match(css, /html\.theme-reveal-active::view-transition-new\(root\)\s*\{\s*animation:\s*theme-reveal 400ms ease-out both;\s*\}/);
    const keyframes = css.match(/@keyframes theme-reveal\s*\{([\s\S]*?)\n\}/);
    assert.ok(keyframes, 'theme-reveal keyframes present');
    assert.match(keyframes[1], /from\s*\{\s*clip-path:\s*circle\(0px at var\(--theme-reveal-x\) var\(--theme-reveal-y\)\);/);
    assert.match(keyframes[1], /to\s*\{\s*clip-path:\s*circle\(var\(--theme-reveal-r\) at var\(--theme-reveal-x\) var\(--theme-reveal-y\)\);/);
  });

  test('default crossfade and blend mode disabled only during the reveal', () => {
    assert.match(css, /html\.theme-reveal-active::view-transition-old\(root\),\s*html\.theme-reveal-active::view-transition-new\(root\)\s*\{\s*animation:\s*none;\s*mix-blend-mode:\s*normal;\s*\}/);
    const unscoped = css.split('\n').filter(line => /::view-transition/.test(line) && !/theme-reveal-active/.test(line));
    assert.deepEqual(unscoped, []);
  });

  test('transition suppression rule is scoped to the switching class', () => {
    assert.match(css, /html\.theme-switching \*,[\s\S]*?transition:\s*none !important;/);
  });
});

describe('canAnimateThemeChange', () => {
  test('false without the View Transition API, with reduced motion, or without animate()', () => {
    assert.equal(canAnimateThemeChange(createEnv({ supported: false }).doc, createEnv().win), false);
    const reduced = createEnv({ reducedMotion: true });
    assert.equal(canAnimateThemeChange(reduced.doc, reduced.win), false);
    const ok = createEnv();
    assert.equal(canAnimateThemeChange(ok.doc, ok.win), true);
  });
});

describe('instant fallbacks', () => {
  for (const [name, opts] of [['unsupported browser', { supported: false }], ['reduced motion', { reducedMotion: true }]]) {
    test(`${name}: applied synchronously with transitions suppressed, no reveal`, () => {
      const env = createEnv(opts);
      assert.equal(press(env), true);
      assert.equal(isDark(env), true, 'applied before press() returns');
      assert.deepEqual(env.saved, ['dark']);
      assert.deepEqual(env.feedback, [true]);
      assert.deepEqual(env.switchingDuringApply, [true]);
      assert.equal(env.root.classList.contains(THEME_SWITCHING_CLASS), false);
      assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
      assert.equal(env.animations.length, 0);
      assert.equal(env.transitions.length, 0);

      assert.equal(press(env), false);
      assert.equal(isDark(env), false);
      assert.deepEqual(env.saved, ['dark', 'light']);
    });
  }

  test('startViewTransition throwing falls back to an instant switch', () => {
    const env = createEnv();
    env.doc.startViewTransition = () => { throw new Error('InvalidStateError'); };
    press(env);
    assert.equal(isDark(env), true);
    assert.deepEqual(env.saved, ['dark']);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
  });
});

describe('animated reveal', () => {
  test('light to dark: one view transition, circle grows from the button', async () => {
    const env = createEnv();
    press(env);
    assert.equal(env.transitions.length, 1);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), true);
    assert.equal(env.root.style.props.get('--theme-reveal-x'), '920px');
    assert.equal(env.root.style.props.get('--theme-reveal-y'), '40px');
    assert.equal(env.root.style.props.get('--theme-reveal-r'), `${Math.hypot(920, 760)}px`);
    assert.equal(isDark(env), false, 'change happens inside the transition callback');

    await flush();
    assert.equal(isDark(env), true);
    assert.equal(env.animations.length, 0, 'no script-created animations (CSS drives the reveal)');
    assert.deepEqual(env.switchingDuringApply, [true]);

    env.transitions[0].finish();
    await flush();
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false, 'reveal styles removed afterwards');
    assert.equal(env.root.style.props.size, 0);
    assert.deepEqual(env.saved, ['dark']);
    assert.deepEqual(env.feedback, [true]);
  });

  test('dark to light: the same growing reveal from the same point (never shrinking)', async () => {
    const env = createEnv({ dark: true });
    press(env);
    assert.equal(env.transitions.length, 1);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), true);
    assert.equal(env.root.style.props.get('--theme-reveal-x'), '920px');
    assert.equal(env.root.style.props.get('--theme-reveal-y'), '40px');
    await flush();
    env.transitions[0].finish();
    await flush();
    assert.equal(isDark(env), false);
    assert.equal(env.animations.length, 0);
  });

  test('rapid presses alternate correctly and end on the last requested state', async () => {
    const env = createEnv();
    assert.equal(press(env), true);   // before the first callback has run
    assert.equal(press(env), false);
    assert.equal(press(env), true);
    await flush();
    const last = env.transitions[env.transitions.length - 1];
    last.finish();
    await flush();
    assert.equal(isDark(env), true);
    assert.equal(env.icons.dark, true);
    assert.deepEqual(env.saved, ['dark'], 'superseded presses write nothing');
    assert.deepEqual(env.feedback, [true], 'feedback only for the press that took effect');
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);

    // Button still works afterwards.
    press(env);
    await flush();
    env.transitions[env.transitions.length - 1].finish();
    await flush();
    assert.equal(isDark(env), false);
  });

  test('a press during a running reveal starts a fresh transition from the current state', async () => {
    const env = createEnv();
    press(env);
    await flush();            // first reveal is animating; page is dark underneath
    assert.equal(isDark(env), true);
    press(env);               // skips the first, starts a new one
    assert.equal(env.transitions[0].done, true);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), true, 'skipped transition does not remove the new one\'s styles');
    await flush();
    assert.equal(isDark(env), false);
    assert.equal(env.root.style.props.get('--theme-reveal-x'), '920px', 'properties kept for the running reveal');
    env.transitions[1].finish();
    await flush();
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
    assert.deepEqual(env.saved, ['dark', 'light']);
  });

  test('a transition skipped before animating still applies the change', async () => {
    const env = createEnv();
    press(env);
    env.transitions[0].skip();
    await flush();
    assert.equal(isDark(env), true);
    assert.deepEqual(env.saved, ['dark']);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
    assert.equal(env.root.style.props.size, 0);
  });

  test('an update callback that throws once is retried so state stays in sync', async () => {
    const env = createEnv();
    let calls = 0;
    const flakyApply = (d) => {
      calls++;
      if (calls === 1) throw new Error('storage unavailable');
      env.apply(d);
    };
    toggleThemeWithReveal({ trigger: env.trigger, apply: flakyApply, doc: env.doc, win: env.win });
    await flush();
    await flush();
    assert.equal(isDark(env), true);
    assert.deepEqual(env.saved, ['dark']);
    assert.equal(env.root.classList.contains(THEME_SWITCHING_CLASS), false, 'transition suppression never left on');
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
  });

  test('feedback errors never block the switch', async () => {
    const env = createEnv({ supported: false });
    toggleThemeWithReveal({ trigger: env.trigger, apply: env.apply, onChange: () => { throw new Error('toast'); }, doc: env.doc, win: env.win });
    assert.equal(isDark(env), true);
  });

  test('missing trigger falls back to instant', () => {
    const env = createEnv();
    toggleThemeWithReveal({ trigger: null, apply: env.apply, doc: env.doc, win: env.win });
    assert.equal(isDark(env), true);
    assert.equal(env.transitions.length, 0);
  });
});

describe('clicks during a running reveal', () => {
  function clickEvent(target, x, y) {
    return {
      target, clientX: x, clientY: y,
      prevented: false, stopped: false,
      preventDefault() { this.prevented = true; },
      stopPropagation() { this.stopped = true; }
    };
  }

  test('a click hit-tested to <html> over the toggle is forwarded to it', async () => {
    const env = createEnv();
    press(env);
    const handlers = env.doc.listeners.filter(l => l.type === 'click' && l.capture);
    assert.equal(handlers.length, 1, 'one capture listener installed');
    const onButton = clickEvent(env.root, 920, 40);
    handlers[0].fn(onButton);
    assert.equal(env.trigger.clicks, 1);
    assert.equal(onButton.prevented && onButton.stopped, true);
  });

  test('ignored outside the toggle, on other targets, or when no reveal is running', async () => {
    const env = createEnv();
    press(env);
    const [{ fn }] = env.doc.listeners;
    fn(clickEvent(env.root, 100, 500));          // elsewhere on the page
    fn(clickEvent({ tagName: 'BUTTON' }, 920, 40)); // already reached a real element
    assert.equal(env.trigger.clicks, 0);
    await flush();
    env.transitions[0].finish();
    await flush();
    fn(clickEvent(env.root, 920, 40));           // reveal finished
    assert.equal(env.trigger.clicks, 0);
  });

  test('installed once per document even after many presses', async () => {
    const env = createEnv();
    for (let i = 0; i < 4; i++) press(env);
    await flush();
    assert.equal(env.doc.listeners.length, 1);
  });

  test('not installed for instant fallbacks', () => {
    const env = createEnv({ supported: false });
    press(env);
    assert.equal(env.doc.listeners.length, 0);
  });
});

describe('superseded requests (race regression)', () => {
  test('an older held transition cannot override a newer instant switch', async () => {
    const env = createEnv({ holdCallbacks: true });

    // Press 1: request dark with a reveal; its update callback is held.
    assert.equal(press(env), true);
    const older = env.transitions[0];
    assert.equal(older.callbackRan, false);
    assert.equal(isDark(env), false);

    // Press 2 under reduced motion: light applies instantly.
    env.media.reducedMotion = true;
    assert.equal(press(env), false);
    assert.equal(isDark(env), false);
    assert.equal(env.transitions.length, 1, 'instant path starts no transition');
    assert.deepEqual(env.saved, ['light']);
    assert.deepEqual(env.feedback, [false]);

    // The older transition now runs its callback and finishes.
    older.startAnimation();
    await flush();
    older.finish();
    await flush();
    await flush();

    assert.equal(isDark(env), false, 'page stays light');
    assert.equal(env.icons.dark, false, 'moon icon still shown');
    assert.equal(env.saved[env.saved.length - 1], 'light', 'saved preference still light');
    assert.ok(!env.saved.includes('dark'), 'dark was never written');
    assert.deepEqual(env.feedback, [false], 'no stale dark feedback');
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
    assert.equal(env.root.style.props.size, 0);
  });

  test('after the race the next press starts from the page as shown', async () => {
    const env = createEnv({ holdCallbacks: true });
    press(env);
    const older = env.transitions[0];
    env.media.reducedMotion = true;
    press(env);
    older.startAnimation();
    older.finish();
    await flush();

    env.media.reducedMotion = false;
    assert.equal(press(env), true, 'next press requests dark again');
    const next = env.transitions[1];
    next.startAnimation();
    await flush();
    assert.equal(isDark(env), true);
    next.finish();
    await flush();
    assert.equal(env.icons.dark, true);
    assert.deepEqual(env.saved, ['light', 'dark']);
    assert.deepEqual(env.feedback, [false, true]);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
  });

  test('a superseded held transition cannot touch a newer reveal', async () => {
    const env = createEnv({ holdCallbacks: true });
    press(env);                       // dark, held
    assert.equal(press(env), false);  // skips the first; its callback runs now
    assert.equal(env.transitions[0].done, true);
    assert.deepEqual(env.saved, [], 'superseded callback applied nothing');
    assert.deepEqual(env.feedback, []);
    await flush();
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), true, 'newer reveal keeps its class');
    assert.equal(env.root.style.props.size, 3, 'newer reveal keeps its properties');

    const newer = env.transitions[1];
    newer.startAnimation();
    await flush();
    newer.finish();
    await flush();
    assert.equal(isDark(env), false);
    assert.deepEqual(env.saved, ['light']);
    assert.deepEqual(env.feedback, [false]);
    assert.equal(env.root.classList.contains(THEME_REVEAL_ACTIVE_CLASS), false);
  });
});
