// E2E: the sign-in page says whose form it is and which password to use (Google Safe Browsing
// flagged the site as deceptive, Dec 2026). Dev server on :5179, then
// node tests/e2e/sign-in-says-what-it-is.mjs  (SHOTS=dir to save screenshots)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const results = [];
const check = (name, ok) => results.push({ check: name, pass: !!ok });
const browser = await chromium.launch();
const backend = createMockBackend();
for (const night of [false, true]) {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    await attach(page, backend);
    await page.addInitScript((n) => localStorage.setItem('vms_night_mode', String(n)), night);
    await page.goto(BASE);
    const tag = `${night ? 'night' : 'light'}-${width}`;
    const note = page.locator('#auth-purpose');
    const pass = page.locator('form input[placeholder="••••••••"]');
    await note.waitFor();
    check(`${tag}: says staff tool, not Google password`, /staff tool.*never your Google/.test(await note.innerText()));
    check(`${tag}: password field is current-password`, (await pass.getAttribute('autocomplete')) === 'current-password');
    check(`${tag}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${tag}.png` });
    await page.getByRole('button', { name: /Create Account/ }).click();
    check(`${tag}: sign-up warns against reusing passwords`, /Do not reuse/.test(await note.innerText()));
    check(`${tag}: sign-up field is new-password`, (await pass.getAttribute('autocomplete')) === 'new-password');
    await context.close();
  }
}
await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
