// E2E (Deepak, 04-Dec-26): order cards pack tightly (masonry). Short one-product cards
// fill the space under tall cards instead of every row being as tall as its tallest card.
// Checks: column count per screen size, newest-first order, pagination kept, all cards shown,
// no big empty gaps. Light + night + mobile. SHOTS=dir saves screenshots. APP_URL picks the app.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '';
const ONLY_SHOTS = process.env.ONLY_SHOTS === '1'; // for "before" screenshots of the old layout

const it = (name, sku, gtin, q) => ({ id: sku, productName: name, shortName: name, sku, gtin, quantity: q });
const P = [
  it('Itra (Sandalwood and Rose)', 'SA-IT-SARO-02', '8906191691527', 1),
  it('Kamalgatte ki Mala', 'SI-MA-KAM-01', '8906191690643', 1),
  it('Dhoop Cones -Mix (240 Cones)', 'SA-DHC-MIX', '8906191691985', 1),
  it('Yagyo pavitam', 'SI-PA-YA-01', '8906191690605', 1),
  it('Karungali Mala', 'SI-MA-KARU-01', '8906191692029', 1),
];
// item counts per order, newest first: mix of tall (3) and short (1) cards
const SHAPE = [3, 1, 1, 3, 2, 1, 1, 1, 3, 1, 1, 2, 1, 1];
function seed(backend) {
  const sh = backend.rt.sheets.get('OrderManifest');
  backend.rt.sheets.get('Users').appendRow([new Date(), 'Vineet', 'vineet@test.local', 'x', 'User', 'Approved']);
  const now = Date.now();
  // append oldest first; order number grows with time, so newest = highest number
  for (let i = SHAPE.length - 1; i >= 0; i--) {
    const n = SHAPE[i];
    const t = new Date(now - (i + 1) * 60000 * 7).toISOString();
    const items = P.slice(0, n);
    sh.appendRow([t, `#OD-${10940 - i}`, 'D2C', 'Vineet', 'vineet@test.local', 'Shivansh', 'shivansh@test.local', n, JSON.stringify(items), 'Packed', 'From Shopify', t, 'Shivansh', 'https://drive.google.com/file/d/x' + i + '/view']);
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
  // open the page at desktop width (sidebar visible), then resize to the target width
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
  // switch Status filter to show packed orders if needed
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
    const tail = await page.getByText(/Showing \d+ to \d+ of/).first().boundingBox().catch(() => null);
    const bottom = tail ? tail.y + tail.height + 16 : b.y + b.height + 16;
    await page.setViewportSize({ width: r.w, height: Math.ceil(bottom + 40) });
    await page.waitForTimeout(300);
    const b2 = await grid.boundingBox();
    const t2 = await page.getByText(/Showing \d+ to \d+ of/).first().boundingBox().catch(() => null);
    const bot2 = t2 ? t2.y + t2.height + 16 : b2.y + b2.height + 16;
    await page.screenshot({ path: `${SHOTS}/${r.name}.png`, clip: { x: 0, y: Math.max(0, b2.y - 16), width: r.w, height: Math.min(bot2 - b2.y + 16, 6000) } });
  }
  if (!ONLY_SHOTS) {
    const boxes = [];
    for (let i = 0; i < n; i++) {
      const b = await cards.nth(i).boundingBox();
      const id = (await cards.nth(i).locator('[data-testid="order-card-header"]').innerText()).match(/#OD-\d+/)[0];
      boxes.push({ id, ...b });
    }
    const xs = [...new Set(boxes.map((b) => Math.round(b.x)))];
    check(`${r.name}: ${r.cols} column(s)`, xs.length === r.cols, xs.join(','));
    check(`${r.name}: 10 cards on page 1`, n === 10, n);
    // newest first: the 10 newest orders are on page 1, and the first card (top-left) is the newest
    const ids = boxes.map((b) => Number(b.id.slice(4))).sort((a, b) => b - a);
    check(`${r.name}: page 1 holds the 10 newest orders`, ids[0] === 10940 && ids[9] === 10931, ids.join(','));
    const topLeft = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x)[0];
    check(`${r.name}: newest order is first (top-left)`, topLeft.id === '#OD-10940', topLeft.id);
    // reading order: sorting cards by their top edge gives (nearly) newest-first order
    const byTop = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x).map((b) => Number(b.id.slice(4)));
    let inversions = 0;
    for (let i = 0; i < byTop.length; i++) for (let j = i + 1; j < byTop.length; j++) if (byTop[i] < byTop[j]) inversions++;
    check(`${r.name}: reading order stays close to newest-first`, inversions <= 6, `${inversions} swaps: ${byTop.join(',')}`);
    // tight packing: within a column, each card starts right under the one above (no row gaps)
    let maxGap = 0;
    for (const x of xs) {
      const col = boxes.filter((b) => Math.round(b.x) === x).sort((a, b) => a.y - b.y);
      for (let i = 1; i < col.length; i++) maxGap = Math.max(maxGap, col[i].y - (col[i - 1].y + col[i - 1].height));
    }
    check(`${r.name}: no empty gaps between cards in a column`, maxGap <= 16, `${Math.round(maxGap)}px`);
    if (r.cols > 1) {
      const bottoms = xs.map((x) => Math.max(...boxes.filter((b) => Math.round(b.x) === x).map((b) => b.y + b.height)));
      const spread = Math.max(...bottoms) - Math.min(...bottoms);
      check(`${r.name}: columns end at similar heights`, spread < 330, `${Math.round(spread)}px`);
    }
    // pagination still works
    const next = page.getByRole('button', { name: /^Next$/ });
    check(`${r.name}: pagination shown`, (await next.count()) > 0);
    if (await next.count()) {
      await next.first().click();
      await page.waitForTimeout(600);
      const ids2 = await page.locator('[data-testid="order-card-header"]').allInnerTexts();
      check(`${r.name}: page 2 shows the 4 older orders`, ids2.length === 4 && ids2.every((t) => /#OD-1092[7-9]|#OD-10930/.test(t)), ids2.map((t) => t.match(/#OD-\d+/)?.[0]).join(','));
    }
    check(`${r.name}: no page errors`, errors.length === 0, errors.join(' | '));
  }
  await page.close();
}
if (!ONLY_SHOTS) console.table(results);
await browser.close();
process.exit(ONLY_SHOTS || results.every((r) => r.pass) ? 0 : 1);
