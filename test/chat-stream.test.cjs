const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { markdown, readStream } = require("../public/chat-view.js")

function chunks(text, size = 3) {
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size))
      controller.close()
    },
  })
}
test("real streaming parses split Unicode SSE packets and preserves the reply", async () => {
  let payload
  const packets = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: { content: "中文回答" },
        },
      ],
    })}`,
    "",
    `data: ${JSON.stringify({
      choices: [
        {
          delta: { content: "第二段" },
        },
      ],
    })}`,
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\r\n")
  const deltas = []
  const ai = new AI(async (_url, options) => {
    payload = JSON.parse(options.body)
    return new Response(chunks(packets), {
      headers: { "content-type": "text/event-stream" },
    })
  })
  ai.configure({ url: "https://synthetic.example/v1", model: "fixture" })
  const reply = await ai.chatStream([
    { role: "user", content: "问题" },
  ], {
    onDelta: value => deltas.push(value),
  })
  assert(payload.stream)
  assert.deepEqual(deltas, ["中文回答", "第二段"])
  assert.equal(reply.reply, "中文回答第二段")
})
test("SSE handles CR, LF and split CRLF with multi-line data and an unterminated final event", async () => {
  for (const delimiter of ["\r", "\n", "\r\n"]) {
    const text = [
      ": heartbeat",
      "data: {\"choices\":[",
      "data: {\"delta\":{\"content\":\"换行\"}}]}",
      "",
      "data: [DONE]",
    ].join(delimiter)
    const result = await configuredChat(async () =>
      new Response(chunks(text, 1), {
        headers: { "content-type": "text/event-stream" },
      })).chatTurn([])
    assert.equal(result.reply, "换行")
  }
})
test("providers returning a normal JSON response remain usable", async () => {
  const ai = new AI(
    async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: "完整回复" },
            },
          ],
        }),
        {
          headers: { "content-type": "application/json" },
        },
      ),
  )
  ai.configure({ url: "https://synthetic.example/v1", model: "fixture" })
  let received = ""
  await ai.chatStream([
    { role: "user", content: "问题" },
  ], {
    onDelta: value => (received += value),
  })
  assert.equal(received, "完整回复")
})
test("model errors cannot be mistaken for a completed answer", async () => {
  const ai = new AI(
    async () =>
      new Response(chunks("data: {\"error\":{\"message\":\"failed\"}}\n\n"), {
        headers: { "content-type": "text/event-stream" },
      }),
  )
  ai.configure({ url: "https://synthetic.example/v1", model: "fixture" })
  await assert.rejects(ai.chatStream([
    { role: "user", content: "问题" },
  ]), /返回错误/)
})
test("browser consumes split NDJSON without losing Unicode or silently swallowing errors", async () => {
  let received = ""
  await readStream(
    new Response(chunks("{\"delta\":\"你好\"}\n{\"delta\":\"世界\"}\n{\"done\":true}\n")),
    value => (received += value),
  )
  assert.equal(received, "你好世界")
  await assert.rejects(
    readStream(new Response(chunks("{\"error\":\"连接失败\"}\n")), () => {}),
    /连接失败/,
  )
})
test("a partial reply stays readable but EOF and malformed tails do not complete it", async () => {
  for (const tail of ["", "{\"done\":", "{\"done\":false}\n"]) {
    const deltas = []
    const events = []
    const stream = new Response(chunks(`{"delta":"已收到"}\n${tail}`))
    await assert.rejects(
      readStream(
        stream,
        delta => deltas.push(delta),
        null,
        event => events.push(event),
      ),
      /回复中断/,
    )
    assert.deepEqual(deltas, ["已收到"])
    assert.deepEqual(events, [])
    assert.equal(stream.body.locked, false)
  }
})
test("manual abort remains distinguishable from a truncated stream", async () => {
  const stream = new Response(
    new ReadableStream({
      pull(c) {
        c.error(new DOMException("stopped", "AbortError"))
      },
    }),
  )
  await assert.rejects(
    readStream(stream, () => {}),
    { name: "AbortError" },
  )
  assert.equal(stream.body.locked, false)
})
test("SSE needs a completion marker or finish reason and reports truncation", async () => {
  const request = (finish, content = "合成回复", extra = "") => {
    const wire = `data: ${JSON.stringify({
      choices: [
        {
          delta: { content },
          finish_reason: finish,
        },
      ],
    })}\n\n${extra}`
    const ai = new AI(
      async () =>
        new Response(wire, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    )
    ai.configure({ url: "https://synthetic.example/v1", model: "fixture" })
    return ai.chatStream([
      { role: "user", content: "问题" },
    ])
  }
  assert.equal((await request("stop")).reply, "合成回复")
  await assert.rejects(request(null), /回复中断/)
  await assert.rejects(request("length"), /过长/)
  await assert.rejects(request("content_filter"), /未返回完整/)
  assert.equal((await request("stop", "文".repeat(40000))).reply.length, 40000)
  await assert.rejects(request("stop", "文".repeat(40001)), /过长/)
  await assert.rejects(request(null, "文".repeat(40001), "data: broken\n\n"), /过长/)
  assert.equal((await request(null, "结束", "data: [DONE]\n\ndata: broken\n\n")).reply, "结束")
})
test("chat markdown escapes HTML and displays headings, lists and code safely", () => {
  const html = markdown("# 标题\n- 条目\n**重点**\n```js\n<img src=x onerror=alert(1)>\n```")
  assert(html.includes("<h3>标题</h3>"))
  assert(html.includes("<li>条目</li>"))
  assert(html.includes("<strong>重点</strong>"))
  assert(!html.includes("<img"))
  assert(html.includes("&lt;img"))
})
test("chat markdown preserves the relative levels of main and subsection headings", () => {
  const html = markdown("# 主标题\n## 分节\n### 小节")
  assert.match(html, /<h3>主标题<\/h3><h4>分节<\/h4><h5>小节<\/h5>/)
})

function configuredChat(fetcher) {
  const ai = new AI(fetcher)
  ai.configure({ url: "https://synthetic.example/v1", model: "fixture" })
  return ai
}
test("HTTP errors discard the response body and never repeat provider details", async () => {
  for (const status of [400, 401, 403, 404, 413, 429, 500, 503]) {
    let read = false
    let cancelled = false
    const ai = configuredChat(async () => ({
      ok: false,
      status,
      body: {
        async cancel() {
          cancelled = true
        },
      },
      async json() {
        read = true
        return {
          error: { message: "private provider text" },
        }
      },
    }))
    const error = e =>
      e.message.startsWith(`模型接口返回 HTTP ${status}`)
      && !e.message.includes("private provider text")
    await assert.rejects(ai.chatTurn([]), error)
    assert.equal(read, false)
    assert.equal(cancelled, true)
    cancelled = false
    await assert.rejects(ai.complete([]), error)
    assert.equal(cancelled, true)
  }
})
test("model transport and invalid JSON errors do not include upstream content", async () => {
  const detail = "sensitive response fixture"
  const cases = [
    [
      async () => {
        throw new Error(detail)
      },
      /模型连接失败/,
    ],
    [
      async () => new Response(`<html>${detail}`),
      /未返回 JSON/,
    ],
    [
      async () =>
        Response.json({
          error: { message: detail },
        }),
      /模型服务返回错误/,
    ],
    [
      async () => Response.json(null),
      /模型.*格式异常/,
    ],
    [
      async () =>
        new Response(null, {
          headers: { "content-type": "text/event-stream" },
        }),
      /模型回复中断/,
    ],
    [
      async () =>
        new Response("data: null\n\n", {
          headers: { "content-type": "text/event-stream" },
        }),
      /模型流式响应格式异常/,
    ],
    [
      async () =>
        new Response(`data: {"error":{"message":"${detail}"}}\n\n`, {
          headers: { "content-type": "Text/Event-Stream; charset=utf-8" },
        }),
      /模型服务返回错误/,
    ],
  ]
  for (const [fetcher, expected] of cases) {
    await assert.rejects(
      configuredChat(fetcher).chatTurn([]),
      e => expected.test(e.message) && !e.message.includes(detail),
    )
  }
})
test("a broken stream keeps the received text and releases its reader without forwarding network errors", async () => {
  let index = 0
  let response
  const ai = configuredChat(
    async () =>
      (response = new Response(
        new ReadableStream({
          pull(controller) {
            if (index++) {
              controller.error(new Error("private transport detail"))
            }
            else {
              controller.enqueue(
                new TextEncoder().encode(
                  "data: {\"choices\":[{\"delta\":{\"content\":\"已收到前半段\"}}]}\n\n",
                ),
              )
            }
          },
        }),
        {
          headers: { "content-type": "text/event-stream" },
        },
      )),
  )
  const pieces = []
  await assert.rejects(
    ai.chatTurn([], {
      onDelta: part => pieces.push(part),
    }),
    e => /模型回复中断/.test(e.message) && !e.message.includes("private"),
  )
  assert.deepEqual(pieces, ["已收到前半段"])
  assert.equal(response.body.locked, false)
})
test("mixed-case event streams are parsed and late provider errors cannot complete a reply", async () => {
  const chat = text =>
    configuredChat(
      async () =>
        new Response(text, {
          headers: { "content-type": "Text/Event-Stream; Charset=UTF-8" },
        }),
    ).chatTurn([])
  const start = "data: {\"choices\":[{\"delta\":{\"content\":\"测试\"}}]}\n\n"
  assert.equal((await chat(`${start}data: [DONE]\n\n`)).reply, "测试")
  await assert.rejects(
    chat(`${start}data: {"error":{"message":"late error"}}\n\n`),
    /模型服务返回错误/,
  )
})

test("malformed tool or image structures do not expose native errors and missing optional image parts stay harmless", async () => {
  const chat = message =>
    configuredChat(async () =>
      Response.json({
        choices: [
          { message },
        ],
      }),
    ).chatTurn([])
  for (const message of [
    { tool_calls: {} },
    {
      tool_calls: [null],
    },
    {
      images: { url: "invalid" },
    },
    {
      tool_calls: [
        {
          function: { arguments: {} },
        },
      ],
    },
  ]) {
    await assert.rejects(chat(message), /模型响应格式异常/)
  }
  assert.equal(
    (
      await chat({
        content: [
          null,
          { type: "text", text: "有效文本" },
        ],
        images: [null],
      })
    ).reply,
    "有效文本",
  )
})
test("the in-app stream localizes an unexpected transport failure while retaining the received text", async () => {
  let index = 0
  const data = new Response(
    new ReadableStream({
      pull(controller) {
        if (index++)
          controller.error(new TypeError("network failed"))
        else controller.enqueue(new TextEncoder().encode("{\"delta\":\"已收到的内容\"}\n"))
      },
    }),
  )
  const values = []
  await assert.rejects(
    readStream(data, part => values.push(part)),
    /回复中断/,
  )
  assert.deepEqual(values, ["已收到的内容"])
  assert.equal(data.body.locked, false)
})
