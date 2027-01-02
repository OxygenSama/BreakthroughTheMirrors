const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { Connections } = require("../lib/connections.cjs")
const { createServer } = require("../server.cjs")

async function fixture(t, type = 1) {
  const platform = new EventEmitter()
  platform.logout = () => {}
  platform.profile = { id: "7" }
  platform.connection = "offline"
  platform.lesson = {
    id: "9",
    classroomId: "42",
    problems: ["1", "2"].map(id => ({
      id,
      type,
      options: [
        { label: "A" },
      ],
      cover: "https://qn-scd1.yuketang.cn/fixture.png",
    })),
  }
  platform.publicLesson = () => platform.lesson
  platform.cookie = () => ""
  let submissions = 0
  let settings = {
    automation: true,
    aiGenerate: false,
    aiSubmit: false,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "off" },
      },
    },
  }
  platform.answer = async () => submissions++
  let solve = async () => ({
    answers: ["A"],
  })
  let calls = 0
  const original = Connections.prototype.solve
  Connections.prototype.solve = async (...args) => {
    calls++
    return solve(...args)
  }
  const app = createServer({
    port: 0,
    platform,
    getAutomationSettings: () => settings,
  })
  const origin = await app.start()
  t.after(async () => {
    Connections.prototype.solve = original
    await new Promise((resolve) => {
      app.server.close(resolve)
      app.server.closeAllConnections()
    })
  })
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  return {
    setSettings: value => (settings = value),
    setSolve: value => (solve = value),
    get submissions() {
      return submissions
    },
    get calls() {
      return calls
    },
    post: async (data, route = "solve") => {
      const r = await fetch(`${origin}/api/ai/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Token": boot.token },
        body: JSON.stringify({
          owner: "7",
          lessonId: "9",
          problemId: "1",
          automatic: true,
          ...data,
        }),
      })
      return { status: r.status, body: await r.json() }
    },
  }
}
test("server enforces the independent course submission policy and the master switch", async (t) => {
  const f = await fixture(t)
  let r = await f.post({ submit: true })
  assert.equal(r.status, 200)
  assert.equal(f.calls, 1)
  assert.equal(f.submissions, 0)
  f.setSettings({
    automation: true,
    aiGenerate: false,
    aiSubmit: false,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "on" },
      },
    },
  })
  r = await f.post({ problemId: "2", submit: true })
  assert.equal(r.body.submitted, true)
  assert.equal(f.submissions, 1)
  f.setSettings({ automation: false, aiGenerate: true, aiSubmit: true })
  r = await f.post({ submit: true })
  assert.equal(r.status, 400)
  assert.equal(f.calls, 2)
})
test("automatic generation for a fill-in question returns answers without submitting them", async (t) => {
  const f = await fixture(t, 4)
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "on" },
      },
    },
  })
  f.setSolve(async () => ({
    answers: ["Mapleton", "parks"],
  }))
  const { status, body } = await f.post({ submit: true })
  assert.equal(status, 200)
  assert.deepEqual(body.answers, ["Mapleton", "parks"])
  assert.equal(f.submissions, 0)
})
test("turning submission off while a model is running prevents the later write", async (t) => {
  const f = await fixture(t)
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "on" },
      },
    },
  })
  let release, started
  const ready = new Promise(resolve => (started = resolve))
  f.setSolve(() => {
    started()
    return new Promise(resolve => (release = resolve))
  })
  const pending = f.post({ submit: true })
  await ready
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "off" },
      },
    },
  })
  release({
    answers: ["A"],
  })
  assert.equal((await pending).status, 200)
  assert.equal(f.submissions, 0)
})

test("classroom AI failures return the full explanation and the actual search outcome", async (t) => {
  const f = await fixture(t)
  const detail = `未能确定答案：${"还缺少视频转写。\n".repeat(24)}请核对完整原文。`
  f.setSolve(async (_problem, { onSearch }) => {
    onSearch("searching")
    onSearch("empty")
    throw new Error(detail)
  })
  const response = await f.post({ automatic: false })
  assert.equal(response.status, 400)
  assert.equal(response.body.error, detail)
  assert.equal(response.body.searchStatus, "empty")
  f.setSolve(async () => ({
    answers: ["A"],
  }))
  const retry = await f.post({ automatic: false })
  assert.equal(retry.status, 200)
  assert.deepEqual(retry.body.answers, ["A"])
  assert.equal(f.calls, 2)
  assert.equal(f.submissions, 0)
})

test("a classroom supplement revises the cached answer only after success and never submits", async (t) => {
  const f = await fixture(t, 4)
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "on" },
      },
    },
  })
  f.setSolve(async () => ({
    answers: ["old"],
  }))
  assert.deepEqual((await f.post({ automatic: false })).body.answers, ["old"])
  const supplement = { image: "data:image/png;base64,AAAA", note: "补充说明" }
  const request = {
    automatic: false,
    owner: "7",
    lessonId: "9",
    submit: true,
    supplement,
  }
  const stale = await f.post({ ...request, lessonId: "8" })
  assert.equal(stale.status, 409)
  assert.match(stale.body.error, /切换/)
  assert.equal(f.calls, 1)
  f.setSolve(async () => {
    throw new Error("暂时无法识别图片")
  })
  assert.equal((await f.post(request)).status, 400)
  assert.deepEqual((await f.post({ automatic: false })).body.answers, ["old"])
  f.setSolve(async (_problem, options) => {
    assert.deepEqual(options.supplement, supplement)
    return {
      answers: ["new"],
    }
  })
  assert.deepEqual((await f.post(request)).body.answers, ["new"])
  assert.deepEqual((await f.post({ automatic: false })).body.answers, ["new"])
  assert.equal(f.calls, 3)
  assert.equal(f.submissions, 0)
})

test("legacy global AI flags cannot enable an unlisted course", async (t) => {
  const f = await fixture(t)
  f.setSettings({
    automation: true,
    aiGenerate: true,
    aiSubmit: true,
    courseAIPolicies: {},
  })
  const r = await f.post({ submit: true })
  assert.equal(r.status, 400)
  assert.equal(f.calls, 0)
  assert.equal(f.submissions, 0)
})

test("classroom submission waits for the course delay and rechecks its setting at the deadline", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  const setMode = submit =>
    f.setSettings({
      automation: true,
      courseAIPolicies: {
        7: {
          42: { generate: "on", submit },
        },
      },
    })
  setMode("1min")
  assert.equal((await f.post({ submit: true })).status, 200)
  t.mock.timers.tick(59999)
  assert.equal(f.submissions, 0)
  t.mock.timers.tick(1)
  assert.equal(f.submissions, 1)
  setMode("5min")
  assert.equal((await f.post({ problemId: "2", submit: true })).status, 200)
  t.mock.timers.tick(299999)
  assert.equal(f.submissions, 1)
  setMode("off")
  t.mock.timers.tick(1)
  assert.equal(f.submissions, 1)
  assert.equal(f.calls, 2)
})

test("deleting the model cancels a queued classroom submission even if another model is available", async (t) => {
  const f = await fixture(t)
  const { body } = await f.post({ model: "other", url: "https://other.invalid" }, "config")
  const chosen = await f.post({ model: "chosen", url: "https://chosen.invalid" }, "config")
  assert.ok(body.activeId && chosen.body.activeId)
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "1min" },
      },
    },
  })
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  assert.equal((await f.post({ submit: true })).status, 200)
  assert.equal((await f.post({ id: chosen.body.activeId }, "delete")).body.activeId, body.activeId)
  t.mock.timers.tick(60000)
  assert.equal(f.submissions, 0)
})

test("classroom automation dispatches the per-course model and model changes prevent delayed submission", async (t) => {
  const first = "11111111-1111-4111-8111-111111111111"
  const second = "22222222-2222-4222-8222-222222222222"
  const original = Connections.prototype.forModel
  let selected, release, started
  Connections.prototype.forModel = function (id) {
    selected = id
    return {
      solve: () => {
        started()
        return new Promise(resolve => (release = resolve))
      },
    }
  }
  t.after(() => (Connections.prototype.forModel = original))
  const f = await fixture(t)
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: first, submit: "on" },
      },
    },
  })
  const ready = new Promise(resolve => (started = resolve))
  const pending = f.post({ submit: true })
  await ready
  assert.equal(selected, first)
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: second, submit: "on" },
      },
    },
  })
  release({
    answers: ["A"],
  })
  assert.equal((await pending).status, 200)
  assert.equal(f.submissions, 0)
})

test("upload cancels an active auto-solve and ignores its late result", async (t) => {
  const f = await fixture(t, 4)
  let started, release, oldSignal
  const ready = new Promise(resolve => (started = resolve))
  f.setSolve((_problem, { signal, supplement }) => {
    if (supplement) {
      return Promise.resolve({
        answers: ["from image"],
      })
    }
    oldSignal = signal
    return new Promise((resolve) => {
      release = resolve
      started()
    })
  })
  const old = f.post({ submit: true })
  await ready
  const image = await f.post({
    automatic: false,
    owner: "7",
    lessonId: "9",
    supplement: { image: "data:image/png;base64,AAAA" },
  })
  assert.equal(oldSignal.aborted, true)
  release({
    answers: ["stale"],
  })
  assert.match((await old).body.error, /已切换到新图片/)
  assert.deepEqual(image.body.answers, ["from image"])
  assert.deepEqual((await f.post({ automatic: false })).body.answers, ["from image"])
  assert.equal(f.submissions, 0)
})

test("upload invalidates a pending automatic submission for a completed answer", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  f.setSettings({
    automation: true,
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "1min" },
      },
    },
  })
  assert.equal((await f.post({ submit: true })).status, 200)
  assert.equal(
    (
      await f.post({
        automatic: false,
        owner: "7",
        lessonId: "9",
        supplement: { image: "data:image/png;base64,AAAA" },
      })
    ).status,
    200,
  )
  t.mock.timers.tick(60000)
  assert.equal(f.submissions, 0)
})
