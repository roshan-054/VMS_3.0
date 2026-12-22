// E2E: signing in is quick, stays signed in, and one request held back by Google does not matter.
// Apps Script is the real Code.gs (harness) with 1 s of latency, like the live one on a normal day.
// Dev server on :5179, then node tests/e2e/fast-sign-in.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 110) });
const browser = await chromium.launch();
const backend = createMockBackend({ latencyMs: 1000 });
const isLogin = (route) => /"action":"login"/.test(route.request().postData() || '');

async function signIn(hold) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await attach(page, backend);
  let logins = 0;
  await page.route(/script\.google(usercontent)?\.com/, async (route) => {
    if (!isLogin(route)) return route.fallback();
    logins++;
    if (hold && logins === 1) await new Promise((r) => setTimeout(r, 9000));
    return route.fallback().catch(() => {});
  });
  await page.goto(BASE);
  await page.getByPlaceholder(/email/i).first().fill(backend.ADMIN.email);
  await page.locator('input[type="password"]').first().fill(backend.ADMIN.password);
  const start = Date.now();
  await page.locator('form button[type="submit"]').click();
  await page.waitForSelector('text=Scan & Record', { timeout: 20000 });
  const ms = Date.now() - start;
  await page.waitForTimeout(hold ? 8000 : 4000);
  const stays = await page.getByText('Scan & Record').first().isVisible() && !(await page.locator('form button[type="submit"]').filter({ hasText: 'Sign In' }).isVisible());
  await context.close();
  return { ms, stays, logins };
}
const log = backend.rt.sheets.get('SecurityLog');
const first = await signIn(false);
check('First sign-in under 3 s', first.ms < 3000, `${first.ms} ms`);
check('Stays signed in', first.stays, '');
check('Logged once in SecurityLog', log.rows.filter((r) => r[2] === 'LOGIN' && r[3] === 'SUCCESS').length === 1, '');
const again = await signIn(false);
check('Next sign-in under 3 s and stays', again.ms < 3000 && again.stays, `${again.ms} ms`);
check('Only one login request each time', first.logins === 1 && again.logins === 1, `${first.logins}, ${again.logins}`);
const held = await signIn(true);
check('First request held back 9 s: second copy signs in', held.ms < 5500 && held.logins === 2, `${held.ms} ms`);
check('The late first answer changes nothing', held.stays, '');
await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
