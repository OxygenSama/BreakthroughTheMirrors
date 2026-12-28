const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { readChatRequest, needsChatSearch } = require("../lib/chat-search-intent.cjs")
const { runChatTools, sourcesForReply } = require("../lib/chat-tools.cjs")
const { rank, normalizeQuery } = require("../lib/search-relevance.cjs")
const { search } = require("../lib/web-search.cjs")

const library = [
  {
    title: "星港图书馆读者服务指南（2023 年修订版）",
    url: "https://lib.xingang.example/guide/2023",
    snippet: "星港图书馆 研讨间预约，每次可提前 14 天。此版已失效。",
  },
  {
    title: "东港图书馆 2026 年读者服务指南",
    url: "https://lib.donggang.example/guide",
    snippet: "研讨间预约须知，可提前 10 天预约。",
  },
  {
    title: "星港图书馆读者服务指南（2026 年修订版）",
    url: "https://lib.xingang.example/guide/2026",
    snippet:
      "星港图书馆 2026 年修订版。第三章 研讨间预约。读者可于使用日前 7 天起预约，每日 8 点开放。",
  },
  {
    title: "2026年读者服务指南修订版下载",
    url: "https://articles.example/misc",
    snippet: "公共图书馆使用须知和博物馆读者指南汇总。",
  },
  {
    title: "城市漫游：星港图书馆门口的新餐馆",
    url: "https://blog.example/dinner",
    snippet: "附近有哪些美食？2026 年更新。",
  },
]
const query = "星港图书馆 读者服务指南 2026年修订版 研讨间预约"
test("specificity rejects near names, expired revisions and unrelated pages with a shared name", () => {
  assert.deepEqual(rank(library, query), [library[2]])
  assert.deepEqual(rank(library, "\"星港图书馆读者服务指南\" 2026年修订版 研讨间预约 提前"), [
    library[2],
  ])
  assert.deepEqual(rank(library, "《星港图书馆读者服务指南》 2025年修订版"), [])
  assert.deepEqual(rank(library, `site:xingang.example ${query}`), [library[2]])
  assert.deepEqual(rank(library, `site:ang.example ${query}`), [])
})
test("quotes do not cross title/snippet boundaries, English terms match words and units cannot silently change", () => {
  const results = [
    { url: "https://example.org/1", title: "Unit 2: Road", snippet: "Trip with friends" },
    { url: "https://example.org/2", title: "Unit 3: Road trip", snippet: "friends" },
    { url: "https://example.org/3", title: "Unit 2: Road trip", snippet: "friends" },
  ]
  assert.deepEqual(rank(results, "\"Road trip\" Unit 2"), [results[2]])
  assert.deepEqual(rank(results, "end"), [])
  assert.deepEqual(
    rank([
      { ...results[0], title: "课本 第三版 Reading" },
    ], "课本 第四版 Reading"),
    [],
  )
})
test("RSS ranking runs before the six-result cutoff and deduplicates tracking variants", async () => {
  const spam = Array.from({ length: 7 }, (_, i) => ({
    url: `https://example.org/${i}`,
    title: "dance",
    snippet: "road",
  }))
  const keep = { url: "https://docs.example/book", title: "Road Trip", snippet: "friends" }
  const reply = await search("road trip friends", {
    fetcher: async () =>
      new Response(
        `<rss>${[
          ...spam,
          keep,
          { ...keep, url: `${keep.url}?utm_source=index#4` },
        ]
          .map(
            ({ url, title, snippet }) =>
              `<item><title>${title}</title><link>${url}</link><description>${snippet}</description></item>`,
          )
          .join("")}</rss>`,
      ),
  })
  assert.deepEqual(reply.sources, [keep])
})
test("tool inputs protect private strings before sending a query", async () => {
  let calls = 0
  for (const q of [
    "staff@example.org",
    "test bearer placeholder",
    "访问 https://example.test/?k=111",
    `电话 13${"0".repeat(9)}`,
    `token github_pat_${"z".repeat(25)}`,
  ]) {
    await assert.rejects(
      search(q, {
        fetcher: async () => {
          calls++
        },
      }),
      /个人信息或凭据/,
    )
  }
  assert.equal(calls, 0)
  assert.equal(normalizeQuery(" “A B”  +  ２０２６ "), "\"A B\" 2026")
})
test("transform and explicit offline instructions stay offline despite unrelated prior requests", () => {
  for (const current of [
    "翻译：road trip",
    "改写以下英文",
    "不要再联网查证",
    "Please answer without searching the web",
    "Do not use the internet",
    "Don’t browse",
  ]) {
    assert.equal(
      needsChatSearch(
        readChatRequest([
          { role: "user", content: "请联网搜索听力答案" },
          { role: "user", content: current },
        ]),
      ),
      false,
      current,
    )
  }
  assert.equal(needsChatSearch({ text: "请总结这篇文章，并联网核实其来源" }), true)
})
test("results sent to the UI follow the actual cited URLs with no fabricated sources", () => {
  const history = [
    { sources: library },
    {
      sources: [library[2]],
    },
  ]
  assert.deepEqual(sourcesForReply(history, `指南 [详情](${library[2].url})`), [library[2]])
  assert.deepEqual(sourcesForReply(history, "[其他](https://unrelated.example)"), [])
  assert.deepEqual(sourcesForReply(history, "未能核实本题。"), [])
  assert.deepEqual(sourcesForReply(history, "简短回答"), library.slice(0, 3))
})
test("empty searches expose an actionable tool error and normalized repeated requests reuse one lookup", async () => {
  let n = 0
  let lookups = 0
  const call = (id, query) => ({
    type: "function",
    function: {
      name: "web_search",
      arguments: JSON.stringify({ query }),
    },
    id,
  })
  const result = await runChatTools({
    messages: [
      { role: "system", content: "s" },
      { role: "user", content: "q" },
    ],
    search: async q => ({
      query: q,
      sources: ++lookups === 1
        ? []
        : [library[2]],
    }),
    request: async (messages) => {
      if (!n++) {
        return {
          reply: "",
          toolCalls: [
            call("one", "test"),
            call("two", "guide 2026"),
            call("three", "GUIDE    ２０２６"),
          ],
        }
      }
      assert.match(messages.at(-3).content, /没有获得本次检索结果/)
      assert.match(messages.at(-3).content, /保留主体和关键限定词/)
      assert.match(messages.at(-3).content, /不可放宽用户指定的来源和版本/)
      assert.equal(messages.at(-1).content, messages.at(-2).content)
      return { reply: "ok" }
    },
  })
  assert.equal(lookups, 2)
  assert.equal(result.searches.length, 1)
})
test("self-contained classroom work does not trigger a second extraction or an unrelated textbook search", async () => {
  let requests = 0
  const client = new AI(async () => {
    requests++
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ sufficient: true, textbook: "数学", queries: [] }),
          },
        },
      ],
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const evidence = await client.classroomEvidence(
    {
      role: "user",
      content: [
        { type: "text", text: "2 + 3 = ?" },
      ],
    },
    () => assert.fail("unexpected search"),
    new AbortController().signal,
    null,
    null,
    {},
  )
  assert.match(evidence.text, /材料已足够/)
  assert.equal(requests, 1)
})
test("assignment answers support plain-text blanks while rejecting missing, repeated or displaced keys", async () => {
  let answers
  const client = new AI(async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ answers }),
          },
        },
      ],
    }),
  )
  client.configure({ url: "https://example.test/v1", model: "test" })
  const questions = [
    { id: "1", type: 4, body: "[Blank 1] and [Blank 2]" },
    { id: "2", type: 4, body: "[Blank 1]" },
  ]
  answers = [
    {
      id: "1",
      answer: { 1: "blue", 2: "green" },
    },
    {
      id: "2",
      answer: { 1: "red" },
    },
  ]
  const result = await client.answerAssignment(questions, [], { webSearch: true })
  assert.deepEqual(
    result.map(row => row.result),
    answers.map(row => row.answer),
  )
  for (const bad of [
    { 1: "x" },
    { 0: "x", 1: "y" },
    { 1: "a", 3: "b" },
  ]) {
    answers[0].answer = bad
    await assert.rejects(client.answerAssignment(questions), /模型填空/)
  }
  answers[0].id = "2"
  await assert.rejects(client.answerAssignment(questions), /编号/)
})
