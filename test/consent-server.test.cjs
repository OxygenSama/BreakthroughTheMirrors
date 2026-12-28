const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createServer } = require("../server.cjs")

const savedSession = {
  profile: { id: "7" },
  cookie: "sessionid=local",
}
function profile() {
  return Response.json({
    data: {
      user_profile: { id: 7, name: "同学" },
    },
  })
}
async function open(t, options) {
  const local = createServer({ port: 0, ...options })
  const origin = await local.start()
  const close = () =>
    new Promise((resolve) => {
      if (!local.server.listening)
        return resolve()
      local.server.close(resolve)
      local.server.closeAllConnections()
    })
  t.after(close)
  const read = (route, init) => fetch(origin + route, init)
  const bootstrap = () => read("/api/bootstrap").then(r => r.json())
  return { local, read, bootstrap, close }
}

test("before consent only static files are served, and exit leaves the stored session and jobs untouched", async (t) => {
  const calls = []
  const platform = new Platform({
    fetcher: async () => {
      calls.push("network")
      return profile()
    },
  })
  const { local, read, close } = await open(t, {
    deferActivation: true,
    platform,
    savedSession,
    onSession: () => calls.push("session"),
    onHomeworkJobs: () => calls.push("jobs"),
    onHomeworkDiscovery: () => calls.push("discovery"),
    getOfficialCookie: () => calls.push("official"),
    speech: {
      isReady() {
        calls.push("speech")
        return false
      },
    },
  })
  const { epoch } = platform
  for (const route of ["/", "/notice.js", "/license.txt"]) {
    const response = await read(route)
    assert.equal(response.status, 200)
    assert((await response.text()).trim())
  }
  for (const [route, method] of [
    ["bootstrap", "GET"],
    ["events", "GET"],
    ["state", "GET"],
    ["login/qr", "POST"],
    ["logout", "POST"],
    ["ai/chat", "POST"],
  ]) {
    const response = await read(`/api/${route}`, { method })
    assert.equal(response.status, 403)
    const data = await response.json()
    assert.match(data.error, /同意/)
    assert(!Object.hasOwn(data, "token"))
  }
  assert.equal(local.state().profile, null)
  assert.equal(local.canRestart(), false)
  assert.equal(platform.cookies.size, 0)
  assert.equal(platform.recoverSession, undefined)
  await close()
  local.activate()
  assert.equal(platform.epoch, epoch)
  assert.deepEqual(calls, [])
})

test(
  "activation enables the API immediately and restores a saved session just once",
  { timeout: 10000 },
  async (t) => {
    const requested = Promise.withResolvers()
    const release = Promise.withResolvers()
    let checks = 0
    const platform = new Platform({
      fetcher: async () => {
        checks++
        requested.resolve()
        await release.promise
        return profile()
      },
    })
    t.after(() => release.resolve())
    const { local, bootstrap } = await open(t, { deferActivation: true, platform, savedSession })
    assert.equal(checks, 0)
    assert.equal(local.activate(), undefined)
    local.activate()
    await requested.promise
    const pending = await bootstrap()
    assert.equal(pending.sessionRestore.pending, true)
    assert.equal(pending.profile, null)
    assert.equal(typeof pending.token, "string")
    assert.equal(platform.cookie(), savedSession.cookie)
    release.resolve()
    await platform.sessionCheck.promise
    local.activate()
    const restored = await bootstrap()
    assert.equal(restored.token, pending.token)
    assert.equal(restored.sessionRestore.pending, false)
    assert.equal(restored.profile.id, "7")
    assert.equal(checks, 1)
    assert.equal(platform.listenerCount("session"), 1)
  },
)

test("activation without a saved session allows login without starting external requests", async (t) => {
  let checks = 0
  const platform = new Platform({
    fetcher: async () => {
      checks++
      return profile()
    },
  })
  const { local, bootstrap } = await open(t, { deferActivation: true, platform })
  local.activate()
  const boot = await bootstrap()
  assert.equal(boot.sessionRestore.pending, false)
  assert.equal(boot.profile, null)
  assert.equal(typeof boot.token, "string")
  assert.equal(checks, 0)
})

test("ordinary startup still verifies the session before serving the first snapshot", async (t) => {
  let checks = 0
  const platform = new Platform({
    fetcher: async () => {
      checks++
      return profile()
    },
  })
  const { local, bootstrap } = await open(t, { platform, savedSession })
  assert.equal(checks, 1)
  local.activate()
  const boot = await bootstrap()
  assert.equal(boot.profile.id, "7")
  assert.equal(boot.sessionRestore.pending, false)
  assert.equal(checks, 1)
})
