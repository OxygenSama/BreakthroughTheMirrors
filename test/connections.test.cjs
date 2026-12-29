const assert = require("node:assert/strict")
const test = require("node:test")
const { Connections } = require("../lib/connections.cjs")

test("one saved connection keeps distinct model IDs and tests each model without saving edits", async () => {
  const calls = []
  const c = new Connections(null, async (_url, options) => {
    const { model } = JSON.parse(options.body)
    calls.push({ model, authorization: options.headers.Authorization })
    return model === "offline"
      ? new Response("", { status: 503 })
      : Response.json({
          choices: [
            {
              message: { content: "OK" },
            },
          ],
        })
  })
  const data = c.save({
    name: "Course models",
    url: "https://provider.example/v1",
    models: ["alpha", "beta"],
    key: "secret",
  })
  const [group] = data.groups
  const beta = data.connections.find(c => c.model === "beta")
  c.select(beta.id)
  c.save({
    id: group.id,
    url: group.url,
    models: ["beta", "offline"],
  })
  assert.equal(c.activeId, beta.id)
  const restored = new Connections(c.export())
  const outcome = await c.testConnection({
    id: group.id,
    url: group.url,
    models: ["beta", "offline"],
  })
  assert.deepEqual(outcome, {
    connected: false,
    models: [
      { model: "beta", connected: true },
      { model: "offline", connected: false, error: "模型接口返回 HTTP 503" },
    ],
  })
  assert.deepEqual(calls, [
    { model: "beta", authorization: "Bearer secret" },
    { model: "offline", authorization: "Bearer secret" },
  ])
  assert.equal(restored.activeId, beta.id)
  assert.deepEqual(restored.status().groups[0].models, ["beta", "offline"])
  assert(!JSON.stringify(c.status()).includes("secret"))
  assert.equal(restored.remove(group.id).connections.length, 0)
})
test("multiple connections retain separate keys and migrate the legacy configuration", () => {
  const c = new Connections({ url: "https://first.example/v1", model: "a", key: "first-key" })
  const first = c.activeId
  c.save({
    name: "second",
    url: "https://second.example/v1",
    model: "b",
    key: "second-key",
  })
  const second = c.activeId
  c.select(first)
  c.save({
    id: first,
    name: "edited",
    url: "https://first.example/v1",
    model: "a2",
    key: "",
  })
  assert.equal(c.config.key, "first-key")
  const restored = new Connections(c.export())
  restored.select(second)
  assert.equal(restored.config.key, "second-key")
  assert.equal(restored.items.size, 2)
  assert(!JSON.stringify(restored.status()).includes("second-key"))
})
test("models are independently named and templates never mutate the source", () => {
  const c = new Connections()
  c.save({
    name: "快速回答",
    url: "https://provider.example/v1",
    model: "alpha",
    key: "private-key",
  })
  const original = c.activeId
  c.save({
    templateId: original,
    name: "深入解释",
    url: "https://provider.example/v1",
    model: "beta",
    key: "",
  })
  const second = c.activeId
  assert.notEqual(second, original)
  assert.equal(c.items.get(second).key, "private-key")
  c.save({
    id: second,
    name: "数学助手",
    url: "https://provider.example/v1",
    model: "gamma",
    key: "",
  })
  assert.equal(c.items.get(original).model, "alpha")
  assert.equal(c.items.get(original).name, "快速回答")
  assert.equal(c.status().groups.length, 2)
  assert(!JSON.stringify(c.status()).includes("private-key"))
  const restored = new Connections(c.export())
  assert.equal(restored.items.get(second).name, "数学助手")
  assert.throws(() => c.save({ model: "a,b", url: "https://provider.example/v1" }), /一个模型/)
})
test("old grouped configurations retain all IDs keys and active selection as independent models", () => {
  const c = new Connections({
    activeId: "b",
    connections: [
      {
        id: "a",
        groupId: "group",
        name: "Provider",
        model: "alpha",
        url: "https://provider.example",
        key: "secret",
      },
      {
        id: "b",
        groupId: "group",
        name: "Provider",
        model: "beta",
        url: "https://provider.example",
        key: "secret",
      },
    ],
  })
  c.save({
    id: "b",
    name: "Different",
    model: "beta-new",
    url: "https://provider.example",
  })
  assert.equal(c.items.size, 2)
  assert.equal(c.items.get("a").model, "alpha")
  assert.equal(c.items.get("b").key, "secret")
  assert.equal(c.activeId, "b")
})

test("blank key stays with the same completion endpoint only, including tests and templates", async (t) => {
  const { createServer } = require("node:http")
  const received = []
  async function listen(label) {
    const server = createServer((req, res) => {
      req.resume()
      received.push([label, req.url, req.headers.authorization || ""])
      res.setHeader("Content-Type", "application/json")
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: "OK" },
            },
          ],
        }),
      )
    })
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    t.after(
      () =>
        new Promise((resolve) => {
          server.close(resolve)
          server.closeAllConnections()
        }),
    )
    return `http://127.0.0.1:${server.address().port}/v1`
  }
  const first = await listen("one")
  const other = await listen("two")
  const c = new Connections()
  const id = c.save({ url: `${first}/`, model: "a", key: "synthetic" }).activeGroupId
  for (const url of [
    first,
    `${first}/chat/completions/`,
    `${first}/other`,
    other,
  ]) {
    const result = await c.testConnection({
      id,
      url,
      models: ["a"],
      key: "",
    })
    assert.equal(result.connected, true)
  }
  assert.deepEqual(received, [
    ["one", "/v1/chat/completions", "Bearer synthetic"],
    ["one", "/v1/chat/completions", "Bearer synthetic"],
    ["one", "/v1/other/chat/completions", ""],
    ["two", "/v1/chat/completions", ""],
  ])
  assert.equal(c.config.key, "synthetic")
  c.save({ templateId: id, url: other, model: "b" })
  assert.equal(c.config.key, "")
  c.save({
    id,
    url: other,
    models: ["a", "b"],
    key: "",
  })
  assert(c.group(id).every(item => !item.key))
  assert(!JSON.stringify(c.export()).includes("synthetic"))
  c.save({
    id,
    url: first,
    model: "a",
    key: "replacement",
  })
  assert.equal(c.config.key, "replacement")
})

test("canonical URLs match only when the actual model destination is unchanged", () => {
  const { sameModelEndpoint } = require("../public/form-validation.js")
  const url = "https://provider.example/v1"
  for (const next of [
    `${url}/`,
    `${url}//`,
    `${url}/chat/completions`,
    `${url}/chat/completions/`,
    "https://PROVIDER.example:443/v1",
  ]) {
    assert.equal(sameModelEndpoint(url, next), true)
  }
  for (const next of [
    "",
    "invalid",
    `${url}#section`,
    `${url}?debug`,
    `${url}/api`,
    "https://example.net/v1",
    "http://provider.example/v1",
    "https://provider.example:8443/v1",
  ]) {
    assert.equal(sameModelEndpoint(url, next), false)
  }
})

test("reconfiguring a single model does not copy its previous key to a new service", () => {
  const { AI } = require("../lib/ai.cjs")
  const ai = new AI()
  ai.configure({ url: "https://a.example/v1", key: "temporary", model: "a" })
  ai.configure({ url: "https://a.example/v1/", model: "b" })
  assert.equal(ai.status().hasKey, true)
  ai.configure({ url: "https://b.example/v1", model: "b" })
  assert.equal(ai.status().hasKey, false)
})

test("a redirect cannot forward a saved key and an incomplete draft never tests the active endpoint", async (t) => {
  const http = require("node:http")
  const snapshots = []
  const service = http.createServer((req, res) => {
    req.resume()
    snapshots.push({ path: req.url, authorized: !!req.headers.authorization })
    if (req.url.startsWith("/v1/"))
      res.writeHead(307, { Location: "/other/chat/completions" })
    res.end(
      JSON.stringify({
        choices: [
          {
            message: { content: "OK" },
          },
        ],
      }),
    )
  })
  await new Promise(resolve => service.listen(0, "127.0.0.1", resolve))
  t.after(
    () =>
      new Promise((resolve) => {
        service.close(resolve)
        service.closeAllConnections()
      }),
  )
  const url = `http://127.0.0.1:${service.address().port}/v1`
  const bank = new Connections()
  const id = bank.save({ model: "alpha", url, key: "test-only" }).activeId
  await assert.rejects(bank.testConnection({ id, url: "", model: "alpha" }), /接口地址/)
  assert.equal(snapshots.length, 0)
  const result = await bank.testConnection({ id, url, model: "alpha" })
  assert.equal(result.connected, false)
  assert.deepEqual(snapshots, [
    { path: "/v1/chat/completions", authorized: true },
  ])
  assert.equal(JSON.stringify(result).includes("test-only"), false)
})

test("a cancelled multi-model test does not start another batch with the previous credentials", async () => {
  const controller = new AbortController()
  const calls = []
  const c = new Connections(null, async (_, options) => {
    calls.push(JSON.parse(options.body).model)
    if (calls.length === 4)
      controller.abort()
    return Response.json({
      choices: [
        {
          message: { content: "OK" },
        },
      ],
    })
  })
  const models = Array.from({ length: 12 }, (_, n) => `sample-${n}`)
  const url = "https://example.invalid/v1"
  const id = c.save({ models, url, key: "test-key" }).activeGroupId
  await assert.rejects(c.testConnection({ id, url, models }, { signal: controller.signal }), {
    name: "AbortError",
  })
  assert.deepEqual(calls, models.slice(0, 4))
})

test("a change of destination removes the key from all models across reload, chat, completion and test", async () => {
  const sent = []
  const transport = async (address, init) => {
    const { model } = JSON.parse(init.body)
    sent.push([address, model, init.headers.Authorization || ""])
    assert.equal(init.redirect, "error")
    return Response.json({
      choices: [
        {
          message: { content: "ok" },
        },
      ],
    })
  }
  const c = new Connections(null, transport)
  const models = ["a", "b"]
  const url = "https://provider.example/v1"
  const g = c.save({ models, url, key: "local-fixture" }).activeGroupId
  const [a, b] = c.group(g)
  c.select(b.id)
  const other = "https://provider.example/v2"
  assert.throws(() => c.save({ id: g, models, url: other, key: [] }), /密钥格式/)
  c.save({ id: g, models, url: other, key: "" })
  const loaded = new Connections(JSON.parse(JSON.stringify(c.export())), transport)
  assert.equal(loaded.activeId, b.id)
  await loaded.chat([
    { role: "user", content: "hello" },
  ])
  await loaded.forModel(a.id).complete([
    { role: "user", content: "test" },
  ])
  await loaded.testConnection()
  assert.equal(sent.length, 4)
  assert(sent.every(([dest, , auth]) => dest === `${other}/chat/completions` && !auth))
  assert.equal(JSON.stringify(loaded.export()).includes("local-fixture"), false)
  loaded.save({ id: g, url, models, key: "" })
  assert(loaded.group(g).every(item => !item.key))
})
