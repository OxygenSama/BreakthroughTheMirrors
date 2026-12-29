const assert = require("node:assert/strict")
const test = require("node:test")
const { setImmediate: flush } = require("node:timers/promises")
const { createSpeechDeployment } = require("../lib/speech-deployment.cjs")
const { createServer } = require("../server.cjs")

function speechUI(api) {
  const nodes = new Map()
  const reports = []
  function $(id) {
    if (!nodes.has(id)) {
      nodes.set(id, {
        classList: {
          contains: () => false,
        },
        addEventListener() {},
        removeAttribute() {},
        querySelector: selector => $(`${id} ${selector}`),
      })
    }
    return nodes.get(id)
  }
  const context = {
    document: { querySelector: $ },
    clearInterval() {},
    pojingDesktop: {
      reportError: (...args) => reports.push(args),
    },
  }
  require("node:vm").runInNewContext(
    require("node:fs").readFileSync(require.resolve("../public/speech-deployment.js"), "utf8"),
    context,
  )
  const ui = context.pojingSpeechUI.create({
    api,
    toast() {},
    showAnimated() {},
    dismissAnimated() {},
  })
  return { reports, $, ...ui }
}
test("speech notifications ignore prior and stale failures and recover after deployment", () => {
  const f = speechUI()
  const status = (revision, phase) => ({
    revision,
    phase,
    available: true,
    ready: phase === "ready",
    message: "private details",
  })
  f.sync(status(1, "error"))
  f.sync(status(1, "error"))
  f.sync(status(3, "deploying"))
  f.sync(status(2, "error"))
  assert.deepEqual(f.reports, [])
  f.sync(status(4, "error"))
  f.sync(status(4, "error"))
  f.sync(status(5, "deploying"))
  f.sync(status(6, "ready"))
  f.sync(status(7, "idle"))
  f.sync(status(8, "prompt"))
  f.sync(status(9, "idle"))
  assert.deepEqual(f.reports, [
    ["speech", true],
    ["speech", false],
  ])
})
test("speech request errors notify without replaying private details or a user cancellation", async () => {
  let failure = Object.assign(new Error("cancelled"), { name: "AbortError" })
  const f = speechUI(async () => {
    if (failure)
      throw failure
    return { revision: 2, phase: "ready", ready: true }
  })
  f.sync({
    revision: 1,
    phase: "prompt",
    available: true,
    required: true,
  })
  await f.$("#speech-later").onclick()
  assert.deepEqual(f.reports, [])
  failure = new Error("private response")
  await f.$("#speech-deploy").onclick()
  await assert.rejects(f.refresh(), /private response/)
  failure = null
  await f.refresh()
  assert.deepEqual(f.reports, [
    ["speech", true],
    ["speech", false],
  ])
})

function fixture(t, { ready = false, fail = false } = {}) {
  let now = 20000
  let started = 0
  const states = []
  const download = Promise.withResolvers()
  const engine = {
    isReady: () => ready,
    async prepare(notify) {
      started++
      notify("正在下载听力模型", { done: 7, total: 25 })
      if (fail && started === 1)
        throw new Error("听力模型校验失败")
      await download.promise
      ready = true
    },
  }
  const speech = createSpeechDeployment({
    engine,
    now: () => now,
    emit: s => states.push(s),
  })
  t.after(() => speech.close())
  return {
    speech,
    engine,
    states,
    download,
    advance: (ms) => {
      now += ms
      speech.tick()
    },
    get started() {
      return started
    },
  }
}
test("the first listening job starts a shared twenty second decision with no early download", async (t) => {
  const f = fixture(t)
  const first = f.speech.prepare()
  assert.equal(f.speech.status().phase, "prompt")
  assert.equal(f.speech.status().autoAt, 40000)
  f.advance(18000)
  const second = f.speech.prepare()
  f.advance(1999)
  await flush()
  assert.equal(f.started, 0)
  f.advance(1)
  await flush()
  assert.equal(f.started, 1)
  assert.deepEqual(f.speech.status().progress, { done: 7, total: 25 })
  f.speech.deploy()
  assert.equal(f.started, 1)
  f.download.resolve()
  await Promise.all([first, second])
  assert(f.speech.status().ready)
  assert.equal(f.speech.status().autoAt, null)
  assert.equal(f.states.filter(s => s.phase === "prompt").length, 1)
  await f.speech.prepare()
  assert.equal(f.started, 1)
})
test("declining, switching accounts or closing before timeout avoids downloads", async (t) => {
  for (const reason of ["skip", "account", "close"]) {
    const f = fixture(t)
    let valid = true
    const pending = f.speech.prepare(
      () => {},
      () => {
        if (!valid)
          throw new Error("已切换账号")
      },
    )
    if (reason === "skip")
      f.speech.skip()
    if (reason === "account")
      valid = false
    if (reason === "close")
      f.speech.close()
    f.advance(20001)
    await assert.rejects(pending, /取消|切换|停止/)
    assert.equal(f.started, 0)
  }
})
test("an installation failure is visible and waits for explicit retry or dismissal", async (t) => {
  const f = fixture(t, { fail: true })
  const pending = f.speech.prepare()
  f.speech.deploy()
  await flush()
  assert.equal(f.speech.status().phase, "error")
  assert.match(f.speech.status().message, /校验失败/)
  f.advance(60000)
  assert.equal(f.started, 1)
  f.speech.deploy()
  f.download.resolve()
  await pending
  assert.equal(f.started, 2)
  assert(f.speech.status().ready)
})
test("already deployed files never generate a confirmation or download", async (t) => {
  const f = fixture(t, { ready: true })
  await f.speech.prepare()
  f.speech.deploy()
  assert.equal(f.started, 0)
  assert.equal(f.states.length, 0)
  assert(f.speech.status().ready)
})
test("manual deployment through the local API works before login and ignores stale responses", async (t) => {
  const f = fixture(t)
  const app = createServer({ port: 0, speech: f.engine })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const url = `${origin}/api/speech-deployment`
  const headers = { "X-Local-Token": boot.token, "Content-Type": "application/json" }
  assert.equal(
    (
      await fetch(url, {
        method: "POST",
        body: JSON.stringify({ action: "deploy" }),
      })
    ).status,
    403,
  )
  const get = () => fetch(url, { headers }).then(r => r.json())
  const action = (type, revision) =>
    fetch(url, {
      headers,
      method: "POST",
      body: JSON.stringify({ action: type, revision }),
    }).then(r => r.json())
  assert.equal((await get()).phase, "idle")
  assert.equal((await action("deploy", 0)).phase, "deploying")
  assert.equal((await action("skip", 0)).phase, "deploying")
  assert.equal(f.started, 1)
  f.download.resolve()
  await flush()
  assert.equal((await get()).phase, "ready")
  assert.equal((await action("deploy")).phase, "ready")
  assert.equal(f.started, 1)
})
