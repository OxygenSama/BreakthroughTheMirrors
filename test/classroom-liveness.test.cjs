"use strict"
const assert = require("node:assert/strict")
const { EventEmitter, once } = require("node:events")
const test = require("node:test")
const { WebSocket, WebSocketServer } = require("ws")
const { Platform } = require("../lib/platform.cjs")

function room(t, socketFactory) {
  const calls = []
  const p = new Platform({
    socketFactory,
    fetcher: async (url, options) => {
      calls.push([options.method, new URL(url).pathname])
      throw new Error("no platform calls")
    },
  })
  p.profile = { id: "7" }
  p.lesson = {
    owner: "7",
    id: "42",
    token: "synthetic",
    presentationId: "A",
    teacherPresentationId: "A",
    teacherPage: 0,
    slides: [
      { id: "a1" },
    ],
    events: [],
    problems: [],
    presentations: [],
    danmuEnabled: null,
  }
  t.after(() => p.disconnect())
  return { p, calls }
}

// Advance the heartbeat interval only. Leave WebSocket timers and the first
// reconnect delay on the real clock to exercise the complete close handshake.
async function loopback(t, autoPong) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, autoPong })
  await once(server, "listening")
  const peers = []
  const frames = []
  server.on("connection", (peer) => {
    peers.push(peer)
    peer.on("message", (raw) => {
      const { op } = JSON.parse(raw.toString())
      frames.push(op)
      if (op === "hello")
        peer.send(JSON.stringify({ op: "hello", status: true, danmu: peers.length === 1 }))
    })
  })
  t.mock.timers.enable({
    apis: ["setInterval"],
  })
  const address = `ws://127.0.0.1:${server.address().port}`
  const { p, calls } = room(t, () => new WebSocket(address))
  t.after(async () => {
    for (const peer of server.clients) peer.terminate()
    await new Promise(resolve => server.close(resolve))
  })
  p.connect()
  await once(p, "state")
  assert.equal(p.connection, "connected")
  return { p, calls, peers, frames }
}

test(
  "a silent classroom that answers WebSocket pings stays connected and keeps protocol heartbeats",
  { timeout: 5000 },
  async (t) => {
    const { p, calls, peers, frames } = await loopback(t, true)
    const original = p.ws
    for (let i = 0; i < 12; i++) {
      const pong = once(original, "pong")
      t.mock.timers.tick(20000)
      await pong
    }
    assert.equal(p.ws, original)
    assert.equal(p.connection, "connected")
    assert.equal(p.lesson.danmuEnabled, true)
    assert.equal(peers.length, 1)
    assert.deepEqual(frames, [
      "hello",
      ...new Array(12).fill("heartbeat"),
    ])
    assert.deepEqual(calls, [])
  },
)

test(
  "two unanswered probes expire permissions and reconnect once with a fresh hello",
  { timeout: 10000 },
  async (t) => {
    const { p, calls, peers, frames } = await loopback(t, false)
    const original = p.ws
    for (let i = 0; i < 2; i++) {
      const ping = once(peers[0], "ping")
      t.mock.timers.tick(20000)
      await ping
      assert.equal(p.connection, "connected")
    }
    const lost = once(original, "close")
    t.mock.timers.tick(20000)
    await lost
    assert.equal(p.connection, "offline")
    assert.equal(p.lesson.danmuEnabled, null)
    assert.equal(peers.length, 1)
    await once(p, "state")
    const current = p.ws
    assert.notEqual(current, original)
    assert.equal(p.connection, "connecting")
    await once(p, "state")
    assert.equal(p.connection, "connected")
    assert.equal(p.lesson.danmuEnabled, false)
    assert.equal(peers.length, 2)
    assert.deepEqual(frames, [
      "hello",
      "heartbeat",
      "heartbeat",
      "hello",
    ])
    original.emit("message", Buffer.from("{\"op\":\"turnondanmu\"}"))
    original.emit("close")
    assert.equal(p.ws, current)
    assert.equal(p.lesson.danmuEnabled, false)
    // A late pong from the first connection cannot mark the second as alive.
    for (let i = 0; i < 2; i++) {
      const ping = once(peers[1], "ping")
      t.mock.timers.tick(20000)
      await ping
      original.emit("pong", Buffer.alloc(0))
    }
    const secondLoss = once(current, "close")
    t.mock.timers.tick(20000)
    await secondLoss
    assert.equal(p.connection, "offline")
    assert.deepEqual(calls, [])
  },
)

function simulated(t) {
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval"],
  })
  const sockets = []
  const frames = []
  const { p, calls } = room(t, () => {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      ping() {},
      send(payload) {
        frames.push(JSON.parse(payload).op)
      },
      close() {
        this.readyState = 3
        this.emit("close")
      },
      terminate() {
        this.close()
      },
    })
    sockets.push(ws)
    return ws
  })
  const hello = () => {
    p.ws.emit("open")
    p.ws.emit("message", Buffer.from("{\"op\":\"hello\",\"status\":true,\"danmu\":true}"))
  }
  return { p, calls, sockets, frames, hello }
}

test("a delayed pong or an incoming classroom frame clears the missed probe count", (t) => {
  const { p, sockets, hello } = simulated(t)
  p.connect()
  hello()
  const ws = p.ws
  t.mock.timers.tick(40000)
  ws.emit("pong", Buffer.alloc(0))
  t.mock.timers.tick(40000)
  ws.emit("message", Buffer.from("{\"op\":\"turnoffdanmu\"}"))
  t.mock.timers.tick(40000)
  assert.equal(p.connection, "connected")
  assert.equal(p.lesson.danmuEnabled, false)
  assert.equal(sockets.length, 1)
})

test("a missing danmu receipt is not replayed when the classroom channel returns", async (t) => {
  const { p, calls, hello } = simulated(t)
  p.connect()
  hello()
  await assert.rejects(p.sendDanmu("fixture"), { unconfirmed: true })
  p.ws.close()
  t.mock.timers.tick(3000)
  hello()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(p.connection, "connected")
  assert.deepEqual(calls, [
    ["POST", "/v/api/danmu/send_danmu"],
  ])
})

test("five failed reconnects stop automatically; one explicit retry reuses the room without signing in again", async (t) => {
  const { p, calls, sockets, frames, hello } = simulated(t)
  const lesson = p.lesson
  p.connect()
  hello()
  for (const delay of [3000, 6000, 12000, 24000, 30000]) {
    p.ws.close()
    assert.equal(p.connection, "offline")
    t.mock.timers.tick(delay)
    assert.equal(p.connection, "connecting")
  }
  p.ws.close()
  t.mock.timers.tick(600000)
  assert.equal(p.connection, "reconnect-exhausted")
  assert.equal(p.lesson.danmuEnabled, null)
  assert.equal(sockets.length, 6)
  await p.retryClassroom()
  assert.equal(p.connection, "connecting")
  await assert.rejects(p.retryClassroom(), { code: 409 })
  hello()
  assert.equal(p.connection, "connected")
  assert.equal(p.attempts, 0)
  assert.equal(p.lesson, lesson)
  assert.equal(p.lesson.danmuEnabled, true)
  assert.equal(sockets.length, 7)
  assert.deepEqual(frames, ["hello", "hello"])
  assert.deepEqual(calls, [])
})

test("explicit retry rejects an invalid, superseded, ended or already active room", async (t) => {
  const { p, sockets, calls } = simulated(t)
  const lesson = p.lesson
  for (const invalid of [
    { connection: "connected" },
    { connection: "offline" },
    { closed: true },
    { profile: null },
    {
      profile: { id: "8" },
    },
    {
      entering: { id: "9" },
    },
    { lesson: null },
    {
      lesson: { ...lesson, ended: true },
    },
    {
      lesson: { ...lesson, token: "" },
    },
  ]) {
    Object.assign(
      p,
      {
        connection: "reconnect-exhausted",
        closed: false,
        profile: { id: "7" },
        lesson,
        entering: null,
      },
      invalid,
    )
    await assert.rejects(p.retryClassroom(), { code: 409 })
  }
  assert.equal(sockets.length, 0)
  assert.deepEqual(calls, [])
})

test("a server ending the lesson or an explicit leave during backoff prevents any new connection", async (t) => {
  const { p, sockets, hello } = simulated(t)
  p.connect()
  hello()
  p.ws.close()
  p.disconnect()
  t.mock.timers.tick(90000)
  assert.equal(sockets.length, 1)
  p.reconnectClassroom()
  hello()
  p.ws.emit("message", Buffer.from("{\"op\":\"lessonfinished\"}"))
  await assert.rejects(p.retryClassroom(), { code: 409 })
  p.reconnectClassroom()
  t.mock.timers.tick(90000)
  assert.equal(sockets.length, 2)
  assert.equal(p.connection, "offline")
  assert.equal(p.lesson.danmuEnabled, null)
})
