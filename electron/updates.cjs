"use strict"

const fs = require("node:fs")
const path = require("node:path")
const { checkRelease, RELEASES_URL } = require("../lib/release-check.cjs")
const { createInstaller } = require("../lib/update-installer.cjs")
const { createUpdateManager } = require("../lib/update-manager.cjs")

// The official release feed is public, even on profiles migrated from a private build.
function bindUpdates({
  ipcMain,
  powerMonitor,
  shell,
  window,
  origin,
  directory,
  currentVersion,
  fetcher,
  startupDelayMs,
  updateStore,
  rolledBack,
  download,
  restart,
  canUpdate = () => true,
  onSaveError = () => {},
}) {
  const file = path.join(directory, "updates.json")
  let disposed = false
  const snapshot = (state) => {
    let installation = installer?.state() || null
    if (state.installFailed && state.available && ["idle", "rollback"].includes(installation?.phase)) {
      installation = {
        ...installation,
        phase: "failed",
        error: state.error,
        version: state.available.version,
      }
    }
    if (installation?.phase === "rollback" && rolledBack === false)
      installation.announced = true
    return { ...state, installation }
  }
  const isLive = () => !disposed && !window.isDestroyed() && !window.webContents.isDestroyed()
  const send = (state, notify) => {
    if (isLive())
      window.webContents.send("updates-changed", snapshot(state), notify)
  }
  const installer
    = updateStore
      && createInstaller({
        store: updateStore,
        download,
        onChange() {
          send(manager.state(), false)
        },
      })
  const manager = createUpdateManager({
    currentVersion,
    startupDelayMs,
    prepare: installer?.prepare,
    retryVersion: installer?.retryVersion,
    read() {
      if (updateStore?.unavailable?.())
        throw Object.assign(new Error("无法读取更新记录"), { code: "update-record" })
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!stat)
        return null
      if (!stat.isFile() || stat.size > 32768)
        throw new Error("更新设置文件异常")
      const saved = JSON.parse(fs.readFileSync(file, "utf8"))
      if (!saved || typeof saved !== "object" || Array.isArray(saved)
        || ["enabled", "autoInstall"].some(key => saved[key] !== undefined && typeof saved[key] !== "boolean")) {
        throw new Error("无法识别更新设置")
      }
      return saved
    },
    write(data) {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(data), { encoding: "utf8", flush: true })
      fs.renameSync(`${file}.tmp`, file)
    },
    onSaveError() {
      if (isLive())
        onSaveError()
    },
    check: options => checkRelease({ ...options, fetcher }),
    onChange: send,
  })
  const handles = []
  function handle(name, action) {
    handles.push(name)
    ipcMain.handle(name, (event, ...args) => {
      const frame = event.senderFrame
      if (
        !isLive()
        || event.sender !== window.webContents
        || frame !== event.sender.mainFrame
        || !frame
        || frame.parent
        || new URL(frame.url).origin !== origin
      ) {
        throw new Error("窗口无权访问更新设置")
      }
      if (name !== "updates-status" && !canUpdate())
        throw new Error("请先同意使用须知与软件许可协议。")
      return action(...args)
    })
  }
  handle("updates-status", () => snapshot(manager.state()))
  handle("updates-enable", enabled => snapshot(manager.setEnabled(enabled)))
  handle("updates-auto-install", enabled => snapshot(manager.setAutoInstall(enabled)))
  handle("updates-check", async () => snapshot(await manager.checkNow()))
  handle("updates-offered", version => manager.confirmOffer(version))
  handle("updates-install", async version =>
    snapshot(installer
      ? await manager.installNow(version)
      : manager.state()))
  handle("updates-restart", async () => {
    const result = installer?.canRestart() && restart
      ? await restart(() => installer.canRestart())
      : { error: "unavailable" }
    if (result?.error === "unavailable" && installer?.state().error === "file-busy")
      return { error: "file-busy" }
    return result
  })
  handle("updates-open", () => shell.openExternal(manager.state().available?.url || RELEASES_URL))

  powerMonitor.on("resume", manager.resume)
  window.on?.("focus", manager.resume)
  return {
    start() {
      if (canUpdate())
        manager.start()
    },
    stop() {
      disposed = true
      manager.stop()
      powerMonitor.removeListener("resume", manager.resume)
      window.removeListener?.("focus", manager.resume)
      for (const channel of handles) ipcMain.removeHandler(channel)
    },
  }
}

module.exports = { bindUpdates }
