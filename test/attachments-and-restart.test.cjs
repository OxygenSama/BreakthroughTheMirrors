const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { prepareAttachment } = require("../lib/chat-attachments.cjs")
const { Connections } = require("../lib/connections.cjs")
const { requestMessages } = require("../public/chat-files.js")

test("unsupported binary attachments are blocked and supported text data URLs are parsed", async () => {
  await assert.rejects(
    prepareAttachment({
      name: "sample.bin",
      data: Buffer.from([0, 255]).toString("base64"),
    }),
    /无法处理/,
  )
  const a = await prepareAttachment({
    name: "sample.txt",
    data: `data:text/plain;base64,${Buffer.from("example").toString("base64")}`,
  })
  assert.equal(a.kind, "text")
  assert.equal(a.text, "example")
})
test("the 12 MiB image limit excludes the data URL header", async () => {
  const name = "boundary.png"
  const data = `data:image/png;base64,${Buffer.alloc(12 * 1024 * 1024).toString("base64")}`
  const image = await prepareAttachment({ name, data })
  assert.equal(image.kind, "image")
  assert.equal(image.data, data)
  // The payload is a multiple of three bytes, so AA== adds exactly one byte.
  await assert.rejects(prepareAttachment({ name, data: `${data}AA==` }), /12 MB/)
})
test("the question and all attachment text share one limit per chat message", async () => {
  let calls = 0
  const ai = new AI(async () => {
    calls++
    return Response.json({
      choices: [
        {
          message: { content: "OK" },
        },
      ],
    })
  })
  ai.configure({ url: "https://synthetic.example/v1", model: "fixture" })
  const send = content => ai.chatStream([
    { role: "user", content },
  ])
  const first = `问题\n\n附件 a.txt：\n${"甲".repeat(100000)}\n\n附件 b.txt：\n`
  const second = "乙".repeat(200000 - first.length)
  const mixed = text => [
    { type: "text", text: first },
    {
      type: "image_url",
      image_url: { url: "data:image/png;base64,AA==" },
    },
    { type: "text", text },
  ]
  await send(first + second)
  await send(mixed(second))
  assert.equal(calls, 2)
  await assert.rejects(send(`${first}${second}字`), /20 万字/)
  await assert.rejects(send(mixed(`${second}字`)), /20 万字/)
  assert.equal(calls, 2)
})
test("a cached image with trailing whitespace can be followed by another model turn", async () => {
  const history = [
    { role: "user", content: "生成图片" },
    {
      role: "assistant",
      content: " \r\n",
      images: ["data:image/png;base64,AA=="],
    },
    { role: "user", content: "以前的空回复" },
    { role: "assistant", content: " \n " },
    {
      role: "user",
      content: "旧附件",
      attachments: [
        {
          kind: "text",
          name: "old.txt",
          text: "a".repeat(200000),
        },
      ],
    },
    { role: "assistant", content: "旧记录" },
  ]
  const question = { role: "user", content: "继续" }
  const before = structuredClone(history)
  let sent
  const model = new AI(async (url, options) => {
    sent = JSON.parse(options.body).messages.filter(m => m.role !== "system")
    return Response.json({
      choices: [
        {
          message: { content: "OK" },
        },
      ],
    })
  })
  model.configure({ url: "https://synthetic.example/v1", model: "fixture" })
  await model.chatStream(requestMessages(history, question))
  assert.deepEqual(sent, [
    history[0],
    { role: "assistant", content: "已生成图片" },
    question,
  ])
  assert.deepEqual(history, before)
  assert.throws(() => requestMessages(history, history[4]), /20 万字/)
})

test("legacy image configuration is normalized to chat without losing saved connection data", async () => {
  const calls = []
  const c = new Connections(
    {
      activeId: "old",
      connections: [
        {
          id: "old",
          groupId: "old",
          name: "原有模型",
          url: "https://model.example/v1",
          model: "m",
          key: "secret",
          apiType: "images",
        },
      ],
    },
    async (url) => {
      calls.push(url)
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
    },
  )
  assert.equal(c.activeId, "old")
  assert.equal(c.config.key, "secret")
  assert.equal(c.config.apiType, "chat")
  await c.chatStream([
    { role: "user", content: "你好" },
  ])
  assert.deepEqual(calls, ["https://model.example/v1/chat/completions"])
  c.save({
    id: "old",
    name: "更改名称",
    model: "m",
    url: "https://model.example/v1",
    key: "",
  })
  assert.equal(c.config.key, "secret")
  assert.equal(c.items.size, 1)
})
test("restart saves first, then relaunches and quits once without autostart", async () => {
  const calls = []
  const restart = require("../electron/restart.cjs").createRestart({
    app: {
      relaunch: o => calls.push(["relaunch", o.args]),
      quit: () => calls.push("quit"),
    },
    getWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async () => {
          calls.push("renderer-save")
          return true
        },
      },
    }),
    flush: () => calls.push("settings-save"),
    args: ["app", "--autostart"],
    onError: (e) => {
      throw e
    },
  })
  await restart()
  await restart()
  assert.deepEqual(calls, [
    "renderer-save",
    "settings-save",
    [
      "relaunch",
      ["app"],
    ],
    "quit",
  ])
})
test("failed restart save leaves the current process running", async () => {
  const calls = []
  const restart = require("../electron/restart.cjs").createRestart({
    app: {
      relaunch: () => calls.push("relaunch"),
      quit: () => calls.push("quit"),
    },
    getWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async () => {
          throw new Error("save failed")
        },
      },
    }),
    flush: () => calls.push("save"),
    args: [],
    onError: e => calls.push(e.message),
  })
  await restart()
  assert.deepEqual(calls, ["save failed"])
})
