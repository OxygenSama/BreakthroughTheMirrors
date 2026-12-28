function gateError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra })
}
function createRequestGate({
  intervalMs = 500,
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const pending = new Map()
  const paused = new Map()
  const queue = []
  let busy = false
  let lastStart = -Infinity
  let cooldownUntil = 0
  let strikes = 0
  function assert({ scope, bypassAuth = false, signal } = {}) {
    signal?.throwIfAborted()
    if (now() < cooldownUntil)
      throw gateError("官方服务请求受限，已暂停请求，请稍后再试", 429, { retryAt: cooldownUntil })
    if (!bypassAuth && paused.has(scope))
      throw gateError(paused.get(scope).message, paused.get(scope).code)
  }
  async function drain() {
    if (busy)
      return
    busy = true
    try {
      while (queue.length) {
        const item = queue.shift()
        try {
          assert(item.meta)
          const delay = lastStart + intervalMs - now()
          if (delay > 0)
            await sleep(delay)
          assert(item.meta)
          item.meta.validate?.()
          lastStart = now()
          item.resolve(await item.task())
        }
        catch (error) {
          item.reject(error)
        }
        finally {
          if (item.meta.key && pending.get(item.meta.key) === item.promise)
            pending.delete(item.meta.key)
        }
      }
    }
    finally {
      busy = false
    }
  }
  function run(meta, task) {
    try {
      assert(meta)
    }
    catch (error) {
      return Promise.reject(error)
    }
    if (meta.key && pending.has(meta.key))
      return pending.get(meta.key)
    let resolve, reject
    const promise = new Promise((a, b) => {
      resolve = a
      reject = b
    })
    if (meta.key)
      pending.set(meta.key, promise)
    const item = { meta, task, promise, resolve, reject }
    const at = meta.priority
      ? queue.findIndex(entry => !entry.meta.priority)
      : -1
    if (at >= 0)
      queue.splice(at, 0, item)
    else queue.push(item)
    drain()
    return promise
  }
  function rateLimited(retryAfter) {
    strikes++
    const value = String(retryAfter ?? "").trim()
    const seconds = /^\d+(?:\.\d+)?$/.test(value)
      ? Number(value)
      : NaN
    const supplied = value
      ? Number.isFinite(seconds)
        ? seconds * 1000
        : Date.parse(value) - now()
      : 0
    const delay = Math.max(
      Math.min(60000 * 2 ** Math.min(strikes - 1, 4), 900000),
      Number.isFinite(supplied)
        ? supplied
        : 0,
    )
    cooldownUntil = Math.max(cooldownUntil, now() + delay)
    return gateError("官方服务请求受限，已暂停请求，请稍后再试", 429, { retryAt: cooldownUntil })
  }
  return {
    run,
    assert,
    rateLimited,
    pauseAuth(scope, { code = 401, message = "认证已失效，已暂停请求，请重新登录" } = {}) {
      paused.set(scope, { code, message })
    },
    resumeAuth(scope) {
      paused.delete(scope)
    },
    success() {
      strikes = 0
    },
    status() {
      return { intervalMs, cooldownUntil, pending: queue.length + (busy ? 1 : 0) }
    },
  }
}
module.exports = { createRequestGate }
