// E2E: when the Apps Script backend can't be reached (Google's permission for the script expired,
// so the browser only gets "Failed to fetch"), Health & Diagnostics and Live Team say what to do.
// Dev server on :5179, then node tests/e2e/backend-unreachable.mjs  (SHOTS=dir)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 120) });

const browser = await chromium.launch();
const backend = createMockBackend();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
await attach(page, backend);
await login(page, BASE, backend);
// From now on Google refuses every call the way an expired authorization does (no CORS -> network error).
await page.route(/script\.google(usercontent)?\.com/, (route) => route.abort('failed'));

await page.getByRole('button', { name: /Health & Diagnostics/ }).first().click();
await page.getByRole('button', { name: /Run Diagnostics/ }).click();
const health = page.locator('div', { hasText: 'Google Apps Script Backend API' }).filter({ hasText: 'Unavailable' }).last();
await page.waitForFunction(() => document.body.innerText.includes('authorizeBackendUpdater'), null, { timeout: 30000 }).catch(() => {});
const healthText = await health.innerText();
check('Health says how to re-authorize', /authorizeBackendUpdater/.test(healthText), healthText);
check('Health no longer shows bare "Failed to fetch"', !/Failed to fetch/.test(healthText), healthText);
await page.screenshot({ path: `${SHOTS}/unreachable-health.png` });

await page.getByRole('button', { name: /Live Team/ }).first().click();
await page.waitForFunction(() => document.body.innerText.includes('authorizeBackendUpdater'), null, { timeout: 30000 }).catch(() => {});
const body = await page.locator('main').innerText().catch(() => page.locator('body').innerText());
check('Live Team says how to re-authorize', /authorizeBackendUpdater/.test(body), body.match(/.*(authoriz|Failed).*/)?.[0]);
await page.screenshot({ path: `${SHOTS}/unreachable-live-team.png` });

await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
