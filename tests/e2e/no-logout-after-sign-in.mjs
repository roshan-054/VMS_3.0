// E2E: signing in never lets someone in for a few seconds and then throws them out unexplained.
//  1. Backend up but the sign-in requests are lost, account known on this computer: stays on the
//     sign-in page with a reason (it used to open the app offline, then log out).
//  2. Backend down: offline sign-in still works. When it is back, the sign-in page says why.
//  3. Saved sign-in older than 24 h: the sign-in page says it expired; signing in stays signed in.
//  4. A late rejection of an older token does not end a newer sign-in.
// Dev server on :5179, then node tests/e2e/no-logout-after-sign-in.mjs  (SHOTS=dir, NIGHT=1)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const NIGHT = process.env.NIGHT === '1';
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 110) });
const GOOGLE = /script\.google(usercontent)?\.com/;
const down = (route) => route.abort('failed');
const loginLost = (route) => (/"action":"login"/.test(route.request().postData() || '') ? route.abort('failed') : route.fallback());

const browser = await chromium.launch();
const backend = createMockBackend();
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
await page.addInitScript((n) => localStorage.setItem('vms_night_mode', String(n)), NIGHT);
await attach(page, backend);
const submit = page.locator('form button[type="submit"]');
const reason = page.locator('#signed-out-reason');
const appOpen = () => page.getByText('Scan & Record').first().isVisible();
const signOutLocally = async () => { await page.evaluate(() => { localStorage.removeItem('ops_token'); localStorage.removeItem('vms_current_user'); }); await page.goto(BASE); };
const fillAndSubmit = async () => {
  await page.getByPlaceholder(/email/i).first().fill(backend.ADMIN.email);
  await page.locator('input[type="password"]').first().fill(backend.ADMIN.password);
  await submit.click();
};
await login(page, BASE, backend); // this computer now knows the account

await signOutLocally();
await page.route(GOOGLE, loginLost);
await fillAndSubmit();
const error = page.locator('form p.font-medium');
await error.waitFor({ timeout: 20000 }).catch(() => {});
check('Lost sign-in: stays on the sign-in page', !(await appOpen()), '');
check('Lost sign-in: says why', /online, but Google dropped/.test(await error.innerText().catch(() => '')), await error.innerText().catch(() => ''));
await page.unroute(GOOGLE, loginLost);

await page.waitForTimeout(3500);
await page.route(GOOGLE, down);
await submit.click();
check('Backend down: offline sign-in still works', await page.waitForSelector('text=Scan & Record', { timeout: 20000 }).then(() => true, () => false), '');
await page.unroute(GOOGLE, down);
await page.evaluate(() => window.dispatchEvent(new Event('focus')));
await reason.waitFor({ timeout: 30000 }).catch(() => {});
check('Backend back: sign-in page explains', /signed in offline/.test(await reason.innerText().catch(() => '')), await reason.innerText().catch(() => ''));
await page.waitForTimeout(6000);
check('The reason stays on the page', await reason.isVisible(), '');
await page.screenshot({ path: `${SHOTS}/signed-out-reason-${NIGHT ? 'night' : 'light'}.png` });

await fillAndSubmit();
await page.waitForSelector('text=Scan & Record', { timeout: 20000 });
await page.evaluate(() => localStorage.setItem('ops_token', 'old-token-from-yesterday'));
await page.goto(BASE);
await reason.waitFor({ timeout: 30000 }).catch(() => {});
check('Expired sign-in: says it expired', /expired \(it lasts 24 hours\)/.test(await reason.innerText().catch(() => '')), await reason.innerText().catch(() => ''));

// Hold back the rejection of an old token until after a new sign-in.
await page.evaluate((e) => { localStorage.setItem('ops_token', 'older-token'); localStorage.setItem('vms_current_user', JSON.stringify({ name: 'Test Admin', email: e, role: 'Admin' })); }, backend.ADMIN.email);
const held = [];
const hold = (route) => (/"token":"older-token"/.test(route.request().postData() || '') ? void held.push(route) : route.fallback());
await page.route(GOOGLE, hold);
await page.goto(BASE);
await page.waitForTimeout(1500);
await page.getByTitle(/log ?out|sign ?out/i).or(page.getByRole('button', { name: /log ?out|sign ?out/i })).first().click();
await fillAndSubmit();
await page.waitForSelector('text=Scan & Record', { timeout: 20000 });
for (const r of held) await r.fallback().catch(() => {});
await page.waitForTimeout(12000);
check(`Late rejection of an old token (${held.length}) does not sign out`, held.length > 0 && (await appOpen()) && !(await submit.isVisible()), '');

await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
