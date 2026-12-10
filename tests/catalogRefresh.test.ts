// "Sync Now" on the GTIN catalog reads the GTINCatalog tab from the Google Sheet itself, and still
// works with an older backend or a packer account. Run with: npm run test:web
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
(globalThis as any).CustomEvent ??= class extends Event { detail: any; constructor(t: string, o?: any) { super(t); this.detail = o?.detail; } };
localStorage.setItem('ops_token', 'tok');

const calls: string[] = [];
let answer: (action: string) => any = () => ({ success: false, error: 'not set' });
(globalThis as any).fetch = async (_url: string, opts: any) => {
  const body = JSON.parse(opts.body);
  calls.push(body.action);
  return new Response(JSON.stringify(answer(body.action)), { status: 200 });
};

const ms = await import('../src/lib/manifestStorage.ts');
const product = (gtin: string, name: string) => ({ gtin, sku: 'S-' + gtin, productName: name, shortName: name, tag: 'Active-online' });

test('Sync Now reads the GTINCatalog tab from the Sheet', async () => {
  calls.length = 0;
  answer = (a) => a === 'refreshGtinCatalogFromSheet'
    ? { success: true, fromSheet: true, catalog: [product('8906191690025', 'Kumkum Powder'), product('8906191690667', 'Akshat')], tabName: 'GTINCatalog' }
    : { success: false, error: 'unexpected ' + a };
  const res = await ms.syncGtinCatalogFromSavedConfig({ fromSheet: true });
  assert.equal(res.success, true, res.message);
  assert.deepEqual(calls, ['refreshGtinCatalogFromSheet']);
  assert.equal(ms.getStoredGtinCatalog().length, 2);
  assert.ok(!/Update backend/.test(res.message));
});

test('older backend: falls back to the normal read and says how to update', async () => {
  calls.length = 0;
  answer = (a) => a === 'refreshGtinCatalogFromSheet'
    ? { success: false, error: 'Unknown action: refreshGtinCatalogFromSheet' }
    : { success: true, catalog: [product('8906191690025', 'Kumkum Powder')], tabName: 'GTINCatalog' };
  const res = await ms.syncGtinCatalogFromSavedConfig({ fromSheet: true });
  assert.equal(res.success, true, res.message);
  assert.deepEqual(calls, ['refreshGtinCatalogFromSheet', 'getGtinCatalog']);
  assert.match(res.message, /Update backend now/);
  assert.equal(ms.getStoredGtinCatalog().length, 1);
});

test('packer account (admins only): falls back quietly', async () => {
  calls.length = 0;
  answer = (a) => a === 'refreshGtinCatalogFromSheet'
    ? { success: false, error: 'You do not have permission for this action.' }
    : { success: true, catalog: [product('1', 'A'), product('2', 'B'), product('3', 'C')], tabName: 'GTINCatalog' };
  const res = await ms.syncGtinCatalogFromSavedConfig({ fromSheet: true });
  assert.equal(res.success, true, res.message);
  assert.ok(!/Update backend/.test(res.message));
  assert.equal(ms.getStoredGtinCatalog().length, 3);
});

test('the automatic refresh when the page opens keeps using the fast read', async () => {
  calls.length = 0;
  answer = () => ({ success: true, catalog: [product('1', 'A')], tabName: 'GTINCatalog' });
  await ms.syncGtinCatalogFromSavedConfig({ fromSheet: false });
  assert.deepEqual(calls, ['getGtinCatalog']);
});
