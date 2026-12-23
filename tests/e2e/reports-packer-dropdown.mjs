// E2E: Reports timestamps show as DD-MMM-YY HH:mm:ss.
// Reports "Packer Filter" is a dropdown of packers (All Packers + each approved packer,
// admins in their own group), and picking a packer filters the report to that packer.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOT = process.env.SHOT || '';
const backend = createMockBackend();
const users = backend.rt.sheets.get('Users');
users.appendRow([new Date(), 'Vineet', 'vineet@vms.com', 'x', 'User', 'Approved']);
users.appendRow([new Date(), 'Pat Packer', 'pat@test.local', 'x', 'User', 'Approved']);
users.appendRow([new Date(), 'Waiting Person', 'pending@test.local', 'x', 'User', 'Pending']);
const log = backend.rt.sheets.get('OrderLog');
log.appendRow([new Date(), 'ORD-VINEET-1', 'Amazon', 'vineet@vms.com', 'FILE_V1', '', '1 MB', 'Completed', 'Forward', 'j1', 'video/mp4', 'READY']);
log.appendRow([new Date(), 'ORD-VINEET-2', 'D2C', 'vineet@vms.com', 'FILE_V2', '', '1 MB', 'Completed', 'Forward', 'j2', 'video/mp4', 'READY']);
log.appendRow([new Date(), 'ORD-PAT-1', 'Amazon', 'pat@test.local', 'FILE_P1', '', '1 MB', 'Completed', 'Forward', 'j3', 'video/mp4', 'READY']);

const browser = await chromium.launch();
// India time: "This Month" must start on the 1st, not the last day of the previous month (UTC).
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOT ? 2 : 1, timezoneId: 'Asia/Kolkata' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await attach(page, backend);
await login(page, BASE, backend);
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 160) });

await page.getByRole('button', { name: /^Reports$/ }).first().click();
const sel = page.locator('#report-packer-filter');
await sel.waitFor({ timeout: 15000 });
await page.waitForFunction(() => document.querySelectorAll('#report-packer-filter option').length > 1, null, { timeout: 15000 });
check('packer filter is a dropdown', (await sel.evaluate((el) => el.tagName)) === 'SELECT');
check('no free-text packer box left', (await page.locator('input[placeholder="e.g. packer@vms"]').count()) === 0);
const opts = await sel.locator('option').allTextContents();
check('first option is All Packers', opts[0] === 'All Packers', opts.join(' | '));
check('lists approved packers', opts.some((o) => o.includes('vineet@vms.com')) && opts.some((o) => o.includes('pat@test.local')), opts.join(' | '));
check('pending users not listed', !opts.some((o) => o.includes('pending@test.local')));
check('admins in their own group', (await sel.locator('optgroup[label="Admins"] option').allTextContents()).some((o) => o.includes('admin@test.local')));
check('All Packers selected by default', (await sel.inputValue()) === '');

await page.getByRole('button', { name: 'This Month', exact: true }).click();
const dates = page.locator('#report-dates');
const cal = page.locator('#report-dates-calendar');
check('one date field, no separate From and To boxes', (await dates.count()) === 1 && (await page.locator('main input[type="date"]').count()) === 0);
check('This Month starts on the 1st (India time)', /^01-/.test((await dates.innerText()).trim()), await dates.innerText());
await dates.click();
await cal.getByLabel('Previous month').click();
await cal.locator('[data-day$="-12"]').click();
await cal.locator('[data-day$="-05"]').hover();
if (process.env.SHOT_CAL) await page.screenshot({ path: process.env.SHOT_CAL });
await cal.locator('[data-day$="-05"]').click();
check('calendar picks a range in either order', /^05-\w{3}-\d{2} to 12-\w{3}-\d{2}$/.test((await dates.innerText()).trim()) && (await cal.count()) === 0, await dates.innerText());
await page.locator('#preview-report-btn').click();
await page.waitForTimeout(1200);
check('last month\'s range leaves out today\'s orders', !/ORD-VINEET-1/.test(await page.locator('main').innerText()));
await page.getByRole('button', { name: 'Today', exact: true }).click();
await page.locator('#preview-report-btn').click();
await page.waitForTimeout(1200);
let t = await page.locator('main').innerText();
const firstRow = await page.locator('tbody tr').first().innerText();
check('Timestamp shows DD-MMM-YY HH:mm:ss', /\b\d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2}\b/.test(firstRow), firstRow);
check('no raw ISO timestamps in the table', !/\d{4}-\d{2}-\d{2}T\d{2}:/.test(t));
check('All Packers shows every packer', ['ORD-VINEET-1', 'ORD-VINEET-2', 'ORD-PAT-1'].every((o) => t.includes(o)));

await sel.selectOption('vineet@vms.com');
await page.locator('#preview-report-btn').click();
await page.waitForTimeout(1200);
t = await page.locator('main').innerText();
check('picking Vineet shows only Vineet rows', t.includes('ORD-VINEET-1') && t.includes('ORD-VINEET-2') && !t.includes('ORD-PAT-1'));
if (SHOT) {
  await sel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: SHOT, fullPage: false });
  if (process.env.SHOT2) {
    await page.locator('tbody tr').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.SHOT2, fullPage: false });
  }
}

await page.getByRole('button', { name: /Reset Filter Options/ }).click();
check('Reset goes back to All Packers', (await sel.inputValue()) === '');
const raw = await page.locator('main').evaluate((el) => el.textContent || '');
check('other filters still there', ['Platform', 'Recording Type', 'Video Status', 'Report Dates'].every((w) => raw.includes(w)));
check('no page errors', errors.length === 0, errors.join(' | '));
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
