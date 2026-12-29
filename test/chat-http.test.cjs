const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createServer } = require("../server.cjs")

test("streaming chat uses its selected connection without changing the homework connection and still requires local authorization", async (t) => {
  const requests = []
  const model = http.createServer((req, res) => {
    let body = ""
    req.on("data", chunk => (body += chunk))
    req.on("end", () => {
      requests.push(JSON.parse(body))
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
  const response = await fetch(`${origin}/api/ai/chat-stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      messages: [
        { role: "user", content: "问题" },
      ],
      connectionId: "two",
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
})
