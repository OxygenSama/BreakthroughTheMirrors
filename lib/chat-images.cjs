const dns = require("node:dns").promises
const https = require("node:https")
const net = require("node:net")
const { imageData } = require("./chat-attachments.cjs")

function publicAddress(ip) {
  if (net.isIP(ip) === 4) {
    const a = ip.split(".").map(Number)
    return !(
      a[0] === 0
      || a[0] === 10
      || a[0] === 127
      || a[0] >= 224
      || (a[0] === 169 && a[1] === 254)
      || (a[0] === 172 && a[1] >= 16 && a[1] <= 31)
      || (a[0] === 192 && a[1] === 168)
      || (a[0] === 100 && a[1] >= 64 && a[1] <= 127)
      || (a[0] === 198 && [18, 19].includes(a[1]))
    )
  }
  return net.isIP(ip) === 6 && /^2[0-9a-f]{3}:/i.test(ip)
}
const imageFormats = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]
async function downloadImage(url, options, redirects = 0) {
  const { formats, maxBytes, timeout } = options
  options.signal?.throwIfAborted()
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443"))
    throw new Error("仅支持 HTTPS 图片")
  const addresses = await dns.lookup(url.hostname, { all: true })
  options.signal?.throwIfAborted()
  if (!addresses.length || addresses.some(entry => !publicAddress(entry.address)))
    throw new Error("不允许访问本机或私有网络图片")
  const address = addresses[0]
  const lookup = (_host, opts, callback) =>
    opts.all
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
        signal: options.signal || AbortSignal.timeout(timeout),
      },
      (response) => {
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          response.destroy()
          if (redirects >= 3 || !response.headers.location)
            return reject(new Error("图片跳转无效"))
          let target
          try {
            target = new URL(response.headers.location, url)
          }
          catch (error) {
            reject(error)
            return
          }
          downloadImage(target, options, redirects + 1).then(resolve, reject)
          return
        }
        const mime = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase()
        if (response.statusCode !== 200 || !formats.includes(mime)) {
          response.destroy()
          reject(new Error("图片不可用或格式不支持"))
          return
        }
        let size = 0
        const chunks = []
        response.on("data", (chunk) => {
          size += chunk.length
          if (size > maxBytes) {
            response.destroy(new Error("图片超过大小限制"))
            return
          }
          chunks.push(chunk)
        })
        response.on("error", reject)
        response.on("end", () =>
          resolve(`data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`))
      },
    )
    request.on("error", reject)
  })
}
async function resolveImage(value, { signal } = {}) {
  signal?.throwIfAborted()
  if (typeof value !== "string")
    throw new TypeError("图片地址无效")
  if (value.startsWith("data:"))
    return imageData(value).data
  return downloadImage(new URL(value), {
    formats: imageFormats,
    maxBytes: 12 * 1024 * 1024,
    signal: signal
      ? AbortSignal.any([
          signal,
          AbortSignal.timeout(15000),
        ])
      : AbortSignal.timeout(15000),
  })
}
async function resolveAvatar(value, fetchOfficial = fetch) {
  const url = new URL(value)
  const maxBytes = 512 * 1024
  const timeout = 6000
  // Rain Classroom's own image CDN may resolve through a local proxy.
  // Only this CDN uses the app's network stack, with no credentials or redirects.
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || url.port
    || !/^qn-[a-z0-9]+\.yuketang\.cn$/.test(url.hostname)
  ) {
    return downloadImage(url, { formats: imageFormats, maxBytes, timeout })
  }
  const response = await fetchOfficial(url.href, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
    headers: {
      Accept: imageFormats.join(","),
    },
  })
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  if (!response.ok || !response.body || !imageFormats.includes(mime)) {
    await response.body?.cancel()
    throw new Error("头像图片不可用")
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes)
      throw new Error("头像图片超过大小限制")
    chunks.push(chunk)
  }
  return imageData(`data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`).data
}
async function resolveFavicon(site) {
  if (
    typeof site !== "string"
    || site.length > 253
    || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(site)
  ) {
    return null
  }
  if (/\.(?:local|localhost|internal|test|invalid|example|onion|lan|home|arpa)$/i.test(site))
    return null
  const formats = [
    ...imageFormats,
    "image/x-icon",
    "image/vnd.microsoft.icon",
    "image/ico",
  ]
  const options = { formats, maxBytes: 128 * 1024, timeout: 3500 }
  try {
    return await downloadImage(new URL(`https://${site}/favicon.ico`), options)
  }
  catch {
    return null
  }
}
module.exports = {
  resolveImage,
  resolveAvatar,
  resolveFavicon,
  publicAddress,
}
