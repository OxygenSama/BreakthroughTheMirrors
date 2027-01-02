"use strict"

async function awaitSaveResult(save, timeoutMs = 12000) {
  let timer
  try {
    const result = await Promise.race([
      save(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs, false)
      }),
    ])
    return result === true
  }
  finally {
    clearTimeout(timer)
  }
}

// before-quit is synchronous. Cancel the first request, keep the local service
// alive while the renderer persists the current owner’s drafts, then quit once.
function createQuitGuard({ getWindow, quit, confirmDiscard, flush = () => true, canQuit = () => true, timeoutMs }) {
  let approved = false
  let pending = false
  function finish() {
    if (approved)
      return
    approved = true
    quit()
  }
  async function save(window) {
    try {
      return await awaitSaveResult(
        () =>
          window.webContents.executeJavaScript(
            "window.pojingPrepareQuit?.() ?? false",
          ),
        timeoutMs,
      )
    }
    catch {
      return false
    }
  }
  async function settle(window) {
    try {
      const rendererSaved = await save(window)
      let recordsSaved = false
      try {
        recordsSaved = await awaitSaveResult(flush, timeoutMs)
      }
      catch {} // A failed local commit still requires a discard decision.
      if ((rendererSaved && recordsSaved && canQuit()) || window.isDestroyed()
        || (await confirmDiscard(window, { rendererSaved, recordsSaved }))) {
        finish()
      }
    }
    catch {
      // Keep running if the user cannot be asked about a failed save.
    }
    finally {
      pending = false
    }
  }
  function beforeQuit(event) {
    if (approved)
      return true
    const window = getWindow()
    if (
      !window
      || window.isDestroyed()
      || window.webContents.isDestroyed()
      || window.webContents.isCrashed()
    ) {
      return true
    }
    event.preventDefault()
    if (!pending) {
      pending = true
      void settle(window)
    }
    return false
  }
  return {
    beforeQuit,
    finish,
    busy: () => pending || approved,
  }
}

module.exports = { createQuitGuard, awaitSaveResult }
