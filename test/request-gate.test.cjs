const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

function clockGate() {
  let time = Date.UTC(2026, 10, 17)
  const starts = []
  return {
    gate: createRequestGate({
      now: () => time,
      sleep: async (ms) => {
        time += ms
      },
    }),
    now: () => time,
    advance: ms => (time += ms),
    starts,
  }
}
test("all API work is serialized and start times are at least 500 ms apart", async () => {
  const c = clockGate()
  let release
  let active = 0
  let max = 0
  const work = () => {
    c.starts.push(c.now())
    active++
    max = Math.max(max, active)
    return new Promise(
      r =>
        (release = () => {
          active--
          r("ok")
        }),
    )
  }
  const a = c.gate.run({}, work)
  const b = c.gate.run({}, async () => {
    assert.equal(active, 0)
    c.starts.push(c.now())
    return "b"
  })
  assert.equal(active, 1)
  release()
  await Promise.all([a, b])
  assert.equal(max, 1)
  assert.equal(c.starts[1] - c.starts[0], 500)
})
test("identical inflight GETs merge but different headers and writes do not", async () => {
  const c = clockGate()
  let calls = 0
  let release
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async () => {
      calls++
      if (calls === 1)
        await new Promise(r => (release = r))
      return Response.json({
        code: 0,
        data: { value: 1 },
      })
    },
  })
  const a = p.request("/same")
  const b = p.request("/same")
  assert.equal(calls, 1)
  release()
  const [x, y] = await Promise.all([a, b])
  x.body.data.value = 8
  assert.equal(y.body.data.value, 1)
  await Promise.all([
    p.request("/same", {
      headers: { Authorization: "Bearer A" },
    }),
    p.request("/same", {
      headers: { Authorization: "Bearer B" },
    }),
    p.request("/same", { method: "POST", data: {} }),
    p.request("/same", { method: "POST", data: {} }),
  ])
  assert.equal(calls, 5)
})
test("429 cools the whole shared gate, respects Retry-After, and exponentially backs off", async () => {
  const c = clockGate()
  let calls = 0
  const request = () =>
    c.gate.run({}, async () => {
      calls++
      throw c.gate.rateLimited("120")
    })
  await assert.rejects(request(), e => e.code === 429 && e.retryAt === c.now() + 120000)
  await assert.rejects(request(), e => e.code === 429)
  assert.equal(calls, 1)
  c.advance(120000)
  await assert.rejects(
    c.gate.run({}, async () => {
      calls++
      throw c.gate.rateLimited(null)
    }),
    e => e.retryAt === c.now() + 120000,
  )
  assert.equal(calls, 2)
})
test("HTTP-date Retry-After is honored", () => {
  const c = clockGate()
  const until = c.now() + 600000
  const error = c.gate.rateLimited(new Date(until).toUTCString())
  assert.equal(error.retryAt, until)
})
test("account switches cancel queued writes before dispatch", async () => {
  const c = clockGate()
  let release
  const paths = []
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async (url) => {
      paths.push(url)
      if (url.endsWith("/slow"))
        await new Promise(r => (release = r))
      return Response.json({ code: 0 })
    },
  })
  const a = p.request("/slow")
  const b = p.request("/write", { method: "POST", data: {} })
  p.logout()
  release()
  await Promise.allSettled([a, b])
  assert.equal(paths.length, 1)
})
test("unauthenticated pauses queued writes; profile verification stays deadlock-free", async () => {
  const c = clockGate()
  const paths = []
  let release
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async (url) => {
      paths.push(url)
      if (url.endsWith("/bad")) {
        await new Promise(r => (release = r))
        return Response.json({ code: 401, msg: "unauthenticated" })
      }
      if (url.includes("user_info")) {
        return Response.json({
          data: {
            user_profile: { id: 7, name: "fixture" },
          },
        })
      }
      return Response.json({ code: 0 })
    },
  })
  p.profile = { id: "7" }
  p.cookies.set("sessionid", "fixture")
  const a = p.request("/bad")
  const b = p.request("/write", { method: "POST", data: {} })
  release()
  const result = await Promise.allSettled([a, b])
  assert(result.every(x => x.status === "rejected"))
  assert.equal(result[0].reason.code, 403)
  assert(!paths.some(u => u.endsWith("/write")))
  assert.equal(p.profile.id, "7")
  await p.request("/after")
  assert(paths.some(u => u.endsWith("/after")))
})
test("exam 10011 pauses the session without replaying writes", async () => {
  const c = clockGate()
  let calls = 0
  const p = new Platform({ requestGate: c.gate })
  const exam = new ExamClient(
    p,
    {},
    {
      fetcher: async () => {
        calls++
        return Response.json({ errcode: 10011 })
      },
    },
  )
  p.profile = { id: "7" }
  exam.owner = "7"
  exam.origin = "https://examination.xuetangx.com"
  exam.examId = "11"
  await assert.rejects(
    exam.transport("/exam_room/answer_problem", { method: "POST", data: {}, json: true }),
    e => e.code === 10011,
  )
  await assert.rejects(
    exam.transport("/exam_room/show_paper", { json: true }),
    e => e.code === 10011,
  )
  assert.equal(calls, 1)
})
test("exam and main requests share the same cooldown", async () => {
  const c = clockGate()
  let main = 0
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async () => {
      main++
      return Response.json({ code: 0 })
    },
  })
  p.profile = { id: "7" }
  const exam = new ExamClient(
    p,
    {},
    {
      fetcher: async () =>
        new Response("", {
          status: 429,
          headers: { "Retry-After": "180" },
        }),
    },
  )
  exam.origin = "https://examination.xuetangx.com"
  exam.examId = "11"
  await assert.rejects(
    exam.transport("/exam_room/show_paper", { json: true }),
    e => e.code === 429,
  )
  await assert.rejects(p.request("/anything"), e => e.code === 429)
  assert.equal(main, 0)
})
test("queued writes recheck the deadline immediately before dispatch", async () => {
  const c = clockGate()
  let release
  let writes = 0
  const p = new Platform({ requestGate: c.gate })
  p.profile = { id: "7" }
  const exam = new ExamClient(
    p,
    {},
    {
      fetcher: async () => {
        writes++
        return Response.json({ errcode: 0, data: {} })
      },
    },
  )
  exam.origin = "https://examination.xuetangx.com"
  exam.examId = "11"
  let expired = false
  exam.beforeWrite = () => {
    if (expired)
      throw new Error("expired")
  }
  const hold = c.gate.run({}, () => new Promise(r => (release = r)))
  const write = exam.transport("/exam_room/answer_problem", {
    method: "POST",
    data: {},
    json: true,
  })
  expired = true
  release()
  await hold
  await assert.rejects(write, /expired/)
  assert.equal(writes, 0)
})
test("an unsent start blocked by cooldown does not claim ownership", async () => {
  const c = clockGate()
  const p = new Platform({ requestGate: c.gate })
  p.profile = { id: "7" }
  const exam = new ExamClient(p, {})
  exam.examId = "11"
  exam.origin = "https://examination.xuetangx.com"
  exam.cover = async () => ({
    result: { status: 0 },
  })
  exam.login = async () => {}
  c.gate.rateLimited(null)
  await assert.rejects(exam.start(), e => e.code === 429)
  assert.equal(exam.startRequested, false)
})
test("queued urgent writes run before pending background reads", async () => {
  const c = clockGate()
  const order = []
  let release
  const a = c.gate.run({}, () => new Promise(r => (release = r)))
  const b = c.gate.run({}, async () => order.push("read"))
  const d = c.gate.run({ priority: true }, async () => order.push("write"))
  release()
  await Promise.all([a, b, d])
  assert.deepEqual(order, ["write", "read"])
})
test("closed classroom questions are not posted after waiting in the queue", async () => {
  const c = clockGate()
  let release
  let writes = 0
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async () => {
      writes++
      return Response.json({ code: 0 })
    },
  })
  p.profile = { id: "7" }
  p.lesson = {
    id: "42",
    bearer: "fixture",
    problems: [
      {
        id: "1",
        type: 1,
        options: [
          { label: "A" },
        ],
      },
    ],
  }
  const hold = c.gate.run({}, () => new Promise(r => (release = r)))
  const answer = p.answer({
    problemId: "1",
    result: ["A"],
  })
  p.lesson.problems[0].closed = true
  release()
  await hold
  await assert.rejects(answer, /收题/)
  assert.equal(writes, 0)
})
test("later identical GET requests remain fresh after the inflight request completes", async () => {
  const c = clockGate()
  let calls = 0
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async () => Response.json({ code: 0, data: ++calls }),
  })
  assert.equal((await p.request("/same")).body.data, 1)
  assert.equal((await p.request("/same")).body.data, 2)
})
test("local API preserves cooldown details and blocks a second upstream request", async (t) => {
  const { createServer } = require("../server.cjs")
  let calls = 0
  const p = new Platform({
    requestGate: createRequestGate({ intervalMs: 0 }),
    fetcher: async () => {
      calls++
      return new Response("", {
        status: 429,
        headers: { "Retry-After": "120" },
      })
    },
  })
  p.profile = { id: "7" }
  const app = createServer({ port: 0, platform: p })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  const headers = { "X-Local-Token": boot.token }
  for (let i = 0; i < 2; i++) {
    const r = await fetch(`${origin}/api/lessons`, { headers })
    assert.equal(r.status, 429)
    assert(Number(r.headers.get("Retry-After")) >= 119)
    assert(Number.isFinite((await r.json()).retryAt))
  }
  assert.equal(calls, 1)
})
test("manual QR login can recover an auth-paused account while still respecting the gate", async () => {
  const c = clockGate()
  const p = new Platform({
    requestGate: c.gate,
    fetcher: async url =>
      url.includes("pre-info")
        ? Response.json({
            code: 0,
            data: { token: "fixture" },
          })
        : url.endsWith("/api/v3/user/login")
          ? Response.json(
              {
                code: 0,
                data: { user_id: 7 },
              },
              {
                headers: { "Set-Cookie": "sessionid=renewed" },
              },
            )
          : Response.json({
              data: {
                user_profile: { id: 7, name: "fixture" },
              },
            }),
  })
  c.gate.pauseAuth(p.requestScope())
  await p.qr()
  const result = await p.poll()
  assert.equal(result.status, "logged-in")
  assert.equal(p.profile.id, "7")
  assert.doesNotThrow(() =>
    c.gate.assert({
      scope: p.requestScope(),
    }),
  )
})
