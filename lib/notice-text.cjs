"use strict"

// Announcement bodies are rendered with textContent. Inline formatting changes
// do not delimit words. Only structural elements and explicit breaks end a line.
const named = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  ensp: "\u2002",
  emsp: "\u2003",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
}
function decode(text) {
  return text
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
      if (!key.startsWith("#")) {
        return Object.hasOwn(named, key.toLowerCase())
          ? named[key.toLowerCase()]
          : entity
      }
      const code
        = key[1].toLowerCase() === "x"
          ? Number.parseInt(key.slice(2), 16)
          : Number(key.slice(1))
      return code > 0 && code <= 0x10FFFF && !(code >= 0xD800 && code <= 0xDFFF)
        ? String.fromCodePoint(code)
        : entity
    })
    .replace(/[\u200B\uFEFF]/g, "")
    .replace(/\xA0/g, " ")
}

const block
  = /^(?:p|div|li|ul|ol|section|article|header|footer|aside|blockquote|h[1-6]|pre|table|tr|hr|o:p)$/i
const tag = /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi

function noticeText(value) {
  const raw = typeof value === "string"
    ? value
    : value?.text || value?.html || value?.description
  if (typeof raw !== "string")
    return ""
  const source = raw.replace(/\r\n?/g, "\n")
  if (!/<(?:[a-z][\w:-]*[\s/>]|!--)/i.test(source))
    return decode(source).trim()
  const lines = []
  let line = ""
  let index = 0
  let hidden = ""
  function finishLine(explicit = false) {
    const text = line.trim()
    if (text || (explicit && lines.length && lines.at(-1)))
      lines.push(text)
    line = ""
  }
  function append(text) {
    if (!text || hidden || (text.includes("\n") && !text.trim()))
      return
    line += decode(text.replace(/[ \t\n\f]+/g, " "))
  }
  for (const match of source.matchAll(tag)) {
    append(source.slice(index, match.index))
    index = match.index + match[0].length
    const closing = match[1]
    const name = match[2]?.toLowerCase()
    if (!name)
      continue
    if (hidden) {
      if (closing && name === hidden)
        hidden = ""
    }
    else if (/^(?:audio|script|style|template|head)$/.test(name)) {
      if (!closing && !match[0].endsWith("/>"))
        hidden = name
    }
    else if (name === "br" && !closing) {
      finishLine(true)
    }
    else if (block.test(name)) {
      finishLine()
    }
    else if (closing && (name === "td" || name === "th")) {
      line += " "
    }
  }
  append(source.slice(index))
  finishLine()
  return lines.join("\n").trim()
}

function noticeDescription(content) {
  return {
    description: noticeText(content),
    descriptionFormat: 2,
  }
}

module.exports = { noticeText, noticeDescription }
