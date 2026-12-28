"use strict"

const { version } = require("../package.json")
const { conceptPassage, rank } = require("./search-relevance.cjs")

// The encyclopedia is a last resort for short public study terms. Do not pass
// it a source restriction, a version, an exercise, a URL or a whole sentence.
function conceptLanguage(query, scope) {
  if (
    scope?.domains?.length
    || scope?.document
    || scope?.python
    || scope?.pythonVersion
    || scope?.versions?.length
  ) {
    return
  }
  if (query.length < 5 || query.length > 100 || !/^["a-zA-Z\p{Script=Han} -]+$/u.test(query))
    return
  const quotes = query.match(/"/g)?.length || 0
  if (quotes !== 0 && (quotes !== 2 || !/"[^"]{2,46}"/u.test(query)))
    return
  if (
    /题|课本|课件|听力|单元|课文|原文|教材|录音|学校|大学|姓名|同学|账号|身份|地址|电话|邮箱|视频|作者|下载|版本|论文|通知|官方|官网|\b(?:unit|lesson|exercises?|textbook|homework|transcript|answers?|listening|assignment|edition|official|version|university|student|password|key|credentials?|contact|name|email|address|phone|lyrics|source|paper)\b/iu.test(
      query,
    )
  ) {
    return
  }
  if (/\p{Script=Han}/u.test(query)) {
    if (
      query.length <= 32
      && /公式|方程|原理|定律|定理|概率|函数|导数|积分|方差|向量|点积|数量积|内积|叉积|频率|波长|速度|加速度|周期|能量|密度|引力|干涉|折射|光学|物理|数学|几何/u.test(
        query,
      )
    ) {
      return "zh"
    }
  }
  else if (
    query.trim().split(/\s+/).length <= 10
    && /\b(?:formula|equations?|principle|theorem|probability|variance|distribution|integral|derivative|(?:dot|cross|inner) product|trigonometry|frequency|wavelength|velocity|acceleration|period|momentum|energy|density|gravity|interference|refraction|optics|physics|geometry)\b/i.test(
      query,
    )
  ) {
    return "en"
  }
}

// Qualifiers about angles and directions may cause the provider to return
// a different operation. Only narrow a single unambiguous term. Both the
// passage and the final ranking still have to support the original query.
function lookupTerms(query) {
  const names = query.match(/\b(?:dot|cross|inner) product\b|点积|数量积|叉积|内积/giu)
  return names?.length === 1 && !query.includes("\"")
    ? names[0]
    : query
}

const clients = new WeakMap()
async function searchConcept(query, scope, { signal, fetcher, readText }) {
  const language = conceptLanguage(query, scope)
  if (!language)
    return []
  signal.throwIfAborted()
  const client = clients.get(fetcher) || { busy: false, next: 0 }
  if (client.busy || Date.now() < client.next)
    return []
  clients.set(fetcher, client)
  const url = new URL(`https://${language}.wikipedia.org/w/api.php`)
  url.search = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrnamespace: "0",
    gsrsearch: lookupTerms(query),
    gsrlimit: "1",
    prop: "extracts",
    explaintext: "1",
    exlimit: "1",
    utf8: "1",
    ...(language === "zh"
      ? { variant: "zh-hans" }
      : {}),
  })
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(4000),
  ])
  client.busy = true
  client.next = Date.now() + 1200
  try {
    const response = await fetcher(url, {
      signal: deadline,
      credentials: "omit",
      redirect: "error",
      headers: {
        "Accept": "application/json",
        "User-Agent": `BreakthroughTheMirrors/${version} (desktop study application; on-demand lookup) Node.js/${process.versions.node}`,
      },
    })
    if ([429, 503].includes(response.status)) {
      const retry = response.headers.get("retry-after")?.trim()
      const date = /^\d+$/.test(retry)
        ? Date.now() + Number(retry) * 1000
        : Date.parse(retry)
      client.next = Math.max(Date.now() + 60000, Number.isFinite(date)
        ? date
        : 0)
    }
    const limit = 768 * 1024
    if (
      response.status !== 200
      || response.redirected
      || (response.url && response.url !== url.href)
      || !/^application\/json\s*(?:;|$)/i.test(response.headers.get("content-type") || "")
      || Number(response.headers.get("content-length")) > limit
    ) {
      await response.body?.cancel()
      return []
    }
    const data = JSON.parse(await readText(response, deadline, limit))
    deadline.throwIfAborted()
    const page = data.query?.pages?.[0]
    if (
      data.error
      || page?.ns !== 0
      || !Number.isSafeInteger(page.pageid)
      || page.pageid <= 0
      || typeof page.title !== "string"
      || typeof page.extract !== "string"
      || !page.title.trim()
      || page.title.length > 160
      || /^\.+$|[\x00-\x1F<>[\]{}|#:/\\]/.test(page.title)
    ) {
      return []
    }
    const excerpt = conceptPassage(page.title, page.extract, query)
    if (!excerpt)
      return []
    const link = `${url.origin}/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`
    return rank(
      [
        {
          url: link,
          title: page.title,
          snippet: excerpt,
          excerpt,
        },
      ],
      query,
      scope,
    )
  }
  finally {
    client.busy = false
  }
}
module.exports = { searchConcept }
