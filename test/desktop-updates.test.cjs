const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { bindUpdates } = require("../electron/updates.cjs")
const { RELEASES_URL } = require("../lib/release-check.cjs")
const { describe } = require("../public/updates.js")

function setup(t, fetcher, options = {}) {
  const opened = []
  const events = []
  const handlers = new Map()
  const monitor = new EventEmitter()
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-setup-"))
  const origin = "http://127.0.0.1:12345"
  const mainFrame = { url: `${origin}/`, parent: null }
  const webContents = {
    mainFrame,
    isDestroyed: () => false,
    send: (...args) => events.push(args),
  }
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
  })
  const ipcMain = {
    handle: (name, fn) => handlers.set(name, fn),
    removeHandler: name => handlers.delete(name),
  }
  const event = { sender: webContents, senderFrame: mainFrame }
  const call = (name, ...args) => handlers.get(`updates-${name}`)(event, ...args)
  const { legacyFile, preferences, ...config } = options
  if (legacyFile)
    fs.writeFileSync(path.join(directory, "release-token.enc"), legacyFile)
  if (preferences)
    fs.writeFileSync(path.join(directory, "updates.json"), JSON.stringify(preferences))
  const controller = bindUpdates({
    ipcMain,
    powerMonitor: monitor,
    shell: {
      openExternal: url => opened.push(url),
    },
    window,
    origin,
    directory,
    currentVersion: "1.0.0",
    fetcher,
    startupDelayMs: 60000,
    ...config,
  })
  controller.start()
  t.after(() => {
    controller.stop()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  return {
    call,
    handlers,
    controller,
    mainFrame,
    event,
    directory,
    monitor,
    opened,
    events,
    window,
  }
}

test("manual checks work with scheduling disabled and only open the fixed release on a user action", async (t) => {
  let hits = 0
  const { call, opened, events, controller, monitor, handlers } = setup(t, async (url, options) => {
    assert.equal(options.headers.Authorization, undefined)
    assert.equal(options.credentials, "omit")
    hits++
    return Response.json([
      {
        tag_name: "v1.0.1",
        draft: false,
        prerelease: false,
        published_at: "2026-01-02T01:02:03Z",
        html_url: "https://wrong.example/",
      },
    ])
  })
  assert.equal(call("status").enabled, true)
  assert.equal(call("enable", false).enabled, false)
  monitor.emit("resume")
  assert.equal(hits, 0)
  const next = await call("check")
  assert.equal(next.available.version, "1.0.1")
  assert.equal(next.enabled, false)
  assert.equal(next.nextCheckAt, 0)
  assert.equal(events.filter(item => item[2]).length, 1)
  assert.deepEqual(opened, [])
  await call("open", "https://wrong.example/")
  assert.deepEqual(opened, [`${RELEASES_URL}/tag/v1.0.1`])
  controller.stop()
  assert.equal(monitor.listenerCount("resume"), 0)
  assert.equal(handlers.size, 0)
})
test("returning to the window keeps a service retry deadline and releases focus observers on stop", async (t) => {
  let requests = 0
  const { call, controller, monitor, window } = setup(t, async () => {
    requests++
    return new Response(null, {
      status: 503,
      headers: { "retry-after": "7200" },
    })
  })
  assert.equal(window.listenerCount("focus"), 1)
  const before = Date.now()
  const blocked = await call("check")
  assert.equal(blocked.error, "network")
  assert(blocked.retryAt >= before + 7200000)
  for (let i = 0; i < 20; i++) {
    window.emit("focus")
    monitor.emit("resume")
    await call("check")
  }
  assert.equal(requests, 1)
  assert.equal(call("status").nextCheckAt, blocked.retryAt)
  controller.stop()
  assert.equal(window.listenerCount("focus"), 0)
  assert.equal(monitor.listenerCount("resume"), 0)
})

test("window identity, top frame, and exact origin gate the updater even for read access", (t) => {
  const { handlers, event, mainFrame } = setup(t, () => assert.fail("network"))
  for (const fn of handlers.values()) {
    assert.throws(() => fn({ ...event, sender: {} }), /无权/)
    assert.throws(
      () =>
        fn({
          ...event,
          senderFrame: { ...mainFrame },
        }),
      /无权/,
    )
    mainFrame.url = "https://example.org/"
    assert.throws(() => fn(event), /无权/)
    mainFrame.url = "http://127.0.0.1:12345/"
  }
})
function preload(call) {
  const bridge = {}
  const source = fs.readFileSync(path.join(__dirname, "../electron/preload.cjs"), "utf8")
  require("node:vm").runInNewContext(source, {
    require: (name) => {
      assert.equal(name, "electron")
      return {
        contextBridge: {
          exposeInMainWorld: (_, value) => Object.assign(bridge, value),
        },
        ipcRenderer: {
          sendSync: () => null,
          invoke: (name, arg) => call(name.slice("updates-".length), arg),
        },
      }
    },
  })
  return bridge
}
test("the public updater exposes no credential IPC and a missing release feed can be opened as a fallback", async (t) => {
  const { call, opened, handlers } = setup(t, async () => new Response(null, { status: 404 }))
  assert.deepEqual([
    ...handlers.keys(),
  ].sort(), [
    "updates-auto-install",
    "updates-check",
    "updates-enable",
    "updates-install",
    "updates-offered",
    "updates-open",
    "updates-restart",
    "updates-status",
  ])
  const bridge = preload(call)
  assert.equal("setUpdateAccess" in bridge, false)
  assert.equal(typeof bridge.checkUpdates, "function")
  assert.equal(bridge.enableAutoInstall(false).autoInstall, false)
  assert.equal(bridge.enableUpdates(false).enabled, false)
  assert.equal(bridge.enableUpdates(true).autoInstall, false)
  const denied = await call("check")
  assert.equal(denied.error, "access")
  assert.equal("hasToken" in denied, false)
  assert.deepEqual(opened, [])
  await call("open")
  assert.deepEqual(opened, [RELEASES_URL])
})
test("errors and old cached releases are distinguishable and a disabled switch does not promise a retry", () => {
  const state = {
    enabled: true,
    checking: false,
    lastCheckedAt: Date.now(),
    nextCheckAt: Date.now() + 1800000,
  }
  const normal = describe(state)
  const denied = describe({ ...state, error: "access" })
  assert.match(normal.status, /暂无新的正式版/)
  assert.match(denied.status, /暂时无法读取发布信息/)
  assert.doesNotMatch(denied.status + denied.detail, /私库|授权|令牌/)
  assert.match(describe({ ...state, error: "network" }).detail, /重试/)
  assert.doesNotMatch(
    describe({
      ...state,
      error: "network",
      enabled: false,
      nextCheckAt: 0,
    }).detail,
    /重试/,
  )
  const cached = describe({
    ...state,
    error: "timeout",
    available: { version: "1.2.3" },
  })
  assert.match(cached.status, /1\.2\.3/)
  assert.match(cached.detail, /超时/)
})

function published(version) {
  return Response.json([
    {
      tag_name: `v${version}`,
      draft: false,
      prerelease: false,
      published_at: "2026-01-02T01:02:03Z",
    },
  ])
}
const stable = () => published("1.1.0")
function installation(options = {}) {
  let ready = ""
  return {
    updateStore: {
      failed: () => "",
      install(version, file, progress) {
        assert.equal(file.toString(), "package")
        progress()
        ready = version
      },
      ready: () => ready,
    },
    download: async ({ onProgress }) => {
      onProgress({ done: 4, total: 7 })
      onProgress({ done: 7, total: 7 })
      return Buffer.from("package")
    },
    ...options,
  }
}

test("download and stage without an external action, restart only on explicit request", async (t) => {
  let restarts = 0
  const api = installation({
    restart: async (verify) => {
      assert(verify())
      restarts++
      return { error: "" }
    },
  })
  const { call, events, opened } = setup(t, stable, api)
  assert.equal((await call("restart")).error, "unavailable")
  const state = await call("check")
  assert.equal(state.installation.phase, "ready")
  assert.equal(state.installation.version, "1.1.0")
  assert.equal(state.checking, false)
  assert.equal(restarts, 0)
  assert.deepEqual(opened, [])
  assert.deepEqual(
    [
      ...new Set(events.map(event => event[1].installation.phase)),
    ],
    [
      "idle",
      "downloading",
      "verifying",
      "installing",
      "ready",
    ],
  )
  assert(events.some(event => event[1].installation.done === 7))
  await call("check")
  assert.equal(events.filter(e => e[1].installation.phase === "installing").length, 1)
  assert.equal((await call("restart", "untrusted-path")).error, "")
  assert.equal(restarts, 1)
  api.updateStore.ready = () => ""
  assert.equal((await call("restart")).error, "unavailable")
  assert.equal(call("status").installation.error, "integrity")
  assert.equal(restarts, 1)
})

test("manual check with automatic updates off waits for installation intent", async (t) => {
  const api = installation()
  const { call } = setup(t, stable, api)
  call("enable", false)
  const available = await call("check")
  assert.equal(available.installation.phase, "idle")
  assert.equal(available.available.version, "1.1.0")
  assert.equal(api.updateStore.ready(), "")
  const applied = await call("install", { version: "9.9.9" })
  assert.equal(applied.installation.version, "1.1.0")
  assert.equal(applied.installation.phase, "ready")
  assert.equal(applied.enabled, false)
  assert.equal(applied.nextCheckAt, 0)
})

test("check-only mode announces a release once, without downloading until an explicit install", async (t) => {
  const api = installation()
  const { call, events, directory } = setup(t, stable, api)
  assert.equal(call("auto-install", "false").autoInstall, true)
  assert.equal(call("auto-install", false).enabled, true)
  const state = await call("check")
  assert.equal(state.autoInstall, false)
  assert.equal(state.available.version, "1.1.0")
  assert.equal(state.installation.phase, "idle")
  assert.equal(api.updateStore.ready(), "")
  assert(state.nextCheckAt > Date.now() + 23 * 60 * 60000)
  await call("check")
  assert.equal(events.filter(e => e[2]).length, 1)
  call("enable", false)
  assert.equal(call("auto-install", true).autoInstall, false)
  const preferences = JSON.parse(fs.readFileSync(path.join(directory, "updates.json"), "utf8"))
  assert.equal(preferences.enabled, false)
  assert.equal(preferences.autoInstall, false)
  assert.equal(call("enable", true).autoInstall, false)
  assert.equal((await call("install")).installation.phase, "ready")
  assert.equal(call("enable", false).installation.phase, "ready")
  assert.equal(api.updateStore.ready(), "1.1.0")
})

test("a click from a stale renderer cannot install the version discovered before IPC delivery", async (t) => {
  let version = "1.1.0"
  let requests = 0
  const api = installation()
  const { call } = setup(t, () => {
    requests++
    return published(version)
  }, api)
  const bridge = preload(call)
  bridge.enableAutoInstall(false)
  const previous = await bridge.checkUpdates()
  version = "1.2.0"
  await call("check")
  const stale = await bridge.installUpdate(previous.available.version)
  assert.equal(stale.available.version, version)
  assert.equal(stale.installation.phase, "idle")
  assert.equal(api.updateStore.ready(), "")
  assert.equal(requests, 2)
  bridge.confirmUpdateOffer(previous.available.version)
  assert.equal(bridge.updateStatus().pendingOffer, true)
  bridge.confirmUpdateOffer(version)
  assert(!bridge.updateStatus().pendingOffer)
  assert.equal((await bridge.installUpdate(version)).installation.phase, "ready")
  assert.equal(api.updateStore.ready(), version)
  assert.equal(requests, 3)
})

test("a newer offer survives a staged version and late renderer startup until actually displayed", async (t) => {
  let version = "1.1.0"
  const feed = () => published(version)
  const first = setup(t, feed, installation())
  const initial = preload(first.call)
  initial.enableAutoInstall(false)
  await initial.checkUpdates()
  initial.confirmUpdateOffer(version)
  await initial.installUpdate(version)
  initial.enableUpdates(false)
  version = "1.2.0"
  const waiting = await initial.checkUpdates()
  assert.equal(waiting.installation.phase, "ready")
  assert.equal(waiting.installation.version, "1.1.0")
  assert.match(describe(waiting).detail, /1\.2\.0/)
  const read = ({ directory }) => JSON.parse(fs.readFileSync(path.join(directory, "updates.json"), "utf8"))
  const preferences = read(first)
  assert.equal(preferences.notifiedVersion, "1.1.0")
  assert.equal(preferences.available.version, version)
  assert(!("pendingOffer" in preferences))
  first.controller.stop()

  const next = setup(t, feed, installation({ currentVersion: "1.1.0", preferences }))
  const bridge = preload(next.call)
  const restored = bridge.updateStatus()
  assert.equal(restored.enabled, false)
  assert.equal(restored.nextCheckAt, 0)
  const pending = bridge.enableUpdates(true)
  assert.equal(pending.installation.phase, "idle")
  assert.equal(pending.pendingOffer, true)
  assert.equal(pending.available.version, version)
  bridge.confirmUpdateOffer(version)
  assert.equal(read(next).notifiedVersion, version)
  assert.equal(bridge.updateStatus().nextCheckAt, pending.nextCheckAt)
  await bridge.checkUpdates()
  assert(!bridge.updateStatus().pendingOffer)
  assert(!next.events.some(([, , notify]) => notify))
})

test("locked update settings keep the user's opt-out intact until the next manual check can read them", async (t) => {
  const read = fs.readFileSync
  const preferences = { enabled: false, autoInstall: false }
  let requests = 0
  const lock = t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (path.basename(name) === "updates.json")
      throw Object.assign(new Error("in use"), { code: "EBUSY" })
    return read(name, ...args)
  })
  const { call, directory, monitor } = setup(t, () => {
    requests++
    return stable()
  }, {
    ...installation(),
    preferences,
    startupDelayMs: 0,
  })
  monitor.emit("resume")
  assert.equal(call("status").enabled, false)
  assert.equal((await call("check")).error, "update-settings")
  assert.equal(requests, 0)
  lock.mock.restore()
  assert.deepEqual(JSON.parse(read(path.join(directory, "updates.json"))), preferences)
  const next = await call("check")
  assert.equal(requests, 1)
  assert.equal(next.enabled, false)
  assert.equal(next.autoInstall, false)
  assert.equal(next.installation.phase, "idle")
})

test("an installed package in temporary use is neither declared invalid nor downloaded twice", async (t) => {
  let downloads = 0
  const api = installation({
    download: async () => {
      downloads++
      return Buffer.from("package")
    },
    restart: async () => ({ error: "" }),
  })
  const { call } = setup(t, stable, api)
  assert.equal((await call("check")).installation.phase, "ready")
  const lock = t.mock.method(api.updateStore, "ready", () => null)
  assert.equal((await call("restart")).error, "file-busy")
  const waiting = await call("check")
  assert.equal(waiting.installation.phase, "ready")
  assert.match(describe(waiting).detail, /稍后重试/)
  lock.mock.restore()
  assert.equal((await call("restart")).error, "")
  assert.equal(downloads, 1)
})

test("the installer error and retry action survive a clean relaunch", async (t) => {
  const api = installation()
  api.updateStore.install = () => {
    throw Object.assign(new Error("in use"), { code: "storage" })
  }
  const first = setup(t, stable, api)
  const result = await first.call("check")
  assert.equal(result.installation.phase, "failed")
  first.controller.stop()
  const preferences = JSON.parse(fs.readFileSync(path.join(first.directory, "updates.json"), "utf8"))
  const { call } = setup(t, stable, {
    ...installation(),
    preferences,
  })
  const restored = call("status")
  assert.equal(restored.installation.phase, "failed")
  assert.match(describe(restored).detail, /更新文件/)
  assert.equal((await call("install", "1.1.0")).installation.phase, "ready")
})

test("a rejected preference write returns a single safe error and preserves both switches", (t) => {
  let alerts = 0
  const { call, directory } = setup(t, stable, {
    onSaveError: () => alerts++,
  })
  const before = call("status")
  fs.mkdirSync(path.join(directory, "updates.json.tmp"))
  assert.throws(() => call("auto-install", false), /^Error: 无法保存更新设置$/)
  assert.throws(() => call("enable", false), /^Error: 无法保存更新设置$/)
  assert.equal(alerts, 0)
  assert.deepEqual(call("status"), before)
})

for (const setting of ["enable", "auto-install"]) {
  test(`disable ${setting} mid-download cancels and a late completion cannot install`, async (t) => {
    const started = Promise.withResolvers()
    const late = Promise.withResolvers()
    const api = installation({
      download: async ({ signal }) => {
        started.resolve(signal)
        return late.promise
      },
    })
    const { call } = setup(t, stable, api)
    const checking = call("check")
    const signal = await started.promise
    assert.equal(call("status").installation.phase, "downloading")
    const stopped = call(setting, false)
    assert(signal.aborted)
    assert(!stopped.checking)
    assert.equal(stopped.enabled, setting === "auto-install")
    assert.equal(stopped.autoInstall, setting === "enable")
    assert.equal(stopped.nextCheckAt > 0, setting === "auto-install")
    assert.equal(stopped.available.version, "1.1.0")
    assert.match(describe(stopped).status, /发现新版/)
    late.resolve(Buffer.from("package"))
    await checking
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(call("status").installation.phase, "idle")
    assert.equal(api.updateStore.ready(), "")
  })
}

test("unsupported or missing package uses manual release page without executing downloads", async (t) => {
  for (const missing of [true, false]) {
    const api = installation(
      missing
        ? {
            download: async () => null,
          }
        : {},
    )
    api.updateStore.install = () => {
      throw Object.assign(new Error("runtime mismatch"), { code: "runtime" })
    }
    const { call, opened } = setup(t, stable, api)
    const state = await call("check")
    assert.equal(state.installation.phase, "manual")
    assert.equal(state.installation.error, missing ? "" : "runtime")
    assert.deepEqual(opened, [])
    assert.equal(state.error, "")
    await call("open", "https://untrusted.example/")
    assert.deepEqual(opened, [`${RELEASES_URL}/tag/v1.1.0`])
  }
})

test("an asset failure schedules a retry while retaining the verified public release", async (t) => {
  let shouldFail = true
  const api = installation({
    download: async (options) => {
      assert.equal("token" in options, false)
      if (shouldFail)
        throw Object.assign(new Error("hidden"), { code: "signature" })
      return Buffer.from("package")
    },
  })
  const { call, events, directory } = setup(t, stable, api)
  const failed = await call("check")
  assert.equal(failed.available.version, "1.1.0")
  assert.equal(failed.installation.phase, "failed")
  assert.equal(failed.error, "signature")
  assert(failed.nextCheckAt > Date.now() + 14 * 60000)
  shouldFail = false
  assert.equal((await call("install")).installation.phase, "ready")
  const exposed
    = JSON.stringify(events) + fs.readFileSync(path.join(directory, "updates.json"), "utf8")
  assert(!exposed.includes("hidden"))
})

for (const manual of [false, true]) {
  test(`public checks and downloads ignore old credentials, manual=${manual}`, async (t) => {
    const legacyFile = "encrypted-placeholder"
    const operations = []
    const requests = []
    const downloads = []
    const api = installation({
      legacyFile,
      vault: new Proxy(
        {},
        {
          get(_, key) {
            operations.push(key)
            throw new Error("unreadable credential")
          },
        },
      ),
      download: async (options) => {
        downloads.push(options)
        return Buffer.from("package")
      },
    })
    const { call, directory, events } = setup(
      t,
      (_url, options) => {
        requests.push(options)
        return stable()
      },
      api,
    )
    if (manual)
      call("enable", false)
    const response = await call("check")
    assert.equal(response.error, "")
    if (manual) {
      assert.equal(response.installation.phase, "idle")
      await call("install")
    }
    assert.equal(call("status").installation.phase, "ready")
    assert.deepEqual(operations, [])
    assert.equal(requests.length, manual ? 2 : 1)
    for (const request of requests) {
      assert.equal(request.credentials, "omit")
      assert(!new Headers(request.headers).has("authorization"))
      assert(!new Headers(request.headers).has("cookie"))
    }
    assert.equal(downloads.length, 1)
    assert.equal("token" in downloads[0], false)
    assert.equal(fs.readFileSync(path.join(directory, "release-token.enc"), "utf8"), legacyFile)
    const exposed
      = JSON.stringify(events) + fs.readFileSync(path.join(directory, "updates.json"), "utf8")
    assert(!exposed.includes(legacyFile))
    assert(events.every(event => !("hasToken" in event[1])))
  })
}

test("a failed trial stays blocked until explicit retry", async (t) => {
  const api = installation()
  api.updateStore.failed = () => "1.1.0"
  const { call } = setup(t, stable, api)
  assert.equal(call("status").installation.phase, "rollback")
  assert.equal((await call("check")).installation.phase, "rollback")
  assert.equal(api.updateStore.ready(), "")
  assert.equal((await call("install")).installation.phase, "ready")
})

test("retrying a failed trial requires approval of a newer release even with no cached feed", async (t) => {
  const failed = "1.1.0"
  const newer = "1.2.0"
  const api = installation()
  api.updateStore.failed = () => failed
  const { call } = setup(t, () => published(newer), api)
  const bridge = preload(call)
  const initial = bridge.updateStatus()
  assert.equal(initial.available, null)
  assert.equal(initial.installation.phase, "rollback")
  const replacement = await bridge.installUpdate(initial.installation.version)
  assert.equal(replacement.available.version, newer)
  assert.equal(replacement.installation.phase, "idle")
  assert.equal(replacement.pendingOffer, true)
  assert.equal(api.updateStore.ready(), "")
  assert.equal((await bridge.installUpdate(newer)).installation.version, newer)
  assert.equal(api.updateStore.ready(), newer)
})

test("withdrawn release clears the retry action but cannot re-enable a failed automatic install", async (t) => {
  let published = false
  const api = installation()
  api.updateStore.failed = () => "1.1.0"
  const { call } = setup(t, () => (published
    ? stable()
    : Response.json([])), api)
  assert.equal(call("status").installation.phase, "rollback")
  assert.equal((await call("install")).installation.phase, "idle")
  assert.equal(call("status").available, null)
  published = true
  assert.equal((await call("check")).installation.phase, "rollback")
  assert.equal(api.updateStore.ready(), "")
})

test("a GitHub outage still offers and installs a release through both mirrors, then checks GitHub first again", async (t) => {
  const { createHash } = require("node:crypto")
  const { downloadUpdate, updateAssetName } = require("../lib/release-asset.cjs")
  const { API_URL } = require("../lib/release-check.cjs")
  const name = updateAssetName("1.1.0")
  const file = Buffer.from("package")
  const feed = `${API_URL}?per_page=30&page=1`
  const metadata = "https://gh-proxy.com/"
  const files = `https://ghproxy.net/${RELEASES_URL}`
  const assetUrl = `${files}/download/v1.1.0/${name}`
  const calls = []
  let offline = true
  async function fetcher(url, options) {
    calls.push([options.method, url])
    assert.equal(options.credentials, "omit")
    assert.equal(options.redirect, "manual")
    assert(!Object.keys(options.headers).some(h => /cookie|authorization/i.test(h)))
    if (url === feed) {
      if (offline)
        throw new TypeError("disconnected")
      return stable()
    }
    if (url === metadata + feed)
      return stable()
    if (url === `${metadata + API_URL}/tags/v1.1.0`) {
      const [row] = await stable().json()
      return Response.json({
        ...row,
        assets: [
          {
            id: 332,
            name,
            state: "uploaded",
            size: file.length,
            digest: `sha256:${createHash("sha256").update(file).digest("hex")}`,
          },
        ],
      })
    }
    if (url === `${files}/latest/download/${name}`) {
      return new Response(null, {
        status: 302,
        headers: { location: new URL(assetUrl).pathname },
      })
    }
    if (url === assetUrl)
      return new Response(file)
    throw new Error("unexpected request")
  }
  const api = installation({
    download: options => downloadUpdate({ ...options, fetcher }),
  })
  const { call, events, opened, directory } = setup(t, fetcher, api)
  call("auto-install", false)
  const offer = await call("check")
  assert.equal(offer.available?.version, "1.1.0")
  assert.equal(offer.installation.phase, "idle")
  assert.deepEqual(calls, [
    ["GET", feed],
    ["GET", metadata + feed],
  ])
  await call("open")
  assert.deepEqual(opened, [`${RELEASES_URL}/tag/v1.1.0`])
  const installed = await call("install")
  assert.equal(installed.error, "")
  assert.equal(installed.installation.phase, "ready")
  assert.equal(api.updateStore.ready(), "1.1.0")
  assert.deepEqual(calls.slice(2), [
    ["GET", feed],
    ["GET", metadata + feed],
    ["GET", `${metadata + API_URL}/tags/v1.1.0`],
    ["HEAD", `${files}/latest/download/${name}`],
    ["GET", assetUrl],
  ])
  const visible
    = JSON.stringify(events) + fs.readFileSync(path.join(directory, "updates.json"), "utf8")
  assert.doesNotMatch(visible, /viaMirror|gh-proxy|ghproxy/)
  offline = false
  await call("check")
  assert.deepEqual(calls.slice(7), [
    ["GET", feed],
  ])
})

test("a stale mirror preserves the last official offer and a fresh official check can withdraw it", async (t) => {
  let round = 0
  const { call, events } = setup(
    t,
    async (url) => {
      if (url.startsWith("https://gh-proxy.com/")) {
        return Response.json([
          {
            tag_name: "v1.0.1",
            draft: false,
            prerelease: false,
            published_at: "2026-01-01T00:00:00Z",
          },
        ])
      }
      round++
      if (round === 1)
        return stable()
      if (round === 2)
        throw new TypeError("disconnected")
      return Response.json([])
    },
    installation(),
  )
  call("auto-install", false)
  await call("check")
  const stale = await call("install")
  assert.equal(stale.error, "incomplete")
  assert.equal(stale.available.version, "1.1.0")
  assert.equal(stale.installation.phase, "idle")
  assert(!events.some(([, state]) => state.installation?.phase === "downloading"))
  const withdrawn = await call("check")
  assert.equal(withdrawn.available, null)
  assert.equal(withdrawn.error, "")
})
