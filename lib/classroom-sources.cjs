const dns = require("node:dns").promises
const https = require("node:https")
const { readPdfPages } = require("./chat-attachments.cjs")
const { publicAddress } = require("./chat-images.cjs")

const maxBytes = 2 * 1024 * 1024
const formats = ["text/html", "text/plain", "application/pdf"]
const publishedPaths = {
  "developer.mozilla.org":
    /^\/(?:zh-CN|en-US)\/docs\/Web\/JavaScript\/Reference\/Global_Objects\/[A-Za-z0-9]+\/\w+$/,
  "nodejs.org": /^\/en\/blog\/release\/v\d{1,4}\.\d{1,4}\.\d{1,4}$/,
  "www.python.org": /^\/downloads\/release\/python-\d{3,12}\/$/,
  "releases.electronjs.org": /^\/release\/v\d{1,4}\.\d{1,4}\.\d{1,4}$/,
  "www.bilibili.com": /^\/read\/cv\d+\/?$/,
  "news.culr.edu.cn": /^\/ggjxb\/docs\/[a-z0-9/-]+\.pdf$/i,
  "fltrp-gy.oss-cn-shanghai.aliyuncs.com": /^\/gykejianupload\/[\w/.-]+\.pdf$/i,
}

async function collect(body, mime) {
  const format = String(mime || "")
    .split(";")[0]
    .trim()
    .toLowerCase()
  if (!body || !formats.includes(format))
    throw new Error("资料无法读取")
  let size = 0
  const chunks = []
  for await (const chunk of body) {
    size += chunk.length
    if (size > maxBytes)
      throw new Error("资料超过大小限制")
    chunks.push(chunk)
  }
  return {
    format,
    bytes: Buffer.concat(chunks),
  }
}

async function download(value, signal, fetcher) {
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw new Error("资料地址无效")
  url.hash = ""
  if (
    Object.hasOwn(publishedPaths, url.hostname)
    && publishedPaths[url.hostname].test(url.pathname)
  ) {
    // Public library pages may resolve through the user's desktop proxy.
    url.search = ""
    const response = await fetcher(url.href, {
      headers: {
        Accept: formats.join(","),
      },
      credentials: "omit",
      redirect: "error",
      signal,
    })
    if (
      !response.ok
      || !formats.includes(response.headers.get("content-type")?.split(";")[0].trim().toLowerCase())
    ) {
      await response.body?.cancel()
      throw new Error("资料不可用")
    }
    return collect(response.body, response.headers.get("content-type"))
  }
  const addresses = await dns.lookup(url.hostname, { all: true })
  signal.throwIfAborted()
  if (!addresses.length || addresses.some(entry => !publicAddress(entry.address)))
    throw new Error("资料位于非公网地址")
  const address = addresses[0]
  const lookup = (_host, options, callback) =>
    options.all
      ? callback(null, [address])
      : callback(null, address.address, address.family)
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        lookup,
        headers: {
          Accept: formats.join(","),
        },
        signal,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy()
          reject(new Error("资料不可用"))
          return
        }
        collect(response, response.headers["content-type"]).then(resolve, (error) => {
          response.destroy()
          reject(error)
        })
      },
    )
    request.on("error", reject)
  })
}

function segmentPattern(value) {
  const words = value.match(/[\p{L}\p{N}]+/gu) || []
  return words.length
    ? new RegExp(words.join("[^\\p{L}\\p{N}]+"), "iu")
    : null
}

async function readSource(source, patterns, { signal, fetcher, minMatches, wide }) {
  const timeout = AbortSignal.timeout(5200)
  const bounded = signal
    ? AbortSignal.any([signal, timeout])
    : timeout
  const { format, bytes } = await download(source.url, bounded, fetcher)
  let best = null
  const excerpt = (raw, page) => {
    const text = raw.replace(/\s+/g, " ").trim()
    const hits = patterns.map(pattern => text.search(pattern)).filter(index => index >= 0)
    if (!hits.length)
      return
    for (const index of hits) {
      const start = Math.max(0, index - (wide ? 900 : 210))
      const end = index + (wide ? 2200 : 570)
      const score = hits.filter(match => match >= start && match < end).length
      if (score < minMatches)
        continue
      if (!best || score > best.score) {
        best = {
          excerpt: text.slice(start, end),
          excerptPage: page,
          score,
        }
      }
    }
  }
  if (format === "application/pdf") {
    await readPdfPages(bytes, excerpt, { signal: bounded })
  }
  else {
    let raw = bytes.toString("utf8")
    if (format === "text/html" && new URL(source.url).hostname === "developer.mozilla.org") {
      // The navigation lists other methods with very similar names.
      raw = raw.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1] || ""
      const heading = raw.search(/<h1\b/i)
      if (heading < 0)
        return null
      raw = raw.slice(heading)
    }
    excerpt(
      format === "text/html"
        ? raw
            .replace(/<!--[\s\S]*?-->|<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/&(?:nbsp|amp|apos|quot|rsquo|ldquo|rdquo|#39|#8217);/gi, " ")
        : raw,
    )
  }
  return best
    ? {
        excerpt: best.excerpt,
        ...(best.excerptPage
          ? { excerptPage: best.excerptPage }
          : {}),
      }
    : null
}

async function readClassroomSources(
  sources,
  { anchors, signal, fetcher = fetch, minMatches = 1, wide = false },
) {
  const patterns = anchors.map(segmentPattern).filter(Boolean)
  if (!patterns.length)
    return new Map()
  const unique = [
    ...new Map(sources.map(source => [source.url, source])).values(),
  ]
  // Prefer documents over video landing pages, whose text rarely contains the transcript.
  const candidates = [
    ...unique.filter(source => /\.pdf(?:[?#]|$)|\/read\/cv\d+/.test(source.url)),
    ...unique.filter(source => !/\.pdf(?:[?#]|$)|\/(?:read\/cv\d+|video\/)/.test(source.url)),
  ].slice(0, 3)
  const checked = await Promise.allSettled(
    candidates.map(async source => [
      source.url,
      await readSource(source, patterns, { signal, fetcher, minMatches, wide }),
    ]),
  )
  return new Map(
    checked
      .filter(result => result.status === "fulfilled" && result.value[1])
      .map(result => result.value),
  )
}

module.exports = { readClassroomSources }
