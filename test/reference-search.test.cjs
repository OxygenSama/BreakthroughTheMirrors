"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { sourcesForReply } = require("../lib/chat-tools.cjs")
const { rank, referenceQuery, searchScope, scopedQuery } = require("../lib/search-relevance.cjs")
const { search } = require("../lib/web-search.cjs")

const method = "Array.prototype.map"
const mdn = "https://developer.mozilla.org"
const scope = searchScope("请只查 developer.mozilla.org，解释 Array.prototype.map() 的用法。")
const address = `${mdn}/zh-CN/docs/Web/JavaScript/Reference/Global_Objects/Array/map`
const apiQuery = "site:developer.mozilla.org Array.prototype.map JavaScript parameters"

test("qualified method names survive source restrictions, including a model asking for another API", () => {
  assert.equal(searchScope("仅使用 Array.prototype.map 解决"), null)
  assert.equal(searchScope("仅参考 Promise.all()"), null)
  assert.deepEqual(scope.domains, ["developer.mozilla.org"])
  assert.equal(scope.method, method)
  assert.equal(scopedQuery(apiQuery, scope), apiQuery)
  const fixed = scopedQuery("site:unrelated.example Array.prototype.flatMap", scope)
  assert.equal(fixed, "site:developer.mozilla.org Array.prototype.map")
  assert.equal(scopedQuery(fixed, scope), fixed)
  assert.equal(referenceQuery(fixed, scope).method, method)
  assert.equal(referenceQuery("site:somewhere.example MDN Array.prototype.map"), undefined)
  assert.equal(referenceQuery("MDN unknown.privateMethod"), undefined)
  assert.equal(referenceQuery("mdn.example.net Array.prototype.map"), undefined)
  assert.equal(referenceQuery("MDN Array.from and Object.keys"), undefined)
  assert.equal(referenceQuery("MDN JSON.stringify").method, "JSON.stringify")
})

test("ranking keeps an exact method and ignores a similar name or a sidebar mention", () => {
  const expected = { title: `${method}() - JavaScript`, url: address, snippet: "Parameters" }
  const misleading = [
    "Array.prototype.flatMap",
    "TypedArray.prototype.map",
    "Array.prototype.mapValues",
  ].map((name, i) => ({
    title: `${name}() - JavaScript`,
    url: `${mdn}/other/${i}`,
    snippet: `Parameters ${method}()`,
  }))
  const rows = [
    ...misleading,
    expected,
    { ...expected, url: "https://unrelated.example/page" },
  ]
  assert.deepEqual(rank(rows, apiQuery, scope), [expected])
  assert.deepEqual(
    sourcesForReply([
      { query: apiQuery, sources: rows },
    ], `[documentation](${address})`),
    [expected],
  )
})

test("the direct documentation source uses the requested member and the actual article only", async () => {
  const calls = []
  const result = await search("site:other.example wrong topic", {
    scope,
    fetcher: async (url, options) => {
      calls.push(String(url))
      assert.equal(options.credentials, "omit")
      assert.equal(options.redirect, "error")
      assert(!options.headers.Authorization)
      return new Response(
        "<nav>Unrelated documentation</nav><main><h1>Array.prototype.map()</h1>"
        + "<script>hidden text</script><p>callback, thisArg and index</p></main><footer>outside</footer>",
        {
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      )
    },
  })
  assert.deepEqual(calls, [address])
  assert.deepEqual(
    result.sources.map(source => source.url),
    [address],
  )
  assert.match(result.sources[0].excerpt, /thisArg/)
  assert.doesNotMatch(JSON.stringify(result), /outside|hidden text|Unrelated|other\.example/)
})

test("English section names can locate a translated article without accepting unrelated qualifiers", async () => {
  const calls = []
  const fetcher = async (url) => {
    calls.push(String(url))
    return new Response(
      "<main><h1>Array.prototype.map()</h1><h2>参数</h2><p>回调函数，索引和原数组。</p></main>",
      {
        headers: { "content-type": "text/html" },
      },
    )
  }
  const found = await search(`${method} callback parameters third argument`, { scope, fetcher })
  assert.deepEqual(calls, [address])
  assert.deepEqual(
    found.sources.map(source => source.url),
    [address],
  )
  assert.deepEqual(rank(found.sources, `${method} callback unrelated geography capital`, scope), [])
  assert.deepEqual(rank(found.sources, `${method} "parameters"`, scope), [])
})

test("an unrelated documentation page cannot substitute a navigation hit for evidence", async () => {
  const calls = []
  await assert.rejects(
    search(method, {
      scope,
      fetcher: async (url) => {
        calls.push(new URL(url).host)
        if (String(url) === address) {
          return new Response(
            "<main><h1>TypedArray.prototype.map()</h1><p>See Array.prototype.map()</p></main>",
            {
              headers: { "content-type": "text/html" },
            },
          )
        }
        return new Response("<rss></rss>")
      },
    }),
    { code: "NO_SEARCH_RESULTS" },
  )
  assert.equal(calls[0], "developer.mozilla.org")
  assert.equal(calls.filter(host => host === "developer.mozilla.org").length, 1)
})

const title = "Tiny Machines Learn Words"
const query = `site:arxiv.org "${title}" authors submission history v1`
function atom(entry) {
  return new Response(`<feed>${entry}</feed>`, {
    headers: { "content-type": "application/atom+xml; charset=utf-8" },
  })
}
function paper(heading, id) {
  return (
    `<entry><title>${heading}</title><id>${id}</id><published>2021-05-01T09:01:02Z</published>`
    + `<author><name>Author One</name></author><author><name>Author Two</name></author><summary>Translation study.</summary></entry>`
  )
}

test("only a single explicit public title can trigger the paper catalog", async () => {
  for (const terms of [
    `"${title}"`,
    `site:example.org arxiv "${title}"`,
    "site:arxiv.org subject keywords",
    "arxiv \"one phrase\" \"another phrase\"",
    "arxiv \"https://example.org/an example page\"",
    "arxiv \"x\"",
    `arxiv.org.other.example "${title}"`,
    `similar-arxiv.org "${title}"`,
  ]) {
    assert.equal(referenceQuery(terms), undefined)
  }
  const calls = []
  await assert.rejects(
    search(`arxiv "${title} demo@example.invalid"`, {
      fetcher: async u => calls.push(u),
    }),
    /个人信息/,
  )
  assert.deepEqual(calls, [])
  assert.equal(referenceQuery(query).paper, title)
  assert.equal(referenceQuery(`arxiv 《${title}》`).paper, title)
  const article = {
    url: "https://arxiv.org/abs/2105.12345",
    title: "Robots Learn C++",
    snippet: "Programming",
  }
  assert.deepEqual(rank([article], "site:arxiv.org \"Robots Learn C\""), [])
  assert.deepEqual(rank([article], "site:arxiv.org \"Robots Learn C++\""), [article])
})

test("the arXiv index keeps exact titles, dates, ordered authors and canonical abstract links", async (t) => {
  let at = Date.now() + 30000
  t.mock.method(Date, "now", () => at)
  const started = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const requests = []
  const fetcher = async (url, options) => {
    if (url.host !== "export.arxiv.org")
      return new Response("<rss/>")
    requests.push(String(url))
    assert.equal(url.searchParams.get("search_query"), `ti:"${title}"`)
    assert.equal(options.credentials, "omit")
    assert.equal(options.redirect, "error")
    started.resolve()
    return atom(await answer.promise)
  }
  const result = search(query, { fetcher })
  await started.promise
  await assert.rejects(search(query, { fetcher }), { code: "NO_SEARCH_RESULTS" })
  const expected = "https://arxiv.org/abs/2105.12345v2"
  answer.resolve(
    paper(`Not All ${title}`, "https://arxiv.org/abs/2105.00001")
    + paper(title, "http://arxiv.org.invalid/abs/2105.00003")
    + paper(title, "http://arxiv.org/abs/2105.12345v2"),
  )
  const found = await result
  assert.deepEqual(
    found.sources.map(s => s.url),
    [expected],
  )
  assert.match(found.sources[0].snippet, /2021-05-01T09:01:02Z.*Author One, Author Two/)
  assert.deepEqual(sourcesForReply([found], `[article](${expected})`), found.sources)
  at += 2999
  await assert.rejects(search(query, { fetcher }), { code: "NO_SEARCH_RESULTS" })
  assert.equal(requests.length, 1)
  at += 200
  assert.equal((await search(query, { fetcher })).sources.length, 1)
  assert.equal(requests.length, 2)
})

test("two queries in one chat turn reuse a verified article, with a new read in the next turn", async () => {
  const request = "请只查 developer.mozilla.org，解释 Array.prototype.map 的用法。"
  const urls = []
  const reply = `参数含 callback 和 thisArg。[原文](${address})`
  const client = new AI(async (_url, options) => {
    const { messages } = JSON.parse(options.body)
    const tools = messages.filter(entry => entry.role === "tool")
    if (tools.length) {
      assert.equal(tools.length, 2)
      for (const tool of tools) assert(tool.content.includes(address))
      return Response.json({
        choices: [
          {
            message: { content: reply },
          },
        ],
      })
    }
    const calls = ["callback", "thisArg"].map((term, i) => ({
      id: `t${i}`,
      type: "function",
      function: {
        name: "web_search",
        arguments: JSON.stringify({ query: `${method} ${term}` }),
      },
    }))
    return Response.json({
      choices: [
        {
          message: { tool_calls: calls },
        },
      ],
    })
  })
  client.configure({ url: "https://model.example/v1", model: "fixture" })
  const fetcher = async (url) => {
    urls.push(String(url))
    return new Response("<main><h1>Array.prototype.map()</h1><p>callback, thisArg</p></main>", {
      headers: { "content-type": "text/html" },
    })
  }
  for (let turn = 1; turn <= 2; turn++) {
    const answer = await client.chatStream([
      { role: "user", content: request },
    ], {
      webSearch: true,
      latestRequest: request,
      search: (q, opts) => search(q, { ...opts, fetcher }),
    })
    assert.equal(answer.finalReply, reply)
    assert.deepEqual(
      sourcesForReply(answer.searches, reply).map(s => s.url),
      [address],
    )
    assert.deepEqual(urls, new Array(turn).fill(address))
  }
})

test("reusing a source still checks keywords, cancellation and failure recovery", async () => {
  let reads = 0
  const referenceCache = new Map()
  const options = {
    scope,
    referenceCache,
    fetcher: async (url) => {
      if (String(url) !== address)
        return new Response("<rss/>")
      if (++reads === 1)
        return new Response("busy", { status: 503 })
      return new Response("<main><h1>Array.prototype.map()</h1><p>thisArg</p></main>", {
        headers: { "content-type": "text/html" },
      })
    },
  }
  await assert.rejects(search(method, options), { code: "NO_SEARCH_RESULTS" })
  assert.equal(referenceCache.size, 0)
  await search(method, options)
  await assert.rejects(search(`${method} "missing phrase"`, options), { code: "NO_SEARCH_RESULTS" })
  await assert.rejects(
    search(method, {
      ...options,
      signal: AbortSignal.abort(),
    }),
    { name: "AbortError" },
  )
  assert.equal(reads, 2)
})

test("oversized provider streams are cancelled before reading the rest", async () => {
  let stopped = 0
  const fetcher = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1))
        },
        cancel() {
          stopped++
        },
      }),
    )
  await assert.rejects(search("robots", { fetcher }), /过大/)
  assert.equal(stopped, 3)
})
