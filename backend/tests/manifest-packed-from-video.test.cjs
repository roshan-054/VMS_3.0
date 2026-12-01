'use strict';
// Deepak (01-Dec-26): Order Processing showed 2 "Packed & Verified" while Upload Logs had many
// completed D2C uploads that day (#OD-10364, #OD-10190, ...). Orders were only marked Packed by the
// packer's browser. Now the server marks them when the video finishes, Auto-Reconcile fixes older
// orders in one pass, and a stale save can no longer turn a Packed order back to Pending.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createRuntime } = require('./gas-harness.cjs');

const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
function setup() {
  const rt = createRuntime({ users: [
    [new Date(), 'Ada Admin', 'ada@example.com', sha('AdminPass1'), 'Admin', 'Approved'],
    [new Date(), 'Vineet', 'vineet@vms.com', sha('PackPass1'), 'User', 'Approved'],
  ] });
  rt.sandbox.setupSystem();
  const token = rt.call('login', { email: 'ada@example.com', password: 'AdminPass1' }).token;
  return { rt, token, man: () => rt.sheets.get('OrderManifest') };
}
const mrow = (id, status = 'Pending', at = '30-Nov-2026 16:05:00') =>
  [at, id, 'D2C', 'vineet', 'vineet@vms.com', 'Vishal', 'vishal@vms.com', 1, 'Ghee Wicks [TA-WI-GH-02] x 1', status, '', '', '', ''];
const olrow = (at, id, fid, type = 'Forward') =>
  [new Date(at), id, 'D2C', 'vineet@vms.com', fid, `https://drive.google.com/file/d/${fid}/preview`, '20 MB', 'Completed', type, 'job-' + fid, 'video/mp4', 'READY'];
const get = (rt, token, id) => rt.call('getOrderManifests', { token }).manifests.find((m) => m.orderId === id);

test('a finished Forward upload marks the manifest order Packed on the server', () => {
  const { rt, token, man } = setup();
  man().appendRow(mrow('#OD-10199'));
  rt.sandbox.finalizeCompletedUpload_({ order: 'OD-10199', platform: 'D2C', type: 'Forward', size: 1000,
    packerEmail: 'vineet@vms.com', createdAt: new Date('2026-12-01T10:52:00Z').getTime(), name: 'x.mp4' },
  'up-1', 'FILE_10199_abcdef', { email: 'vineet@vms.com' });
  const m = get(rt, token, '#OD-10199');
  assert.equal(m.status, 'Packed');
  assert.equal(m.packedByName, 'Vineet', 'name from the Users sheet');
  assert.equal(m.videoDriveUrl, 'https://drive.google.com/file/d/FILE_10199_abcdef/preview');
  assert.equal(new Date(m.packedAt).getTime(), new Date('2026-12-01T10:52:00Z').getTime(), 'packed time is the video time');
});

test('a Return upload does not mark the order Packed; a Cancelled order stays Cancelled', () => {
  const { rt, token, man } = setup();
  man().appendRow(mrow('#OD-1'));
  man().appendRow(mrow('#OD-2', 'Cancelled'));
  rt.sandbox.finalizeCompletedUpload_({ order: '#OD-1', platform: 'D2C', type: 'Return', size: 10, packerEmail: 'vineet@vms.com' }, 'u1', 'FILE_RET_000001', null);
  rt.sandbox.finalizeCompletedUpload_({ order: '#OD-2', platform: 'D2C', type: 'Forward', size: 10, packerEmail: 'vineet@vms.com' }, 'u2', 'FILE_FWD_000002', null);
  assert.equal(get(rt, token, '#OD-1').status, 'Pending');
  assert.equal(get(rt, token, '#OD-2').status, 'Cancelled');
});

test('Auto-Reconcile marks every pending order that already has its packing video', () => {
  const { rt, token, man } = setup();
  man().appendRow(mrow('#OD-10364'));
  man().appendRow(mrow('#OD-10190'));
  man().appendRow(mrow('#OD-9999')); // no video yet
  man().appendRow(mrow('#OD-5', 'Packed'));
  man().appendRow(mrow('#OD-6')); // only a return video
  const ol = rt.sheets.get('OrderLog');
  ol.rows.push(olrow('2026-12-01T11:20:53Z', '#OD-10364', 'FILE_10364_aaaaaa'));
  ol.rows.push(olrow('2026-12-01T10:59:46Z', 'OD-10190', 'FILE_10190_bbbbbb'));
  ol.rows.push(olrow('2026-12-01T10:00:00Z', '#OD-6', 'FILE_6_cccccccccc', 'Return'));
  const res = rt.call('reconcileManifestVideos', { token });
  assert.equal(res.success, true, res.error);
  assert.equal(res.reconciledCount, 2);
  assert.deepEqual(res.reconciledOrders.map((o) => o.orderId).sort(), ['#OD-10190', '#OD-10364']);
  assert.equal(get(rt, token, '#OD-10364').status, 'Packed');
  assert.equal(get(rt, token, '#OD-10190').videoDriveUrl, 'https://drive.google.com/file/d/FILE_10190_bbbbbb/preview');
  assert.equal(get(rt, token, '#OD-9999').status, 'Pending');
  assert.equal(get(rt, token, '#OD-6').status, 'Pending');
  // Running it again changes nothing.
  assert.equal(rt.call('reconcileManifestVideos', { token }).reconciledCount, 0);
});

test('a stale save from another station does not turn a Packed order back to Pending', () => {
  const { rt, token, man } = setup();
  man().appendRow(mrow('#OD-7'));
  rt.sheets.get('OrderLog').rows.push(olrow('2026-12-01T09:00:00Z', '#OD-7', 'FILE_7_dddddddddd'));
  rt.call('reconcileManifestVideos', { token });
  rt.call('saveOrderManifest', { token, manifest: { orderId: '#OD-7', platform: 'D2C', status: 'Pending', assignedPackerName: 'vineet', assignedPackerEmail: 'vineet@vms.com', items: [{ productName: 'Ghee Wicks', sku: 'TA-WI-GH-02', quantity: 1 }] } });
  const m = get(rt, token, '#OD-7');
  assert.equal(m.status, 'Packed');
  assert.ok(m.videoDriveUrl.includes('FILE_7_dddddddddd'));
  // Changing the status on purpose in Edit still works.
  rt.call('saveOrderManifest', { token, manifest: { orderId: '#OD-7', platform: 'D2C', status: 'Pending', statusChanged: true, items: [{ productName: 'Ghee Wicks', sku: 'TA-WI-GH-02', quantity: 1 }] } });
  assert.equal(get(rt, token, '#OD-7').status, 'Pending');
});

test('updateManifestStatus keeps the packed time, not only the date', () => {
  const { rt, token, man } = setup();
  man().appendRow(mrow('#OD-8'));
  rt.call('updateManifestStatus', { token, orderId: '#OD-8', status: 'Packed', packerDetails: { name: 'Vineet', email: 'vineet@vms.com', packedAt: '2026-12-01T10:22:25Z' } });
  assert.equal(new Date(get(rt, token, '#OD-8').packedAt).getTime(), new Date('2026-12-01T10:22:25Z').getTime());
});
