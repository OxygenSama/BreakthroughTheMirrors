const opening = [
  "<|DSML|",
  "</|DSML|",
  "<||DSML||",
  "</||DSML||",
]
const tagPattern
  = /^<\s*(\/\s*)?([|｜](?:\s*[|｜])?)\s*DSML\s*([|｜](?:\s*[|｜])?)\s*([a-z_]+)(\s[^<>]*)?>$/
const containers = new Set(["calls", "function_calls"])
const limit = 16 * 1024

function parseSearches(body) {
  const invocation
    = /\s*<invoke\s+name\s*=\s*(["'])web_search\1\s*>\s*<parameter\s+name\s*=\s*(["'])query\2\s+string\s*=\s*(["'])true\3\s*>([\s\S]*?)<\/parameter>\s*<\/invoke>/gy
  const queries = []
  let offset = 0
  while (body.slice(offset).trim()) {
    const match = invocation.exec(body)
    if (!match || queries.length === 8)
      return null
    const query = match[4].trim()
    if (!query || query.length > 350 || /<\/?(?:invoke|parameter)\b/.test(query))
      return null
    queries.push(query)
    offset = invocation.lastIndex
  }
  return queries.length ? queries : null
}

// Hold only a possible DSML tag or its block so ordinary replies keep streaming.
function createToolMarkupReader(onText) {
  let pending = ""
  let block = null
  let sawMarkup = false
  let malformed = false
  const queries = []
  function writeText(value) {
    if (!value)
      return
    if (!block) {
      onText(value)
      return
    }
    if (block.body.length + value.length > limit) {
      malformed = true
      return
    }
    block.body += value
  }
  function handleTag(match) {
    sawMarkup = true
    if (!match) {
      malformed = true
      return
    }
    const [, closing, left, right, name, attributes = ""] = match
    if (left.replace(/\s/g, "").length !== right.replace(/\s/g, "").length) {
      malformed = true
      return
    }
    if (!block) {
      if (!closing)
        block = { name, body: "" }
      if (closing || !containers.has(name) || attributes.trim())
        malformed = true
      return
    }
    if (closing && name === block.name) {
      const searches = containers.has(name) && !attributes.trim() && parseSearches(block.body)
      if (!searches || queries.length + searches.length > 8)
        malformed = true
      else queries.push(...searches)
      block = null
    }
    else {
      writeText(`<${closing ? "/" : ""}${name}${attributes}>`)
    }
  }
  function drain(final) {
    while (pending) {
      const start = pending.indexOf("<")
      if (start < 0) {
        writeText(pending)
        pending = ""
        return
      }
      if (start) {
        writeText(pending.slice(0, start))
        pending = pending.slice(start)
      }
      const sample = pending.slice(0, 128).replace(/\s/g, "").replace(/｜/g, "|")
      if (opening.some(prefix => sample.startsWith(prefix))) {
        const boundary = pending.slice(1).search(/[<>]/) + 1
        if (!boundary) {
          if (!final && pending.length <= 512)
            return
          handleTag(null)
          pending = ""
          return
        }
        const complete = pending[boundary] === ">"
        handleTag(complete
          ? pending.slice(0, boundary + 1).match(tagPattern)
          : null)
        pending = pending.slice(boundary + (complete ? 1 : 0))
      }
      else if (
        !final
        && pending.length < 128
        && opening.some(prefix => prefix.startsWith(sample))
      ) {
        return
      }
      else {
        writeText("<")
        pending = pending.slice(1)
      }
    }
  }
  return {
    push(value) {
      pending += value
      drain(false)
    },
    finish() {
      drain(true)
      return { sawMarkup, malformed: malformed || !!block, queries }
    },
  }
}

function cleanSavedReply(message) {
  if (message.role !== "assistant" || !message.content.includes("DSML"))
    return message
  const chunks = []
  const reader = createToolMarkupReader(value => chunks.push(value))
  reader.push(message.content)
  if (!reader.finish().sawMarkup)
    return message
  const content = chunks.join("")
  const reply = { ...message, content }
  if (!message.error && !message.images?.length && !content.trim())
    reply.error = "联网搜索未生成回答，请重新发送问题"
  return reply
}

module.exports = { createToolMarkupReader, cleanSavedReply }
