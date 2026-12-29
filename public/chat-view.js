;(function (root) {
  const escape = value =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
  const imageUrls = text =>
    [
      ...String(text || "").matchAll(
        /!\[[^\]]*\]\((https:\/\/[^\s)]+|data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+)\)/g,
      ),
    ].map(m => m[1])
  function figure(url, name = "AI 生成的图片") {
    if (
      typeof url !== "string"
      || (!/^https:\/\/[^\s<>"']+$/.test(url)
        && !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url))
    ) {
      return ""
    }
    return `<figure class="chat-image"><img src="${escape(url)}" alt="${escape(name)}" loading="lazy" referrerpolicy="no-referrer" draggable="false"></figure>`
  }
  const inline = text =>
    escape(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  function rich(text) {
    const regex
      = /(!?)\[([^\]]*)\]\((https?:\/\/[^\s)]+|data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+)\)/g
    let output = ""
    let at = 0
    for (const m of text.matchAll(regex)) {
      output += inline(text.slice(at, m.index))
      if (m[1])
        output += figure(m[3], m[2] || "AI 生成的图片")
      else if (/^https?:\/\//.test(m[3]))
        output += `<a href="${escape(m[3])}" target="_blank" rel="noopener noreferrer">${inline(m[2] || m[3])}</a>`
      else output += inline(m[0])
      at = m.index + m[0].length
    }
    return output + inline(text.slice(at))
  }

  function svgPreview(code) {
    if (
      !root.DOMPurify
      || typeof DOMParser === "undefined"
      || code.length > 300000
      || !/^\s*<svg[\s>]/i.test(code)
      || !/<\/svg>\s*$/i.test(code)
    ) {
      return ""
    }
    try {
      const clean = root.DOMPurify.sanitize(code, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: [
          "script",
          "foreignObject",
          "style",
          "image",
          "use",
          "a",
          "animate",
          "animateMotion",
          "animateTransform",
          "set",
        ],
        FORBID_ATTR: ["href", "xlink:href", "style"],
      })
      const doc = new DOMParser().parseFromString(clean, "image/svg+xml")
      const svg = doc.documentElement
      if (
        svg.localName !== "svg"
        || doc.querySelector("parsererror")
        || doc.querySelectorAll("*").length > 5000
      ) {
        return ""
      }
      for (const node of doc.querySelectorAll("*")) {
        for (const attribute of [...node.attributes]) {
          const references = [
            ...attribute.value.matchAll(/url\(\s*['"]?([^)'"]+)/gi),
          ]
          if (references.some(m => !m[1].trim().startsWith("#")))
            node.removeAttribute(attribute.name)
        }
      }
      svg.setAttribute("xmlns", "http://www.w3.org/2000/svg")
      const source = new XMLSerializer().serializeToString(svg)
      const bytes = new TextEncoder().encode(source)
      let binary = ""
      for (const b of bytes) binary += String.fromCharCode(b)
      const data = `data:image/svg+xml;base64,${btoa(binary)}`
      return `<figure class="chat-image chat-svg-preview"><img src="${data}" alt="AI 生成的 SVG 图片" loading="lazy" draggable="false"></figure>`
    }
    catch {
      return ""
    }
  }
  function tableCells(line) {
    if (!line?.includes("|"))
      return []
    const value = line.trim()
    const cells = value.replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/)
    return cells.map(cell => cell.trim().replace(/\\\|/g, "|"))
  }
  function markdown(text) {
    const tokens = []
    const nonce = Math.random().toString(36).slice(2)
    const token = (html) => {
      const key = `\uE000CHAT${nonce}_${tokens.length}\uE001`
      tokens.push([key, html])
      return key
    }
    const codeBlock = code => `<pre><code>${escape(code)}</code></pre>`
    let source = String(text || "")
    source = source.replace(/^\s*```[^\n]*\n([\s\S]*?)^\s*```\s*$/gm, (_all, code) => {
      const preview = svgPreview(code.trim())
      return token(
        preview
          ? `${preview}<details class="chat-svg-source"><summary>查看 SVG 代码</summary>${codeBlock(code)}</details>`
          : codeBlock(code),
      )
    })
    source = source.replace(/`([^`\n]+)`/g, (_all, code) => token(`<code>${escape(code)}</code>`))
    const katex
      = root.katex || (typeof module === "object" && module.exports
        ? require("katex")
        : null)
    const math = (formula, display) => {
      try {
        return token(
          `<span class="chat-math${display ? " display" : ""}">${katex.renderToString(formula, {
            output: "mathml",
            displayMode: display,
            throwOnError: false,
            trust: false,
            strict: "ignore",
          })}</span>`,
        )
      }
      catch {
        return escape(formula)
      }
    }
    if (katex) {
      source = source.replace(/\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g, (_m, a, b) =>
        math(a ?? b, true))
      source = source.replace(/\\\(([\s\S]*?)\\\)|\$([^$\n]+)\$/g, (_m, a, b) =>
        math(a ?? b, false))
    }
    let code = false
    let lines = []
    const output = []
    let list = false
    const endList = () => {
      if (list) {
        output.push("</ul>")
        list = false
      }
    }
    const input = source.split(/\r?\n/)
    for (let i = 0; i < input.length; i++) {
      const line = input[i]
      if (/^\s*```/.test(line)) {
        endList()
        if (code) {
          output.push(codeBlock(lines.join("\n")))
          lines = []
        }
        code = !code
        continue
      }
      if (code) {
        lines.push(line)
        continue
      }
      if (/^\s*>/.test(line)) {
        endList()
        const quote = []
        while (i < input.length && /^\s*>/.test(input[i]))
          quote.push(rich(input[i++].replace(/^\s*>\s?/, "")))
        i--
        output.push(`<blockquote>${quote.join("<br>")}</blockquote>`)
        continue
      }
      const dividerIndex = input[i + 1]?.trim()
        ? i + 1
        : i + 2
      const header = tableCells(line)
      const divider = tableCells(input[dividerIndex])
      if (
        header.length > 1
        && divider.length === header.length
        && divider.every(cell => /^:?-{3,}:?$/.test(cell))
      ) {
        endList()
        const row = (cells, tag) =>
          `<tr>${cells
            .map((cell, index) => {
              const marker = divider[index]
              const alignment = marker.endsWith(":")
                ? marker.startsWith(":")
                  ? "table-center"
                  : "table-right"
                : ""
              return `<${tag}${alignment
                ? ` class="${alignment}"`
                : ""}${
                tag === "th"
                  ? " scope=\"col\""
                  : ""
              }>${rich(cell)}</${tag}>`
            })
            .join("")}</tr>`
        const rows = []
        let end = dividerIndex + 1
        while (end < input.length) {
          const next = input[end].trim()
            ? end
            : input[end + 1]?.trimStart().startsWith("|")
              ? end + 1
              : -1
          const cells = tableCells(input[next])
          if (cells.length !== header.length)
            break
          rows.push(row(cells, "td"))
          end = next + 1
        }
        output.push(
          `<div class="chat-table-wrap"><table><thead>${row(header, "th")}</thead><tbody>${rows.join("")}</tbody></table></div>`,
        )
        i = end - 1
        continue
      }
      const heading = line.match(/^(#{1,6})\s+(.+)/)
      const item = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)/)
      if (item) {
        if (!list) {
          output.push("<ul>")
          list = true
        }
        output.push(`<li>${rich(item[1])}</li>`)
      }
      else {
        endList()
        if (heading) {
          const tag = `h${Math.min(heading[1].length + 2, 6)}`
          output.push(`<${tag}>${rich(heading[2])}</${tag}>`)
        }
        else if (line.trim()) {
          output.push(`<div class="chat-paragraph">${rich(line)}</div>`)
        }
      }
    }
    endList()
    if (code)
      output.push(codeBlock(lines.join("\n")))
    let result = output.join("")
    for (const [key, html] of tokens) result = result.split(key).join(html)
    return result
  }
  function sourcesMarkdown(sources) {
    return (sources || [])
      .filter(s => s && typeof s.url === "string" && /^https?:\/\/[^\s<>"']+$/.test(s.url))
      .map(
        s =>
          `- [${String(s.title || s.url).replace(/[[\]\\\r\n]/g, " ")}](${s.url.replace(/[()]/g, c => encodeURIComponent(c))})`,
      )
      .join("\n")
  }
  function sourceLinks(sources) {
    const seen = new Set()
    const links = []
    for (const entry of sources) {
      if (typeof entry?.url !== "string" || !/^https?:\/\/[^\s<>"']+$/.test(entry.url))
        continue
      let url
      try {
        url = new URL(entry.url)
      }
      catch {
        continue
      }
      if (url.username || url.password || seen.has(url.href))
        continue
      seen.add(url.href)
      links.push({
        url: entry.url,
        title: String(entry.title || entry.url),
        host: url.hostname,
      })
    }
    return links
  }
  function sourceMarkup(links, expanded) {
    if (!links.length)
      return ""
    const websites = new Map()
    for (const { host } of links) {
      const site = host.replace(/^www\./, "")
      if (!websites.has(site))
        websites.set(site, host)
    }
    const icons = [...websites]
      .slice(0, 3)
      .map(
        ([site, host]) =>
          `<span class="chat-source-icon" data-site="${escape(host)}">${escape(site[0]?.toUpperCase() || "网")}</span>`,
      )
      .join("")
    const list = entries =>
      `<ul class="chat-source-list">${entries.map(({ url, title }) => `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(title)}</a></li>`).join("")}</ul>`
    const remaining = links.slice(3)
    const sites = `<span class="chat-source-icons" aria-hidden="true">${icons}</span><span>${websites.size} 个网站</span>`
    return `<aside class="chat-sources" aria-label="参考来源">${list(links.slice(0, 3))}${
      remaining.length
        ? `<details class="chat-source-more"${expanded ? " open" : ""}><summary class="chat-source-sites">${sites}<span class="chat-source-count">另有 ${remaining.length} 条</span></summary>${list(remaining)}</details>`
        : `<div class="chat-source-sites">${sites}</div>`
    }</aside>`
  }
  function assistant(message, { sourcesExpanded = false } = {}) {
    let content = message.content || ""
    let links = sourceLinks(Array.isArray(message.sources)
      ? message.sources
      : [])
    const marker = "\n\n来源：\n"
    const index = content.lastIndexOf(marker)
    if (index >= 0) {
      const entries = content
        .slice(index + marker.length)
        .trim()
        .split(/\r?\n/)
        .map(line => line.match(/^\s*- \[([^\]]+)\]\((https?:\/\/\S+)\)\s*$/))
      if (entries.every(Boolean)) {
        if (!links.length)
          links = sourceLinks(entries.map(([, title, url]) => ({ title, url })))
        content = content.slice(0, index)
      }
    }
    return markdown(content) + sourceMarkup(links, sourcesExpanded)
  }
  function title(text) {
    return (
      String(text)
        .replace(/^(?:请问|请你|请|帮我|能不能|可以|我想知道|我想要)[，,：:\s]*/, "")
        .replace(/[\r\n]+/g, " ")
        .replace(/[？?！!。].*$/, "")
        .trim()
        .slice(0, 24) || "附件分析"
    )
  }
  async function readStream(response, onDelta, onImages, onEvent) {
    const interrupted = "回复中断，未收到完整内容"
    if (!response.body)
      throw new Error(interrupted)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    function parse(line) {
      if (!line.trim())
        return false
      let item
      try {
        item = JSON.parse(line)
      }
      catch {
        throw new Error(interrupted)
      }
      if (!item || typeof item !== "object")
        throw new Error(interrupted)
      if (item.error)
        throw new Error(item.error)
      if (typeof item.delta === "string")
        onDelta(item.delta)
      if (Array.isArray(item.images))
        onImages?.(item.images)
      if (item.progress || item.sources || item.done === true)
        onEvent?.(item)
      return item.done === true
    }
    try {
      for (;;) {
        let chunk
        try {
          chunk = await reader.read()
        }
        catch (error) {
          if (error?.name === "AbortError")
            throw error
          throw new Error(interrupted)
        }
        const { value, done } = chunk
        if (done)
          break
        buffer += decoder.decode(value, { stream: true })
        let index = buffer.indexOf("\n")
        while (index >= 0) {
          if (parse(buffer.slice(0, index)))
            return
          buffer = buffer.slice(index + 1)
          index = buffer.indexOf("\n")
        }
      }
      if (!parse(buffer + decoder.decode()))
        throw new Error(interrupted)
    }
    finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  const api = {
    markdown,
    assistant,
    sourcesMarkdown,
    readStream,
    figure,
    imageUrls,
    title,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingChatView = api
})(globalThis)
