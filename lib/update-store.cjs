"use strict"

// Electron's ordinary fs treats an ASAR as a directory. Verify its original
// bytes before asking Electron to resolve a single path inside it.
const fs = process.versions.electron
  ? require("original-fs")
  : require("node:fs")
const { randomUUID } = require("node:crypto")
const path = require("node:path")
const { MAX_UPDATE_BYTES } = require("./release-asset.cjs")
const { parseVersion, compareVersion } = require("./release-check.cjs")
const {
  verifyPackage,
  splitPackage,
  versionOf,
  issue,
  MAX_HEADER,
} = require("./update-package.cjs")

function newer(a, b) {
  return !!versionOf(a) && !!versionOf(b) && compareVersion(parseVersion(a), parseVersion(b)) > 0
}
const fields = [
  "active",
  "previous",
  "pending",
  "trying",
  "failed",
]

function directory(file, create = false) {
  if (create)
    fs.mkdirSync(file, { recursive: true })
  const stat = fs.lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw issue("storage")
}
function read(file, limit) {
  const stat = fs.lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > limit)
    throw issue("storage")
  return fs.readFileSync(file)
}
function temporary(error) {
  return [
    "EBUSY",
    "EPERM",
    "EACCES",
    "EAGAIN",
    "EIO",
    "EMFILE",
    "ENFILE",
  ].includes(error?.code)
}
function retryRead(action) {
  try {
    return action()
  }
  catch (error) {
    if (!temporary(error))
      throw error
    return action()
  }
}
function atomic(file, data) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, data, { flag: "wx", mode: 0o600, flush: true })
    fs.renameSync(temp, file)
  }
  finally {
    try {
      fs.unlinkSync(temp)
    }
    catch {}
  }
}

function createUpdateStore({ root, baseVersion, publicKey, runtime }) {
  if (!versionOf(baseVersion) || !path.isAbsolute(root))
    throw issue("runtime")
  const file = path.join(root, "versions.json")
  const packages = path.join(root, "packages")
  let saved = {}
  let blocked = false
  try {
    saved = retryRead(() => {
      directory(root)
      const value = JSON.parse(read(file, 8192).toString("utf8"))
      if (!value || typeof value !== "object" || Array.isArray(value)
        || fields.some(key => value[key] !== undefined && value[key] !== "" && !versionOf(value[key]))) {
        throw issue("storage")
      }
      return value
    })
  }
  catch (error) {
    // Never infer a clean installation from a locked or damaged manifest.
    // In particular, its rollback marker may be the only record of a crash.
    blocked = error.code !== "ENOENT"
  }
  let state = Object.fromEntries(
    fields.map(key => [
      key,
      newer(saved?.[key], baseVersion)
        ? saved[key]
        : "",
    ]),
  )
  let running = baseVersion
  function commit(next) {
    if (blocked)
      throw issue("storage")
    try {
      directory(root, true)
      atomic(file, JSON.stringify(next))
      state = next
    }
    catch {
      throw issue("storage")
    }
  }
  function target(version) {
    if (!newer(version, baseVersion))
      throw issue("invalid-version")
    return path.join(packages, version)
  }
  function verifySlot(version) {
    const dir = target(version)
    directory(root)
    directory(packages)
    directory(dir)
    const archive = path.join(dir, "application.asar")
    const header = read(path.join(dir, "publisher.bin"), MAX_HEADER)
    const bytes = read(archive, MAX_UPDATE_BYTES)
    verifyPackage({ header, bytes }, { version, runtime, publicKey })
    return archive
  }
  function validSlot(version, starting = false) {
    if (!version)
      return ""
    try {
      return retryRead(() => verifySlot(version))
    }
    catch (error) {
      if (temporary(error)) {
        if (starting)
          blocked = true
        return null
      }
      return ""
    }
  }
  // Only called by the process holding the single-instance lock.
  function start() {
    const next = { ...state }
    if (next.trying) {
      next.failed = next.trying
      next.trying = ""
    }
    if (next.active && !validSlot(next.active, true)) {
      next.failed = next.active
      next.active = validSlot(next.previous, true)
        ? next.previous
        : ""
      next.previous = ""
    }
    let archive = ""
    if (!blocked && newer(next.pending, next.active || baseVersion)) {
      archive = validSlot(next.pending, true)
      if (archive)
        next.trying = next.pending
      else next.failed = next.pending
    }
    next.pending = ""
    if (fields.some(key => state[key] !== next[key])) {
      try {
        commit(next)
      }
      catch {
        // Never try a new build unless its rollback marker is durable.
        blocked = true
        archive = ""
        state = { ...next, trying: "", failed: state.failed }
      }
    }
    running = state.trying || state.active || baseVersion
    const selected
      = archive || (state.active
        ? path.join(target(state.active), "application.asar")
        : "")
    return {
      version: running,
      archive: selected,
      trial: !!state.trying,
      failed: state.failed,
    }
  }
  function healthy() {
    if (!state.trying || state.trying !== running)
      return
    commit({
      ...state,
      previous: state.active,
      active: running,
      trying: "",
      failed: "",
    })
    prune()
  }
  function prune() {
    // Only remove our two known files in obsolete, strictly named slots.
    try {
      directory(root)
      directory(packages)
      for (const item of fs.readdirSync(packages, { withFileTypes: true })) {
        if (
          !item.isDirectory()
          || item.isSymbolicLink()
          || !versionOf(item.name)
          || [
            running,
            state.active,
            state.previous,
            state.pending,
            state.trying,
          ].includes(item.name)
        ) {
          continue
        }
        const dir = path.join(packages, item.name)
        directory(dir)
        for (const name of ["application.asar", "publisher.bin"]) {
          try {
            fs.unlinkSync(path.join(dir, name))
          }
          catch {}
        }
        try {
          fs.rmdirSync(dir)
        }
        catch {}
      }
    }
    catch {}
  }
  function install(version, data, onInstall = () => {}) {
    if (blocked)
      throw issue("storage")
    if (!newer(version, running) || newer(state.pending, version) || state.trying)
      throw issue("invalid-version")
    const parts = splitPackage(data)
    verifyPackage(parts, { version, runtime, publicKey })
    onInstall()
    const dir = target(version)
    try {
      directory(root, true)
      directory(packages, true)
      directory(dir, true)
      atomic(path.join(dir, "application.asar"), parts.bytes)
      atomic(path.join(dir, "publisher.bin"), parts.header)
      verifySlot(version)
      commit({ ...state, pending: version, failed: "" })
    }
    catch (error) {
      if (["signature", "integrity", "runtime"].includes(error.code))
        throw error
      throw issue("storage")
    }
    prune()
  }
  function ready() {
    // null indicates a temporary I/O failure, distinct from an invalid package.
    const archive = validSlot(state.pending)
    return archive && state.pending
  }
  return {
    start,
    healthy,
    install,
    ready,
    unavailable: () => blocked,
    failed: () => state.failed,
  }
}

module.exports = { createUpdateStore, newer }
