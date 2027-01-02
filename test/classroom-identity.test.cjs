"use strict"
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { Connections } = require("../lib/connections.cjs")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")
const { createServer } = require("../server.cjs")

const turn = () => new Promise(resolve => setImmediate(resolve))
const first = {
  id: "7",
  type: 1,
  body: "First",
  bullets: ["right", "wrong"],
}
const second = {
  ...first,
  body: "Second",
  bullets: ["wrong", "right"],
}
function deck(problem) {
  return {
    slides: [
      { id: "slide", cover: `${problem.body}.png`, problem },
    ],
  }
}
function publish(problem = first, pres = "A", dt = 1700000000) {
  return {
    op: "unlockproblem",
    problem: {
      ...problem,
      pres,
      dt,
      si: 1,
      cover: `${problem.body}.png`,
    },
  }
}

function classroom(t) {
  const posts = []
  const decks = new Map([
    [
      "A",
      deck(first),
    ],
    [
      "B",
      deck(second),
    ],
  ])
  const p = new Platform({
    requestGate: createRequestGate({ intervalMs: 0 }),
    socketFactory: () =>
      Object.assign(new EventEmitter(), {
        readyState: 1,
        send() {},
        ping() {},
        terminate() {
          this.close()
        },
        close() {
          this.readyState = 3
          this.emit("close")
        },
      }),
    fetcher: async (url, options) => {
      assert.equal(new URL(url).pathname, "/api/v3/lesson/problem/answer")
      assert.equal(options.method, "POST")
      posts.push(JSON.parse(options.body))
      return Response.json({ code: 0 })
    },
  })
  p.profile = { id: "1" }
  p.lesson = {
    id: "2",
    owner: "1",
    classroomId: "3",
    token: "synthetic",
    bearer: "synthetic",
    events: [],
    slides: [],
    presentations: [],
    problems: [],
    presentationId: "A",
    teacherPresentationId: "A",
  }
  p.fetchPresentation = async (_, id) => decks.get(id)
  const open = () => {
    p.connect()
    p.ws.emit("open")
  }
  const hello = () => p.ws.emit("message", JSON.stringify({ op: "hello", status: true }))
  open()
  hello()
  t.after(() => p.disconnect())
  return { p, posts, decks, open, hello }
}

async function service(t, { submit = "on", solve, desktopAlerts } = {}) {
  const fixture = classroom(t)
  const { p } = fixture
  const calls = []
  t.mock.method(Connections.prototype, "solve", async (problem) => {
    calls.push(problem.body)
    if (solve)
      return solve(problem)
    return {
      answers: [problem.options.find(item => item.content === "right").label],
    }
  })
  const app = createServer({
    port: 0,
    platform: p,
    desktopAlerts,
    getAutomationSettings: () => ({
      automation: true,
      courseAIPolicies: {
        1: {
          3: { generate: "on", submit },
        },
      },
    }),
  })
  const base = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const { token } = await fetch(`${base}/api/bootstrap`).then(response => response.json())
  const api = async (path, body) => {
    const response = await fetch(`${base}/api/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Local-Token": token },
      body: JSON.stringify({
        owner: "1",
        lessonId: "2",
        problemId: "7",
        ...body,
      }),
    })
    return { status: response.status, body: await response.json() }
  }
  const state = () => app.state().lesson
  const current = () => {
    const { problems, slides } = state()
    const live = problems[0]
    return { dt: live?.dt, questionRevision: (live || slides[0].problem).questionRevision }
  }
  const automatic = () =>
    api("ai/solve", {
      ...current(),
      automatic: true,
      submit: true,
    })
  return {
    ...fixture,
    canRestart: app.canRestart,
    calls,
    api,
    state,
    current,
    automatic,
  }
}

test("leaving cancels pending classroom timers before a restart is considered", async (t) => {
  const { p, automatic, api, posts, canRestart } = await service(t, { submit: "5min" })
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  p.handle(publish())
  assert.equal((await automatic()).status, 200)
  assert.equal(canRestart(), false)
  assert.equal((await api("leave", {})).status, 200)
  assert.equal(canRestart(), true)
  t.mock.timers.tick(300000)
  assert.equal(canRestart(), true)
  assert.deepEqual(posts, [])
})

test("browser deck preference is scoped to the current account and room", async (t) => {
  const { p, api, state } = await service(t)
  const follow = body => api("room/follow", body)
  assert.equal((await follow({ followTeacher: "no" })).status, 400)
  assert.equal((await follow({ followTeacher: false })).status, 200)
  assert.equal((await follow({ owner: "other", followTeacher: true })).status, 409)
  assert.equal((await follow({ lessonId: "old", followTeacher: true })).status, 409)
  await p.presentation("B")
  p.handle({ op: "slidenav", pres: "A", si: 2 })
  await turn()
  assert.equal(state().presentationId, "B")
  assert.equal(state().teacherPresentationId, "A")
  assert.equal(state().teacherPage, 1)
  assert.equal((await follow({ followTeacher: true })).status, 200)
  p.handle({ op: "slidenav", pres: "A", si: 1 })
  await turn()
  assert.equal(state().presentationId, "A")
  assert.equal(state().teacherPage, 0)
})

test("resuming follow cannot replace a newer teacher frame with a late download", async (t) => {
  const { p, api, state, decks } = await service(t)
  await p.presentation("B")
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const reads = []
  p.fetchPresentation = async (_, id) => {
    reads.push(id)
    entered.resolve()
    await release.promise
    return decks.get(id)
  }
  const resume = () => api("presentation", { id: "A", following: true })
  const loading = resume()
  try {
    await Promise.race([entered.promise, loading])
    p.handle({ op: "slidenav", pres: "B", si: 1 })
  }
  finally {
    release.resolve()
  }
  assert.equal((await loading).status, 200)
  assert.equal(state().teacherPresentationId, "B")
  assert.equal(state().presentationId, "B")
  // If the frame beat the HTTP request, there is nothing left to download.
  assert.equal((await resume()).status, 200)
  assert.deepEqual(reads, ["A"])
  assert.equal(state().presentationId, "B")
  assert.equal((await api("presentation", { id: "A" })).status, 200)
  assert.equal(state().presentationId, "A")
})

test("switching same-number previews separates model results and returning to the first preview restores it", async (t) => {
  const { p, api, state, calls, current, automatic, posts } = await service(t)
  await p.presentation("A")
  const a = current()
  assert.ok(a.questionRevision)
  assert.deepEqual((await api("ai/solve", a)).body.answers, ["A"])
  await p.presentation("B")
  const b = current()
  assert.notEqual(a.questionRevision, b.questionRevision)
  assert.deepEqual(state().aiAnswers, [])
  assert.equal((await api("ai/solve", a)).status, 409)
  assert.deepEqual((await api("ai/solve", b)).body.answers, ["B"])
  await p.presentation("A")
  assert.equal(current().questionRevision, a.questionRevision)
  assert.deepEqual(state().aiAnswers[0].result.answers, ["A"])
  p.handle(publish({ id: "7", type: 1, bullets: 2 }))
  assert.equal(current().questionRevision, a.questionRevision)
  assert.deepEqual((await automatic()).body.answers, ["A"])
  assert.deepEqual(calls, ["First", "Second"])
  assert.deepEqual(posts, [])
})

test("a same-time replacement invalidates the earlier delayed submission and both stale API requests", async (t) => {
  const { p, current, state, automatic, posts, api, calls } = await service(t, { submit: "1min" })
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  p.handle(publish())
  const stale = current()
  assert.deepEqual((await automatic()).body.answers, ["A"])
  p.handle(publish(second, "B"))
  assert.equal(current().dt, stale.dt)
  assert.notEqual(current().questionRevision, stale.questionRevision)
  assert.deepEqual(state().aiAnswers, [])
  for (const path of ["answer", "ai/solve"]) {
    assert.equal(
      (
        await api(path, {
          ...stale,
          result: ["A"],
        })
      ).status,
      409,
    )
    assert.equal(
      (
        await api(path, {
          dt: stale.dt,
          result: ["A"],
        })
      ).status,
      409,
    )
  }
  t.mock.timers.tick(60000)
  await turn()
  assert.deepEqual(posts, [])
  assert.deepEqual((await automatic()).body.answers, ["B"])
  t.mock.timers.tick(60000)
  await turn()
  assert.deepEqual(calls, ["First", "Second"])
  assert.deepEqual(posts, [
    {
      problemId: "7",
      dt: 1700000000,
      problemType: 1,
      result: ["B"],
    },
  ])
  assert.deepEqual(state().problems[0].submittedAnswer, ["B"])
})

test("a deck revision changes known option meanings even if the question body and timestamp stay fixed", async (t) => {
  const { p, current, state, automatic, posts, decks } = await service(t, { submit: "1min" })
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  await p.presentation("A")
  p.handle(publish())
  const initial = current()
  await automatic()
  decks.set("A", deck({ ...first, bullets: second.bullets }))
  p.handle({ op: "presentationupdated", pres: "A" })
  await turn()
  assert.notEqual(current().questionRevision, initial.questionRevision)
  assert.equal(state().problems[0].options[1].content, "right")
  assert.deepEqual(state().aiAnswers, [])
  t.mock.timers.tick(60000)
  await turn()
  assert.deepEqual(posts, [])
})

test("only a distinct picture path invalidates an unanswered image-only question", async (t) => {
  const { p, decks, posts, calls, current, automatic, state } = await service(t, {
    submit: "1min",
    solve: problem => ({
      answers: [
        problem.cover.includes("/first.png")
          ? "A"
          : "B",
      ],
    }),
  })
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  const picture = async (cover) => {
    decks.set("A", {
      slides: [
        {
          id: "slide",
          cover,
          problem: { id: "7", type: 1, bullets: 2 },
        },
      ],
    })
    await p.presentation("A")
  }
  await picture("https://cdn1.example.test/first.png?signature=1")
  p.handle({
    op: "unlockproblem",
    prob: "7",
    pres: "A",
    dt: 1700000000,
  })
  const firstRevision = current().questionRevision
  assert.deepEqual((await automatic()).body.answers, ["A"])
  await picture("https://cdn2.example.test/first.png?signature=2")
  assert.equal(current().questionRevision, firstRevision)
  assert.deepEqual((await automatic()).body.answers, ["A"])
  assert.equal(calls.length, 1)
  await picture("https://cdn2.example.test/second.png?signature=3")
  const secondRevision = current().questionRevision
  assert.notEqual(secondRevision, firstRevision)
  assert.deepEqual(state().aiAnswers, [])
  t.mock.timers.tick(60000)
  await turn()
  assert.deepEqual(posts, [])
  await automatic()
  t.mock.timers.tick(60000)
  await turn()
  assert.deepEqual(
    posts.map(post => post.result),
    [
      ["B"],
    ],
  )
  await picture("https://cdn2.example.test/third.png?signature=4")
  assert.equal(current().questionRevision, secondRevision)
  assert.deepEqual(state().problems[0].submittedAnswer, ["B"])
  await automatic()
  t.mock.timers.tick(60000)
  await turn()
  assert.equal(posts.length, 1)
  assert.equal(calls.length, 2)
})

test("a replay, clock change or richer metadata keeps a submitted question and its cached answer", async (t) => {
  const { p, posts, current, state, calls, automatic } = await service(t)
  p.handle(publish())
  const initial = current()
  assert.equal((await automatic()).body.submitted, true)
  p.handle(publish({ id: "7", type: 1, bullets: 2 }, "A", 1700000001))
  await p.presentation("A")
  p.handle({ op: "extendtime", prob: "7", extend: 15 })
  p.handle({
    op: "showpresentation",
    pres: "A",
    timeline: [
      publish(second, "B", 1700000001),
      publish(first, "A", 1700000001),
    ],
  })
  assert.notEqual(current().dt, initial.dt)
  assert.equal(current().questionRevision, initial.questionRevision)
  assert.deepEqual(state().problems[0].submittedAnswer, ["A"])
  assert.deepEqual(state().aiAnswers[0].result.answers, ["A"])
  await automatic()
  assert.equal(posts.length, 1)
  assert.equal(calls.length, 1)
})

test("a phone answer read for the old version cannot complete its replacement", async (t) => {
  const { p } = classroom(t)
  const pending = Promise.withResolvers()
  p.handle(publish())
  const old = p.lesson.problems[0]
  p.fetchPresentation = () => pending.promise
  const read = p.syncLessonAnswers(p.lesson, p.lessonAnswerSync, true)
  p.handle(publish(second, "A", 1700000001))
  pending.resolve(
    deck({
      ...first,
      Result: ["A"],
    }),
  )
  await read
  await p.syncLessonAnswers(p.lesson, p.lessonAnswerSync, true)
  const current = p.lesson.problems[0]
  assert.notEqual(old, current)
  assert.equal(current.submitted, false)
  assert.equal(current.submittedAnswer, undefined)
  p.fetchPresentation = async () =>
    deck({
      ...second,
      Result: ["B"],
    })
  await p.syncLessonAnswers(p.lesson, p.lessonAnswerSync, true)
  assert.deepEqual(current.submittedAnswer, ["B"])
})

test("an incomplete preview cannot reattach a superseded revision or its confirmed answer", async (t) => {
  const { p, decks, posts } = classroom(t)
  decks.set("A", deck({ id: "7", type: 1, bullets: 2 }))
  await p.presentation("A")
  const revision = p.lesson.slides[0].problem.questionRevision
  p.handle(publish())
  assert.equal(p.lesson.problems[0].questionRevision, revision)
  await p.answer({
    problemId: "7",
    result: ["A"],
  })
  p.handle(publish(second))
  const live = p.lesson.problems[0]
  assert.notEqual(live.questionRevision, revision)
  assert.equal(live.submitted, false)
  assert.equal(live.submittedAnswer, undefined)
  decks.set("A", deck(first))
  await p.presentation("A")
  assert.equal(p.lesson.problems[0], live)
  assert.equal(live.body, "Second")
  assert.deepEqual(
    posts.map(request => request.result),
    [
      ["A"],
    ],
  )
})

test("a successful late receipt cannot mark a replacement with the same timestamp submitted", async (t) => {
  const { p } = classroom(t)
  const started = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  p.fetcher = async () => {
    started.resolve()
    return receipt.promise
  }
  p.handle(publish())
  const answer = p.answer({
    problemId: "7",
    result: ["A"],
  })
  await started.promise
  p.handle(publish(second))
  receipt.resolve(Response.json({ code: 0 }))
  await assert.rejects(answer, { code: 409 })
  assert.equal(p.lesson.problems[0].submitted, false)
})

test("a sparse repeat after deck navigation keeps the original timestamp, deck and answer", async (t) => {
  const { p } = classroom(t)
  p.handle(publish())
  const { dt, questionRevision } = p.lesson.problems[0]
  await p.answer({
    problemId: "7",
    result: ["A"],
  })
  p.handle({ op: "slidenav", pres: "B", si: 1 })
  await turn()
  p.handle({
    op: "unlockproblem",
    prob: "7",
    problemType: 1,
    bullets: 2,
  })
  const live = p.lesson.problems[0]
  assert.equal(p.lesson.presentationId, "B")
  assert.equal(live.presentationId, "A")
  assert.equal(live.dt, dt)
  assert.equal(live.questionRevision, questionRevision)
  assert.deepEqual(live.submittedAnswer, ["A"])
})

test("a same-number replacement while a write is queued discards the old request before dispatch", async (t) => {
  const { p, posts } = classroom(t)
  const release = Promise.withResolvers()
  const busy = p.requestGate.run({}, () => release.promise)
  p.handle(publish())
  const old = p.answer({
    problemId: "7",
    result: ["A"],
  })
  p.handle(publish(second))
  release.resolve()
  await busy
  await assert.rejects(old, { code: 409 })
  assert.deepEqual(posts, [])
  await p.answer({
    problemId: "7",
    result: ["B"],
  })
  assert.deepEqual(
    posts.map(request => request.result),
    [
      ["B"],
    ],
  )
})

test("automatic submissions need both a live socket and a confirmed classroom handshake", async (t) => {
  const { p, open, hello, posts } = classroom(t)
  p.handle(publish())
  const send = () =>
    p.answer(
      {
        problemId: "7",
        result: ["A"],
      },
      { automatic: true },
    )
  p.ws.close()
  await assert.rejects(send(), { code: 409 })
  open()
  await assert.rejects(send(), { code: 409 })
  assert.deepEqual(posts, [])
  hello()
  assert.equal((await send()).accepted, true)
  assert.equal(posts.length, 1)
})

test("a failed delayed submission notifies the desktop after the answer response", async (t) => {
  const events = []
  const desktopAlerts = {
    setOwner() {},
    report: (...data) => events.push(data),
  }
  const { p, automatic } = await service(t, { submit: "1min", desktopAlerts })
  t.mock.method(p, "answer", async () => {
    throw new Error("private classroom response")
  })
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  p.handle(publish())
  assert.deepEqual((await automatic()).body.answers, ["A"])
  assert.deepEqual(events, [])
  t.mock.timers.tick(60000)
  await turn()
  assert.deepEqual(events, [
    ["answer-submit", true, "7"],
  ])
})

for (const mode of ["offline", "handshaking", "reconnected"]) {
  test(`an earlier delayed answer is never sent while ${mode}`, async (t) => {
    const { p, open, hello, automatic, posts, calls } = await service(t, { submit: "1min" })
    t.mock.timers.enable({
      apis: ["setTimeout"],
    })
    p.handle(publish())
    assert.deepEqual((await automatic()).body.answers, ["A"])
    p.ws.close()
    clearTimeout(p.reconnect)
    if (mode !== "offline")
      open()
    if (mode === "reconnected")
      hello()
    clearTimeout(p.helloTimer)
    t.mock.timers.tick(60000)
    await turn()
    assert.equal(
      p.connection,
      { offline: "offline", handshaking: "connecting", reconnected: "connected" }[mode],
    )
    assert.deepEqual(posts, [])
    await automatic()
    assert.equal(calls.length, 1)
    assert.deepEqual(posts, [])
  })
}

test("a model started before hello or before a disconnect cannot submit after a later hello", async (t) => {
  for (const mode of ["handshake", "disconnect"]) {
    await t.test(mode, async (t) => {
      const started = Promise.withResolvers()
      const finish = Promise.withResolvers()
      const { p, open, hello, automatic, posts } = await service(t, {
        solve: () => {
          started.resolve()
          return finish.promise
        },
      })
      p.handle(publish())
      if (mode === "handshake") {
        p.ws.close()
        open()
      }
      const pending = automatic()
      await started.promise
      if (mode === "disconnect") {
        p.ws.close()
        open()
      }
      hello()
      finish.resolve({
        answers: ["A"],
      })
      assert.deepEqual((await pending).body.answers, ["A"])
      assert.deepEqual(posts, [])
    })
  }
})
