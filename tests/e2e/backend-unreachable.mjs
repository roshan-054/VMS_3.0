// E2E: when the Apps Script backend can't be reached, the app works out why and says what to do.
//  1. Expired Google permission (Google answers with its own page, no CORS header): Health and
//     Live Team give the authorizeBackendUpdater steps, a banner links to the script, and the
//     banner goes away by itself once Google runs the script again.
//  2. No connection to Google at all: says so, no permission banner.
// Dev server on :5179, then node tests/e2e/backend-unreachable.mjs  (SHOTS=dir)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const NIGHT = process.env.NIGHT === '1';
const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 120) });

const browser = await chromium.launch();
const backend = createMockBackend();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
await attach(page, backend);
await login(page, BASE, backend);
if (NIGHT) await page.getByRole('button', { name: 'Toggle Night Mode' }).first().click().catch(() => {});

// What Google does when the script's permission has expired: an HTML sign-in page, no CORS header.
// (A foreign allow-origin makes the browser block it for the app, like the real page.)
const expired = (route) => route.fulfill({ status: 200, contentType: 'text/html', headers: { 'access-control-allow-origin': 'https://accounts.google.com' }, body: '<!DOCTYPE html><html><body>Authorization is required to perform that action.</body></html>' });
await page.route(/script\.google(usercontent)?\.com/, expired);

const banner = page.locator('#backend-permission-banner');
await page.getByRole('button', { name: /Health & Diagnostics/ }).first().click();
await page.getByRole('button', { name: /Run Diagnostics/ }).click();
await page.waitForFunction(() => document.body.innerText.includes('authorizeBackendUpdater'), null, { timeout: 40000 }).catch(() => {});
const healthText = await page.locator('div', { hasText: 'Google Apps Script Backend API' }).filter({ hasText: 'Unavailable' }).last().innerText().catch(() => '');
check('Health says how to re-authorize', /authorizeBackendUpdater/.test(healthText), healthText);
check('Health no longer shows bare "Failed to fetch"', !/Failed to fetch/.test(healthText), healthText);
check('Permission banner appears', await banner.isVisible(), '');
const href = await page.locator('#backend-permission-open-script').getAttribute('href').catch(() => '');
check('Banner links to the Apps Script editor', /^https:\/\/script\.google\.com\/home/.test(href || ''), href);
await page.screenshot({ path: `${SHOTS}/permission-health${NIGHT ? '-night' : ''}.png` });

await page.getByRole('button', { name: /Live Team/ }).first().click();
await page.waitForTimeout(3000);
const body = await page.locator('main').innerText().catch(() => '');
check('Live Team says how to re-authorize', /authorizeBackendUpdater/.test(body), body.match(/.*(authoriz|Failed).*/)?.[0]);
await page.screenshot({ path: `${SHOTS}/permission-live-team${NIGHT ? '-night' : ''}.png` });

// Still broken: "Check again" says so.
await page.locator('#backend-permission-check').click();
await page.waitForFunction(() => document.body.innerText.includes('Still blocked'), null, { timeout: 40000 }).catch(() => {});
check('Check again while still broken says "Still blocked"', await page.getByText('Still blocked').isVisible(), '');

// Deepak clicks Allow in Google: the script answers again. Banner clears itself.
await page.unroute(/script\.google(usercontent)?\.com/, expired);
await page.locator('#backend-permission-check').click();
await banner.waitFor({ state: 'detached', timeout: 40000 }).catch(() => {});
check('Banner disappears once Google runs the script again', !(await banner.isVisible()), '');
const toast = await page.getByText('The backend is working again.').isVisible().catch(() => false);
check('Says the backend works again', toast, '');

// No connection to Google at all (a few seconds later, as in real life).
await page.waitForTimeout(4000);
await page.route(/script\.google(usercontent)?\.com/, (route) => route.abort('failed'));
await page.getByRole('button', { name: /Health & Diagnostics/ }).first().click();
await page.getByRole('button', { name: /Run Diagnostics/ }).click();
await page.waitForFunction(() => document.body.innerText.includes("Can't reach Google"), null, { timeout: 40000 }).catch(() => {});
const netText = await page.locator('main').innerText();
check('No connection: says Google is unreachable', /Can't reach Google/.test(netText), netText.match(/.*Can't reach.*/)?.[0]);
check('No connection: no permission banner', !(await banner.isVisible()), '');
await page.screenshot({ path: `${SHOTS}/network-down${NIGHT ? '-night' : ''}.png` });

await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
