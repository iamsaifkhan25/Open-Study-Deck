#!/usr/bin/env node
/* ==========================================================================
   Lighthouse audit of the production build.

     npm run lighthouse                    build, serve and audit
     npm run lighthouse -- --no-build      audit the existing dist/
     LH_URL=https://example.com npm run lighthouse -- --no-build
                                           audit a deployed site instead

   Audits each page in PAGES on mobile and desktop, writes HTML and JSON
   reports plus summary.md / summary.json to reports/lighthouse/, prints a
   table, and exits with status 1 when a score is below its budget.
   Chrome is Playwright's Chromium unless CHROME_PATH is set.
   ========================================================================== */

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';

const PORT = Number(process.env.LH_PORT || 4174);
const BASE = (process.env.LH_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const OUT_DIR = resolve('reports/lighthouse');
const PAGES = ['/', '/about', '/privacy', '/contact', '/projects'];
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

// Minimum scores (0–100). Mobile performance uses Lighthouse's simulated
// slow-4G phone, so it gets a lower bar than desktop.
const BUDGETS = {
  mobile: { performance: 85, accessibility: 95, 'best-practices': 95, seo: 95 },
  desktop: { performance: 95, accessibility: 95, 'best-practices': 95, seo: 95 }
};

const args = new Set(process.argv.slice(2));

function run(cmd, cmdArgs) {
  return new Promise((ok, fail) => {
    const child = spawn(cmd, cmdArgs, { stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`${cmd} ${cmdArgs.join(' ')} exited with ${code}`))));
  });
}

async function waitFor(url, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server at ${url} did not start`);
}

async function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const { chromium } = await import('@playwright/test');
  return chromium.executablePath();
}

async function main() {
  let server = null;
  if (!process.env.LH_URL) {
    if (!args.has('--no-build')) await run('npm', ['run', 'build']);
    // Run Vite's CLI with this Node directly (not through npx), so killing
    // `server` stops the preview server itself.
    server = spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
      stdio: 'ignore'
    });
    await waitFor(`${BASE}/`);
  }

  const chrome = await chromeLauncher.launch({
    chromePath: await chromePath(),
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu']
  });

  await mkdir(OUT_DIR, { recursive: true });
  const rows = [];
  const failures = [];

  try {
    for (const formFactor of ['mobile', 'desktop']) {
      for (const page of PAGES) {
        const url = `${BASE}${page}`;
        const result = await lighthouse(
          url,
          { port: chrome.port, output: ['html', 'json'], logLevel: 'error', onlyCategories: CATEGORIES },
          formFactor === 'desktop' ? desktopConfig : undefined
        );
        const { lhr, report } = result;
        const name = `${page === '/' ? 'home' : page.slice(1)}-${formFactor}`;
        await writeFile(resolve(OUT_DIR, `${name}.html`), report[0]);
        await writeFile(resolve(OUT_DIR, `${name}.json`), report[1]);

        const scores = Object.fromEntries(CATEGORIES.map((c) => [c, Math.round((lhr.categories[c]?.score ?? 0) * 100)]));
        rows.push({ page, formFactor, ...scores, lcp: lhr.audits['largest-contentful-paint']?.displayValue, cls: lhr.audits['cumulative-layout-shift']?.displayValue });
        for (const c of CATEGORIES) {
          if (scores[c] < BUDGETS[formFactor][c]) failures.push(`${page} (${formFactor}) ${c} ${scores[c]} < ${BUDGETS[formFactor][c]}`);
        }
        // Name the audits that cost points, to make fixing easier.
        for (const c of CATEGORIES) {
          const missed = lhr.categories[c].auditRefs
            .filter((ref) => ref.weight > 0 && lhr.audits[ref.id].score !== null && lhr.audits[ref.id].score < 0.9)
            .map((ref) => ref.id);
          if (missed.length && scores[c] < 100) rows.at(-1)[`${c}_missed`] = missed;
        }
        console.log(`✓ ${name}: ${CATEGORIES.map((c) => `${c} ${scores[c]}`).join(' · ')}`);
      }
    }
  } finally {
    await chrome.kill();
    if (server) server.kill();
  }

  const header = '| Page | Device | Performance | Accessibility | Best practices | SEO | LCP | CLS |\n|---|---|---:|---:|---:|---:|---:|---:|';
  const table = rows.map((r) => `| ${r.page} | ${r.formFactor} | ${r.performance} | ${r.accessibility} | ${r['best-practices']} | ${r.seo} | ${r.lcp ?? '–'} | ${r.cls ?? '–'} |`).join('\n');
  const budgets = Object.entries(BUDGETS).map(([ff, b]) => `${ff}: ${CATEGORIES.map((c) => `${c} ≥ ${b[c]}`).join(', ')}`).join('\n- ');
  const md = `# Lighthouse scores\n\nAudited ${new Date().toISOString()} against ${BASE}.\n\n${header}\n${table}\n\nBudgets:\n- ${budgets}\n\n${failures.length ? `**Below budget:**\n- ${failures.join('\n- ')}\n` : 'All scores meet their budgets.\n'}`;
  await writeFile(resolve(OUT_DIR, 'summary.md'), md);
  await writeFile(resolve(OUT_DIR, 'summary.json'), JSON.stringify({ base: BASE, rows, budgets: BUDGETS, failures }, null, 2));

  console.log(`\n${header}\n${table}\n`);
  console.log(`Reports: ${OUT_DIR}`);
  if (failures.length) {
    console.error(`\nBelow budget:\n  ${failures.join('\n  ')}`);
    for (const r of rows) {
      for (const c of CATEGORIES) if (r[`${c}_missed`]) console.error(`  ${r.page} ${r.formFactor} ${c}: ${r[`${c}_missed`].join(', ')}`);
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
