"use strict"

const assert = require("node:assert/strict")
const path = require("node:path")
const { app, BrowserWindow, clipboard, ClipboardItem, ipcMain, nativeImage } = require("electron")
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
    // Exercise the runtime's Blob and NativeImage conversions without opening
    // the system clipboard or touching the user's chat directory.
    assert.equal(typeof clipboard.read, "function")
    const png = nativeImage.createFromPath(source("electron/app.ico")).toPNG()
    const item = new ClipboardItem({
      "image/png": new Blob([png], { type: "image/png" }),
    })
    const images = require(source("electron/chat-clipboard.cjs")).createChatClipboard({
      clipboard: {
        read: async () => [item],
      },
      nativeImage,
    })
    const pasted = await images.readClassroomImage()
    assert.equal(nativeImage.createFromBuffer(Buffer.from(pasted)).isEmpty(), false)
    const chats = require(source("lib/chat-history.cjs")).desktopChatHistory({
      directory: path.join(app.getPath("userData"), "test-chats"),
      vault: {
        save() {},
      },
    })
    const threads = [
      { id: "demo", title: "合成对话", messages: [] },
    ]
    assert.deepEqual(await chats.save("local", threads), { saved: true })
    assert.deepEqual(await chats.load("local"), threads)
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
    const history = await view.executeJavaScript(
      `Array.from(document.querySelectorAll(".release-heading"), item => {
        const time = item.querySelector("time");
        return {version:item.querySelector("h3").textContent,date:time.dateTime,displayed:time.textContent};
      })`,
    )
    assert.ok(history.length)
    assert.equal(history[0].version, boot.version)
    for (const { version, date, displayed } of history) {
      assert.match(version, /^\d+\.\d+\.\d+$/)
      assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
      assert.equal(displayed, date)
    }
    const prompts = await view.executeJavaScript(
      `["offer","ready"].map(kind => {
        const dialog = document.querySelector("#update-" + kind + "-dialog");
        const toggle = dialog.querySelector("input[type=checkbox]");
        return {
          title: dialog.querySelector("#" + dialog.getAttribute("aria-labelledby")).textContent.trim(),
          description: dialog.querySelector("#" + dialog.getAttribute("aria-describedby")).textContent.trim(),
          preference: toggle.labels[0].textContent.trim(),
          defaultAction: dialog.querySelector("[autofocus]").textContent.trim()
        };
      })`,
    )
    for (const prompt of prompts) {
      assert.ok(prompt.title && prompt.description)
      assert.equal(prompt.preference, "自动检查更新")
      assert.equal(prompt.defaultAction, "稍后")
    }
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
