// A new published build installs itself, but never mid-recording, mid-upload or mid-typing.
// Run with: npm run test:web
import test from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).window ??= globalThis;
const { reloadBlockReason, reloadWhenSafe, canAutoReloadFor, markAutoReloadFor, isTypingSomething } = await import('../src/lib/autoUpdate.ts');

class Mem { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } }
(globalThis as any).sessionStorage = new Mem();
const idle = { recording: false, uploading: false, typing: false };

test('block reasons, recording first', () => {
  assert.equal(reloadBlockReason(idle), '');
  assert.match(reloadBlockReason({ ...idle, recording: true, uploading: true }), /recording/);
  assert.match(reloadBlockReason({ ...idle, uploading: true }), /upload/);
  assert.match(reloadBlockReason({ ...idle, typing: true }), /typing/);
  assert.match(reloadBlockReason({ ...idle, popup: true }), /window is closed/);
});

test('typing means a field with text in it', () => {
  assert.equal(isTypingSomething(null), false);
  assert.equal(isTypingSomething({ tagName: 'INPUT', type: 'text', value: '' } as any), false);
  assert.equal(isTypingSomething({ tagName: 'INPUT', type: 'text', value: '#OD-1' } as any), true);
  assert.equal(isTypingSomething({ tagName: 'INPUT', type: 'checkbox', value: 'on' } as any), false);
  assert.equal(isTypingSomething({ tagName: 'TEXTAREA', value: 'note' } as any), true);
  assert.equal(isTypingSomething({ tagName: 'BUTTON' } as any), false);
});

test('only one automatic reload per build in a tab', () => {
  const s = new Mem();
  assert.equal(canAutoReloadFor('abc1234', s), true);
  markAutoReloadFor('abc1234', s);
  assert.equal(canAutoReloadFor('abc1234', s), false);
  assert.equal(canAutoReloadFor('def5678', s), true);
  assert.equal(canAutoReloadFor('', s), false);
});

test('waits while recording/uploading, reloads after a quiet spell', async () => {
  let state = { ...idle, recording: true };
  let reloads = 0;
  const reasons: string[] = [];
  const stop = reloadWhenSafe({ targetId: 'build-x', blockers: () => state, onWaiting: (r) => reasons.push(r), reload: () => reloads++, quietMs: 60, everyMs: 10 });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(reloads, 0, 'no reload during recording');
  state = { ...idle, uploading: true };
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(reloads, 0, 'no reload during upload');
  state = { ...idle };
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(reloads, 1, 'reloads once it is safe');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(reloads, 1, 'only once');
  assert.ok(reasons.some((r) => /recording/.test(r)) && reasons.some((r) => /upload/.test(r)));
  stop();
  // Same build again in this tab: no second automatic reload.
  reloadWhenSafe({ targetId: 'build-x', blockers: () => idle, reload: () => reloads++, quietMs: 0, everyMs: 10 })();
  assert.equal(reloads, 1);
});
