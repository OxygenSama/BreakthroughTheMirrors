const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createServer } = require("../server.cjs")

test("HTTP search enriches selected model and emits actual sources without sending credentials to search", async (t) => {
  let modelBody
  let searchCalls = 0
  const model = http.createServer((req, res) => {
    let body = ""
    req.on("data", b => (body += b))
    req.on("end", () => {
      modelBody = JSON.parse(body)
      res.setHeader("Content-Type", "application/json")
      res.end(
        JSON.stringify({
          choices: [
            {
              message: modelBody.messages.some(m => m.role === "tool")
                ? { content: "检索后回答" }
                : {
                    content: null,
                    tool_calls: [
                      {
                        id: "lookup_1",
                        type: "function",
                        function: {
                          name: "web_search",
                          arguments: JSON.stringify({ query: "什么是纸张回收" }),
                        },
                      },
                    ],
                  },
            },
          ],
        }),
      )
    })
  })
  await new Promise(r => model.listen(0, "127.0.0.1", r))
  t.after(() => {
    model.closeAllConnections()
    model.close()
  })
  const p = new Platform()
  p.profile = { id: "7" }
  p.cookies.set("sessionid", "synthetic")
  const app = createServer({
    port: 0,
    platform: p,
    webSearch: async (query, options) => {
      searchCalls++
      assert.equal(query, "什么是纸张回收")
      assert(options.signal)
      return {
        query,
        sources: [
          { title: "样例来源", url: "https://example.org/source", snippet: "样例摘要" },
        ],
      }
    },
    aiOwnerId: "7",
    aiConfig: {
      connections: [
        {
          id: "one",
          url: `http://127.0.0.1:${model.address().port}/v1`,
          model: "fixture",
          key: "",
        },
      ],
      activeId: "one",
    },
  })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  const res = await fetch(`${origin}/api/ai/chat-stream`, {
    method: "POST",
    headers: { "X-Local-Token": boot.token, "Content-Type": "application/json" },
    body: JSON.stringify({
      owner: "7",
      connectionId: "one",
      webSearch: true,
      messages: [
        { role: "user", content: "什么是纸张回收" },
      ],
    }),
  })
  const body = await res.text()
  const events = body
    .trim()
    .split("\n")
    .map(line => JSON.parse(line))
  assert(events.some(e => e.progress?.phase === "searching"))
  assert(events.some(e => e.sources?.length === 1))
  assert(events.some(e => e.done && Number.isFinite(e.completedAt)))
  assert.equal(searchCalls, 1)
  assert(body.includes("https://example.org/source"))
  assert(
    modelBody.messages.some(m => typeof m.content === "string" && m.content.includes("样例摘要")),
  )
  assert(
    !modelBody.messages.some(
      m => typeof m.content === "string" && m.content.includes("synthetic"),
    ),
  )
})
