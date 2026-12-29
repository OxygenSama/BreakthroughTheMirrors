const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createSettingsStore, desktopPreferences } = require("../lib/settings-store.cjs")
const notice = require("../public/notice.js")

const { version, licenseVersion } = notice
const accepted = store => desktopPreferences(store.desktop, {}).noticeAccepted
const { temporaryProfile } = require("./fixtures/desktop.cjs")

function fixture(t) {
  const directory = temporaryProfile(t)
  const open = () => createSettingsStore({ directory })
  return {
    store: open(),
    open,
  }
}

test("upgrades preserve existing preferences without granting consent to the new license", (t) => {
  const { store, open } = fixture(t)
  store.setDesktop({
    noticeAccepted: true,
    noticeVersion: version - 1,
    autoLogin: false,
    closeAction: "quit",
  })
  store.flush()
  const before = fs.readFileSync(store.file, "utf8")
  const upgraded = open()
  assert.equal(accepted(upgraded), false)
  assert.equal(fs.readFileSync(store.file, "utf8"), before)
  upgraded.setUI({ themeColor: "lavender" })
  upgraded.acceptNotice(version, licenseVersion)
  for (const target of [upgraded.file, upgraded.backup]) {
    const { desktop, ui } = JSON.parse(fs.readFileSync(target, "utf8"))
    assert.equal(desktop.noticeVersion, version)
    assert.equal(desktop.licenseVersion, licenseVersion)
    assert.equal(desktop.noticeAccepted, true)
    assert.equal(desktop.autoLogin, false)
    assert.equal(desktop.closeAction, "quit")
    assert.equal(ui.themeColor, "lavender")
  }
  assert.equal(accepted(open()), true)
  fs.writeFileSync(store.file, "damaged")
  assert.equal(accepted(open()), true)
})

test("missing or stale agreement versions never grant consent", (t) => {
  const { store, open } = fixture(t)
  for (const args of [
    [],
    [version],
    [version - 1, licenseVersion],
    [
      String(version),
      licenseVersion,
    ],
    [version, "0.9"],
    [version, 1],
  ]) {
    assert.throws(() => store.acceptNotice(...args), /版本不匹配/)
    assert.equal(accepted(store), false)
    assert.equal(accepted(open()), false)
  }
})

for (const target of ["file", "backup"]) {
  test(`failed ${target} commit grants no consent in memory, on restart or from backup`, (t) => {
    const { store, open } = fixture(t)
    const rename = fs.renameSync
    const failure = t.mock.method(fs, "renameSync", (source, destination) => {
      if (destination === store[target])
        throw new Error("denied")
      return rename(source, destination)
    })
    assert.throws(() => store.acceptNotice(version, licenseVersion), /无法保存/)
    failure.mock.restore()
    assert.equal(accepted(store), false)
    assert.equal(accepted(open()), false)
    fs.writeFileSync(store.file, "damaged")
    assert.equal(accepted(open()), false)
    store.setDesktop({ autoLogin: false })
    store.flush()
    assert.equal(accepted(open()), false)
    store.acceptNotice(version, licenseVersion)
    assert.equal(accepted(open()), true)
  })
}

test("recovery ignores uncommitted consent if both the main write and backup rollback failed", (t) => {
  const { store, open } = fixture(t)
  store.setDesktop({ autoLogin: false })
  store.flush()
  fs.writeFileSync(store.file, "damaged")
  const recovered = open()
  const rename = fs.renameSync
  let readonly = false
  const failure = t.mock.method(fs, "renameSync", (source, target) => {
    if (target === store.file)
      readonly = true
    if (readonly)
      throw new Error("read only")
    return rename(source, target)
  })
  assert.throws(() => recovered.acceptNotice(version, licenseVersion), /无法保存/)
  failure.mock.restore()
  const retry = open()
  assert.equal(accepted(retry), false)
  assert.equal(retry.desktop.autoLogin, false)
  retry.acceptNotice(version, licenseVersion)
  assert.equal(accepted(open()), true)
  fs.writeFileSync(store.file, "damaged")
  assert.equal(accepted(open()), true)
})

test("until consent, update status is readable but focus, resume and IPC cannot check or install", async (t) => {
  const { EventEmitter } = require("node:events")
  const { bindUpdates } = require("../electron/updates.cjs")
  const { store } = fixture(t)
  const directory = path.dirname(store.file)
  const origin = "http://127.0.0.1:12345"
  const mainFrame = { url: `${origin}/`, parent: null }
  const webContents = {
    mainFrame,
    isDestroyed: () => false,
    send() {},
  }
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
  })
  const powerMonitor = new EventEmitter()
  const handlers = {}
  const event = { sender: webContents, senderFrame: mainFrame }
  let activated = false
  let checks = 0
  const updates = bindUpdates({
    window,
    origin,
    directory,
    powerMonitor,
    currentVersion: "1.0.0",
    ipcMain: {
      handle: (key, fn) => {
        handlers[key] = fn
      },
      removeHandler: key => delete handlers[key],
    },
    canUpdate: () => activated,
    fetcher: async () => {
      checks++
      return Response.json([])
    },
    startupDelayMs: 60000,
  })
  t.after(() => updates.stop())
  updates.start()
  powerMonitor.emit("resume")
  window.emit("focus")
  assert.equal(handlers["updates-status"](event).checking, false)
  for (const [key, action] of Object.entries(handlers)) {
    if (key !== "updates-status")
      assert.throws(() => action(event, true), /同意/)
  }
  assert.equal(checks, 0)
  assert.equal(fs.existsSync(path.join(directory, "updates.json")), false)
  activated = true
  updates.start()
  await handlers["updates-check"](event)
  assert.equal(checks, 1)
})
