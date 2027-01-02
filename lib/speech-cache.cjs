const fs = require("node:fs")

// Vault.cs caps base64 input at 4 MiB and the store caps output at 4 MiB.
// Leave room for both base64 expansion and the Windows encryption envelope.
const maxBytes = 2 * 1024 * 1024

function validEntry(key, text) {
  return typeof key === "string" && !!key.trim() && typeof text === "string" && !!text.trim()
}

function entryBytes(key, text) {
  // Include the colon and one comma. The first comma accounts for the opening brace.
  return Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(JSON.stringify(text)) + 2
}

function createSpeechCache({ vault, file, scope, onError }) {
  const entries = new Map()
  let bytes = 1 // closing brace
  let loaded = false
  let dirty = false
  let failed = false
  let retryAt = 0

  function report(error) {
    if (failed === error)
      return
    failed = error
    try {
      onError?.(error)
    }
    catch {
      // Optional storage notifications cannot interrupt transcription.
    }
  }

  function remove(key) {
    bytes -= entryBytes(key, entries.get(key))
    entries.delete(key)
  }

  function remember(key, text) {
    if (key.length + text.length > maxBytes)
      return false
    const size = entryBytes(key, text)
    if (size + 1 > maxBytes)
      return false
    if (entries.has(key))
      remove(key)
    while (bytes + size > maxBytes) remove(entries.keys().next().value)
    entries.set(key, text)
    bytes += size
    return true
  }

  function restore() {
    const saved = vault.load(file)
    // The vault also returns null for an absent file. Never replace an existing
    // unreadable or malformed archive with a partial in-memory snapshot.
    if (saved != null || fs.existsSync(file)) {
      if (!saved || typeof saved !== "object" || Array.isArray(saved))
        throw new Error("Invalid speech cache")
      const rows = Object.entries(saved)
      if (rows.some(([key, text]) => !validEntry(key, text)))
        throw new Error("Invalid speech cache entry")
      const pending = Array.from(entries)
      entries.clear()
      bytes = 1
      for (const [key, text] of rows) remember(key, text)
      for (const [key, text] of pending) remember(key, text)
    }
    loaded = true
  }

  function sync(force = false) {
    if (loaded && !dirty)
      return true
    if (!force && Date.now() < retryAt)
      return false
    try {
      if (!loaded)
        restore()
      if (dirty)
        vault.save(file, Object.fromEntries(entries))
      dirty = false
      retryAt = 0
      report(false)
      return true
    }
    catch {
      // Retry a one-off lock on the next access. Persistent failures must not
      // repeatedly block the desktop process on the synchronous vault helper.
      if (failed)
        retryAt = Date.now() + 30000
      report(true)
      return false
    }
  }

  sync()
  return {
    scope,
    get(key) {
      sync()
      const text = entries.get(key)
      if (text !== undefined) {
        entries.delete(key)
        entries.set(key, text)
      }
      return text
    },
    set(key, text) {
      if (validEntry(key, text) && entries.get(key) !== text && remember(key, text))
        dirty = true
      sync()
    },
    flush: () => sync(true),
  }
}

module.exports = { createSpeechCache }
