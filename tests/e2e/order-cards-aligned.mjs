// E2E (Deepak, 05-Dec-26): order cards look consistent. Cards sit in aligned rows; cards in a
// row share the same top and height, and their header, info, products and footer line up.
// Long product lists show 3 items plus a "Show N more" toggle so one big order doesn't stretch
// the whole row. The footer no longer repeats "Assigned to <name>" (it's in the info row).
// Light + night + mobile. SHOTS=dir saves screenshots; ONLY_SHOTS=1 takes shots only (for "before").
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '';
const ONLY_SHOTS = process.env.ONLY_SHOTS === '1';

const it = (name, sku, gtin, q) => ({ id: sku, productName: name, shortName: name, sku, gtin, quantity: q });
const P = [
  it('Shankha', 'SU-SHAN-01', '8906191692012', 1),
  it('Ghee Wicks', 'TA-WI-GH-02', '8906191690568', 1),
  it('Yagyo pavitam', 'SI-PA-YA-01', '8906191690605', 2),
  it('Kamalgatte ki Mala', 'SI-MA-KAM-01', '8906191690643', 1),
  it('Karungali Mala', 'SI-MA-KARU-01', '8906191692029', 1),
];
// newest first: [items, status, note]
const SHAPE = [
  [1, 'Pending', 'From Shopify'], [1, 'Pending', 'From Shopify'], [1, 'Pending', ''],
  [2, 'Pending', 'From Shopify'], [1, 'Packed', 'From Shopify'], [5, 'Pending', 'From Shopify'],
  [1, 'Pending', 'From Shopify'], [3, 'Packed', ''], [1, 'Pending', 'From Shopify'], [1, 'Pending', 'From Shopify'],
  [1, 'Pending', 'From Shopify'], [2, 'Pending', ''], [1, 'Packed', 'From Shopify'], [1, 'Pending', 'From Shopify'],
];
function seed(backend) {
  const sh = backend.rt.sheets.get('OrderManifest');
  backend.rt.sheets.get('Users').appendRow([new Date(), 'Vineet', 'vineet@test.local', 'x', 'User', 'Approved']);
  const now = Date.now();
  for (let i = SHAPE.length - 1; i >= 0; i--) {
    const [n, status, note] = SHAPE[i];
    const t = new Date(now - (i + 1) * 60000 * 7).toISOString();
    const items = P.slice(0, n);
    const packed = status === 'Packed';
    sh.appendRow([t, `#OD-${11043 - i}`, 'D2C', 'vineet', 'vineet@test.local', 'Vishal Mathur', 'vishal@test.local', n, JSON.stringify(items), status, note, packed ? t : '', packed ? 'vineet' : '', packed ? 'https://drive.google.com/file/d/x' + i + '/view' : '']);
  }
}

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 160) });
const runs = [
  { name: 'light-wide', w: 1600, night: false, cols: 3 },
  { name: 'night-wide', w: 1600, night: true, cols: 3 },
  { name: 'light-laptop', w: 1280, night: false, cols: 2 },
  { name: 'mobile', w: 390, night: false, cols: 1 },
];
for (const r of runs) {
  const backend = createMockBackend({ manifests: 0 });
  seed(backend);
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((n) => localStorage.setItem('vms_night_mode', n ? 'true' : 'false'), r.night);
  await attach(page, backend);
  await login(page, BASE, backend);
  await page.getByRole('button', { name: /Order Processing/ }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Manifest Orders/ }).first().click();
  await page.waitForTimeout(1200);
  await page.setViewportSize({ width: r.w, height: r.w < 500 ? 844 : 1000 });
  await page.waitForTimeout(500);
  const cards = page.locator('[data-testid="manifest-order-row"]');
  if ((await cards.count()) === 0) {
    const all = page.getByRole('button', { name: /Show All Orders/ });
    if (await all.count()) { await all.first().click(); await page.waitForTimeout(800); }
  }
  const n = await cards.count();
  if (SHOTS) {
    const grid = page.locator('[data-testid="manifest-card-grid"]');
    await grid.scrollIntoViewIfNeeded();
    const b = await grid.boundingBox();
    await page.setViewportSize({ width: r.w, height: Math.ceil(b.y + b.height + 120) });
    await page.waitForTimeout(300);
    const b2 = await grid.boundingBox();
    await page.screenshot({ path: `${SHOTS}/${r.name}.png`, clip: { x: 0, y: Math.max(0, b2.y - 16), width: r.w, height: Math.min(b2.height + 32, 7000) } });
  }
  if (!ONLY_SHOTS) {
    const boxes = [];
    for (let i = 0; i < n; i++) {
      const c = cards.nth(i);
      const b = await c.boundingBox();
      const meta = await c.locator('[data-testid="order-card-meta"]').boundingBox();
      const items = await c.locator('[data-testid="order-card-items"]').boundingBox();
      const foot = await c.locator('[data-testid="order-card-footer"]').boundingBox();
      boxes.push({ ...b, meta, items, foot, footText: await c.locator('[data-testid="order-card-footer"]').innerText() });
    }
    const xs = [...new Set(boxes.map((b) => Math.round(b.x)))];
    check(`${r.name}: ${r.cols} column(s)`, xs.length === r.cols, xs.join(','));
    check(`${r.name}: 12 cards on page 1`, n === 12, n);
    check(`${r.name}: every row on page 1 is full`, n % r.cols === 0, `${n} cards, ${r.cols} per row`);
    const rows = {};
    boxes.forEach((b) => (rows[Math.round(b.y)] ||= []).push(b));
    const rowList = Object.keys(rows).map(Number).sort((a, b) => a - b).map((k) => rows[k]);
    check(`${r.name}: cards form rows of ${r.cols}`, rowList.every((row) => row.length === r.cols), rowList.map((x) => x.length).join(','));
    let worst = 0;
    for (const row of rowList) {
      const spread = (f) => Math.max(...row.map(f)) - Math.min(...row.map(f));
      worst = Math.max(worst, spread((b) => b.height), spread((b) => b.meta.y), spread((b) => b.items.y), spread((b) => b.foot.y));
    }
    check(`${r.name}: same height, info, products and footer line in each row`, worst <= 1, `${worst}px`);
    const gapsY = rowList.slice(1).map((row, i) => Math.round(row[0].y - (rowList[i][0].y + rowList[i][0].height)));
    check(`${r.name}: equal spacing between rows`, new Set(gapsY).size <= 1, gapsY.join(','));
    check(`${r.name}: footer never repeats "Assigned to"`, boxes.every((b) => !/Assigned to/i.test(b.footText)), boxes.map((b) => b.footText).join(' | '));
    // long product list: 3 shown + toggle that reveals the rest
    const more = page.getByRole('button', { name: /Show 2 more/ });
    check(`${r.name}: 5-item order shows "Show 2 more"`, (await more.count()) === 1);
    if (await more.count()) {
      const idx = await cards.evaluateAll((els) => els.findIndex((e) => /Show 2 more/.test(e.textContent || '')));
      const card = cards.nth(idx);
      const before = await card.locator('[data-testid="manifest-item"]').count();
      await more.click();
      await page.waitForTimeout(200);
      const after = await card.locator('[data-testid="manifest-item"]').count();
      check(`${r.name}: toggle reveals all 5 items`, before === 3 && after === 5, `${before} -> ${after}`);
    }
    const next = page.getByRole('button', { name: /^Next$/ });
    check(`${r.name}: pagination shown`, (await next.count()) > 0);
    check(`${r.name}: no page errors`, errors.length === 0, errors.join(' | '));
  }
  await page.close();
}
if (!ONLY_SHOTS) console.table(results);
await browser.close();
process.exit(ONLY_SHOTS || results.every((r) => r.pass) ? 0 : 1);
