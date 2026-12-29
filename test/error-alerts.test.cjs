"use strict"

const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { createDesktopAlerts, homeworkFailure } = require("../electron/error-alerts.cjs")
const { createErrorNotifications } = require("../electron/error-notifications.cjs")

const origin = "http://127.0.0.1:18964"
const owner = "PRIVATE_ACCOUNT"
function job(extra = {}) {
  return {
    owner,
    status: "error",
    failureStage: "prepare",
    item: { id: "42:PRIVATE_ID", title: "PRIVATE_TITLE", courseName: "PRIVATE_COURSE" },
    message: "PRIVATE_MESSAGE",
    error: "PRIVATE_EXCEPTION",
    ...extra,
  }
}

function fixture(options = {}) {
  const sent = []
  const clears = []
  const alerts = createDesktopAlerts({
    transport: {
      show(alert) {
        sent.push(alert)
        return true
      },
      clear() {
        clears.push(true)
      },
    },
    ...options,
  })
  const frame = { url: `${origin}/`, parent: null }
  const window = {
    webContents: { mainFrame: frame },
    isDestroyed: () => false,
  }
  const event = { sender: window.webContents, senderFrame: frame }
  const ipc = new EventEmitter()
  alerts.bind(ipc, window, origin)
  const emit = (source, ...args) => ipc.emit("desktop-error-state", source, ...args)
  const send = (...args) => emit(event, ...args)
  return {
    ...alerts,
    sent,
    clears,
    frame,
    window,
    event,
    emit,
    send,
  }
}

test("all desktop error categories have a local title and body in each build", () => {
  const codes = [
    "homework-list",
    "homework-history",
    "homework-read",
    "homework-start",
    "homework-receipt",
    "homework-restricted",
    "homework-generate",
    "homework-save",
    "homework-submit",
    "homework-uncertain",
    "homework-review",
    "classroom-list",
    "courses",
    "checkin",
    "checkin-receipt",
    "checkin-scan",
    "classroom",
    "slides",
    "answer",
    "answer-submit",
    "contribution",
    "search",
    "chat",
    "chat-history",
    "connection",
    "login",
    "session",
    "official",
    "speech",
    "update-check",
    "update-install",
    "settings",
    "startup",
    "notice",
    "notices",
    "application",
    "operation",
  ]
  for (const development of [false, true]) {
    const f = fixture({ development })
    for (const code of codes) f.send(code, true, "PRIVATE_ID")
    assert.deepEqual(
      f.sent.map(alert => alert.kind),
      codes,
    )
    for (const { title, body } of f.sent) {
      assert.match(title, development ? /^破镜开发版 · .+/ : /^破镜 · .+/)
      assert.ok(body.trim())
      assert.doesNotMatch(title + body, /PRIVATE|undefined|null/)
    }
  }
})

test("job failures distinguish review, start, receipt, reading, generation, saving and submission", () => {
  const cases = [
    [
      { status: "submitted", reviewError: "PRIVATE_EXCEPTION" },
      "homework-review",
    ],
    [
      { failureStage: "start", officialAction: "start" },
      "homework-start",
    ],
    [
      { startRequestSent: true, appStarted: false, officialAction: "start" },
      "homework-receipt",
    ],
    [
      { status: "platform", officialAction: "only" },
      "homework-restricted",
    ],
    [
      { failureStage: "read" },
      "homework-read",
    ],
    [
      { failureStage: "prepare", startRequestSent: true, appStarted: true },
      "homework-generate",
    ],
    [
      { failureStage: "save" },
      "homework-save",
    ],
    [
      { failureStage: "submit" },
      "homework-submit",
    ],
    [
      { status: "platform", submissionIssue: "deadline" },
      "homework-submit",
    ],
    [
      { status: "platform", submissionIssue: "uncertain", failureStage: "submit" },
      "homework-uncertain",
    ],
    [
      { failureStage: "prepare", deploymentFailed: true },
      "speech",
    ],
    [
      { failureStage: "start", deploymentFailed: true },
      "speech",
    ],
  ]
  for (const [properties, expected] of cases) {
    assert.equal(homeworkFailure(job(properties)), expected, JSON.stringify(properties))
  }
  for (const status of [
    "checking",
    "queued",
    "preparing",
    "saving",
    "waiting",
    "cancelled",
    "submitted",
    "ready",
  ]) {
    assert.equal(homeworkFailure(job({ status })), null, status)
  }
})

test("polling and retries stay quiet until recovery, with separate incidents per assignment and stage", () => {
  const f = fixture()
  f.setOwner(owner)
  const first = job()
  const second = job({
    item: { id: "43:PRIVATE_ID" },
  })
  f.observeJob(first)
  for (const status of [
    "error",
    "checking",
    "queued",
    "preparing",
    "answering",
    "error",
  ]) {
    f.observeJob({
      ...first,
      status,
      updatedAt: 1234,
      message: "changed diagnostic",
    })
  }
  f.observeJob(second)
  f.observeJob({ ...first, failureStage: "save" })
  assert.deepEqual(
    f.sent.map(a => a.kind),
    ["homework-generate", "homework-generate", "homework-save"],
  )
  f.observeJob({ ...first, status: "saved" })
  f.observeJob(second)
  f.observeJob(first)
  assert.equal(f.sent.length, 4)
  assert.notEqual(f.sent[0].id, f.sent[3].id)
  assert.doesNotMatch(JSON.stringify(f.sent), /PRIVATE|changed diagnostic/)
})

test("speech failures shared by multiple jobs and the deployment dialog rearm together", () => {
  const f = fixture()
  f.setOwner(owner)
  f.observeJob(job({ deploymentFailed: true }))
  f.observeJob(
    job({
      item: { id: "another" },
      deploymentFailed: true,
    }),
  )
  f.send("speech", true)
  assert.deepEqual(
    f.sent.map(a => a.kind),
    ["speech"],
  )
  f.send("speech", false)
  f.send("speech", true)
  assert.equal(f.sent.length, 2)
})

test("terminal and recovered job states rearm only the matching job alerts", () => {
  for (const status of [
    "active",
    "ready",
    "saved",
    "waiting",
    "submitted",
    "external",
    "cancelled",
  ]) {
    const f = fixture()
    f.setOwner(owner)
    f.observeJob(job())
    f.observeJob(job({ status }))
    f.observeJob(job())
    assert.equal(f.sent.length, 2, status)
  }
  const f = fixture()
  f.setOwner(owner)
  const review = job({ status: "submitted", reviewError: "PRIVATE_EXCEPTION" })
  f.observeJob(review)
  f.observeJob(review)
  f.observeJob(job({ status: "submitted" }))
  f.observeJob(review)
  assert.deepEqual(
    f.sent.map(a => a.kind),
    ["homework-review", "homework-review"],
  )
})

test("switching or signing out clears native alerts, ignores late responses and allows a new incident", () => {
  const f = fixture()
  f.observeJob(job())
  f.setOwner(owner)
  f.observeJob(job({ item: null }))
  f.observeJob(job({ owner: "PRIVATE_OTHER" }))
  assert.equal(f.sent.length, 0)
  f.observeJob(job())
  f.setOwner(owner)
  f.observeJob(job())
  assert.equal(f.clears.length, 0)
  f.setOwner("PRIVATE_OTHER")
  f.observeJob(job())
  assert.equal(f.sent.length, 1)
  f.observeJob(job({ owner: "PRIVATE_OTHER" }))
  assert.notEqual(f.sent[0].owner, f.sent[1].owner)
  f.setOwner(null)
  f.observeJob(job({ owner: "PRIVATE_OTHER" }))
  assert.equal(f.clears.length, 2)
  assert.equal(f.sent.length, 2)
  assert.doesNotMatch(JSON.stringify(f.sent), /PRIVATE/)
})

test("untrusted windows, frames, origins and destroyed web contents cannot send or clear an alert", () => {
  const f = fixture()
  f.emit({ ...f.event, sender: {} }, "chat", true)
  f.emit({ ...f.event, senderFrame: null }, "chat", true)
  f.emit(
    {
      ...f.event,
      senderFrame: { ...f.frame },
    },
    "chat",
    true,
  )
  f.emit(
    {
      get senderFrame() {
        throw new Error("destroyed frame")
      },
    },
    "chat",
    true,
  )
  f.frame.parent = {}
  f.send("chat", true)
  f.frame.parent = null
  for (const url of [
    "https://example.invalid/",
    "http://127.0.0.1:18963/",
    "file:///index.html",
    "invalid",
  ]) {
    f.frame.url = url
    f.send("chat", true)
  }
  f.frame.url = `${origin}/`
  f.window.isDestroyed = () => true
  f.send("chat", true)
  assert.equal(f.sent.length, 0)
  f.window.isDestroyed = () => false
  f.send("chat", true)
  f.emit({ ...f.event, sender: {} }, "chat", false)
  f.send("chat", true)
  assert.equal(f.sent.length, 1)
  f.send("chat", false)
  f.send("chat", true)
  assert.equal(f.sent.length, 2)
})

test("IPC rejects unknown codes, arbitrary payloads, invalid flags and unsafe references", () => {
  const f = fixture()
  for (const code of [
    "PRIVATE_TITLE",
    "constructor",
    "__proto__",
    "toString",
    "",
    null,
    42,
    {},
    ["chat"],
  ]) {
    f.send(code, true)
  }
  for (const flag of [
    "PRIVATE_MESSAGE",
    "true",
    1,
    null,
    {},
    ["once"],
  ]) f.send("login", flag)
  for (const ref of [
    "a".repeat(161),
    "a/b",
    "a b",
    "a\nb",
    "https://example.invalid",
    {},
    [],
    null,
    55,
  ]) {
    f.send("login", true, ref)
  }
  f.send("login", true, "valid:1", { title: "PRIVATE_TITLE", body: "PRIVATE_MESSAGE" })
  f.send("login", true, "valid:2", "PRIVATE_MESSAGE")
  assert.deepEqual(f.sent, [])
  f.send("login", true, "valid:1")
  assert.equal(f.sent.length, 1)
})

test("one-off errors use the native cooldown and never put routing or exception data in Windows text", () => {
  let now = 0
  const shown = []
  class Notification extends EventEmitter {
    static isSupported() {
      return true
    }

    constructor(options) {
      super()
      this.options = options
    }

    show() {
      shown.push(this.options)
    }

    close() {}
  }
  const f = fixture({
    transport: createErrorNotifications({
      Notification,
      now: () => now,
    }),
  })
  f.setOwner(owner)
  f.send("operation", "once", "PRIVATE_ID")
  f.send("operation", "once", "PRIVATE_ID")
  assert.equal(shown.length, 1)
  now += 30_001
  f.send("operation", "once", "PRIVATE_ID")
  f.observeJob(job({ reviewError: "PRIVATE_EXCEPTION" }))
  assert.equal(shown.length, 3)
  for (const options of shown) assert.deepEqual(Object.keys(options).sort(), ["body", "title"])
  assert.doesNotMatch(JSON.stringify(shown), /PRIVATE|42:|https?:/)
  f.clear()
})

test("an unavailable notification transport does not consume the failure edge", () => {
  let supported = false
  const f = fixture({
    transport: {
      show: () => supported,
      clear() {},
    },
  })
  assert.equal(f.report("login"), false)
  supported = true
  assert.equal(f.report("login"), true)
  assert.equal(f.report("login"), false)
  assert.equal(f.report("login", false), false)
  assert.equal(f.report("login"), true)
})
