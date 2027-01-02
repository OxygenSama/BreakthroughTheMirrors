"use strict"

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const { describe } = require("../public/updates.js")

const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8")
const script = fs.readFileSync(path.join(__dirname, "../public/updates.js"), "utf8")
const version = "0.2.230"
function snapshot(phase, extra = {}) {
  return {
    enabled: true,
    checking: false,
    available: { version },
    installation: {
      phase,
      version,
      done: 0,
      total: 0,
      error: "",
    },
    ...extra,
  }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

// Supply only UI elements present in the shipped page. No desktop bridge or network is used.
async function fixture(initial = snapshot("idle"), overrides = {}) {
  const elements = new Map()
  const calls = []
  const messages = []
  const reports = []
  const timers = new Map()
  const flags = {
    busy: false,
    hidden: false,
    editing: false,
    focused: true,
    otherDialog: false,
    popover: false,
  }
  let change
  let timerId = 0
  function get(id) {
    if (!elements.has(id)) {
      assert(html.includes(`id="${id}"`), `missing element ${id}`)
      const node = new EventTarget()
      Object.assign(node, {
        id,
        open: false,
        textContent: "",
        elements: [],
        removeAttribute(name) {
          delete this[name]
        },
      })
      elements.set(id, node)
    }
    return elements.get(id)
  }
  const document = {
    getElementById: get,
    get hidden() {
      return flags.hidden
    },
    hasFocus: () => flags.focused,
    activeElement: {
      matches: () => flags.editing,
    },
    querySelector: selector =>
      selector.startsWith("dialog")
        ? flags.otherDialog
        : flags.popover,
  }
  const desktop = {
    updateStatus: async () => initial,
    onUpdateChange: (fn) => {
      change = fn
    },
    checkUpdates: async () => {
      calls.push("check")
      return initial
    },
    installUpdate: async () => {
      calls.push("install")
      return snapshot("ready")
    },
    restartForUpdate: async () => {
      calls.push("restart")
      return { error: "" }
    },
    openRelease: async () => {
      calls.push("release")
    },
    enableUpdates: async enabled => ({ ...initial, enabled }),
    enableAutoInstall: async autoInstall => ({ ...initial, autoInstall }),
    ...overrides,
  }
  const context = {
    document,
    pojingDesktop: {
      reportError: (...args) => reports.push(args),
    },
    pojingMotion: {
      attachOutsideDismiss: (element, fn) => {
        element.outside = fn
      },
    },
    setTimeout: (fn) => {
      timers.set(++timerId, fn)
      return timerId
    },
    clearTimeout: id => timers.delete(id),
  }
  vm.runInNewContext(script, context)
  context.pojingUpdates.bind({
    desktop,
    toast: message => messages.push(message),
    canPromptUpdate: () => !flags.busy,
    hasUnsavedConnection: () => !!flags.unsaved,
    showAnimated: (selector) => {
      calls.push(selector)
      get(selector.slice(1)).open = true
    },
    dismissAnimated: (selector) => {
      const node = get(selector.slice(1))
      const finish = () => {
        node.open = false
        node.dispatchEvent(new Event("close"))
      }
      if (flags.exit)
        return flags.exit.then(finish)
      finish()
    },
  })
  await settle()
  return {
    get,
    document,
    desktop,
    flags,
    change,
    calls,
    messages,
    reports,
    timers,
    ready: get("update-ready-dialog"),
    tick() {
      for (const [id, fn] of [...timers]) {
        timers.delete(id)
        fn()
      }
    },
  }
}

test("new check failures notify once per incident, excluding saved errors and cancellation", async () => {
  const f = await fixture(snapshot("idle", { error: "network" }))
  f.change(snapshot("idle", { error: "network" }))
  f.change(snapshot("idle", { checking: true, error: "network" }))
  f.change(snapshot("idle", { enabled: false, error: "network" }))
  f.change(snapshot("idle", { error: "aborted" }))
  f.change(snapshot("idle", { checking: true, error: "network" }))
  assert.deepEqual(f.reports, [])
  f.change(snapshot("idle", { error: "network" }))
  f.change(snapshot("idle", { error: "timeout" }))
  f.change(snapshot("idle", { checking: true, error: "timeout" }))
  f.change(snapshot("idle"))
  f.change(snapshot("idle", { error: "private response text" }))
  assert.deepEqual(f.reports, [
    ["update-check", true],
    ["update-check", false],
    ["update-check", true],
  ])
})

test("a failed download and its final check snapshot share one installation error", async () => {
  const f = await fixture(snapshot("rollback"))
  f.change(snapshot("rollback"))
  assert.deepEqual(f.reports, [])
  const failure = { phase: "failed", version, error: "signature" }
  f.change(snapshot("downloading", { checking: true }))
  f.change(snapshot("failed", { checking: true, installation: failure }))
  f.change(snapshot("failed", { installation: failure, error: "signature" }))
  f.change(snapshot("failed", { installation: failure, error: "signature" }))
  assert.deepEqual(f.reports, [
    ["update-install", true],
  ])
  f.change(snapshot("ready"))
  f.change(snapshot("rollback"))
  f.change(snapshot("rollback"))
  assert.deepEqual(f.reports, [
    ["update-install", true],
    ["update-install", false],
    ["update-install", true],
  ])
})

test("desktop bridge failures use fixed error codes and successful retries resolve them", async () => {
  const fail = async () => {
    throw new Error("sensitive detail")
  }
  const f = await fixture(snapshot("idle"), { checkUpdates: fail, installUpdate: fail })
  await f.get("check-updates").onclick()
  f.desktop.checkUpdates = async () => snapshot("idle")
  await f.get("check-updates").onclick()
  await f.get("update-action").onclick()
  f.desktop.installUpdate = async () => snapshot("ready")
  await f.get("update-action").onclick()
  assert.deepEqual(f.reports, [
    ["update-check", true],
    ["update-check", false],
    ["update-install", true],
    ["update-install", false],
  ])
})

test("update bridge cancellations and errors superseded by a completed update stay quiet", async () => {
  const abort = async () => {
    throw Object.assign(new Error("cancelled"), { name: "AbortError" })
  }
  const f = await fixture(snapshot("idle"), { checkUpdates: abort, installUpdate: abort })
  await f.get("check-updates").onclick()
  await f.get("update-action").onclick()
  const pending = Promise.withResolvers()
  f.desktop.checkUpdates = () => pending.promise
  const task = f.get("check-updates").onclick()
  f.change(snapshot("ready"))
  pending.reject(new Error("stale"))
  await task
  assert.deepEqual(f.reports, [])
})

test("failed restart or settings IPC notifies but an occupied application does not", async () => {
  const fail = async () => {
    throw new Error("private details")
  }
  const f = await fixture(snapshot("ready"), {
    enableUpdates: fail,
    restartForUpdate: async () => ({ error: "busy" }),
  })
  const settings = f.get("automatic-updates")
  settings.checked = false
  await settings.onchange()
  f.desktop.enableUpdates = async enabled => snapshot("ready", { enabled })
  settings.checked = false
  await settings.onchange()
  await f.get("update-action").onclick()
  assert.deepEqual(f.reports, [
    ["update-check", true],
    ["update-check", false],
  ])
  f.desktop.restartForUpdate = fail
  await f.get("update-action").onclick()
  assert.deepEqual(f.reports.at(-1), ["update-install", true])
})

test("phase labels and progress outrank a concurrent check and suppress premature announcements", async () => {
  const f = await fixture()
  assert.equal(f.get("auto-install-row").hidden, false)
  assert.equal(f.get("auto-install-updates").checked, true)
  const progress = f.get("update-progress")
  for (const [phase, label] of [
    ["downloading", /正在下载.*25%/],
    ["verifying", /正在验证/],
    ["installing", /正在安装/],
  ]) {
    const state = snapshot(phase, { checking: true })
    Object.assign(state.installation, { done: 5, total: 20 })
    f.change(state, true)
    assert.match(f.get("update-status").textContent, label)
    assert.equal(progress.hidden, false)
    assert.equal(progress.value, phase === "downloading"
      ? 25
      : undefined)
    assert(
      f.get("check-updates").disabled
      && f.get("update-action").hidden
      && f.get("view-release").hidden,
    )
    f.tick()
  }
  assert.deepEqual(f.messages, [])
  assert.deepEqual(f.calls, [])
})

test("manual checks on a check-only client show failures, retry time and public releases", async () => {
  const initial = snapshot("idle", { installation: null })
  const f = await fixture(initial, {
    installUpdate: undefined,
    restartForUpdate: undefined,
    checkUpdates: async () => ({
      ...initial,
      error: "network",
      available: null,
      nextCheckAt: Date.now() + 60000,
    }),
  })
  assert.equal(f.get("auto-install-row").hidden, true)
  assert.equal(f.get("view-release").hidden, false)
  await f.get("view-release").onclick()
  assert.deepEqual(f.calls, ["release"])
  const check = f.get("check-updates")
  await check.onclick()
  assert.deepEqual(f.messages, ["暂时无法连接更新服务"])
  assert.equal(f.get("update-time").hidden, false)
  assert.match(f.get("update-time").textContent, /重试/)
  assert.equal(f.get("view-release").hidden, false)
  assert.equal(f.get("view-release").textContent, "查看发布页")
  assert.equal(f.get("update-action").hidden, true)
  f.desktop.checkUpdates = async () => initial
  await check.onclick()
  assert.equal(f.messages.at(-1), `发现新版 ${version}`)
  assert.equal(f.get("view-release").hidden, false)
})

test("repeated checks with no newer release update settings without a toast", async () => {
  for (const installation of [
    null,
    { phase: "idle" },
  ]) {
    const initial = snapshot("idle", { installation, available: null })
    const f = await fixture(initial, {
      checkUpdates: async () => ({
        ...initial,
        lastCheckedAt: Date.now(),
      }),
    })
    const check = f.get("check-updates")
    for (let i = 0; i < 3; i++) {
      await check.onclick()
      assert.equal(check.disabled, false)
    }
    assert.equal(f.get("update-status").textContent, "暂无新的正式版")
    assert.match(f.get("update-time").textContent, /上次检查/)
    assert.deepEqual(f.messages, [])
  }
})

test("a late check-only client waits for visibility and acknowledges a notice once", async () => {
  const initial = snapshot("idle", { installation: null, pendingOffer: true })
  const shown = []
  const f = await fixture(initial, {
    confirmUpdateOffer: async selected => shown.push(selected),
  })
  f.flags.hidden = true
  f.tick()
  assert.deepEqual(f.messages, [])
  assert.deepEqual(shown, [])
  f.flags.hidden = false
  f.tick()
  f.change(initial)
  f.tick()
  assert.deepEqual(f.messages, [`发现新版 ${version}，可在「关于破镜」查看`])
  assert.deepEqual(shown, [version])
  assert(!f.get("update-offer-dialog").open)
})

test("a manual failure while a restart is pending keeps the action and explains the retry", async () => {
  const request = Promise.withResolvers()
  const initial = snapshot("ready")
  const f = await fixture(initial, {
    checkUpdates: () => request.promise,
  })
  f.tick()
  f.get("update-later").onclick()
  const result = f.get("check-updates").onclick()
  f.change({ ...initial, checking: true })
  assert.match(f.get("update-time").textContent, /正在检查/)
  const failed = { ...initial, error: "network", nextCheckAt: Date.now() + 900000 }
  f.change(failed)
  request.resolve(failed)
  await result
  f.tick()
  assert.match(f.get("update-status").textContent, /已安装/)
  assert.match(f.get("update-time").textContent, /重启.*暂时无法连接更新服务.*重试/)
  assert.equal(f.get("update-action").textContent, "立即重启")
  assert(!f.get("update-action").disabled && !f.ready.open)
  assert.deepEqual(f.messages, ["暂时无法连接更新服务"])
  f.desktop.checkUpdates = async () => initial
  await f.get("check-updates").onclick()
  assert.equal(f.get("update-time").textContent, "重启破镜后生效")
  assert.equal(f.messages.length, 1)
})

test("a queued offer is acknowledged only after a visible prompt and installs the displayed version", async () => {
  const choices = []
  const initial = snapshot("idle", { autoInstall: false, pendingOffer: true })
  const f = await fixture(initial, {
    confirmUpdateOffer: async selected => choices.push(["shown", selected]),
    installUpdate: async (selected) => {
      choices.push(["install", selected])
      return snapshot("idle", {
        available: { version: "0.2.231" },
        pendingOffer: true,
      })
    },
  })
  f.flags.hidden = true
  f.tick()
  await setSwitch(f, "automatic-updates", false)
  f.flags.hidden = false
  f.tick()
  assert.deepEqual(choices, [])
  await setSwitch(f, "automatic-updates", true)
  f.tick()
  f.tick()
  assert.deepEqual(choices, [
    ["shown", version],
  ])
  await f.get("update-offer-install").onclick()
  assert(!f.get("update-offer-dialog").open)
  f.tick()
  assert.deepEqual(choices, [
    ["shown", version],
    ["install", version],
    ["shown", "0.2.231"],
  ])
  assert.equal(f.get("update-offer-version").textContent, "0.2.231")
  f.get("update-offer-later").onclick()
  f.change(snapshot("idle", {
    available: { version: "0.2.231" },
    pendingOffer: true,
  }))
  f.tick()
  assert(!f.get("update-offer-dialog").open)
})

test("a public preview with no newer stable release explains its state without asking for sign-in", async () => {
  const f = await fixture(snapshot("idle", { available: null }))
  assert.equal(f.get("update-status").textContent, "尚未检查更新")
  assert.equal(f.get("update-time").hidden, true)
  f.change(
    snapshot("idle", {
      available: null,
      lastCheckedAt: Date.now(),
    }),
  )
  assert.equal(f.get("update-status").textContent, "暂无新的正式版")
  assert.match(f.get("update-time").textContent, /上次检查/)
  assert.equal(f.get("update-action").hidden, true)
  assert.equal(f.get("view-release").hidden, true)
  for (const error of [
    "access",
    "network",
    "rate-limit",
    "timeout",
  ]) {
    f.change(snapshot("idle", { available: null, error }))
    assert.equal(f.get("view-release").hidden, false)
    assert.doesNotMatch(f.get("update-status").textContent, /授权|令牌|私库|登录/)
  }
})

test("the first check and connection failures describe the update service across both sources", () => {
  const checking = describe(snapshot("idle", { checking: true, available: null }))
  assert.equal(checking.detail, "正在连接更新服务")
  const messages = {
    "network": "暂时无法连接更新服务",
    "timeout": "连接更新服务超时",
    "rate-limit": "更新请求过于频繁",
    "access": "暂时无法读取发布信息",
  }
  for (const [error, message] of Object.entries(messages)) {
    const failed = describe(snapshot("idle", { error, available: null }))
    assert.equal(failed.status, message)
  }
})

test("download errors cover both sources without attributing a failed mirror to GitHub", () => {
  for (const error of [
    "network",
    "timeout",
    "rate-limit",
    "access",
  ]) {
    const failed = describe(snapshot("failed", { error }))
    assert.match(failed.detail, /更新/)
    assert.doesNotMatch(failed.detail, /GitHub|ghproxy/)
  }
})

test("manual checking while disabled offers a separate install action, and incompatible releases stay manual", async () => {
  const f = await fixture(snapshot("idle", { enabled: false }))
  await f.get("check-updates").onclick()
  assert.deepEqual(f.calls, ["check"])
  assert.equal(f.get("automatic-updates").checked, false)
  const action = f.get("update-action")
  assert.equal(action.textContent, "安装更新")
  await action.onclick()
  assert.deepEqual(f.calls, ["check", "install"])
  assert.equal(action.textContent, "立即重启")
  f.change(
    snapshot("manual", {
      installation: { phase: "manual", version, error: "runtime" },
    }),
  )
  f.tick()
  assert.equal(f.ready.open, false)
  assert(action.hidden)
  assert.equal(f.get("view-release").hidden, false)
  assert.match(f.get("update-time").textContent, /运行环境/)
})

test("manual and automatic update restarts warn before discarding unsaved model connection changes", async () => {
  const f = await fixture(snapshot("ready"))
  f.flags.unsaved = true
  f.tick()
  assert(f.ready.open)
  assert.match(f.get("update-ready-body").textContent, /API 设置尚未保存/)
  assert.equal(f.get("update-restart").textContent, "仍然重启")
  f.get("update-later").onclick()
  await f.get("update-action").onclick()
  assert(f.ready.open)
  assert(!f.calls.includes("restart"))
  f.flags.unsaved = false
  f.tick()
  assert.equal(f.get("update-restart").textContent, "立即重启")
  assert(!f.get("update-ready-body").textContent.includes("API"))
  f.flags.unsaved = true
  await f.get("update-restart").onclick()
  assert(!f.calls.includes("restart"))
  await f.get("update-restart").onclick()
  assert.equal(f.calls.filter(action => action === "restart").length, 1)
})

test("queued prompts wait through other dialogs, editing, background windows and active jobs without losing readiness", async () => {
  const f = await fixture()
  f.change(snapshot("ready"), false)
  for (const key of [
    "otherDialog",
    "busy",
    "hidden",
    "editing",
    "popover",
    "focused",
  ]) {
    f.flags[key] = key !== "focused"
    f.tick()
    assert.equal(f.ready.open, false, key)
    f.flags[key] = key === "focused"
  }
  f.tick()
  assert.equal(f.ready.open, true)
  assert.equal(f.get("update-ready-version").textContent, version)
  f.change(snapshot("ready"), true)
  f.tick()
  assert.deepEqual(f.calls, ["#update-ready-dialog"])
  assert.deepEqual(f.messages, [])
  f.get("update-later").onclick()
  f.change(snapshot("ready"), false)
  f.tick()
  assert.equal(f.ready.open, false)
  assert.equal(f.timers.size, 0)
  const action = f.get("update-action")
  assert(!action.hidden && !action.disabled)
  await Promise.all([
    action.onclick(),
    action.onclick(),
  ])
  assert.deepEqual(f.calls, ["#update-ready-dialog", "restart"])
})

test("a task starting during a prompt gets priority and escape or outside click defers only that version", async () => {
  const f = await fixture(snapshot("ready"))
  f.tick()
  assert(f.ready.open)
  f.flags.busy = true
  f.tick()
  assert(!f.ready.open)
  f.flags.busy = false
  f.tick()
  assert(f.ready.open)
  const cancel = new Event("cancel", { cancelable: true })
  f.ready.dispatchEvent(cancel)
  assert(cancel.defaultPrevented && !f.ready.open)
  f.change(snapshot("ready"))
  f.tick()
  assert(!f.ready.open)
  const next = snapshot("ready")
  next.installation.version = "0.2.231"
  f.change(next)
  f.tick()
  assert(f.ready.open)
  f.ready.outside()
  assert(!f.ready.open)
  assert(!f.calls.includes("restart"))
})

test("a busy task at click time blocks restart and backend errors leave a retryable settings action", async () => {
  for (const reason of [
    "local",
    "busy",
    "failed",
    "unavailable",
  ]) {
    let attempts = 0
    const f = await fixture(snapshot("ready"), {
      restartForUpdate: async () => {
        attempts++
        return { error: reason }
      },
    })
    f.tick()
    f.flags.busy = reason === "local"
    await f.get("update-restart").onclick()
    assert.equal(attempts, reason === "local"
      ? 0
      : 1)
    assert(!f.ready.open)
    assert.equal(f.get("update-action").disabled, false)
    assert.match(
      f.messages.at(-1),
      reason === "failed"
        ? /无法重启/
        : reason === "unavailable"
          ? /尚未就绪/
          : /任务尚未结束/,
    )
  }
})

test("a previous rollback remains retryable without repeating the notification on every launch", async () => {
  const previous = snapshot("rollback")
  previous.installation.announced = true
  const f = await fixture(previous)
  f.change(previous)
  assert.equal(f.messages.length, 0)
  assert.match(f.get("update-status").textContent, /恢复/)
  assert.equal(f.get("update-action").textContent, "重试安装")
})

test("rollback is announced once and failure diagnostics stay within the fixed message set", async () => {
  const f = await fixture(snapshot("rollback", { available: null }))
  f.change(snapshot("rollback", { available: null }))
  assert.equal(f.messages.length, 1)
  assert.match(f.messages[0], /已恢复/)
  assert.equal(f.get("update-action").textContent, "重试安装")
  for (const [error, expected] of [
    ["storage", /磁盘/],
    ["integrity", /校验/],
    ["signature", /签名/],
    ["untrusted-data", /稍后重试/],
    ["constructor", /稍后重试/],
  ]) {
    const state = snapshot("failed", {
      installation: { phase: "failed", version, error },
    })
    assert.match(describe(state).detail, expected)
    f.change(state)
    assert.equal(f.get("update-action").textContent, "重试安装")
  }
  await f.get("update-action").onclick()
  assert.deepEqual(f.calls, ["install"])
})

test("a late check result cannot overwrite a newer ready event", async () => {
  const pending = Promise.withResolvers()
  const f = await fixture(snapshot("idle"), {
    checkUpdates: () => pending.promise,
  })
  const checking = f.get("check-updates").onclick()
  f.change(snapshot("ready"))
  pending.resolve(snapshot("idle"))
  await checking
  f.tick()
  assert(f.ready.open)
  assert.equal(f.get("update-action").textContent, "立即重启")
})

test("an install failure explains storage or download limits without reporting an authorization failure", async () => {
  const failed = snapshot("failed", {
    error: "storage",
    installation: { phase: "failed", version, error: "storage" },
  })
  const f = await fixture(snapshot("idle"), {
    installUpdate: async () => failed,
  })
  await f.get("update-action").onclick()
  assert.match(f.messages.at(-1), /磁盘/)
  assert.doesNotMatch(f.messages.at(-1), /授权/)
  f.change(
    snapshot("failed", {
      installation: { phase: "failed", version, error: "rate-limit" },
      retryAt: Date.now() + 60000,
    }),
  )
  assert.match(f.get("update-time").textContent, /后重试/)
})

async function setSwitch(f, id, value) {
  const input = f.get(id)
  assert(!input.disabled, `${id} should be interactive`)
  input.checked = value
  await input.onchange()
}

function focusControl(f, id, ownerId = "settings") {
  const control = f.get(id)
  const owner = f.get(ownerId)
  const { document } = f
  document.body = {
    matches: () => false,
  }
  document.activeElement = control
  owner.contains = target => target === control
  owner.matches = () => !!owner.hidden || !!owner.closing || (ownerId !== "settings" && !owner.open)
  control.matches = selector => selector.includes(":disabled") && control.disabled
  control.checkVisibility = () => !control.hidden
  control.focus = (options) => {
    assert.equal(options.preventScroll, true)
    document.activeElement = control
  }
  let disabled = control.disabled
  Object.defineProperty(control, "disabled", {
    get: () => disabled,
    set(value) {
      disabled = value
      if (value && document.activeElement === control)
        document.activeElement = document.body
    },
  })
  return control
}

test("after checking or saving, keyboard focus returns to the initiating control", async () => {
  for (const id of [
    "automatic-updates",
    "auto-install-updates",
    "check-updates",
    "update-offer-check",
    "update-ready-check",
  ]) {
    const ready = id === "update-ready-check"
    const offer = id === "update-offer-check"
    const initial = snapshot(ready ? "ready" : "idle", {
      autoInstall: !offer,
      available: offer
        ? { version }
        : null,
    })
    const f = await fixture(initial)
    if (offer)
      f.change(initial, true)
    f.tick()
    const owner = ready || offer
      ? id.replace(/check$/, "dialog")
      : "settings"
    const control = focusControl(f, id, owner)
    const pending = id === "check-updates"
      ? control.onclick()
      : setSwitch(f, id, false)
    assert.equal(f.document.activeElement, f.document.body, id)
    await pending
    assert.equal(f.document.activeElement, control, id)
    if (id === "automatic-updates") {
      f.desktop.enableUpdates = async () => {
        throw new Error("storage")
      }
      await setSwitch(f, id, true)
      assert(!control.checked && !control.disabled)
      assert.equal(f.document.activeElement, control)
    }
  }
})

test("a delayed check respects other focus, hidden pages, open dialogs and inactive windows", async () => {
  for (const reason of [
    "moved",
    "page",
    "dialog",
    "background",
    "hidden",
    "disabled",
  ]) {
    const pending = Promise.withResolvers()
    const initial = snapshot("idle", { available: null })
    const f = await fixture(initial, {
      checkUpdates: () => pending.promise,
    })
    const check = focusControl(f, "check-updates")
    const task = check.onclick()
    if (reason === "moved")
      f.document.activeElement = f.get("automatic-updates")
    f.get("settings").hidden = reason === "page"
    f.flags.otherDialog = reason === "dialog"
    f.flags.focused = reason !== "background"
    check.hidden = reason === "hidden"
    const expected = f.document.activeElement
    pending.resolve({ ...initial, checking: reason === "disabled" })
    await task
    assert.equal(f.document.activeElement, expected, reason)
  }
})

test("turning checks off keeps manual checks live, and restores either automatic installation preference", async () => {
  for (const remembered of [false, true]) {
    const f = await fixture(snapshot("idle", { autoInstall: remembered, available: null }))
    const auto = f.get("auto-install-updates")
    assert(!auto.disabled)
    assert.equal(auto.checked, remembered)
    await setSwitch(f, "automatic-updates", false)
    assert(auto.disabled && !auto.checked)
    assert(!f.get("check-updates").disabled)
    assert(!f.get("update-ready-check").checked && !f.get("update-offer-check").checked)
    await setSwitch(f, "automatic-updates", true)
    assert(!auto.disabled)
    assert.equal(auto.checked, remembered)
    await setSwitch(f, "auto-install-updates", !remembered)
    assert.equal(auto.checked, !remembered)
    assert(f.get("automatic-updates").checked)
    assert.deepEqual(f.messages, [])
  }
})

test("Update prompts share the actual preference and only notify after Later, Escape or outside dismissal", async () => {
  for (const mode of ["offer", "ready"]) {
    for (const exit of ["later", "escape", "outside"]) {
      const initial = snapshot(mode === "ready"
        ? "ready"
        : "idle", {
        autoInstall: mode === "ready",
      })
      const f = await fixture(initial)
      const dialog = f.get(`update-${mode}-dialog`)
      const id = `update-${mode}-check`
      if (mode === "offer")
        f.change(initial, true)
      f.tick()
      assert(dialog.open && f.get(id).checked)
      await setSwitch(f, id, false)
      assert(dialog.open)
      assert(f.get("auto-install-updates").disabled && !f.get("automatic-updates").checked)
      assert.deepEqual(f.messages, [])
      if (exit === "later") {
        f.get(mode === "ready"
          ? "update-later"
          : "update-offer-later").onclick()
      }
      else if (exit === "outside") {
        dialog.outside()
      }
      else {
        dialog.dispatchEvent(new Event("cancel", { cancelable: true }))
      }
      assert(!dialog.open)
      assert.deepEqual(f.messages, ["已关闭自动检查更新，可在设置里手动更新"])
      f.tick()
      assert(!dialog.open)
      assert(!f.calls.includes("install") && !f.calls.includes("restart"))
    }
  }
})

test("an option change reversed before closing or rejected by storage does not announce disabled checks", async () => {
  for (const failed of [true, false]) {
    const f = await fixture(
      snapshot("ready"),
      failed
        ? {
            enableUpdates: async () => {
              throw new Error("storage")
            },
          }
        : {},
    )
    f.tick()
    await setSwitch(f, "update-ready-check", false)
    if (!failed)
      await setSwitch(f, "update-ready-check", true)
    assert(f.get("update-ready-check").checked)
    assert(f.get("automatic-updates").checked)
    f.ready.outside()
    assert.deepEqual(f.messages, failed
      ? ["无法保存更新设置"]
      : [])
  }
})

test("closing while a preference is being stored waits for the result and notifies exactly once", async () => {
  const pending = Promise.withResolvers()
  const f = await fixture(snapshot("ready"), {
    enableUpdates: () => pending.promise,
  })
  f.tick()
  const input = focusControl(f, "update-ready-check", "update-ready-dialog")
  const saving = setSwitch(f, input.id, false)
  f.ready.outside()
  assert(f.ready.open)
  f.ready.dispatchEvent(new Event("cancel", { cancelable: true }))
  assert.deepEqual(f.messages, [])
  const next = snapshot("ready", { enabled: false })
  f.change(next)
  pending.resolve(next)
  await saving
  assert(!f.ready.open)
  assert.equal(f.document.activeElement, f.document.body)
  assert.equal(f.messages.length, 1)
  assert(!f.get("automatic-updates").checked)
})

test("discovery without installation queues one offer and explicit install can still lead to a restart prompt", async () => {
  const initial = snapshot("idle", { autoInstall: false })
  const f = await fixture(initial)
  f.tick()
  assert.equal(f.calls.length, 0)
  f.flags.busy = true
  f.change(initial, true)
  f.tick()
  assert(!f.get("update-offer-dialog").open)
  f.flags.busy = false
  f.tick()
  assert(f.get("update-offer-dialog").open)
  await f.get("update-offer-install").onclick()
  assert(!f.get("update-offer-dialog").open)
  f.tick()
  assert(f.ready.open)
  assert.deepEqual(f.calls, ["#update-offer-dialog", "install", "#update-ready-dialog"])
})

test("a manual check with automatic checks off can offer installation without silently enabling checks", async () => {
  const initial = snapshot("idle", { enabled: false, autoInstall: true })
  const f = await fixture(initial)
  await f.get("check-updates").onclick()
  f.tick()
  assert(f.get("update-offer-dialog").open)
  assert(!f.get("update-offer-check").checked)
  f.get("update-offer-later").onclick()
  assert(!f.get("automatic-updates").checked)
  assert(!f.get("update-action").hidden)
  assert.deepEqual(f.messages, [])
})
test("a task cannot lose a pending opt-out notification or reopen a dismissed offer", async () => {
  const original = snapshot("idle", { autoInstall: false })
  const pending = Promise.withResolvers()
  const f = await fixture(original, {
    enableUpdates: () => pending.promise,
  })
  f.change(original, true)
  f.tick()
  const dialog = f.get("update-offer-dialog")
  assert(dialog.open)
  const saving = setSwitch(f, "update-offer-check", false)
  f.flags.busy = true
  f.tick()
  pending.resolve({ ...original, enabled: false })
  await saving
  f.tick()
  assert(!dialog.open)
  assert.deepEqual(f.messages, ["已关闭自动检查更新，可在设置里手动更新"])
  f.flags.busy = false
  f.tick()
  assert(!dialog.open)
  assert.equal(f.timers.size, 0)
})
test("a successful restart after disabling automatic checks dismisses the dialog and alerts once", async () => {
  const f = await fixture(snapshot("ready"))
  f.tick()
  await setSwitch(f, "update-ready-check", false)
  await f.get("update-restart").onclick()
  assert(!f.ready.open)
  assert.deepEqual(f.messages, ["已关闭自动检查更新，可在设置里手动更新"])
  assert.equal(f.calls.at(-1), "restart")
})
test("installing or retrying from settings targets only the displayed version", async () => {
  const next = snapshot("idle", {
    available: { version: "0.2.231" },
  })
  for (const initial of [
    snapshot("idle"),
    snapshot("rollback", { available: null }),
    snapshot("rollback", { available: next.available }),
  ]) {
    const f = await fixture(initial, {
      installUpdate: async (selected) => {
        assert.equal(selected, version)
        return next
      },
    })
    await f.get("update-action").onclick()
    f.tick()
    assert(f.get("update-offer-dialog").open)
    assert.equal(f.get("update-offer-version").textContent, next.available.version)
    assert.deepEqual(f.calls, ["#update-offer-dialog"])
  }
})

test("explicit installation begins and announces once while the acrylic exit and download are still pending", async () => {
  const initial = snapshot("idle", { autoInstall: false })
  const exit = Promise.withResolvers()
  const download = Promise.withResolvers()
  const f = await fixture(initial)
  f.change(initial, true)
  f.tick()
  const offer = f.get("update-offer-dialog")
  const button = f.get("update-offer-install")
  assert(offer.open)
  f.flags.exit = exit.promise
  let attempts = 0
  f.desktop.installUpdate = () => {
    attempts++
    return download.promise
  }
  const task = button.onclick()
  assert.equal(attempts, 1)
  assert.deepEqual(f.messages, ["将开始自动安装"])
  assert(button.disabled && f.get("update-action").disabled && f.get("check-updates").disabled)
  await button.onclick()
  await f.get("update-action").onclick()
  assert.equal(attempts, 1)
  exit.resolve(true)
  await settle()
  assert(!offer.open)
  f.change(snapshot("downloading", { checking: true }))
  f.tick()
  assert.deepEqual(f.messages, ["将开始自动安装"])
  assert(!f.ready.open)
  download.resolve(snapshot("ready"))
  f.change(snapshot("ready"))
  await task
  f.tick()
  assert(f.ready.open)
  assert.deepEqual(f.messages, ["将开始自动安装"])
})

test("choosing this install and switching future checks off gives a single notification and preserves the preference", async () => {
  const initial = snapshot("idle", { autoInstall: false })
  const f = await fixture(initial, {
    installUpdate: async () => snapshot("ready", { enabled: false, autoInstall: false }),
  })
  f.change(initial, true)
  f.tick()
  await setSwitch(f, "update-offer-check", false)
  await f.get("update-offer-install").onclick()
  assert(!f.get("update-offer-dialog").open)
  assert(!f.get("automatic-updates").checked && f.get("auto-install-updates").disabled)
  assert.equal(f.messages.length, 1)
  assert.match(f.messages[0], /^将开始自动安装.*已关闭自动检查更新.*可在设置里手动更新/)
  f.tick()
  assert(f.ready.open && !f.get("update-ready-check").checked)
  assert(!f.get("update-ready-check").disabled)
})

test("a retry superseded by another release asks for a fresh decision before promising an install", async () => {
  const f = await fixture(snapshot("failed"), {
    installUpdate: async () => snapshot("idle", {
      available: { version: "1.2.0" },
    }),
  })
  await f.get("update-action").onclick()
  f.tick()
  assert(!f.messages.some(message => message.includes("将开始自动安装")))
  assert.match(f.messages.at(-1), /1\.2\.0.*重新确认/)
  assert(f.get("update-offer-dialog").open)
})

test("a delayed settings install announces immediately, reports a later failure and can be retried", async () => {
  const pending = Promise.withResolvers()
  const f = await fixture(snapshot("idle", { enabled: false }), {
    installUpdate: () => pending.promise,
  })
  const action = f.get("update-action")
  const task = action.onclick()
  assert.deepEqual(f.messages, ["将开始自动安装"])
  assert(action.disabled)
  await action.onclick()
  pending.reject(new Error("network"))
  await task
  assert.deepEqual(f.messages, ["将开始自动安装", "暂时无法安装更新"])
  assert(!action.disabled && !action.hidden)
  f.desktop.installUpdate = async () =>
    snapshot("manual", {
      installation: { phase: "manual", version, error: "runtime" },
    })
  await action.onclick()
  assert.match(f.messages.at(-1), /运行环境/)
  assert(!f.get("view-release").hidden)
})

test("dismissed, busy, outdated and rate-limited offers never announce an installation", async () => {
  for (const reason of [
    "dismissed",
    "busy",
    "outdated",
    "rate-limit",
  ]) {
    const initial = snapshot("idle", { autoInstall: false })
    const f = await fixture(initial)
    f.change(initial, true)
    f.tick()
    if (reason === "dismissed") {
      const exit = Promise.withResolvers()
      f.flags.exit = exit.promise
      f.get("update-offer-later").onclick()
      exit.resolve(true)
    }
    else if (reason === "busy") {
      f.flags.busy = true
    }
    else if (reason === "outdated") {
      f.change(
        snapshot("idle", {
          available: { version: "1.0.1" },
        }),
        true,
      )
    }
    else {
      f.change(snapshot("idle", { retryAt: Date.now() + 60000 }))
    }
    await f.get("update-offer-install").onclick()
    assert(!f.calls.includes("install"), reason)
    assert(!f.messages.some(m => m.includes("将开始自动安装")), reason)
    if (reason === "busy")
      assert.match(f.messages.at(-1), /任务尚未结束/)
    if (reason === "rate-limit")
      assert.match(f.messages.at(-1), /后重试安装/)
  }
})
