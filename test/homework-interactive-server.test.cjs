const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { createServer } = require("../server.cjs")

async function submitQuiz(t, { editOnSave = false, editOnReadback = false } = {}) {
  const platform = new EventEmitter()
  platform.profile = { id: "7", userId: "7" }
  platform.epoch = 0
  platform.publicLesson = () => null
  platform.cookie = () => ""
  platform.logout = () => {}
  platform.requireLogin = () => assert.ok(platform.profile)

  const calls = []
  let quizStatus = 1
  let readsAfterSave = 0
  const cached = { 1: "A" }
  const slides = [1, 2].map(id => ({
    Problem: {
      ProblemID: id,
      Type: "SingleChoice",
      Body: `合成题 ${id}`,
      Bullets: [
        { Label: "A", Content: "选项 A" },
        { Label: "B", Content: "选项 B" },
      ],
    },
  }))
  platform.request = async (route, { method = "GET", data, beforeSend } = {}) => {
    beforeSend?.()
    const { pathname, searchParams } = new URL(route, "https://fixture.invalid")
    const read = value => ({
      status: 200,
      body: { data: value },
    })
    if (!pathname.startsWith("/v2/api/web/quiz/")) {
      assert.equal(method, "GET")
      switch (pathname) {
        case "/v2/api/web/courses/list":
          return read({
            list: [
              {
                classroom_id: 42,
                course: { name: "示例课程" },
              },
            ],
          })
        case "/v2/api/web/classrooms/42":
          return read({ sku_id: 5 })
        case "/c27/online_courseware/course/classroom/42/5/todo_list/":
          return read({
            result: [
              {
                leaf_id: 9,
                type: 9,
                name: "合成小测",
                is_started: true,
                question_count: 2,
              },
            ],
          })
        case "/v2/api/web/logs/learn/42":
          return read({ activities: [], has_more: false })
        case "/edu_admin/leaf_level_info/":
          assert.equal(searchParams.get("leaf_level_id"), "9")
          return {
            status: 200,
            body: {
              success: true,
              data: { classroom_id: 42, courseware_id: 99 },
            },
          }
        default:
          throw new Error(`Unexpected fixture route: ${route}`)
      }
    }

    const action = pathname.split("/").at(-1)
    const call = { action, method, data }
    calls.push(call)
    const respond = value => ({
      status: 200,
      body: { errcode: 0, data: value },
    })
    assert.equal(String(data?.classroom_id ?? searchParams.get("classroom_id")), "42")
    assert.equal(String(data?.quiz_id ?? searchParams.get("quiz_id")), "99")
    switch (action) {
      case "user_quiz_status":
        assert.equal(method, "GET")
        call.receipt = quizStatus
        return respond({ status: quizStatus })
      case "quiz_info":
        assert.equal(method, "GET")
        return respond({ name: "合成小测", problem_count: 2 })
      case "refresh_left_time":
        assert.equal(method, "GET")
        return respond({ has_limit: true, time_left: 600 })
      case "shapes":
        assert.equal(method, "GET")
        return respond({
          content: { Slides: slides },
        })
      case "get_result_cache":
        assert.equal(method, "GET")
        call.cache = { ...cached }
        if (editOnReadback && cached[2] && ++readsAfterSave === 2)
          slides[1].Problem.Body = "交卷前回读期间更新的题干"
        return respond(call.cache)
      case "cache_each_result":
        assert.equal(method, "POST")
        for (const { problemID, result } of data.results) cached[problemID] = result
        if (editOnSave)
          slides[1].Problem.Bullets[1].Content = "保存后更改的选项"
        return respond({})
      case "entire_quiz_submit":
        assert.equal(method, "POST")
        quizStatus = 2
        return respond({})
      default:
        throw new Error(`Unexpected quiz action: ${action}`)
    }
  }

  const app = createServer({ port: 0, platform })
  const origin = await app.start()
  t.after(async () => {
    await new Promise((resolve) => {
      app.server.close(resolve)
      app.server.closeAllConnections()
    })
  })
  const bootstrap = await fetch(`${origin}/api/bootstrap`).then(response => response.json())
  assert.ok(bootstrap.token)
  const headers = { "X-Local-Token": bootstrap.token, "Content-Type": "application/json" }
  const request = async (path, body) => {
    const response = await fetch(
      `${origin}/api/homework${path}`,
      body === undefined
        ? { headers }
        : {
            headers,
            method: "POST",
            body: JSON.stringify(body),
          },
    )
    return { status: response.status, data: await response.json() }
  }
  const writes = () => calls.filter(call => call.method === "POST")
  const item = { id: "42:9", owner: "7" }

  const list = await request("")
  assert.equal(list.status, 200)
  assert.equal(list.data.items.find(entry => entry.id === item.id)?.type, 9)
  const preview = await request("/preview?id=42%3A9")
  assert.equal(preview.status, 200)
  assert.equal(preview.data.status, "in-progress")
  assert.deepEqual(
    preview.data.questions.map(question => question.id),
    ["1", "2"],
  )
  assert.deepEqual(writes(), [])

  const adopted = await request("/adopt", item)
  assert.equal(adopted.status, 200, adopted.data.error)
  assert.equal(adopted.data.job.status, "active")
  assert.equal(adopted.data.job.interactive, true)
  assert.equal(adopted.data.job.startKind, "adopted")
  const revision = adopted.data.job.paperRevision
  assert.ok(revision)
  const paper = await request("/preview?id=42%3A9")
  assert.equal(paper.status, 200)
  assert.equal(paper.data.paperRevision, revision)
  assert.deepEqual(paper.data.responses, [
    {
      id: "1",
      values: ["A"],
      locked: true,
    },
  ])
  assert.deepEqual(writes(), [])

  const entries = [
    {
      id: "1",
      values: ["A"],
    },
    {
      id: "2",
      values: ["B"],
    },
  ]
  for (const input of [
    { ...item, revision, entries },
    { ...item, confirmed: true, entries },
  ]) {
    const unconfirmed = await request("/submit", input)
    assert.equal(unconfirmed.status, 400)
    assert.equal(unconfirmed.data.code, 409)
    assert.match(unconfirmed.data.error, /确认交卷/)
  }
  const stale = await request("/submit", {
    ...item,
    confirmed: true,
    revision: "different",
    entries,
  })
  assert.equal(stale.status, 400)
  assert.match(stale.data.error, /试卷已变化/)
  const changed = await request("/submit", {
    ...item,
    confirmed: true,
    revision,
    entries: [
      {
        id: "1",
        values: ["B"],
      },
      entries[1],
    ],
  })
  assert.equal(changed.status, 400)
  assert.match(changed.data.error, /未覆盖/)
  assert.deepEqual(writes(), [])

  const confirmed = {
    ...item,
    confirmed: true,
    revision,
    entries,
  }
  const beforeSubmit = calls.length
  const submitted = await request("/submit", confirmed)
  if (editOnSave || editOnReadback) {
    assert.equal(submitted.status, 400)
    assert.match(submitted.data.error, /试卷内容已变化/)
    const latest = await request("/jobs?local=1")
    const job = latest.data.jobs.find(j => j.id === item.id)
    assert.equal(job.canResume, true)
    assert.equal(job.savedVerified, false)
    assert.equal(job.paperRevision, undefined)
    assert.equal((await request("/submit", confirmed)).status, 400)
    assert.deepEqual(writes().map(call => call.action), ["cache_each_result"])
    return
  }
  assert.equal(submitted.status, 200, submitted.data.error)
  assert.equal(submitted.data.job.status, "submitted")
  assert.equal(submitted.data.job.savedVerified, true)
  const preflight = [
    "user_quiz_status",
    "quiz_info",
    "shapes",
    "refresh_left_time",
    "get_result_cache",
  ]
  assert.deepEqual(calls.slice(beforeSubmit).map(call => call.action), [
    ...preflight,
    "cache_each_result",
    "get_result_cache",
    ...preflight,
    ...preflight,
    "entire_quiz_submit",
    "user_quiz_status",
    "quiz_info",
  ])
  assert.equal((await request("/submit", confirmed)).status, 400)

  const [save, submit] = writes()
  assert.deepEqual(
    writes().map(call => call.action),
    ["cache_each_result", "entire_quiz_submit"],
  )
  const answers = call =>
    call.data.results.map(({ problemID, result }) => ({ problemID, result }))
  assert.deepEqual(answers(save), [
    { problemID: "2", result: "B" },
  ])
  assert.equal(submit.data.user_id, "7")
  assert.deepEqual(answers(submit), [
    { problemID: "1", result: "A" },
    { problemID: "2", result: "B" },
  ])
  assert.ok(
    calls
      .slice(calls.indexOf(save) + 1, calls.indexOf(submit))
      .some(
        call =>
          call.action === "get_result_cache" && call.cache["1"] === "A" && call.cache["2"] === "B",
      ),
  )
  assert.ok(
    calls
      .slice(calls.indexOf(submit) + 1)
      .some(call => call.action === "user_quiz_status" && call.receipt === 2),
  )
}

test("type 9 homework adopts an external quiz and verifies one explicit submission over HTTP", t => submitQuiz(t))

test("type 9 quiz edits between saving and submission stop the HTTP hand-in and invalidate the revision", t =>
  submitQuiz(t, { editOnSave: true }))

test("type 9 quiz edits during the first pre-submit readback block the final write", t =>
  submitQuiz(t, { editOnReadback: true }))
