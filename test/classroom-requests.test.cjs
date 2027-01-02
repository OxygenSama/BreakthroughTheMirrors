const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")
const { createServer } = require("../server.cjs")

async function start(t, options) {
  const app = createServer({ port: 0, ...options })
  const address = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const initial = await fetch(`${address}/api/bootstrap`).then(res => res.json())
  async function api(route, input) {
    const response = await fetch(`${address}/api${route}`, {
      method: input === undefined
        ? "GET"
        : "POST",
      headers: { "X-Local-Token": initial.token, "Content-Type": "application/json" },
      ...(input === undefined
        ? {}
        : {
            body: JSON.stringify(input),
          }),
    })
    return { code: response.status, data: await response.json() }
  }
  return { api }
}

test("queued check-ins respect the latest preference and share one request with manual entry", async (t) => {
  for (const action of [
    "disable",
    "delay",
    "unchanged",
    "manual",
    "logout",
  ]) {
    const queued = Promise.withResolvers()
    const release = Promise.withResolvers()
    const requestGate = createRequestGate({
      now: () => 0,
      sleep: () => {
        queued.resolve()
        return release.promise
      },
    })
    await requestGate.run({}, async () => {})
    const calls = []
    const platform = new Platform({
      requestGate,
      fetcher: async (url, options) => {
        calls.push([new URL(url).pathname, JSON.parse(options.body).lessonId])
        return Response.json({
          code: 0,
          data: { lessonToken: "example", classroomId: "10" },
        })
      },
    })
    platform.profile = { id: "7" }
    const settings = { checkin: "immediate", delayedCheckin: false }
    const { api } = await start(t, {
      platform,
      getAutomationSettings: () => settings,
    })
    const result = api("/checkin", { id: "42", owner: "7", delayed: false })
    await queued.promise
    if (action === "disable" || action === "manual")
      settings.checkin = "off"
    if (action === "delay")
      settings.delayedCheckin = true
    if (action === "manual") {
      platform.refreshPresentations = async () => {}
      platform.connect = () => {}
      const enter = platform.enter.bind(platform)
      platform.enter = (id) => {
        const pending = enter(id)
        release.resolve()
        return pending
      }
      const entry = await api("/enter", { owner: "7", id: "42" }).finally(release.resolve)
      assert.equal(entry.code, 200)
      assert.equal(entry.data.lesson.id, "42")
    }
    else if (action === "logout") {
      const logout = await api("/logout", { owner: "7" }).finally(release.resolve)
      assert.equal(logout.code, 200)
      assert.notEqual((await result).code, 200)
      assert.deepEqual(calls, [])
      continue
    }
    else {
      release.resolve()
    }
    const response = await result
    const cancelled = action === "disable" || action === "delay"
    assert.deepEqual(calls, cancelled
      ? []
      : [
          ["/api/v3/lesson/checkin", "42"],
        ], action)
    assert.equal(response.code, 200)
    assert.deepEqual(response.data, cancelled
      ? { accepted: false, cancelled: true }
      : { accepted: true })
  }
})

test("stale leave and deck controls cannot change the current classroom", async (t) => {
  const platform = new Platform({
    fetcher: async () => assert.fail("unexpected request"),
  })
  platform.profile = { id: "7" }
  platform.lesson = {
    id: "42",
    presentationId: "first",
    slides: [],
    problems: [],
    events: [],
  }
  const changed = []
  platform.presentation = async id => changed.push(id)
  const { api } = await start(t, { platform })
  for (const stale of [
    { owner: "8", lessonId: "42" },
    { owner: "7", lessonId: "99" },
    {},
  ]) {
    assert.equal((await api("/presentation", { ...stale, id: "old" })).code, 409)
    assert.equal((await api("/leave", stale)).code, 409)
  }
  const current = { owner: "7", lessonId: "42" }
  assert.equal((await api("/presentation", { ...current, id: "second" })).code, 200)
  assert.deepEqual(changed, ["second"])
  assert.equal((await api("/leave", current)).data.lesson, null)
})

test("larger chat attachments do not raise the size limit for other operations", async (t) => {
  const platform = new Platform({
    fetcher: async () => assert.fail("unexpected platform request"),
  })
  platform.profile = { id: "7" }
  const { api } = await start(t, { platform })
  const data = "a".repeat(2 * 1024 * 1024 + 32)
  const threads = [
    {
      id: "one",
      title: "附件",
      messages: [
        {
          role: "user",
          content: "资料",
          attachments: [
            { data },
          ],
        },
      ],
    },
  ]
  assert.equal((await api("/ai/chats/save", { owner: "7", threads })).code, 200)
  assert.match((await api("/courses/pin", { data })).data.error, /数据过大/)
})

test("only a manual danmu for this account, lesson and teacher deck can reach the platform", async (t) => {
  const calls = []
  const started = Promise.withResolvers()
  const reply = Promise.withResolvers()
  const platform = new Platform({
    fetcher: async (url, options) => {
      calls.push({
        url,
        body: JSON.parse(options.body),
      })
      started.resolve()
      return reply.promise
    },
  })
  platform.profile = { id: "7" }
  platform.connection = "connected"
  platform.lesson = {
    id: "42",
    owner: "7",
    teacherPresentationId: "teacher",
    presentationId: "student",
    danmuEnabled: false,
    slides: [],
    presentations: [],
    problems: [],
    events: [],
  }
  const { api } = await start(t, { platform })
  const route = "/classroom/danmu"
  const input = {
    owner: "7",
    lessonId: "42",
    presentationId: "teacher",
    content: "测试",
  }
  assert.equal((await api(route)).code, 405)
  assert.match((await api(route, input)).data.error, /尚未开启/)
  platform.handle({ op: "turnondanmu" })
  assert.equal((await api("/state")).data.lesson.danmuEnabled, true)
  for (const stale of [
    { content: "测试" },
    { ...input, owner: "8" },
    { ...input, lessonId: "43" },
    { ...input, presentationId: "student" },
  ])
    assert.equal((await api(route, stale)).code, 409)
  assert.equal(calls.length, 0)
  const sending = api(route, input)
  await Promise.race([
    started.promise,
    sending.then(() => assert.fail("request finished before a platform response")),
  ])
  assert.equal((await api(route, input)).code, 409)
  reply.resolve(Response.json({ success: true }))
  assert.deepEqual(await sending, {
    code: 200,
    data: { accepted: true },
  })
  assert.deepEqual(calls, [
    {
      url: `${platform.origin}/v/api/danmu/send_danmu`,
      body: { lessonID: "42", presentationID: "teacher", message: "测试" },
    },
  ])
})

test("a contribution must identify its owner and classroom and propagates uncertain responses", async (t) => {
  let requests = 0
  const platform = new Platform({
    fetcher: async () => {
      requests++
      return Response.json({ code: 0 }, { status: 500 })
    },
  })
  platform.profile = { id: "7" }
  platform.connection = "connected"
  platform.lesson = {
    id: "42",
    bearer: "synthetic",
    events: [],
    problems: [],
  }
  const { api } = await start(t, { platform })
  const route = "/classroom/contribution"
  const input = { owner: "7", lessonId: "42", content: "测试" }
  for (const stale of [
    { content: "测试" },
    { ...input, owner: "8" },
    { ...input, lessonId: "43" },
  ])
    assert.equal((await api(route, stale)).code, 409)
  assert.equal(requests, 0)
  const { code, data } = await api(route, input)
  assert.equal(code, 400)
  assert.equal(data.unconfirmed, true)
  assert.match(data.error, /未确认投稿.*核对/)
  assert.equal(requests, 1)
  assert.deepEqual(platform.lesson.events, [])
})

test("a missing danmu receipt is reported as unconfirmed without sending a second request", async (t) => {
  let calls = 0
  const platform = new Platform({
    fetcher: async () => {
      calls++
      return Response.json({ code: 0 })
    },
  })
  platform.profile = { id: "7" }
  platform.connection = "connected"
  platform.lesson = {
    id: "42",
    presentationId: "deck",
    danmuEnabled: true,
    events: [],
    problems: [],
  }
  const { api } = await start(t, { platform })
  const { code, data } = await api("/classroom/danmu", {
    owner: "7",
    lessonId: "42",
    presentationId: "deck",
    content: "测试",
  })
  assert.equal(code, 400)
  assert.equal(data.unconfirmed, true)
  assert.match(data.error, /核对/)
  assert.equal(calls, 1)
  assert.deepEqual(platform.lesson.events, [])
})

test("manual and model requests must identify the currently published classroom question", async (t) => {
  const requests = []
  const platform = new Platform({
    fetcher: async (url, options) => {
      requests.push({
        path: new URL(url).pathname,
        body: JSON.parse(options.body),
      })
      return Response.json({ code: 0 })
    },
  })
  platform.profile = { id: "7" }
  platform.connection = "connected"
  const question = {
    id: "9",
    dt: 1700000000000,
    type: 1,
    options: [
      { label: "A" },
    ],
  }
  platform.lesson = {
    id: "42",
    owner: "7",
    bearer: "synthetic",
    classroomId: "3",
    events: [],
    problems: [question],
    slides: [],
    presentations: [],
  }
  const { api } = await start(t, { platform })
  const scoped = {
    owner: "7",
    lessonId: "42",
    problemId: "9",
    dt: question.dt,
    result: ["A"],
  }
  for (const path of ["/answer", "/ai/solve"]) {
    for (const changes of [
      { owner: "8" },
      { lessonId: "43" },
      { dt: question.dt - 1 },
      { owner: undefined },
      { dt: undefined },
    ]) {
      const rejected = await api(path, {
        ...scoped,
        ...changes,
      })
      assert.equal(rejected.code, 409)
      assert.match(rejected.data.error, /切换/)
    }
  }
  assert.equal(requests.length, 0)
  const response = await api("/answer", scoped)
  assert.equal(response.code, 200)
  assert.deepEqual(response.data, {
    accepted: true,
    submittedAnswer: ["A"],
  })
  assert.deepEqual(requests, [
    {
      path: "/api/v3/lesson/problem/answer",
      body: {
        problemId: "9",
        dt: 1700000000,
        problemType: 1,
        result: ["A"],
      },
    },
  ])
})

test("a preview answer stays local and publication reuses its pending and completed generation", async (t) => {
  const platform = new Platform({
    fetcher: async () => assert.fail("unexpected platform request"),
  })
  platform.profile = { id: "88" }
  const problem = {
    id: "9",
    type: 1,
    body: "Test question",
    options: [
      { label: "A", content: "Test answer" },
    ],
  }
  platform.lesson = {
    id: "19",
    classroomId: "20",
    presentationId: "fixture",
    presentations: [],
    events: [],
    problems: [],
    slides: [
      { id: "slide", cover: "https://qn-scd1.yuketang.cn/example.png", problem },
    ],
  }
  let submissions = 0
  const answer = platform.answer.bind(platform)
  platform.answer = (input) => {
    submissions++
    return answer(input)
  }
  let calls = 0
  let searches = 0
  let complete
  let modelStarted
  const started = new Promise((resolve) => {
    modelStarted = resolve
  })
  const model = http.createServer((req, res) => {
    req.resume()
    const send = (content) => {
      res.setHeader("Content-Type", "application/json")
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(content),
              },
            },
          ],
        }),
      )
    }
    if (++calls === 1) {
      complete = () =>
        send({
          queries: ["test reference"],
        })
      modelStarted()
    }
    else {
      send({
        answers: ["A"],
      })
    }
  })
  await new Promise(resolve => model.listen(0, "127.0.0.1", resolve))
  t.after(() => {
    model.closeAllConnections()
    model.close()
  })
  const { api } = await start(t, {
    platform,
    aiOwnerId: "88",
    aiConfig: {
      connections: [
        { id: "fixture", url: `http://127.0.0.1:${model.address().port}/v1`, model: "fixture" },
      ],
      activeId: "fixture",
    },
    getAutomationSettings: () => ({
      automation: true,
      courseAIPolicies: {
        88: {
          20: { generate: "on", submit: "on" },
        },
      },
    }),
    webSearch: async (query) => {
      searches++
      assert.equal(query, "test reference")
      return {
        query,
        sources: [
          {
            title: "Fixture reference",
            url: "https://example.org/reference",
            snippet: "Test answer",
          },
        ],
      }
    },
    slideFetch: async () =>
      new Response(Buffer.from("AAAA", "base64"), {
        headers: { "Content-Type": "image/png" },
      }),
  })
  const question = { owner: "88", lessonId: "19", problemId: "9" }
  assert.equal(
    (
      await api("/answer", {
        ...question,
        result: ["A"],
      })
    ).code,
    409,
  )
  assert.equal(submissions, 0)
  assert.equal((await api("/ai/solve", { ...question, automatic: true })).code, 400)
  const manual = api("/ai/solve", { ...question, submit: true })
  assert.equal(await Promise.race([
    started.then(() => true),
    manual.then(() => false),
  ]), true)
  platform.lesson.problems.push({ ...problem })
  const automatic = api("/ai/solve", { ...question, automatic: true, submit: true })
  assert.deepEqual((await api("/state")).data.lesson.aiAnswers, [
    { problemId: "9", pending: true },
  ])
  complete()
  assert.deepEqual(await automatic, await manual)
  assert.deepEqual((await api("/ai/solve", question)).data.answers, ["A"])
  assert.equal(calls, 2)
  assert.equal(searches, 1)
  assert.equal(submissions, 0)
  assert.deepEqual((await api("/state")).data.lesson.aiAnswers, [
    {
      problemId: "9",
      pending: false,
      result: {
        answers: ["A"],
        explanation: "",
        searchStatus: "found",
      },
    },
  ])
})

test("classroom slide attachments use the current official slide and reject stale deck selections", async (t) => {
  const platform = new Platform({
    fetcher: async () => assert.fail("unexpected platform request"),
  })
  platform.profile = { id: "88" }
  platform.lesson = {
    id: "19",
    presentationId: "deck",
    slides: [
      { cover: "https://yangtse-pri-ups.yuketang.cn/page.png" },
    ],
  }
  const downloads = []
  const { api } = await start(t, {
    platform,
    slideFetch: async (url, options) => {
      downloads.push(url)
      assert.equal(options.redirect, "error")
      return new Response(Buffer.from("AAAA", "base64"), {
        headers: { "Content-Type": "image/png" },
      })
    },
  })
  const input = { lessonId: "19", presentationId: "deck", index: 0 }
  assert.equal((await api("/ai/chat-slide", { ...input, presentationId: "old" })).code, 400)
  assert.deepEqual(downloads, [])
  const image = await api("/ai/chat-slide", { ...input, url: "https://127.0.0.1:45" })
  assert.equal(image.code, 200)
  assert.equal(image.data.data, "data:image/png;base64,AAAA")
  assert.equal(downloads.length, 1)
  assert.match(downloads[0], /^https:\/\/yangtse-pri-ups\.yuketang\.cn\//)
})
