;(function (root) {
  const extensions = [
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "txt",
    "md",
    "csv",
    "json",
    "pdf",
    "docx",
    "pptx",
    "log",
    "js",
    "ts",
    "py",
    "html",
    "css",
    "xml",
    "yaml",
    "yml",
    "c",
    "cpp",
    "java",
    "sql",
    "rs",
    "go",
    "sh",
    "ini",
    "toml",
  ]
  function supported(name) {
    return extensions.includes(
      String(name || "")
        .split(".")
        .pop()
        .toLowerCase(),
    )
  }
  // Count the final message, including attachment names and separators.
  const maxText = 200000
  function textLength(content) {
    let length = typeof content === "string"
      ? content.length
      : 0
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === "text" && typeof part.text === "string")
          length += part.text.length
      }
    }
    return length
  }
  function validateTextLength(content) {
    if (textLength(content) > maxText)
      throw new Error("问题和附件文字合计不能超过 20 万字，请缩短内容或拆分附件")
  }
  function userMessage(message) {
    const attachments = Array.isArray(message.attachments)
      ? message.attachments
      : []
    const text = [
      message.content,
      ...attachments.filter(a => a?.kind === "text").map(a => `\n附件 ${a.name}：\n${a.text}`),
    ].join("\n")
    const files = attachments.filter(a => a?.kind === "image" || a?.kind === "file")
    if (!files.length)
      return { role: "user", content: text }
    const content = [
      {
        type: "text",
        text: text.trim()
          ? text
          : "请查看附件",
      },
    ]
    for (const file of files) {
      content.push(
        file.kind === "image"
          ? {
              type: "image_url",
              image_url: { url: file.data },
            }
          : {
              type: "file",
              file: { filename: file.name, file_data: file.data },
            },
      )
    }
    return { role: "user", content }
  }
  function requestMessages(history, question) {
    const latest = userMessage(question)
    validateTextLength(latest.content)
    const messages = [latest]
    // Only complete pairs count toward the model's 20-message window. An
    // unusable historical turn must not block this turn or change saved data.
    for (let i = history.length - 1; i > 0 && messages.length + 2 <= 20; i--) {
      const reply = history[i]
      const user = history[i - 1]
      if (reply.role !== "assistant" || reply.error || reply.pending
        || user.role !== "user" || user.error || user.pending) {
        continue
      }
      let content = reply.content?.trim()
        ? reply.content
        : ""
      if (!content && reply.images?.length)
        content = "已生成图片"
      if (!content || content.length > maxText)
        continue
      const prior = userMessage(user)
      if ((typeof prior.content === "string" && !prior.content.trim()) || textLength(prior.content) > maxText)
        continue
      if (Array.isArray(reply.sources) && reply.sources.length) {
        const view = typeof module === "object" && module.exports
          ? require("./chat-view.js")
          : root.pojingChatView
        const sources = view.sourcesMarkdown(reply.sources)
        const withSources = `${content}\n\n来源：\n${sources}`
        if (sources && withSources.length <= maxText)
          content = withSources
      }
      messages.unshift(prior, { role: "assistant", content })
      i--
    }
    return messages
  }
  const api = {
    maxThreads: 200,
    maxMessages: 500,
    supported,
    requestMessages,
    validateTextLength,
    accept: extensions.map(x => `.${x}`).join(","),
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingChatFiles = api
})(globalThis)
