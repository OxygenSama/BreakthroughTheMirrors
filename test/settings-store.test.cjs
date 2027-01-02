const assert = require("node:assert/strict")
const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createSettingsStore, desktopPreferences, openSettingsStore } = require("../lib/settings-store.cjs")
const { version: noticeVersion, licenseVersion } = require("../public/notice.js")
const { mergeSettings } = require("../public/settings.js")
const { temporaryProfile } = require("./fixtures/desktop.cjs")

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
test("saved choices survive process restarts, partial updates, and a different browser origin", (t) => {
  const directory = temporaryProfile(t)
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

test("startup defaults, repeated UI values and a window resize burst avoid extra writes", (t) => {
  const directory = temporaryProfile(t)
  const store = createSettingsStore({ directory })
  const write = t.mock.method(fs, "writeFileSync")
  const defaults = mergeSettings()
  assert.deepEqual(store.setUI(defaults), defaults)
  assert.deepEqual(store.ui, defaults)
  store.setUI({ checkin: "off", glassStrength: 80 })
  for (let width = 1100; width < 1150; width++) {
    store.setDesktop({
      windowSize: { width, height: 768 },
    })
  }
  assert.equal(write.mock.callCount(), 0)
  store.flush()
  const writes = write.mock.callCount()
  assert.ok(writes > 0)
  const reopened = createSettingsStore({ directory })
  assert.equal(reopened.desktop.windowSize.width, 1149)
  reopened.setUI(mergeSettings(reopened.ui))
  reopened.flush()
  assert.equal(write.mock.callCount(), writes)
})

function exitDuringSave(directory, checkin, interrupt = false) {
  const script = `
    const fs = require("node:fs")
    const store = require(process.argv[1]).createSettingsStore({ directory: process.argv[2] })
    if (process.argv[4] === "interrupt") {
      const rename = fs.renameSync
      fs.renameSync = (from, to) => {
        if (to === store.file)
          process.exit(21)
        return rename(from, to)
      }
    }
    const saved = store.setUI({ checkin: process.argv[3] })
    if (saved.checkin === process.argv[3])
      process.exit(22)
  `
  const run = spawnSync(
    process.execPath,
    [
      "-e",
      script,
      require.resolve("../lib/settings-store.cjs"),
      directory,
      checkin,
      interrupt ? "interrupt" : "complete",
    ],
    { timeout: 10000, windowsHide: true, encoding: "utf8" },
  )
  assert.equal(run.status, interrupt ? 21 : 22, run.error?.message || run.stderr)
}

test("an acknowledged check-in change survives an immediate process exit in either direction", (t) => {
  const directory = temporaryProfile(t)
  for (const checkin of ["immediate", "off"]) {
    exitDuringSave(directory, checkin)
    const store = createSettingsStore({ directory })
    assert.equal(store.ui.checkin, checkin)
    assert.equal(JSON.parse(fs.readFileSync(store.backup, "utf8")).ui.checkin, checkin)
  }
})

test("a busy primary cannot re-enable automatic actions from an older backup", async (t) => {
  const directory = temporaryProfile(t)
  const store = createSettingsStore({ directory })
  store.setUI({ checkin: "immediate" })
  const older = fs.readFileSync(store.file)
  store.setUI({ checkin: "off" })
  store.setDesktop({ autoLogin: false }, { immediate: true })
  fs.writeFileSync(store.backup, older)
  const current = fs.readFileSync(store.file)
  const read = fs.readFileSync
  let locked = true
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (locked && file === store.file)
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    return read(file, ...args)
  })
  assert.throws(() => createSettingsStore({ directory }), /已保留原文件/)
  const pending = openSettingsStore({ directory })
  locked = false
  const loaded = await pending
  assert.equal(loaded.desktop.autoLogin, false)
  assert.equal(loaded.ui.checkin, "off")
  assert.deepEqual(fs.readFileSync(store.file), current)
  loaded.flush()
  fs.unlinkSync(store.file)
  const fallback = createSettingsStore({ directory })
  assert.equal(fallback.desktop.autoLogin, false)
  assert.equal(fallback.ui.checkin, "off")
})

test("missing transaction files cannot restore a less restrictive choice in either direction", (t) => {
  for (const reverse of [false, true]) {
    const directory = temporaryProfile(t)
    const store = createSettingsStore({ directory })
    store.setDesktop({ autoLogin: false }, { immediate: true })
    store.setUI({ themeColor: "lavender", checkin: "off" })
    const off = fs.readFileSync(store.file)
    store.acceptNotice(noticeVersion, licenseVersion)
    store.setDesktop({ autoLogin: true }, { immediate: true })
    store.setUI({ checkin: "immediate" })
    const on = fs.readFileSync(store.file)
    fs.writeFileSync(`${store.file}.previous`, reverse ? on : off)
    fs.writeFileSync(store.backup, reverse ? off : on)
    fs.unlinkSync(store.file)
    const recovery = createSettingsStore({ directory })
    recovery.setDesktop({
      windowSize: { width: 1220, height: 750 },
    })
    recovery.flush()
    const loaded = createSettingsStore({ directory })
    assert.equal(loaded.ui.themeColor, "lavender")
    assert.equal(loaded.ui.checkin, "off")
    assert.equal(loaded.desktop.autoLogin, false)
    assert.equal(loaded.desktop.noticeAccepted, false)
  }
})

test("an explicit off choice survives restart after a failed legacy preference import", (t) => {
  const directory = temporaryProfile(t)
  const store = createSettingsStore({ directory })
  const blocked = t.mock.method(fs, "renameSync", () => {
    throw new Error("busy")
  })
  assert.throws(() => store.setUI({ checkin: "immediate" }), /无法保存/)
  blocked.mock.restore()
  store.setUI({ checkin: "off" })
  const next = createSettingsStore({ directory })
  assert.equal(mergeSettings({ checkin: "immediate" }, next.ui).checkin, "off")
})

test("a window size change cannot overwrite choices saved by a newer instance", (t) => {
  const directory = temporaryProfile(t)
  const first = createSettingsStore({ directory })
  first.setUI({ checkin: "immediate" })
  const other = createSettingsStore({ directory })
  other.setUI({ checkin: "off" })
  first.setDesktop({
    windowSize: { width: 1220, height: 750 },
  })
  assert.throws(() => first.flush(), /已变化/)
  assert.equal(createSettingsStore({ directory }).ui.checkin, "off")
})

test("a crash between backup and primary replacement cannot enable check-in", (t) => {
  const directory = temporaryProfile(t)
  const open = () => createSettingsStore({ directory })
  const store = open()
  store.setUI({ checkin: "off", themeColor: "lavender" })
  exitDuringSave(directory, "immediate", true)
  assert.equal(open().ui.checkin, "off")
  fs.writeFileSync(store.file, "damaged")
  const recovered = open()
  assert.equal(recovered.ui.checkin, "off")
  assert.equal(recovered.ui.themeColor, "lavender")
  recovered.setUI({ glass: true })
  fs.writeFileSync(store.file, "damaged")
  assert.equal(open().ui.checkin, "off")
  assert.equal(open().ui.glass, true)
  assert.deepEqual(fs.readdirSync(directory).sort(), ["user-settings.backup.json", "user-settings.json"])
})

test("rejected UI changes never become live or persist through a later desktop save", (t) => {
  for (const target of ["file", "backup"]) {
    const directory = temporaryProfile(t)
    const open = () => createSettingsStore({ directory })
    const store = open()
    const original = store.setUI({
      checkin: "off",
      themeColor: "peach",
      courseAIPolicies: {
        7: {
          42: { generate: "off" },
        },
      },
    })
    store.setDesktop({
      windowSize: { width: 1200, height: 780 },
    })
    const rename = fs.renameSync
    const failure = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === store[target])
        throw new Error("disk denied")
      return rename(from, to)
    })
    assert.throws(() => store.setUI({
      checkin: "immediate",
      courseAIPolicies: {
        7: {
          42: { generate: "on", submit: "immediate" },
        },
      },
    }), /无法保存设置/)
    failure.mock.restore()
    assert.deepEqual(store.ui, original)
    assert.deepEqual(open().ui, original)
    assert.deepEqual(fs.readdirSync(directory).sort(), ["user-settings.backup.json", "user-settings.json"])
    store.flush()
    assert.deepEqual(open().ui, original)
    assert.equal(open().desktop.windowSize.width, 1200)
    store.setDesktop({ autoLogin: false }, { immediate: true })
    fs.writeFileSync(store.file, "damaged")
    assert.deepEqual(open().ui, original)
    assert.equal(open().desktop.autoLogin, false)
  }
})

test("a second failed save preserves an interrupted UI rollback until recovery succeeds", (t) => {
  const directory = temporaryProfile(t)
  const open = () => createSettingsStore({ directory })
  const store = open()
  store.setUI({ checkin: "off", glass: true })
  const rename = fs.renameSync
  let blocked = false
  const failure = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.file)
      blocked = true
    if (blocked)
      throw new Error("read only")
    return rename(from, to)
  })
  assert.throws(() => store.setUI({ checkin: "immediate" }), /无法保存/)
  fs.writeFileSync(store.file, "damaged")
  const retry = open()
  retry.setDesktop({
    windowSize: { width: 1250, height: 780 },
  })
  assert.throws(() => retry.flush(), /无法保存/)
  failure.mock.restore()
  assert.deepEqual(open().ui, store.ui)
  retry.flush()
  fs.writeFileSync(store.file, "damaged")
  assert.deepEqual(open().ui, store.ui)
  assert.equal(open().desktop.windowSize.width, 1250)
})

test("stale staging files cannot supersede a newer backup or invalidate accepted consent", (t) => {
  for (const suffix of [".tmp", ".consent.tmp"]) {
    const directory = temporaryProfile(t)
    const store = createSettingsStore({ directory })
    const old = fs.readFileSync(store.file, "utf8")
    store.acceptNotice(noticeVersion, licenseVersion)
    store.setUI({ checkin: "immediate" })
    const abandoned = fs.readFileSync(store.file, "utf8")
    store.setUI({ checkin: "off", themeColor: "lavender" })
    fs.writeFileSync(`${store.file}.previous`, old)
    fs.writeFileSync(`${store.file}${suffix}`, abandoned)
    fs.writeFileSync(store.file, "damaged")
    const recovered = createSettingsStore({ directory })
    assert.equal(recovered.ui.checkin, "off")
    assert.equal(recovered.ui.themeColor, "lavender")
    assert.equal(recovered.desktop.noticeAccepted, true)
  }
})

test("rejected desktop changes stay rejected after other writes, restart, and backup recovery", (t) => {
  const directory = temporaryProfile(t)
  const open = () => createSettingsStore({ directory })
  const store = open()
  const original = store.desktop
  const changes = {
    autoLogin: false,
    closeAction: "quit",
    closePromptSeen: true,
    slideDirectory: "other",
  }
  for (const target of [store.file, store.backup]) {
    store.setUI({ glass: true })
    const rename = fs.renameSync
    const failure = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === target)
        throw new Error("denied")
      return rename(from, to)
    })
    assert.throws(() => store.setDesktop(changes, { immediate: true }), /无法保存/)
    failure.mock.restore()
    assert.deepEqual(store.desktop, original)
    assert.deepEqual(open().desktop, original)
    store.flush()
    assert.equal(open().ui.glass, true)
    fs.writeFileSync(store.file, "damaged")
    assert.deepEqual(open().desktop, original)
  }
  store.setDesktop(changes, { immediate: true })
  assert.deepEqual(open().desktop, {
    ...original,
    ...changes,
  })
})

test("an interrupted desktop write cannot reappear through a newer, uncommitted backup", (t) => {
  const directory = temporaryProfile(t)
  const open = () => createSettingsStore({ directory })
  const store = open()
  const original = store.desktop
  const rename = fs.renameSync
  let readOnly = false
  const failure = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.file)
      readOnly = true
    if (readOnly)
      throw new Error("read only")
    return rename(from, to)
  })
  assert.throws(() => store.setDesktop({ autoLogin: false }, { immediate: true }), /无法保存/)
  failure.mock.restore()
  fs.writeFileSync(store.file, "damaged")
  const recovered = open()
  assert.deepEqual(recovered.desktop, original)
  recovered.setDesktop({ closeAction: "quit" }, { immediate: true })
  fs.writeFileSync(store.file, "damaged")
  assert.deepEqual(open().desktop, { ...original, closeAction: "quit" })
})

test("legacy preferences are imported once and cannot overwrite current choices on later upgrades", (t) => {
  const directory = temporaryProfile(t)
  const legacy = path.join(temporaryProfile(t), "desktop-preferences.json")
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
test("a damaged primary file recovers the backup and two unreadable files are preserved instead of reset", (t) => {
  const directory = temporaryProfile(t)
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
