;(function (root) {
  function sortLessons(lessons) {
    return [...lessons].sort(
      (a, b) =>
        (Number(b.startedAt) || Number(b.firstSeenAt) || 0)
        - (Number(a.startedAt) || Number(a.firstSeenAt) || 0)
        || (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)
          ? BigInt(b.id) > BigInt(a.id)
            ? 1
            : BigInt(b.id) < BigInt(a.id)
              ? -1
              : 0
          : String(b.id).localeCompare(String(a.id))),
    )
  }
  function createDelaySchedule() {
    let account
    const deadlines = new Map()
    let timer
    function cancel() {
      clearTimeout(timer)
    }
    function reset() {
      cancel()
      deadlines.clear()
    }
    function sync(owner, ids, detectedAt) {
      if (owner !== account) {
        deadlines.clear()
        account = owner
      }
      for (const id of ids) {
        if (!deadlines.has(id))
          deadlines.set(id, detectedAt + 60_000)
      }
      return deadlines
    }
    function wakeAt(deadline, refresh) {
      cancel()
      if (Number.isFinite(deadline))
        timer = setTimeout(refresh, Math.max(0, deadline - Date.now()))
    }
    return { sync, cancel, reset, wakeAt }
  }
  const api = { sortLessons, createDelaySchedule }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingCheckinSchedule = api
})(globalThis)
