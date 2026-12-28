const { retryTime, timestamp } = require("./retry-time.cjs")

const RELEASES_URL = "https://github.com/OxygenSama/BreakthroughTheMirrors/releases"
const API_URL = "https://api.github.com/repos/OxygenSama/BreakthroughTheMirrors/releases"
const MIRROR_API_URL = `https://gh-proxy.com/${API_URL}`
const PAGE_SIZE = 30
const MAX_PAGES = 3
const MAX_PAGE_BYTES = 1024 * 1024
const METADATA_TIMEOUT_MS = 8000
const messages = {
  "invalid-version": "当前版本格式无效",
  "access": "暂时无法访问发布记录",
  "rate-limit": "版本查询已限流",
  "timeout": "版本查询超时",
  "aborted": "版本查询已取消",
  "redirect": "版本查询返回了重定向",
  "network": "暂时无法连接更新服务",
  "response": "版本查询返回了无效数据",
  "incomplete": "未能核对完整的发布记录",
}

class ReleaseCheckError extends Error {
  constructor(code, retryAt) {
    super(messages[code])
    this.code = code
    if (retryAt !== undefined)
      this.retryAt = retryAt
  }
}

function parseVersion(value) {
  if (typeof value !== "string")
    return null
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value)
  if (!match || match[0] !== value)
    return null
  const [major, minor, patch] = match.slice(1).map(Number)
  if (![major, minor, patch].every(Number.isSafeInteger))
    return null
  return {
    version: value.replace(/^v/, ""),
    major,
    minor,
    patch,
  }
}

function compareVersion(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
}

function publicationTime(value) {
  if (
    typeof value !== "string"
    || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ) {
    return null
  }
  const time = Date.parse(value)
  return Number.isFinite(time)
    ? time
    : null
}

function releaseCandidate(release) {
  if (release?.draft !== false || release.prerelease !== false)
    return null
  const tag = release.tag_name
  const parsed = parseVersion(tag)
  if (!parsed)
    return null
  const time = publicationTime(release.published_at)
  return time === null
    ? null
    : { parsed, tag, time }
}

function discard(stream) {
  try {
    stream?.cancel().catch(() => {})
  }
  catch {}
}

function canTryMirror(error) {
  return !error.retryAt && (error.code === "network" || error.code === "timeout")
}

async function readReleasePage(response, signal) {
  const declaredSize = response.headers.get("content-length")
  if (Number(declaredSize) > MAX_PAGE_BYTES || !response.body) {
    discard(response.body)
    throw new ReleaseCheckError("response")
  }
  const reader = response.body.getReader()
  const cancel = () => discard(reader)
  signal.addEventListener("abort", cancel, { once: true })
  const chunks = []
  let size = 0
  let complete = false
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) {
        complete = true
        break
      }
      if (!value.byteLength)
        throw new ReleaseCheckError("response")
      size += value.byteLength
      if (size > MAX_PAGE_BYTES)
        throw new ReleaseCheckError("response")
      chunks.push(value)
    }
    let rows
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))
      rows = JSON.parse(text)
    }
    catch {
      throw new ReleaseCheckError("response")
    }
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE)
      throw new ReleaseCheckError("response")
    return rows
  }
  finally {
    signal.removeEventListener("abort", cancel)
    if (!complete)
      cancel()
    reader.releaseLock()
  }
}

async function fetchPage(api, page, fetcher, signal, clock) {
  signal.throwIfAborted()
  const url = `${api}?per_page=${PAGE_SIZE}&page=${page}`
  const response = await fetcher(url, {
    method: "GET",
    signal,
    redirect: "manual",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    headers: {
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
      "User-Agent": "BreakthroughTheMirrors",
    },
  })
  if (signal.aborted) {
    discard(response.body)
    signal.throwIfAborted()
  }
  const status = response.status
  if (
    response.redirected
    || response.type === "opaqueredirect"
    || (status >= 300 && status < 400)
    || (response.url && response.url !== url)
  ) {
    discard(response.body)
    throw new ReleaseCheckError("redirect")
  }
  if (status !== 200) {
    discard(response.body)
    if (
      status === 429
      || (status === 403
        && (response.headers.get("x-ratelimit-remaining") === "0"
          || response.headers.has("retry-after")))
    ) {
      throw new ReleaseCheckError("rate-limit", retryTime(response.headers, clock()))
    }
    if (status >= 500 && response.headers.has("retry-after"))
      throw new ReleaseCheckError("network", retryTime(response.headers, clock()))
    if ([401, 403, 404].includes(status))
      throw new ReleaseCheckError("access")
    throw new ReleaseCheckError(status >= 500
      ? "network"
      : "response")
  }
  const rows = await readReleasePage(response, signal)
  // Honor the existence of a next page without making requests to links supplied by a response.
  const hasNext = /;\s*rel\s*=\s*(?:"next"|next)(?=\s*(?:[,;]|$))/i.test(
    response.headers.get("link") || "",
  )
  return { rows, hasNext }
}

async function findRelease(api, current, fetcher, signal, clock) {
  let best = null
  let hasNext = false
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await fetchPage(api, page, fetcher, signal, clock)
    hasNext = result.hasNext
    for (const row of result.rows) {
      const candidate = releaseCandidate(row)
      if (!candidate)
        continue
      const order = best
        ? compareVersion(candidate.parsed, best.parsed)
        : 1
      if (
        order > 0
        || (order === 0
          && (candidate.time > best.time
            || (candidate.time === best.time && candidate.tag < best.tag)))
      ) {
        best = candidate
      }
    }
    if (!hasNext)
      break
  }
  if (!best || compareVersion(best.parsed, current) <= 0) {
    // A blank or malformed proxy feed is not evidence that the app is up to date.
    if (hasNext || (!best && api === MIRROR_API_URL))
      throw new ReleaseCheckError("incomplete")
    return null
  }
  return {
    version: best.parsed.version,
    url: `${RELEASES_URL}/tag/${encodeURIComponent(best.tag)}`,
    publishedAt: new Date(best.time).toISOString(),
  }
}

async function checkSource(api, current, fetcher, signal, clock) {
  if (signal?.aborted)
    throw new ReleaseCheckError("aborted")

  const timeout = new AbortController()
  const requestSignal = signal
    ? AbortSignal.any([signal, timeout.signal])
    : timeout.signal
  const timer = setTimeout(() => timeout.abort(), METADATA_TIMEOUT_MS)
  let abort
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(new ReleaseCheckError(signal?.aborted ? "aborted" : "timeout"))
    requestSignal.addEventListener("abort", abort, { once: true })
  })
  try {
    return await Promise.race([
      findRelease(api, current, fetcher, requestSignal, clock),
      cancelled,
    ])
  }
  catch (error) {
    if (signal?.aborted)
      throw new ReleaseCheckError("aborted")
    if (timeout.signal.aborted)
      throw new ReleaseCheckError("timeout")
    // An intermediary's clock or Retry-After must never lock out the official feed.
    if (api === MIRROR_API_URL && error instanceof ReleaseCheckError && error.retryAt)
      throw new ReleaseCheckError(error.code)
    if (error instanceof ReleaseCheckError)
      throw error
    throw new ReleaseCheckError("network")
  }
  finally {
    clearTimeout(timer)
    requestSignal.removeEventListener("abort", abort)
  }
}

async function checkRelease({
  currentVersion,
  knownVersion,
  fetcher = globalThis.fetch,
  signal,
  now,
  clock = now === undefined
    ? Date.now
    : () => now,
} = {}) {
  const current = parseVersion(currentVersion)
  if (!current)
    throw new ReleaseCheckError("invalid-version")
  try {
    return await checkSource(API_URL, current, fetcher, signal, clock)
  }
  catch (error) {
    if (signal?.aborted || !canTryMirror(error))
      throw error
  }
  // Restart pagination on one source. A cached mirror cannot withdraw a known update.
  const release = await checkSource(MIRROR_API_URL, current, fetcher, signal, clock)
  const known = parseVersion(knownVersion)
  if (
    known
    && compareVersion(known, current) > 0
    && (!release || compareVersion(parseVersion(release.version), known) < 0)
  ) {
    throw new ReleaseCheckError("incomplete")
  }
  return release && { ...release, viaMirror: true }
}

module.exports = {
  RELEASES_URL,
  API_URL,
  MIRROR_API_URL,
  METADATA_TIMEOUT_MS,
  checkRelease,
  canTryMirror,
  parseVersion,
  compareVersion,
  publicationTime,
  retryTime,
  timestamp,
}
