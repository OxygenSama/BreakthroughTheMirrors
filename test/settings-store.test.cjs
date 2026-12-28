const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { createSettingsStore, desktopPreferences } = require("../lib/settings-store.cjs")
const { version: noticeVersion, licenseVersion } = require("../public/notice.js")
const { mergeSettings } = require("../public/settings.js")

test("desktop preferences only expose a boolean for consent to both current documents", () => {
  const preferences = {
    noticeVersion,
    licenseVersion,
    noticeAccepted: true,
    startup: true,
    autoLogin: false,
    closeAction: "quit",
    slideDirectory: "fixture",
    extra: "ignored",
  }
  const features = { canSetStartup: false, systemDark: true }
  assert.deepEqual(desktopPreferences(preferences, features), {
    ...features,
    noticeAccepted: true,
    startup: true,
    autoLogin: false,
    closeAction: "quit",
  })
  for (const changed of [
    { noticeVersion: noticeVersion - 1 },
    { licenseVersion: undefined },
    { licenseVersion: "0.9" },
    {
      noticeVersion: String(noticeVersion),
    },
    { noticeAccepted: false },
  ]) {
    assert.equal(
      desktopPreferences(
        {
          ...preferences,
          ...changed,
        },
        features,
      ).noticeAccepted,
      false,
    )
  }
})
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), "pojing-settings-"))
test("saved choices survive process restarts, partial updates, and a different browser origin", () => {
  const directory = temporary()
  const first = createSettingsStore({ directory })
  first.setUI({
    glass: true,
    themeColor: "lavender",
    automation: false,
    followTeacher: false,
  })
  first.setDesktop({
    startup: false,
    autoLogin: false,
    windowSize: { width: 1304, height: 846 },
  })
  first.flush()
  const restarted = createSettingsStore({ directory })
  const fromNewPort = mergeSettings({ glass: false, themeColor: "pink" }, restarted.ui)
  assert.equal(fromNewPort.glass, true)
  assert.equal(fromNewPort.automation, false)
  assert.equal(fromNewPort.themeColor, "lavender")
  assert.equal(restarted.desktop.startup, false)
  restarted.setUI({ nameStyle: "hidden" })
  restarted.flush()
  const again = createSettingsStore({ directory })
  assert.equal(again.ui.glass, true)
  assert.equal(again.ui.themeColor, "lavender")
  assert.equal(again.desktop.autoLogin, false)
  assert.deepEqual(again.desktop.windowSize, { width: 1304, height: 846 })
})
test("legacy preferences are imported once and cannot overwrite current choices on later upgrades", () => {
  const directory = temporary()
  const legacy = path.join(temporary(), "desktop-preferences.json")
  fs.writeFileSync(
    legacy,
    JSON.stringify({
      startup: false,
      closeAction: "quit",
      noticeAccepted: true,
      noticeVersion: 3,
    }),
  )
  const store = createSettingsStore({
    directory,
    legacyDesktopFiles: [legacy],
  })
  assert.equal(store.desktop.closeAction, "quit")
  store.setDesktop({ startup: true })
  store.flush()
  const upgraded = createSettingsStore({
    directory,
    legacyDesktopFiles: [legacy],
  })
  assert.equal(upgraded.desktop.startup, true)
  assert.equal(upgraded.desktop.noticeAccepted, true)
  assert.equal(upgraded.desktop.noticeVersion, 3)
  assert.equal(desktopPreferences(upgraded.desktop, {}).noticeAccepted, false)
})
test("a damaged primary file recovers the backup and two unreadable files are preserved instead of reset", () => {
  const directory = temporary()
  const store = createSettingsStore({ directory })
  store.setUI({ glass: true })
  store.flush()
  fs.writeFileSync(store.file, "damaged")
  const recovered = createSettingsStore({ directory })
  assert.equal(recovered.ui.glass, true)
  fs.writeFileSync(store.backup, "also damaged")
  assert.throws(() => createSettingsStore({ directory }), /已保留原文件/)
  assert.equal(fs.readFileSync(store.file, "utf8"), "damaged")
})
test("an old acrylic slider value is discarded while retaining whether the effect is enabled", () => {
  const saved = mergeSettings({
    glass: true,
    glassStrength: 78,
    themeColor: "blue",
    notifications: false,
  })
  assert.equal(saved.glass, true)
  assert.equal(Object.hasOwn(saved, "glassStrength"), false)
  assert.equal(saved.notifications, false)
})
