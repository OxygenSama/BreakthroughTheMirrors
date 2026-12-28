"use strict"

const { createHash } = require("node:crypto")
const {
  RELEASES_URL,
  API_URL: API,
  MIRROR_API_URL,
  METADATA_TIMEOUT_MS,
  canTryMirror,
  parseVersion,
  publicationTime,
  retryTime,
} = require("./release-check.cjs")

const MAX_UPDATE_BYTES = 96 * 1024 * 1024
const MAX_DETAIL_BYTES = 1024 * 1024
const MIRROR_RELEASES = `https://ghproxy.net/${RELEASES_URL}`
const MIRROR_DOWNLOAD = `${MIRROR_RELEASES}/download/`
const DOWNLOAD_HOSTS = new Set([
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "objects-origin.githubusercontent.com",
  "github-releases.githubusercontent.com",
])
const messages = {
  "invalid-version": "更新版本无效",
  "access": "无法访问更新文件",
  "rate-limit": "更新下载已限流",
  "timeout": "下载更新超时",
  "aborted": "已取消下载",
  "redirect": "更新文件下载地址无效",
  "network": "暂时无法连接更新服务",
  "response": "发布信息无效",
  "asset": "更新文件信息无效",
  "integrity": "更新文件校验失败",
}

class DownloadError extends Error {
  constructor(code, retryAt) {
    super(messages[code])
    this.code = code
    if (retryAt !== undefined)
      this.retryAt = retryAt
  }
}

function updateAssetName(version) {
  const parsed = parseVersion(version)
  if (!parsed || version !== parsed.version)
    throw new DownloadError("invalid-version")
  return `BreakthroughTheMirrors-${version}-win-x64.pjupdate`
}

function discard(stream) {
  try {
    stream?.cancel().catch(() => {})
  }
  catch {}
}

function assetRedirect(location) {
  let url
  try {
    url = new URL(location)
  }
  catch {
    throw new DownloadError("redirect")
  }
  if (
    url.protocol !== "https:"
    || !DOWNLOAD_HOSTS.has(url.hostname)
    || url.port
    || url.username
    || url.password
    || url.hash
  ) {
    throw new DownloadError("redirect")
  }
  return url.href
}

// Only transport failures are retryable. Keep local and validation errors separate.
async function receive(read) {
  try {
    return await read()
  }
  catch {
    throw new DownloadError("network")
  }
}

async function request(url, asset, { fetcher, signal, refresh, confirmLatest }) {
  const mirror = url.startsWith(MIRROR_DOWNLOAD) || url.startsWith(`${MIRROR_API_URL}/`)
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted()
    // When GitHub could not confirm the tag, require the independent file mirror
    // to resolve "latest" to precisely that public package before downloading it.
    const probe = !hop && confirmLatest
    const target = probe
      ? `${MIRROR_RELEASES}/latest/download/${asset.name}`
      : url
    // Build fresh headers on every hop. Signed CDN URLs need no API credentials.
    const headers = {
      "Accept": asset ? "application/octet-stream" : "application/vnd.github+json",
      "User-Agent": "BreakthroughTheMirrors",
      "Accept-Encoding": "identity",
    }
    if (!hop && !mirror)
      headers["X-GitHub-Api-Version"] = "2026-03-10"
    refresh(probe)
    const response = await receive(() =>
      fetcher(target, {
        method: probe ? "HEAD" : "GET",
        headers,
        signal,
        redirect: "manual",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
      }),
    )
    const { status } = response
    const slipped
      = response.redirected
        || response.type === "opaqueredirect"
        || (response.url && response.url !== target)
    if (!signal.aborted && !slipped && !probe && status === 200)
      return response
    discard(response.body)
    signal.throwIfAborted()
    if (slipped)
      throw new DownloadError("redirect")
    if (probe && status === 302) {
      // The mirror uses a root-relative Location. Match its exact value, then
      // request our own fixed URL instead of following the supplied link.
      const location = response.headers.get("location")
      if (location !== url && location !== new URL(url).pathname)
        throw new DownloadError("response")
      continue
    }
    if (status === 302 && asset && !mirror && hop < 2) {
      url = assetRedirect(response.headers.get("location"))
      continue
    }
    if (status >= 300 && status < 400)
      throw new DownloadError("redirect")
    if (
      status === 429
      || (status === 403
        && (response.headers.get("x-ratelimit-remaining") === "0"
          || response.headers.has("retry-after")))
    ) {
      throw new DownloadError("rate-limit", mirror
        ? undefined
        : retryTime(response.headers))
    }
    if (status >= 500 && response.headers.has("retry-after")) {
      throw new DownloadError("network", mirror
        ? undefined
        : retryTime(response.headers))
    }
    if (!hop && [401, 403, 404].includes(status))
      throw new DownloadError("access")
    throw new DownloadError(status >= 500
      ? "network"
      : asset && !probe
        ? "asset"
        : "response")
  }
}

async function readBody(response, { signal, refresh, onProgress }, asset) {
  const limit = asset ? asset.size : MAX_DETAIL_BYTES
  const invalid = asset ? "integrity" : "response"
  const length = response.headers.get("content-length")
  const encoding = response.headers.get("content-encoding")
  if (
    !response.body
    || (length !== null
      && (!/^\d+$/.test(length) || Number(length) > limit || (asset && Number(length) !== limit)))
    || (asset && encoding && encoding !== "identity")
  ) {
    discard(response.body)
    throw new DownloadError(invalid)
  }
  const reader = response.body.getReader()
  const cancel = () => discard(reader)
  signal.addEventListener("abort", cancel, { once: true })
  let size = 0
  let complete = false
  try {
    signal.throwIfAborted()
    const bytes = Buffer.alloc(limit)
    const hash = asset && createHash("sha256")
    let reported = -1
    for (;;) {
      refresh()
      const { done, value } = await receive(() => reader.read())
      signal.throwIfAborted()
      if (done) {
        complete = true
        break
      }
      if (!(value instanceof Uint8Array) || !value.length || size + value.length > limit)
        throw new DownloadError(invalid)
      bytes.set(value, size)
      hash?.update(bytes.subarray(size, size + value.length))
      size += value.length
      // Keep tiny network chunks from flooding the desktop IPC channel.
      const percent = Math.floor((100 * size) / limit)
      if (asset && percent > reported && size < limit) {
        reported = percent
        onProgress?.({ done: size, total: limit })
      }
      signal.throwIfAborted()
    }
    if (!asset)
      return bytes.subarray(0, size)
    if (size !== limit || hash.digest("hex") !== asset.digest.slice(7))
      throw new DownloadError("integrity")
    onProgress?.({ done: size, total: limit })
    return bytes
  }
  finally {
    signal.removeEventListener("abort", cancel)
    if (!complete)
      cancel()
    reader.releaseLock()
  }
}

function findAsset(bytes, tag, name, mirrored, publishedAt) {
  let release
  try {
    release = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  }
  catch {
    throw new DownloadError("response")
  }
  if (
    release?.draft !== false
    || release.prerelease !== false
    || release.tag_name !== tag
    || !Array.isArray(release.assets)
  ) {
    throw new DownloadError("response")
  }
  if (mirrored) {
    const time = publicationTime(release.published_at)
    if (time === null || (publishedAt && time !== publicationTime(publishedAt)))
      throw new DownloadError("response")
  }
  const matches = release.assets.filter(asset => asset?.name === name)
  if (!matches.length)
    return null
  const [asset] = matches
  if (
    matches.length !== 1
    || asset.state !== "uploaded"
    || !Number.isSafeInteger(asset.id)
    || asset.id <= 0
    || !Number.isSafeInteger(asset.size)
    || asset.size <= 0
    || asset.size > MAX_UPDATE_BYTES
  ) {
    throw new DownloadError("asset")
  }
  if (typeof asset.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(asset.digest))
    throw new DownloadError("integrity")
  return asset
}

// An idle transfer can be abandoned without cancelling the entire download.
async function transfer(
  url,
  { fetcher, signal: parent, onProgress },
  asset,
  confirmLatest = false,
) {
  const timeout = new AbortController()
  const signal = AbortSignal.any([parent, timeout.signal])
  let idle
  const refresh = (probe) => {
    if (!asset && idle)
      return
    clearTimeout(idle)
    idle = setTimeout(() => timeout.abort(), !asset || probe
      ? METADATA_TIMEOUT_MS
      : 30000)
  }
  const { promise: cancelled, reject } = Promise.withResolvers()
  const abort = () => reject(new DownloadError("timeout"))
  signal.addEventListener("abort", abort, { once: true })
  try {
    const options = {
      fetcher,
      signal,
      refresh,
      onProgress,
      confirmLatest,
    }
    const data = request(url, asset, options).then(response => readBody(response, options, asset))
    return await Promise.race([data, cancelled])
  }
  finally {
    clearTimeout(idle)
    signal.removeEventListener("abort", abort)
  }
}

async function downloadUpdate({
  version,
  url,
  publishedAt,
  viaMirror = false,
  fetcher = globalThis.fetch,
  signal,
  onProgress,
} = {}) {
  const name = updateAssetName(version)
  const prefix = `${RELEASES_URL}/tag/`
  if (url !== prefix + version && url !== `${prefix}v${version}`)
    throw new DownloadError("response")
  if (signal?.aborted)
    throw new DownloadError("aborted")

  const tag = url.slice(prefix.length)
  const timeout = new AbortController()
  const combined = signal
    ? AbortSignal.any([signal, timeout.signal])
    : timeout.signal
  const deadline = setTimeout(() => timeout.abort(), 5 * 60 * 1000)
  const options = { fetcher, signal: combined, onProgress }
  try {
    const path = `/tags/${tag}`
    let detail
    if (!viaMirror) {
      try {
        detail = await transfer(API + path, options)
      }
      catch (error) {
        if (combined.aborted || !(error instanceof DownloadError) || !canTryMirror(error))
          throw error
        viaMirror = true
      }
    }
    if (viaMirror)
      detail = await transfer(MIRROR_API_URL + path, options)
    const asset = findAsset(detail, tag, name, viaMirror, publishedAt)
    if (!asset)
      return null
    const mirrorUrl = `${MIRROR_DOWNLOAD + tag}/${name}`
    // Never use a proxy-provided asset ID or download URL to construct a request.
    if (viaMirror)
      return await transfer(mirrorUrl, options, asset, true)
    try {
      return await transfer(`${API}/assets/${asset.id}`, options, asset)
    }
    catch (error) {
      if (combined.aborted || !(error instanceof DownloadError) || !canTryMirror(error))
        throw error
      // Start over with GitHub's size and digest. Never forward signed CDN URLs.
      onProgress?.({ done: 0, total: asset.size })
      return await transfer(mirrorUrl, options, asset)
    }
  }
  catch (error) {
    if (signal?.aborted)
      throw new DownloadError("aborted")
    if (timeout.signal.aborted)
      throw new DownloadError("timeout")
    if (error instanceof DownloadError)
      throw error
    throw new DownloadError("network")
  }
  finally {
    clearTimeout(deadline)
  }
}

module.exports = { downloadUpdate, updateAssetName, MAX_UPDATE_BYTES }
