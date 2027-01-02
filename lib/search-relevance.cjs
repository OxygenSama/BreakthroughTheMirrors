"use strict"
const { documentIntent, documentRank } = require("./official-document.cjs")
const { pythonMember } = require("./python-reference.cjs")

// Search providers sometimes ignore quoted phrases or silently replace a proper name.
// Check the actual title and snippet before giving the model a set of sources.
const ignored = new Set(
  (
    "a an and are for from how in is of on or the to what with by this that "
    + "p page part unit transcript script answer answers official latest download "
    + "官方 官网 最新 资料 参考 原文 答案 搜索 查询 下载 修订 版 教材 课本 听力"
  ).split(" "),
)
const segments = new Intl.Segmenter("zh", { granularity: "word" })
function fold(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
}
const compact = value => fold(value).replace(/[^\p{L}\p{N}]/gu, "")
function unique(array) {
  return [
    ...new Set(array.filter(Boolean)),
  ]
}

// A JavaScript member such as Array.prototype.map looks like a host. Keep a
// canonical spelling from the runtime instead of sending arbitrary dotted text.
const members = new Map()
for (const [name, object] of Object.entries({
  Array,
  ArrayBuffer,
  BigInt,
  Boolean,
  DataView,
  Date,
  Error,
  JSON,
  Map,
  Math,
  Number,
  Object,
  Promise,
  Reflect,
  RegExp,
  Set,
  String,
  Symbol,
  WeakMap,
  WeakSet,
  TypedArray: Object.getPrototypeOf(Uint8Array),
})) {
  for (const [prefix, target] of [
    [name, object],
    [`${name}.prototype`, object.prototype],
  ]) {
    if (!target)
      continue
    for (const key of Object.getOwnPropertyNames(target)) {
      if ([
        "prototype",
        "name",
        "constructor",
        "length",
        "caller",
        "arguments",
      ].includes(key)) {
        continue
      }
      const member = `${prefix}.${key}`
      members.set(fold(member), member)
    }
  }
}
function apiMembers(value) {
  const pattern = /(?<![\w@./-])([a-z][\w$]*\.(?:prototype\.)?[a-z_$][\w$]*)(?![\w-]|\.\w)/gi
  return unique([
    ...String(value).matchAll(pattern),
  ].map(match => members.get(fold(match[1]))))
}

// The direct library reader uses the current Python 3 documentation. A
// version-specific request must keep its own constraints in the regular search.
function pythonReference(text, domains) {
  if (
    domains.length
      ? !domains.includes("docs.python.org")
      : !/\bdocs\.python\.org\b|\bpython\b.{0,16}(?:官方文档|标准库|documentation|docs\b)|\bpython\.org\b/iu.test(
          text,
        )
  ) {
    return
  }
  if (
    /\bpython\s*v?\d+(?:\.\d+)*\b|\bdocs\.python\.org\/(?:[\w-]+\/)?\d|(?<!\d)\d+\.\d+(?!\d)/i.test(
      text,
    )
  ) {
    return
  }
  const member = pythonMember(text)
  if (member) {
    return {
      member,
      language: /\p{Script=Han}/u.test(text)
        ? "zh"
        : "en",
    }
  }
}

function pythonEdition(value) {
  const found = unique(
    [
      ...fold(value).matchAll(
        /(?:\bpython\s*v?|\bdocs\.python\.org\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?)(\d+(?:\.\d+){0,2})\b/g,
      ),
    ].map(match => match[1]),
  )
  return found.length === 1
    ? found[0]
    : undefined
}

function matchesPythonEdition(path, heading, requested) {
  const route = path.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(\d+(?:\.\d+)*)\//i)?.[1]
  const labels = [
    route,
    pythonEdition(heading),
  ].filter(Boolean)
  const covers = (a, b) => a === b || a.startsWith(`${b}.`)
  // /3/ is a rolling alias. A minor or patch version must have positive
  // evidence in the page path or heading, never just a passing snippet.
  return (
    labels.some(label => covers(label, requested))
    && labels.every(label => covers(label, requested) || covers(requested, label))
  )
}

// Only use a specialist index for an explicit source or a named paper. A
// quoted exercise, textbook dialogue or arbitrary attachment is not a title.
function referenceQuery(query, scope) {
  const sites = []
  const terms = query
    .replace(siteOperator, (_, host) => {
      sites.push(fold(host).replace(/\.$/, ""))
      return " "
    })
    .trim()
  const domains = scope?.domains.length ? scope.domains : sites
  const python
    = scope?.python
      || (!scope?.pythonVersion && !pythonEdition(query) && pythonReference(terms, domains))
  if (
    python
    && (!domains.length || domains.includes("docs.python.org"))
    && !scope?.versions.length
    && !/\bpython\s*v?\d|\d+\.\d+/i.test(terms)
  ) {
    return { python }
  }
  const methods = apiMembers(terms)
  if (
    methods.length === 1
    && (domains.includes("developer.mozilla.org")
      || (!domains.length && /(?<![\w@./-])MDN(?![\w-]|\.\w)/i.test(terms)))
  ) {
    return { method: methods[0] }
  }
  if (
    domains.length
      ? !domains.includes("arxiv.org")
      : !/(?<![\w@./-])arxiv(?:\.org)?(?![\w-]|\.\w)/i.test(terms)
  ) {
    return
  }
  const quoted = [
    ...terms.matchAll(/"([^"]+)"|《([^》]+)》/gu),
  ]
  const title = quoted.length === 1
    ? (quoted[0][1] || quoted[0][2]).trim()
    : ""
  if (
    title.length > 160
    || !/^[\p{L}\p{N} ,:?'’&+.()/-]+$/u.test(title)
    || (title.match(/[a-z]+/gi) || []).length < 3
    || /https?:|www\./i.test(title)
  ) {
    return
  }
  return { paper: title }
}

// A dotted term is not a source restriction on its own. Match an explicit
// instruction before accepting a host, and keep file and product names as text.
const hostPattern
  = /(?<![\w@./-])(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})(?![\w@-])/gi
const fileExtension
  = /\.(?:[cm]?js|jsx|tsx?|py|css|html?|md|txt|docx?|xlsx?|pptx?|csv|json|xml|ya?ml|pdf|zip|gz|rar|jpe?g|png|svg|mp[34]|exe|dll|log|sql)$/i
const siteOperator = /(?<![\w-])site:\s*(?:https?:\/\/)?([a-z0-9.-]+)(?:\/[^\s)]*)?/gi
const versionPattern
  = /(?<![\w.])(?:v(?=\d+\.\d)|(?!(?:19|20)\d\d\.\d{1,2}\.\d{1,2}\b)(?=\d+\.\d+\.\d))(\d+(?:\.\d+){1,2}(?:-(?:alpha|beta|rc|pre|preview|canary|nightly|dev|next)[.-]?\d*)?)(?!\w|\.\d)/gi
function versions(text) {
  return unique([
    ...fold(text).matchAll(versionPattern),
  ].map(match => match[1]))
}

function restrictedDomains(text) {
  const domains = []
  let end = -1
  for (const match of text.matchAll(hostPattern)) {
    const host = match[1]
    if (host.length > 253 || fileExtension.test(host) || members.has(host))
      continue
    const prefix = text.slice(Math.max(0, match.index - 75), match.index)
    const suffix = text.slice(match.index + match[0].length, match.index + match[0].length + 45)
    if (
      pythonMember(host)
      && !/site:\s*$/i.test(prefix)
      && !match[0].includes("://")
      && (/^\s*\(/.test(suffix) || /\bpython\b/i.test(text))
    ) {
      continue
    }
    const directive = prefix.replace(/[“‘"'\x60\s]+/gu, " ").trimEnd()
    const explicit
      = /(?:\bsite:|(?:只|仅|仅仅|限定|限制|务必|必须|严格)(?:[能可限从于在用查以为到的: ]|允许|使用|搜索|引用|参考|采信|依据|根据|采用|来自|访问|来源|域名|网站|(?:以下|下列)(?:网站|域名|来源)){0,12}|\b(?:only|solely|exclusively|limit(?:ed)?|restrict(?:ed)?)(?: (?:search|use|sources?|cite|according|to|from|on|in|the|at)){0,5})$/iu.test(
        directive,
      )
    const list
      = end >= 0 && /^\/?[\s、,和或及与]*(?:(?:or|and)\s*)?$/iu.test(
        text.slice(end, match.index).replace(/[“”‘’"'\x60]/gu, ""),
      )
    const trailing = /^\s*(?:的?[^，。；\n]{0,15}为准|(?:sources?\s+)?only\b)/iu.test(suffix)
    if (!explicit && !list && !trailing)
      continue
    domains.push(host)
    end = match.index + match[0].length
  }
  return unique(domains)
}

function searchScope(request) {
  const raw = fold(request)
  const domains = restrictedDomains(raw)
  const requested = versions(raw)
  const python = pythonReference(request, domains)
  const pythonVersion = pythonEdition(raw)
  const document = documentIntent(request)
  if (!domains.length && !requested.length && !python && !document && !pythonVersion)
    return null
  // Only take a short product identifier immediately next to the version.
  // Never copy a full question, an attachment or a prior turn into a query.
  const before = String(request)
    .normalize("NFKC")
    .split(versionPattern, 1)[0]
    .replace(/(?:\bversion|版本号?|第)?\s*$/iu, "")
  const name
    = requested.length
      && before.match(/(?:^|[\s(（《，。\p{Script=Han}])([a-z][\w.+-]{1,50})$/iu)?.[1]
  const subject
    = name
      && !domains.includes(fold(name))
      && !/^(?:version|release|of|in|on|for|the|is|was|when|date|site)$/i.test(name)
      ? name
      : ""
  const releaseDate
    = requested.length > 0
      && /(?:发布|发售|推出|上线).{0,10}(?:日期|时间|几号|哪天|哪一?日)|(?:何时|什么时候|哪天).{0,12}发布|\brelease date\b|\bwhen\b.{1,80}\breleased\b/iu.test(
        raw.replace(/\s+/gu, " "),
      )
  const methods = domains.includes("developer.mozilla.org")
    ? apiMembers(request)
    : []
  return {
    domains,
    versions: requested,
    subject,
    releaseDate,
    ...(methods.length === 1
      ? { method: methods[0] }
      : {}),
    ...(python
      ? { python }
      : {}),
    ...(pythonVersion
      ? { pythonVersion }
      : {}),
    ...(document
      ? { document }
      : {}),
  }
}

function scopedQuery(query, scope) {
  query = normalizeQuery(query)
  if (!scope)
    return query
  const { domains, versions: requested, subject, releaseDate } = scope
  const sites = domains.map(domain => `site:${domain}`).join(" OR ")
  let terms = query
  if (domains.length) {
    terms = terms
      .replace(siteOperator, " ")
      .replace(/\bOR\b/gi, " ")
      .replace(/\(\s*\)/g, " ")
      .replace(hostPattern, (token, host) =>
        fileExtension.test(host) || members.has(fold(host)) || pythonMember(token)
          ? token
          : " ")
    if (scope.method && !apiMembers(terms).includes(scope.method))
      terms = scope.method
  }
  if (scope.python) {
    if (!domains.length)
      terms = terms.replace(siteOperator, " ")
    if (pythonMember(terms) !== scope.python.member)
      terms = `Python ${scope.python.member}`
  }
  if (scope.pythonVersion && !requested.length) {
    terms = `Python ${scope.pythonVersion} ${terms.replace(/\bpython(?:\s*v?\d+(?:\.\d+){0,2})?\b/gi, " ")}`
  }
  if (subject && !compact(terms).includes(compact(subject))) {
    terms = subject + (releaseDate ? " release date" : "")
  }
  const supplied = versions(terms)
  if (requested.length && (!supplied.length || supplied.some(v => !requested.includes(v)))) {
    const labels = requested.map(v => (/^\d+\.\d+$/.test(v)
      ? `v${v}`
      : v))
    terms = `${terms.replace(versionPattern, " ")} ${labels.join(" ")}`
  }
  return normalizeQuery(`${sites} ${terms}`)
}

function dates(text) {
  const days = new Set()
  const add = (year, month, day) => {
    const date = new Date(Date.UTC(+year, +month - 1, +day))
    if (date.getUTCMonth() === +month - 1 && date.getUTCDate() === +day)
      days.add(date.toISOString().slice(0, 10))
  }
  for (const [, year, month, day] of text.matchAll(
    /(?<!\d)((?:19|20)\d\d)\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/g,
  ))
    add(year, month, day)
  const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ")
  for (const [, dayFirst, name, dayLast, year] of text.matchAll(
    /\b(?:(\d{1,2})\s+)?([a-z]{3,9})\.?(?:\s+(\d{1,2}))?,?\s+((?:19|20)\d\d)\b/gi,
  )) {
    if (dayFirst || dayLast)
      add(year, months.indexOf(name.slice(0, 3).toLowerCase()) + 1, dayFirst || dayLast)
  }
  return days
}
const sourceDates = source => dates([source.title, source.snippet, source.excerpt].join("\n"))

function normalizeQuery(value) {
  const query = String(value || "")
    .normalize("NFKC")
    .replace(/\s+\+\s+/g, " ")
    .replace(/[“”]/g, "\"")
    .replace(/\s+/g, " ")
    .trim()
  if (!query)
    throw new Error("请提供要搜索的问题")
  if (query.length > 350)
    throw new Error("请缩短搜索关键词")
  const privateData
    = /[^\s@]+@[^\s@]+\.[a-z]{2,}\b|(?:^|\D)1[3-9]\d{9}(?!\d)|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{10,}|\b(?:bearer\s+|(?:api[_-]?key|access[_-]?token|password|sessionid)\s*[:=]\s*)\S+|https?:\/\/[^\s?#]+[?#]\S+/iu
  if (privateData.test(query))
    throw new Error("检索词可能含个人信息或凭据，请仅使用公开线索")
  return query
}

function words(value) {
  const tokens = value.replace(/(\p{Script=Han}+)/gu, " $1 ").match(/[\p{L}\p{N}]+/gu) || []
  return unique(
    tokens
      .flatMap((token) => {
        if (!/\p{Script=Han}/u.test(token))
          return [token]
        const parts = [
          ...segments.segment(token),
        ]
          .map(item => item.segment)
          .filter(s => s.length > 1)
        return parts.length
          ? parts
          : [token]
      })
      .filter(s => !ignored.has(s) && !/^(?:p?\d+|第[一二三四五六七八九十]+版?)$/.test(s)),
  )
}

// A generic property is useful for ranking but cannot identify the topic.
// Use whole keywords only on short queries. Keep full book titles and version
// filters on their existing, stricter paths.
const property
  = /^(?:(?:适用|使用|基本|主要|必要|充分|详细|具体|相关|计算|推导|解题|求解|本质)?(?:公式|方法|步骤|过程|条件|定义|含义|区别|说明|解释|例题|解析|教程|示例|推导|计算|求解|特点|性质|原理|应用|作用|文档|用法|思路)|视频|资料|答案|举例说明)$/u
function subjectPhrases(raw) {
  if (raw.length > 100 || /["《》]/u.test(raw))
    return []
  const parts = raw.split(/[\s,，、]+/u)
  if (parts.length > 10)
    return []
  const names = unique(
    parts.filter(
      s =>
        /^\p{Script=Han}{2,14}$/u.test(s)
        && !property.test(s)
        && !ignored.has(s)
        && !/^(?:什么|怎样|如何|为什么|请|帮我)/u.test(s),
    ),
  )
  return names.length === 1
    ? names
    : names.filter(term => term.length > 2)
}

function subjectMatch(term, title, body) {
  // A longer term with a negating prefix is not evidence for its opposite.
  // Do not discard a page that actually discusses both.
  const has = key => title.includes(key) || body.includes(key)
  if (has(term)) {
    const positive = (text) => {
      for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
        if (!i || (!/[不非无]/u.test(text[i - 1]) && !(term === "方差" && text[i - 1] === "协")))
          return true
      }
      return false
    }
    return positive(title) || positive(body)
  }
  // An encyclopedia can title the page with just the headword, e.g. 点积.
  if (title.length >= 2 && term.endsWith(title) && body.includes(term.slice(0, -title.length)))
    return true
  const chars = Array.from(term)
  if (chars.length <= 4 || !has(chars[0] + chars[1]))
    return false
  const pairs = chars.slice(1).map((ch, i) => chars[i] + ch)
  return pairs.filter(has).length >= Math.ceil(pairs.length / 2)
}

function repeatedListing(heading, snippet) {
  const title = compact(heading.split(/\s+[-|—]|_|\|/u, 1)[0])
  if (title.length < 6 || !/\p{Script=Han}/u.test(title))
    return false
  const parts = compact(snippet).split(title)
  if (parts.length < 3 || /[=≈∝<>≤≥]/u.test(snippet))
    return false
  // Index pages often echo the same heading and a download filename.
  const remaining = parts.join("").length
  return remaining < 12 || (remaining < 26 && /\.(?:docx?|pptx?|pdf)\b/iu.test(snippet))
}

function alternateTerms(query) {
  if (
    !/^[\p{Script=Han}a-zA-Z ]+$/u.test(query)
    || /第.+[版册页章]|教材|课本|课件|听力|单元|视频|论文|\b(?:unit|edition|chapter)\b/iu.test(query)
  ) {
    return query
  }
  const subjects = subjectPhrases(query)
  if (subjects.length === 1 && subjects[0].length >= 3 && query.includes(" "))
    return query.replace(subjects[0], `"${subjects[0]}"`)
  if (subjects.length < 2)
    return query
  // Rotate one complete subject to the front, keeping every qualifier.
  const second = subjects[1]
  const parts = query.split(" ")
  parts.splice(parts.indexOf(second), 1)
  return [second, ...parts].join(" ")
}

function topicInLead(title, article, query) {
  // A Chinese reference page can have a traditional title but a simplified
  // extract. Require a named topic in the introduction, not a late mention.
  if (!/^\p{Script=Han}{2,18}$/u.test(title))
    return false
  const subjects = subjectPhrases(query)
  if (subjects.some(term => term.endsWith(title)))
    return true
  if (title.length < 3)
    return false
  const lead = compact(article.slice(0, 90).split(/[。！？\n]/u)[0])
  return subjects.some((term) => {
    const len = Math.min(title.length, term.length)
    if (len < 3)
      return false
    for (let i = 0; i + len <= term.length; i++) {
      if (lead.includes(term.slice(i, i + len)))
        return true
    }
    return false
  })
}

function fields(value) {
  const tokens = value.replace(/\p{Script=Han}/gu, " ")
  const aliases = (tokens.match(/\b[a-z]+(?:[.-][a-z]+)+\b/gi) || []).map(compact)
  return {
    text: compact(value),
    words: new Set([
      ...(tokens.match(/[\p{L}\p{N}]+/gu) || []),
      ...aliases,
    ]),
  }
}

function contains(field, term) {
  return /\p{Script=Han}/u.test(term)
    ? field.text.includes(term)
    : field.words.has(term)
}

// Prefer a short, continuous passage in which the requested properties occur
// together. The title must also match the topic, not just a generic property.
function conceptPassage(title, article, query) {
  const keys = words(fold(query))
  const heading = fields(fold(title))
  if (
    keys.length < 2
    || (!keys.slice(0, 2).some(key => contains(heading, key)) && !topicInLead(title, article, query))
  ) {
    return
  }
  const properties = keys.filter(key => !contains(heading, key))
  const zh = /\p{Script=Han}/u.test(query)
  const width = zh ? 390 : 880
  const content = article
    .slice(0, 100000)
    .replace(/^=.*?=\s*$/gm, " ")
    .replace(/[\u0000-\u001F\s]+/g, " ")
    .trim()
  const sentences = new Intl.Segmenter(zh ? "zh" : "en", { granularity: "sentence" })
  const lines = []
  for (const { segment } of sentences.segment(content)) {
    lines.push(segment)
    if (lines.length >= 1200)
      break
  }
  let best
  let score = 0
  for (let i = 0; i < lines.length; i++) {
    let passage = lines[i]
    if (passage.length > width)
      continue
    for (let j = i + 1; j < lines.length && passage.length + lines[j].length <= width; j++)
      passage += lines[j]
    const body = fields(fold(passage))
    const hits = keys.filter(
      key => contains(body, key) || (key.length > 3 && body.words.has(`${key}s`)),
    )
    if (hits.length < Math.ceil(keys.length * 0.55))
      continue
    const covered = hits.filter(key => properties.includes(key))
    if (covered.length < Math.ceil(properties.length / 2))
      continue
    const relevant = covered.reduce(
      (sum, key) => sum + Math.min(3, body.text.split(compact(key)).length - 1),
      0,
    )
    const points = hits.length + 4 * covered.length + relevant + (/[=≈∝]/u.test(passage)
      ? 1
      : 0)
    if (points > score) {
      score = points
      best = passage.trim()
    }
  }
  return best
}

// Queries often use the English section names of a Chinese MDN article.
// Count only sections actually present. Quoted phrases still match literally.
const mdnSections = [
  ["语法", "syntax"],
  ["参数", "argument arguments parameter parameters"],
  ["回调", "callback"],
  ["返回值", "return returns value"],
  ["异常", "exceptions"],
  ["示例", "example examples"],
  ["兼容性", "compatibility"],
]
function sectionMatch(keys, title, body) {
  const qualifiers = keys.filter(term => !contains(title, term))
  const aliases = new Set(
    mdnSections
      .filter(([label]) => body.text.includes(label))
      .flatMap(([, words]) => words.split(" ")),
  )
  return (
    qualifiers.length
    && qualifiers.filter(term => contains(body, term) || aliases.has(term)).length
    >= Math.ceil(qualifiers.length * 0.55)
  )
}

function identifiers(text) {
  const get = re => unique([
    ...text.matchAll(re),
  ].map(match => match[1]))
  return [
    get(/(?<!\d)((?:19|20)\d{2})(?!\d)/g),
    get(/\bunit\s*(\d+)\b/gi),
    get(/第\s*(\d+)\s*单元/g),
    get(/第\s*([一二三四五六七八九十百\d]+)\s*版/g),
    versions(text),
  ]
}

function sourceKey(address) {
  const url = new URL(address)
  url.hash = ""
  for (const key of [
    ...url.searchParams.keys(),
  ]) {
    if (/^(?:utm_.+|fbclid|gclid)$/i.test(key))
      url.searchParams.delete(key)
  }
  return url.href
}

function rank(sources, query, scope) {
  const sites = []
  const raw = fold(query).replace(siteOperator, (_, domain) => {
    sites.push(domain.replace(/\.$/, ""))
    return " "
  })
  const domains = scope?.domains.length ? scope.domains : sites
  const { paper, python } = referenceQuery(query, scope) || {}
  const methods = python
    ? []
    : scope?.method
      ? [scope.method]
      : apiMembers(raw)
  const intent = scope?.document || documentIntent(raw)
  const quoted = unique(
    [
      ...raw.matchAll(/"([^"]+)"|《([^》]+)》/g),
    ].map(m => compact(m[1] || m[2])),
  )
  const names = unique(
    [
      ...raw.matchAll(/\p{Script=Han}{2,20}?(?:图书馆|博物馆|大学|出版社|研究院|委员会)(?!英语)/gu),
    ].map(m => m[0].replace(/^(?:请|帮我|联网|上网|搜索|查找|查询|查|关于|来自)+/u, "")),
  )
  const groups = unique(
    raw
      .split(/[\s"《》,。]+/u)
      .map(compact)
      .filter(s => s.length >= 3),
  )
  const requested = identifiers(raw)
  if (scope?.versions.length)
    requested[requested.length - 1] = scope.versions
  const releases = requested.at(-1)
  const terms = releases.length
    ? raw.replace(versionPattern, " ")
    : raw
  const keys = words(terms).filter(
    s =>
      !releases.length
      || !/^(?:release[sd]?|version|changelog|log|date|when|was|正式|发布|日期|时间|版本|日志|公告)$/i.test(
        s,
      ),
  )
  const topics
    = intent || releases.length || paper || python || methods.length
      ? []
      : subjectPhrases(terms)
  const ranked = new Map()
  for (const source of sources) {
    let url
    try {
      url = new URL(source?.url)
    }
    catch {
      continue
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      continue
    const host = url.hostname.replace(/\.$/, "")
    if (domains.length && !domains.some(d => host === d || host.endsWith(`.${d}`)))
      continue
    const heading = fold(source.title)
    const snippet = fold(source.snippet)
    if (
      scope?.pythonVersion
      && host === "docs.python.org"
      && !matchesPythonEdition(url.pathname, heading, scope.pythonVersion)
    ) {
      continue
    }
    if (
      python
      && pythonMember(source.title) !== python.member
      && !(host === "docs.python.org" && url.hash === `#${python.member}`)
    ) {
      continue
    }
    if (
      paper
      && host === "arxiv.org"
      && heading.replace(/^\[[^\]]+\]\s*/, "").trim() !== fold(paper)
    ) {
      continue
    }
    if (methods.length) {
      const named = apiMembers(heading)
      const methodPage
        = host === "developer.mozilla.org" || /\.prototype\.|\b\w+\.\w+\(/i.test(heading)
      const candidates = named.length || methodPage
        ? named
        : apiMembers(snippet)
      if (!methods.some(method => candidates.includes(method)))
        continue
    }
    const title = fields(heading)
    const body = fields(snippet)
    const has = term => title.text.includes(term) || body.text.includes(term)
    if (topics.length && !topics.some(term => subjectMatch(term, title.text, body.text)))
      continue
    if (topics.length && !/下载|文档|课件|文件/u.test(raw) && repeatedListing(heading, snippet))
      continue
    if (
      !/视频|观看|短片|\bvideos?\b/i.test(raw)
      && /短?视频大全|视频合集|相关视频搜索|全网视频搜索/u.test(heading)
    ) {
      continue
    }
    if (scope?.subject && !has(compact(scope.subject)))
      continue
    if (!quoted.every(has) || !names.every(has))
      continue
    const visible = identifiers(`${heading}\n${snippet}`)
    if (releases.length) {
      // Do not accept a generic homepage or a new release which mentions
      // the old version only in its snippet. A version in the URL is useful
      // for result pages whose display title has been truncated.
      const titleVersions = versions(heading)
      const pathVersions = versions(url.pathname)
      if (
        [titleVersions, pathVersions].some(
          list => list.length && !list.some(v => releases.includes(v)),
        )
      ) {
        continue
      }
      if (!releases.some(v => visible.at(-1).includes(v) || pathVersions.includes(v)))
        continue
    }
    if (
      requested.some(
        (set, i) => set.length && visible[i].length && !set.some(id => visible[i].includes(id)),
      )
    ) {
      continue
    }
    const hits = keys.filter(term => contains(title, term) || contains(body, term))
    if (
      hits.length < Math.ceil(keys.length * 0.55)
      && !(
        methods.length
        && host === "developer.mozilla.org"
        && source.excerpt
        && sectionMatch(keys, title, body)
      )
    ) {
      continue
    }
    const exact = requested.filter((set, i) => set.some(id => visible[i].includes(id))).length
    const matches = groups.filter(has).length
    if (!keys.length && !quoted.length && !exact && !matches && !has(compact(raw)))
      continue
    const score
      = hits.length
        + 2 * hits.filter(term => contains(title, term)).length
        + 4 * exact
        + 2 * matches
    const tier = documentRank(intent, source)
    if (tier < 0)
      continue
    const key = sourceKey(source.url)
    const previous = ranked.get(key)
    if (!previous || tier > previous.tier || (tier === previous.tier && score > previous.score))
      ranked.set(key, { source, score, tier })
  }
  const sorted = [
    ...ranked.values(),
  ].sort((a, b) => b.tier - a.tier || b.score - a.score)
  return sorted.slice(0, 6).map(entry => entry.source)
}

module.exports = {
  normalizeQuery,
  alternateTerms,
  rank,
  searchScope,
  scopedQuery,
  dates,
  sourceDates,
  referenceQuery,
  conceptPassage,
}
