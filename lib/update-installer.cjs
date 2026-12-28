"use strict"

const { downloadUpdate } = require("./release-asset.cjs")
const { newer } = require("./update-store.cjs")

function createInstaller({ store, onChange, download = downloadUpdate }) {
  const initial = store.failed()
  let state = {
    phase: initial ? "rollback" : "idle",
    version: initial || "",
    error: "",
    done: 0,
    total: 0,
  }
  function publish(phase, version, error = "", done = 0, total = 0) {
    state = { phase, version, error, done, total }
    onChange()
  }

  async function prepare({ available, signal, enabled, explicit, viaMirror }) {
    // Do not hide or silently replace an installed update awaiting a restart.
    if (state.phase === "ready" && store.ready() === state.version)
      return
    if (!available) {
      publish("idle", "")
      return
    }
    const { version, url, publishedAt } = available
    if (!explicit && store.failed() && !newer(version, store.failed())) {
      publish("rollback", store.failed())
      return
    }
    if (!explicit && !enabled) {
      publish("idle", version)
      return
    }
    let lastReport = 0
    const cancel = () => publish("idle", "")
    signal.addEventListener("abort", cancel, { once: true })
    try {
      publish("downloading", version)
      signal.throwIfAborted()
      const file = await download({
        version,
        url,
        publishedAt,
        viaMirror,
        signal,
        onProgress({ done, total }) {
          const now = Date.now()
          if (signal.aborted || (done > 0 && done < total && now - lastReport < 120))
            return
          lastReport = now
          publish("downloading", version, "", done, total)
        },
      })
      signal.throwIfAborted()
      if (file === null) {
        publish("manual", version)
        return
      }
      publish("verifying", version)
      signal.throwIfAborted()
      store.install(version, file, () => {
        publish("installing", version)
        signal.throwIfAborted()
      })
      publish("ready", version)
    }
    catch (error) {
      if (signal.aborted)
        return
      if (error.code === "runtime") {
        publish("manual", version, "runtime")
        return
      }
      const code = [
        "asset",
        "signature",
        "integrity",
        "storage",
        "rate-limit",
        "access",
        "timeout",
        "redirect",
        "response",
      ].includes(error.code)
        ? error.code
        : "network"
      publish("failed", version, code)
      throw error
    }
    finally {
      signal.removeEventListener("abort", cancel)
    }
  }
  function canRestart() {
    if (state.phase !== "ready")
      return false
    if (store.ready() === state.version)
      return true
    publish("failed", state.version, "integrity")
    return false
  }
  return {
    state: () => ({ ...state }),
    prepare,
    canRestart,
  }
}

module.exports = { createInstaller }
