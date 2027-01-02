const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { readStream } = require("../public/chat-view.js")
const { createServer } = require("../server.cjs")

test("streaming chat uses its selected connection without changing the homework connection and still requires local authorization", async (t) => {
  const requests = []
  const model = http.createServer((req, res) => {
    let body = ""
    req.on("data", chunk => (body += chunk))
    req.on("end", () => {
      requests.push(JSON.parse(body))
      const content = requests.at(-1).messages.at(-1).content
      if (content === "标题测试") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({
          choices: [
            {
              message: { content: "示例标题" },
            },
          ],
        }))
        return
      }
      if (content === "网关限制") {
        res.writeHead(413)
        res.end("private upstream content")
        return
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end("data: {\"choices\":[{\"delta\":{\"content\":\"合成回复\"}}]}\n\ndata: [DONE]\n\n")
    })
  })
  await new Promise(r => model.listen(0, "127.0.0.1", r))
  t.after(() => {
    model.closeAllConnections()
    model.close()
  })
  const url = `http://127.0.0.1:${model.address().port}/v1`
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
            activeId: "one",
            connections: [
              {
                id: "one",
                name: "one",
                url,
                model: "first",
                key: "",
              },
              {
                id: "two",
                name: "two",
                url,
                model: "second",
                key: "",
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
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  const headers = { "X-Local-Token": boot.token, "Content-Type": "application/json" }
  // Editing the provider URL can preserve a model's ID. No part of the
  // original question should reach a replacement provider, even as a title.
  for (const action of ["chat-stream", "chat-title"]) {
    for (const expectedConnection of [
      { url: `${url}/previous`, model: "second" },
      { url, model: "previous" },
    ]) {
      const changed = await fetch(`${origin}/api/ai/${action}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          owner: "7",
          connectionId: "two",
          expectedConnection,
          question: "原问题",
          messages: [
            { role: "user", content: "原问题" },
          ],
        }),
      })
      assert.equal(changed.status, 409)
      assert.equal((await changed.json()).connectionChanged, true)
      assert.equal(requests.length, 0)
    }
  }
  const response = await fetch(`${origin}/api/ai/chat-stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      messages: [
        { role: "user", content: "问题" },
      ],
      connectionId: "two",
      expectedConnection: { url, model: "second" },
    }),
  })
  assert.equal(response.status, 200)
  assert((await response.text()).includes("合成回复"))
  assert.equal(requests[0].model, "second")
  assert(requests[0].stream)
  const state = await (await fetch(`${origin}/api/state`, { headers })).json()
  assert.equal(state.ai.activeId, "one")
  const rejected = await fetch(`${origin}/api/ai/chat-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
  assert.equal(rejected.status, 403)
  assert.equal(requests.length, 1)
  const tooLarge = await fetch(`${origin}/api/ai/chat-stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      owner: "7",
      messages: [
        { role: "user", content: "网关限制" },
      ],
      connectionId: "two",
    }),
  })
  await assert.rejects(
    readStream(tooLarge, () => assert.fail("a refused request must not produce an answer")),
    { requestTooLarge: true, message: /^模型接口返回 HTTP 413，请缩短对话或减少附件$/ },
  )
  assert.equal(requests.length, 2)
  const title = await fetch(`${origin}/api/ai/chat-title`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      owner: "7",
      connectionId: "two",
      expectedConnection: { url, model: "second" },
      question: "标题测试",
    }),
  })
  assert.deepEqual(await title.json(), { title: "示例标题" })
  assert.equal(requests[2].model, "second")
})

test("copied chat images stay in the original account and cancelled reads return no data", async (t) => {
  const platform = new Platform({
    fetcher: async () => assert.fail("no upstream call expected"),
  })
  platform.profile = { id: "7" }
  const app = createServer({ port: 0, platform })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const { token } = await fetch(`${origin}/api/bootstrap`).then(res => res.json())
  const url = "data:image/png;base64,AA=="
  const image = owner => fetch(`${origin}/api/ai/chat-image`, {
    method: "POST",
    headers: { "X-Local-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ owner, url }),
  })
  assert.equal((await image("8")).status, 409)
  assert.deepEqual(await (await image("7")).json(), { data: url })
  const { resolveImage } = require("../lib/chat-images.cjs")
  await assert.rejects(resolveImage(url, {
    signal: AbortSignal.abort(),
  }), { name: "AbortError" })
})
