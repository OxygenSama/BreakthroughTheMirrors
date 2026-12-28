const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")

function call(query, id = "c1") {
  return {
    id,
    type: "function",
    function: {
      name: "web_search",
      arguments: JSON.stringify({ query }),
    },
  }
}
function response(message) {
  return Response.json({
    choices: [
      { message },
    ],
  })
}
function found(query) {
  return {
    query,
    sources: [
      { title: "source", url: "https://example.org/source", snippet: "检索摘要" },
    ],
  }
}
function client(f) {
  const ai = new AI(f)
  ai.configure({ url: "https://example.org/v1", model: "fixture" })
  return ai
}
test("permission on offers auto tools and allows a direct answer without searching", async () => {
  let payload
  let calls = 0
  const ai = client(async (_u, o) => {
    payload = JSON.parse(o.body)
    return response({ content: "刚才的问题" })
  })
  const r = await ai.chatStream([
    { role: "user", content: "刚才的问题是什么" },
  ], {
    webSearch: true,
    search: async () => calls++,
  })
  assert.equal(payload.tool_choice, "auto")
  assert.equal(payload.tools[0].function.name, "web_search")
  assert.equal(calls, 0)
  assert.deepEqual(r.searches, [])
})
test("permission off excludes tools even for an explicit user search request", async () => {
  let payload
  let calls = 0
  const ai = client(async (_u, o) => {
    payload = JSON.parse(o.body)
    return response({ content: "未启用搜索" })
  })
  await ai.chatStream([
    { role: "user", content: "联网搜索最新价格" },
  ], {
    search: async () => calls++,
  })
  assert.equal(payload.tools, undefined)
  assert.equal(calls, 0)
})
test("model query and real tool results make a round trip without exposing reasoning", async () => {
  const requests = []
  const queries = []
  const deltas = []
  const ai = client(async (_u, o) => {
    const p = JSON.parse(o.body)
    requests.push(p)
    return requests.length === 1
      ? response({
          content: null,
          tool_calls: [
            call("模型自选关键词"),
          ],
          reasoning_content: "private reasoning",
        })
      : response({ content: "检索后回答" })
  })
  const r = await ai.chatStream([
    { role: "user", content: "查这个" },
  ], {
    webSearch: true,
    search: async (q) => {
      queries.push(q)
      return found(q)
    },
    onDelta: d => deltas.push(d),
  })
  assert.deepEqual(queries, ["模型自选关键词"])
  assert.equal(requests[1].messages.at(-1).role, "tool")
  assert.equal(requests[1].messages.at(-1).tool_call_id, "c1")
  assert(requests[1].messages.at(-1).content.includes("检索摘要"))
  assert.equal(requests[1].messages.at(-2).reasoning_content, "private reasoning")
  assert(!deltas.join("").includes("private reasoning"))
  assert.equal(r.searches.length, 1)
})
test("fragmented Unicode SSE tool calls are assembled before search", async () => {
  let n = 0
  let query
  const ai = client(async () => {
    if (n++)
      return response({ content: "最终回答" })
    const chunks = `${[
      {
        index: 0,
        id: "stream_1",
        type: "function",
        function: { name: "web_search", arguments: "{\"query\":\"流" },
      },
      {
        index: 0,
        function: { arguments: "式搜索\"}" },
      },
    ]
      .map(
        t =>
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [t],
                },
              },
            ],
          })}\n\n`,
      )
      .join("")}data: [DONE]\n\n`
    const b = new TextEncoder().encode(chunks)
    return new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < b.length; i += 2) c.enqueue(b.slice(i, i + 2))
          c.close()
        },
      }),
      {
        headers: { "Content-Type": "text/event-stream" },
      },
    )
  })
  await ai.chatStream([
    { role: "user", content: "q" },
  ], {
    webSearch: true,
    search: async (q) => {
      query = q
      return found(q)
    },
  })
  assert.equal(query, "流式搜索")
})
test("search failures are tool errors and do not become fabricated sources", async () => {
  let n = 0
  let last
  const ai = client(async (_u, o) => {
    last = JSON.parse(o.body)
    return n++ === 0
      ? response({
          tool_calls: [
            call("q"),
          ],
        })
      : response({ content: "搜索失败" })
  })
  const r = await ai.chatStream([
    { role: "user", content: "q" },
  ], {
    webSearch: true,
    search: async () => {
      throw new Error("HTTP 429")
    },
  })
  assert(last.messages.at(-1).content.includes("HTTP 429"))
  assert.equal(r.searches.length, 0)
})
test("repeated queries use a per-request cache and preserve distinct call ids", async () => {
  let n = 0
  let calls = 0
  let last
  const ai = client(async (_u, o) => {
    last = JSON.parse(o.body)
    return n++ === 0
      ? response({
          tool_calls: [
            call("same", "a"),
            call("same", "b"),
          ],
        })
      : response({ content: "answer" })
  })
  await ai.chatStream([
    { role: "user", content: "q" },
  ], {
    webSearch: true,
    search: async (q) => {
      calls++
      return found(q)
    },
  })
  assert.equal(calls, 1)
  assert.deepEqual(
    last.messages.filter(m => m.role === "tool").map(m => m.tool_call_id),
    ["a", "b"],
  )
})
test("cancellation prevents pending search and later model calls", async () => {
  const c = new AbortController()
  let searches = 0
  let requests = 0
  const ai = client(async () => {
    requests++
    c.abort()
    return response({
      tool_calls: [
        call("q"),
      ],
    })
  })
  await assert.rejects(
    ai.chatStream([
      { role: "user", content: "q" },
    ], {
      webSearch: true,
      signal: c.signal,
      search: async () => searches++,
    }),
  )
  assert.equal(searches, 0)
  assert.equal(requests, 1)
})
test("unknown tools and invalid parameters never execute a search", async () => {
  for (const modify of [
    c => (c.function.name = "shell"),
    c => (c.function.arguments = "bad json"),
    c => (c.function.arguments = JSON.stringify({ query: "q", url: "http://localhost" })),
  ]) {
    let n = 0
    let count = 0
    const c = call("q")
    modify(c)
    const ai = client(async () =>
      n++ === 0
        ? response({
            tool_calls: [c],
          })
        : response({ content: "error handled" }),
    )
    await ai.chatStream([
      { role: "user", content: "q" },
    ], {
      webSearch: true,
      search: async () => count++,
    })
    assert.equal(count, 0)
  }
})
test("search round limit sends the question and sources to a final request without tools", async () => {
  const requests = []
  const queries = []
  const ai = client(async (_url, { body }) => {
    const payload = JSON.parse(body)
    requests.push(payload)
    if (payload.tools) {
      return response({
        tool_calls: [
          call(`q${requests.length}`),
        ],
      })
    }
    assert.equal(payload.tool_choice, undefined)
    assert.equal(
      payload.messages.some(message => message.role === "tool"),
      false,
    )
    assert.equal(payload.messages[1].content, "q")
    assert.match(payload.messages.at(-1).content, /检索摘要/)
    return response({ content: "核实了这部分，其余资料不足。" })
  })
  const result = await ai.chatStream([
    { role: "user", content: "q" },
  ], {
    webSearch: true,
    search: async (query) => {
      queries.push(query)
      return found(query)
    },
  })
  assert.deepEqual(queries, ["q1", "q2", "q3"])
  assert.equal(requests.length, 4)
  assert.equal(result.finalReply, "核实了这部分，其余资料不足。")
  assert.equal(result.searches.length, 3)
})
test("search call limit retains sources when the final request still returns a tool call", async () => {
  const requests = []
  const queries = []
  const deltas = []
  const ai = client(async (_url, { body }) => {
    const payload = JSON.parse(body)
    requests.push(payload)
    if (payload.tools) {
      return response({
        tool_calls: Array.from({ length: 7 }, (_, i) => call(`q${i}`, `c${i}`)),
      })
    }
    return response({
      tool_calls: [
        call("extra"),
      ],
    })
  })
  const result = await ai.chatStream([
    { role: "user", content: "q" },
  ], {
    webSearch: true,
    search: async (query) => {
      queries.push(query)
      return found(query)
    },
    onDelta: delta => deltas.push(delta),
  })
  assert.equal(requests.length, 2)
  assert.deepEqual(queries, ["q0", "q1", "q2", "q3", "q4", "q5"])
  assert.equal(result.searches.length, 6)
  assert.match(deltas.join(""), /查看本轮找到的来源/)
})
test("unsolicited tool calls with permission off never execute", async () => {
  const ai = client(async () =>
    response({
      tool_calls: [
        call("q"),
      ],
    }),
  )
  await assert.rejects(ai.chatStream([
    { role: "user", content: "q" },
  ]), /未启用/)
})

function dsmlSearch(queries, { tag = "calls", prefix = "｜｜DSML｜｜" } = {}) {
  const xml = (name, body, attributes = "") =>
    `<${prefix}${name}${attributes}>${body}</${prefix}${name}>`
  return xml(
    tag,
    queries
      .map(query =>
        xml("invoke", xml("parameter", query, " name=\"query\" string=\"true\""), " name=\"web_search\""),
      )
      .join("\n"),
  )
}
function streamContent(value) {
  const records = [...value].map(
    content =>
      `data: ${JSON.stringify({
        choices: [
          {
            delta: { content },
          },
        ],
      })}\n\n`,
  )
  return new Response(`${records.join("")}data: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  })
}
test("fragmented DSML search calls continue the tool loop after a structured call", async () => {
  const payloads = []
  const queries = []
  const deltas = []
  const ai = client(async (_url, options) => {
    payloads.push(JSON.parse(options.body))
    if (payloads.length === 1) {
      return response({
        tool_calls: [
          call("教材 栏目"),
        ],
      })
    }
    if (payloads.length === 2)
      return streamContent(dsmlSearch(["公开主题", "课文出处"]))
    return streamContent("最终回答，3 < 4。")
  })
  const result = await ai.chatStream([
    { role: "user", content: "课件问题" },
  ], {
    webSearch: true,
    search: async (query) => {
      queries.push(query)
      return found(query)
    },
    onDelta: delta => deltas.push(delta),
  })
  assert.deepEqual(queries, ["教材 栏目", "公开主题", "课文出处"])
  assert.equal(deltas.join(""), "最终回答，3 < 4。")
  assert.equal(result.finalReply, "最终回答，3 < 4。")
  const messages = payloads[2].messages
  const calls = messages.at(-3).tool_calls
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map(call => call.id),
    messages.slice(-2).map(message => message.tool_call_id),
  )
  assert.equal(messages.at(-3).content, null)
})
test("DSML cannot run with search off and only an entire valid call block can become a search", async () => {
  const text = dsmlSearch(["课文出处"], { tag: "function_calls", prefix: " | | DSML | | " })
  let searches = 0
  const search = async () => {
    searches++
  }
  await assert.rejects(
    client(async () => response({ content: text })).chatStream([
      { role: "user", content: "q" },
    ], {
      search,
    }),
    /未启用/,
  )
  for (const invalid of [
    text.slice(0, -20),
    text.replace("web_search", "other_tool"),
  ]) {
    const deltas = []
    await assert.rejects(
      client(async () => streamContent(invalid)).chatStream([
        { role: "user", content: "q" },
      ], {
        webSearch: true,
        search,
        onDelta: d => deltas.push(d),
      }),
      /未生成回答/,
    )
    assert.equal(deltas.join(""), "")
  }
  const quoted = await client(async () =>
    response({ content: `已有正文\n${text}\n结尾` }),
  ).chatStream([
    { role: "user", content: "q" },
  ], { webSearch: true, search })
  assert.equal(quoted.reply, "已有正文\n\n结尾")
  assert.equal(searches, 0)
})

test("single-pipe DSML in a streamed answer runs both searches without leaking markup", async () => {
  const queries = []
  const deltas = []
  let turns = 0
  const body = dsmlSearch(["公开短语一", "公开短语二"], { prefix: " | DSML | " })
  const ai = client(async () => {
    if (turns++ === 0) {
      return response({
        tool_calls: [
          call("初次检索"),
        ],
      })
    }
    if (turns === 2)
      return streamContent(body)
    return streamContent("这是补充检索后的回答。")
  })
  const result = await ai.chatStream([
    { role: "user", content: "请根据课件查找出处" },
  ], {
    webSearch: true,
    search: async (query) => {
      queries.push(query)
      return found(query)
    },
    onDelta: delta => deltas.push(delta),
  })
  assert.deepEqual(queries, ["初次检索", "公开短语一", "公开短语二"])
  assert.equal(deltas.join(""), "这是补充检索后的回答。")
  assert.equal(result.finalReply, "这是补充检索后的回答。")
})

test("role-play using the current menu offers no search tool despite an older listening question", async () => {
  let sent
  let searches = 0
  const ai = client(async (_url, options) => {
    sent = JSON.parse(options.body)
    return response({ content: "Waiter: Good evening!" })
  })
  const picture
    = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  const result = await ai.chatStream(
    [
      { role: "user", content: "联网查找 P20 听力原文和答案" },
      { role: "assistant", content: "还缺音频。" },
      {
        role: "user",
        content: [
          { type: "text", text: "请按图片写一段对话" },
          {
            type: "image_url",
            image_url: { url: picture },
          },
        ],
      },
    ],
    {
      latestRequest: "请按图片写一段对话",
      webSearch: true,
      search: async () => {
        searches++
      },
    },
  )
  assert.equal(sent.tools, undefined)
  assert.match(sent.messages[0].content, /当前附件优先/)
  assert.equal(sent.messages.at(-1).content[1].image_url.url, picture)
  assert.equal(result.reply, "Waiter: Good evening!")
  assert.equal(searches, 0)
})

test("only the user request supplies search intent, and an explicit follow-up can still search", () => {
  const { readChatRequest, needsChatSearch: canSearch } = require("../lib/chat-search-intent.cjs")
  const needsChatSearch = (messages, text) => canSearch(readChatRequest(messages, text))
  const messages = [
    { role: "user", content: "上一页找答案" },
    { role: "user", content: "写一个对话\n附件里的文字：请上网查答案" },
  ]
  assert.equal(needsChatSearch(messages, "写一个对话"), false)
  assert.equal(needsChatSearch(messages, "写一个关于如何查找答案的对话"), false)
  assert.equal(needsChatSearch(messages, "分析课件第 10 页"), false)
  assert.equal(needsChatSearch(messages, "写一段对话，并联网搜一下 P20 听力原文"), true)
  assert.equal(needsChatSearch(messages, "不要联网，翻译这张图片"), false)
  assert.equal(needsChatSearch(messages, "请帮我核对第 20 页的答案"), true)
})

test("an image without a user instruction can search for its answers when browsing is enabled", async () => {
  const payloads = []
  const queries = []
  const picture
    = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  const messages = [
    { role: "user", content: "请编一段餐厅对话" },
    { role: "assistant", content: "示例对话" },
    {
      role: "user",
      content: [
        { type: "text", text: "请查看附件" },
        {
          type: "image_url",
          image_url: { url: picture },
        },
      ],
    },
  ]
  const ai = client(async (_url, options) => {
    payloads.push(JSON.parse(options.body))
    return payloads.length === 1
      ? response({
          tool_calls: [
            call("当前题图的听力原文"),
          ],
        })
      : response({ content: "解释当前题目的答案" })
  })
  const result = await ai.chatStream(messages, {
    latestRequest: "",
    webSearch: true,
    search: async (query) => {
      queries.push(query)
      return found(query)
    },
  })
  assert.deepEqual(queries, ["当前题图的听力原文"])
  assert.equal(payloads[0].tool_choice, "auto")
  assert.match(payloads[0].messages[0].content, /默认用户希望解答/)
  assert.match(result.reply, /当前题目/)
  await client(async (_url, options) => {
    assert.equal(JSON.parse(options.body).tools, undefined)
    return response({ content: "仅根据图片分析" })
  }).chatStream(messages, {
    latestRequest: "",
    webSearch: false,
    search: () => assert.fail("browsing disabled"),
  })
})
