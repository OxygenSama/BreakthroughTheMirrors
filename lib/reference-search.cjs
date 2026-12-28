"use strict"

const { readPythonMember } = require("./python-reference.cjs")
const { referenceQuery, rank } = require("./search-relevance.cjs")

async function documentation(method, { signal, fetcher, readSources }) {
  const parts = method.split(".")
  const url = `https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Reference/Global_Objects/${parts[0]}/${parts.at(-1)}`
  const read = readSources || require("./classroom-sources.cjs").readClassroomSources
  const sources = await read([
    { url },
  ], {
    anchors: [method],
    signal,
    fetcher,
    wide: true,
  })
  const excerpt = sources.get(url)?.excerpt || ""
  // Navigation/sidebar matches do not establish the identity of the article.
  const heading = excerpt.match(/^([\w.]+)(?:\(\))?(?=\s|$)/)?.[1]
  if (heading !== method)
    return []
  return [
    {
      url,
      title: `${method} · JavaScript · MDN`,
      snippet: excerpt.slice(0, 900),
      excerpt,
    },
  ]
}

// One connection and at least three seconds between arXiv requests. Do not
// queue background requests for expired questions or retry a rejected lookup.
let reading = false
let nextRequest = 0
async function paper(title, { signal, fetcher, text, readText }) {
  if (reading || Date.now() < nextRequest)
    return []
  const url = new URL("https://export.arxiv.org/api/query")
  url.searchParams.set("search_query", `ti:"${title}"`)
  url.searchParams.set("start", "0")
  url.searchParams.set("max_results", "5")
  reading = true
  nextRequest = Date.now() + 3100
  try {
    const response = await fetcher(url, {
      signal,
      headers: { Accept: "application/atom+xml" },
      credentials: "omit",
      redirect: "error",
    })
    if (
      response.status !== 200
      || response.redirected
      || !/^application\/(?:atom\+)?xml\b/i.test(response.headers.get("content-type") || "")
    ) {
      await response.body?.cancel()
      return []
    }
    const xml = await readText(response, signal, 512 * 1024)
    const found = []
    for (const [entry] of xml.matchAll(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi)) {
      const field = tag =>
        text(entry.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"))?.[1])
      const id = field("id").match(
        /^https?:\/\/arxiv\.org\/abs\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)$/,
      )?.[1]
      const name = field("title")
      const summary = field("summary")
      if (!id || !name || !summary)
        continue
      const authors = [
        ...entry.matchAll(/<author\b[^>]*>\s*<name>([\s\S]*?)<\/name>/gi),
      ]
        .map(match => text(match[1]))
        .filter(Boolean)
      const published = field("published").match(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?$/)?.[0]
      const byline = authors.slice(0, 5).join(", ") + (authors.length > 5
        ? " …"
        : "")
      const snippet = [
        "arXiv 预印本",
        published && `首次提交 First submission (v1) ${published}`,
        byline && `作者 Authors (${authors.length}) ${byline}`,
        summary,
      ]
        .filter(Boolean)
        .join(" · ")
      found.push({
        url: `https://arxiv.org/abs/${id}`,
        title: name.slice(0, 240),
        snippet: snippet.slice(0, 1000),
      })
      if (found.length === 5)
        break
    }
    return found
  }
  finally {
    reading = false
  }
}

async function lookupReference(query, scope, options) {
  const reference = referenceQuery(query, scope)
  if (!reference)
    return []
  const signal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(5000),
  ])
  const request = { ...options, signal }
  const { python, method } = reference
  const key = python
    ? `python:${python.language}:${python.member}`
    : method
      ? `mdn:${method}`
      : `arxiv:${reference.paper}`
  const cache = options.referenceCache
  let items = cache?.get(key)
  if (!items) {
    if (python) {
      items = await readPythonMember(python.member, { ...request, language: python.language })
    }
    else {
      items = method
        ? await documentation(method, request)
        : await paper(reference.paper, request)
    }
    signal.throwIfAborted()
    if (items.length)
      cache?.set(key, items)
  }
  return rank(items, query, scope)
}

module.exports = { lookupReference }
