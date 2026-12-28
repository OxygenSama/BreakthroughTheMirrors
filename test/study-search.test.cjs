"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { runChatTools } = require("../lib/chat-tools.cjs")
const { searchScope, scopedQuery, referenceQuery, rank } = require("../lib/search-relevance.cjs")
const { search } = require("../lib/web-search.cjs")

const home = "https://docs.python.org/zh-cn/3/library/itertools.html"
const target = `${home}#itertools.groupby`
const python = "请只查 docs.python.org 的 Python 标准库，itertools.groupby 的键是连续的吗？"
const query = "Python itertools.groupby 连续 相同 键"
const definition
  = "<html lang=\"zh-CN\"><dl><dt class=\"sig sig-object py\" id=\"itertools.groupby\">itertools.groupby(iterable, key=None)</dt>"
    + "<dd><p>连续相同的键形成一组，键改变时会重新分组。</p></dd></dl></html>"
function html(body) {
  return new Response(body, {
    headers: { "content-type": "text/html" },
  })
}
function xml(items) {
  return new Response(
    `<rss><channel>${items
      .map(
        ([url, title, snippet]) =>
          `<item><title>${title}</title><link>${url}</link><description>${snippet}</description></item>`,
      )
      .join("")}</channel></rss>`,
  )
}
function so(items) {
  return html(
    items
      .map(
        ([url, title, snippet]) =>
          `<li class="res-list"><h3><a href="${url}">${title}</a></h3><p>${snippet}</p></li>`,
      )
      .join(""),
  )
}

test("a user-specified Python member survives a model selecting a different site and method", async () => {
  const scope = searchScope(python)
  assert.deepEqual(scope.domains, ["docs.python.org"])
  assert.deepEqual(scope.python, { member: "itertools.groupby", language: "zh" })
  const calls = []
  const referenceCache = new Map()
  const fetcher = async (url, options) => {
    calls.push(String(url))
    assert.equal(options.redirect, "error")
    assert.equal(options.credentials, "omit")
    return html(definition)
  }
  for (const prompt of ["site:irrelevant.example Python pathlib.Path.read_text", query]) {
    const result = await search(prompt, { fetcher, scope, referenceCache })
    assert.equal(result.sources.length, 1)
    assert.equal(result.sources[0].url, target)
    assert.match(result.sources[0].excerpt, /连续相同/)
    assert.equal(rank(result.sources, result.query, scope).length, 1)
  }
  assert.deepEqual(calls, [home])
})
test("Python documentation never silently replaces a requested version or a non-Python source", () => {
  const scope = searchScope("请只使用 docs.python.org 搜索 Python 3.11 的 itertools.groupby")
  const q = scopedQuery("Python 3.12 itertools.groupby", scope)
  assert.match(q, /Python 3\.11/)
  assert.doesNotMatch(q, /3\.12/)
  assert.equal(referenceQuery(q, scope), undefined)
  assert.equal(
    rank(
      [
        {
          url: "https://docs.python.org/3.12/library/itertools.html",
          title: "Python itertools.groupby",
        },
      ],
      q,
      scope,
    ).length,
    0,
  )
  assert.deepEqual(searchScope("site:math.example 计算公式").domains, ["math.example"])
  assert.equal(referenceQuery("site:unrelated.test Python 标准库 itertools.groupby"), undefined)
  assert.equal(
    referenceQuery("site:docs.python.org itertools.groupby itertools.batched"),
    undefined,
  )
  assert.equal(referenceQuery("2020 年收集的 json.loads 例子"), undefined)
})

test("a rolling Python path needs positive edition evidence, and contradictory headings are rejected", () => {
  const scope = searchScope("限定 site:docs.python.org/3.11 Python 标准库 itertools.groupby")
  const q = scopedQuery("Python 3.12 itertools.groupby", scope)
  assert.match(q, /Python 3\.11/)
  assert.equal(scope.pythonVersion, "3.11")
  assert.equal(referenceQuery("site:docs.python.org/3.11 itertools.groupby"), undefined)
  const entries = [
    ["3", ""],
    ["3", "3.12.4"],
    ["3.11", "3.12"],
    ["3.1", "3.11"],
    ["3.11", ""],
    ["3", "3.11.7"],
    ["3.11", "3.11"],
  ].map(([path, label], i) => ({
    url: `https://docs.python.org/zh-cn/${path}/library/itertools.html?case=${i}`,
    title: `itertools.groupby - Python ${label}`,
    snippet: "Python 3.11 itertools.groupby",
  }))
  assert.deepEqual(
    rank(entries, q, scope)
      .map(item => item.url)
      .sort(),
    entries
      .slice(4)
      .map(item => item.url)
      .sort(),
  )
  const patch = searchScope("site:docs.python.org Python 3.11.7 itertools.groupby")
  assert.deepEqual(rank(entries, scopedQuery("itertools.groupby", patch), patch), [entries[5]])
})

test("a model-added site does not displace the chosen standard library reference or a user restriction", () => {
  const implicit = searchScope("查 Python 官方文档，pathlib.Path.read_text 会返回什么？")
  const q = scopedQuery("site:other.example pathlib.Path.read_text", implicit)
  assert.doesNotMatch(q, /other\.example/)
  assert.equal(referenceQuery(q, implicit).python.member, "pathlib.Path.read_text")
  const strict = searchScope("只用 docs.example 查 Python 标准库的 pathlib.Path.read_text")
  assert.deepEqual(strict.domains, ["docs.example"])
  const limited = scopedQuery("site:docs.python.org Python pathlib.Path.read_text", strict)
  assert.equal(referenceQuery(limited, strict), undefined)
  assert.match(limited, /^site:docs\.example Python pathlib\.Path\.read_text$/)
})
test("a skipped documentation lookup is recovered once and only a missing fragment can be repaired", async () => {
  for (const fragment of ["", "#itertools.batched", "?ref=banner"]) {
    const seen = []
    const published = []
    const scope = searchScope(python)
    const result = await runChatTools({
      messages: [
        { role: "system", content: "Study" },
        { role: "user", content: python },
      ],
      scope,
      request: async (history, options) => {
        assert.equal(options.onDelta, undefined)
        if (options.tools)
          return { reply: "First pass without sources" }
        assert.match(history.at(-1).content, /itertools\.groupby/)
        return { reply: `三组。[依据](${home}${fragment})` }
      },
      search: (q, opt) =>
        search(q, {
          ...opt,
          fetcher: async (url) => {
            seen.push(String(url))
            return html(definition)
          },
        }),
      onDelta: value => published.push(value),
    })
    assert.deepEqual(seen, [home])
    assert.equal(result.searches.length, 1)
    assert.equal(published.join(""), result.finalReply)
    assert.ok(result.finalReply.includes(target))
    if (fragment)
      assert.match(result.finalReply, /证据不足/)
    else assert.equal(result.finalReply, `三组。[依据](${target})`)
  }
})
test("a publisher lookup supplements shopping results but keeps explicit site limits", async () => {
  const title = "普通高中英语课程标准 2017 年版 2020 年修订"
  const request = "请查普通高中英语课程标准 2017 年版 2020 年修订版的公开发布文件"
  const scope = searchScope(request)
  const official = "https://www.moe.gov.cn/notice/42"
  const shop = ["https://product.dangdang.com/test", title, "立即购买"]
  const copy = ["https://school.edu.cn/news/notices", title, "转载自教育部"]
  const issuer = [official, title, "教育部印发通知"]
  const urls = []
  const result = await search(title, {
    scope,
    fetcher: async (url) => {
      const q = url.searchParams.get("q")
      urls.push(q)
      if (url.hostname === "www.so.com") {
        return so(q.startsWith("site:moe.gov.cn ")
          ? [issuer]
          : [shop, copy])
      }
      return xml([copy])
    },
  })
  assert(urls.some(q => q.startsWith("site:moe.gov.cn ")))
  assert.equal(result.sources[0].url, official)
  assert.equal(result.sources[0].sourceRole, "发布单位网站")
  assert(!result.sources.some(s => s.url === shop[0]))
  const restricted = searchScope(`${request}，只查 school.edu.cn`)
  const alternative = await search(title, {
    scope: restricted,
    fetcher: async (url) => {
      const q = url.searchParams.get("q")
      assert(q.includes("site:school.edu.cn"))
      assert(!q.includes("site:moe.gov.cn"))
      return url.hostname === "www.so.com"
        ? so([copy])
        : xml([issuer, copy])
    },
  })
  assert.deepEqual(
    alternative.sources.map(s => s.url),
    [copy[0]],
  )
  assert.match(alternative.sources[0].sourceRole, /辅助资料/)
})
test("official documents rank before a flood of matching commercial pages, while shopping stays searchable", () => {
  const keyword = "星港大学 奖学金 申请办法"
  const scope = searchScope("请联网查询星港大学奖学金申请办法的官方通知")
  const store = Array.from({ length: 9 }, (_, i) => ({
    url: `https://item.jd.com/${i}`,
    title: keyword,
    snippet: "正版图书",
  }))
  const official = {
    url: "https://office.star.edu.cn/notice",
    title: "星港大学奖学金申请办法",
    snippet: "关于申请办法的通知",
  }
  const selected = rank([...store, official], keyword, scope)
  assert.deepEqual(selected, [official])
  assert.equal(rank(store, keyword, searchScope("在哪里购买这本书，如何比价？")).length, 6)
})
