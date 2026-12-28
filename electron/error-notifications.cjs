"use strict"

const MAX_LIVE = 12
const MAX_RECENT = 64
const REPEAT_MS = 30_000

// Called after app.whenReady(). Keep all routing data in this process.
function createErrorNotifications({
  Notification,
  appIcon,
  windowTitle,
  onClick,
  onFailure,
  now = Date.now,
}) {
  const live = new Map()
  const recent = new Map()

  // Native errors can include file names and notification text.
  function report(reason) {
    try {
      Promise.resolve(onFailure?.(reason)).catch(() => {})
    }
    catch {}
  }

  function show({ id, kind, title, body, owner }) {
    const key = JSON.stringify([owner, kind, id])
    const time = now()
    for (const [name, receipt] of recent) {
      if (time < receipt.time || time - receipt.time >= REPEAT_MS)
        recent.delete(name)
    }
    if (recent.has(key))
      return false

    const receipt = { time }
    let toast
    let failed = false
    function release() {
      if (!live.delete(toast))
        return false
      toast.removeListener("failed", fail)
      toast.removeListener("close", closed)
      toast.removeListener("click", clicked)
      return true
    }
    function fail() {
      if (failed)
        return
      failed = true
      release()
      if (recent.get(key) === receipt)
        recent.delete(key)
      report("failed")
    }
    function closed(event) {
      // On Windows a timed-out banner can still be clicked in Action Center.
      if (event?.reason !== "timedOut")
        release()
    }
    function clicked() {
      if (!release())
        return
      try {
        Promise.resolve(onClick?.({ id, kind, owner })).catch(() => report("click"))
      }
      catch {
        report("click")
      }
    }
    function dismiss() {
      if (!release())
        return
      try {
        toast.close()
      }
      catch {
        report("close")
      }
    }

    try {
      if (!Notification?.isSupported()) {
        report("unsupported")
        return false
      }
      const options = { title: title || windowTitle, body }
      if (appIcon && !appIcon.isEmpty?.())
        options.icon = appIcon
      toast = new Notification(options)
      if (live.size >= MAX_LIVE)
        live.values().next().value()
      live.set(toast, dismiss)
      toast.once("failed", fail)
      toast.on("close", closed)
      toast.once("click", clicked)
      recent.set(key, receipt)
      if (recent.size > MAX_RECENT)
        recent.delete(recent.keys().next().value)
      toast.show()
      return !failed
    }
    catch {
      fail()
      return false
    }
  }

  function clear() {
    recent.clear()
    for (const dismiss of [
      ...live.values(),
    ]) dismiss()
  }
  return { show, clear }
}

module.exports = { createErrorNotifications }
