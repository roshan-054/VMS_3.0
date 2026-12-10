// Pack Verification Audit Logs search. Run with: npm run test:web
import test from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
(globalThis as any).localStorage = new MemoryStorage();
(globalThis as any).BroadcastChannel = undefined;
(globalThis as any).window ??= globalThis;
(globalThis as any).dispatchEvent ??= () => true;
(globalThis as any).addEventListener ??= () => {};
(globalThis as any).CustomEvent ??= class extends Event { detail: any; constructor(t: string, o?: any) { super(t); this.detail = o?.detail; } };

const { filterVerificationLogs } = await import('../src/lib/auditLogSearch.ts');

const log = (o: any) => ({
  timestamp: '2026-12-09T11:55:00.000Z', orderId: '#OD-11634', platform: 'D2C', assignedPacker: 'Ankit',
  verifiedByPacker: 'Ankit', packerEmail: '', processedBy: '', status: 'MATCHED', totalRequired: 1,
  totalScanned: 1, itemsSummary: '', scannedGtinsLog: ['8906191690568'], durationSeconds: 0, ...o,
});
const logs = [
  log({}),
  log({ orderId: '#OD-11643', assignedPacker: 'vineet', verifiedByPacker: 'vineet', status: 'MISMATCH', scannedGtinsLog: ['8906191690605'] }),
  log({ orderId: '402-1234567-7654321', platform: 'Amazon', status: 'OVER_PACK', timestamp: '2026-11-02T06:00:00.000Z' }),
];
const ids = (q: string) => filterVerificationLogs(logs as any, q).map((l: any) => l.orderId);

test('empty search returns every log', () => {
  assert.equal(filterVerificationLogs(logs as any, '   ').length, 3);
});
test('order id matches with or without # and dash', () => {
  for (const q of ['#OD-11634', 'od-11634', 'OD11634', '11634', 'od 11634']) assert.deepEqual(ids(q), ['#OD-11634'], q);
  assert.deepEqual(ids('40212345677654321'), ['402-1234567-7654321']);
});
test('packer, status, GTIN, platform and date', () => {
  assert.deepEqual(ids('VINEET'), ['#OD-11643']);
  assert.deepEqual(ids('mismatch'), ['#OD-11643']);
  assert.deepEqual(ids('over pack'), ['402-1234567-7654321']);
  assert.deepEqual(ids('8906191690605'), ['#OD-11643']);
  assert.deepEqual(ids('amazon'), ['402-1234567-7654321']);
  assert.deepEqual(ids('02-Nov-26'), ['402-1234567-7654321']);
});
test('several words must all match', () => {
  assert.deepEqual(ids('ankit 11634'), ['#OD-11634']);
  assert.deepEqual(ids('ankit mismatch'), []);
});

const store = await import('../src/lib/manifestStorage.ts');
test('full cloud list is kept beyond the 500 stored locally', async () => {
  const many = Array.from({ length: 1200 }, (_, i) =>
    log({ orderId: '#OD-' + (20000 + i), timestamp: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString() }));
  const orig = (globalThis as any).fetch;
  (globalThis as any).fetch = async () => new Response(JSON.stringify({ success: true, logs: many }), { status: 200 });
  try {
    const res = await store.syncVerificationLogsWithCloud();
    assert.equal(res.logs?.length, 1200);
  } finally { (globalThis as any).fetch = orig; }
  assert.equal(store.getStoredVerificationLogs().length, 500);
  assert.equal(store.getAllVerificationLogs().length, 1200);
  assert.deepEqual(filterVerificationLogs(store.getAllVerificationLogs(), '#OD-20000').map((l: any) => l.orderId), ['#OD-20000']);
});
