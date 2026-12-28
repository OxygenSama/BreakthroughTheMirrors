"use strict"

const fs = require("node:fs")
const path = require("node:path")

// The process and Start Menu entry need the same identity across dev launches.
const activator = "{F91EC0D4-9C64-420E-BA75-3821B04C9542}"
const filename = "破镜 开发版.lnk"
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })

function ensureDevNotificationLink({ app, shell, execPath, iconPath, appId, Notification }) {
  try {
    const root = app.getAppPath()
    if (
      appId !== "site.pojing.desktop.dev"
      || !path.isAbsolute(root)
      || /\.asar$/i.test(root)
      || !path.isAbsolute(execPath)
      || !path.isAbsolute(iconPath)
      || /["\x00-\x1F]/.test(root)
      || path.basename(execPath).toLowerCase() !== "breakthroughthemirrors.exe"
    ) {
      return "skipped"
    }
    const cwd = path.resolve(root)
    const args = `"${cwd.replace(/(\\+)$/, "$1$1")}"`
    const profile = app.getPath("userData")
    const marker = path.join(profile, "dev-notification-link.created")
    const programs = path.join(
      app.getPath("appData"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
    )
    const link = path.join(programs, filename)
    const existing = stat(link)
    const remembered = stat(marker)
    if (!existing && remembered)
      return "removed"

    const details = {
      target: execPath,
      args,
      cwd,
      description: "破镜 开发版",
      icon: iconPath,
      iconIndex: 0,
      appUserModelId: appId,
    }
    if (app.setToastActivatorCLSID) {
      app.setToastActivatorCLSID(activator)
      details.toastActivatorClsid = activator
    }
    function shortcut(file) {
      const item = shell.readShortcutLink(file)
      if (
        item.appUserModelId !== appId
        || item.target?.toLowerCase() !== execPath.toLowerCase()
        || (details.toastActivatorClsid
          && item.toastActivatorClsid?.toUpperCase().replace(/^\{|\}$/g, "")
          !== activator.slice(1, -1))
      ) {
        return "foreign"
      }
      if (item.args === args)
        return "ready"
      return item.args === "" && item.description === details.description
        ? "stub"
        : "foreign"
    }
    if (existing) {
      if (!existing.isFile())
        return "conflict"
      const current = shortcut(link)
      if (current === "foreign" || (current === "stub" && !remembered))
        return "conflict"
    }
    else {
      if (!stat(execPath)?.isFile() || !stat(iconPath)?.isFile())
        return "failed"
      fs.mkdirSync(programs, { recursive: true })
      // Electron's "create" overwrites. Stage privately, then publish exclusively
      // so another shortcut appearing after the initial check is never replaced.
      const directory = fs.mkdtempSync(path.join(profile, "dev-link-"))
      const staged = path.join(directory, filename)
      try {
        if (!shell.writeShortcutLink(staged, "create", details) || shortcut(staged) !== "ready")
          return "failed"
        fs.copyFileSync(staged, link, fs.constants.COPYFILE_EXCL)
      }
      finally {
        try {
          fs.unlinkSync(staged)
        }
        catch {}
        try {
          fs.rmdirSync(directory)
        }
        catch {}
      }
    }
    // Electron's first Windows toast initialization may replace the shortcut
    // with an exe-only link. Restore the checkout argument on our own link.
    function verifyRegistration() {
      const registered = stat(link)?.isFile() && shortcut(link)
      if (registered !== "stub")
        return registered === "ready"
      return shell.writeShortcutLink(link, "update", details) && shortcut(link) === "ready"
    }
    if (Notification) {
      Notification.isSupported()
      // Windows completes registration asynchronously. Recheck only during
      // startup, with the same identity checks and no recreation after deletion.
      for (const delay of [350, 2000, 8000]) {
        setTimeout(() => {
          try {
            verifyRegistration()
          }
          catch {}
        }, delay).unref()
      }
    }
    if (!verifyRegistration())
      return "failed"
    // Keep no paths or account details. A later deletion is a user preference.
    if (!remembered)
      fs.writeFileSync(marker, "1", { flag: "wx" })
    return existing ? "ready" : "created"
  }
  catch (error) {
    return error?.code === "EEXIST"
      ? "conflict"
      : "failed"
  }
}

module.exports = { ensureDevNotificationLink }
