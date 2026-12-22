'use strict';
// Sign-in answers without the slow work; the first request with the new session completes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./gas-harness.cjs');

function setup() {
  const seed = createRuntime();
  const rt = createRuntime({ users: [
    [new Date(), 'Boss', 'boss@test.local', seed.hash('BossPass1'), 'Super Admin', 'Approved'],
    [new Date(), 'Pat', 'pat@test.local', seed.hash('PatPass1'), 'User', 'Approved'],
  ] });
  const log = rt.sheets.get('SecurityLog');
  let opened = 0;
  const realSheet = rt.sandbox.sheet_;
  rt.sandbox.sheet_ = (name) => { opened++; return realSheet(name); };
  const login = (id = 'pat@test.local', password = 'PatPass1') => rt.call('login', { email: id, password });
  const cost = (fn) => { const before = opened; const res = fn(); return { res, opened: opened - before }; };
  return { ...rt, log, login, cost, users: rt.sheets.get('Users') };
}

test('first sign-in reads only the Users sheet; the log row comes with the first request', () => {
  const t = setup();
  const { res, opened } = t.cost(() => t.login());
  assert.equal(res.success, true);
  assert.equal(opened, 1);
  assert.equal(t.log.rows.length, 1, 'nothing logged yet');
  assert.equal(t.call('getMyAccess', { token: res.token }).success, true);
  assert.deepEqual([...t.log.rows[1]].slice(1), ['pat@test.local', 'LOGIN', 'SUCCESS', 'Authenticated']);
  t.call('getMyAccess', { token: res.token });
  assert.equal(t.log.rows.length, 2, 'logged once');
});

test('the next sign-in does not open the Sheet at all, by email or user ID', () => {
  const t = setup();
  for (const id of ['pat@test.local', 'pat']) {
    const first = t.login(id);
    t.call('getMyAccess', { token: first.token });
    const again = t.cost(() => t.login(id));
    assert.equal(again.opened, 0, id);
    assert.deepEqual(again.res.user, first.user);
    assert.equal(t.call('getMyAccess', { token: again.res.token }).success, true);
  }
});

test('a wrong password is still refused after a fast sign-in was set up', () => {
  const t = setup();
  t.call('getMyAccess', { token: t.login().token });
  assert.match(t.login('pat@test.local', 'patpass1').error, /Incorrect password/);
  assert.match(t.login('pat@test.local', t.hash('PatPass1')).error, /Incorrect password/);
});

for (const [what, col, value] of [['password', 3, 'NewTemp1'], ['status', 5, 'Disabled']]) {
  test(`${what} changed by hand in the Sheet: the old sign-in gets no data and is forgotten`, () => {
    const t = setup();
    t.call('getMyAccess', { token: t.login().token });
    t.users.rows[2][col] = value;
    const { token } = t.login();
    const res = t.call('getOrderManifests', { token });
    assert.equal(res.success, false);
    assert.equal(res.code, 'AUTH_REQUIRED');
    assert.equal(t.call('validateSession', { token }).success, false);
    assert.equal(t.login().success, false, 'the next try reads the Sheet and is refused');
  });
}

test('admin password reset, disabling and deleting forget the fast sign-in at once', () => {
  for (const change of [
    (t, token) => t.call('adminResetPassword', { token, row: 3, password: 'Changed1' }),
    (t, token) => t.call('adminManageUser', { token, row: 3, status: 'Disabled' }),
    (t, token) => t.call('adminDeleteUser', { token, email: 'pat@test.local' }),
  ]) {
    const t = setup();
    t.call('getMyAccess', { token: t.login().token });
    const boss = t.login('boss@test.local', 'BossPass1').token;
    assert.equal(change(t, boss).success, true);
    assert.equal(t.login().success, false);
    assert.equal(t.call('getMyAccess', { token: t.login('boss@test.local', 'BossPass1').token }).success, true, 'others unaffected');
  }
});

test('a role changed by hand in the Sheet applies from the first request', () => {
  const t = setup();
  t.call('getMyAccess', { token: t.login('boss@test.local', 'BossPass1').token });
  t.users.rows[2][4] = 'Super Admin';
  t.users.rows[1][4] = 'User';
  const { token } = t.login('boss@test.local', 'BossPass1');
  assert.equal(t.call('adminCreateUser', { token, name: 'X', email: 'x@test.local', password: 'Xpass12' }).success, false);
  assert.equal(t.call('getMyAccess', { token }).user.role, 'User');
});

test('neither the password nor its Sheet hash is kept in Script Properties', () => {
  const t = setup();
  t.call('getMyAccess', { token: t.login().token });
  const all = JSON.stringify([...t.props]);
  assert.ok(!all.includes('PatPass1') && !all.includes(t.hash('PatPass1')));
});
