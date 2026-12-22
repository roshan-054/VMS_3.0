'use strict';
// Google's daily limit on outside calls ("Service invoked too many times for one day: urlfetch").
// When it was hit in the middle of an upload, the lost parts were answered as received, and the last
// part alone was saved and logged as the completed video.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./gas-harness.cjs');
const { fakeDrive } = require('./fake-drive.cjs');
const { fakeDriveUpload } = require('./fake-drive-upload.cjs');

const LIMIT = 'Service invoked too many times for one day: urlfetch.';
const PART = 256 * 1024;

function setup() {
  const rt = createRuntime({ users: [[new Date(), 'Alice Admin', 'alice@example.com', null, 'Admin', 'Approved']] });
  rt.sheets.get('Users').rows[1][3] = rt.hash('AdminPass1');
  const drive = fakeDrive();
  drive.add('1DonGlWoJtRc30fsSi7zHjE5G5xlDPiLA', 'Default Videos');
  const up = fakeDriveUpload();
  const state = { limited: false, calls: 0, created: [] };
  rt.sandbox.DriveApp = new Proxy(drive, {
    get: (t, k) => (k === 'getFileById'
      ? (id) => ({ setTrashed() {}, setSharing() {}, getSize: () => (up.files.get(id) || []).length })
      : (k in t ? t[k] : undefined)),
  });
  rt.sandbox.ScriptApp = { getOAuthToken: () => 'tok', getScriptId: () => 'S' };
  rt.sandbox.UrlFetchApp = { fetch: (url, o) => {
    state.calls++;
    if (state.limited) throw new Error(LIMIT);
    return up.UrlFetchApp.fetch(url, o);
  } };
  const token = rt.call('login', { email: 'alice@example.com', password: 'AdminPass1' }).token;
  const start = (job, totalChunks = 3) => rt.call('startUpload', {
    token, orderId: '#OD-20001', platform: 'D2C', recordingType: 'Forward', fileName: 'v.mp4', mimeType: 'video/mp4',
    fileSize: PART * totalChunks, totalChunks, queueJobId: job, createdAt: Date.now(),
  });
  const part = (uploadId, i, job, totalChunks = 3) => rt.call('uploadChunk', {
    token, uploadId, orderId: '#OD-20001', platform: 'D2C', recordingType: 'Forward', chunkIndex: i, totalChunks,
    startByte: i * PART, endByte: (i + 1) * PART, totalSize: PART * totalChunks, queueJobId: job,
    base64: Buffer.alloc(PART, i + 1).toString('base64'),
  });
  const logged = () => rt.sheets.get('OrderLog').rows.slice(1);
  return { rt, up, state, token, start, part, logged };
}

test('limit in the middle of an upload: the part is refused and nothing is logged as completed', () => {
  const { up, state, start, part, logged } = setup();
  const s = start('job-1');
  assert.equal(part(s.uploadId, 0, 'job-1').success, true);
  state.limited = true;
  for (const i of [1, 2]) {
    const r = part(s.uploadId, i, 'job-1');
    assert.equal(r.success, false, `part ${i}`);
    assert.equal(r.code, 'GOOGLE_DAILY_LIMIT');
    assert.match(r.error, /daily limit/);
  }
  assert.equal(logged().length, 0);
  // The same upload carries on once Google allows calls again, and the file is whole.
  state.limited = false;
  assert.equal(part(s.uploadId, 1, 'job-1').success, true);
  const done = part(s.uploadId, 2, 'job-1');
  assert.equal(done.completed, true);
  assert.equal(up.files.get(done.fileId).length, PART * 3);
  assert.equal(logged().length, 1);
});

test('any other failed part of a longer video is refused too, not dropped', () => {
  const { rt, start, part, logged } = setup();
  const s = start('job-2');
  const ok = rt.sandbox.UrlFetchApp.fetch;
  rt.sandbox.UrlFetchApp.fetch = () => { throw new Error('Address unavailable'); };
  assert.equal(part(s.uploadId, 0, 'job-2').success, false);
  assert.equal(part(s.uploadId, 2, 'job-2').success, false);
  assert.equal(logged().length, 0);
  rt.sandbox.UrlFetchApp.fetch = ok;
});

test('limit before the upload starts: startUpload says so and frees the upload slot', () => {
  const { state, start } = setup();
  state.limited = true;
  for (let i = 0; i < 8; i++) {
    const r = start('job-' + i);
    assert.equal(r.success, false);
    assert.equal(r.code, 'GOOGLE_DAILY_LIMIT', JSON.stringify(r)); // never "all slots are busy"
  }
});

test('backend page gets the real reason and a count of calls by purpose', () => {
  const { rt, state, token, start, part } = setup();
  const s = start('job-3');
  part(s.uploadId, 0, 'job-3');
  let r = rt.call('getBackendUpdateStatus', { token });
  assert.equal(r.usage.by.uploads, 2);
  assert.ok(r.usage.by.backend >= 1);
  assert.equal(r.usage.limited, false);
  state.limited = true;
  r = rt.call('getBackendUpdateStatus', { token });
  assert.equal(r.api.ready, false);
  assert.equal(r.api.code, 'GOOGLE_DAILY_LIMIT');
  assert.equal(r.usage.limited, true);
});

test('Supabase copy: no calls and no row reads while the limit is on; the work is kept', () => {
  const { rt, state } = setup();
  rt.sandbox.sbEnabled_ = () => true;
  rt.sandbox.sbHasTrigger_ = () => true;
  let kept = null;
  rt.sandbox.sbSavePending_ = (x) => { kept = x; };
  rt.sandbox.CacheService.getScriptCache().put('URLFETCH_LIMIT', '1', 900);
  rt.sandbox.sbTouch_(rt.sandbox.sheet_('OrderLog'), 2);
  const before = state.calls;
  rt.sandbox.sbFlush_(false);
  rt.sandbox.sbSyncTick();
  assert.equal(state.calls, before);
  assert.ok(kept, 'pending rows saved for later');
});
