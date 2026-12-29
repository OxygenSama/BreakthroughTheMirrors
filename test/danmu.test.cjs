const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

function classroom(fetcher, options = {}) {
  const p = new Platform({
    fetcher,
    requestGate: createRequestGate({ intervalMs: 0 }),
    ...options,
  })
  p.profile = { id: "7" }
  p.connection = "connected"
  p.lesson = {
    id: "42",
    owner: "7",
    bearer: "synthetic",
    presentationId: "deck",
    danmuEnabled: true,
    slides: [],
    presentations: [],
    problems: [],
    events: [],
  }
  return p
}

test("room events start and reconnect with current permissions without waiting for another broadcast", async (t) => {
  const platform = classroom(() => assert.fail("no external request"))
  const local = require("../server.cjs").createServer({ platform, port: 0 })
  const origin = await local.start()
  t.after(() => {
    platform.disconnect()
    local.server.closeAllConnections()
    local.server.close()
  })
  const bootstrap = await fetch(`${origin}/api/bootstrap`).then(response => response.json())
  const endpoint = `${origin}/api/events?key=${encodeURIComponent(bootstrap.token)}`
  const subscribe = async () => {
    const controller = new AbortController()
    const reply = await fetch(endpoint, {
      signal: AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(3500),
      ]),
    })
    assert.equal(reply.status, 200)
    const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader()
    let tail = ""
    return {
      stop: () => controller.abort(),
      async next() {
        while (!tail.includes("\n\n")) {
          const { done, value } = await reader.read()
          if (done)
            throw new Error("room stream closed")
          tail += value
        }
        const end = tail.indexOf("\n\n")
        const frame = tail.slice(0, end)
        tail = tail.slice(end + 2)
        assert.match(frame, /^event: state\ndata: /)
        const state = JSON.parse(frame.split("\ndata: ")[1])
        assert(!Object.hasOwn(state.lesson, "bearer"))
        assert(!Object.hasOwn(state, "token"))
        return state.lesson.danmuEnabled
      },
    }
  }
  assert.equal(bootstrap.lesson.danmuEnabled, true)
  platform.handle({ op: "turnoffdanmu" })
  const first = await subscribe()
  assert.equal(await first.next(), false)
  platform.handle({ op: "turnondanmu" })
  assert.equal(await first.next(), true)
  first.stop()
  platform.handle({ op: "turnoffdanmu" })
  const second = await subscribe()
  assert.equal(await second.next(), false)
  second.stop()
})

test("danmu status follows live teacher controls and expires across reconnects and classroom end", (t) => {
  let requests = 0
  const socketFactory = () =>
    Object.assign(new EventEmitter(), {
      readyState: 1,
      send() {},
      close() {},
    })
  const p = classroom(
    () => {
      requests++
    },
    { socketFactory },
  )
  t.after(() => p.disconnect())
  p.lesson.token = "fixture"
  p.reconnectClassroom()
  const status = () => p.publicLesson().danmuEnabled
  assert.equal(status(), null)
  p.handle({
    op: "hello",
    status: true,
    timeline: [
      { op: "turnondanmu" },
      { op: "newdanmu", danmu: "旧消息" },
    ],
  })
  p.handle({ op: "turnondanmu", isFetch: true })
  assert.equal(status(), null)
  assert.equal(
    p.lesson.events.some(e => e.message.includes("旧消息")),
    false,
  )
  p.handle({ op: "showpresentation", danmu: 1 })
  assert.equal(status(), true)
  p.handle({ op: "turnoffdanmu" })
  p.handle({ op: "danmu", danmu: true, content: "新消息" })
  assert.equal(status(), false)
  p.handle({ op: "turnondanmu" })
  assert.equal(status(), true)
  p.ws.emit("close")
  assert.equal(status(), null)
  p.reconnectClassroom()
  p.handle({ op: "hello", status: true, danmu: 0 })
  assert.equal(status(), false)
  p.handle({ op: "turnondanmu" })
  p.handle({ op: "lessonfinished" })
  assert.equal(status(), null)
  assert.equal(p.connection, "offline")
  assert.equal(requests, 0)
})

test("a student danmu uses the teacher deck and reports only submission, without echoing the draft", async () => {
  const calls = []
  const p = classroom(async (url, options) => {
    calls.push({
      url,
      method: options.method,
      headers: options.headers,
      data: JSON.parse(options.body),
    })
    return Response.json({ success: true })
  })
  p.lesson.presentationId = "teacher"
  p.handle({
    op: "hello",
    status: true,
    danmu: true,
    slide: { pres: "teacher", si: 2 },
  })
  assert.equal(p.publicLesson().teacherPresentationId, "teacher")
  assert.equal(p.publicLesson().danmuEnabled, true)
  p.lesson.presentationId = "deck"
  assert.deepEqual(await p.sendDanmu("  第一行\r\n第二行  "), { accepted: true })
  assert.equal(calls[0].url, `${p.origin}/v/api/danmu/send_danmu`)
  assert.equal(calls[0].method, "POST")
  assert.equal(calls[0].headers.Authorization, "Bearer synthetic")
  assert.deepEqual(calls[0].data, {
    lessonID: "42",
    presentationID: "teacher",
    message: "第一行 第二行",
  })
  assert.deepEqual(
    p.lesson.events.map(e => e.message),
    ["弹幕已提交", "实时通道握手成功"],
  )
  assert.doesNotMatch(JSON.stringify(p.publicLesson()), /synthetic|第一行/)
  delete p.lesson.teacherPresentationId
  delete p.lesson.bearer
  await p.sendDanmu("字".repeat(50))
  assert.equal(calls[1].data.presentationID, "deck")
  assert.equal(calls[1].headers.Authorization, undefined)
  assert.equal(calls.length, 2)
})

test("invalid drafts, missing controls, stale accounts and unready lessons stay local", async () => {
  let requests = 0
  const p = classroom(() => {
    requests++
  })
  for (const text of [
    null,
    {},
    "  \n ",
    "字".repeat(51),
  ])
    await assert.rejects(p.sendDanmu(text), /1 至 50/)
  for (const value of [null, undefined, "true", 1, false]) {
    p.lesson.danmuEnabled = value
    await assert.rejects(p.sendDanmu("测试"), /弹幕/)
  }
  p.lesson.danmuEnabled = true
  p.lesson.presentationId = ""
  await assert.rejects(p.sendDanmu("测试"), /课件尚未同步/)
  p.lesson.owner = "8"
  await assert.rejects(p.sendDanmu("测试"), /账号/)
  p.connection = "offline"
  await assert.rejects(p.sendDanmu("测试"), /连接课堂/)
  p.profile = null
  await assert.rejects(p.sendDanmu("测试"), { code: 401 })
  assert.equal(requests, 0)
})

test("a queued danmu rechecks account, lesson identity, socket, status and teacher deck before dispatch", async () => {
  for (const change of [
    p => (p.profile = { id: "8" }),
    p => p.epoch++,
    p => (p.lesson = { ...p.lesson }),
    p => (p.connection = "offline"),
    p => (p.ws = { readyState: 1 }),
    p => p.handle({ op: "turnoffdanmu" }),
    p => (p.lesson.teacherPresentationId = "next"),
  ]) {
    let requests = 0
    const p = classroom(() => {
      requests++
    })
    const gate = Promise.withResolvers()
    const blocking = p.requestGate.run({}, () => gate.promise)
    const rejected = assert.rejects(
      p.sendDanmu("测试"),
      error => !error.unconfirmed && /切换|未开启|断开/.test(error.message),
    )
    change(p)
    gate.resolve()
    await Promise.all([blocking, rejected])
    assert.equal(requests, 0)
  }
})

test("a pending danmu blocks duplicates and a late receipt never appears in a new classroom", async () => {
  const response = Promise.withResolvers()
  let requests = 0
  const p = classroom(() => {
    requests++
    return response.promise
  })
  const current = p.lesson
  const sending = p.sendDanmu("测试")
  await assert.rejects(p.sendDanmu("测试"), /重复发送/)
  p.lesson = { ...current, events: [] }
  response.resolve(Response.json({ success: true }))
  await assert.rejects(sending, { unconfirmed: true })
  assert.equal(requests, 1)
  assert.deepEqual(current.events, [])
  assert.deepEqual(p.lesson.events, [])
})

test("a text contribution rechecks the classroom and credential before leaving the queue", async () => {
  for (const change of [
    p => (p.profile = { id: "8" }),
    p => (p.lesson = { ...p.lesson }),
    p => (p.lesson.ended = true),
    p => (p.lesson.bearer = "new"),
    p => (p.ws = { readyState: 1 }),
    p => (p.connection = "offline"),
  ]) {
    let requests = 0
    const p = classroom(() => {
      requests++
    })
    const gate = Promise.withResolvers()
    const blocking = p.requestGate.run({}, () => gate.promise)
    const rejected = assert.rejects(
      p.contribute("测试"),
      error => !error.unconfirmed && /切换|断开/.test(error.message),
    )
    change(p)
    gate.resolve()
    await Promise.all([blocking, rejected])
    assert.equal(requests, 0)
  }
})

test("a contribution and a danmu use separate pending slots and do not report stale receipts", async () => {
  const gate = Promise.withResolvers()
  let requests = 0
  const p = classroom(async (url) => {
    requests++
    return url.endsWith("/add")
      ? gate.promise
      : Response.json({ success: true })
  })
  const first = p.contribute("原文")
  await assert.rejects(p.contribute("原文"), /重复发送/)
  const next = p.sendDanmu("弹幕")
  gate.resolve(Response.json({ code: "0" }))
  assert.deepEqual(await first, { accepted: true })
  assert.deepEqual(await next, { accepted: true })
  assert.equal(requests, 2)
  assert.equal(p.lesson.events.length, 2)
  const late = Promise.withResolvers()
  const started = Promise.withResolvers()
  p.fetcher = async () => {
    started.resolve()
    return late.promise
  }
  const pending = p.contribute("迟到")
  await started.promise
  p.lesson = { ...p.lesson, events: [] }
  late.resolve(Response.json({ code: 0 }))
  await assert.rejects(pending, { unconfirmed: true })
  assert.deepEqual(p.lesson.events, [])
})

test("a contribution needs a valid zero code and no explicit refusal", async () => {
  for (const [body, status, uncertain] of [
    [
      { code: 0, success: false },
      200,
      false,
    ],
    [
      { code: 0 },
      500,
      true,
    ],
    [
      { code: 1 },
      200,
      false,
    ],
    [
      { code: "0" },
      403,
      false,
    ],
    [
      { success: true },
      200,
      true,
    ],
    [
      { code: null },
      200,
      true,
    ],
    [
      { code: false },
      200,
      true,
    ],
    [
      { code: "" },
      200,
      true,
    ],
    [
      { code: 0, success: "false" },
      200,
      true,
    ],
  ]) {
    let requests = 0
    const p = classroom(() => {
      requests++
      return Response.json(body, { status })
    })
    await assert.rejects(p.contribute("测试"), error => !!error.unconfirmed === uncertain)
    assert.equal(requests, 1)
    assert.deepEqual(p.lesson.events, [])
  }
})

test("explicit refusals are distinct from missing receipts and never cause a second write", async () => {
  for (const [reply, expected] of [
    [
      () => Response.json({ success: false, message: "未发布" }),
      /未发布/,
    ],
    [
      () => Response.json({ code: 50400, msg: "BAD_REQUEST" }),
      { code: 50400 },
    ],
    [
      () => Response.json({ success: true, code: 50000 }),
      { code: 50000 },
    ],
    [
      () => Response.json({ success: true }, { status: 403 }),
      { code: 403 },
    ],
    [
      () => Response.json({ success: true }, { status: 429 }),
      { code: 429 },
    ],
    [
      () => Response.json({ success: true }, { status: 503 }),
      { code: 503, unconfirmed: true },
    ],
    [
      () => Response.json({ code: 0 }),
      { unconfirmed: true },
    ],
    [
      () => Response.json({ success: true, code: "unexpected" }),
      { unconfirmed: true },
    ],
    [
      () => Response.json({ success: true, code: false }),
      { unconfirmed: true },
    ],
    [
      () => Response.json({ success: true, code: null }),
      { unconfirmed: true },
    ],
    [
      () => Response.json({ success: "true" }),
      { unconfirmed: true },
    ],
    [
      () => new Response("not JSON"),
      { unconfirmed: true },
    ],
    [
      () => {
        throw new DOMException("Timeout", "TimeoutError")
      },
      { unconfirmed: true },
    ],
  ]) {
    let requests = 0
    const p = classroom(() => {
      requests++
      return reply()
    })
    await assert.rejects(p.sendDanmu("测试"), expected)
    assert.equal(requests, 1)
    assert.deepEqual(p.lesson.events, [])
  }
})
