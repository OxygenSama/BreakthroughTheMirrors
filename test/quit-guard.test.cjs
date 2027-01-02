"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const { setImmediate: tick } = require("node:timers/promises")
const { createQuitGuard } = require("../electron/quit-guard.cjs")
const { createRestart } = require("../electron/restart.cjs")

function fixture({ save, confirm = () => false, flush, timeoutMs } = {}) {
  const events = []
  const window = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      isCrashed: () => false,
      executeJavaScript(script) {
        events.push(script.includes("pojingPrepareRestart")
          ? "restart-save"
          : "quit-save")
        return save()
      },
    },
  }
  const event = {
    preventDefault: () => events.push("blocked"),
  }
  const guard = createQuitGuard({
    getWindow: () => window,
    flush,
    timeoutMs,
    quit() {
      events.push("quit")
      if (guard.beforeQuit(event))
        events.push("stop-service")
    },
    confirmDiscard(target, result) {
      assert.equal(target, window)
      events.push("confirm")
      return confirm(result)
    },
  })
  const restart = createRestart({
    app: {
      relaunch: () => events.push("relaunch"),
    },
    args: [],
    onError: assert.fail,
    getWindow: () => window,
    flush: () => events.push("flush-settings"),
    canRestart: () => !guard.busy(),
    quit: guard.finish,
    timeoutMs,
  })
  return {
    events,
    guard,
    window,
    restart,
    close: () => guard.beforeQuit(event),
  }
}

test("two window/tray exits share a write, keeping the local service up until the save completes", async () => {
  const pending = Promise.withResolvers()
  const f = fixture({
    save: () => pending.promise,
  })
  assert.equal(f.close(), false)
  assert.equal(f.close(), false)
  assert.equal((await f.restart()).error, "busy")
  assert.deepEqual(f.events, ["blocked", "quit-save", "blocked"])
  pending.resolve(true)
  await tick()
  f.guard.finish()
  assert.deepEqual(f.events, [
    "blocked",
    "quit-save",
    "blocked",
    "quit",
    "stop-service",
  ])
})

test("a failed or unacknowledged save asks once, and returning lets the next exit retry", async () => {
  for (const fail of [
    () => false,
    () => undefined,
    () => "ok",
    () => {
      throw new Error("read failed")
    },
    () => Promise.reject(new Error("failed")),
  ]) {
    const prompt = Promise.withResolvers()
    let attempt = 0
    const f = fixture({
      save: () => (++attempt === 1
        ? fail()
        : true),
      confirm: () => prompt.promise,
    })
    f.close()
    await tick()
    f.close()
    assert.deepEqual(f.events, [
      "blocked",
      "quit-save",
      "confirm",
      "blocked",
    ])
    prompt.resolve(false)
    await tick()
    assert.equal(f.guard.busy(), false)
    f.close()
    await tick()
    assert.deepEqual(f.events.slice(4), [
      "blocked",
      "quit-save",
      "quit",
      "stop-service",
    ])
  }
})

test("an unsaved local record keeps the service open even after a successful draft save", async () => {
  for (const failure of [
    () => false,
    () => { throw new Error("file is locked") },
    async () => { throw new Error("write failed") },
  ]) {
    let locked = true
    const prompts = []
    const f = fixture({
      save: () => true,
      flush: () => locked
        ? failure()
        : true,
      confirm(result) {
        prompts.push(result)
        return false
      },
    })
    f.close()
    await tick()
    assert.deepEqual(prompts, [
      { rendererSaved: true, recordsSaved: false },
    ])
    assert.ok(!f.events.includes("quit"))
    locked = false
    f.close()
    await tick()
    assert.deepEqual(f.events.slice(-2), ["quit", "stop-service"])
    assert.equal(prompts.length, 1)
  }
})

test("explicit discard permits exiting, but a broken confirmation leaves the app open", async () => {
  for (const accept of [true, false]) {
    const f = fixture({
      save: () => false,
      confirm() {
        if (!accept)
          throw new Error("no dialog")
        return true
      },
    })
    f.close()
    await tick()
    assert.deepEqual(f.events, [
      "blocked",
      "quit-save",
      "confirm",
      ...(accept
        ? ["quit", "stop-service"]
        : []),
    ])
  }
})

test(
  "unresponsive saves time out and a late reply cannot close or restart the app",
  { timeout: 3000 },
  async () => {
    const pending = Promise.withResolvers()
    const asked = Promise.withResolvers()
    const f = fixture({
      save: () => pending.promise,
      timeoutMs: 10,
      confirm: () => {
        asked.resolve()
        return false
      },
    })
    assert.equal((await f.restart()).error, "busy")
    f.close()
    await asked.promise
    pending.resolve(true)
    await tick()
    assert.equal(f.guard.busy(), false)
    assert.deepEqual(f.events, [
      "restart-save",
      "blocked",
      "quit-save",
      "confirm",
    ])
  },
)

test("startup, a destroyed renderer or a crash cannot trap the process in an exit loop", () => {
  for (const state of [
    "no-window",
    "destroyed",
    "detached",
    "crashed",
  ]) {
    const f = fixture({ save: assert.fail })
    if (state === "no-window") {
      const guard = createQuitGuard({
        getWindow: () => null,
        quit: assert.fail,
      })
      assert.equal(guard.beforeQuit({ preventDefault: assert.fail }), true)
      continue
    }
    if (state === "destroyed")
      f.window.isDestroyed = () => true
    if (state === "detached")
      f.window.webContents.isDestroyed = () => true
    if (state === "crashed")
      f.window.webContents.isCrashed = () => true
    assert.equal(f.close(), true)
    assert.deepEqual(f.events, [])
  }
})

test("a verified restart writes once and requires explicit renderer acknowledgement", async () => {
  let result
  const f = fixture({
    save: () => result,
  })
  assert.equal((await f.restart()).error, "busy")
  result = true
  assert.equal((await f.restart({ forUpdate: true })).error, "")
  assert.deepEqual(f.events, [
    "restart-save",
    "restart-save",
    "flush-settings",
    "relaunch",
    "quit",
    "stop-service",
  ])
})
