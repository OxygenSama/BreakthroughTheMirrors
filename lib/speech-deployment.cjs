// The countdown belongs to the desktop service. Hidden windows, reconnects and
// several listening tasks share one prompt, one timer and one engine download.
function createSpeechDeployment({ engine, emit = () => {}, now = Date.now, delayMs = 20000 } = {}) {
  let phase = engine?.isReady?.()
    ? "ready"
    : "idle"
  let message = ""
  let progress = null
  let autoAt = null
  let timer
  let preparing
  let closed = false
  let revision = 0
  const waiting = new Set()
  const snapshot = () => ({
    available: !!engine,
    phase,
    ready: phase === "ready",
    message,
    progress,
    autoAt,
    revision,
    required: waiting.size > 0 && phase !== "ready",
  })
  function publish(next, label = "", bytes = null) {
    phase = next
    message = label
    progress = bytes
    revision++
    if (!closed)
      emit(snapshot())
  }
  function clearPrompt() {
    clearTimeout(timer)
    autoAt = null
  }
  function settle(error) {
    for (const task of waiting) {
      if (error)
        task.reject(error)
      else task.resolve()
    }
    waiting.clear()
  }
  function prune() {
    for (const task of waiting) {
      try {
        task.guard()
      }
      catch (error) {
        waiting.delete(task)
        task.reject(error)
      }
    }
    if (!waiting.size && (phase === "prompt" || phase === "error")) {
      clearPrompt()
      publish("idle")
    }
  }
  function deploy() {
    if (closed)
      throw new Error("听力服务已退出")
    if (!engine)
      throw new Error("请从桌面版部署听力模型")
    if (preparing || (phase === "ready" && engine.isReady?.() !== false))
      return snapshot()
    clearPrompt()
    publish("deploying", "正在准备听力模型")
    preparing = Promise.resolve()
      .then(() =>
        engine.prepare((label, bytes) => {
          if (closed)
            return
          publish(
            "deploying",
            label,
            bytes?.done >= 0
              ? { done: bytes.done, total: bytes.total || null }
              : null,
          )
          // Download progress is broadcast separately. The encrypted task history
          // only needs stage transitions, not every chunk.
          for (const task of waiting) {
            try {
              task.guard()
              if (task.last !== label) {
                task.notify(label)
                task.last = label
              }
            }
            catch (error) {
              waiting.delete(task)
              task.reject(error)
            }
          }
        }),
      )
      .then(() => {
        if (engine.isReady?.() === false)
          throw new Error("听力模型文件不完整，请重试")
        publish("ready")
        settle()
      })
      .catch((error) => {
        const text = /听力/.test(error.message)
          ? error.message
          : "听力模型部署失败，请检查网络和磁盘空间后重试"
        publish("error", text)
        if (waiting.size)
          tick()
      })
      .finally(() => {
        preparing = null
      })
    return snapshot()
  }
  function tick() {
    if (closed || !["prompt", "error"].includes(phase))
      return
    prune()
    if (!waiting.size)
      return
    const left = phase === "error"
      ? 1000
      : autoAt - now()
    if (left <= 0) {
      deploy()
      return
    }
    clearTimeout(timer)
    timer = setTimeout(tick, Math.min(1000, left))
    timer.unref?.()
  }
  function skip() {
    if (phase === "prompt" || (phase === "error" && waiting.size)) {
      clearPrompt()
      settle(Object.assign(new Error("已取消部署听力模型"), { speechDeclined: true }))
      publish("idle")
    }
    return snapshot()
  }
  function status() {
    if (phase === "ready" && engine.isReady?.() === false)
      publish("idle")
    return snapshot()
  }
  async function inspect() {
    const current = status()
    if (!current.ready || !engine.verifyInstalled)
      return current
    const verified = await engine.verifyInstalled()
    if (!closed && revision === current.revision && !verified)
      publish("idle")
    return status()
  }
  async function prepare(notify = () => {}, guard = () => {}) {
    guard()
    if (closed || !engine)
      throw new Error("请从桌面版使用听力模型")
    if (status().ready) {
      if (!engine.verifyInstalled)
        return
      notify("正在检查听力模型")
      const result = await inspect()
      guard()
      if (closed)
        throw new Error("听力服务已退出")
      if (result.ready)
        return
    }
    await new Promise((resolve, reject) => {
      const task = { notify, guard, resolve, reject }
      const label = phase === "deploying"
        ? message
        : "等待部署听力模型"
      notify(label)
      task.last = label
      waiting.add(task)
      if (phase === "deploying") {
        publish(phase, message, progress)
        return
      }
      if (phase === "prompt" || (phase === "error" && waiting.size > 1))
        return
      autoAt = now() + delayMs
      publish("prompt", "检测到听力作业")
      tick()
    })
    guard()
  }
  function close() {
    closed = true
    clearPrompt()
    settle(new Error("任务已停止"))
  }
  return {
    status,
    inspect,
    deploy,
    skip,
    prepare,
    tick,
    close,
    transcribe: (...args) => engine.transcribe(...args),
  }
}
module.exports = { createSpeechDeployment }
