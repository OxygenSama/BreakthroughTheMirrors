const assert = require("node:assert/strict")
const test = require("node:test")
const { AccountConnections } = require("../lib/account-connections.cjs")
const { Connections } = require("../lib/connections.cjs")

test("deleting the active connection selects a remaining model and persists removal", () => {
  const bank = new AccountConnections()
  bank.activate({ id: "7" })
  let archive
  const persist = (value) => {
    archive = value
  }
  const first = bank.commit(
    c =>
      c.save({
        name: "one",
        model: "first",
        url: "https://model.example/v1",
        key: "first-key",
      }),
    persist,
  ).activeId
  const second = bank.commit(
    c =>
      c.save({
        name: "two",
        model: "second",
        url: "https://model.example/v1",
        key: "second-key",
      }),
    persist,
  ).activeId
  bank.commit(c => c.remove(second), persist)
  assert.equal(bank.current().activeId, first)
  assert.equal(bank.current().config.model, "first")
  assert(!JSON.stringify(archive).includes("second-key"))
  const restored = new AccountConnections(archive)
  restored.activate({ id: "7" })
  assert.equal(restored.current().activeId, first)
  restored.commit(c => c.remove(first), persist)
  assert.equal(restored.status().configured, false)
  assert.equal(restored.status().connections.length, 0)
  assert.equal(restored.current().config, null)
  assert.throws(() => restored.commit(c => c.remove("missing"), persist))
})
test("selected answer model is used for real request construction", async () => {
  let model
  const c = new Connections(null, async (_u, o) => {
    model = JSON.parse(o.body).model
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: "OK" },
          },
        ],
      }),
      {
        headers: { "content-type": "application/json" },
      },
    )
  })
  c.save({ name: "one", model: "a", url: "https://model.example/v1" })
  const a = c.activeId
  c.save({ name: "two", model: "b", url: "https://model.example/v1" })
  c.select(a)
  await c.complete([
    { role: "user", content: "question" },
  ])
  assert.equal(model, "a")
})
test("connection delete route checks account before removing saved configuration", async (t) => {
  const { Platform } = require("../lib/platform.cjs")
  const { createServer } = require("../server.cjs")
  const platform = new Platform()
  platform.profile = { id: "7" }
  platform.cookies.set("sessionid", "synthetic")
  const app = createServer({
    port: 0,
    platform,
    aiConfig: {
      version: 1,
      accounts: [
        {
          accountId: "7",
          config: {
            activeId: "a",
            connections: [
              {
                id: "a",
                name: "A",
                url: "https://model.example/v1",
                model: "a",
                key: "secret",
              },
            ],
          },
        },
      ],
    },
  })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const asset = await fetch(`${origin}/chat-files.js`)
  assert.equal(asset.status, 200)
  assert((await asset.text()).includes("pojingChatFiles"))
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  const post = body =>
    fetch(`${origin}/api/ai/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Local-Token": boot.token },
      body: JSON.stringify(body),
    })
  assert.notEqual((await post({ owner: "8", id: "a" })).status, 200)
  assert.equal(app.state().ai.connections.length, 1)
  assert.equal((await post({ owner: "7", id: "a" })).status, 200)
  assert.equal(app.state().ai.configured, false)
})
