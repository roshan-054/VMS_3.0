// E2E: Order Processing > Pack Verification Audit Logs has a search box that covers the whole log
// (more than the 500 events the browser keeps locally), in light and night mode.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOT_DIR = process.env.SHOT_DIR || '';
const TOTAL = 750;

function seed(backend) {
  const rt = backend.rt;
  const sh = rt.sheets.get('PackVerificationLog') || rt.ss.insertSheet('PackVerificationLog');
  if (sh.getLastRow() === 0) sh.appendRow(['Timestamp', 'Order ID', 'Platform', 'Assigned Packer', 'Verified By Packer', 'Packer Email', 'Processed By', 'Status', 'Total Required Items', 'Total Scanned Items', 'Items Summary', 'Scanned GTINs Log', 'Duration Seconds', 'Drive Video URL']);
  const packers = ['Ankit', 'vineet'];
  const start = Date.now() - TOTAL * 15 * 60000;
  for (let i = 0; i < TOTAL; i++) {
    const p = packers[i % 2];
    const status = i % 37 === 5 ? 'MISMATCH' : 'MATCHED';
    const n = 1 + (i % 3);
    const gtins = Array.from({ length: n }, (_, k) => '89061916' + String(90000 + ((i + k) % 2000)).padStart(5, '0'));
    sh.appendRow([new Date(start + i * 15 * 60000), '#OD-' + (10000 + i), 'D2C', p, p, '', p, status, n, status === 'MISMATCH' ? n - 1 : n, '', JSON.stringify(gtins), 40, i % 4 ? 'https://drive.google.com/file/d/x' + i + '/view' : '']);
  }
}

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 120) });

for (const night of [false, true]) {
  const mode = night ? 'night' : 'light';
  const backend = createMockBackend({ manifests: 3 });
  seed(backend);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOT_DIR ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((n) => localStorage.setItem('vms_night_mode', n ? 'true' : 'false'), night);
  await attach(page, backend);
  await login(page, BASE, backend);
  await page.getByRole('button', { name: /Order Processing/ }).first().click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: /Pack Verification Audit Logs/ }).first().click();
  await page.waitForTimeout(800);

  const main = page.locator('main');
  const box = page.getByTestId('audit-log-search');
  const rows = () => main.locator('table tbody tr').count();
  let t = await main.innerText();
  check(`${mode}: search box shown`, await box.isVisible());
  check(`${mode}: header counts all ${TOTAL} events, not 500`, t.includes(`${TOTAL} Events`), t.match(/\d+ Events/)?.[0]);
  check(`${mode}: first page renders 200 rows with Show more`, (await rows()) === 200 && /Showing 200 of 750/.test(t), await rows());
  if (SHOT_DIR && !night) await page.screenshot({ path: `${SHOT_DIR}/${mode}-all.png` });

  // The oldest event is #OD-10000, far past the newest 500 the browser keeps.
  await box.fill('od10000');
  await page.waitForTimeout(300);
  t = await main.innerText();
  check(`${mode}: finds an old event outside the newest 500`, (await rows()) === 1 && t.includes('#OD-10000'), t.match(/\d+ of \d+ Events/)?.[0]);
  check(`${mode}: header says "1 of 750 Events"`, t.includes('1 of 750 Events'));

  await box.fill('vineet mismatch');
  await page.waitForTimeout(300);
  t = await main.innerText();
  const n = await rows();
  const bodyText = await main.locator('table tbody').innerText();
  check(`${mode}: "vineet mismatch" shows only vineet MISMATCH rows`, n > 0 && !/Ankit|MATCHED\b(?!.*MISMATCH)/.test(bodyText.replace(/MISMATCH/g, '')) && (bodyText.match(/MISMATCH/g) || []).length === n, n);
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${mode}-search.png` });

  await box.fill('8906191690005');
  await page.waitForTimeout(300);
  check(`${mode}: GTIN search finds rows`, (await rows()) > 0, await rows());

  await box.fill('zzz-no-such');
  await page.waitForTimeout(300);
  t = await main.innerText();
  check(`${mode}: no-match message`, /No events match/.test(t));
  if (SHOT_DIR && night) await page.screenshot({ path: `${SHOT_DIR}/${mode}-no-match.png` });
  await page.getByRole('button', { name: 'Clear search' }).last().click();
  await page.waitForTimeout(300);
  check(`${mode}: clear brings back all rows`, (await rows()) === 200 && (await box.inputValue()) === '');
  check(`${mode}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.close();
}
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
