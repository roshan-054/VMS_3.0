// E2E: when a newer build is published the open tab updates itself (no Reload click), waits while
// someone is typing, comes back on the same tab/sub-tab, and does not loop. The audit log also
// refreshes itself when the browser tab is shown again (no "Refresh Live Data" click).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOT_DIR = process.env.SHOT_DIR || '';
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 140) });

const backend = createMockBackend({ manifests: 2 });
const rt = backend.rt;
const vsh = rt.sheets.get('PackVerificationLog') || rt.ss.insertSheet('PackVerificationLog');
if (vsh.getLastRow() === 0) vsh.appendRow(['Timestamp', 'Order ID', 'Platform', 'Assigned Packer', 'Verified By Packer', 'Packer Email', 'Processed By', 'Status', 'Total Required Items', 'Total Scanned Items', 'Items Summary', 'Scanned GTINs Log', 'Duration Seconds', 'Drive Video URL']);
const addLog = (id) => vsh.appendRow([new Date(), id, 'D2C', 'Ankit', 'Ankit', '', 'Ankit', 'MATCHED', 1, 1, '', '["8906191690568"]', 30, '']);
addLog('#OD-50001');

const browser = await chromium.launch();
for (const night of [false, true]) {
  const mode = night ? 'night' : 'light';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOT_DIR ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((n) => localStorage.setItem('vms_night_mode', n ? 'true' : 'false'), night);
  await attach(page, backend);
  let published = null; // null = same build (dev server has no version.json)
  await page.route(/version\.json/, (route) => published
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: published, time: new Date().toISOString() }) })
    : route.fulfill({ status: 404, body: '' }));
  let loads = 0;
  page.on('load', () => loads++);
  await login(page, BASE, backend);
  await page.getByRole('button', { name: /Order Processing/ }).first().click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: /Pack Verification Audit Logs/ }).first().click();
  await page.waitForTimeout(800);

  // Audit log refreshes itself when the tab is shown again.
  addLog(night ? '#OD-50003' : '#OD-50002');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(1500);
  const main = page.locator('main');
  check(`${mode}: audit log picked up a new event without Refresh`, (await main.innerText()).includes(night ? '#OD-50003' : '#OD-50002'));

  // Someone is typing in the search box when the new build is published.
  await page.getByTestId('audit-log-search').fill('ankit');
  published = 'newbuild-' + mode;
  const loadsBefore = loads;
  await page.waitForSelector('#new-version-banner', { timeout: 30000 });
  await page.waitForTimeout(1500);
  const bannerWait = await page.locator('#new-version-banner').innerText();
  check(`${mode}: waits while typing`, /when you finish typing/.test(bannerWait) && loads === loadsBefore, bannerWait);
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${mode}-waiting.png`, clip: { x: 0, y: 0, width: 1440, height: 220 } });

  await page.getByTestId('audit-log-search').fill('');
  await page.locator('body').click({ position: { x: 5, y: 890 } });
  await page.waitForTimeout(1500);
  const bannerSoon = await page.locator('#new-version-banner').innerText().catch(() => '');
  check(`${mode}: says it is updating`, /Updating automatically/.test(bannerSoon), bannerSoon);
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${mode}-updating.png`, clip: { x: 0, y: 0, width: 1440, height: 220 } });
  await page.waitForFunction((n) => performance.getEntriesByType('navigation').length && document.readyState === 'complete', null, { timeout: 20000 }).catch(() => {});
  const t0 = Date.now();
  while (loads === loadsBefore && Date.now() - t0 < 20000) await page.waitForTimeout(250);
  check(`${mode}: reloaded on its own`, loads === loadsBefore + 1, loads - loadsBefore);
  await page.waitForSelector('text=Pack Verification Audit Logs', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const auditActive = await page.locator('h2', { hasText: 'Pack Verification Audit Logs' }).count();
  check(`${mode}: came back on Order Processing > Audit Logs`, auditActive === 1);

  // The dev server still runs the old build id, so the check fires again: it must not loop.
  await page.waitForSelector('#new-version-banner', { timeout: 30000 });
  await page.waitForTimeout(12000);
  const bannerAfter = await page.locator('#new-version-banner').innerText();
  check(`${mode}: no reload loop, offers the button instead`, loads === loadsBefore + 1 && /Click Reload now/.test(bannerAfter), bannerAfter);
  check(`${mode}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.close();
}
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
