const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createServer } = require("../server.cjs")

test("a rejected classroom handshake clears its cached token without expiring the account", () => {
  const p = new Platform()
  p.profile = { id: "7" }
  p.lesson = { id: "42", events: [] }
  p.checkins = new Map([
    [
      "42",
      { token: "stale" },
    ],
  ])
  p.handle({ op: "hello", status: false })
  assert.equal(p.profile.id, "7")
  assert.equal(p.checkins.has("42"), false)
})
test("plain unauthorized from a classroom does not discard a still-valid account", async () => {
  for (const json of [false, true]) {
    const p = new Platform({
      fetcher: async url =>
        url.includes("user_info")
          ? Response.json({
              data: {
                user_profile: { id: 7, name: "测试" },
              },
            })
          : json
            ? Response.json({ code: 401, msg: "unauthorized" })
            : new Response("Unauthorized", { status: 401 }),
    })
    p.origin = "https://changjiang.yuketang.cn"
    p.profile = { id: "7" }
    p.cookies.set("sessionid", "fixture")
    await assert.rejects(p.request("/api/classroom"), e => e.code === 403)
    assert.equal(p.profile.id, "7")
  }
})
test("only confirmed identity rejection invalidates a session, including non-JSON responses", async () => {
  const p = new Platform({
    fetcher: async () => new Response("Unauthorized", { status: 401 }),
  })
  p.origin = "https://changjiang.yuketang.cn"
  p.profile = { id: "7" }
  p.cookies.set("sessionid", "fixture")
  await assert.rejects(p.request("/api/classroom"), e => e.code === 401)
  assert.equal(p.profile, null)
})
test("temporary validation failures preserve the login instead of declaring expiration", async () => {
  const p = new Platform({
    fetcher: async (url) => {
      if (url.includes("user_info"))
        throw new Error("network")
      return new Response("Unauthorized", { status: 401 })
    },
  })
  p.origin = "https://changjiang.yuketang.cn"
  p.profile = { id: "7" }
  p.cookies.set("sessionid", "fixture")
  await assert.rejects(p.request("/api/classroom"), e => e.code !== 401)
  assert.equal(p.profile.id, "7")
})
test("a temporary startup failure can recover using the existing cookie without another QR login", async (t) => {
  let offline = true
  const p = new Platform({
    fetcher: async () => {
      if (offline)
        throw new Error("offline")
      return Response.json({
        data: {
          user_profile: { id: 7, name: "测试" },
        },
      })
    },
  })
  let stored = 0
  const app = createServer({
    port: 0,
    platform: p,
    savedSession: {
      cookie: "sessionid=fixture",
      profile: { id: "7" },
    },
    onSession: () => stored++,
  })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  assert.equal(boot.sessionRestore.pending, true)
  assert.equal(boot.profile, null)
  assert.equal(stored, 0)
  offline = false
  const response = await fetch(`${origin}/api/session/check`, {
    method: "POST",
    headers: { "X-Local-Token": boot.token, "Content-Type": "application/json" },
    body: "{}",
  })
  assert.equal(response.status, 200)
  assert.equal(app.state().profile.id, "7")
  assert.equal(app.state().sessionRestore.pending, false)
  assert(stored > 0)
})
