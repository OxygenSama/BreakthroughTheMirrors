const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createServer } = require("../server.cjs")

test("chat history and attachments require login/local token and reject an old account save", async (t) => {
  const platform = new Platform()
  platform.profile = { id: "7" }
  platform.cookies.set("sessionid", "synthetic")
  const app = createServer({ port: 0, platform })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  const headers = { "X-Local-Token": boot.token, "Content-Type": "application/json" }
  const post = (route, input) =>
    fetch(origin + route, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    })
  const threads = [
    {
      id: "one",
      title: "会话",
      messages: [
        { role: "user", content: "问题" },
      ],
    },
  ]
  assert.equal((await post("/api/ai/chats/save", { owner: "7", threads })).status, 200)
  assert.deepEqual(
    (await (await fetch(`${origin}/api/ai/chats`, { headers })).json()).threads,
    threads,
  )
  assert.notEqual((await post("/api/ai/chats/save", { owner: "8", threads: [] })).status, 200)
  assert.equal((await fetch(`${origin}/api/ai/chats`)).status, 403)
  const attachment = await (
    await post("/api/ai/chat-attachment", {
      name: "a.txt",
      data: Buffer.from("text").toString("base64"),
    })
  ).json()
  assert.equal(attachment.kind, "text")
  assert.equal(attachment.text, "text")
  platform.profile = null
  assert.notEqual((await fetch(`${origin}/api/ai/chats`, { headers })).status, 200)
})
