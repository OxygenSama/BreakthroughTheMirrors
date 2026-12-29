;(function (root) {
  const stopped = message => message.error === "已停止生成"
  function output(message, at = Date.now()) {
    if (!Number.isFinite(message.firstOutputAt)) {
      message.firstOutputAt = at
      message.thinkingMs = Math.max(0, at - (message.requestedAt || message.createdAt || at))
    }
    message.phase = "output"
  }
  function event(message, item, at = Date.now()) {
    if (item.progress && !message.completedAt) {
      const p = item.progress
      if (["thinking", "searching", "output"].includes(p.phase))
        message.phase = p.phase
      if (!Number.isFinite(message.requestedAt)) {
        message.requestedAt = Number.isFinite(p.at)
          ? p.at
          : at
      }
    }
    if (Array.isArray(item.sources)) {
      message.sources = item.sources
        .filter(
          s =>
            s
            && typeof s.title === "string"
            && typeof s.url === "string"
            && /^https?:\/\/[^\s<>"']+$/.test(s.url),
        )
        .slice(0, 40)
        .map(s => ({
          title: s.title.slice(0, 240),
          url: s.url,
        }))
    }
    if (item.done === true) {
      message.completedAt
        = Number.isFinite(item.completedAt) && item.completedAt > 0
          ? item.completedAt
          : at
      message.phase = "complete"
      message.pending = false
    }
  }
  function label(message, at = Date.now()) {
    const elapsed = Number.isFinite(message.thinkingMs)
      ? message.thinkingMs
      : Math.max(0, at - (message.requestedAt || message.createdAt || at))
    const seconds = Math.floor(elapsed / 1000)
    const frozen = Number.isFinite(message.firstOutputAt)
    let label = frozen
      ? `已思考 ${seconds} 秒`
      : `${(message.phase === "searching"
        ? "联网搜索中，"
        : "思考中，") + seconds} 秒`
    if (!message.error && message.pending && frozen) {
      label += `，${
        message.phase === "searching"
          ? "联网搜索中"
          : message.phase === "thinking"
            ? "继续处理"
            : "输出中"
      }，${Array.from(message.content || "").length} 字`
    }
    return label
  }
  function markup(message, at = Date.now()) {
    if (
      message.role !== "assistant"
      || stopped(message)
      || (!message.pending && !Number.isFinite(message.thinkingMs))
    ) {
      return ""
    }
    return `<div class="chat-response-status${message.pending ? " is-active" : ""}" role="status">${message.pending ? "<span class=\"chat-response-dot\" aria-hidden=\"true\"></span>" : ""}<span class="chat-response-label">${label(message, at)}</span></div>`
  }
  const api = {
    output,
    event,
    markup,
    label,
    stopped,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingChatProgress = api
})(globalThis)
