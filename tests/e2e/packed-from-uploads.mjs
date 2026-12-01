// E2E (Deepak, 01-Dec-26): orders whose packing video is uploaded are marked Packed, and Order
// Processing counts every order on the day it was ASSIGNED (packed or not); the queue has one export set and no
// per-order "Resolve / Link Video"; Live Team's pending-orders list can be downloaded.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOT = process.env.SHOT || ''; // prefix, e.g. /tmp/packed
const backend = createMockBackend({ manifests: 0 });
const { rt } = backend;
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
rt.sheets.get('Users').appendRow([new Date(), 'Vineet', 'vineet@test.local', sha('x'), 'User', 'Approved']);
const sh = rt.sheets.get('OrderManifest');
const items = JSON.stringify([{ id: 'i1', productName: 'Ghee Wicks', shortName: 'Ghee Wicks', sku: 'TA-WI-GH-02', gtin: '8900000000001', quantity: 1 }]);
const now = Date.now();
const ago = (m) => new Date(now - m * 60000);
const add = (at, id, status = 'Pending') => sh.appendRow([at.toISOString(), id, 'D2C', 'Vineet', 'vineet@test.local', 'Test Admin', 'admin@test.local', 1, items, status, '', '', '', '']);
// Assigned today: two still waiting, one whose video was uploaded today.
add(ago(20), '#OD-10614'); add(ago(30), '#OD-10613'); add(ago(50), '#OD-10600');
// Assigned two days ago; their videos were uploaded today (the browser never marked them Packed).
const twoDays = 2 * 24 * 60;
for (const id of ['#OD-10364', '#OD-10190', '#OD-10199', '#OD-9494']) add(ago(twoDays), id);
add(ago(twoDays), '#OD-10062'); // no video yet: stays pending
const OL = rt.sheets.get('OrderLog');
[['#OD-10364', 10], ['OD-10190', 25], ['#OD-10199', 35], ['#OD-9494', 40], ['#OD-10600', 45]].forEach(([id, m], i) =>
  OL.appendRow([ago(m), id, 'D2C', 'vineet@test.local', 'FILE_' + i + '_abcdefgh', '', '20 MB', 'Completed', 'Forward', 'job' + i, 'video/mp4', 'READY']));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOT ? 2 : 1, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await attach(page, backend);
await login(page, BASE, backend);
const results = [];
const check = (name, ok, detail = '') => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 140) });

await page.getByRole('button', { name: /Order Processing/ }).first().click();
const main = page.locator('main');
await page.waitForFunction(() => /PACKED & VERIFIED\s*1\b/i.test(document.querySelector('main')?.innerText || ''), null, { timeout: 20000 }).catch(() => {});
let t = await main.innerText();
check('Today counts by assigned date: Packed & Verified = 1', /PACKED & VERIFIED\s*1\b/i.test(t), t.match(/PACKED & VERIFIED\s*\d+/i)?.[0]);
check('Pending Packing today = 2 (assigned today, no video)', /PENDING PACKING\s*2\b/i.test(t), t.match(/PENDING PACKING\s*\d+/i)?.[0]);
check('Total today = 3 (orders assigned earlier not counted)', /TOTAL MANIFEST ORDERS\s*3\b/i.test(t), t.match(/TOTAL MANIFEST ORDERS\s*\d+/i)?.[0]);
const row = (id) => sh.rows.find((r) => r[1] === id);
check('Sheet: #OD-10199 is Packed with its video link', row('#OD-10199')[9] === 'Packed' && /FILE_2_/.test(row('#OD-10199')[13]), row('#OD-10199').slice(9).join(' | '));
check('Sheet: #OD-10062 (no video) still Pending', row('#OD-10062')[9] === 'Pending');
if (SHOT) await page.screenshot({ path: `${SHOT}-cards.png` });

await page.getByRole('button', { name: /Manifest Orders/ }).first().click();
await page.waitForTimeout(600);
t = await main.innerText();
check('no per-order "Resolve / Link Video" button', !/Resolve \/ Link Video/.test(t));
check('bulk Auto-Reconcile Videos still there', /Auto-Reconcile Videos/.test(t));
const exportBtns = await main.getByRole('button', { name: /^(Export CSV|CSV|Export Excel|Excel \(\.xlsx\))$/ }).count();
check('one export set (Export CSV + Export Excel)', exportBtns === 2, exportBtns);
const [dl] = await Promise.all([page.waitForEvent('download'), main.getByRole('button', { name: 'Export CSV' }).click()]);
const csv = fs.readFileSync(await dl.path(), 'utf8');
check('Export CSV has the queue rows', /OD-10614/.test(csv), dl.suggestedFilename());
if (SHOT) await page.screenshot({ path: `${SHOT}-queue.png` });

check('Today queue leaves out an order assigned earlier', !/OD-10199/.test(t));
await page.getByRole('button', { name: 'All Time', exact: true }).click();
await page.waitForTimeout(400);
t = await main.innerText();
check('All Time: Packed & Verified = 5', /PACKED & VERIFIED\s*5\b/i.test(t), t.match(/PACKED & VERIFIED\s*\d+/i)?.[0]);
await page.getByRole('button', { name: 'Today', exact: true }).click();
await page.waitForTimeout(300);

// Live Team: Vineet's pending orders list can be downloaded.
await page.locator('#nav-item-team').click();
const card = page.locator('[data-user="vineet@test.local"]');
await card.locator('[data-open-orders]').first().waitFor({ timeout: 15000 });
await card.locator('[data-open-orders]').first().click();
const list = page.locator('#live-team-open-list');
await list.waitFor();
const [d1] = await Promise.all([page.waitForEvent('download'), list.locator('[data-download="csv"]').click()]);
const c1 = fs.readFileSync(await d1.path(), 'utf8');
check('Live Team CSV downloads the pending orders', /Order ID,?.*Platform/.test(c1.replace(/"/g, '')) && /OD-10062/.test(c1) && /OD-10614/.test(c1), d1.suggestedFilename());
check('Live Team CSV has no packed orders', !/OD-10199/.test(c1));
check('CSV file name has DD-MMM-YY date', /_\d{2}-[A-Z][a-z]{2}-\d{2}\.csv$/.test(d1.suggestedFilename()), d1.suggestedFilename());
const [d2] = await Promise.all([page.waitForEvent('download'), list.locator('[data-download="xlsx"]').click()]);
check('Live Team Excel downloads', /\.xlsx$/.test(d2.suggestedFilename()) && fs.statSync(await d2.path()).size > 1000, d2.suggestedFilename());
await list.locator('[data-filter]').fill('10614');
const [d3] = await Promise.all([page.waitForEvent('download'), list.locator('[data-download="csv"]').click()]);
const c3 = fs.readFileSync(await d3.path(), 'utf8');
check('download follows "Find an order"', /OD-10614/.test(c3) && !/OD-10062/.test(c3));
await list.locator('[data-filter]').fill('');
if (SHOT) await list.screenshot({ path: `${SHOT}-live-team-download.png` });

check('no page errors', errors.length === 0, errors.join(' | '));
console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
