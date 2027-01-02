"use strict"

const { awaitSaveResult } = require("./quit-guard.cjs")

function createRestart({
  app,
  getWindow,
  flush,
  args,
  onError,
  execPath,
  canRestart = () => true,
  quit = () => app.quit(),
  timeoutMs,
}) {
  let restarting = false
  return async function restart({ validate, forUpdate = false, devLaunch } = {}) {
    if (restarting)
      return { error: "busy" }
    restarting = true
    let launched = false
    try {
      if (!canRestart())
        return { error: "busy" }
      if (validate && !validate())
        return { error: "unavailable" }
      const window = getWindow()
      if (window && !window.isDestroyed()) {
        const saved = await awaitSaveResult(
          () =>
            window.webContents.executeJavaScript(
              // Only the update dialog can show and confirm a discard warning.
              forUpdate && !devLaunch
                ? "window.pojingPrepareRestart?.() ?? false"
                : "window.pojingPrepareRestart?.(true) ?? false",
            ),
          timeoutMs,
        )
        if (!saved)
          return { error: "busy" }
      }
      else if (forUpdate || devLaunch) {
        return { error: "unavailable" }
      }
      await flush()
      if (!canRestart())
        return { error: "busy" }
      if (validate && !validate())
        return { error: "unavailable" }
      const next = args.filter(a => a !== "--autostart")
      if (devLaunch)
        next.push(devLaunch)
      app.relaunch({
        args: next,
        ...(execPath
          ? { execPath }
          : {}),
      })
      launched = true
      quit()
      return { error: "" }
    }
    catch (error) {
      if (!forUpdate && !devLaunch)
        onError(error)
      return { error: "failed" }
    }
    finally {
      if (!launched)
        restarting = false
    }
  }
}
module.exports = { createRestart }
