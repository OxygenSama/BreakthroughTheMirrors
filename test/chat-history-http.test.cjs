const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createServer } = require("../server.cjs")

test("a chat snapshot from before a new login cannot replace the new drafts or confirm a pending send", async (t) => {
  const platform = new Platform()
  platform.profile = { id: "7" }
  const writes = []
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const app = createServer({
    port: 0,
    platform,
    chatHistory: {
      async save(owner, threads) {
        writes.push([owner, threads[0].draftText])
        if (threads[0].draftText === "pending") {
          started.resolve()
          await release.promise
        }
        return { saved: true }
      },
    },
  })
  const origin = await app.start()
  t.after(() => {
    release.resolve()
    app.server.closeAllConnections()
    app.server.close()
  })
  const { token } = await fetch(`${origin}/api/bootstrap`).then(res => res.json())
  const save = draftText => fetch(`${origin}/api/ai/chats/save`, {
    method: "POST",
    headers: { "X-Local-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({
      owner: "7",
      threads: [
        {
          id: "thread",
          title: "草稿",
          messages: [],
          draftText,
        },
      ],
    }),
  })
  // The service has seen the headers but is still reading the snapshot.
  app.server.once("request", () => {
    platform.epoch++
  })
  assert.equal((await save("old")).status, 409)
  assert.deepEqual(writes, [])

  const pending = save("pending")
  await Promise.race([pending, started.promise])
  platform.epoch++
  release.resolve()
  const late = await pending
  assert.equal(late.status, 409)
  assert.equal((await late.json()).saved, undefined)
  assert.equal((await save("current")).status, 200)
  assert.deepEqual(writes, [
    ["7", "pending"],
    ["7", "current"],
  ])
})

test("a delayed chat load cannot populate the next login, including a return to the same account", async (t) => {
  const platform = new Platform()
  platform.profile = { id: "7" }
  const entered = Promise.withResolvers()
  const result = Promise.withResolvers()
  const app = createServer({
    port: 0,
    platform,
    chatHistory: {
      async load(owner) {
        entered.resolve(owner)
        return result.promise
      },
    },
  })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const { token } = await (await fetch(`${origin}/api/bootstrap`)).json()
  const response = fetch(`${origin}/api/ai/chats`, {
    headers: { "X-Local-Token": token },
  })
  assert.equal(await entered.promise, "7")
  platform.epoch++
  result.resolve([
    { id: "old", title: "old", messages: [] },
  ])
  const reply = await response
  assert.equal(reply.status, 409)
  assert.equal((await reply.json()).threads, undefined)
})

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
