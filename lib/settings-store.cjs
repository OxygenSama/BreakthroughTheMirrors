const fs = require("node:fs")
const path = require("node:path")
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
function createSettingsStore({ directory, legacyDesktopFiles = [], onError = () => {} } = {}) {
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, "user-settings.json")
  const backup = path.join(directory, "user-settings.backup.json")
  const pendingConsent = `${file}.consent.tmp`
  let data
  let dirty = false
  let timer
  for (const candidate of [file, backup]) {
    if (!fs.existsSync(candidate))
      continue
    try {
      const saved = JSON.parse(fs.readFileSync(candidate, "utf8"))
      if (!object(saved) || !object(saved.desktop) || !object(saved.ui))
        continue
      // Only renaming the staged primary commits consent. A crash can leave a newer backup.
      if (candidate === backup && fs.existsSync(pendingConsent))
        saved.desktop.noticeAccepted = false
      data = saved
      break
    }
    catch {}
  }
  if (!data) {
    if (fs.existsSync(file) || fs.existsSync(backup))
      throw new Error("设置文件及备份均无法读取，已保留原文件，请检查设置文件。")
    let legacy = {}
    for (const candidate of legacyDesktopFiles) {
      try {
        const saved = JSON.parse(fs.readFileSync(candidate, "utf8"))
        if (object(saved)) {
          legacy = saved
          break
        }
      }
      catch {}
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
  function write(target, text) {
    const temporary = `${target}.tmp`
    fs.writeFileSync(temporary, text, "utf8")
    fs.renameSync(temporary, target)
  }
  function flush() {
    clearTimeout(timer)
    timer = null
    if (!dirty)
      return
    const text = `${JSON.stringify(data, null, 2)}\n`
    for (const target of [file, backup]) write(target, text)
    dirty = false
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
    const desktop = {
      ...data.desktop,
      noticeAccepted: true,
      noticeVersion,
      licenseVersion,
    }
    // Stage both copies before committing consent. Never queue it for a later save.
    const text = `${JSON.stringify({ ...data, desktop }, null, 2)}\n`
    try {
      fs.writeFileSync(pendingConsent, text, "utf8")
      write(backup, text)
      try {
        fs.renameSync(pendingConsent, file)
      }
      catch (error) {
        write(backup, `${JSON.stringify(data, null, 2)}\n`)
        throw error
      }
    }
    catch {
      throw new Error("无法保存同意记录，请检查磁盘空间和写入权限后重试。")
    }
    clearTimeout(timer)
    timer = null
    dirty = false
    data.desktop = desktop
    return { ...desktop }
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
  function setDesktop(value) {
    const next = {
      ...data.desktop,
      ...value,
    }
    if (JSON.stringify(next) !== JSON.stringify(data.desktop)) {
      data.desktop = next
      schedule()
    }
    return { ...data.desktop }
  }
  function setUI(value) {
    if (!object(value))
      throw new Error("设置格式无效")
    const next = mergeSettings(data.ui, value)
    if (JSON.stringify(next) !== JSON.stringify(data.ui)) {
      data.ui = next
      schedule()
    }
    return { ...data.ui }
  }
  // Never clear browser storage or rewrite existing values as part of a version upgrade.
  flush()
  return {
    file,
    backup,
    get desktop() {
      return { ...data.desktop }
    },
    get ui() {
      return { ...data.ui }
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
module.exports = { createSettingsStore, desktopPreferences }
