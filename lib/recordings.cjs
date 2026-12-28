"use strict"

const hosts = [
  "yuketang.cn",
  "xuetangx.com",
  "myqcloud.com",
  "qcloud.com",
  "clouddn.com",
  "qbox.me",
  "aliyuncs.com",
]
const audioSuffix = /\.(?:mp3|m4a|wav|ogg|flac|aac|opus)$/i
const otherMedia
  = /\.(?:mp4|m4v|avi|mov|wmv|webm|m3u8|png|jpe?g|webp|bmp|svg|gif|ico|vtt|srt|pdf|pptx?|docx?|xlsx?)$/i

function recordingUrl(value, base) {
  try {
    const url = new URL(value.replace(/&amp;/gi, "&"), base)
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      return
    if (!hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`)))
      return
    url.hash = ""
    return url
  }
  catch {}
}

function audioSources(questions) {
  const urls = new Set()
  function add(value, audio = false) {
    const url = recordingUrl(value)
    if (url && (audioSuffix.test(url.pathname) || (audio && !otherMedia.test(url.pathname))))
      urls.add(url.href)
  }
  function scan(value, depth, audio) {
    if (depth > 8)
      return
    if (typeof value === "string") {
      if (audio && /^https:\/\/[^\s"'<>]+$/i.test(value))
        add(value, true)
      // A source element can belong to a video or picture. Accept untyped,
      // extensionless media only inside an explicit audio element or field.
      const markup = /<(\/?)(audio|source)\b[^>]*>/gi
      let inside = false
      for (const [tag, closing, kind] of value.matchAll(markup)) {
        if (kind.toLowerCase() === "audio")
          inside = !closing
        if (closing)
          continue
        const src = tag.match(/(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i)
        if (src)
          add(src[1] || src[2] || src[3], inside || /\btype\s*=\s*["']?audio\//i.test(tag))
        if (kind.toLowerCase() === "audio" && /\/>$/.test(tag))
          inside = false
      }
      for (const [link] of value.matchAll(/https:\/\/[^\s"'<>，。；！、）】]+/gi)) {
        add(link.replace(/[.,;!?\])]+$/g, ""))
      }
    }
    else if (Array.isArray(value)) {
      for (const part of value) scan(part, depth + 1, audio)
    }
    else if (value && typeof value === "object") {
      const typed = [
        value.type,
        value.mime,
        value.mimeType,
        value.media_type,
      ].some(
        type => typeof type === "string" && /^(?:audio|sound)(?:\/|$)/i.test(type),
      )
      for (const [key, part] of Object.entries(value)) {
        if (/answer|result|user|token|cookie|poster|thumbnail|image_url|cover_url/i.test(key))
          continue
        const linkField = /^(?:url|src|link|path|sources?|files?|data|media)$/i.test(key)
        scan(part, depth + 1, /audio|sound/i.test(key) || (linkField && (audio || typed)))
      }
    }
  }
  for (const question of questions) {
    scan(question.raw, 0, false)
    scan(question.groupHtml, 0, false)
  }
  return [...urls]
}

async function fetchRecording(url, { fetcher, signal }) {
  let target = recordingUrl(url)
  for (let hop = 0; target && hop <= 4; hop++) {
    signal?.throwIfAborted()
    const response = await fetcher(target.href, { signal, redirect: "manual", credentials: "omit" })
    if (![301, 302, 303, 307, 308].includes(response.status))
      return response
    const next = response.headers.get("location")
    await response.body?.cancel()
    target = next && recordingUrl(next, target)
  }
  throw new Error("听力录音地址不可用，请到雨课堂查看")
}

module.exports = { audioSources, fetchRecording }
