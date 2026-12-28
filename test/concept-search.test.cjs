"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { searchConcept } = require("../lib/concept-search.cjs")
const { conceptPassage, searchScope } = require("../lib/search-relevance.cjs")
const { search } = require("../lib/web-search.cjs")

const query = "Foucault pendulum latitude precession angular velocity"
const title = "Foucault pendulum"
const content
  = "The precession of a Foucault pendulum depends on latitude. Its angular velocity varies with the sine of the latitude."
const page = {
  ns: 0,
  pageid: 7,
  title,
  extract: content,
}
function packet(p) {
  return Response.json({
    query: {
      pages: [p],
    },
  })
}
const empty = () => new Response("<rss><channel /></rss>")
function engines(onReference, primary = empty) {
  return async (url, options) =>
    url.hostname.endsWith(".wikipedia.org")
      ? onReference(url, options)
      : primary(url, options)
}

test("a concept lookup is optional, limited to a single encyclopedia entry and the original short terms", async () => {
  const calls = []
  const fetcher = engines((url, options) => {
    calls.push({ url, options })
    return packet(page)
  })
  const result = await search(query, { fetcher })
  assert.equal(calls.length, 1)
  const [{ url, options }] = calls
  assert.equal(url.origin, "https://en.wikipedia.org")
  assert.equal(url.pathname, "/w/api.php")
  assert.equal(url.searchParams.get("gsrsearch"), query)
  assert.equal(url.searchParams.get("gsrlimit"), "1")
  assert.equal(url.searchParams.get("gsrnamespace"), "0")
  assert.equal(url.searchParams.get("explaintext"), "1")
  assert.equal(options.redirect, "error")
  assert.equal(options.credentials, "omit")
  assert.equal(Object.keys(options.headers).length, 2)
  assert.match(options.headers["User-Agent"], /desktop study application/)
  assert.deepEqual(result.sources, [
    {
      title,
      url: "https://en.wikipedia.org/wiki/Foucault_pendulum",
      snippet: content,
      excerpt: content,
    },
  ])
})

test("Chinese concept search selects simplified text and encodes only the returned title", async () => {
  const calls = []
  const fetcher = engines((url) => {
    calls.push(url)
    return packet({
      ...page,
      title: "单摆",
      extract: "单摆在小角度时，周期与摆长的平方根成正比。周期公式与重力加速度有关。",
    })
  })
  const result = await search("单摆 小角度 周期 公式 摆长", { fetcher })
  assert.equal(calls[0].origin, "https://zh.wikipedia.org")
  assert.equal(calls[0].searchParams.get("variant"), "zh-hans")
  assert.equal(result.sources[0].url, `https://zh.wikipedia.org/wiki/${encodeURIComponent("单摆")}`)
})

test("a useful ordinary result takes precedence over the encyclopedia", async () => {
  let calls = 0
  const result = await search(query, {
    fetcher: engines(
      () => {
        calls++
        return packet(page)
      },
      () =>
        new Response(
          `<rss><channel><item><title>${title}</title><link>https://science.example/article</link>`
          + `<description>${content}</description></item></channel></rss>`,
        ),
    ),
  })
  assert.equal(result.sources[0].url, "https://science.example/article")
  assert.equal(calls, 0)
})

test("no additional source is contacted for constrained, private, quoted exercise or non-concept queries", async () => {
  const calls = []
  const fetcher = engines((url) => {
    calls.push(url)
    return packet(page)
  })
  for (const [q, scope] of [
    [
      query,
      searchScope("Only use science.example for this question"),
    ],
    [
      query,
      searchScope("教育部公布的官方文件"),
    ],
    [
      query,
      searchScope("Python 3.11 的官方文档"),
    ],
    [
      query,
      searchScope("Electron v20.2.0"),
    ],
    [`${query} site:science.example`],
    ["\"velocity\" \"angular\""],
    ["\"biology\" angular velocity textbook"],
    ["https://science.example/velocity"],
    ["physics student contact information"],
    ["physics exercise number ten"],
    ["geometry homework"],
    ["单摆周期公式 听力录音"],
    ["大学物理 课件"],
    ["整篇原文 几何"],
    ["A2026 Physics v2"],
    ["angular velocity user@example.org"],
    ["open the local file"],
  ]) {
    await assert.rejects(search(q, { fetcher, scope }))
  }
  assert.equal(calls.length, 0)
})

test("the excerpt must match the topic and its properties in one continuous passage", () => {
  const unrelated = "A monument to the scientist was built in a small town. ".repeat(27)
  assert.equal(conceptPassage("Latitude", content, query), undefined)
  assert.equal(
    conceptPassage(title, "The Foucault pendulum is displayed in the exhibition hall.", query),
    undefined,
  )
  assert.equal(
    conceptPassage(
      title,
      `Foucault pendulum latitude. ${unrelated}The angular velocity of precession.`,
      query,
    ),
    undefined,
  )
  const article = `${unrelated + content} ${unrelated}`
  const excerpt = conceptPassage(title, article, query)
  assert.ok(article.includes(excerpt))
  assert.ok(excerpt.length <= 880)
  assert.ok(excerpt.includes(content))
  assert.equal(conceptPassage(title, "a".repeat(2000), query), undefined)
})

test("unexpected status, origin, MIME, size, API failures and irrelevant pages cannot become evidence", async () => {
  const changed = packet(page)
  const redirect = packet(page)
  Object.defineProperty(changed, "url", { value: "https://other.example/article" })
  Object.defineProperty(redirect, "redirected", { value: true })
  const invalid = [
    changed,
    redirect,
    new Response("{}", { status: 503 }),
    new Response("{", {
      headers: { "content-type": "application/json" },
    }),
    new Response(
      JSON.stringify({
        query: {
          pages: [page],
        },
      }),
      {
        headers: { "content-type": "application/json-patch+json" },
      },
    ),
    new Response("{}", {
      headers: {
        "content-type": "application/json",
        "content-length": String(768 * 1024 + 1),
      },
    }),
    Response.json({
      error: { code: "busy" },
      query: {
        pages: [page],
      },
    }),
    packet({ ...page, extract: content + " ".repeat(768 * 1024) }),
    ...[
      { ns: 1 },
      { pageid: 0 },
      { title: "../archive" },
      { title: "Article:Physics" },
      { title: "Other topic" },
      { title: "Foucault pendulum#test" },
      { title: "Foucault pendulum<script>" },
      { extract: "" },
      { extract: "Nothing relevant." },
    ].map(data =>
      packet({
        ...page,
        ...data,
      }),
    ),
  ]
  for (const response of invalid) {
    await assert.rejects(
      search(query, {
        fetcher: engines(() => response),
      }),
      { code: "NO_SEARCH_RESULTS" },
    )
  }
})

test("a canceled reference lookup stops immediately and never returns a partial answer", async () => {
  const ac = new AbortController()
  const fetcher = engines(
    (url, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        ac.abort(new Error("cancel requested"))
      }),
  )
  await assert.rejects(search(query, { signal: ac.signal, fetcher }), /cancel requested/)
})

test("in-flight calls and throttling prevent duplicate requests without repeated retries", async () => {
  const { promise, resolve } = Promise.withResolvers()
  let calls = 0
  const fetcher = () => {
    calls++
    return promise
  }
  const settings = { signal: new AbortController().signal, fetcher }
  const first = searchConcept(query, null, settings)
  assert.deepEqual(await searchConcept(query, null, settings), [])
  resolve(
    new Response("busy", {
      status: 429,
      headers: { "retry-after": "90" },
    }),
  )
  assert.deepEqual(await first, [])
  assert.deepEqual(await searchConcept(query, null, settings), [])
  assert.equal(calls, 1)
})
test("similar vector operations are distinguished before selecting one reference, then filtered with the full query", async () => {
  const q = "向量点积 夹角 余弦 公式"
  const topic = {
    ...page,
    title: "点积",
    extract: "向量的点积可以通过两向量长度与夹角余弦计算。公式也可由投影推导。",
  }
  for (const item of [
    topic,
    { ...topic, title: "叉积" },
    { ...topic, extract: "点积这个条目正在编写中。" },
  ]) {
    const calls = []
    const fetcher = engines((url) => {
      calls.push(url.searchParams.get("gsrsearch"))
      return packet(item)
    })
    if (item === topic) {
      const result = await search(q, { fetcher })
      assert.equal(result.query, q)
      assert.equal(result.sources[0].title, topic.title)
    }
    else {
      await assert.rejects(search(q, { fetcher }))
    }
    assert.deepEqual(calls, ["点积"])
  }
})
test("a quoted or comparative vector query keeps its terms together", async () => {
  for (const query of [
    "\"dot product\" vectors cosine angle",
    "dot product cross product vector angle",
    "dot product vectors cosine angle",
  ]) {
    const queries = []
    const fetcher = engines((url) => {
      queries.push(url.searchParams.get("gsrsearch"))
      return packet({
        ...page,
        title: "Dot product",
        extract: "A dot product of vectors uses the cosine of the angle.",
      })
    })
    await search(query, { fetcher }).catch(() => {})
    assert.deepEqual(queries, [
      query.startsWith("dot product vectors")
        ? "dot product"
        : query,
    ])
  }
})
