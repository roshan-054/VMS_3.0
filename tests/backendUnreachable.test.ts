import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as any).localStorage ??= {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
(globalThis as any).BroadcastChannel = undefined; // an open channel keeps the test process alive
(globalThis as any).window ??= globalThis;
(globalThis as any).dispatchEvent ??= () => true;

const { requestAppsScript, checkBackendHealth, BACKEND_UNREACHABLE_MESSAGE } = await import('../src/lib/api.ts');

const realFetch = globalThis.fetch;
const URL_ = 'https://script.google.com/macros/s/test/exec';
test.afterEach(() => { (globalThis as any).fetch = realFetch; });

// When Google's permission for the script expires, Apps Script answers with a sign-in page that has
// no CORS header, so the browser only says "Failed to fetch". The app must say what to do instead.
test('a blocked request says the backend is unreachable and how to re-authorize', async () => {
  (globalThis as any).fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(requestAppsScript('getTeamActivity', {}, URL_), (err: any) => {
    assert.equal(err.message, BACKEND_UNREACHABLE_MESSAGE);
    assert.match(err.message, /authorizeBackendUpdater/);
    assert.equal(err.unreachable, true);
    return true;
  });
});

test('Health & Diagnostics shows the same message, not "Failed to fetch"', async () => {
  (globalThis as any).fetch = async () => { throw new TypeError('Failed to fetch'); };
  const res = await checkBackendHealth(URL_);
  assert.equal(res.online, false);
  assert.equal(res.error, BACKEND_UNREACHABLE_MESSAGE);
});

test('a working backend is still reported online', async () => {
  (globalThis as any).fetch = async () => Response.json({ success: true, status: 'online', version: '3.0' });
  const res = await checkBackendHealth(URL_);
  assert.equal(res.online, true);
});
