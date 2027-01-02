const assert = require("node:assert/strict")
const test = require("node:test")
const { RELEASES_URL } = require("../lib/release-check.cjs")
const { createUpdateManager } = require("../lib/update-manager.cjs")

const MINUTE = 60000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const baseTime = Date.UTC(2026, 11, 27, 15, 30)
const flush = () => new Promise(resolve => setImmediate(resolve))
function release(version) {
  return {
    version,
    url: `${RELEASES_URL}/tag/v${version}`,
    publishedAt: "2026-12-27T13:00:00.000Z",
  }
}

function fixture(
  t,
  { initial, check: implementation, prepare, startupDelayMs, currentVersion = "0.2.228" } = {},
) {
  let clock = baseTime
  let tick = 0
  let stored = initial
  let nextTimer = 0
  let writeError
  const timers = new Map()
  const events = []
  const calls = []
  const managers = []
  function create(version = currentVersion) {
    const manager = createUpdateManager({
      currentVersion: version,
      now: () => clock,
      monotonic: () => tick,
      prepare,
      startupDelayMs,
      read: () => structuredClone(stored),
      write: (value) => {
        if (writeError)
          throw writeError
        stored = structuredClone(value)
      },
      check: (input) => {
        calls.push(input)
        return implementation
          ? implementation(input, calls.length)
          : null
      },
      onChange: (state, notify) => events.push({ state, notify }),
      setTimer: (callback, delay) => {
        const id = ++nextTimer
        timers.set(id, { callback, at: clock + delay })
        return id
      },
      clearTimer: id => timers.delete(id),
    })
    managers.push(manager)
    return manager
  }
  t.after(() => managers.forEach(manager => manager.stop()))
  return {
    create,
    timers,
    events,
    calls,
    get now() {
      return clock
    },
    get stored() {
      return stored
    },
    set writeError(error) {
      writeError = error
    },
    jump(ms) {
      clock += ms
      tick += Math.max(0, ms)
    },
    async advance(ms) {
      clock += ms
      tick += ms
      for (const [id, timer] of [...timers]) {
        if (timers.has(id) && timer.at <= clock) {
          timers.delete(id)
          timer.callback()
        }
      }
      await flush()
    },
  }
}

test("first check runs shortly after start and the next check follows a successful result by a day", async (t) => {
  const deferred = Promise.withResolvers()
  const f = fixture(t, {
    check: (_input, count) => (count === 1
      ? deferred.promise
      : null),
  })
  const manager = f.create()
  assert.deepEqual(manager.state(), {
    enabled: true,
    autoInstall: true,
    checking: false,
    lastCheckedAt: 0,
    lastAttemptAt: 0,
    nextCheckAt: 0,
    retryAt: 0,
    error: "",
    available: null,
  })
  manager.start()
  manager.start()
  assert.equal(f.timers.size, 1)
  assert.equal(manager.state().nextCheckAt, baseTime + 1000)
  await f.advance(999)
  assert.equal(f.calls.length, 0)
  await f.advance(1)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].currentVersion, "0.2.228")
  assert.equal(f.calls[0].now, baseTime + 1000)
  assert.equal(manager.state().checking, true)
  assert.equal(f.stored.lastAttemptAt, baseTime + 1000)
  assert.equal(manager.state().lastCheckedAt, 0)

  f.jump(1700)
  deferred.resolve(release("0.2.229"))
  await flush()
  assert.equal(manager.state().lastCheckedAt, f.now)
  assert.equal(manager.state().nextCheckAt, f.now + DAY)
  assert.equal(f.events.filter(event => event.notify).length, 1)
  await f.advance(DAY - 1)
  assert.equal(f.calls.length, 1)
  await f.advance(1)
  assert.equal(f.calls.length, 2)
  assert.equal(manager.state().available, null)
})

test("resume checks once after a long sleep and restarts preserve the successful interval", async (t) => {
  const f = fixture(t)
  const first = f.create()
  await first.checkNow()
  first.stop()
  const manager = f.create()
  manager.start()
  assert.equal(manager.state().nextCheckAt, baseTime + DAY)
  f.jump(DAY + HOUR)
  const due = manager.resume()
  manager.resume()
  await due
  assert.equal(f.calls.length, 2)
  assert.equal(manager.state().lastAttemptAt, f.now)
  assert.equal(manager.state().nextCheckAt, f.now + DAY)
  assert.equal(f.timers.size, 1)
})

test("correcting the desktop clock preserves elapsed time across resume and restart", async (t) => {
  const f = fixture(t)
  const first = f.create()
  first.start()
  await first.checkNow()
  f.jump(HOUR)
  f.jump(-7 * DAY)
  first.resume()
  assert.equal(first.state().nextCheckAt - f.now, 23 * HOUR)
  assert.equal(first.state().lastCheckedAt, f.now - HOUR)
  first.stop()
  const next = f.create()
  next.start()
  next.resume()
  await f.advance(23 * HOUR - 1)
  assert.equal(f.calls.length, 1)
  await f.advance(1)
  assert.equal(f.calls.length, 2)
  assert.equal(next.state().nextCheckAt, f.now + DAY)
  assert.equal(f.timers.size, 1)
})

test("a clock corrected while offline cannot strand older persisted update schedules", async (t) => {
  const future = baseTime + 7 * DAY
  for (const { failures, delay } of [
    { failures: 0, delay: DAY },
    { failures: 2, delay: HOUR },
  ]) {
    const f = fixture(t, {
      initial: {
        lastAttemptAt: future,
        lastCheckedAt: future - (failures ? DAY : 0),
        dueAt: future + delay,
        failures,
      },
    })
    const manager = f.create()
    manager.start()
    assert.equal(manager.state().nextCheckAt, f.now + delay)
    assert.equal(f.stored.savedAt, f.now)
    assert.equal(f.stored.lastAttemptAt, f.now)
    await f.advance(delay)
    assert.equal(f.calls.length, 1)
  }
})

test("invalid times are discarded, a stray local deadline is repaired from the last success", (t) => {
  const bad = Number.MAX_SAFE_INTEGER
  const f = fixture(t, {
    initial: {
      lastCheckedAt: bad,
      lastAttemptAt: bad,
      dueAt: bad,
      retryAt: bad,
      savedAt: bad,
    },
  })
  const first = f.create()
  first.start()
  assert.equal(first.state().lastCheckedAt, 0)
  assert.equal(first.state().retryAt, 0)
  assert.equal(first.state().nextCheckAt, f.now + 1000)
  const next = fixture(t, {
    initial: { lastCheckedAt: baseTime - HOUR, dueAt: baseTime + 120 * DAY },
  }).create()
  next.start()
  assert.equal(next.state().nextCheckAt, baseTime + 23 * HOUR)
})

test("server waits may exceed one day and survive clock changes, restarts and repeated manual clicks", async (t) => {
  const f = fixture(t, {
    check: (options, count) => {
      if (count === 1) {
        throw Object.assign(new Error("maintenance"), {
          code: "network",
          retryAt: options.clock() + 2 * DAY,
        })
      }
      return null
    },
  })
  const manager = f.create()
  manager.start()
  await manager.checkNow()
  f.jump(3 * HOUR)
  f.jump(-4 * DAY)
  const blocked = await manager.checkNow()
  assert.equal(blocked.retryAt, f.now + 45 * HOUR)
  assert.equal(blocked.nextCheckAt, blocked.retryAt)
  manager.stop()
  const next = f.create()
  next.start()
  for (let i = 0; i < 10; i++) {
    next.resume()
    await next.installNow()
  }
  assert.equal(f.calls.length, 1)
  await f.advance(45 * HOUR)
  assert.equal(f.calls.length, 2)
  assert.equal(next.state().retryAt, 0)
  assert.equal(next.state().nextCheckAt, f.now + DAY)
})

for (const stage of ["checking", "downloading"]) {
  test(`an interruption while ${stage} is counted once across repeated restarts`, async (t) => {
    const pending = Promise.withResolvers()
    const f = fixture(t, {
      check: (_options, count) =>
        count === 1 && stage === "checking"
          ? pending.promise
          : release("0.2.229"),
      prepare: () => pending.promise,
    })
    const first = f.create()
    first.start()
    await f.advance(1000)
    assert.equal(f.stored.inProgress, true)
    assert.equal(!!f.stored.available, stage === "downloading")
    first.stop()
    f.jump(10000)
    const second = f.create()
    second.start()
    assert.equal(second.state().nextCheckAt, f.now + 15 * MINUTE - 10000)
    assert.equal(second.state().error, "aborted")
    assert.equal(f.stored.inProgress, false)
    assert.equal(f.stored.failures, 1)
    second.stop()
    pending.resolve(null)
    const third = f.create()
    third.start()
    assert.equal(f.stored.failures, 1)
    assert.equal(f.events.filter(event => event.notify).length, 0)
    await f.advance(15 * MINUTE - 10001)
    assert.equal(f.calls.length, 1)
    await f.advance(1)
    assert.equal(f.calls.length, 2)
    assert.equal(f.stored.failures, 0)
    assert.equal(f.events.filter(event => event.notify).length, 1)
    assert.equal(third.state().nextCheckAt, f.now + DAY)
  })
}

test("intentional disable during preparation remains disabled without recording an interruption", async (t) => {
  const deferred = Promise.withResolvers()
  const f = fixture(t, {
    check: () => release("0.2.229"),
    prepare: () => deferred.promise,
  })
  const first = f.create()
  first.start()
  await f.advance(1000)
  first.setEnabled(false)
  first.stop()
  const next = f.create()
  next.start()
  deferred.resolve()
  await f.advance(24 * HOUR)
  assert.equal(f.calls.length, 1)
  assert.equal(f.stored.failures, 0)
  assert.equal(next.state().error, "")
  assert.equal(next.state().enabled, false)
  assert.equal(next.state().available.version, "0.2.229")
})

test("checking remembers both automatic installation preferences across disable and relaunch", async (t) => {
  for (const autoInstall of [true, false]) {
    const modes = []
    const f = fixture(t, {
      initial: { enabled: false },
      check: () => release("0.2.229"),
      prepare: options => modes.push([options.enabled, options.explicit]),
    })
    const first = f.create()
    first.start()
    assert.equal(first.state().autoInstall, true)
    first.setEnabled(true)
    first.setAutoInstall(autoInstall)
    first.setEnabled(false)
    first.setAutoInstall(!autoInstall)
    assert.equal(f.stored.autoInstall, autoInstall)
    assert.equal(f.timers.size, 0)
    first.stop()
    const next = f.create()
    next.start()
    assert.equal(next.state().autoInstall, autoInstall)
    assert.equal(next.state().enabled, false)
    await next.checkNow()
    await next.installNow()
    assert.deepEqual(modes, [
      [false, false],
      [false, true],
    ])
    assert.equal(f.timers.size, 0)
    assert.equal(next.setEnabled(true).autoInstall, autoInstall)
    await f.advance(DAY)
    assert.deepEqual(modes[2], [autoInstall, false])
    assert.equal(next.state().nextCheckAt, f.now + DAY)
  }
})

test("turning off installation during metadata lookup keeps the check and notification", async (t) => {
  const lookup = Promise.withResolvers()
  const modes = []
  const f = fixture(t, {
    check: () => lookup.promise,
    prepare: options => modes.push(options.enabled),
  })
  const manager = f.create()
  manager.start()
  await f.advance(1000)
  assert.equal(manager.setAutoInstall(false).checking, true)
  assert.equal(f.calls[0].signal.aborted, false)
  lookup.resolve(release("0.2.229"))
  await flush()
  assert.deepEqual(modes, [false])
  assert.equal(f.events.filter(event => event.notify).length, 1)
  assert.equal(manager.state().nextCheckAt, f.now + DAY)
  manager.setAutoInstall(true)
  await f.advance(DAY)
  assert.deepEqual(modes, [false, true])
  assert.equal(f.events.filter(event => event.notify).length, 1)
})

test("cancelling an automatic download completes the metadata check exactly once", async (t) => {
  const late = Promise.withResolvers()
  const f = fixture(t, {
    check: () => release("0.2.229"),
    prepare: () => late.promise,
  })
  const manager = f.create()
  manager.start()
  await f.advance(1000)
  const stopped = manager.setAutoInstall(false)
  assert.equal(stopped.checking, false)
  assert.equal(stopped.enabled, true)
  assert.equal(f.calls[0].signal.aborted, true)
  assert.equal(f.stored.inProgress, false)
  assert.equal(stopped.nextCheckAt, f.now + DAY)
  assert.equal(stopped.available.version, "0.2.229")
  assert.equal(f.events.filter(event => event.notify).length, 1)
  late.reject(new Error("cancelled"))
  await f.advance(0)
  assert.deepEqual(manager.state(), stopped)
  assert.equal(f.calls.length, 1)
  manager.stop()
  const next = f.create()
  next.start()
  assert.deepEqual(next.state(), stopped)
})

test("preferences cannot cancel an explicit download or leak a failed save", async (t) => {
  const done = Promise.withResolvers()
  const f = fixture(t, {
    check: () => release("0.2.229"),
    prepare: () => done.promise,
  })
  const manager = f.create()
  manager.start()
  const install = manager.installNow()
  await flush()
  manager.setAutoInstall(false)
  manager.setEnabled(false)
  assert.equal(f.stored.inProgress, true)
  assert.equal(f.calls[0].signal.aborted, false)
  done.resolve()
  assert.equal((await install).checking, false)
  assert.equal(f.stored.inProgress, false)
  assert.equal(f.timers.size, 0)
  f.writeError = new Error("sensitive details")
  assert.throws(() => manager.setEnabled(true), /^Error: 无法保存更新设置$/)
  assert.equal(manager.state().enabled, false)
  assert.equal(f.timers.size, 0)
})

test("failed preference writes leave a running background operation and its settings intact", async (t) => {
  const done = Promise.withResolvers()
  const f = fixture(t, {
    check: () => release("0.2.229"),
    prepare: () => done.promise,
  })
  const manager = f.create()
  manager.start()
  await f.advance(1000)
  const before = manager.state()
  const count = f.events.length
  f.writeError = new Error("failure")
  assert.throws(() => manager.setAutoInstall(false), /无法保存更新设置/)
  assert.throws(() => manager.setEnabled(false), /无法保存更新设置/)
  assert.deepEqual(manager.state(), before)
  assert.equal(f.events.length, count)
  assert.equal(f.calls[0].signal.aborted, false)
  f.writeError = null
  done.resolve()
  await flush()
  assert.equal(f.stored.enabled, true)
  assert.equal(f.stored.autoInstall, true)
  assert.equal(f.events.filter(event => event.notify).length, 1)
})

test("replacing an offered version requires a fresh install decision even if automatic installs are on", async (t) => {
  for (const enabled of [true, false]) {
    const first = release("0.2.253")
    const replacement = release("0.2.254")
    const modes = []
    const f = fixture(t, {
      initial: { enabled, available: first },
      check: () => replacement,
      prepare: options =>
        modes.push([options.available.version, options.explicit, options.enabled]),
    })
    const manager = f.create()
    const result = await manager.installNow()
    assert.deepEqual(modes, [
      [replacement.version, false, false],
    ])
    assert.deepEqual(result.available, replacement)
    assert.deepEqual(f.stored.available, replacement)
    assert.equal(f.events.at(-1).notify, true)
    assert.equal(result.error, "")
    await manager.installNow()
    assert.deepEqual(modes[1], [replacement.version, true, enabled])
  }
})

test("an install joining a pending check still targets the version visible before that check", async (t) => {
  const lookup = Promise.withResolvers()
  const modes = []
  const f = fixture(t, {
    initial: {
      available: release("0.2.253"),
    },
    check: () => lookup.promise,
    prepare: options => modes.push([options.explicit, options.enabled]),
  })
  const manager = f.create()
  const checking = manager.checkNow()
  assert.equal(manager.installNow(), checking)
  lookup.resolve(release("0.2.254"))
  assert.equal((await checking).available.version, "0.2.254")
  assert.deepEqual(modes, [
    [false, false],
  ])
  assert.equal(f.calls.length, 1)
})

test("a stale click cannot promote an automatic lookup to an explicit installation", async (t) => {
  const lookup = Promise.withResolvers()
  const current = release("0.2.254")
  const f = fixture(t, {
    initial: { available: current, autoInstall: false },
    check: () => lookup.promise,
    prepare: () => assert.fail("stale click must not install"),
  })
  const manager = f.create()
  manager.start()
  await f.advance(1000)
  const stale = manager.installNow("0.2.253")
  manager.setEnabled(false)
  assert(f.calls[0].signal.aborted)
  assert.equal((await stale).checking, false)
  lookup.resolve(current)
  await flush()
  assert.equal(manager.state().enabled, false)
  assert.equal(f.timers.size, 0)
})

test("an unseen offer survives a failed acknowledgement without repeated announcements while running", async (t) => {
  const available = release("0.2.254")
  const f = fixture(t, {
    initial: { autoInstall: false },
    check: () => available,
    prepare: () => ({ offer: true }),
  })
  const first = f.create()
  first.start()
  await f.advance(1000)
  assert.equal(first.state().pendingOffer, true)
  assert.equal(f.stored.notifiedVersion, "")
  f.writeError = new Error("storage")
  first.confirmOffer(available.version)
  assert.equal(first.state().pendingOffer, true)
  f.writeError = null
  await f.advance(DAY)
  assert.equal(f.events.filter(event => event.notify).length, 1)
  first.stop()
  const second = f.create()
  second.start()
  assert.equal(second.state().pendingOffer, true)
  second.confirmOffer(available.version)
  assert.equal(f.stored.notifiedVersion, available.version)
  second.stop()
  const third = f.create()
  third.start()
  assert(!third.state().pendingOffer)
  await f.advance(DAY)
  assert.equal(f.events.filter(event => event.notify).length, 1)
})

test("a successful update that started before the last schedule write counts as a completed check", (t) => {
  const f = fixture(t, {
    initial: {
      available: release("0.2.229"),
      lastAttemptAt: baseTime - MINUTE,
      inProgress: true,
    },
  })
  const manager = f.create("0.2.229")
  manager.start()
  assert.equal(manager.state().error, "")
  assert.equal(manager.state().nextCheckAt, baseTime - MINUTE + DAY)
  assert.equal(manager.state().available, null)
})

test("explicit installation joins a pending manual check with scheduling off", async (t) => {
  const result = Promise.withResolvers()
  const installs = []
  const f = fixture(t, {
    initial: { enabled: false },
    check: () => result.promise,
    prepare: options => installs.push([options.explicit, options.enabled]),
  })
  const manager = f.create()
  manager.start()
  const checking = manager.checkNow()
  const installing = manager.installNow()
  result.resolve(release("0.2.229"))
  await Promise.all([checking, installing])
  assert.equal(f.calls.length, 1)
  assert.deepEqual(installs, [
    [true, false],
  ])
  assert.equal(f.timers.size, 0)
})

test("failures back off by 15 minutes, one hour, four hours and then a day until a success resets it", async (t) => {
  const f = fixture(t, {
    check: (_input, count) => {
      if (count !== 5)
        throw Object.assign(new Error("private fixture details"), { code: "network" })
      return null
    },
  })
  const manager = f.create()
  assert.equal((await manager.checkNow()).error, "network")
  manager.start()
  for (const delay of [15 * MINUTE, HOUR, 4 * HOUR, DAY]) {
    assert.equal(manager.state().nextCheckAt, f.now + delay)
    assert.equal(manager.state().lastCheckedAt, 0)
    await f.advance(delay)
  }
  assert.equal(manager.state().error, "")
  assert.equal(manager.state().lastCheckedAt, f.now)
  assert.equal(f.stored.failures, 0)
  await f.advance(DAY)
  assert.equal(manager.state().error, "network")
  assert.equal(manager.state().lastCheckedAt, f.now - DAY)
  assert.equal(manager.state().nextCheckAt, f.now + 15 * MINUTE)
  assert(!JSON.stringify(f.events).includes("private fixture details"))
})

test("retry limits persist across restart, block manual checks and delay the timer", async (t) => {
  const retryAt = baseTime + 2 * HOUR
  const f = fixture(t, {
    check: (_input, count) => {
      if (count === 1)
        throw Object.assign(new Error("retry"), { code: "rate-limit", retryAt })
      return release("0.2.229")
    },
  })
  const first = f.create()
  const limited = await first.checkNow()
  assert.equal(limited.retryAt, retryAt)
  assert.equal(limited.nextCheckAt, retryAt)
  first.stop()
  const manager = f.create()
  manager.start()
  assert.equal((await manager.checkNow()).retryAt, retryAt)
  await f.advance(2 * HOUR - 1)
  assert.equal(f.calls.length, 1)
  await f.advance(1)
  assert.equal(f.calls.length, 2)
  assert.equal(manager.state().retryAt, 0)
  assert.equal(manager.state().error, "")
})

test("disabling cancels a pure automatic request and a late completion cannot replace a manual result", async (t) => {
  const inFlight = Promise.withResolvers()
  const f = fixture(t, {
    check: (_input, count) => (count === 1
      ? inFlight.promise
      : release("0.2.231")),
  })
  const manager = f.create()
  manager.start()
  await f.advance(1000)
  const disabled = manager.setEnabled(false)
  assert.equal(f.calls[0].signal.aborted, true)
  assert.equal(disabled.checking, false)
  assert.equal(disabled.nextCheckAt, 0)
  assert.equal(f.stored.enabled, false)

  const manual = await manager.checkNow()
  assert.equal(manual.available.version, "0.2.231")
  assert.equal(manual.enabled, false)
  assert.equal(manual.nextCheckAt, 0)
  inFlight.resolve(release("0.2.240"))
  await flush()
  assert.deepEqual(manager.state(), manual)
  assert.equal(f.events.filter(event => event.notify).length, 1)
  await f.advance(2 * DAY)
  assert.equal(f.calls.length, 2)
})

test("explicit manual intent joins an automatic check and remains valid when automatic checks stop", async (t) => {
  const inFlight = Promise.withResolvers()
  const f = fixture(t, {
    check: () => inFlight.promise,
  })
  const manager = f.create()
  manager.start()
  await f.advance(1000)
  const manual = manager.checkNow()
  assert.equal(manager.checkNow(), manual)
  const disabled = manager.setEnabled(false)
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.checking, true)
  assert.equal(f.calls[0].signal.aborted, false)
  assert.equal(f.calls.length, 1)
  inFlight.resolve(release("0.2.229"))
  assert.equal((await manual).available.version, "0.2.229")
  assert.equal(f.timers.size, 0)
})

test("a disabled preference stays disabled after restart and re-enabling restores overdue scheduling", async (t) => {
  const f = fixture(t, {
    initial: { enabled: false },
  })
  const first = f.create()
  first.start()
  await first.checkNow()
  first.stop()
  f.jump(2 * DAY)

  const next = f.create()
  next.start()
  next.resume()
  await f.advance(1000)
  assert.equal(next.state().enabled, false)
  assert.equal(f.calls.length, 1)
  assert.equal(f.timers.size, 0)
  next.setEnabled(true)
  await f.advance(0)
  assert.equal(f.calls.length, 2)
  assert.equal(f.stored.enabled, true)
  assert.equal(next.state().nextCheckAt, f.now + DAY)
})

test("version notifications are idempotent on restart and installing a release clears its cache", async (t) => {
  const f = fixture(t, {
    check: (_input, count) => release(count === 3
      ? "0.2.229"
      : "0.2.230"),
  })
  const first = f.create()
  const result = await first.checkNow()
  result.available.url = "https://untrusted.invalid"
  assert.equal(first.state().available.version, "0.2.230")
  assert.equal(first.state().pendingOffer, true)
  assert.equal(f.stored.notifiedVersion, "")
  first.confirmOffer(result.available.version)
  assert.equal(f.stored.notifiedVersion, "0.2.230")
  first.stop()
  const next = f.create()
  assert.equal(next.state().available.url, release("0.2.230").url)
  await next.checkNow()
  await next.checkNow()
  assert.equal(f.events.filter(event => event.notify).length, 1)
  next.stop()

  const upgraded = f.create("0.2.230")
  assert.equal(upgraded.state().available, null)
  upgraded.start()
  assert.equal(f.stored.available, null)
  assert.equal(f.stored.notifiedVersion, "")
})

test("a new release is announced only after saving it, and acknowledged after display", async (t) => {
  const available = release("0.2.229")
  const f = fixture(t, {
    check: () => available,
  })
  const manager = f.create()
  f.writeError = new Error("fixture write failure")
  assert.deepEqual((await manager.checkNow()).available, available)
  assert.equal(
    f.events.some(event => event.notify),
    false,
  )

  f.writeError = null
  await manager.checkNow()
  await manager.checkNow()
  assert.equal(f.stored.notifiedVersion, "")
  manager.confirmOffer(available.version)
  assert.equal(f.stored.notifiedVersion, available.version)
  assert.equal(f.events.filter(event => event.notify).length, 1)
})

test("cached and freshly checked metadata only retains a higher release with an exact repository tag URL", async (t) => {
  for (const invalid of [
    {
      ...release("0.2.229"),
      url: "https://untrusted.invalid/releases/tag/v0.2.229",
    },
    {
      ...release("0.2.229"),
      url: `${RELEASES_URL}/tag/v0.2.228`,
    },
    {
      ...release("0.2.229"),
      url: `${RELEASES_URL}/tag/v0.2.229?target=other`,
    },
    {
      ...release("0.2.229"),
      publishedAt: "unexpected",
    },
    release("0.2.229-preview"),
    release("0.2.228"),
  ]) {
    const f = fixture(t, {
      initial: { available: invalid },
      check: () => invalid,
    })
    const manager = f.create()
    assert.equal(manager.state().available, null)
    const checked = await manager.checkNow()
    assert.equal(checked.error, "response")
    assert.equal(checked.available, null)
    assert.equal(
      f.events.some(event => event.notify),
      false,
    )
  }
})

test("a failed check retains a known update and emits only a safe error code", async (t) => {
  const token = "fixture-private-token"
  const f = fixture(t, {
    initial: {
      error: token,
      enabled: false,
      available: release("0.2.229"),
      lastCheckedAt: baseTime - HOUR,
    },
    check: () => {
      throw Object.assign(new Error(token), { code: token })
    },
  })
  const manager = f.create()
  assert.equal(manager.state().error, "")
  assert.equal(manager.state().enabled, false)
  const result = await manager.checkNow()
  assert.equal(result.error, "network")
  assert.equal(result.lastCheckedAt, baseTime - HOUR)
  assert.deepEqual(result.available, release("0.2.229"))
  assert(!JSON.stringify(f.events).includes(token))
  assert(!JSON.stringify(f.stored).includes(token))
})

test("stop cancels a manual check, settles its caller and leaves no scheduled callbacks", async (t) => {
  const inFlight = Promise.withResolvers()
  const f = fixture(t, {
    check: () => inFlight.promise,
  })
  const manager = f.create()
  manager.start()
  const request = manager.checkNow()
  manager.stop()
  assert.equal(f.calls[0].signal.aborted, true)
  assert.equal((await request).checking, false)
  assert.equal(f.timers.size, 0)
  inFlight.resolve(release("0.2.230"))
  await flush()
  assert.equal(manager.state().available, null)
  assert.equal(manager.state().nextCheckAt, 0)
  assert.equal((await manager.checkNow()).checking, false)
  assert.equal(f.calls.length, 1)
  assert.equal(
    f.events.some(event => event.notify),
    false,
  )
})
