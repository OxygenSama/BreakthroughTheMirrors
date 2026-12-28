const assert = require("node:assert/strict")
const test = require("node:test")
const { prepareAttachment } = require("../lib/chat-attachments.cjs")
const { Connections } = require("../lib/connections.cjs")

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
