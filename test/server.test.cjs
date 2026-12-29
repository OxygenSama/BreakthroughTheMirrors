const assert = require("node:assert/strict")
const test = require("node:test")
const { createServer } = require("../server.cjs")

test("local server rejects invalid tokens, cross-origin access and non-public paths", async (t) => {
  const app = createServer({ port: 0 })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const post = async (url, data, token = boot.token) => {
    const r = await fetch(`${origin}/api${url}`, {
      method: "POST",
      headers: { "X-Local-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
    return { status: r.status, body: await r.json() }
  }
  assert.equal((await post("/login/cancel", {}, "wrong")).status, 403)
  assert.equal(
    (
      await fetch(`${origin}/api/bootstrap`, {
        headers: { Origin: "https://evil.example" },
      })
    ).status,
    403,
  )
  const forgedHost = await new Promise((resolve, reject) =>
    require("node:http")
      .get(
        `${origin}/api/bootstrap`,
        {
          headers: { Host: "evil.example" },
        },
        (r) => {
          r.resume()
          resolve(r.statusCode)
        },
      )
      .on("error", reject),
  )
  assert.equal(forgedHost, 403)
  assert.equal((await fetch(`${origin}/../server.cjs`)).status, 404)
  assert.equal((await post("/local", { schedule: [] })).status, 404)
  assert.equal((await post("/login/cancel", {})).status, 200)
})

test("session checks accept official cookie rotation without exposing cookies to the page", async (t) => {
  const { Platform } = require("../lib/platform.cjs")
  let expired = false
  let stored
  const platform = new Platform({
    fetcher: async () =>
      expired
        ? new Response(JSON.stringify({ code: 401 }), { status: 401 })
        : new Response(
            JSON.stringify({
              data: {
                user_profile: { id: 7, name: "同学" },
              },
            }),
            {
              headers: {
                "Content-Type": "application/json",
                "Set-Cookie": "sessionid=rotated; Path=/; HttpOnly",
              },
            },
          ),
  })
  platform.profile = { id: "7", name: "同学" }
  platform.cookies.set("sessionid", "original")
  const app = createServer({
    port: 0,
    platform,
    onSession: (value) => {
      stored = value
    },
  })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const check = () =>
    fetch(`${origin}/api/session/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Local-Token": boot.token },
      body: "{}",
    })
  let response = await check()
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.checked, true)
  assert.equal(stored.cookie, "sessionid=rotated")
  assert(!JSON.stringify(body).includes("rotated"))
  expired = true
  response = await check()
  assert.equal(response.status, 401)
  assert.equal(app.state().profile, null)
})
