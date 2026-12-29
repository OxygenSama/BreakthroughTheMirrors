const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { recoverFromOfficial } = require("../lib/session-recovery.cjs")
const { createServer } = require("../server.cjs")

function fixture(id = 7) {
  const p = new Platform({
    fetcher: async (_url, options) =>
      options.headers.Cookie?.includes("browser")
        ? Response.json({
            data: {
              user_profile: { id, name: "本地测试" },
            },
          })
        : new Response("Unauthorized", { status: 401 }),
  })
  p.cookies.set("sessionid", "old")
  p.profile = { id: "7" }
  return p
}
test("a valid same-account official browser session can replace an expired app session", async () => {
  const p = fixture()
  await assert.rejects(p.checkSession(), e => e.code === 401)
  assert.equal(
    await recoverFromOfficial({
      platform: p,
      owner: "7",
      epoch: p.epoch,
      getCookie: async () => "sessionid=browser",
    }),
    true,
  )
  assert.equal(p.profile.id, "7")
  assert.equal(p.cookies.get("sessionid"), "browser")
  assert.equal(p.epoch, 1)
})
test("a different official browser account is never imported into the application", async () => {
  const p = fixture(8)
  p.profile = null
  let saved = 0
  p.on("session", () => saved++)
  assert.equal(
    await recoverFromOfficial({
      platform: p,
      owner: "7",
      epoch: p.epoch,
      getCookie: async () => "sessionid=browser",
    }),
    false,
  )
  assert.equal(p.profile, null)
  assert.equal(p.cookies.get("sessionid"), "old")
  assert.equal(saved, 0)
})
test("explicit logout during recovery cannot be undone by the late profile response", async () => {
  let release
  const p = new Platform({
    fetcher: () => new Promise(resolve => (release = resolve)),
  })
  p.cookies.set("sessionid", "old")
  const pending = recoverFromOfficial({
    platform: p,
    owner: "7",
    epoch: p.epoch,
    getCookie: async () => "sessionid=browser",
  })
  await new Promise(resolve => setImmediate(resolve))
  p.logout()
  release(
    Response.json({
      data: {
        user_profile: { id: 7, name: "本地测试" },
      },
    }),
  )
  assert.equal(await pending, false)
  assert.equal(p.profile, null)
  assert.equal(p.cookie(), "")
})
test("missing, unchanged or inaccessible browser credentials do not trigger fake recovery", async () => {
  for (const getCookie of [
    async () => "",
    async () => "sessionid=old",
    async () => {
      throw new Error("not ready")
    },
  ]) {
    const p = fixture()
    let reads = 0
    p.fetcher = async () => {
      reads++
      throw new Error("must not fetch")
    }
    assert.equal(
      await recoverFromOfficial({
        platform: p,
        owner: "7",
        epoch: p.epoch,
        getCookie,
      }),
      false,
    )
    assert.equal(reads, 0)
  }
})
test("HTTP maintenance persists verified recovery and explicit logout disables further automatic recovery", async (t) => {
  const p = fixture()
  const saved = []
  let browserReads = 0
  const app = createServer({
    port: 0,
    platform: p,
    onSession: v => saved.push(v),
    getOfficialCookie: async () => {
      browserReads++
      return "sessionid=browser"
    },
  })
  const url = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await (await fetch(`${url}/api/bootstrap`)).json()
  const post = route =>
    fetch(`${url}/api${route}`, {
      method: "POST",
      headers: { "X-Local-Token": boot.token, "Content-Type": "application/json" },
      body: "{}",
    })
  const response = await post("/session/check")
  assert.equal(response.status, 200)
  assert.equal((await response.json()).recoveredFromOfficial, true)
  assert(saved.some(s => s?.cookie === "sessionid=browser"))
  await post("/logout")
  assert.equal((await post("/session/check")).status, 401)
  assert.equal(browserReads, 1)
  assert.equal(p.profile, null)
})
test("startup restoration can validate an existing official session before the window exists", async (t) => {
  const p = fixture()
  p.profile = null
  const app = createServer({
    port: 0,
    platform: p,
    savedSession: {
      cookie: "sessionid=old",
      origin: p.origin,
      profile: { id: "7" },
    },
    getOfficialCookie: async () => "sessionid=browser",
  })
  await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  assert.equal(app.state().profile.id, "7")
  assert.equal(app.state().sessionRestore.pending, false)
})
