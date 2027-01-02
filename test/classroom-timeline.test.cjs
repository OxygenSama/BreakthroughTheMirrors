"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { classroomFrame } = require("../lib/classroom-timeline.cjs")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

const tick = () => new Promise(resolve => setImmediate(resolve))
function room(t) {
  const posts = []
  const notices = []
  const p = new Platform({
    requestGate: createRequestGate({ intervalMs: 0 }),
    fetcher: async (url, options) => {
      assert.equal(options.method, "POST")
      assert.equal(new URL(url).pathname, "/v/api/danmu/send_danmu")
      posts.push(JSON.parse(options.body))
      return Response.json({ success: true })
    },
  })
  p.profile = { id: "7" }
  p.connection = "connected"
  p.lesson = {
    id: "42",
    owner: "7",
    presentationId: "A",
    teacherPresentationId: "A",
    teacherPage: 0,
    slides: [
      { id: "a1" },
      { id: "a2" },
    ],
    presentations: [],
    problems: [],
    events: [],
  }
  p.on("notice", notice => notices.push(notice))
  t.after(() => p.disconnect())
  return { p, posts, notices }
}

test("a reconnect takes the live slide, sends one state and never fetches historical decks", async (t) => {
  const { p, posts, notices } = room(t)
  const reads = []
  const states = []
  p.fetchPresentation = async (_, id) => {
    reads.push(id)
    return { slides: [] }
  }
  p.on("state", () => states.push(p.publicLesson().teacherPresentationId))
  const timeline = Array.from({ length: 80 }, (_, index) => ({
    type: "slide",
    pres: `old-${index % 3}`,
    si: index + 1,
  }))
  timeline.push(
    { op: "turnoffdanmu" },
    { op: "newdanmu", danmu: "past" },
    { op: "callroll", userid: "7" },
    { op: "lessonfinished" },
  )
  p.handle({
    op: "hello",
    status: true,
    slide: { pres: "A", si: 2 },
    danmu: true,
    timeline,
  })
  await tick()
  assert.deepEqual(states, ["A"])
  assert.deepEqual(notices, [])
  assert.deepEqual(reads, [])
  assert.equal(p.lesson.teacherPage, 1)
  assert.equal(p.lesson.presentationId, "A")
  assert.equal(p.lesson.danmuEnabled, true)
  assert.equal(p.connection, "connected")
  assert.equal(p.lesson.events.length, 1)
  await p.sendDanmu("test")
  assert.deepEqual(posts, [
    { lessonID: "42", presentationID: "A", message: "test" },
  ])
})

test("the last timeline page is only a fallback for a matching deck", () => {
  const history = [
    null,
    { type: "slide", pres: "old", si: 4 },
    {
      op: "slidenav",
      slide: { pres: 22, si: 9 },
    },
  ]
  const frame = extra => classroomFrame({ op: "hello", timeline: history, ...extra })
  assert.deepEqual(frame({}), { deck: "22", index: 8, questions: [] })
  assert.deepEqual(frame({ pres: 22 }), { deck: "22", index: 8, questions: [] })
  assert.deepEqual(frame({ pres: 23 }), { deck: "23", questions: [] })
  assert.deepEqual(
    frame({
      slide: { si: 2 },
    }),
    { deck: "22", index: 1, questions: [] },
  )
  assert.deepEqual(
    frame({
      pres: 22,
      slide: { sid: "current" },
    }),
    { deck: "22", slideId: "current", questions: [] },
  )
  assert.equal(classroomFrame({ op: "slidenav", pres: 90, isFetch: true }), undefined)
  assert.doesNotThrow(() => frame({ timeline: {} }))
})

test("a timeline without a deck marker can supply the page of the live deck", (t) => {
  const { p } = room(t)
  p.handle({
    op: "hello",
    pres: "A",
    timeline: [
      { type: "slide", si: 2 },
    ],
  })
  assert.equal(p.lesson.teacherPage, 1)
  p.handle({
    op: "showpresentation",
    slide: { pres: "A" },
    timeline: [
      {
        op: "slidenav",
        slide: { sid: "a1" },
      },
    ],
  })
  assert.equal(p.lesson.teacherPage, 0)
  p.handle({
    op: "showpresentation",
    pres: "A",
    timeline: [
      { type: "slide", pres: "old", si: 4 },
      { type: "slide", si: 2 },
    ],
  })
  assert.equal(p.lesson.teacherPage, 0)
})

test("old and current questions keep their own decks without changing the current page", async (t) => {
  const { p } = room(t)
  const timeline = [
    { type: "slide", pres: "old", si: 8 },
    {
      op: "unlockproblem",
      problem: { id: 71, si: 8, type: 4, limit: 60 },
    },
    { type: "slide", pres: "A", si: 1 },
    {
      op: "problemon",
      problem: { id: 72, si: 1, type: 4, limit: 30 },
    },
    { op: "extendtime", prob: 72, extend: 10 },
    { op: "problemfinished", pres: "old" },
  ]
  const snapshots = []
  p.on("state", () =>
    snapshots.push([
      p.lesson.teacherPage,
      p.lesson.problems.map(q => [
        q.id,
        q.presentationId,
        q.closed,
        q.limit,
      ]),
    ]))
  for (let i = 0; i < 2; i++) {
    p.handle({
      op: "showpresentation",
      slide: { pres: "A", si: 2 },
      timeline,
    })
  }
  const expected = [
    1,
    [
      ["72", "A", false, 40],
      ["71", "old", true, 60],
    ],
  ]
  assert.deepEqual(snapshots, [expected, expected])
  assert.equal(p.lesson.events.length, 0)
  p.handle({ op: "problemoff", prob: 72 })
  assert(p.lesson.problems.every(q => q.closed))
})

test("switching back while a deck loads cancels it and ignores a late response", async (t) => {
  const { p, posts } = room(t)
  const late = Promise.withResolvers()
  let request
  p.fetchPresentation = async (_, deck, { signal }) => {
    request = { deck, signal }
    return late.promise
  }
  p.handle({
    op: "slidenav",
    slide: { pres: "B", si: 8 },
  })
  assert.equal(request.deck, "B")
  assert.equal(request.signal.aborted, false)
  p.handle({
    op: "slidenav",
    slide: { pres: "A", si: 2 },
    danmu: 1,
  })
  assert.equal(request.signal.aborted, true)
  late.resolve({
    slides: [
      { id: "wrong" },
    ],
  })
  await tick()
  assert.equal(p.lesson.presentationId, "A")
  assert.equal(p.lesson.teacherPage, 1)
  assert.equal(p.lesson.slides[1].id, "a2")
  assert.equal(p.lesson.events.length, 0)
  await p.sendDanmu("test")
  assert.equal(posts[0].presentationID, "A")
})

for (const first of ["manual", "teacher"]) {
  test(`manual selection and teacher navigation share one deck read (${first} first)`, async (t) => {
    const { p } = room(t)
    const started = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const reads = []
    p.fetcher = async (url) => {
      reads.push(new URL(url).searchParams.get("presentation_id"))
      started.resolve()
      await resume.promise
      return Response.json({
        code: 0,
        data: {
          slides: [
            { id: "b1" },
            { id: "b2" },
          ],
        },
      })
    }
    const follow = () =>
      p.handle({
        op: "slidenav",
        slide: { pres: "B", sid: "b2" },
      })
    let manual
    if (first === "manual")
      manual = p.presentation("B")
    else follow()
    await started.promise
    if (first === "manual")
      follow()
    else manual = p.presentation("B")
    resume.resolve()
    const slides = await manual
    await tick()
    assert.deepEqual(reads, ["B"])
    assert.equal(slides[1].id, "b2")
    assert.equal(p.lesson.presentationId, "B")
    assert.equal(p.lesson.teacherPage, 1)
    assert.deepEqual(p.lesson.events, [])
  })
}

test("a shared manual selection survives the teacher switching back to the visible deck", async (t) => {
  const { p } = room(t)
  const late = Promise.withResolvers()
  const reads = []
  p.fetchPresentation = async (_, id, { signal }) => {
    reads.push({ id, signal })
    return late.promise
  }
  p.handle({ op: "slidenav", pres: "B", si: 1 })
  const manual = p.presentation("B")
  p.handle({ op: "slidenav", pres: "A", si: 2 })
  late.resolve({
    slides: [
      { id: "b1" },
    ],
  })
  const slides = await manual
  assert.deepEqual(
    reads.map(read => read.id),
    ["B"],
  )
  assert.equal(reads[0].signal.aborted, false)
  assert.equal(slides[0].id, "b1")
  assert.equal(p.lesson.presentationId, "B")
  assert.equal(p.lesson.teacherPresentationId, "A")
  assert.equal(p.lesson.teacherPage, 1)
})

test("disabling follow during a teacher download keeps the visible slides", async (t) => {
  const { p } = room(t)
  const pending = Promise.withResolvers()
  let follow = true
  p.followTeacher = () => follow
  p.fetchPresentation = () => pending.promise
  p.handle({ op: "slidenav", pres: "B", sid: "b2" })
  follow = false
  pending.resolve({
    slides: [
      { id: "b1" },
      { id: "b2" },
    ],
  })
  await tick()
  assert.equal(p.lesson.presentationId, "A")
  assert.equal(p.lesson.teacherPresentationId, "B")
  follow = true
  await p.presentation("B")
  assert.equal(p.lesson.presentationId, "B")
  assert.equal(p.lesson.teacherPage, 1)
})

test("teacher events cannot replace an in-flight manual deck while follow is off", async (t) => {
  const { p } = room(t)
  const pending = Promise.withResolvers()
  const reads = []
  p.followTeacher = () => false
  p.fetchPresentation = (_, id) => {
    reads.push(id)
    return pending.promise
  }
  const manual = p.presentation("B")
  p.handle({ op: "presentationupdated", pres: "A", si: 2 })
  pending.resolve({
    slides: [
      { id: "b1" },
    ],
  })
  await manual
  p.handle({ op: "slidenav", pres: "C", si: 3 })
  await tick()
  assert.deepEqual(reads, ["B"])
  assert.equal(p.lesson.presentationId, "B")
  assert.equal(p.lesson.teacherPresentationId, "C")
  assert.equal(p.lesson.teacherPage, 2)
})

test("an explicit deck update replaces an older shared read without letting it overwrite the new slides", async (t) => {
  const { p } = room(t)
  const reads = []
  p.fetchPresentation = async (_lesson, _deck, { signal }) => {
    const pending = Promise.withResolvers()
    reads.push({ signal, ...pending })
    return pending.promise
  }
  const manual = p.presentation("B")
  p.handle({ op: "slidenav", pres: "B", si: 1 })
  p.handle({ op: "presentationupdated", pres: "B", sid: "new" })
  assert.equal(reads.length, 2)
  assert.equal(reads[0].signal.aborted, false)
  reads[1].resolve({
    slides: [
      { id: "b1" },
      { id: "new" },
    ],
  })
  await tick()
  reads[0].resolve({
    slides: [
      { id: "old" },
    ],
  })
  await manual
  assert.equal(p.lesson.slides[1].id, "new")
  assert.equal(p.lesson.teacherPage, 1)
})

test("leaving the room cancels even a shared manual read", async (t) => {
  const { p } = room(t)
  const late = Promise.withResolvers()
  let request
  p.fetchPresentation = async (_, deck, { signal }) => {
    request = signal
    return late.promise
  }
  const manual = p.presentation("B")
  p.handle({ op: "slidenav", pres: "B", si: 1 })
  p.disconnect()
  late.resolve({
    slides: [
      { id: "old" },
    ],
  })
  await manual
  assert.equal(request.aborted, true)
  assert.equal(p.lesson.presentationId, "A")
})

test("a slide id resolves on completion and a repeated deck change uses the latest pending request", async (t) => {
  const { p } = room(t)
  const reads = []
  p.fetchPresentation = async (_, deck, { signal }) => {
    const pending = Promise.withResolvers()
    reads.push({ deck, signal, ...pending })
    return pending.promise
  }
  const show = (pres, sid) =>
    p.handle({
      op: "slidenav",
      slide: { pres, sid },
    })
  show("B", "b1")
  show("B", "b2")
  show("C", "c2")
  show("B", "b3")
  assert.deepEqual(
    reads.map(x => x.deck),
    ["B", "C", "B"],
  )
  assert.deepEqual(
    reads.map(x => x.signal.aborted),
    [true, true, false],
  )
  reads[0].reject(new Error("stale response"))
  reads[1].resolve({
    slides: [
      { id: "c2" },
    ],
  })
  await tick()
  show("B", "b3")
  assert.equal(reads.length, 3)
  reads[2].resolve({
    slides: [
      { id: "b1" },
      { id: "b2" },
      { id: "b3" },
    ],
  })
  await tick()
  assert.equal(p.lesson.teacherPage, 2)
  assert.equal(p.lesson.presentationId, "B")
  assert.equal(p.lesson.events.length, 0)
  p.handle({ op: "slidenav", pres: "B", si: 1 })
  assert.equal(p.lesson.teacherPage, 0)
  assert.equal(p.lesson.teacherSlideId, undefined)
})

test("disconnect prevents in-flight work from updating the retained lesson", async (t) => {
  const { p } = room(t)
  const late = Promise.withResolvers()
  let request
  p.fetchPresentation = async (_, deck, { signal }) => {
    request = signal
    return late.promise
  }
  p.handle({
    op: "showpresentation",
    slide: { pres: "B", si: 2 },
    danmu: true,
  })
  p.disconnect()
  assert(request.aborted)
  late.resolve({ slides: [] })
  await tick()
  assert.equal(p.connection, "offline")
  assert.equal(p.lesson.presentationId, "A")
  assert.equal(p.lesson.danmuEnabled, null)
})

test("a missing classroom hello retries after transport open and a late old socket cannot grant controls", (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval"],
  })
  const { p } = room(t)
  const sockets = []
  p.lesson.token = "synthetic"
  p.lesson.danmuEnabled = null
  p.socketFactory = () => {
    const ws = new (require("node:events").EventEmitter)()
    sockets.push(ws)
    Object.assign(ws, {
      readyState: 1,
      send() {},
      close() {
        this.readyState = 3
        this.emit("close")
      },
      terminate() {
        this.close()
      },
    })
    return ws
  }
  const hello = ws =>
    ws.emit("message", Buffer.from(JSON.stringify({ op: "hello", status: true, danmu: true })))
  p.connect()
  sockets[0].emit("open")
  t.mock.timers.tick(11999)
  assert.equal(sockets.length, 1)
  assert.equal(p.connection, "connecting")
  t.mock.timers.tick(1)
  assert.equal(p.connection, "offline")
  t.mock.timers.tick(3000)
  assert.equal(sockets.length, 2)
  sockets[1].emit("open")
  hello(sockets[0])
  assert.equal(p.connection, "connecting")
  assert.equal(p.lesson.danmuEnabled, null)
  hello(sockets[1])
  t.mock.timers.tick(30000)
  assert.equal(p.connection, "connected")
  assert.equal(p.lesson.danmuEnabled, true)
  assert.equal(sockets.length, 2)
  p.disconnect()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 2)
})

test("a manual leave while waiting for hello does not trigger reconnect", (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval"],
  })
  const { p } = room(t)
  p.lesson.token = "synthetic"
  let created = 0
  p.socketFactory = () => {
    created++
    return Object.assign(new (require("node:events").EventEmitter)(), {
      readyState: 1,
      send() {},
      close() {
        this.emit("close")
      },
    })
  }
  p.connect()
  p.ws.emit("open")
  p.disconnect()
  t.mock.timers.tick(60000)
  assert.equal(p.connection, "offline")
  assert.equal(created, 1)
})

for (const slow of ["checkin", "course", "slides"]) {
  test(`switching rooms drops late ${slow} and never connects twice`, async (t) => {
    const { p } = room(t)
    const connections = []
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const wait = async () => {
      entered.resolve()
      await resume.promise
    }
    p.checkinForEntry = async (id) => {
      if (id === "1" && slow === "checkin")
        await wait()
      return {
        owner: "7",
        id,
        classroomId: slow === "course" && id === "1"
          ? ""
          : id + id,
      }
    }
    p.connect = () => {
      connections.push(p.lesson.id)
      p.connection = "connected"
    }
    p.request = async (path) => {
      assert.equal(path, "/api/v3/classroom-report/lesson/basic-info?lesson_id=1")
      await wait()
      return {
        body: {
          code: 0,
          data: { classroomId: 11 },
        },
      }
    }
    p.refreshPresentations = async () => {
      if (slow === "slides" && p.lesson.id === "1")
        await wait()
    }
    const first = p.enter("1")
    await entered.promise
    await p.enter("2")
    resume.resolve()
    await assert.rejects(first, { code: 409 })
    assert.deepEqual(connections, ["2"])
    assert.equal(p.lesson.id, "2")
    assert.equal(p.lesson.classroomId, "22")
  })
}

test("leaving, logging out or returning to an open room cancels an outstanding room change", async (t) => {
  for (const exit of ["leave", "logout", "current"]) {
    const { p } = room(t)
    const gate = Promise.withResolvers()
    p.checkinForEntry = async () => gate.promise
    p.connect = () => assert.fail("late connection")
    const entering = p.enter("1")
    if (exit === "logout") {
      p.logout()
    }
    else if (exit === "leave") {
      p.disconnect()
      p.lesson = null
    }
    else {
      await p.enter("42")
    }
    gate.resolve({ id: "1", owner: "7", classroomId: "11" })
    await assert.rejects(entering, { code: 409 })
    assert.equal(p.lesson?.id, exit === "current"
      ? "42"
      : undefined)
    assert.equal(p.connection, exit === "current"
      ? "connected"
      : "offline")
  }
})

test("repeated entry to the same room shares its request but an old account receipt is rejected", async (t) => {
  const { p } = room(t)
  const gate = Promise.withResolvers()
  let attempts = 0
  let connections = 0
  p.checkinForEntry = async () => {
    attempts++
    return gate.promise
  }
  p.connect = () => {
    connections++
    p.connection = "connected"
  }
  p.refreshPresentations = async () => {}
  const first = p.enter("1")
  const again = p.enter("1")
  gate.resolve({ id: "1", owner: "7", classroomId: "11" })
  assert.deepEqual(
    (await Promise.all([first, again])).map(r => r.id),
    ["1", "1"],
  )
  assert.equal(attempts, 1)
  assert.equal(connections, 1)
  p.checkinForEntry = async id => ({ id, owner: "8", classroomId: "22" })
  await assert.rejects(p.enter("2"), { code: 409 })
  assert.equal(p.lesson.id, "1")
  assert.equal(connections, 1)
})

test("partial history cannot reopen a closed question, reset its clock or repeat its extension", (t) => {
  const { p } = room(t)
  const states = []
  p.on("state", () => states.push(p.lesson.problems[0]?.closed))
  const question = {
    op: "unlockproblem",
    problem: { id: 1, si: 1, type: 4, limit: 45 },
  }
  p.handle({
    ...question,
    problem: { ...question.problem, dt: 1600000000 },
  })
  p.handle({ op: "problemoff", prob: 1 })
  assert.deepEqual(states, [false, true])
  const q = p.lesson.problems[0]
  p.handle({
    op: "hello",
    status: true,
    pres: "A",
    timeline: [question],
  })
  assert.equal(q.dt, 1600000000000)
  assert.equal(q.closed, true)
  const extension = { op: "extendtime", prob: 1, extend: 10 }
  for (let i = 0; i < 2; i++) {
    p.handle({
      op: "showpresentation",
      pres: "A",
      timeline: [extension],
    })
  }
  assert.equal(q.closed, true)
  assert.equal(q.limit, 45)
  p.handle(extension)
  assert.equal(q.limit, 55)
  assert.equal(q.closed, false)
  p.handle({ op: "extendtime", prob: 1, extend: "missing" })
  assert.equal(q.limit, 55)
})

test("one live frame emits a single state after all messages and controls have been applied", (t) => {
  const { p } = room(t)
  const frames = []
  p.on("state", () => frames.push([p.lesson.events.length, p.lesson.danmuEnabled, p.connection]))
  p.handle({
    op: "notification",
    danmu: true,
    notifications: [
      { text: "a" },
      { text: "b" },
    ],
  })
  p.handle({ op: "newdanmu", content: "c" })
  p.handle({ op: "lessonfinished" })
  assert.deepEqual(frames, [
    [2, true, "connected"],
    [3, true, "connected"],
    [4, null, "offline"],
  ])
  assert.equal(p.lesson.events[1].message, "弹幕：c")
})

test("a late sign-in receipt is discarded after logout and the next account starts independently", async (t) => {
  const { p } = room(t)
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let requests = 0
  p.request = async () => {
    requests++
    if (requests === 1) {
      started.resolve()
      await gate.promise
    }
    return {
      status: 200,
      headers: new Headers(),
      body: {
        code: 0,
        data: { classroomId: 71 },
      },
    }
  }
  const old = p.checkin("42")
  await started.promise
  p.logout()
  p.profile = { id: "8" }
  assert.equal((await p.checkin("42")).owner, "8")
  gate.resolve()
  await assert.rejects(old, { code: 409 })
  assert.equal((await p.checkin("42")).owner, "8")
  assert.equal(requests, 2)
})

test("the previous room closing or denying access cannot cancel entry into the next room", async (t) => {
  for (const event of [
    { op: "lessonfinished" },
    { op: "hello", status: false },
  ]) {
    const { p } = room(t)
    const gate = Promise.withResolvers()
    p.checkinForEntry = async () => gate.promise
    p.refreshPresentations = async () => {}
    p.connect = () => {
      p.connection = "connected"
    }
    const entering = p.enter("77")
    p.handle(event)
    assert.equal(p.connection, "offline")
    gate.resolve({ id: "77", owner: "7", classroomId: "11" })
    assert.equal((await entering).id, "77")
    assert.equal(p.connection, "connected")
  }
})

test("a partial timeline cannot undo a live time extension or add it twice", (t) => {
  const { p } = room(t)
  const question = {
    op: "unlockproblem",
    problem: { id: 1, type: 4, limit: 45 },
  }
  const extension = { op: "extendtime", prob: 1, extend: 10 }
  p.handle(question)
  p.handle(extension)
  for (const timeline of [
    [question],
    [question, extension],
    [extension],
    [question, extension],
  ]) {
    p.handle({ op: "hello", status: true, timeline })
    assert.equal(p.lesson.problems[0].limit, 55)
  }
  p.handle({
    op: "hello",
    status: true,
    timeline: [
      question,
      extension,
      { ...extension, extend: 5 },
    ],
  })
  assert.equal(p.lesson.problems[0].limit, 60)
})
