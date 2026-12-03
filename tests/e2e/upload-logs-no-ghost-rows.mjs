// E2E: searching Upload Logs for an order whose video is still waiting on a packer's computer shows
// ONE row (the station's "waiting" row), not two or three made-up "Completed" rows from the order
// manifest and pack-verification log. Also: a busy station card has no inner scrollbar, shows the
// first rows and a "Show N more" toggle.
// Dev server on :5179, then node tests/e2e/upload-logs-no-ghost-rows.mjs
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach } = require('./mockBackend.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const SHOTS = process.env.SHOTS || '/tmp/claude-0';
// Uploads never get going, so the packer's videos stay waiting on their computer.
const backend = createMockBackend({ latencyByAction: { startUpload: 600000 } });
const PACKER = { email: 'packer1@test.local', password: 'PackerPass1', name: 'vineet' };
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
backend.rt.sheets.get('Users').appendRow([new Date(), PACKER.name, PACKER.email, sha(PACKER.password), 'User', 'Approved']);

const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 140) });
async function signIn(page, who) {
  await page.goto(BASE);
  await page.getByPlaceholder(/email/i).first().fill(who.email);
  await page.locator('input[type="password"]').first().fill(who.password);
  await page.getByRole('button', { name: /sign in|log in|login/i }).first().click();
  await page.waitForSelector('text=Scan & Record', { timeout: 20000 });
}

const browser = await chromium.launch();
const packer = await (await browser.newContext()).newPage();
const admin = await (await browser.newContext({ viewport: { width: 1600, height: 1100 } })).newPage();
await attach(packer, backend);
await attach(admin, backend);
await signIn(packer, PACKER);

await packer.evaluate(async () => {
  const { dbPutQueue } = await import('/src/lib/storage.ts');
  const blob = (n) => new Blob([new Uint8Array(n)], { type: 'video/mp4' });
  const base = { platform: 'D2C', recordingType: 'Forward', mimeType: 'video/mp4', source: 'Automatic Recording', recordingDate: '2026-12-03' };
  const now = Date.now();
  const ids = ['#OD-10798', '#OD-10869', '#OD-10877', '#OD-10730', '#OD-10595', '#OD-10785', '#OD-10861'];
  for (let i = 0; i < ids.length; i++) {
    await dbPutQueue({ ...base, id: `job-${i}`, createdAt: now - 60000 + i * 1000, orderId: ids[i], fileName: `${ids[i]}_D2C_Forward.mp4`, fileSize: 59590000, blob: blob(1000), status: 'pending', progress: 0 });
  }
  await dbPutQueue({ ...base, id: 'job-fail', createdAt: now, orderId: '#OD-10631', fileName: '#OD-10631_D2C_Forward.mp4', fileSize: 1000, blob: blob(1000), status: 'failed', progress: 0,
    error: 'Duplicate Order Collision: Order "#OD-10631" (D2C - Forward) is currently being packed/uploaded by packer1@test.local. Duplicate upload was prevented.' });
  window.dispatchEvent(new Event('ops_queue_updated'));
});

await signIn(admin, backend.ADMIN);
// The admin's browser holds the order manifest (packed) and two pack-verification logs for #OD-10785,
// exactly what made the ghost rows.
await admin.evaluate(async () => {
  const ms = await import('/src/lib/manifestStorage.ts');
  ms.saveStoredVerificationLogs([
    { orderId: '#OD-10785', platform: 'D2C', packerEmail: 'packer1@test.local', timestamp: new Date(Date.now() - 80000).toISOString(), status: 'MATCHED' },
    { orderId: '#OD-10785', platform: 'D2C', packerEmail: 'packer1@test.local', timestamp: new Date(Date.now() - 74000).toISOString(), status: 'MATCHED' },
  ]);
  const list = ms.getStoredManifests();
  list.push({ id: 'm-10785', orderId: '#OD-10785', platform: 'D2C', status: 'Packed', packedAt: new Date().toISOString(), packedByEmail: 'packer1@test.local', items: [] });
  ms.saveStoredManifests(list);
});

await admin.getByRole('button', { name: /Upload Logs/ }).first().click();
await admin.waitForSelector('#live-station-queues', { timeout: 15000 });

// --- Station card ---
let card = null;
for (let i = 0; i < 30; i++) {
  card = await admin.evaluate((email) => {
    const el = document.querySelector(`[data-station="${email}"]`);
    if (!el) return null;
    const ul = el.querySelector('ul');
    return {
      rows: el.querySelectorAll('[data-order]').length,
      scrolls: ul ? ul.scrollHeight > ul.clientHeight + 1 || getComputedStyle(ul).overflowY === 'auto' : false,
      toggle: el.querySelector('[data-station-toggle]')?.textContent || '',
      first: el.querySelector('[data-order]')?.getAttribute('data-status'),
    };
  }, PACKER.email);
  if (card && card.rows > 0) break;
  await new Promise((r) => setTimeout(r, 1000));
}
check('station card has no inner scrollbar', card && !card.scrolls, JSON.stringify(card));
check('station card shows 4 rows at first', card && card.rows === 4, card?.rows);
check('uploading or failed video is listed first', card && /uploading|failed/.test(card.first || ''), card?.first);
check('"Show 4 more" toggle', card && /Show 4 more/.test(card.toggle), card?.toggle);
await admin.locator('#live-station-queues').screenshot({ path: `${SHOTS}/station-collapsed.png` });
await admin.click(`[data-station-toggle="${PACKER.email}"]`);
const opened = await admin.evaluate((email) => {
  const el = document.querySelector(`[data-station="${email}"]`);
  return { rows: el.querySelectorAll('[data-order]').length, toggle: el.querySelector('[data-station-toggle]')?.textContent };
}, PACKER.email);
check('Show more lists all 8', opened.rows === 8 && /Show less/.test(opened.toggle), JSON.stringify(opened));
await admin.locator('#live-station-queues').screenshot({ path: `${SHOTS}/station-expanded.png` });

// --- Search for the waiting order ---
await admin.getByPlaceholder(/Search any Order ID/).fill('#OD-10785');
await admin.keyboard.press('Enter');
let rows = [];
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  rows = await admin.evaluate(() =>
    Array.from(document.querySelectorAll('#upload-logs-container tbody tr'))
      .map((tr) => tr.innerText.replace(/\s+/g, ' '))
      .filter((t) => /OD-10785/.test(t)));
  if (rows.length) break;
}
check('one row for #OD-10785', rows.length === 1, rows.length + ' rows');
check('row is not marked Completed', rows.length && !/Completed/.test(rows[0]), rows[0]);
check('row says it waits on the packer', rows.length && /Waiting|Pending/i.test(rows[0]), rows[0]);
check('no made-up manifest / verification rows', !rows.some((t) => /order-manifest|pack-verification/.test(t)), '');
await admin.locator('#upload-logs-container').screenshot({ path: `${SHOTS}/search-one-row.png` });

await browser.close();
console.table(results);
const failed = results.filter((r) => !r.pass).length;
console.log(failed ? `${failed} FAILED` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
