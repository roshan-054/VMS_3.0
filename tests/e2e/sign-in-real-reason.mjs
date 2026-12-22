// E2E: signing in on a new device while the backend is unreachable says WHY, not just
// "The server cannot be reached".
//  1. Expired Google permission: banner + authorizeBackendUpdater steps; sign-in works once fixed.
//  2. No connection to Google: says to check the internet or firewall, no permission banner.
// Dev server on :5179, then node tests/e2e/sign-in-real-reason.mjs  (SHOTS=dir)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 120) });
const GOOGLE = /script\.google(usercontent)?\.com/;
const expired = (route) => route.fulfill({ status: 200, contentType: 'text/html', headers: { 'access-control-allow-origin': 'https://accounts.google.com' }, body: '<!DOCTYPE html><html><body>Authorization is required to perform that action.</body></html>' });
const down = (route) => route.abort('failed');

const browser = await chromium.launch();
for (const night of [false, true]) {
  const mode = night ? 'night' : 'light';
  for (const [name, handler, expected] of [['permission', expired, /authorizeBackendUpdater/], ['network', down, /Can't reach Google/]]) {
    const backend = createMockBackend();
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript((n) => localStorage.setItem('vms_night_mode', String(n)), night);
    await attach(page, backend);
    await page.route(GOOGLE, handler);
    await page.goto(BASE);
    await page.getByPlaceholder(/email/i).first().fill(backend.ADMIN.email);
    await page.locator('input[type="password"]').first().fill(backend.ADMIN.password);
    const submit = page.locator('form button[type="submit"]');
    await submit.click();
    const error = page.locator('form p.font-medium');
    await error.waitFor({ timeout: 40000 }).catch(() => {});
    const text = await error.innerText().catch(() => '');
    check(`${mode} ${name}: gives the real reason`, expected.test(text), text);
    check(`${mode} ${name}: no generic offline message`, !/Offline sign-in only works/.test(text), text);
    const banner = await page.locator('#backend-permission-banner').isVisible();
    check(`${mode} ${name}: banner ${name === 'permission' ? 'shown' : 'not shown'}`, banner === (name === 'permission'), '');
    await page.screenshot({ path: `${SHOTS}/sign-in-${name}-${mode}.png` });
    await page.unroute(GOOGLE, handler);
    await submit.click();
    const inside = await page.waitForSelector('text=Scan & Record', { timeout: 20000 }).then(() => true, () => false);
    check(`${mode} ${name}: sign-in works once the backend is back`, inside, '');
    await page.close();
  }
}
await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
