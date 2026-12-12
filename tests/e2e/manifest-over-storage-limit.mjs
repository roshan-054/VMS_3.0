// E2E (Deepak, 12-Dec-26): Order Processing stopped showing new orders after ~3,850 orders.
// The saved order list outgrew localStorage (~5 MB), setItem failed quietly and the page kept
// showing the last list that fitted. This caps localStorage at 1 MB, seeds enough orders to pass
// it (some dated today), and checks the page shows all of them, Today included, also after reload.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const TOTAL = Number(process.env.TOTAL || 1500);
const TODAY = 12;
const CAP = 600_000; // characters across all keys

function seed(backend) {
  const sh = backend.rt.sheets.get('OrderManifest');
  backend.rt.sheets.get('Users').appendRow([new Date(), 'Vineet', 'vineet@test.local', 'x', 'User', 'Approved']);
  const now = Date.now();
  const items = [
    { id: 'SU-SHAN-01', productName: 'Shankha (large, hand-polished conch for daily puja)', shortName: 'Shankha', sku: 'SU-SHAN-01', gtin: '8906191692012', quantity: 1, imageUrl: 'https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789&sz=w400' },
  ];
  for (let i = 0; i < TOTAL; i++) {
    // oldest first; the last TODAY orders are from today, the rest from earlier days
    const isToday = i >= TOTAL - TODAY;
    const t = isToday ? new Date(now - (TOTAL - i) * 60000) : new Date(now - (3 + (TOTAL - i) / 50) * 86400000);
    sh.appendRow([t, `#OD-${20000 + i}`, 'D2C', 'Vineet', 'vineet@test.local', 'Shivansh', 'shivansh@test.local', 1, JSON.stringify(items), 'Pending', 'From Shopify', '', '', '']);
  }
}

const capScript = (cap) => {
  const orig = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    let used = 0;
    for (let i = 0; i < this.length; i++) { const key = this.key(i); if (key !== k) used += key.length + (this.getItem(key) || '').length; }
    if (used + k.length + String(v).length > cap) throw new DOMException('quota', 'QuotaExceededError');
    return orig.call(this, k, v);
  };
};

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 160) });
const backend = createMockBackend({ manifests: 0 });
seed(backend);
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
await ctx.addInitScript(capScript, CAP);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await attach(page, backend);
await login(page, BASE, backend);

async function openOrders() {
  await page.getByRole('button', { name: /Order Processing/ }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Manifest Orders/ }).first().click();
  await page.waitForTimeout(2500);
}
async function readCounts() {
  const queue = await page.getByText(/of \d+ Orders/).first().innerText().catch(() => '');
  const total = Number((queue.match(/of (\d+)/) || [])[1] || 0);
  const shown = Number((queue.match(/^(\d+)/) || [])[1] || 0);
  return { total, shown, queue };
}
await openOrders();
let c = await readCounts();
const stored = await page.evaluate(() => (localStorage.getItem('vms_order_manifests_v1') || '').length);
check('list is bigger than the storage cap (reproduces the bug)', stored === 0, `stored chars ${stored}`);
check(`all ${TOTAL} orders loaded`, c.total === TOTAL, c.queue);
check(`Today shows today's ${TODAY} orders`, c.shown === TODAY, c.queue);

await page.reload();
await page.waitForTimeout(1500);
await openOrders();
c = await readCounts();
check(`after reload: all ${TOTAL} orders`, c.total === TOTAL, c.queue);
check(`after reload: Today shows ${TODAY}`, c.shown === TODAY, c.queue);
check('no page errors', errors.length === 0, errors.join(' | '));
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
