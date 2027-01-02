const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { AccountConnections } = require("../lib/account-connections.cjs")
const { createServer } = require("../server.cjs")

test("logout hides API data, another account is isolated, and the same account restores after restart", async (t) => {
  class FakePlatform extends EventEmitter {
    constructor() {
      super()
      this.cookies = new Map()
      this.profile = null
      this.connection = "offline"
    }

    cookie() {
      return this.cookies.get("sessionid")
        ? `sessionid=${this.cookies.get("sessionid")}`
        : ""
    }

    publicLesson() {
      return null
    }

    async qr() {
      return { image: "fixture" }
    }

    async poll() {
      const value = this.nextAccount
      this.cookies.set("sessionid", value)
      this.profile = { id: value, name: "测试用户" }
      this.emit("session")
      return { status: "logged-in", profile: this.profile }
    }

    logout() {
      this.cookies.clear()
      this.profile = null
      this.emit("state")
    }
  }
  const platform = new FakePlatform()
  let archive
  const app = createServer({
    port: 0,
    platform,
    onAIConfig: (value) => {
      archive = structuredClone(value)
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
  const post = async (route, data = {}) => {
    const r = await fetch(`${origin}/api${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Local-Token": boot.token },
      body: JSON.stringify(data),
    })
    return { status: r.status, data: await r.json() }
  }
  const login = async (id) => {
    platform.nextAccount = id
    assert.equal((await post("/login/qr")).status, 200)
    assert.equal((await post("/login/poll")).data.status, "logged-in")
  }
  assert.equal(
    (await post("/ai/config", { url: "https://api.example/v1", model: "private-model" })).status,
    400,
  )
  assert.equal((await post("/login/cookie", { cookie: "account-A" })).status, 404)
  await login("account-A")
  for (const route of ["/login/qr", "/login/poll"]) {
    const result = await post(route)
    assert.equal(result.status, 409)
    assert.equal(app.state().profile.id, "account-A")
  }
  const saved = await post("/ai/config", {
    name: "private-name",
    url: "https://api.example/v1",
    model: "private-model",
    key: "private-secret",
  })
  assert.equal(saved.status, 200)
  assert(!JSON.stringify(saved).includes("private-secret"))
  await post("/logout")
  const out = app.state()
  assert.equal(out.profile, null)
  assert.equal(out.ai.configured, false)
  assert.equal(out.ai.connections.length, 0)
  assert(!JSON.stringify(out).includes("private-"))
  await login("account-B")
  assert.equal(app.state().ai.connections.length, 0)
  assert.equal((await post("/ai/select", { id: saved.data.activeId })).status, 400)
  await post("/logout")
  await login("account-A")
  assert.equal(app.state().ai.activeId, saved.data.activeId)
  const restarted = new AccountConnections(archive)
  assert.equal(restarted.status().connections.length, 0)
  restarted.activate({ id: "account-B" })
  assert.equal(restarted.status().connections.length, 0)
  restarted.activate({ id: "account-A" })
  assert.equal(restarted.current().config.key, "private-secret")
})

test("legacy connections migrate only to their recorded owner and unowned archives remain intact", () => {
  const legacy = {
    activeId: "old",
    connections: [
      {
        id: "old",
        name: "old connection",
        url: "https://api.example",
        model: "m",
        key: "secret",
      },
    ],
  }
  const bank = new AccountConnections(legacy, "A")
  bank.activate({ id: "B" })
  assert.equal(bank.status().connections.length, 0)
  bank.activate({ id: "A" })
  assert.equal(bank.status().activeId, "old")
  const unknown = new AccountConnections(legacy)
  unknown.activate({ id: "B" })
  assert.equal(unknown.status().connections.length, 0)
  assert.deepEqual(unknown.export().legacy.config, legacy)
})

test("switching accounts before migration cannot transfer an old connection after restart", () => {
  for (const previous of ["7", null]) {
    let profile = previous
    let archived = { url: "https://old.example/v1", model: "old", key: "test-only" }
    let deny = true
    function login(id) {
      const platform = Object.assign(new EventEmitter(), {
        profile: { id },
        cookie: () => "sessionid=synthetic",
        publicLesson: () => null,
        logout: () => {},
      })
      const service = createServer({
        platform,
        aiConfig: archived,
        aiOwnerId: profile,
        savedSession: {
          profile: { id: profile ?? "8" },
        },
        onSession: (value) => { profile = value.profile.id },
        onAIConfig: (value) => {
          if (deny)
            throw new Error("disk unavailable")
          archived = structuredClone(value)
        },
      })
      platform.emit("session")
      const result = service.state().ai
      service.server.emit("close")
      return result
    }
    assert.equal(login("8").configured, false)
    assert.equal(profile, previous)
    deny = false
    assert.equal(login("8").configured, false)
    assert.equal(profile, "8")
    assert.equal(login("8").configured, false)
    const original = login("7")
    assert.equal(original.configured, !!previous)
    if (previous) {
      assert.ok(original.activeId)
      assert.equal(login("7").activeId, original.activeId)
    }
  }
})

async function storedConnections(t) {
  const { Platform } = require("../lib/platform.cjs")
  const platform = new Platform({
    fetcher: async () => {
      throw new Error("unexpected classroom request")
    },
  })
  platform.courses = async () => []
  platform.lessons = async () => []
  platform.profile = { id: "7" }
  platform.cookies.set("sessionid", "synthetic")
  let writes = 0
  let fail = false
  let archive
  const rows = ["a", "b"].map(id => ({
    id,
    name: id,
    model: id,
    url: "https://service.example/v1",
    key: `test-${id}`,
  }))
  const aiConfig = {
    version: 1,
    accounts: [
      {
        accountId: "7",
        config: { activeId: "a", connections: rows },
      },
    ],
  }
  const service = createServer({
    port: 0,
    platform,
    aiConfig,
    onAIConfig: (value) => {
      if (fail)
        throw new Error("storage detail")
      writes++
      archive = structuredClone(value)
    },
  })
  const origin = await service.start()
  t.after(
    () =>
      new Promise((resolve) => {
        service.server.close(resolve)
        service.server.closeAllConnections()
      }),
  )
  const { token } = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  async function send(action, data) {
    const response = await fetch(`${origin}/api/ai/${action}`, {
      method: "POST",
      signal: AbortSignal.timeout(4000),
      headers: { "Content-Type": "application/json", "X-Local-Token": token },
      body: JSON.stringify(data),
    })
    return { status: response.status, data: await response.json() }
  }
  return {
    platform,
    service,
    send,
    get writes() {
      return writes
    },
    set fail(x) {
      fail = x
    },
    get archive() {
      return archive
    },
  }
}
test("changes to API connections stay private and inactive until local persistence succeeds", async (t) => {
  const f = await storedConnections(t)
  const before = f.service.state().ai
  f.fail = true
  for (const [action, op] of [
    [
      "select",
      { id: "b" },
    ],
    [
      "delete",
      { id: "a" },
    ],
    [
      "config",
      {
        id: "a",
        model: "modified",
        url: "https://another.example/v1",
        key: "pending",
      },
    ],
    [
      "config",
      { model: "new", url: "https://another.example/v1" },
    ],
  ]) {
    const result = await f.send(action, { ...op, owner: "7" })
    assert.notEqual(result.status, 200)
    assert.doesNotMatch(result.data.error, /storage detail/)
    assert.deepEqual(f.service.state().ai, before)
  }
  f.fail = false
  const saved = await f.send("select", { owner: "7", id: "b" })
  assert.equal(saved.status, 200)
  assert.equal(f.service.state().ai.activeId, "b")
  const loaded = new AccountConnections(f.archive)
  loaded.activate({ id: "7" })
  assert.equal(loaded.status().activeId, "b")
  assert.equal(loaded.current().items.get("a").key, "test-a")
  assert.equal(loaded.status().connections.length, 2)
  assert(!JSON.stringify(saved.data).includes("test-b"))
})
test("an account switch rejects stale API edits, selection, deletion and testing without a write", async (t) => {
  const f = await storedConnections(t)
  const before = f.service.state().ai
  const initial = f.writes
  for (const action of [
    "config",
    "select",
    "delete",
    "test",
    "chat",
    "chat-title",
    "chat-stream",
  ]) {
    const outcome = await f.send(action, {
      owner: "8",
      id: "b",
      name: "updated",
      url: "https://sample.invalid/v1",
      model: "a",
    })
    assert.equal(outcome.status, 409)
    assert.equal(f.writes, initial)
    assert.deepEqual(f.service.state().ai, before)
  }
})

test("an invalid test draft and a change of account never write a credential archive", async (t) => {
  const f = await storedConnections(t)
  assert.equal(f.writes, 0)
  const response = await f.send("test", {
    owner: "7",
    id: "a",
    url: "",
    model: "alpha",
  })
  assert.equal(response.status, 400)
  assert.match(response.data.error, /接口地址/)
  f.platform.profile = { id: "8" }
  assert.equal(f.service.state().ai.connections.length, 0)
  f.platform.profile = { id: "7" }
  assert.equal(f.service.state().ai.connections.length, 2)
  assert.equal(f.writes, 0)
})

test(
  "changing account during connection testing aborts the provider request and suppresses later batches",
  { timeout: 6500 },
  async (t) => {
    const http = require("node:http")
    const requests = []
    const started = Promise.withResolvers()
    const closed = Promise.withResolvers()
    const provider = http.createServer((req, res) => {
      req.resume()
      requests.push(req.url)
      res.on("close", closed.resolve)
      started.resolve()
    })
    await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve))
    t.after(
      () =>
        new Promise((resolve) => {
          provider.close(resolve)
          provider.closeAllConnections()
        }),
    )
    const f = await storedConnections(t)
    const pending = f.send("test", {
      owner: "7",
      id: "a",
      models: ["a", "b", "c", "d", "e"],
      url: `http://127.0.0.1:${provider.address().port}/v1`,
    })
    await started.promise
    f.platform.epoch++
    f.platform.profile = { id: "8" }
    f.platform.emit("state")
    const result = await pending
    assert.equal(result.status, 409)
    await closed.promise
    assert(requests.length > 0 && requests.length <= 4)
    assert.equal(f.writes, 0)
    assert.equal(f.service.state().ai.connections.length, 0)
  },
)
