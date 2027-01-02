const { execFileSync } = require("node:child_process")
const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { rainOrigin, savedAccountId } = require("./rain-node.cjs")

const magic = Buffer.from("POJING-DPAPI-1\n")
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex")
function unlinkIfPresent(name) {
  try {
    fs.unlinkSync(name)
  }
  catch (error) {
    if (error.code !== "ENOENT")
      throw error
  }
}
function createCredentialStore({ helper, legacyProfiles = [], legacyDecrypt, runHelper = execFileSync } = {}) {
  const cache = new Map()
  let legacyKeys
  function transform(operation, value) {
    try {
      return Buffer.from(
        runHelper(helper, [operation], {
          input: Buffer.from(value).toString("base64"),
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
          maxBuffer: 4 * 1024 * 1024,
          stdio: ["pipe", "pipe", "pipe"],
        }).trim(),
        "base64",
      )
    }
    catch {
      throw new Error("Windows 本地加密存储暂时不可用，原始凭据已保留")
    }
  }
  function keys() {
    if (legacyKeys)
      return legacyKeys
    legacyKeys = []
    for (const directory of new Set(legacyProfiles)) {
      try {
        const state = JSON.parse(fs.readFileSync(path.join(directory, "Local State"), "utf8"))
        const wrapped = Buffer.from(state.os_crypt.encrypted_key, "base64")
        if (wrapped.subarray(0, 5).toString() === "DPAPI") {
          const key = transform("unprotect", wrapped.subarray(5))
          if (key.length === 32)
            legacyKeys.push(key)
        }
      }
      catch {}
    }
    return legacyKeys
  }
  function decodeLegacy(buffer) {
    if (buffer.subarray(0, 3).toString() === "v10") {
      for (const key of keys()) {
        try {
          const cipher = crypto.createDecipheriv("aes-256-gcm", key, buffer.subarray(3, 15))
          cipher.setAuthTag(buffer.subarray(-16))
          return Buffer.concat([
            cipher.update(buffer.subarray(15, -16)),
            cipher.final(),
          ]).toString(
            "utf8",
          )
        }
        catch {}
      }
    }
    if (legacyDecrypt)
      return legacyDecrypt(buffer)
    throw new Error("已有凭据无法解密，原始文件已保留")
  }
  function snapshot(file, removing = false) {
    const previous = cache.get(file)
    if (previous) {
      // A repeated save can skip encryption only while the exact snapshot
      // still exists. Never overwrite a replacement with stale in-memory data.
      let current
      try {
        current = digest(fs.readFileSync(file))
      }
      catch (error) {
        if (error.code !== "ENOENT")
          throw error
      }
      if (current !== previous.disk && !(removing && !current))
        throw Object.assign(new Error("本机记录已变化，请重启后核对"), { code: "STORE_CHANGED" })
    }
    return previous
  }
  function save(file, value) {
    const text = JSON.stringify(value)
    const content = digest(text)
    if (content === snapshot(file)?.content)
      return
    const encrypted = Buffer.concat([
      magic,
      transform("protect", Buffer.from(text)),
    ])
    const temporary = `${file}.tmp`
    try {
      fs.writeFileSync(temporary, encrypted, { flush: true })
      fs.renameSync(temporary, file)
    }
    catch (error) {
      try {
        unlinkIfPresent(temporary)
      }
      catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "凭据未保存，暂存文件无法清理，请稍后重试")
      }
      throw error
    }
    cache.set(file, {
      content,
      disk: digest(encrypted),
    })
  }
  function load(file) {
    let buffer
    try {
      buffer = fs.readFileSync(file)
    }
    catch (error) {
      if (error.code === "ENOENT") {
        // Absence is a snapshot too. A restored file belongs to the next
        // load, not to a writer that only saw an empty profile.
        cache.set(file, { disk: undefined })
        return null
      }
      throw error
    }
    const current = buffer.subarray(0, magic.length).equals(magic)
    const text = current
      ? transform("unprotect", buffer.subarray(magic.length)).toString("utf8")
      : decodeLegacy(buffer)
    const value = JSON.parse(text)
    if (!current) {
      cache.set(file, {
        disk: digest(buffer),
      })
      const backup = `${file}.legacy`
      if (!fs.existsSync(backup))
        fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL)
      save(file, value)
    }
    else {
      cache.set(file, {
        content: digest(JSON.stringify(value)),
        disk: digest(buffer),
      })
    }
    return value
  }
  function remove(file, { forget = false } = {}) {
    snapshot(file, true)
    // Keep the active record usable for a retry if any side file is locked.
    const failures = []
    for (const name of [`${file}.tmp`, `${file}.legacy`]) {
      try {
        unlinkIfPresent(name)
      }
      catch (error) {
        failures.push(error)
      }
    }
    if (failures.length === 1)
      throw failures[0]
    if (failures.length > 1)
      throw new AggregateError(failures, "凭据文件无法清理，请稍后重试")
    unlinkIfPresent(file)
    if (forget)
      cache.delete(file)
    else cache.set(file, { disk: undefined })
  }
  return { load, save, remove }
}
function readRecord(vault, file) {
  try {
    return vault.load(file)
  }
  catch (error) {
    if (!["EBUSY", "EACCES", "EPERM"].includes(error.code))
      throw error
    return vault.load(file)
  }
}

function createSessionStore({ vault, file, settings, onReadError, temporary = false }) {
  // Keep a stale encrypted record intact for recovery, but never treat it as
  // the most recent login when a different account could not be saved.
  const blockedPath = `${file}.inactive`
  let blocked = false
  let unreadable = false
  let previous
  try {
    blocked = !!fs.statSync(blockedPath, { throwIfNoEntry: false })
    previous = readRecord(vault, file)
    if ((previous == null && fs.existsSync(file)) || (previous != null && (typeof previous !== "object" || Array.isArray(previous))))
      throw new TypeError("登录信息格式无效")
    if (previous?.cookie) {
      rainOrigin(previous.origin)
      if (typeof previous.cookie !== "string")
        throw new TypeError("登录信息格式无效")
    }
  }
  catch (error) {
    if (!onReadError && !blocked && !settings.desktop.sessionRestoreBlocked)
      throw error
    previous = null
    temporary = unreadable = true
    onReadError?.()
  }
  const initial = blocked || settings.desktop.sessionRestoreBlocked
    ? null
    : previous
  const legacyOwner = previous?.connectionsScoped
    ? null
    : savedAccountId(previous)
  function blockPrevious(profile, changed = false) {
    if ((!previous && !changed) || blocked || settings.desktop.sessionRestoreBlocked)
      return
    const owner = savedAccountId(previous)
    if (!changed && owner && owner === profile?.id)
      return
    try {
      // An empty marker works even if both snapshots are locked. It
      // contains no account, school or credential information.
      fs.writeFileSync(blockedPath, "", { flag: "a" })
      blocked = true
    }
    catch {
      settings.setDesktop({ sessionRestoreBlocked: true }, { immediate: true })
    }
  }
  function save(value) {
    // If a session cannot be read, keep its original file. A model archive
    // without an owner must also never become associated with a new login.
    if (temporary && (value || unreadable)) {
      blockPrevious(value?.profile, unreadable)
      return
    }
    try {
      if (value)
        vault.save(file, value)
      else
        vault.remove(file)
    }
    catch (error) {
      if (value)
        blockPrevious(value.profile, error.code === "STORE_CHANGED")
      throw error
    }
    previous = value
    if (blocked) {
      unlinkIfPresent(blockedPath)
      blocked = false
    }
    if (settings.desktop.sessionRestoreBlocked)
      settings.setDesktop({ sessionRestoreBlocked: false }, { immediate: true })
  }
  return {
    initial,
    legacyOwner,
    temporary,
    save,
    blockPrevious,
  }
}

function openAccountStores({ vault, directory, settings, onError = () => {} }) {
  const file = path.join(directory, "model-config.enc")
  let aiConfig = null
  let aiReadOnly = false
  try {
    const saved = readRecord(vault, file)
    if ((saved != null || fs.existsSync(file)) && !require("./account-connections.cjs").validArchive(saved))
      throw new Error("API 设置格式无效")
    aiConfig = saved
  }
  catch {
    aiReadOnly = true
    onError("connection-read")
  }
  const session = createSessionStore({
    vault,
    file: path.join(directory, "rain-session.enc"),
    settings,
    temporary: aiReadOnly,
    onReadError: () => onError("session-read"),
  })
  if (session.temporary && aiConfig && !Array.isArray(aiConfig.accounts)) {
    // Keep the original single-account settings until their associated
    // login can be read. Migrating now would discard the ownership hint.
    aiConfig = null
    aiReadOnly = true
    onError("connection-read")
  }
  return {
    session: {
      ...session,
      save(value) {
        // The server persists any pending migration before saving a login.
        // A legacy file that reappears later cannot belong to that login
        // merely because the two files now share a directory.
        session.save(value
          ? { ...value, connectionsScoped: true }
          : null)
      },
    },
    aiConfig,
    aiReadOnly,
    onAIConfig(value) {
      if (aiReadOnly)
        throw new Error("本机 API 设置无法读取，已保留原文件")
      if (value)
        vault.save(file, value)
      else vault.remove(file)
    },
  }
}
module.exports = { createCredentialStore, createSessionStore, openAccountStores }
