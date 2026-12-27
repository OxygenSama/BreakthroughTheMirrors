const assert = require('node:assert/strict');
const test = require('node:test');
const { createUpdateManager } = require('../lib/update-manager.cjs');
const { RELEASES_URL } = require('../lib/release-check.cjs');

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const baseTime = Date.UTC(2026, 11, 27, 15, 30);
const flush = () => new Promise(resolve => setImmediate(resolve));
const release = version => ({
  version, url: RELEASES_URL + '/tag/v' + version, publishedAt: '2026-12-27T13:00:00.000Z',
});

function fixture(t, { initial, check: implementation, startupDelayMs, currentVersion = '0.2.228' } = {}) {
  let clock = baseTime, stored = initial, nextTimer = 0, writeError;
  const timers = new Map();
  const events = [], calls = [], managers = [];
  function create(version = currentVersion) {
    const manager = createUpdateManager({
      currentVersion: version, now: () => clock, startupDelayMs,
      read: () => structuredClone(stored),
      write: value => {
        if (writeError) throw writeError;
        stored = structuredClone(value);
      },
      check: input => {
        calls.push(input);
        return implementation ? implementation(input, calls.length) : null;
      },
      onChange: (state, notify) => events.push({ state, notify }),
      setTimer: (callback, delay) => {
        const id = ++nextTimer;
        timers.set(id, { callback, at: clock + delay });
        return id;
      },
      clearTimer: id => timers.delete(id),
    });
    managers.push(manager);
    return manager;
  }
  t.after(() => managers.forEach(manager => manager.stop()));
  return {
    create, timers, events, calls,
    get now() { return clock; },
    get stored() { return stored; },
    set writeError(error) { writeError = error; },
    jump(ms) { clock += ms; },
    async advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers]) {
        if (timers.has(id) && timer.at <= clock) {
          timers.delete(id);
          timer.callback();
        }
      }
      await flush();
    },
  };
}

test('first check runs shortly after start and the next check follows a successful result by a day', async t => {
  const deferred = Promise.withResolvers();
  const f = fixture(t, { check: (_input, count) => count === 1 ? deferred.promise : null });
  const manager = f.create();
  assert.deepEqual(manager.state(), {
    enabled: true, checking: false, lastCheckedAt: 0, lastAttemptAt: 0,
    nextCheckAt: 0, retryAt: 0, error: '', available: null,
  });
  manager.start();
  manager.start();
  assert.equal(f.timers.size, 1);
  assert.equal(manager.state().nextCheckAt, baseTime + 1000);
  await f.advance(999);
  assert.equal(f.calls.length, 0);
  await f.advance(1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].currentVersion, '0.2.228');
  assert.equal(f.calls[0].now, baseTime + 1000);
  assert.equal(manager.state().checking, true);
  assert.equal(f.stored.lastAttemptAt, baseTime + 1000);
  assert.equal(manager.state().lastCheckedAt, 0);

  f.jump(1700);
  deferred.resolve(release('0.2.229'));
  await flush();
  assert.equal(manager.state().lastCheckedAt, f.now);
  assert.equal(manager.state().nextCheckAt, f.now + DAY);
  assert.equal(f.events.filter(event => event.notify).length, 1);
  await f.advance(DAY - 1);
  assert.equal(f.calls.length, 1);
  await f.advance(1);
  assert.equal(f.calls.length, 2);
  assert.equal(manager.state().available, null);
});

test('resume checks once after a long sleep and restarts preserve the successful interval', async t => {
  const f = fixture(t);
  const first = f.create();
  await first.checkNow();
  first.stop();
  const manager = f.create();
  manager.start();
  assert.equal(manager.state().nextCheckAt, baseTime + DAY);
  f.jump(DAY + HOUR);
  const due = manager.resume();
  manager.resume();
  await due;
  assert.equal(f.calls.length, 2);
  assert.equal(manager.state().lastAttemptAt, f.now);
  assert.equal(manager.state().nextCheckAt, f.now + DAY);
  assert.equal(f.timers.size, 1);
});

test('failures back off by 15 minutes, one hour, four hours and then a day until a success resets it', async t => {
  const f = fixture(t, { check: (_input, count) => {
    if (count !== 5) throw Object.assign(Error('private fixture details'), { code: 'network' });
    return null;
  } });
  const manager = f.create();
  assert.equal((await manager.checkNow()).error, 'network');
  manager.start();
  for (const delay of [15 * MINUTE, HOUR, 4 * HOUR, DAY]) {
    assert.equal(manager.state().nextCheckAt, f.now + delay);
    assert.equal(manager.state().lastCheckedAt, 0);
    await f.advance(delay);
  }
  assert.equal(manager.state().error, '');
  assert.equal(manager.state().lastCheckedAt, f.now);
  assert.equal(f.stored.failures, 0);
  await f.advance(DAY);
  assert.equal(manager.state().error, 'network');
  assert.equal(manager.state().lastCheckedAt, f.now - DAY);
  assert.equal(manager.state().nextCheckAt, f.now + 15 * MINUTE);
  assert(!JSON.stringify(f.events).includes('private fixture details'));
});

test('retry limits persist across restart, block manual checks and delay the timer', async t => {
  const retryAt = baseTime + 2 * HOUR;
  const f = fixture(t, { check: (_input, count) => {
    if (count === 1) throw Object.assign(Error('retry'), { code: 'rate-limit', retryAt });
    return release('0.2.229');
  } });
  const first = f.create();
  const limited = await first.checkNow();
  assert.equal(limited.retryAt, retryAt);
  assert.equal(limited.nextCheckAt, retryAt);
  first.stop();
  const manager = f.create();
  manager.start();
  assert.equal((await manager.checkNow()).retryAt, retryAt);
  await f.advance(2 * HOUR - 1);
  assert.equal(f.calls.length, 1);
  await f.advance(1);
  assert.equal(f.calls.length, 2);
  assert.equal(manager.state().retryAt, 0);
  assert.equal(manager.state().error, '');
});

test('disabling cancels a pure automatic request and a late completion cannot replace a manual result', async t => {
  const inFlight = Promise.withResolvers();
  const f = fixture(t, { check: (_input, count) => count === 1 ? inFlight.promise : release('0.2.231') });
  const manager = f.create();
  manager.start();
  await f.advance(1000);
  const disabled = manager.setEnabled(false);
  assert.equal(f.calls[0].signal.aborted, true);
  assert.equal(disabled.checking, false);
  assert.equal(disabled.nextCheckAt, 0);
  assert.equal(f.stored.enabled, false);

  const manual = await manager.checkNow();
  assert.equal(manual.available.version, '0.2.231');
  assert.equal(manual.enabled, false);
  assert.equal(manual.nextCheckAt, 0);
  inFlight.resolve(release('0.2.240'));
  await flush();
  assert.deepEqual(manager.state(), manual);
  assert.equal(f.events.filter(event => event.notify).length, 1);
  await f.advance(2 * DAY);
  assert.equal(f.calls.length, 2);
});

test('explicit manual intent joins an automatic check and remains valid when automatic checks stop', async t => {
  const inFlight = Promise.withResolvers();
  const f = fixture(t, { check: () => inFlight.promise });
  const manager = f.create();
  manager.start();
  await f.advance(1000);
  const manual = manager.checkNow();
  assert.equal(manager.checkNow(), manual);
  const disabled = manager.setEnabled(false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.checking, true);
  assert.equal(f.calls[0].signal.aborted, false);
  assert.equal(f.calls.length, 1);
  inFlight.resolve(release('0.2.229'));
  assert.equal((await manual).available.version, '0.2.229');
  assert.equal(f.timers.size, 0);
});

test('a disabled preference stays disabled after restart and re-enabling restores overdue scheduling', async t => {
  const f = fixture(t, { initial: { enabled: false } });
  const first = f.create();
  first.start();
  await first.checkNow();
  first.stop();
  f.jump(2 * DAY);

  const next = f.create();
  next.start();
  next.resume();
  await f.advance(1000);
  assert.equal(next.state().enabled, false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.timers.size, 0);
  next.setEnabled(true);
  await f.advance(0);
  assert.equal(f.calls.length, 2);
  assert.equal(f.stored.enabled, true);
  assert.equal(next.state().nextCheckAt, f.now + DAY);
});

test('version notifications are idempotent on restart and installing a release clears its cache', async t => {
  const f = fixture(t, { check: (_input, count) => release(count === 3 ? '0.2.229' : '0.2.230') });
  const first = f.create();
  const result = await first.checkNow();
  result.available.url = 'https://untrusted.invalid';
  assert.equal(first.state().available.version, '0.2.230');
  assert.equal(f.stored.notifiedVersion, '0.2.230');
  first.stop();
  const next = f.create();
  assert.equal(next.state().available.url, release('0.2.230').url);
  await next.checkNow();
  await next.checkNow();
  assert.equal(f.events.filter(event => event.notify).length, 1);
  next.stop();

  const upgraded = f.create('0.2.230');
  assert.equal(upgraded.state().available, null);
  upgraded.start();
  assert.equal(f.stored.available, null);
  assert.equal(f.stored.notifiedVersion, '');
});

test('a new version is announced only after its notification watermark is persisted', async t => {
  const available = release('0.2.229');
  const f = fixture(t, { check: () => available });
  const manager = f.create();
  f.writeError = Error('fixture write failure');
  assert.deepEqual((await manager.checkNow()).available, available);
  assert.equal(f.events.some(event => event.notify), false);

  f.writeError = null;
  await manager.checkNow();
  await manager.checkNow();
  assert.equal(f.stored.notifiedVersion, available.version);
  assert.equal(f.events.filter(event => event.notify).length, 1);
});

test('cached and freshly checked metadata only retains a higher release with an exact repository tag URL', async t => {
  for (const invalid of [
    { ...release('0.2.229'), url: 'https://untrusted.invalid/releases/tag/v0.2.229' },
    { ...release('0.2.229'), url: RELEASES_URL + '/tag/v0.2.228' },
    { ...release('0.2.229'), url: RELEASES_URL + '/tag/v0.2.229?target=other' },
    { ...release('0.2.229'), publishedAt: 'unexpected' },
    release('0.2.229-preview'),
    release('0.2.228'),
  ]) {
    const f = fixture(t, { initial: { available: invalid }, check: () => invalid });
    const manager = f.create();
    assert.equal(manager.state().available, null);
    const checked = await manager.checkNow();
    assert.equal(checked.error, 'response');
    assert.equal(checked.available, null);
    assert.equal(f.events.some(event => event.notify), false);
  }
});

test('a failed check retains a known update and emits only a safe error code', async t => {
  const token = 'fixture-private-token';
  const f = fixture(t, {
    initial: { error: token, enabled: false, available: release('0.2.229'), lastCheckedAt: baseTime - HOUR },
    check: () => { throw Object.assign(Error(token), { code: token }); },
  });
  const manager = f.create();
  assert.equal(manager.state().error, '');
  assert.equal(manager.state().enabled, false);
  const result = await manager.checkNow();
  assert.equal(result.error, 'network');
  assert.equal(result.lastCheckedAt, baseTime - HOUR);
  assert.deepEqual(result.available, release('0.2.229'));
  assert(!JSON.stringify(f.events).includes(token));
  assert(!JSON.stringify(f.stored).includes(token));
});

test('stop cancels a manual check, settles its caller and leaves no scheduled callbacks', async t => {
  const inFlight = Promise.withResolvers();
  const f = fixture(t, { check: () => inFlight.promise });
  const manager = f.create();
  manager.start();
  const request = manager.checkNow();
  manager.stop();
  assert.equal(f.calls[0].signal.aborted, true);
  assert.equal((await request).checking, false);
  assert.equal(f.timers.size, 0);
  inFlight.resolve(release('0.2.230'));
  await flush();
  assert.equal(manager.state().available, null);
  assert.equal(manager.state().nextCheckAt, 0);
  assert.equal((await manager.checkNow()).checking, false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.events.some(event => event.notify), false);
});
