"use strict"

const fs = require("node:fs")
const path = require("node:path")
const { app, dialog } = require("electron")
const { runtimeId } = require("../lib/update-package.cjs")
const { createUpdateStore } = require("../lib/update-store.cjs")

function openStore(directory) {
  if (process.platform !== "win32" || process.arch !== "x64")
    return null
  try {
    const lock = require("../package-lock.json")
    const native = fs.readFileSync(path.join(__dirname, "../native/Vault.cs"))
    const runtime = runtimeId(lock, native, process.versions.electron)
    return createUpdateStore({
      root: path.join(directory, "updates"),
      baseVersion: require("../package.json").version,
      publicKey: require("../lib/update-key.cjs"),
      runtime,
    })
  }
  catch {
    return null
  }
}

const mode = require("../lib/runtime.cjs").desktopMode(app)

if (!mode.packaged)
  app.setName("破镜 开发版")
if (process.platform === "win32")
  app.setAppUserModelId(mode.appId)
const settingsDirectory = path.join(app.getPath("appData"), mode.directoryName)
fs.mkdirSync(settingsDirectory, { recursive: true })
app.setPath("userData", settingsDirectory)
app.setPath("sessionData", settingsDirectory)

// A second launch must not consume or roll back the first launch's trial.
const command
  = !mode.packaged && process.argv?.find(arg => arg.startsWith("--pojing-dev-restart="))
if (
  !app.requestSingleInstanceLock(
    command
      ? {
          command,
          project: app.getAppPath(),
        }
      : {},
  )
) {
  app.quit()
}
else {
  const updateStore = mode.packaged
    ? openStore(settingsDirectory)
    : null
  const previousFailure = updateStore?.failed?.()
  const boot = updateStore?.start()
  try {
    const root = boot?.archive || path.resolve(__dirname, "..")
    if (boot && require(path.join(root, "package.json")).version !== boot.version)
      throw new Error("更新版本不一致")
    require(path.join(root, "electron/main.cjs"))({
      settingsDirectory,
      updateStore,
      boot,
      rolledBack: !!boot?.failed && boot.failed !== previousFailure,
    })
  }
  catch {
    dialog.showErrorBox(
      "破镜启动失败",
      boot?.trial
        ? "更新未能启动，请重新打开破镜以恢复上一版本。"
        : "无法加载应用，请检查程序文件。",
    )
    app.quit()
  }
}
