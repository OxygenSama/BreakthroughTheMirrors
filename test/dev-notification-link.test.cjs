"use strict"

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { ensureDevNotificationLink } = require("../electron/dev-notification-link.cjs")

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pj-link-test-"))
  t.after(() => {
    assert.equal(path.dirname(temp), path.resolve(os.tmpdir()))
    assert.ok(path.basename(temp).startsWith("pj-link-test-"))
    fs.rmSync(temp, { recursive: true, force: true })
  })
  const root = path.join(temp, "中文 项目", "desktop-client")
  const appData = path.join(temp, "Roaming")
  const userData = path.join(appData, "破镜-开发版")
  const programs = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs")
  const link = path.join(programs, "破镜 开发版.lnk")
  const execPath = path.join(root, "node_modules", "electron", "dist", "BreakthroughTheMirrors.exe")
  const iconPath = path.join(root, "electron", "app.ico")
  for (const directory of [
    userData,
    path.dirname(execPath),
    path.dirname(iconPath),
  ]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  fs.writeFileSync(execPath, "inert")
  fs.writeFileSync(iconPath, "inert")
  const writes = []
  const ids = []
  const app = {
    isPackaged: true, // A renamed Electron can report true even in a checkout.
    getAppPath: () => root,
    getPath: key => ({ appData, userData })[key],
    setToastActivatorCLSID: id => ids.push(id),
  }
  // Store JSON in the fixture only. No Electron shell or system shortcut is used.
  const shell = {
    writeShortcutLink(file, operation, details) {
      writes.push({ file, operation, details })
      fs.writeFileSync(file, JSON.stringify(details))
      return true
    },
    readShortcutLink: file => JSON.parse(fs.readFileSync(file, "utf8")),
  }
  const options = {
    app,
    shell,
    execPath,
    iconPath,
    appId: "site.pojing.desktop.dev",
  }
  return {
    run: overrides =>
      ensureDevNotificationLink({
        ...options,
        ...overrides,
      }),
    root,
    programs,
    link,
    userData,
    execPath,
    iconPath,
    writes,
    ids,
    app,
    shell,
  }
}

test("the dev runtime receives one quoted checkout argument and a stable, separate toast identity", (t) => {
  const f = fixture(t)
  assert.equal(f.run(), "created")
  assert.equal(f.run(), "ready")
  assert.equal(f.writes.length, 1)
  assert.equal(f.writes[0].operation, "create")
  assert.deepEqual(fs.readdirSync(f.programs), ["破镜 开发版.lnk"])
  assert.deepEqual(fs.readdirSync(f.userData), ["dev-notification-link.created"])
  assert.match(
    f.ids[0],
    /^\{[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\}$/i,
  )
  assert.deepEqual(f.ids, [f.ids[0], f.ids[0]])
  assert.deepEqual(f.shell.readShortcutLink(f.link), {
    target: f.execPath,
    args: `"${f.root}"`,
    cwd: f.root,
    description: "破镜 开发版",
    icon: f.iconPath,
    iconIndex: 0,
    appUserModelId: "site.pojing.desktop.dev",
    toastActivatorClsid: f.ids[0],
  })
})

test("Windows toast initialization cannot replace the checkout with an exe-only link", (t) => {
  const f = fixture(t)
  const stub = () => {
    const current = f.shell.readShortcutLink(f.link)
    fs.writeFileSync(
      f.link,
      JSON.stringify({
        ...current,
        args: "",
        cwd: "",
        icon: "",
      }),
    )
    return true
  }
  assert.equal(
    f.run({
      Notification: { isSupported: stub },
    }),
    "created",
  )
  assert.equal(f.writes.at(-1).operation, "update")
  assert.equal(f.shell.readShortcutLink(f.link).args, `"${f.root}"`)
  stub()
  assert.equal(f.run(), "ready")
  assert.equal(f.shell.readShortcutLink(f.link).args, `"${f.root}"`)
  assert.equal(f.shell.readShortcutLink(f.link).cwd, f.root)
})

test("asynchronous Windows registration is repaired without replacing a different checkout", async (t) => {
  const f = fixture(t)
  assert.equal(
    f.run({
      Notification: {
        isSupported: () => true,
      },
    }),
    "created",
  )
  const original = f.shell.readShortcutLink(f.link)
  fs.writeFileSync(f.link, JSON.stringify({ ...original, args: "" }))
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.deepEqual(f.shell.readShortcutLink(f.link), original)
  const other = { ...original, args: "\"another checkout\"" }
  fs.writeFileSync(f.link, JSON.stringify(other))
  assert.equal(f.run(), "conflict")
  assert.deepEqual(f.shell.readShortcutLink(f.link), other)
})

test("a user-deleted shortcut is not recreated on later launches", (t) => {
  const f = fixture(t)
  assert.equal(f.run(), "created")
  fs.unlinkSync(f.link)
  assert.equal(f.run(), "removed")
  assert.equal(f.run(), "removed")
  assert.equal(fs.existsSync(f.link), false)
  assert.equal(f.writes.length, 1)
})

test("another installation, another checkout and unreadable files are left untouched", (t) => {
  const f = fixture(t)
  fs.mkdirSync(f.programs, { recursive: true })
  const base = {
    target: f.execPath,
    args: `"${f.root}"`,
    appUserModelId: "site.pojing.desktop.dev",
    toastActivatorClsid: "{F91EC0D4-9C64-420E-BA75-3821B04C9542}",
  }
  for (const other of [
    { ...base, appUserModelId: "site.pojing.desktop" },
    { ...base, toastActivatorClsid: "{00000000-0000-0000-0000-000000000000}" },
    {
      ...base,
      target: path.join(f.root, "other.exe"),
    },
    { ...base, args: "\"elsewhere\"" },
  ]) {
    const original = JSON.stringify(other)
    fs.writeFileSync(f.link, original)
    assert.equal(f.run(), "conflict")
    assert.equal(fs.readFileSync(f.link, "utf8"), original)
  }
  fs.writeFileSync(f.link, "other file")
  assert.equal(f.run(), "failed")
  assert.equal(fs.readFileSync(f.link, "utf8"), "other file")
  assert.equal(f.writes.length, 0)
  assert.deepEqual(fs.readdirSync(f.userData), [])
})

test("a matching link read back with normalized GUID casing is left intact", (t) => {
  const f = fixture(t)
  assert.equal(f.run(), "created")
  const details = f.shell.readShortcutLink(f.link)
  details.toastActivatorClsid = details.toastActivatorClsid.toLowerCase().slice(1, -1)
  fs.writeFileSync(f.link, JSON.stringify(details))
  assert.equal(f.run(), "ready")
  assert.equal(f.writes.length, 1)
})

test("a concurrent shortcut wins without being overwritten or deleted", (t) => {
  const f = fixture(t)
  const write = f.shell.writeShortcutLink
  f.shell.writeShortcutLink = (...args) => {
    fs.writeFileSync(f.link, "concurrent")
    return write(...args)
  }
  assert.equal(f.run(), "conflict")
  assert.equal(fs.readFileSync(f.link, "utf8"), "concurrent")
  assert.deepEqual(fs.readdirSync(f.userData), [])
})

test("shell errors leave no partial menu entry or deletion marker and can be retried", (t) => {
  const f = fixture(t)
  for (const shell of [
    {
      ...f.shell,
      writeShortcutLink: () => false,
    },
    {
      ...f.shell,
      writeShortcutLink: () => {
        throw new Error("denied")
      },
    },
    {
      ...f.shell,
      readShortcutLink: () => ({ appUserModelId: "wrong" }),
    },
  ]) {
    assert.equal(f.run({ shell }), "failed")
    assert.equal(fs.existsSync(f.link), false)
    assert.deepEqual(fs.readdirSync(f.userData), [])
  }
  assert.equal(f.run(), "created")
})

test("the adapter is inert for release identity, packaged resources and a missing runtime", (t) => {
  const f = fixture(t)
  assert.equal(f.run({ appId: "site.pojing.desktop" }), "skipped")
  assert.equal(
    f.run({
      app: {
        ...f.app,
        getAppPath: () => path.join(f.root, "app.asar"),
      },
    }),
    "skipped",
  )
  assert.equal(
    f.run({
      execPath: path.join(f.root, "electron.exe"),
    }),
    "skipped",
  )
  fs.unlinkSync(f.execPath)
  assert.equal(f.run(), "failed")
  assert.equal(fs.existsSync(f.programs), false)
  assert.equal(f.writes.length, 0)
})
