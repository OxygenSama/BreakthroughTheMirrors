"use strict"

const assert = require("node:assert/strict")
const path = require("node:path")
const { app, BrowserWindow, ipcMain } = require("electron")
const { createUpdateStore } = require("../../lib/update-store.cjs")

app.disableHardwareAcceleration()
app
  .whenReady()
  .then(async () => {
    const store = createUpdateStore(JSON.parse(process.env.PROJECT_UPDATE_OPTIONS))
    const boot = store.start()
    assert(boot.trial)
    assert(boot.archive)
    const source = name => path.join(boot.archive, name)
    // This fixture is the Electron entry, two directories below the application.
    app.getAppPath = () => path.resolve(__dirname, "../..")
    assert.equal(require(source("package.json")).version, boot.version)
    assert.equal(require(source("lib/runtime.cjs")).base, app.getAppPath())
    assert(require(source("electron/slide-export.cjs")).exportSlides)
    const service = require(source("server.cjs")).createServer({ port: 0 })
    const origin = await service.start()
    ipcMain.on("runtime-info", (event) => {
      event.returnValue = { version: boot.version, updates: false }
    })
    ipcMain.on("initial-user-settings", (event) => {
      event.returnValue = {}
    })
    ipcMain.handle("desktop-preferences", () => ({ noticeAccepted: true }))
    ipcMain.handle("save-user-settings", () => true)
    ipcMain.handle("window-appearance", () => ({}))
    ipcMain.handle("slide-download-folder", () => "")
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: source("electron/preload.cjs"),
        nodeIntegration: false,
        sandbox: true,
        contextIsolation: true,
      },
    })
    const view = win.webContents
    view.session.webRequest.onBeforeRequest((request, callback) =>
      callback({ cancel: new URL(request.url).origin !== origin }),
    )
    await win.loadURL(origin)
    const result = await view.executeJavaScript(
      "(async()=>[await window.pojingApplicationReady,"
      + "document.querySelector(\"#about-version\").textContent, !!window.pojingDesktop,"
      + "!!window.katex, !!window.DOMPurify, !!window.pojingClassroomMessages,"
      + "!!key, !document.querySelector(\"#notice-dialog\").open])()",
    )
    assert.deepEqual(result, [
      true,
      boot.version,
      true,
      true,
      true,
      true,
      true,
      true,
    ])
    store.healthy()
    service.server.closeAllConnections()
    service.server.close()
    win.destroy()
    app.exit(0)
  })
  .catch((error) => {
    console.error(error.stack)
    app.exit(1)
  })
