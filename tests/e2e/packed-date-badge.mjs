// E2E (Deepak, 03-Dec-26): each Manifest Order Queue card shows a "Packed:" date & time
// beside "Processed By" once the order is packed, in DD-MMM-YY. Pending orders show none.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOT = process.env.SHOT || '';
const backend = createMockBackend({ manifests: 0 });
const sh = backend.rt.sheets.get('OrderManifest');
const items = JSON.stringify([{ id: 'i1', productName: 'Ashtgandha Chandan Powder', shortName: 'Chandan', sku: 'UP-AST-CH-01', gtin: '8906191691602', quantity: 1 }]);
const now = Date.now();
const assigned = new Date(now - 90 * 60000);
const packed = new Date(now - 30 * 60000);
sh.appendRow([assigned.toISOString(), '#OD-10475', 'D2C', 'Test Admin', 'admin@test.local', 'Test Admin', 'admin@test.local', 1, items, 'Packed', '', packed.toISOString(), 'Test Admin', '']);
sh.appendRow([assigned.toISOString(), '#OD-10476', 'D2C', 'Test Admin', 'admin@test.local', 'Test Admin', 'admin@test.local', 1, items, 'Pending', '', '', '', '']);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOT ? 2 : 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await attach(page, backend);
await login(page, BASE, backend);
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 140) });

await page.getByRole('button', { name: /Order Processing/ }).first().click();
await page.waitForTimeout(800);
await page.getByRole('button', { name: /Manifest Orders/ }).first().click();
await page.waitForTimeout(800);

const badges = page.locator('[data-testid="packed-at-badge"]');
check('one Packed date badge (packed order only)', (await badges.count()) === 1, await badges.count());
const txt = (await badges.first().innerText()).replace(/\s+/g, ' ');
const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const pd = new Date(packed);
const want = `${String(pd.getDate()).padStart(2, '0')}-${mon[pd.getMonth()]}-${String(pd.getFullYear()).slice(2)}`;
check('badge shows DD-MMM-YY packed date', txt.includes('Packed:') && txt.includes(want), txt);
check('badge shows packed time HH:MM', txt.includes(`${String(pd.getHours()).padStart(2, '0')}:${String(pd.getMinutes()).padStart(2, '0')}`), txt);
const card = badges.first().locator('xpath=ancestor::div[contains(@class,"flex-wrap")][1]');
check('badge sits beside Processed By', /Processed By:/.test(await card.innerText()), (await card.innerText()).replace(/\s+/g, ' '));
check('processed date still shown', (await page.locator('main').innerText()).includes('Processed By:'));
if (SHOT) {
  await badges.first().scrollIntoViewIfNeeded();
  const b = await badges.first().boundingBox();
  await page.screenshot({ path: SHOT, clip: { x: Math.max(0, b.x - 520), y: Math.max(0, b.y - 40), width: Math.min(1100, 1440 - Math.max(0, b.x - 520)), height: 200 } });
}
check('no page errors', errors.length === 0, errors.join(' | '));
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
