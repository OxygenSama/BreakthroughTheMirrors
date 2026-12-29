const assert = require("node:assert/strict")
const fs = require("node:fs")
const test = require("node:test")
const vm = require("node:vm")
const { createStartup } = require("../electron/startup.cjs")
const { desktopMode } = require("../lib/runtime.cjs")

const execPath = "D:\\Test App\\App\\BreakthroughTheMirrors.exe"
const command = {
  path: execPath,
  args: ["--autostart"],
}
const entry = {
  ...command,
  name: "BreakthroughTheMirrors",
  scope: "user",
  enabled: true,
}

test("a renamed Electron running source stays separate from the installed application", () => {
  const installed = desktopMode({
    isPackaged: true,
    getAppPath: () => "/resources/app.asar",
  })
  assert.deepEqual(installed, {
    packaged: true,
    appId: "site.pojing.desktop",
    directoryName: "破镜",
    port: 18963,
    speechFolder: "PojingSpeech",
  })
  for (const isPackaged of [false, true]) {
    const dev = desktopMode({
      isPackaged,
      getAppPath: () => "/project/desktop-client",
    })
    assert.equal(dev.packaged, false)
    assert.equal(dev.directoryName, "破镜-开发版")
    for (const key of ["appId", "port", "speechFolder"]) assert.notEqual(dev[key], installed[key])
  }
})

test("launching the checkout skips the installed update store and uses a separate session", () => {
  const path = require("node:path")
  const paths = {
    appData: path.resolve("profiles"),
  }
  let launch
  const app = {
    isPackaged: true,
    getAppPath: () => path.resolve("checkout"),
    setName(name) {
      assert.equal(name, "破镜 开发版")
    },
    setAppUserModelId() {},
    getPath: key => paths[key],
    setPath: (key, value) => {
      paths[key] = value
    },
    requestSingleInstanceLock: () => true,
  }
  const files = {
    "node:fs": {
      mkdirSync() {},
    },
    "node:path": path,
    "electron": { app },
    "../lib/runtime.cjs": { desktopMode },
    "../lib/update-store.cjs": {},
    "../lib/update-package.cjs": {},
    [path.resolve("checkout/electron/main.cjs")]: (args) => {
      launch = args
    },
  }
  const source = fs.readFileSync(require.resolve("../electron/entry.cjs"), "utf8")
  vm.runInNewContext(source, {
    __dirname: path.resolve("checkout/electron"),
    process: { platform: "win32", arch: "x64" },
    require: (id) => {
      assert.ok(Object.hasOwn(files, id), id)
      return files[id]
    },
  })
  assert.equal(paths.userData, path.join(paths.appData, "破镜-开发版"))
  assert.equal(paths.sessionData, paths.userData)
  assert.equal(launch.settingsDirectory, paths.userData)
  assert.equal(launch.updateStore, null)
  assert.equal(launch.boot, undefined)
})

test("both profiles select their own data and Chromium session before locking the process", () => {
  const path = require("node:path")
  const source = fs.readFileSync(require.resolve("../electron/entry.cjs"), "utf8")
  const appData = path.resolve("profiles")
  const sessions = new Set()
  const ids = new Set()
  const command = `--pojing-dev-restart=homework-${"a".repeat(32)}`
  for (const packaged of [false, true]) {
    const paths = { appData }
    const expected = path.join(appData, packaged ? "破镜" : "破镜-开发版")
    let quit = 0
    const app = {
      isPackaged: true,
      getAppPath: () => path.resolve(packaged ? "resources/app.asar" : "checkout"),
      setAppUserModelId: id => ids.add(id),
      setName: name => assert.equal(name, "破镜 开发版"),
      getPath: key => paths[key],
      setPath: (key, value) => {
        paths[key] = value
      },
      requestSingleInstanceLock(data) {
        assert.equal(paths.userData, expected)
        assert.equal(paths.sessionData, expected)
        assert.deepEqual(
          { ...data },
          packaged
            ? {}
            : {
                command,
                project: app.getAppPath(),
              },
        )
        sessions.add(paths.userData)
        return false
      },
      quit() {
        quit++
      },
    }
    const files = {
      "node:fs": {
        mkdirSync() {},
      },
      "node:path": path,
      "electron": { app },
      "../lib/runtime.cjs": { desktopMode },
      "../lib/update-store.cjs": {},
      "../lib/update-package.cjs": {},
    }
    vm.runInNewContext(source, {
      process: {
        platform: "win32",
        arch: "x64",
        argv: [command],
      },
      require: (id) => {
        assert.ok(Object.hasOwn(files, id), id)
        return files[id]
      },
    })
    assert.equal(quit, 1)
  }
  assert.equal(sessions.size, 2)
  assert.equal(ids.size, 2)
})

function fixture({ installed = true, items = [], occupied = false, denied = false } = {}) {
  const writes = []
  const queries = []
  const app = {
    getLoginItemSettings(options) {
      queries.push(options)
      return { openAtLogin: false, launchItems: items }
    },
    setLoginItemSettings(options) {
      writes.push(options)
      if (!denied) {
        items = options.openAtLogin
          ? [entry]
          : []
      }
    },
  }
  return {
    queries,
    writes,
    startup: createStartup({
      app,
      installed,
      execPath,
      isOccupied: () => occupied,
    }),
  }
}

test("reading startup state never creates or changes a login item", () => {
  const { startup, writes, queries } = fixture()
  assert.deepEqual(queries, [])
  assert.equal(startup.read(), false)
  assert.deepEqual(queries, [command])
  assert.deepEqual(writes, [])
})

test("portable or unconfigured builds never access login items even with a shared preference", () => {
  const { startup, writes, queries } = fixture({
    installed: false,
    items: [entry],
  })
  assert.equal(startup.read(), null)
  assert.equal(startup.set(true), null)
  assert.equal(startup.set(false), null)
  assert.deepEqual(queries, [])
  assert.deepEqual(writes, [])
})

test("an explicit toggle changes only the installed user item and verifies the result", () => {
  const { startup, writes } = fixture()
  assert.equal(startup.set(false), false)
  assert.equal(startup.set(true), true)
  assert.equal(startup.set(true), true)
  assert.equal(startup.set(false), false)
  assert.deepEqual(
    writes,
    [true, false].map(openAtLogin => ({
      ...command,
      name: entry.name,
      openAtLogin,
      enabled: true,
    })),
  )
  const denied = fixture({ denied: true })
  assert.throws(() => denied.startup.set(true), /未能修改/)
  assert.equal(denied.startup.read(), false)
})

test("Task Manager status wins over shared preferences and the default AppUserModelID", () => {
  const disabled = fixture({
    items: [
      { ...entry, args: [], enabled: false },
    ],
    occupied: true,
  })
  assert.equal(disabled.startup.read(), false)
  assert.deepEqual(disabled.writes, [])
  assert.equal(disabled.startup.set(true), true)
  const enabled = fixture({
    items: [
      {
        ...entry,
        path: execPath.toLowerCase(),
        args: [],
      },
    ],
  })
  assert.equal(enabled.startup.read(), true)
  assert.deepEqual(enabled.writes, [])
})

test("foreign, machine, legacy and conflicting entries are never overwritten", () => {
  const foreign = fixture({
    items: [
      { ...entry, scope: "machine" },
      { ...entry, name: "破镜" },
    ],
    occupied: true,
  })
  assert.equal(foreign.startup.read(), false)
  assert.equal(foreign.startup.set(false), false)
  assert.throws(() => foreign.startup.set(true), /占用/)
  assert.deepEqual(foreign.writes, [])
  for (const conflict of [
    { path: "D:\\Other\\App.exe" },
    {
      args: ["other"],
    },
  ]) {
    const { startup, writes } = fixture({
      items: [
        {
          ...entry,
          ...conflict,
        },
      ],
    })
    assert.equal(startup.read(), null)
    assert.throws(() => startup.set(false), /占用/)
    assert.deepEqual(writes, [])
  }
})
