// E2E: the Upload Logs details modal draws its info boxes and product card with a
// visible border and a fill that differs from the modal, in light and night mode.
// Dev server on :5179, then node tests/e2e/detail-boxes.mjs  (SHOTS=dir, TAG=name)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '/tmp/claude-0/shots';
const TAG = process.env.TAG || 'after';

const lum = (rgb) => {
  const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => {
    v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '') });
const browser = await chromium.launch();
for (const night of [false, true]) {
  const backend = createMockBackend();
  const now = new Date();
  backend.rt.sheets.get('OrderManifest').appendRow([now, '#OD-10468', 'D2C', 'vineet', 'admin@test.local', 'Test Admin', 'admin@test.local', 1,
    'Yagyo pavitam [SI-PA-YA-01] x 1', 'Pending', '', '', '', '']);
  backend.rt.sheets.get('UploadLog').appendRow([now, '#OD-10468', 'D2C', 'admin@test.local', '#OD-10468_D2C_Forward.mp4', '72.72 MB', 'up-1',
    'Completed', 100, 'FILE_1', 'Completed', '', 'Forward', 'UploadLog', 'job-1']);
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  await page.addInitScript((n) => localStorage.setItem('vms_night_mode', n ? 'true' : 'false'), night);
  await attach(page, backend);
  await login(page, BASE, backend);
  await page.getByRole('button', { name: /Upload Logs/ }).first().click();
  await page.waitForSelector('text=#OD-10468', { timeout: 20000 });
  await page.waitForTimeout(2500);
  await page.locator('tr', { hasText: '#OD-10468' }).first().locator('button[title="View Complete Log Metadata"]').click();
  await page.waitForSelector('text=Upload Session Log Details');
  await page.waitForTimeout(400);
  const info = await page.evaluate(() => {
    const label = [...document.querySelectorAll('div')].find((d) => d.textContent === 'Order ID' && d.className.includes('uppercase'));
    const box = label.parentElement;
    const body = box.parentElement.parentElement;
    const modal = body.parentElement;
    const cs = getComputedStyle(box);
    return { box: cs.backgroundColor, border: cs.borderTopColor, modal: getComputedStyle(modal).backgroundColor };
  });
  const mode = night ? 'night' : 'light';
  check(`${mode}: border vs modal contrast >= 1.4`, ratio(info.border, info.modal) >= 1.4, `${info.border} on ${info.modal} = ${ratio(info.border, info.modal).toFixed(2)}`);
  check(`${mode}: box fill differs from modal`, ratio(info.box, info.modal) >= 1.04, `${info.box} vs ${info.modal} = ${ratio(info.box, info.modal).toFixed(2)}`);
  const modalEl = page.locator('text=Upload Session Log Details').locator('xpath=ancestor::div[3]');
  await modalEl.screenshot({ path: `${SHOTS}/${TAG}-${mode}.png` });
  await page.close();
}
await browser.close();
console.table(results);
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS');
process.exit(bad.length ? 1 : 0);
