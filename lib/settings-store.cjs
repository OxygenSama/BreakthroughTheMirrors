const fs = require("node:fs")
const path = require("node:path")
const { isDeepStrictEqual } = require("node:util")
const notice = require("../public/notice.js")
const { mergeSettings } = require("../public/settings.js")

const desktopDefaults = {
  startup: true,
  autoLogin: true,
  closeAction: "minimize",
  closePromptSeen: false,
  noticeAccepted: false,
}
function object(value) {
  return value && typeof value === "object" && !Array.isArray(value)
}
function currentVersions(noticeVersion, licenseVersion) {
  return (
    Number.isInteger(noticeVersion)
    && noticeVersion === notice.version
    && typeof licenseVersion === "string"
    && licenseVersion.length > 0
    && licenseVersion === notice.licenseVersion
  )
}
function readText(file) {
  // A lock says nothing about the contents. A backup may still contain
  // a superseded choice, or one that was never committed.
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.readFileSync(file, "utf8")
    }
    catch (error) {
      if (error.code === "ENOENT")
        return undefined
      if (!attempt && ["EBUSY", "EACCES", "EPERM"].includes(error.code))
        continue
      throw Object.assign(new Error("设置文件暂时无法读取，已保留原文件。请检查文件占用和读取权限。"), { code: "SETTINGS_UNAVAILABLE" })
    }
  }
}
function parse(text) {
  if (text === undefined)
    return
  try {
    return JSON.parse(text)
  }
  catch {}
}
function snapshot(text) {
  const saved = parse(text)
  if (object(saved) && object(saved.desktop) && object(saved.ui))
    return saved
}
function discard(file) {
  try {
    fs.unlinkSync(file)
  }
  catch {}
}
// A missing staging file and a leftover rollback can mean either a torn
// write or a successful save whose final cleanup failed. Neither copy alone
// can authorize more automation or accept a new version of the terms.
function reconcile(previous, copy) {
  const { desktop, ui } = previous
  if (desktop.autoLogin !== copy.desktop.autoLogin)
    desktop.autoLogin = false
  if (copy.desktop.sessionRestoreBlocked)
    desktop.sessionRestoreBlocked = true
  if (!copy.desktop.noticeAccepted || !currentVersions(copy.desktop.noticeVersion, copy.desktop.licenseVersion))
    desktop.noticeAccepted = false
  if (ui.checkin !== copy.ui.checkin || ui.delayedCheckin !== copy.ui.delayedCheckin)
    ui.checkin = "off"
  for (const key of ["courseAIPolicies", "homeworkCoursePolicies"]) {
    if (!isDeepStrictEqual(ui[key], copy.ui[key]))
      throw new Error("无法确认自动答题设置的最后一次保存，已保留原文件。请检查设置及备份。")
  }
}
async function openSettingsStore(options) {
  for (let pause = 125; ; pause *= 2) {
    try {
      return createSettingsStore(options)
    }
    catch (error) {
      if (error.code !== "SETTINGS_UNAVAILABLE" || pause > 500)
        throw error
      await require("node:timers/promises").setTimeout(pause)
    }
  }
}
function createSettingsStore({ directory, legacyDesktopFiles = [], onError = () => {} } = {}) {
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, "user-settings.json")
  const backup = path.join(directory, "user-settings.backup.json")
  const pending = `${file}.tmp`
  const pendingConsent = `${file}.consent.tmp`
  const rollback = `${file}.previous`
  let primary = readText(file)
  let data = snapshot(primary)
  let verifyBackup = !!data
  let dirty = false
  let timer
  const pendingFiles = [pending, pendingConsent]
  let repairBackup = false
  if (!data) {
    const backupText = readText(backup)
    const copy = snapshot(backupText)
    const interrupted = pendingFiles
      .map(name => ({
        name,
        text: readText(name),
      }))
      .filter(entry => entry.text !== undefined)
    const previous = readText(rollback)
    repairBackup = interrupted.length > 0 || previous !== undefined
    const staged = copy && interrupted.find(entry => entry.text === backupText)?.name
    // A complete, different staged file is stale. A truncated or missing
    // stage cannot prove the new backup committed. Prefer the last known
    // good snapshot in that case and never infer a new consent.
    const stale = !staged && interrupted.some(entry => snapshot(entry.text))
    if (repairBackup && (!copy || !stale))
      data = snapshot(previous)
    if (data && copy && !staged)
      reconcile(data, copy)
    if (!data && copy && (!repairBackup || stale || staged === pendingConsent)) {
      data = copy
      // Older consent transactions did not retain a rollback snapshot.
      if (staged === pendingConsent)
        data.desktop.noticeAccepted = false
    }
    if (!data && (primary !== undefined || backupText !== undefined || repairBackup))
      throw new Error("设置文件及备份均无法读取，已保留原文件，请检查设置文件。")
  }
  else {
    // A readable primary always wins, even if a stale stage is locked.
    repairBackup = pendingFiles.some((name) => {
      try {
        return !!fs.statSync(name, { throwIfNoEntry: false })
      }
      catch {
        return true
      }
    })
  }
  if (!data) {
    let legacy = {}
    for (const candidate of legacyDesktopFiles) {
      const text = readText(candidate)
      if (text === undefined)
        continue
      legacy = parse(text)
      if (!object(legacy))
        throw new Error("旧版设置文件无法读取，已保留原文件。请检查旧版设置。")
      break
    }
    data = {
      format: 1,
      desktop: {
        ...desktopDefaults,
        ...legacy,
      },
      ui: {},
    }
    dirty = true
  }
  data = {
    ...data,
    desktop: {
      ...desktopDefaults,
      ...data.desktop,
    },
    ui: { ...data.ui },
  }
  const serialize = value => `${JSON.stringify(value, null, 2)}\n`
  let committed = serialize(data)
  function write(target, text) {
    const temporary = `${target}.tmp`
    try {
      fs.writeFileSync(temporary, text, { encoding: "utf8", flush: true })
      fs.renameSync(temporary, target)
    }
    catch (error) {
      discard(temporary)
      throw error
    }
  }
  function flush() {
    clearTimeout(timer)
    timer = null
    if (dirty)
      return commit(data)
    if (!verifyBackup)
      return
    // Older builds replaced the primary first. After a power loss a
    // successful start may be the last chance to refresh the stale copy.
    try {
      if (readText(file) !== primary)
        return
      if (readText(backup) !== primary)
        write(backup, primary)
      verifyBackup = false
    }
    catch {
      onError(new Error("设置已保存，备份暂时无法同步"))
    }
  }
  function acceptNotice(noticeVersion, licenseVersion) {
    if (!currentVersions(noticeVersion, licenseVersion))
      throw new Error("协议版本不匹配，请重新打开应用后确认。")
    if (
      data.desktop.noticeAccepted === true
      && currentVersions(data.desktop.noticeVersion, data.desktop.licenseVersion)
    ) {
      return { ...data.desktop }
    }
    commit({
      ...data,
      desktop: {
        ...data.desktop,
        noticeAccepted: true,
        noticeVersion,
        licenseVersion,
      },
    }, true)
    return { ...data.desktop }
  }
  function commit(next, consent = false) {
    // A failed explicit save must leave both the active settings and any
    // scheduled window-size changes untouched.
    const staged = consent ? pendingConsent : pending
    const text = serialize(next)
    const current = readText(file)
    if (current !== primary && (snapshot(current) || readText(backup) !== committed))
      throw new Error("本机设置已变化，无法保存。请重启破镜后核对。")
    try {
      // Restore the last committed copy before reusing the staging paths.
      // Otherwise a second interruption could orphan the first rollback.
      if (repairBackup) {
        write(backup, committed)
        discard(pending)
        discard(pendingConsent)
        repairBackup = false
      }
      fs.writeFileSync(staged, text, { encoding: "utf8", flush: true })
      write(rollback, committed)
      write(backup, text)
      repairBackup = true
      try {
        fs.renameSync(staged, file)
      }
      catch (error) {
        fs.renameSync(rollback, backup)
        repairBackup = false
        throw error
      }
    }
    catch {
      if (!repairBackup) {
        discard(staged)
        discard(rollback)
      }
      throw new Error(consent
        ? "无法保存同意记录，请检查磁盘空间和写入权限后重试。"
        : "无法保存设置，请检查磁盘空间和写入权限后重试。")
    }
    repairBackup = false
    discard(rollback)
    clearTimeout(timer)
    timer = null
    dirty = false
    verifyBackup = false
    committed = text
    primary = text
    data = next
  }
  function schedule() {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      try {
        flush()
      }
      catch (error) {
        onError(error)
      }
    }, 120)
    timer.unref?.()
  }
  function setDesktop(value, { immediate = false } = {}) {
    const next = {
      ...data.desktop,
      ...value,
    }
    if (!isDeepStrictEqual(next, data.desktop)) {
      if (immediate) {
        commit({ ...data, desktop: next })
      }
      else {
        data.desktop = next
        schedule()
      }
    }
    return { ...data.desktop }
  }
  let retryUI = false
  function setUI(value) {
    if (!object(value))
      throw new Error("设置格式无效")
    const next = mergeSettings(data.ui, value)
    // The renderer echoes normalized defaults on startup. Make them available
    // to automation without rewriting an existing profile just for defaults.
    // Following a failed migration, even a return to defaults must beat
    // any older preferences the renderer may import on the next launch.
    if (retryUI || !isDeepStrictEqual(next, mergeSettings(data.ui))) {
      retryUI = true
      commit({ ...data, ui: next })
      retryUI = false
    }
    else {
      data.ui = next
    }
    return structuredClone(data.ui)
  }
  // Establish a baseline only when creating a profile or importing legacy
  // desktop preferences. Opening a saved profile never rewrites it.
  if (dirty) {
    for (const target of [file, backup]) write(target, committed)
    primary = committed
    dirty = false
  }
  return {
    file,
    backup,
    get desktop() {
      return { ...data.desktop }
    },
    get ui() {
      return structuredClone(data.ui)
    },
    setDesktop,
    setUI,
    acceptNotice,
    flush,
  }
}
function desktopPreferences(prefs, { canSetStartup, systemDark }) {
  return {
    startup: prefs.startup === true,
    autoLogin: prefs.autoLogin === true,
    closeAction: prefs.closeAction === "quit"
      ? "quit"
      : "minimize",
    noticeAccepted:
      prefs.noticeAccepted === true && currentVersions(prefs.noticeVersion, prefs.licenseVersion),
    canSetStartup,
    systemDark,
  }
}
module.exports = { createSettingsStore, desktopPreferences, openSettingsStore }
