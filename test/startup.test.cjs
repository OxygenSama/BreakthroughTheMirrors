"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const { createStartup } = require("../electron/startup.cjs")

const root = "D:\\开发 工作区\\破镜 & 测试\\desktop-client"
const execPath = `${root}\\node_modules\\electron\\dist\\BreakthroughTheMirrors.exe`
const devName = "BreakthroughTheMirrorsDev"
const installedName = "BreakthroughTheMirrors"
const devItem = {
  name: devName,
  scope: "user",
  path: execPath,
  args: [root],
  enabled: true,
}
const installedItem = {
  ...devItem,
  name: installedName,
  path: "D:\\Apps\\破镜\\App.exe",
  args: [],
}

// Simulate Electron filtering entries by executable and dropping switches.
// No registry read or write is needed, even on a Windows test host.
function fixture({ items = [], denied = false, ...options } = {}) {
  const queries = []
  const writes = []
  const probes = []
  const app = {
    getLoginItemSettings(command) {
      queries.push(command)
      return {
        openAtLogin: true,
        launchItems: items.filter(item => item.path.toLowerCase() === command.path.toLowerCase()),
      }
    },
    setLoginItemSettings(settings) {
      writes.push(settings)
      if (denied)
        return
      const index = items.findIndex(item => item.scope === "user" && item.name === settings.name)
      if (index >= 0)
        items.splice(index, 1)
      if (settings.openAtLogin) {
        items.push({
          scope: "user",
          name: settings.name,
          path: settings.path,
          enabled: settings.enabled,
          args: settings.args.filter(arg => arg !== "--autostart"),
        })
      }
    },
  }
  const startup = createStartup({
    app,
    installed: false,
    execPath,
    developmentRoot: root,
    ...options,
    isOccupied(name) {
      probes.push(name)
      return items.some(item => item.scope === "user" && item.name === name)
    },
  })
  return {
    startup,
    items,
    writes,
    queries,
    probes,
  }
}

test("a checkout starts disabled and changes only its named user item on an explicit toggle", () => {
  const f = fixture({
    items: [installedItem],
  })
  assert.deepEqual(f.queries, [])
  assert.equal(f.startup.read(), false)
  assert.equal(f.startup.set(false), false)
  assert.equal(f.startup.set("true"), null)
  assert.deepEqual(f.writes, [])
  assert.equal(f.startup.set(true), true)
  assert.equal(f.startup.set(true), true)
  assert.equal(f.startup.read(), true)
  assert.deepEqual(f.items, [installedItem, devItem])
  assert.equal(f.startup.set(false), false)
  assert.deepEqual(f.items, [installedItem])
  assert.deepEqual(f.probes, [devName])
  const command = {
    path: execPath,
    args: [root, "--autostart"],
  }
  for (const query of f.queries) assert.deepEqual(query, command)
  assert.deepEqual(
    f.writes,
    [true, false].map(openAtLogin => ({
      ...command,
      name: devName,
      openAtLogin,
      enabled: true,
    })),
  )
})

test("the project argument remains mandatory when Chromium omits switches", () => {
  for (const args of [
    [root],
    [
      root.toLowerCase(),
      "--autostart",
    ],
  ]) {
    const f = fixture({
      items: [
        {
          ...devItem,
          path: execPath.toLowerCase(),
          args,
        },
      ],
    })
    assert.equal(f.startup.read(), true)
    assert.deepEqual(f.writes, [])
  }
  for (const args of [
    [],
    ["--autostart"],
    [`${root}-other`],
    [root, "extra"],
    [root, "--other"],
  ]) {
    const f = fixture({
      items: [
        { ...devItem, args },
      ],
    })
    assert.equal(f.startup.read(), null)
    for (const enabled of [true, false]) assert.throws(() => f.startup.set(enabled), /占用/)
    assert.deepEqual(f.writes, [])
  }
})

test("foreign executables omitted by Electron remain protected in both directions", () => {
  for (const installed of [false, true]) {
    const name = installed ? installedName : devName
    const f = fixture({
      installed,
      developmentRoot: installed ? undefined : root,
      items: [
        { ...devItem, name, path: "D:\\Another Copy\\App.exe" },
      ],
    })
    assert.equal(f.startup.read(), false)
    assert.equal(f.startup.set(false), false)
    assert.throws(() => f.startup.set(true), /占用/)
    assert.deepEqual(f.probes, [name])
    assert.deepEqual(f.writes, [])
  }
})

test("Task Manager can disable a matching checkout and denied writes are detected", () => {
  const f = fixture({
    items: [
      { ...devItem, enabled: false },
      { ...devItem, scope: "machine" },
    ],
  })
  assert.equal(f.startup.read(), false)
  assert.deepEqual(f.writes, [])
  assert.equal(f.startup.set(true), true)
  assert.equal(f.writes.length, 1)
  assert.ok(f.items.some(entry => entry.scope === "machine"))
  const denied = fixture({ denied: true })
  assert.throws(() => denied.startup.set(true), /未能修改/)
  assert.equal(denied.startup.read(), false)
})

test("portable, ambiguous and invalid modes never inspect or change startup", () => {
  for (const options of [
    { installed: true, developmentRoot: root },
    ...[
      undefined,
      "",
      "checkout",
      "D:checkout",
      "\\checkout",
      "D:\\a\"b",
      "D:\\a\nb",
    ].map(
      developmentRoot => ({ developmentRoot }),
    ),
  ]) {
    const f = fixture(options)
    assert.equal(f.startup.read(), null)
    assert.equal(f.startup.set(true), null)
    assert.equal(f.startup.set(false), null)
    assert.deepEqual([f.queries, f.writes, f.probes], [[], [], []])
  }
})
