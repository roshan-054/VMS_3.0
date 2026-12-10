// E2E: Order Processing > GTIN Barcode Catalog > Sync Now reads the GTINCatalog tab of the Google
// Sheet (refreshGtinCatalogFromSheet), so a product added straight into the Sheet shows up, and
// one deleted from the Sheet disappears. Opening the page does not call it.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const backend = createMockBackend();
const H = ['Timestamp', 'GTIN', 'SKU', 'Product Name', 'Short Name', 'Category', 'Image URL', 'Default Quantity', 'Notes', 'Tag'];
const g = backend.rt.sheets.get('GTINCatalog');
g.rows[0] = H;
g.rows.push(['10-Dec-26 10:54', '8906191691732', 'UP-GO-CH-01', 'Gopi Chandan', 'Gopi Chandan', 'General', '', 1, '', 'Active-online']);
g.rows.push(['10-Dec-26 10:54', '8906191690148', 'UP-BHAS-01', 'Bhasm Vibhuti', 'Bhasm Vibhuti', 'General', '', 1, '', 'Active-online']);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await attach(page, backend);
await login(page, BASE, backend);
await page.evaluate(() => localStorage.setItem('vms_gtin_sheet_config_v1', JSON.stringify({ sheetIdOrUrl: '', tabName: 'GTINCatalog', tagsFilter: 'Active-online', autoSync: true })));
await page.getByRole('button', { name: /Order Processing/ }).first().click();
await page.getByRole('button', { name: /GTIN Barcode Catalog/ }).first().click();
await page.waitForTimeout(1500);

const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail).slice(0, 110) });
const skus = () => page.evaluate(() => JSON.parse(localStorage.getItem('vms_gtin_catalog_v1') || '[]').map((p) => p.sku).sort().join(','));
const refreshCalls = () => backend.calls.filter((c) => c.action === 'refreshGtinCatalogFromSheet').length;

check('opening the page uses the fast read only', refreshCalls() === 0, backend.calls.map((c) => c.action).join(','));

// Someone types a new product straight into the Google Sheet and fixes a name.
g.rows.push(['10-Dec-26 15:01', '8906191690025', 'UP-KUM-01', 'Kumkum Powder', 'Kumkum Powder', 'General', '', 1, '', 'Active-online']);
g.rows[1][3] = 'Gopi Chandan Tilak'; g.rows[1][4] = 'Gopi Chandan Tilak';
await page.getByRole('button', { name: /Sync Now/ }).first().click();
await page.waitForFunction(() => !document.body.innerText.includes('Fetching...'));
await page.waitForTimeout(500);
check('Sync Now calls refreshGtinCatalogFromSheet', refreshCalls() === 1, refreshCalls());
check('new Sheet product is in the catalog', (await skus()) === 'UP-BHAS-01,UP-GO-CH-01,UP-KUM-01', await skus());
check('edited name shows', await page.getByText('Gopi Chandan Tilak').first().isVisible(), '');
check('count on tab says 3', (await page.getByRole('button', { name: /GTIN Barcode Catalog\s*3\b/ }).count()) > 0, await page.getByRole('button', { name: /GTIN Barcode Catalog/ }).first().innerText());
await page.screenshot({ path: process.env.SHOT || '/tmp/catalog-refresh.png' });

// Product removed from the Sheet disappears after Refresh Live Data too.
g.rows.splice(2, 1);
await page.getByRole('button', { name: /Refresh Live Data/ }).first().click();
await page.waitForTimeout(2500);
check('Refresh Live Data also reads the Sheet', refreshCalls() === 2, refreshCalls());
check('product removed from Sheet is gone', (await skus()) === 'UP-GO-CH-01,UP-KUM-01', await skus());

console.table(results);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
