const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { Connections } = require("../lib/connections.cjs")
const { createServer } = require("../server.cjs")

async function fixture(t) {
  const p = new EventEmitter()
  p.profile = { id: "7" }
  p.epoch = 0
  p.requireLogin = () => assert(p.profile)
  p.cookie = () => ""
  p.publicLesson = () => null
  p.logout = () => {}
  let active = 0
  let maxWrites = 0
  const courses = [
    { classroom_id: 42, is_top: false },
    { classroom_id: 43, is_top: false },
  ]
  p.request = async (_url, options) => {
    if (options?.method === "POST") {
      active++
      maxWrites = Math.max(maxWrites, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      courses.find(c => String(c.classroom_id) === options.data.classroom_id).is_top
        = !!options.data.flag
      active--
      return {
        body: {
          errcode: 0,
          data: { flag: options.data.flag },
        },
      }
    }
    return {
      body: {
        data: {
          list: structuredClone(courses),
        },
      },
    }
  }
  const app = createServer({ port: 0, platform: p })
  const origin = await app.start()
  t.after(
    async () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const headers = { "Content-Type": "application/json", "X-Local-Token": boot.token }
  return {
    post: async (route, data) => {
      const response = await fetch(`${origin}/api${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify(data),
      })
      return { status: response.status, body: await response.json() }
    },
    get maxWrites() {
      return maxWrites
    },
  }
}
test("an unrelated pending model request does not reject pin changes as busy", async (t) => {
  let release, started
  const ready = new Promise(resolve => (started = resolve))
  const previous = Connections.prototype.test
  Connections.prototype.test = async () => {
    started()
    return new Promise(resolve => (release = resolve))
  }
  t.after(() => {
    Connections.prototype.test = previous
  })
  const f = await fixture(t)
  const model = f.post("/ai/test", {})
  await ready
  try {
    const pin = await f.post("/courses/pin", { id: "42", pinned: true })
    assert.equal(pin.status, 200)
    assert.equal(pin.body.verified, true)
  }
  finally {
    release({})
    await model
  }
})
test("the server serializes pin requests and verifies both final values", async (t) => {
  const f = await fixture(t)
  const results = await Promise.all([
    f.post("/courses/pin", { id: "42", pinned: true }),
    f.post("/courses/pin", { id: "43", pinned: true }),
  ])
  assert(results.every(r => r.status === 200 && r.body.verified))
  assert.equal(f.maxWrites, 1)
})
