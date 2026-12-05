// E2E (Deepak, 03-Dec-26): Order Processing page in a calm, minimal style.
// Every order card still shows order ID, platform, status, assigned to, processed by + date,
// packed date, items with GTIN/SKU, qty controls, note, edit/delete and the drive video link.
// Light and night mode. SHOTS=dir saves screenshots.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '';
const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dmy = (d) => `${String(d.getDate()).padStart(2, '0')}-${mon[d.getMonth()]}-${String(d.getFullYear()).slice(2)}`;

function seed(backend) {
  const sh = backend.rt.sheets.get('OrderManifest');
  const rt = backend.rt;
  const users = rt.sheets.get('Users');
  users.appendRow([new Date(), 'Vineet', 'vineet@test.local', 'x', 'User', 'Approved']);
  const it = (name, sku, gtin, q) => ({ id: sku, productName: name, shortName: name, sku, gtin, quantity: q });
  const now = Date.now();
  const t = (m) => new Date(now - m * 60000).toISOString();
  sh.appendRow([t(200), '#OD-10680', 'D2C', 'Vineet', 'vineet@test.local', 'Shivansh', 'shivansh@test.local', 3, JSON.stringify([it('Kumkum Powder', 'UP-KUM-01', '8906191690025', 1), it('Itra (Sandalwood and Rose)', 'SA-IT-SARO-02', '8906191691527', 2)]), 'Pending', 'From Shopify', '', '', '']);
  sh.appendRow([t(150), '#OD-10681', 'D2C', 'Test Admin', 'admin@test.local', 'Shivansh', 'shivansh@test.local', 1, JSON.stringify([it('Ashtgandha Chandan Powder', 'UP-AST-CH-01', '8906191691602', 1)]), 'Pending', '', '', '', '']);
  sh.appendRow([t(120), '#OD-10684', 'Amazon', 'Test Admin', 'admin@test.local', 'Shivansh', 'shivansh@test.local', 3, JSON.stringify([it('Kumkum Powder', 'UP-KUM-01', '8906191690025', 1), it('Bhimseni Karpoor', 'TA-BHK-01', '8906191691633', 2)]), 'Packed', 'Fragile', t(30), 'Test Admin', 'https://drive.google.com/file/d/abc/view']);
}

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 140) });
for (const night of [false, true]) {
  const backend = createMockBackend({ manifests: 0 });
  seed(backend);
  const page = await browser.newPage({ viewport: { width: Number(process.env.VW || 1440), height: 1500 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((n) => localStorage.setItem('vms_night_mode', n ? 'true' : 'false'), night);
  await attach(page, backend);
  await login(page, BASE, backend);
  await page.getByRole('button', { name: /Order Processing/ }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Manifest Orders/ }).first().click();
  await page.waitForTimeout(1000);
  const mode = night ? 'night' : 'light';
  const main = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  for (const w of ['#OD-10680', '#OD-10681', '#OD-10684', 'D2C', 'Amazon', 'Pending', 'Packed', 'Vineet', 'Shivansh',
    'Kumkum Powder', '8906191690025', 'UP-KUM-01', 'From Shopify', 'Fragile', 'Start Packing', 'Export CSV', 'Export Excel', 'Auto-Reconcile',
    'Pending Packing', 'Packed & Verified']) check(`${mode}: shows ${w}`, main.toLowerCase().includes(w.toLowerCase()), w);
  check(`${mode}: processed date DD-MMM-YY`, main.includes(dmy(new Date())), dmy(new Date()));
  check(`${mode}: packed badge`, (await page.locator('[data-testid="packed-at-badge"]').count()) === 1);
  const pb = (await page.locator('[data-testid="packed-at-badge"]').first().innerText()).replace(/\s+/g, ' ');
  check(`${mode}: packed badge shows DD-MMM-YY + time`, /Packed: \d{2}-[A-Z][a-z]{2}-\d{2},?\s+\d{2}:\d{2}/.test(pb), pb);
  check(`${mode}: packed shows only date & time (no packer name)`, !/\bby\b/.test(pb), pb);
  check(`${mode}: pending rows say not packed yet`, (await page.locator('[data-testid="packed-at-pending"]').count()) === 2);
  if (SHOTS) {
    const row = page.locator('[data-testid="manifest-order-row"]').filter({ hasText: '#OD-10684' });
    await row.screenshot({ path: `${SHOTS}/${mode}-packed-row.png` });
  }
  check(`${mode}: drive video link`, (await page.locator('a[href*="drive.google.com/file/d/abc"]').count()) === 1);
  check(`${mode}: edit + delete per order`, (await page.getByTitle('Edit manifest order').count()) === 3 && (await page.getByTitle('Delete from manifest').count()) === 3);
  check(`${mode}: qty +/- on pending items`, (await page.getByTitle('Increase Quantity').count()) === 3 && (await page.getByTitle('Decrease Quantity').count()) === 3);
  // qty + works
  const q2 = async () => ((await page.locator('main').innerText()).match(/Qty:?\s*2\b/gi) || []).length;
  const before = await q2();
  await page.getByTitle('Increase Quantity').first().click();
  await page.waitForTimeout(800);
  const after = await q2();
  check(`${mode}: qty + updates`, after === before + 1, `${before} -> ${after}`);
  if (SHOTS) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${SHOTS}/${mode}-page.png`, fullPage: false });
    const q = page.getByText('Manifest Order Queue').first();
    await q.scrollIntoViewIfNeeded();
    const b = await q.boundingBox();
    await page.screenshot({ path: `${SHOTS}/${mode}-queue.png`, clip: { x: 0, y: Math.max(0, b.y - 40), width: Number(process.env.VW || 1440), height: 1150 } });
  }
  check(`${mode}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.close();
}
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
