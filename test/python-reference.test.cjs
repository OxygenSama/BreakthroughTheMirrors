"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { pythonMember, readPythonMember } = require("../lib/python-reference.cjs")

const member = "itertools.groupby"
const address = "https://docs.python.org/zh-cn/3/library/itertools.html"
function entry(id, description, heading = `${id}()`) {
  return `<dt class="sig sig-object py" id="${id}">${heading}</dt><dd>${description}</dd>`
}
const valid = entry(member, "<p>按连续相同的键分组。</p>")
function response(html, headers = {}, status = 200) {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  })
}
function options(html, extra = {}) {
  return {
    language: "zh",
    signal: new AbortController().signal,
    fetcher: async () => response(html),
    text: source =>
      source
        .replace(/<[^>]*>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim(),
    readText: async (res, signal, limit) => {
      signal.throwIfAborted()
      const data = await res.text()
      if (Buffer.byteLength(data) > limit)
        throw new Error("too large")
      return data
    },
    ...extra,
  }
}

test("recognizes one case-sensitive standard library member with a complete identifier boundary", () => {
  for (const name of [
    member,
    "itertools.batched",
    "pathlib.Path.read_text",
    "collections.Counter.most_common",
    "collections.abc.Iterable",
    "datetime.datetime.strptime",
    "math.log",
    "math.pi",
    "re.findall",
    "json.loads",
    "typing.Optional",
    "asyncio.gather",
    "functools.lru_cache",
    "os.path.join",
  ]) {
    assert.equal(pythonMember(`请解释${name}的用途`), name)
    assert.equal(pythonMember(`site:docs.python.org Python ${name}() and ${name}.`), name)
  }
  for (const query of [
    "itertools.groupby vs itertools.chain",
    "pathlib.Path.read_text 和 pathlib.Path.write_text",
    "itertools.groupby vs Array.prototype.map",
    "比较 itertools.groupby 与 pandas.DataFrame.groupby",
    "JSON.stringify",
    "json.parse",
    "Math.max",
    "math.random",
    "Array.prototype.map",
    "requests.get",
    "pandas.DataFrame",
    "example.itertools.groupby",
    "éitertools.groupby",
    "itertools.groupbyβ",
    "foo-itertools.groupby",
    "itertools.groupby-more",
    "https://example.org/a/itertools.groupby",
    "www.itertools.groupby",
    "@itertools.groupby",
    "itertools.groupby@example.org",
    "math.com",
    "json.py",
    "math.example",
    "os.invalid",
    "math.sin?query=1",
    "itertools.groupby.py",
    "pathlib.Path.read_text.html",
    "C:\\tools\\itertools.groupby",
    "itertools.__dict__",
    "itertools..groupby",
    "collections.abc",
    "not a member",
    null,
    {},
  ]) {
    assert.equal(pythonMember(query), undefined, String(query))
  }
})

test("requests only the fixed public module page and cites only the exact translated entry", async () => {
  const calls = []
  const html
    = `<html lang="zh-CN"><head><title>网页标题</title></head><main><dl class="py function">${entry(
      "itertools.groupby_extra",
      "近似名字",
    )}<dt id="itertools.groupby" class="py sig-object sig">`
    + `<span>itertools.</span><span>groupby</span>(iterable, key=None)<a class="headerlink" href="#itertools.groupby">¶</a></dt>`
    + `<dd><p>相邻的元素按键分组。</p><p>迭代器共享数据源。</p><script>不应返回脚本</script>`
    + `<nav>隐藏导航</nav><dl>${entry("itertools.chain", "另一项定义")}</dl></dd>${entry(
      "itertools.count",
      "相邻定义",
    )}</dl></main></html>`
  const opts = options(html, {
    fetcher: async (url, init) => {
      calls.push([
        String(url),
        init,
      ])
      return response(html)
    },
  })
  const [result] = await readPythonMember(member, opts)
  assert.equal(calls.length, 1)
  const [[url, init]] = calls
  assert.equal(url, address)
  assert.equal(init.signal, opts.signal)
  assert.equal(init.redirect, "error")
  assert.equal(init.credentials, "omit")
  assert.deepEqual(init.headers, { Accept: "text/html" })
  assert.equal(result.url, `${address}#${member}`)
  assert.match(result.title, /itertools\.groupby/)
  assert.equal(result.snippet, "相邻的元素按键分组。 迭代器共享数据源。")
  assert.equal(result.excerpt, `itertools.groupby(iterable, key=None)\n${result.snippet}`)
})

test("class methods may omit the module in their heading and asyncio uses the correct subpage", async () => {
  for (const [name, page, heading] of [
    ["pathlib.Path.read_text", "pathlib", "Path.read_text(encoding=None)"],
    ["asyncio.gather", "asyncio-task", "awaitable asyncio.gather(*aws)"],
    ["asyncio.run", "asyncio-runner", "asyncio.run(main)"],
    ["collections.abc.Iterable", "collections.abc", "class collections.abc.Iterable"],
    ["os.path.join", "os.path", "os.path.join(path, *paths)"],
  ]) {
    const pageURL = `https://docs.python.org/3/library/${page}.html`
    const html = `<html lang="en">${entry(name, "<p>Example &amp; description.</p>", heading)}</html>`
    const requested = []
    const found = await readPythonMember(
      name,
      options(html, {
        language: "en",
        fetcher: async (url) => {
          requested.push(String(url))
          return response(html)
        },
      }),
    )
    assert.deepEqual(requested, [pageURL])
    assert.equal(found[0].url, `${pageURL}#${name}`)
    assert.equal(found[0].snippet, "Example & description.")
  }
})

test("navigation, lookalike attributes, wrong anchors, other definitions and language mismatches are not evidence", async () => {
  for (const html of [
    `<nav>${valid}</nav>`,
    `<div role="navigation">${valid}</div>`,
    `<aside>${valid}</aside>`,
    `<div hidden>${valid}</div>`,
    `<div style="display: none">${valid}</div>`,
    `<script>if (a < b) ${valid}</script>`,
    `<!--${valid}-->`,
    `<template>${valid}</template>`,
    valid.replace(" id=", " data-id="),
    valid.replace(" id=", " title=' id=\"itertools.groupby\"' data-id="),
    valid.replace("sig-object", "not-sig-object"),
    valid.replace("itertools.groupby", "itertools.groupbyExtra"),
    valid.replace("itertools.groupby", "itertools.Groupby"),
    valid.replace("itertools.groupby()", "itertools.chain()"),
    valid.replace("</dt>", "</dt><dt>other</dt>"),
    valid.replace("</dd>", ""),
    valid + valid,
    `<html lang="en">${valid}</html>`,
    entry(member, "English only."),
    entry(member, "<script>只有脚本</script>"),
  ]) {
    assert.deepEqual(await readPythonMember(member, options(html)), [], html)
  }
  assert.deepEqual(await readPythonMember(member, options(valid, { language: "en" })), [])
})

test("noncanonical inputs, redirects, wrong MIME and oversized responses do not reach the parser", async () => {
  let calls = 0
  let reads = 0
  const opts = options("", {
    fetcher: async () => {
      calls++
      return response(valid)
    },
    readText: async () => {
      reads++
      return valid
    },
  })
  for (const invalid of [
    "other.example",
    "itertools.groupby?x=1",
    "../json.loads",
    "itertools.groupby()",
    "json.loads#foo",
    "itertools.groupby\n",
    "itertools.groupby/../x",
  ]) {
    assert.deepEqual(await readPythonMember(invalid, opts), [])
  }
  assert.deepEqual(await readPythonMember(member, { ...opts, language: "../../" }), [])
  assert.equal(calls, 0)
  for (const res of [
    response(valid, {}, 203),
    response(valid, { "content-type": "text/html-extra" }),
    response(valid, { "content-type": "application/json" }),
    response(valid, {
      "content-length": String(2 * 1024 * 1024),
    }),
    Object.defineProperty(response(valid), "redirected", { value: true }),
    Object.defineProperty(response(valid), "url", { value: "https://other.example/" }),
  ]) {
    assert.deepEqual(
      await readPythonMember(member, {
        ...opts,
        fetcher: async () => res,
      }),
      [],
    )
    assert(res.bodyUsed)
  }
  assert.equal(reads, 0)
  assert.deepEqual(await readPythonMember(member, options(valid + " ".repeat(2 * 1024 * 1024))), [])
  await assert.rejects(
    readPythonMember(member, {
      ...opts,
      signal: AbortSignal.abort(),
    }),
    { name: "AbortError" },
  )
  assert.equal(calls, 0)
})

test("long definitions yield bounded plain text and never include sibling entries", async () => {
  const html = entry(member, `<p>${"正文".repeat(1800)}</p>`) + entry("itertools.chain", "另一项")
  const [result] = await readPythonMember(member, options(html))
  assert(result.snippet.length <= 600 && result.excerpt.length <= 1821)
  assert.doesNotMatch(result.excerpt, /另一项|<p>/)
})
