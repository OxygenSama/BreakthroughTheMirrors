// Both stores are synchronous. Keep only their newest snapshot: a disk error
// must never interrupt account cleanup, roll back a receipt or replay a POST.
function createHomeworkPersistence({ persist, persistDiscovery, now, onChange }) {
  const pending = new Map()
  const stores = { jobs: persist, discovery: persistDiscovery }
  function trySave(kind, rows) {
    try {
      stores[kind](rows)
      return true
    }
    catch {
      return false
    }
  }
  function write(kind, rows, force = false) {
    const previous = pending.get(kind)
    if (!force && previous && previous.next > now()) {
      previous.rows = rows
      return
    }
    const wasPending = pending.size > 0
    // Retry a one-off file lock immediately. A confirmed receipt or the first
    // discovery snapshot must not wait for the next poll if the app exits.
    if (trySave(kind, rows) || (!previous && trySave(kind, rows))) {
      pending.delete(kind)
    }
    else {
      const delay = Math.min(60000, (previous?.delay || 2500) * 2)
      pending.set(kind, { rows, delay, next: now() + delay })
    }
    if (wasPending !== (pending.size > 0))
      onChange(pending.size > 0)
  }
  function retry(kind, force = false) {
    const saved = pending.get(kind)
    if (saved)
      write(kind, saved.rows, force)
    return !pending.has(kind)
  }
  return {
    jobs: rows => write("jobs", rows),
    discovery: rows => write("discovery", rows),
    flush(force = false) {
      retry("jobs", force)
      retry("discovery", force)
    },
    requireSaved({ discovery = false } = {}) {
      if (!retry("jobs", true) || (discovery && !retry("discovery", true))) {
        throw Object.assign(new Error("本机作业记录未保存，请检查磁盘空间或文件占用后重试"), {
          storageError: true,
        })
      }
    },
    pending: () => pending.size > 0,
  }
}
module.exports = { createHomeworkPersistence }
