"use strict"

const { blankCount } = require("./paper-answers.cjs")
const { cleanText } = require("./platform.cjs")

function plain(value) {
  // A signed recording URL is not learning material. Never pass its query,
  // user credentials, or the corresponding download token to the model.
  return String(value ?? "")
    .replace(/https?:\/\/[^\s"'<>，。；！、）】]+/gi, (link) => {
      try {
        const url = new URL(link)
        if (
          url.username
          || url.password
          || /\.(?:mp3|m4a|wav|ogg|flac|aac|opus)$/i.test(url.pathname)
        ) {
          return ""
        }
        if (
          [
            ...url.searchParams.keys(),
          ].some(key =>
            /token|cookie|session|auth|sign|credential|accesskey|secret|api[_-]?key/i.test(key),
          )
        ) {
          return ""
        }
      }
      catch {
        return ""
      }
      return link
    })
    .replace(/[ \t\u00A0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim()
}

function materialText(html) {
  return plain(
    cleanText(String(html || "").replace(/<br\b[^>]*>|<\/(?:p|div|li|tr)>/gi, "\n")),
  ).replace(/\n{3,}/g, "\n\n")
}

function blankText(question) {
  const source = String(question.html || question.body || "")
  let position = 0
  const marked = source.replace(
    /<([a-z][\w-]*)\b[^<>]*?\bclass\s*=\s*(?:"[^"]*\bblank-item\b[^"]*"|'[^']*\bblank-item\b[^']*'|blank-item\b)[^<>]*>(?:[^<>]*<\/\1\s*>)?/gi,
    () => ` [blank ${++position}] `,
  )
  if (position)
    return materialText(marked).replace(/\] +(?=[.,!?，。！？；])/g, "]")
  return plain(question.body || materialText(source)).replace(
    /[_＿]{2,}|\[blank\s*\d+\]/gi,
    () => `[blank ${++position}]`,
  )
}

function assignmentInput(questions, transcripts) {
  const groups = new Map()
  const contexts = new Map()
  const input = questions.map((q) => {
    const entry = {
      id: q.id,
      type: q.type,
      body: q.type === 4
        ? blankText(q)
        : plain(q.body),
    }
    if (q.type === 4)
      entry.blankCount = blankCount(q)
    if (q.groupHtml) {
      if (!contexts.has(q.groupHtml))
        contexts.set(q.groupHtml, materialText(q.groupHtml))
      const text = contexts.get(q.groupHtml)
      if (text) {
        if (!groups.has(text))
          groups.set(text, [])
        groups.get(text).push(entry)
      }
    }
    entry.options = (q.options || []).map(({ label, content }) => ({
      label,
      content: plain(content),
    }))
    return entry
  })
  const readingMaterials = []
  for (const [text, entries] of groups) {
    if (entries.length === 1) {
      entries[0].context = text
    }
    else {
      readingMaterials.push({
        questionIds: entries.map(entry => entry.id),
        text,
      })
    }
  }
  return {
    questions: input,
    ...(readingMaterials.length
      ? { readingMaterials }
      : {}),
    listeningTranscripts: transcripts,
  }
}
module.exports = { assignmentInput }
