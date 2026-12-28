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
function createQuitGuard({ getWindow, quit, confirmDiscard, timeoutMs }) {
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
            "typeof window.pojingFlushChatDrafts === \"function\" && window.pojingFlushChatDrafts()",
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
      const saved = await save(window)
      if (saved || window.isDestroyed() || (await confirmDiscard(window)))
        finish()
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
