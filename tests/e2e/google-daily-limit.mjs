// E2E: Google's daily limit on outside calls. A video whose file in Drive holds only its last part is
// found on the station and sent again; uploads wait while the limit is on and finish afterwards; and
// Settings > Backend code names the real reason (light and night mode).
// Dev server on :5179, then node tests/e2e/google-daily-limit.mjs
// VMS_CODE_GS=/path/to/older/Code.gs runs the same checks against an older backend.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createMockBackend, attach, login } = require('./mockBackend.cjs');
const { fakeDrive } = require('../../backend/tests/fake-drive.cjs');
const { fakeDriveUpload } = require('../../backend/tests/fake-drive-upload.cjs');

const BASE = process.env.APP_URL || 'http://localhost:5179/';
const OLD = !!process.env.VMS_CODE_GS;
const LIMIT = 'Service invoked too many times for one day: urlfetch.';
const MB = 1024 * 1024;
const backend = createMockBackend();
const drive = fakeDrive();
drive.add('1DonGlWoJtRc30fsSi7zHjE5G5xlDPiLA', 'Default Videos');
const up = fakeDriveUpload();
const trashed = [];
let limited = false;
backend.rt.sandbox.DriveApp = new Proxy(drive, {
  get: (t, k) => (k === 'getFileById'
    ? (id) => ({ setTrashed: (v) => v && trashed.push(id), setSharing() {}, getName: () => id, getSize: () => up.files.get(id)?.length || 0 })
    : (k in t ? t[k] : undefined)),
});
backend.rt.sandbox.ScriptApp = { getOAuthToken: () => 'tok', getScriptId: () => 'S' };
backend.rt.sandbox.UrlFetchApp = { fetch: (url, o) => {
  if (limited) throw new Error(LIMIT);
  return up.UrlFetchApp.fetch(url, o);
} };

const results = [];
const check = (name, ok, detail) => results.push({ check: name, pass: !!ok, detail: String(detail ?? '').slice(0, 140) });
const rows = (tab, order) => backend.rt.sheets.get(tab).rows.filter((r) => r[1] === order);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
await attach(page, backend);
await login(page, BASE, backend);

const put = (id, order, size, extra = {}) => page.evaluate(async ({ id, order, size, extra }) => {
  const { dbPutQueue } = await import('/src/lib/storage.ts');
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, Math.min(size, i + 65536)));
  await dbPutQueue({
    id, createdAt: Date.now(), orderId: order, platform: 'D2C', recordingType: 'Forward', fileName: 'v.mp4', fileSize: size,
    mimeType: 'video/mp4', source: 'Automatic Recording', blob: new Blob([bytes], { type: 'video/mp4' }), status: 'pending',
    progress: 0, recordingDate: '2026-12-22', ...extra,
  });
}, { id, order, size, extra });
const item = (id) => page.evaluate(async (id) => {
  const { dbGetQueueItem } = await import('/src/lib/storage.ts');
  const { blob, ...rest } = await dbGetQueueItem(id);
  return { ...rest, bytes: blob?.size || 0 };
}, id);
const worker = (fn) => page.evaluate((fn) => import('/src/lib/uploadWorker.ts').then((m) => { m[fn](); }), fn);
const waitFor = async (id, ok, seconds = 60) => {
  let s;
  for (let i = 0; i < seconds * 2; i++) { s = await item(id); if (ok(s)) return s; await page.waitForTimeout(500); }
  return s;
};

// 1. Marked as uploaded earlier today, but Drive has only the last 2 MB of the 18 MB recording.
const BAD = 'FILE_only_the_last_part';
up.files.set(BAD, Buffer.alloc(2 * MB));
const now = new Date();
const play = `https://drive.google.com/file/d/${BAD}/preview`;
backend.rt.sheets.get('OrderLog').appendRow([now, '#OD-30001', 'D2C', 'admin@test.local', BAD, play, '18 MB', 'Completed', 'Forward', 'job-cut', 'video/mp4', 'READY']);
backend.rt.sheets.get('UploadLog').appendRow([now, '#OD-30001', 'D2C', 'admin@test.local', 'v.mp4', '18 MB', 'up-cut', 'Uploaded to Google Drive', 100, BAD, 'Completed', '', 'Forward', 'Automatic Recording', 'job-cut']);
await put('job-cut', '#OD-30001', 18 * MB, { status: 'completed', progress: 100, fileId: BAD, webViewLink: play });
await worker('checkFinishedUploads');
let s = await waitFor('job-cut', (x) => x.status === 'completed' && x.fileId !== BAD);
check('incomplete video is sent again and completes', s.status === 'completed' && s.fileId !== BAD && s.driveChecked, JSON.stringify(s));
check('the new file in Drive is whole', up.files.get(s.fileId)?.length === 18 * MB, up.files.get(s.fileId)?.length);
check('one log row, pointing at the whole video', rows('OrderLog', '#OD-30001').length === 1 && rows('OrderLog', '#OD-30001')[0][4] === s.fileId, rows('OrderLog', '#OD-30001').map((r) => r[4]));
check('incomplete file moved to trash, whole one kept', trashed.includes(BAD) && !trashed.includes(s.fileId), trashed);

// 2. A complete video is left alone.
const uploadsBefore = up.files.size;
await worker('checkFinishedUploads');
await page.waitForTimeout(2500);
check('a complete video is not sent again', up.files.size === uploadsBefore && (await item('job-cut')).status === 'completed', up.files.size);

// 3. The limit is on: the video waits on the station, nothing is logged as completed.
limited = true;
await put('job-wait', '#OD-30002', 16 * MB);
await worker('triggerUploadWorker');
s = await waitFor('job-wait', (x) => /Waiting for Google/.test(x.stage || ''), 30);
check('video waits while the limit is on', s.status === 'pending' && /Waiting for Google/.test(s.stage) && s.bytes === 16 * MB, JSON.stringify(s));
check('nothing logged as completed', rows('OrderLog', '#OD-30002').length === 0, rows('OrderLog', '#OD-30002').length);
const starts = backend.calls.filter((c) => c.action === 'startUpload').length;
await page.waitForTimeout(9000);
check('it does not keep hitting the backend', backend.calls.filter((c) => c.action === 'startUpload').length === starts, starts);

// 4. Settings names the real reason, in both modes.
await page.locator('#nav-item-settings').click();
await page.locator('#settings-section-backend').click();
const help = page.locator('#backend-update-api-help');
await help.waitFor({ timeout: 20000 }).catch(() => {});
const text = await help.innerText().catch(() => '');
check('page says the daily limit is used up', /daily limit for this backend is used up/i.test(text) && !/One-time setup needed/.test(text), text);
check('status says Daily limit reached', (await page.locator('#backend-update-status').innerText()) === 'Daily limit reached', '');
if (!OLD) check('calls listed by purpose', /Video uploads/.test(await page.locator('#backend-usage').innerText().catch(() => '')), '');
await page.locator('#backend-update-card').screenshot({ path: '/tmp/limit-light.png' });
await page.evaluate(() => localStorage.setItem('vms_night_mode', 'true'));
await page.reload();
await page.locator('#nav-item-settings').click();
await page.locator('#settings-section-backend').click();
await help.waitFor({ timeout: 20000 }).catch(() => {});
await page.locator('#backend-update-card').screenshot({ path: '/tmp/limit-night.png' });

// 5. Google allows calls again: Retry sends the same video whole.
limited = false;
backend.rt.sandbox.CacheService.getScriptCache().remove('URLFETCH_LIMIT');
await page.evaluate(() => import('/src/lib/uploadWorker.ts').then((m) => { m.retryUploadItem('job-wait'); }));
s = await waitFor('job-wait', (x) => x.status === 'completed');
check('the waiting video uploads whole afterwards', s.status === 'completed' && up.files.get(s.fileId)?.length === 16 * MB, JSON.stringify(s));

await browser.close();
console.table(results);
const failed = results.filter((r) => !r.pass).length;
console.log(failed ? `${failed} FAILED` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
