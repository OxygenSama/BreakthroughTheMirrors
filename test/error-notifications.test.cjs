"use strict"

const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { createErrorNotifications } = require("../electron/error-notifications.cjs")

const event = {
  id: "local-event-1",
  kind: "homework",
  owner: "local-owner",
  title: "作业加载失败",
  body: "请打开应用查看详情。",
}

function fixture(options = {}) {
  const instances = []
  const clicks = []
  const failures = []
  const appIcon = {
    isEmpty: () => false,
  }
  let time = 0
  class Notification extends EventEmitter {
    static isSupported() {
      return true
    }

    constructor(options) {
      super()
      this.options = options
      this.shown = this.closed = 0
      instances.push(this)
    }

    show() {
      this.shown++
      this.emit("show")
    }

    close() {
      this.closed++
      this.emit("close", { reason: "applicationHidden" })
    }
  }
  const notifications = createErrorNotifications({
    Notification,
    appIcon,
    windowTitle: "破镜",
    now: () => time,
    onClick: value => clicks.push(value),
    onFailure: (...args) => failures.push(args),
    ...options,
  })
  return {
    ...notifications,
    instances,
    clicks,
    failures,
    appIcon,
    Notification,
    advance: (ms) => {
      time += ms
    },
  }
}

test("only display text and the icon reach the OS, and a click routes once", () => {
  const f = fixture()
  assert.equal(f.show(event), true)
  const [toast] = f.instances
  assert.equal(toast.shown, 1)
  assert.deepEqual(toast.options, { title: event.title, body: event.body, icon: f.appIcon })
  toast.emit("click", { ignored: true })
  toast.emit("click")
  toast.emit("failed", {}, "native details")
  assert.deepEqual(f.clicks, [
    { id: event.id, kind: event.kind, owner: event.owner },
  ])
  assert.deepEqual(f.failures, [])
  assert.deepEqual(toast.eventNames(), [])
})

test("an empty icon is omitted and an empty title uses the window title", () => {
  const f = fixture({
    appIcon: {
      isEmpty: () => true,
    },
  })
  f.show({ ...event, title: "" })
  assert.deepEqual(f.instances[0].options, { title: "破镜", body: event.body })
})

test("deduplication is per owner, category and event, with a bounded time window", () => {
  const f = fixture()
  assert.equal(f.show(event), true)
  f.instances[0].emit("close", { reason: "userCanceled" })
  f.instances[0].emit("click")
  assert.deepEqual(f.clicks, [])
  assert.equal(f.show({ ...event, owner: "other" }), true)
  assert.equal(f.show({ ...event, kind: "lesson" }), true)
  assert.equal(f.show({ ...event, id: "local-event-2" }), true)
  f.advance(29_999)
  assert.equal(f.show(event), false)
  f.advance(1)
  assert.equal(f.show(event), true)
  assert.equal(f.instances.length, 5)
})

test("Windows timeout keeps Action Center clicks until dismissal or account reset", () => {
  const f = fixture()
  f.show(event)
  const [first] = f.instances
  first.emit("close", { reason: "timedOut" })
  first.emit("click")
  assert.equal(f.clicks.length, 1)
  f.show({ ...event, id: "another" })
  const next = f.instances[1]
  next.emit("close", { reason: "timedOut" })
  f.clear()
  f.clear()
  assert.equal(next.closed, 1)
  assert.deepEqual(next.eventNames(), [])
  next.emit("click")
  assert.equal(f.clicks.length, 1)
  assert.equal(f.show(event), true)
})

test("unsupported or unavailable native notifications never prevent a later attempt", () => {
  const f = fixture()
  f.Notification.isSupported = () => false
  assert.equal(f.show(event), false)
  f.Notification.isSupported = () => {
    throw new Error("not ready")
  }
  assert.equal(f.show(event), false)
  assert.deepEqual(f.failures, [
    ["unsupported"],
    ["failed"],
  ])
  assert.equal(f.instances.length, 0)
  f.Notification.isSupported = () => true
  assert.equal(f.show(event), true)
  const g = fixture({
    Notification: class {
      static isSupported() {
        return true
      }

      constructor() {
        throw new Error("native details")
      }
    },
  })
  assert.equal(g.show(event), false)
  assert.deepEqual(g.failures, [
    ["failed"],
  ])
})

test("sync and async delivery failures report only a fixed reason and permit a retry", () => {
  const f = fixture()
  f.Notification.prototype.show = function () {
    this.emit("failed", {}, "native details")
    throw new Error("native details")
  }
  assert.equal(f.show(event), false)
  assert.deepEqual(f.instances[0].eventNames(), [])
  f.Notification.prototype.show = () => {
    throw new Error("native details")
  }
  assert.equal(f.show(event), false)
  f.Notification.prototype.show = () => {}
  assert.equal(f.show(event), true)
  f.instances[2].emit("failed", {}, "native details")
  assert.deepEqual(f.failures, [
    ["failed"],
    ["failed"],
    ["failed"],
  ])
  assert.equal(f.show(event), true)
  f.advance(30_000)
  assert.equal(f.show(event), true)
  f.instances[3].emit("failed", {}, "late native failure")
  assert.equal(f.show(event), false)
})

test("live references are capped even without close events and cleanup tolerates native errors", () => {
  const f = fixture()
  for (let i = 0; i < 100; i++) {
    f.show({
      ...event,
      id: String(i),
    })
  }
  const retained = f.instances.filter(toast => !toast.closed)
  assert.equal(retained.length, 12)
  f.instances[0].emit("click")
  assert.deepEqual(f.clicks, [])
  retained[0].close = () => {
    throw new Error("native details")
  }
  f.clear()
  assert.deepEqual(f.failures, [
    ["close"],
  ])
  assert.equal(retained.at(-1).closed, 1)
  assert.ok(f.instances.every(toast => !toast.eventNames().length))
})

test("throwing or rejecting callbacks cannot disrupt the main process", async () => {
  for (const fail of [
    () => {
      throw new Error("sync")
    },
    async () => {
      throw new Error("async")
    },
  ]) {
    const f = fixture({ onClick: fail, onFailure: fail })
    f.show(event)
    f.instances[0].emit("click")
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.instances[0].eventNames(), [])
  }
})
