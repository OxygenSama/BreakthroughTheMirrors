const assert = require("node:assert/strict")
const test = require("node:test")
const { ExerciseClient, QuizClient } = require("../lib/activity-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

const item = {
  id: "42:9",
  courseId: "42",
  leafId: "9",
  skuId: "8",
  type: 9,
  title: "合成任务",
}
function fixture({ restricted = false, missingText = false } = {}) {
  let state = 0
  let cache = {}
  const posts = []
  const p = {
    profile: { id: "7", userId: "7" },
    epoch: 0,
    async request(route, options = {}) {
      options.beforeSend?.()
      if (route.startsWith("/edu_admin/")) {
        return {
          body: {
            success: true,
            data: { classroom_id: 42, courseware_id: 99 },
          },
        }
      }
      if (route.includes("/learn/leaf_info/")) {
        return {
          body: {
            success: true,
            data: {
              content_info: { leaf_type_id: 55 },
            },
          },
        }
      }
      if (route.includes("/exercise/get_exercise_list/")) {
        return {
          body: {
            success: true,
            data: {
              problems: [
                {
                  problem_id: 1,
                  content: {
                    ProblemType: 1,
                    Body: "题干",
                    Options: [
                      { key: "A", value: "选项" },
                    ],
                  },
                },
              ],
            },
          },
        }
      }
      const action = route.split("/").at(-1).split("?")[0]
      if (options.method === "POST")
        posts.push({ action, data: options.data })
      let data = {}
      if (action === "user_quiz_status")
        data = { status: state }
      if (action === "quiz_info")
        data = { name: "合成小测", identity_auth: restricted }
      if (action === "start_quiz")
        state = 1
      if (action === "refresh_left_time")
        data = { has_limit: true, time_left: 600 }
      if (action === "shapes") {
        data = {
          content: {
            Slides: [
              {
                Problem: {
                  ProblemID: 1,
                  Type: "SingleChoice",
                  Body: missingText ? "" : "合成题",
                  Bullets: [
                    { Label: "A", Content: "选项A" },
                    { Label: "B", Content: "选项B" },
                  ],
                },
              },
            ],
          },
        }
      }
      if (action === "cache_each_result") {
        for (const r of options.data.results) cache[String(r.problemID)] = r.result
      }
      if (action === "get_result_cache")
        data = cache
      if (action === "entire_quiz_submit")
        state = 2
      return {
        body: { errcode: 0, data },
      }
    },
  }
  return {
    p,
    get posts() {
      return posts
    },
    changeCache: value => (cache = value),
  }
}
test("ordinary exercise start reads published questions without pretending to start a timer", async () => {
  const f = fixture()
  const c = new ExerciseClient(f.p, { ...item, type: 6 })
  let consent = 0
  c.beforeStart = () => consent++
  assert.deepEqual(await c.start(), { started: true, localOnly: true })
  assert.equal(consent, 1)
  assert.equal(f.posts.length, 0)
  assert.equal((await c.prepare()).questions[0].body, "题干")
})
test("exercise always rechecks before start, reuses that read once and refreshes for review", async () => {
  const f = fixture()
  const request = f.p.request
  const c = new ExerciseClient(f.p, { ...item, type: 6 })
  let reads = 0
  f.p.request = async (route, options) => {
    const response = await request(route, options)
    if (route.includes("/exercise/get_exercise_list/")) {
      const problem = response.body.data.problems[0]
      problem.content.Body = `题目${++reads}`
      if (reads === 3) {
        problem.user = {
          answer: ["A"],
        }
      }
    }
    return response
  }
  await c.cover()
  assert.equal((await c.start()).started, true)
  assert.equal((await c.prepare()).questions[0].body, "题目2")
  assert.equal((await c.prepare()).questions[0].body, "题目3")
  assert.deepEqual((await c.savedAnswers()).get("1"), ["A"])
  assert.equal(reads, 3)
  assert.equal(f.posts.length, 0)
})
test("quiz start uses its own official protocol, verifies status and does not start twice", async () => {
  const f = fixture()
  const c = new QuizClient(f.p, item)
  c.beforeStart = () => {}
  assert.deepEqual(await c.start(), { started: true })
  assert.deepEqual(await c.start(), { external: true })
  assert.equal(f.posts.length, 1)
  assert.equal(f.posts[0].action, "start_quiz")
  assert.equal(f.posts[0].data.quiz_id, "99")
})
test("quiz access restrictions prevent the start transaction", async () => {
  const f = fixture({ restricted: true })
  const c = new QuizClient(f.p, item)
  await assert.rejects(c.start(), /官方页面/)
  assert.equal(f.posts.length, 0)
})
test("quiz answer caching is read back before final submission", async () => {
  const f = fixture()
  const c = new QuizClient(f.p, item)
  const requestedAt = []
  c.onSubmitRequested = () => requestedAt.push(f.posts.length)
  await c.start()
  const paper = await c.prepare()
  assert.equal(paper.questions[0].options[0].key, "A")
  const results = [
    {
      problem_id: "1",
      result: ["A"],
    },
  ]
  await c.saveAnswers(results)
  assert.equal((await c.saveAnswers(results)).verifiedAnswers, 1)
  assert.deepEqual(await c.submitSaved(results), { confirmed: true })
  assert.deepEqual(requestedAt, [2])
  assert.deepEqual(
    f.posts.map(p => p.action),
    ["start_quiz", "cache_each_result", "entire_quiz_submit"],
  )
})
test("quiz conflicting answers and unconfirmed saves block final submission", async () => {
  const f = fixture()
  const c = new QuizClient(f.p, item)
  c.onSubmitRequested = () => assert.fail("unexpected submit")
  await c.start()
  await c.prepare()
  const results = [
    {
      problem_id: "1",
      result: ["A"],
    },
  ]
  f.changeCache({ 1: "B" })
  await assert.rejects(c.saveAnswers(results), /不同作答/)
  await assert.rejects(c.submitSaved(results), /未完整确认/)
  assert.deepEqual(
    f.posts.map(p => p.action),
    ["start_quiz"],
  )
})
test("quiz refuses empty, incomplete or unexpected answers before writing", async () => {
  const f = fixture()
  const c = new QuizClient(f.p, item)
  await c.start()
  await c.prepare()
  await assert.rejects(c.saveAnswers(new Array(1)), /答案不完整/)
  for (const result of [
    [],
    ["A", " "],
    { 1: "a", 2: "" },
    null,
  ]) {
    const results = [
      { problem_id: "1", result },
    ]
    await assert.rejects(c.saveAnswers(results), /答案不完整/)
    await assert.rejects(c.submitSaved(results), /答案不完整/)
  }
  f.changeCache({ other: "A" })
  await assert.rejects(
    c.saveAnswers([
      {
        problem_id: "1",
        result: ["A"],
      },
    ]),
    /未覆盖/,
  )
  assert.deepEqual(
    f.posts.map(p => p.action),
    ["start_quiz"],
  )
})
test("quiz image-only questions report the limitation after a confirmed start", async () => {
  const f = fixture({ missingText: true })
  const c = new QuizClient(f.p, item)
  await c.start()
  await assert.rejects(c.prepare(), /仅包含图片/)
  assert.equal(f.posts.length, 1)
})
test("account switching prevents an old activity from starting", async () => {
  const f = fixture()
  const c = new QuizClient(f.p, item)
  f.p.epoch++
  await assert.rejects(c.start(), /账号已切换/)
  assert.equal(f.posts.length, 0)
})
test("ordinary exercises with empty answer containers are not misclassified as already started", async () => {
  const f = fixture()
  const request = f.p.request
  f.p.request = async (route, options) => {
    const result = await request(route, options)
    if (route.includes("/exercise/get_exercise_list/"))
      result.body.data.problems[0].user = { my_count: 0, answer: [] }
    return result
  }
  const c = new ExerciseClient(f.p, { ...item, type: 6 })
  assert.equal((await c.cover()).result.status, 0)
})
test("a quiz does not open if writing the local start marker consumes the remaining time", async (t) => {
  let clock = 2e12
  const f = fixture()
  const deadline = clock + 100
  const runner = createHomeworkRunner({
    getPlatform: () => f.p,
    getSettings: () => ({}),
    now: () => clock,
    persist(rows) {
      if (rows[0]?.startRequestSent)
        clock = deadline
    },
  })
  t.after(() => runner.close())
  const job = await runner.requestStart({ ...item, deadline }, { interactive: true, useAI: false })
  assert.equal(clock, deadline)
  assert.match(job.message, /已截止/)
  assert.equal(job.startUnconfirmed, false)
  assert.deepEqual(f.posts, [])
})
test("quiz runner generates, verifies a saved answer and submits at the configured time", async (t) => {
  let clock = 1000000
  const f = fixture()
  const task = { ...item, publishedAt: clock + 1 }
  const prefs = {
    homeworkCoursePolicies: {
      7: {
        42: { autoStart: "on", generate: "on", submit: "on" },
      },
    },
  }
  const runner = createHomeworkRunner({
    getPlatform: () => f.p,
    getSettings: () => prefs,
    getAI: () => ({
      config: {},
      answerAssignment: async () => [
        {
          problem_id: "1",
          result: ["A"],
        },
      ],
    }),
    homework: {
      scan: async () => ({
        items: [task],
      }),
    },
    now: () => clock,
    random: () => 0,
  })
  t.after(() => runner.close())
  runner.observe({ items: [] })
  clock = task.publishedAt
  await runner.pump()
  const job = runner.status()[0]
  assert.equal(job.status, "waiting")
  assert.equal(job.savedVerified, true)
  assert.deepEqual(
    f.posts.map(p => p.action),
    ["start_quiz", "cache_each_result"],
  )
  clock = job.submitAt
  await runner.pump()
  assert.equal(runner.status()[0].status, "submitted")
  assert.deepEqual(
    f.posts.map(p => p.action),
    ["start_quiz", "cache_each_result", "entire_quiz_submit"],
  )
})
for (const type of [6, 9]) {
  test(`a legacy start-only policy never opens task type ${type} without generation`, async (t) => {
    let clock = 1000000
    let starts = 0
    const f = fixture()
    const task = { ...item, type, publishedAt: clock + 1 }
    const prefs = {
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "on", generate: "off", submit: "off" },
        },
      },
    }
    const factory = () => ({
      cover: async () => ({
        result: { status: 0 },
      }),
      async start() {
        this.beforeStart()
        starts++
        return {
          started: true,
          ...(type === 6
            ? { localOnly: true }
            : {}),
        }
      },
      timing: async () => ({}),
    })
    const runner = createHomeworkRunner({
      getPlatform: () => f.p,
      getSettings: () => prefs,
      getAI: () => ({
        config: {},
        answerAssignment: async () => {
          throw new Error("AI must not run")
        },
      }),
      homework: {
        scan: async () => ({
          items: [task],
        }),
      },
      now: () => clock,
      makeExam: () => {
        throw new Error("Wrong protocol")
      },
      makeQuiz: factory,
      makeExercise: factory,
    })
    t.after(() => runner.close())
    runner.observe({ items: [] })
    clock = task.publishedAt
    runner.observe({
      items: [task],
    })
    await runner.pump()
    assert.equal(starts, 0)
    assert.equal(runner.status().length, 0)
  })
}
