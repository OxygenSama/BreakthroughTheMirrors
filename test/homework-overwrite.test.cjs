const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { missingAnswers } = require("../lib/exam-client.cjs")
const { createServer } = require("../server.cjs")

test("reordered positional answers count as a platform change before writing a replacement", () => {
  const expected = [
    {
      problem_id: "1",
      result: { 1: "gray", 2: "green" },
    },
  ]
  const baseline = new Map([
    [
      "1",
      ["red", "blue"],
    ],
  ])
  const changed = new Map([
    [
      "1",
      ["blue", "red"],
    ],
  ])
  assert.throws(
    () =>
      missingAnswers(expected, changed, "平台答案冲突", undefined, baseline, { overwrite: true }),
    /发生变化，未覆盖/,
  )
})

test("HTTP quiz adoption grants overwrite with a current revision and submits only after confirmation", async (t) => {
  const platform = Object.assign(new EventEmitter(), {
    profile: { id: "7", userId: "7" },
    epoch: 0,
    publicLesson: () => null,
    cookie: () => "",
    logout: () => {},
    requireLogin: () => {},
  })
  const cache = { 1: "A", 2: "A" }
  const writes = []
  let quizStatus = 1
  const slides = ["1", "2"].map(ProblemID => ({
    Problem: {
      ProblemID,
      Type: "SingleChoice",
      Body: `合成题 ${ProblemID}`,
      Bullets: [
        { Label: "A", Content: "甲" },
        { Label: "B", Content: "乙" },
      ],
    },
  }))
  platform.request = async (route, { method = "GET", data, beforeSend } = {}) => {
    beforeSend?.()
    const { pathname } = new URL(route, "https://fixture.invalid")
    const reply = (value, quiz = false) => ({
      status: 200,
      body: {
        data: value,
        ...(quiz
          ? { errcode: 0 }
          : {}),
      },
    })
    if (method === "POST")
      writes.push({ pathname, results: data?.results })
    switch (pathname) {
      case "/v2/api/web/courses/list":
        return reply({
          list: [
            {
              classroom_id: 42,
              course: { name: "示例课程" },
            },
          ],
        })
      case "/v2/api/web/classrooms/42":
        return reply({ sku_id: 5 })
      case "/v2/api/web/logs/learn/42":
        return reply({ activities: [], has_more: false })
      case "/c27/online_courseware/course/classroom/42/5/todo_list/":
        return reply({
          result: [
            {
              leaf_id: 9,
              type: 9,
              name: "合成小测",
              is_started: true,
            },
          ],
        })
      case "/edu_admin/leaf_level_info/":
        return reply({ classroom_id: 42, courseware_id: 99 })
      case "/v2/api/web/quiz/user_quiz_status":
        return reply({ status: quizStatus }, true)
      case "/v2/api/web/quiz/quiz_info":
        return reply({ name: "合成小测", problem_count: 2 }, true)
      case "/v2/api/web/quiz/refresh_left_time":
        return reply({ has_limit: true, time_left: 600 }, true)
      case "/v2/api/web/quiz/shapes":
        return reply(
          {
            content: { Slides: slides },
          },
          true,
        )
      case "/v2/api/web/quiz/get_result_cache":
        return reply({ ...cache }, true)
      case "/v2/api/web/quiz/cache_each_result":
        for (const { problemID, result } of data.results) cache[problemID] = result
        return reply({}, true)
      case "/v2/api/web/quiz/entire_quiz_submit":
        quizStatus = 2
        return reply({}, true)
      default:
        assert.fail(`Unexpected local quiz route ${pathname}`)
    }
  }
  const app = createServer({ port: 0, platform })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const { token } = await fetch(`${origin}/api/bootstrap`).then(response => response.json())
  const headers = { "X-Local-Token": token, "Content-Type": "application/json" }
  const item = { owner: "7", id: "42:9" }
  async function request(path, body) {
    const response = await fetch(
      `${origin}/api/homework${path}`,
      body === undefined
        ? { headers }
        : {
            headers,
            method: "POST",
            body: JSON.stringify({
              ...item,
              ...body,
            }),
          },
    )
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await request("")).status, 200)
  const preempted = await request("/adopt", { overwrite: true, revision: "invented" })
  assert.equal(preempted.status, 400)
  assert.match(preempted.data.error, /重新接管/)
  const adopted = await request("/adopt", {})
  assert.equal(adopted.status, 200, adopted.data.error)
  const { paperRevision: revision, adoptedAnswerCount, overwriteAnswers } = adopted.data.job
  assert.equal(adoptedAnswerCount, 2)
  assert.equal(overwriteAnswers, false)
  for (const body of [
    { overwrite: true },
    { overwrite: "true", revision },
    { overwrite: true, revision: "stale" },
  ]) {
    const refused = await request("/adopt", body)
    assert.equal(refused.status, 400)
    assert.match(refused.data.error, /重新接管/)
  }
  const editable = await request("/adopt", { overwrite: true, revision })
  assert.equal(editable.status, 200, editable.data.error)
  assert.equal(editable.data.job.overwriteAnswers, true)
  const updated = editable.data.job.paperRevision
  assert.notEqual(updated, revision)
  const preview = await request("/preview?id=42%3A9")
  assert.deepEqual(preview.data.responses, [
    {
      id: "1",
      values: ["A"],
      locked: false,
    },
    {
      id: "2",
      values: ["A"],
      locked: false,
    },
  ])
  const entries = [
    {
      id: "1",
      values: ["B"],
    },
    {
      id: "2",
      values: ["A"],
    },
  ]
  assert.equal((await request("/submit", { revision: updated, entries })).status, 400)
  assert.equal((await request("/submit", { revision, confirmed: true, entries })).status, 400)
  assert.deepEqual(writes, [])

  const submitted = await request("/submit", { revision: updated, confirmed: true, entries })
  assert.equal(submitted.status, 200, submitted.data.error)
  assert.equal(submitted.data.job.status, "submitted")
  assert.deepEqual(
    writes.map(({ pathname, results }) => [
      pathname.split("/").at(-1),
      results.map(({ problemID, result }) => [problemID, result]),
    ]),
    [
      [
        "cache_each_result",
        [
          ["1", "B"],
        ],
      ],
      [
        "entire_quiz_submit",
        [
          ["1", "B"],
          ["2", "A"],
        ],
      ],
    ],
  )
})
