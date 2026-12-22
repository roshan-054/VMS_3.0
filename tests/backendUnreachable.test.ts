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

const {
  requestAppsScript, checkBackendHealth, diagnoseBackend, getScriptEditorUrl,
  BACKEND_PERMISSION_MESSAGE, BACKEND_NO_NETWORK_MESSAGE, BACKEND_REQUEST_DROPPED_MESSAGE, BACKEND_PERMISSION_EVENT,
} = await import('../src/lib/api.ts');

const events: string[] = [];
(globalThis as any).dispatchEvent = (e: any) => { events.push(e.type); return true; };
(globalThis as any).CustomEvent ??= class { type: string; detail: any; constructor(t: string, o?: any) { this.type = t; this.detail = o?.detail; } };

const realFetch = globalThis.fetch;
const URL_ = 'https://script.google.com/macros/s/test/exec';
let n = 0;
const nextUrl = () => `https://script.google.com/macros/s/test${++n}/exec`; // fresh URL = no shared 15 s check
test.afterEach(() => { (globalThis as any).fetch = realFetch; events.length = 0; });

/** How Google behaves when the script's permission has expired: every CORS request fails, a no-cors one gets an (opaque) answer. */
const expiredGoogle = async (_u: string, init: any = {}) => {
  if (init.mode === 'no-cors') return new Response(null, { status: 200 });
  throw new TypeError('Failed to fetch');
};

// When Google's permission for the script expires, Apps Script answers with a sign-in page that has
// no CORS header, so the browser only says "Failed to fetch". The app must say what to do instead.
test('expired permission: says how to re-authorize, links the script and raises the banner', async () => {
  (globalThis as any).fetch = expiredGoogle;
  await assert.rejects(requestAppsScript('getTeamActivity', {}, nextUrl()), (err: any) => {
    assert.equal(err.message, BACKEND_PERMISSION_MESSAGE);
    assert.match(err.message, /authorizeBackendUpdater/);
    assert.equal(err.unreachable, true);
    assert.equal(err.code, 'BACKEND_PERMISSION');
    assert.match(err.fixUrl, /^https:\/\/script\.google\.com\//);
    return true;
  });
  assert.deepEqual(events, [BACKEND_PERMISSION_EVENT]);
});

test('Health & Diagnostics shows the same message, not "Failed to fetch"', async () => {
  (globalThis as any).fetch = expiredGoogle;
  const res = await checkBackendHealth(nextUrl());
  assert.equal(res.online, false);
  assert.equal(res.error, BACKEND_PERMISSION_MESSAGE);
});

test('no internet to Google: says so and does not blame the permission', async () => {
  (globalThis as any).fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(requestAppsScript('getVideoChunk', {}, nextUrl()), (err: any) => {
    assert.equal(err.message, BACKEND_NO_NETWORK_MESSAGE);
    assert.doesNotMatch(err.message, /authorizeBackendUpdater/);
    return true;
  });
  assert.deepEqual(events, []);
});

test('one dropped request while the backend is fine: says try again, no permission banner', async () => {
  (globalThis as any).fetch = async (_u: string, init: any = {}) => {
    if (init.method === 'POST') throw new TypeError('Failed to fetch');
    return Response.json({ success: true, status: 'online', scriptId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789' });
  };
  await assert.rejects(requestAppsScript('getVideoChunk', {}, nextUrl()), (err: any) => {
    assert.equal(err.message, BACKEND_REQUEST_DROPPED_MESSAGE);
    return true;
  });
  assert.deepEqual(events, []);
  assert.equal(getScriptEditorUrl(), 'https://script.google.com/home/projects/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit');
});

test('many failures at once share one check', async () => {
  let calls = 0;
  (globalThis as any).fetch = async (u: string, init: any = {}) => { calls++; return expiredGoogle(u, init); };
  const url = nextUrl();
  await Promise.allSettled([1, 2, 3, 4, 5].map(() => requestAppsScript('getVideoChunk', {}, url)));
  assert.equal(calls, 5 + 2); // 5 requests + one CORS ping + one no-cors probe
  assert.equal(await diagnoseBackend(url), 'permission');
  assert.equal(calls, 7);
});

test('a working backend is still reported online', async () => {
  (globalThis as any).fetch = async () => Response.json({ success: true, status: 'online', version: '3.0' });
  const res = await checkBackendHealth(URL_);
  assert.equal(res.online, true);
});

// The sign-in page used to answer every failure with "The server cannot be reached. Offline
// sign-in only works for...", which hid the one thing the person could act on.
for (const action of ['login', 'signup']) {
  test(`${action} on a new device gives the real reason the server did not answer`, async () => {
    const payload = { email: 'new.person@example.com', password: 'Example-Pass-1' };
    (globalThis as any).fetch = expiredGoogle;
    await assert.rejects(requestAppsScript(action, payload, nextUrl()), { message: BACKEND_PERMISSION_MESSAGE });

    (globalThis as any).fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(requestAppsScript(action, payload, nextUrl()), { message: BACKEND_NO_NETWORK_MESSAGE });

    (globalThis as any).fetch = async () => { throw new DOMException('aborted', 'AbortError'); };
    await assert.rejects(requestAppsScript(action, payload, nextUrl()), /timed out \(60s limit\)/);
  });
}

test('sign-in: one dropped request is retried by itself, but only once', async () => {
  const payload = { email: 'new.person@example.com', password: 'Example-Pass-1' };
  let posts = 0;
  const google = (failPosts: number) => async (_u: string, init: any = {}) => {
    if (init.method !== 'POST') return new Response(JSON.stringify({ success: true }), { status: 200 });
    if (++posts <= failPosts) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ success: true, token: 't', user: { name: 'New', email: payload.email, role: 'User' } }), { status: 200 });
  };
  (globalThis as any).fetch = google(2);
  await assert.rejects(requestAppsScript('login', payload, nextUrl()), { message: BACKEND_REQUEST_DROPPED_MESSAGE });
  assert.equal(posts, 2);

  posts = 0;
  (globalThis as any).fetch = google(1);
  assert.equal((await requestAppsScript('login', payload, nextUrl())).success, true);
  assert.equal(posts, 2);
});

test('firstAnswer: a held-back request gets a second copy, a quick one does not', async () => {
  const { firstAnswer } = await import('../src/lib/api.ts');
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let sent = 0;
  assert.equal(await firstAnswer(async () => { const n = ++sent; await wait(n === 1 ? 400 : 10); return n; }, 40), 2);
  assert.equal(sent, 2);
  sent = 0;
  assert.equal(await firstAnswer(async () => ++sent, 40), 1);
  await wait(70);
  assert.equal(sent, 1);
  sent = 0;
  await assert.rejects(firstAnswer(async () => { sent++; throw new Error('down'); }, 40), /down/);
  await wait(70);
  assert.equal(sent, 1, 'a failure is reported at once, without a second copy');
  sent = 0;
  assert.equal(await firstAnswer(async () => { if (++sent === 1) { await wait(60); throw new Error('lost'); } await wait(60); return 'ok'; }, 20), 'ok');
});
