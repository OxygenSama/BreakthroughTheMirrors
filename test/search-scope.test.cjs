"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { needsChatSearch } = require("../lib/chat-search-intent.cjs")
const { sourcesForReply } = require("../lib/chat-tools.cjs")
const { searchScope, scopedQuery, rank } = require("../lib/search-relevance.cjs")
const { search } = require("../lib/web-search.cjs")

const request
  = "请联网查一下 Orbit.js 3.12.4 正式发布的日期。只根据 orbit.example 官方发布日志回答，给出日期和原文链接。"
const scope = searchScope(request)
const good = {
  title: "Orbit.js v3.12.4 (LTS)",
  url: "https://docs.orbit.example/releases/v3.12.4",
  snippet: "Release notes",
}
const alternatives = [
  { ...good, url: "https://mirror.example/releases/v3.12.4" },
  { ...good, url: "https://orbit.example.mirror.example/releases/v3.12.4" },
  { ...good, url: "https://fakeorbit.example/releases/v3.12.4" },
  { ...good, url: "not a URL" },
  { ...good, url: "https://orbit.example/releases/v3.12.40" },
  { title: "Orbit.js", url: "https://orbit.example/", snippet: "Welcome to Orbit.js" },
  {
    title: "Orbit.js v3.12.5",
    url: "https://orbit.example/other",
    snippet: "Changes since 3.12.4",
  },
  { title: "Orbit.js 3.12.4-rc.1", url: "https://orbit.example/beta", snippet: "Prerelease" },
  { title: "Widget 3.12.4", url: "https://orbit.example/widget", snippet: "Other project" },
]

test("a source directive applies to domains, not dotted names, files or unrelated mentions", () => {
  assert.deepEqual(scope.domains, ["orbit.example"])
  assert.equal(scope.subject, "Orbit.js")
  assert.deepEqual(
    searchScope("只参考 https://docs.alpha.example/ 和 beta.example 的内容").domains,
    ["docs.alpha.example", "beta.example"],
  )
  assert.deepEqual(searchScope("Use only docs.alpha.example or beta.example").domains, [
    "docs.alpha.example",
    "beta.example",
  ])
  assert.deepEqual(searchScope("发布记录 site:docs.alpha.example").domains, ["docs.alpha.example"])
  for (const text of [
    "只根据 Node.js 和 setup.py 回答",
    "只用 report.pdf 和 data.json",
    "翻译 docs.alpha.example 上的文字",
    "仅根据 README.md",
    "请比较以下网站：alpha.example 和 beta.example",
    "请只翻译以下网站：alpha.example 上的标题",
    "Read about the following websites: alpha.example and beta.example",
  ]) {
    assert.equal(searchScope(text), null, text)
  }
})

test("quoted source lists retain every requested site up to the next instruction", () => {
  for (const text of [
    "请仅使用以下网站：\n“alpha.example”和“beta.example”。对比其他资料的说法。",
    "只查“alpha.example”和“beta.example”，无需比较 mirror.example",
    "Please only use \"alpha.example\" and \"beta.example\".",
  ]) {
    const constraint = searchScope(text)
    assert.deepEqual(constraint?.domains, ["alpha.example", "beta.example"], text)
    assert.equal(
      scopedQuery("site:mirror.example moon data", constraint),
      "site:alpha.example OR site:beta.example moon data",
    )
  }
})

test("line wrapping preserves composition and release date intent without hiding explicit lookups", () => {
  for (const text of ["请写一段\n英语对话", "Write\r\na short story"])
    assert.equal(needsChatSearch({ text }), false, text)
  assert.equal(needsChatSearch({ text: "请写一段英语对话\n请联网查找原文" }), true)
  for (const text of [
    "查 Orbit.js 3.12.4 的发布\n日期",
    "When was Orbit.js 3.12.4\nreleased?",
    "Orbit.js 3.12.4 release\ndate",
  ])
    assert.equal(searchScope(text)?.releaseDate, true, text)
})

test("version, topic, and real host boundaries hold before ranking and when building citations", () => {
  for (const q of [
    "Orbit.js release date",
    "site:mirror.example Orbit.js v3.12.5",
    "图书馆 翻译",
    "orbit.example Orbit.js v3.12.4 release announcement",
    "Orbit.js 3.12.4 发布",
  ]) {
    const query = scopedQuery(q, scope)
    assert.match(query, /site:orbit\.example/)
    assert.match(query, /orbit\.js/i)
    assert.match(query, /3\.12\.4/)
    assert.doesNotMatch(query, /mirror|3\.12\.5|图书馆/)
    assert.equal(scopedQuery(query, scope), query)
    const sources = [...alternatives, good]
    assert.deepEqual(rank(sources, query, scope), [good])
    assert.deepEqual(sourcesForReply([
      { query, sources },
    ], `[错误](${alternatives[0].url})`), [])
    assert.deepEqual(sourcesForReply([
      { query, sources },
    ], `[正确](${good.url})`), [good])
  }
  const alias = scopedQuery("OrbitJS 3.12.4 release", scope)
  assert.deepEqual(
    sourcesForReply(
      [
        {
          query: alias,
          sources: [...alternatives, good],
        },
      ],
      `[正确](${good.url})`,
    ),
    [good],
  )
})

test("a homepage cannot stop fallback, and the reader receives only clean, matching HTTPS results", async () => {
  const feed = items =>
    new Response(
      `<rss>${items.map(s => `<item><title>${s.title}</title><link>${s.url}</link><description>${s.snippet}</description></item>`).join("")}</rss>`,
    )
  const calls = []
  const read = []
  const extras = [
    { ...good, url: "http://orbit.example/release" },
    { ...good, url: "https://orbit.example/log?k=1" },
  ]
  const result = await search("Orbit.js release date", {
    scope,
    fetcher: async (url, options) => {
      calls.push(url.searchParams.get("q"))
      assert.equal(options.credentials, "omit")
      assert.equal(options.headers.Authorization, undefined)
      return feed(calls.length === 1
        ? alternatives
        : [...extras, good])
    },
    readSources: async (sources, { anchors, signal }) => {
      read.push(...sources)
      assert.deepEqual(anchors, ["3.12.4"])
      assert.ok(signal)
      return new Map([
        [
          good.url,
          { excerpt: "2030-10-12 Orbit.js v3.12.4 released" },
        ],
      ])
    },
  })
  assert.ok(calls.length > 1)
  assert.ok(calls.every(q => q.includes("site:orbit.example") && q.includes("3.12.4")))
  assert.deepEqual(read, [good])
  assert.match(result.sources.find(s => s.url === good.url).excerpt, /2030-10-12/)
})

async function turn({ query = "图书馆翻译", sources, answer }) {
  const sent = []
  const queries = []
  const deltas = []
  const model = new AI(async (_url, options) => {
    sent.push(JSON.parse(options.body))
    const message
      = sent.length === 1
        ? {
            tool_calls: [
              {
                id: "tool1",
                type: "function",
                function: {
                  name: "web_search",
                  arguments: JSON.stringify({ query }),
                },
              },
            ],
          }
        : { content: answer }
    return Response.json({
      choices: [
        { message },
      ],
    })
  })
  model.configure({ url: "https://model.example/v1", model: "fixture" })
  const result = await model.chatStream(
    [
      { role: "user", content: "请翻译图书馆介绍。只依据 old.example。" },
      { role: "assistant", content: "Library translation" },
      { role: "user", content: request },
    ],
    {
      latestRequest: request,
      webSearch: true,
      onDelta: delta => deltas.push(delta),
      search: async (q) => {
        queries.push(q)
        return { query: q, sources }
      },
    },
  )
  assert.equal(result.reply, deltas.join(""))
  assert.equal(result.reply, result.finalReply)
  assert.equal(queries.length, sources === alternatives
    ? 2
    : 1)
  for (const q of queries) {
    assert.match(q, /site:orbit\.example/i)
    assert.doesNotMatch(q, /图书馆|old\.example|mirror\.example/)
  }
  assert.doesNotMatch(JSON.stringify(sent[0].messages), /图书馆|old\.example/)
  assert.doesNotMatch(sent[1].messages.at(-1).content, /mirror\.example|Widget|Welcome/)
  return result
}

test("a new release question ignores a previous task and keeps a date supported by the linked evidence", async () => {
  const source = { ...good, excerpt: "Released October 12, 2030 — Orbit.js 3.12.4" }
  const answer = `2030年10月12日。[发布日志](${good.url})`
  const result = await turn({
    sources: [...alternatives, source],
    answer,
  })
  assert.equal(result.reply, answer)
  assert.deepEqual(sourcesForReply(result.searches, result.reply), [source])
})

test("no match, missing dates, mismatched dates and invented links never reach the response stream", async () => {
  const date = "2031-01-09"
  const dated = { ...good, snippet: "Release 2030-10-12" }
  for (const sources of [
    alternatives,
    [good],
    [dated],
  ]) {
    const result = await turn({
      query: "site:mirror.example Orbit.js v3.12.4",
      sources,
      answer: `${date} [来源](${good.url})`,
    })
    assert.match(result.reply, /无法核实|证据不足/)
    assert.doesNotMatch(result.reply, /2031/)
    assert.equal(result.searches.length, sources === alternatives
      ? 0
      : 1)
  }
  const foreign = await turn({
    sources: [dated],
    answer: `2030-10-12 [镜像](${alternatives[0].url})`,
  })
  assert.doesNotMatch(foreign.reply, /mirror\.example/)
  assert.match(foreign.reply, /证据不足/)
})

test("failed public document reads leave only the verified search result", async () => {
  let reads = 0
  const result = await search("Orbit.js v3.12.4", {
    scope,
    fetcher: async () =>
      new Response(
        `<rss><item><title>${good.title}</title><link>${good.url}</link><description>${good.snippet}</description></item></rss>`,
      ),
    readSources: async () => {
      reads++
      throw new Error("unreachable")
    },
  })
  assert.equal(reads, 1)
  assert.deepEqual(result.sources, [good])
})

test("a model skipping the tool cannot invent a date and still gets a real source when one is available", async () => {
  const sent = []
  const queries = []
  const deltas = []
  const model = new AI(async (_url, options) => {
    sent.push(JSON.parse(options.body))
    return Response.json({
      choices: [
        {
          message: { content: "2031-02-03 [原文](https://mirror.example/fake)" },
        },
      ],
    })
  })
  model.configure({ url: "https://model.example/v1", model: "fixture" })
  const result = await model.chatStream([
    { role: "user", content: request },
  ], {
    webSearch: true,
    search: async (q) => {
      queries.push(q)
      return {
        query: q,
        sources: [good],
      }
    },
    onDelta: part => deltas.push(part),
  })
  assert.deepEqual(queries, ["site:orbit.example Orbit.js v3.12.4 release date"])
  assert.equal(sent.length, 2)
  assert.equal(sent[1].tools, undefined)
  assert.ok(sent[1].messages.at(-1).content.includes(good.url))
  assert.equal(result.reply, deltas.join(""))
  assert.doesNotMatch(result.reply, /2031|mirror/)
  assert.ok(result.reply.includes(good.url))
  assert.deepEqual(sourcesForReply(result.searches, result.reply), [good])
})

test("provided material, transformations and explicit source lookup remain distinct", () => {
  for (const text of [
    "请只根据以下材料回答问题",
    "根据附件回答这些问题",
    "请将这个表格转换为 JSON",
    "只根据 README.md 翻译",
    "Use only the provided text to answer the questions",
    "Convert the table to CSV",
  ]) {
    assert.equal(needsChatSearch({ text }), false, text)
  }
  for (const text of [request, "请根据课件查找出处", "请总结这篇文章，并联网核实其来源"])
    assert.equal(needsChatSearch({ text }), true, text)
})

test("version-specific publisher pages provide dates only for matching headings", async () => {
  const cases = [
    [
      "Node.js",
      "nodejs.org",
      "24.3.1",
      "2025-06-18, Version 24.3.1",
      "2025-06-18",
    ],
    [
      "Electron",
      "electronjs.org",
      "31.6.0",
      "Electron v31.6.0 Released: 2024-10-15T10:18:00Z",
      "2024-10-15",
    ],
    [
      "Python",
      "python.org",
      "3.12.4",
      "Python 3.12.4 has been superseded by Python 3.12.9 . Release date: June 6, 2024",
      "2024-06-06",
    ],
  ]
  for (const [name, domain, version, header, day] of cases) {
    const scope = searchScope(`请只根据 ${domain} 查找 ${name} ${version} 的发布日期`)
    let calls = 0
    const query = `${name} release date ${version}`
    const result = await search(query, {
      scope,
      fetcher: async (url, options) => {
        calls++
        assert.equal(options.credentials, "omit")
        assert.equal(options.redirect, "error")
        assert.match(String(url), /^https:\/\//)
        assert(new URL(url).hostname.endsWith(domain))
        assert(!new URL(url).search)
        return new Response(header, {
          headers: { "content-type": "text/plain" },
        })
      },
    })
    assert.equal(calls, 1)
    assert.equal(result.sources[0].releaseDate, day)
    assert.equal(rank(result.sources, result.query, scope).length, 1)
    assert.match(result.sources[0].excerpt, new RegExp(version.replace(/\./g, "\\.")))
    await assert.rejects(
      search(query, {
        scope,
        fetcher: async () => new Response(header.replace(version, `${version}1`)),
      }),
      { code: "NO_SEARCH_RESULTS" },
    )
  }
})

test("verified publication date and canonical URL survive a model citation mistake", async () => {
  const source = { ...good, releaseDate: "2030-10-12", excerpt: "2030-10-12, Version 3.12.4" }
  for (const answer of [
    "无法核实",
    "2031年1月2日。",
    "2031年1月2日。[链接](https://mirror.example/)",
  ]) {
    const result = await turn({
      sources: [source],
      answer,
    })
    assert.match(result.reply, /2030-10-12/)
    assert(result.reply.includes(source.url))
    assert.doesNotMatch(result.reply, /2031|mirror|无法核实/)
  }
})
