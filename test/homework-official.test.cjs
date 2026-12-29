"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { ExerciseClient } = require("../lib/activity-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

function setup(t, { legacy = false } = {}) {
  const item = {
    id: "42:9",
    type: 6,
    courseId: "42",
    leafId: "9",
    skuId: "3",
    title: "练习",
    questionCount: 1,
  }
  const problem = {
    problem_id: 7,
    content: {
      ProblemType: 1,
      Body: "示例题",
      Options: [
        { key: "A", value: "甲" },
        { key: "B", value: "乙" },
      ],
    },
  }
  const leaf = {
    content_info: { leaf_type_id: 55 },
    completed: "0",
  }
  const data = {
    is_group_type: "0",
    font: "0",
    has_problem_dict: "0",
    problems: [problem],
  }
  const calls = []
  const generated = []
  const notices = []
  const platform = {
    profile: { id: "7" },
    epoch: 0,
    async request(route, options) {
      calls.push(route)
      assert(!options.method || options.method === "GET")
      const body = route.includes("/leaf_info/")
        ? leaf
        : data
      return {
        status: 200,
        body: {
          errcode: 0,
          data: structuredClone(body),
        },
      }
    },
  }
  const getAI = () => ({
    config: { model: "fixture" },
    async answerAssignment(questions) {
      generated.push(questions.length)
      return [
        {
          problem_id: "7",
          result: ["B"],
          explanation: "示例解析",
        },
      ]
    },
  })
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getAI,
    getSettings: () => ({}),
    notify: s => notices.push(s),
    initial: legacy
      ? [
          {
            owner: "7",
            item,
            status: "error",
            retryStage: "start",
            message: "该作业需在官方页面作答",
          },
        ]
      : [],
  })
  t.after(() => runner.close())
  return {
    platform,
    item,
    problem,
    data,
    leaf,
    runner,
    generated,
    calls,
    notices,
  }
}

test("a blocked start is an error until an official start is confirmed by the platform", async (t) => {
  const { item, data, leaf, runner, generated, calls } = setup(t)
  data.font = "official"
  const preview = await runner.preview(item)
  assert.equal(preview.officialAction, "start")
  assert.match(preview.message, /官方页面.*开始答题.*托管答题/)
  assert.deepEqual(preview.questions, [])
  assert.deepEqual(runner.status(), [])
  const job = await runner.generate(item)
  assert.equal(job.status, "error")
  assert.equal(job.failureStage, "start")
  assert.match(job.message, /官方页面.*开始答题.*托管答题/)
  assert.equal(job.officialAction, "start")
  assert.equal(job.canRetry, false)
  assert.equal(job.retryAt, undefined)
  assert.equal(job.appStarted, false)
  runner.selectManual(item)
  const before = calls.length
  await runner.pump()
  assert.equal(calls.length, before)
  await assert.rejects(runner.retry(item.id), /不可重试/)
  data.font = null
  const visit = await runner.preview(item, { refresh: true })
  assert.equal(visit.officialAction, "start")
  assert.deepEqual(visit.questions, [])
  await assert.rejects(runner.adopt(item), /尚未开始/)
  leaf.is_started = "1"
  const started = await runner.preview(item, { refresh: true })
  assert.equal(started.status, "in-progress")
  assert.equal(started.questions.length, 1)
  assert.equal(runner.status()[0].status, "external")
  await runner.pump()
  assert.deepEqual(generated, [])
  const adopted = await runner.adopt(item)
  assert.equal(adopted.adoptedAnswerCount, 0)
  await assert.rejects(runner.generate(item, { revision: "wrong" }), /已变化/)
  await runner.generate(item, { revision: adopted.paperRevision })
  await runner.pump()
  const ready = runner.status()[0]
  assert.equal(ready.status, "ready")
  assert.equal(ready.submitAt, undefined)
  assert.equal(ready.savedVerified, false)
  assert.deepEqual(generated, [1])
  await assert.rejects(runner.turnIn(item, [], ready.paperRevision), /雨课堂提交/)
  leaf.completed = "1"
  assert.equal((await runner.preview(item, { refresh: true })).status, "submitted")
  assert.equal(runner.status()[0].status, "submitted")
})

test("an inaccessible exercise stays on the official page, including after a manual start", async (t) => {
  const { item, leaf, data, platform, runner, generated } = setup(t, { legacy: true })
  assert.equal(runner.status()[0].officialAction, "start")
  leaf.is_started = true
  for (const key of ["is_group_type", "font"]) {
    data[key] = true
    const result = await runner.preview(item)
    assert.equal(result.officialAction, "only")
    assert.equal(result.status, "in-progress")
    assert.deepEqual(result.questions, [])
    assert(!JSON.stringify(result).includes("示例题"))
    const client = new ExerciseClient(platform, item)
    await assert.rejects(client.start(), /官方页面/)
    await assert.rejects(client.prepare(), /官方页面/)
    await assert.rejects(runner.adopt(item), /官方页面/)
    data[key] = "0"
  }
  leaf.is_group_type = true
  leaf.is_completed = "1"
  assert.equal((await runner.preview(item)).status, "submitted")
  assert.deepEqual(generated, [])
})

test("grouped exercise sub-questions preserve prior work, even without a top-level started flag", async (t) => {
  const { item, data, problem, runner, platform } = setup(t)
  problem.user = { my_count: 0, answer: [] }
  data.has_problem_dict = true
  data.problems = [
    {
      order: 1,
      Body: "阅读材料",
      problems: [problem],
    },
  ]
  const client = new ExerciseClient(platform, item)
  assert.equal((await client.cover()).result.status, 0)
  problem.user.answer = ["A"]
  const page = await runner.preview(item)
  assert.equal(page.status, "in-progress")
  assert.deepEqual(page.responses, [
    {
      id: "7",
      values: ["A"],
      locked: true,
    },
  ])
  const job = await runner.adopt(item)
  assert.equal(job.adoptedAnswerCount, 1)
  await runner.generate(item, { revision: job.paperRevision })
  await runner.pump()
  assert.deepEqual(runner.responses(item.id), page.responses)
})

for (const type of [5, 9]) {
  test(`a refused start stays red until an explicit check and takeover for type ${type}`, async (t) => {
    const item = {
      id: `42:${type}`,
      courseId: "42",
      type,
      title: "练习",
    }
    let progress = 0
    let starts = 0
    let attempts = 0
    let writes = 0
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const make = () => ({
      cover: async () => ({
        result: { status: progress },
      }),
      async start() {
        starts++
        this.beforeStart()
        throw new Error("需要在官方页面手动开始")
      },
      async prepare() {
        return {
          questions: [
            {
              id: "1",
              type: 1,
              body: "示例题",
              options: [
                { key: "A", label: "A", content: "甲" },
              ],
            },
          ],
          timing: {},
        }
      },
      async savedAnswers() {
        return new Map()
      },
      async saveAnswers() {
        writes++
      },
      async submitSaved() {
        writes++
      },
    })
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => ({}),
      makeQuiz: make,
      makeExam: make,
      getAI: () => ({
        config: { model: "model" },
        async answerAssignment() {
          attempts++
          return [
            {
              problem_id: "1",
              result: ["A"],
            },
          ]
        },
      }),
    })
    t.after(() => runner.close())
    assert.equal((await runner.preview(item)).officialAction, undefined)
    const result = await runner.generate(item)
    assert.equal(result.status, "error")
    assert.equal(result.officialAction, "start")
    assert.match(result.message, /官方页面.*手动.*托管答题/)
    assert.equal(result.canRetry, false)
    runner.selectManual(item)
    assert.equal((await runner.generate(item)).status, "error")
    assert.equal((await runner.preview(item, { refresh: true })).officialAction, "start")
    assert.equal(starts, 1)
    assert.equal(attempts, 0)
    progress = 1
    await runner.preview(item, { refresh: true })
    await runner.pump()
    assert.equal(runner.status()[0].officialHandoff, true)
    assert.equal(attempts, 0)
    const job = await runner.adopt(item)
    assert.equal(job.interactive, true)
    await runner.generate(item, { revision: job.paperRevision })
    await runner.pump()
    assert.equal(attempts, 1)
    assert.equal(writes, 0)
    progress = 2
    assert.equal((await runner.preview(item, { refresh: true })).status, "submitted")
    assert.equal(runner.status()[0].status, "submitted")
  })
}

test("identity checks never offer takeover or try to start a restricted exam", async (t) => {
  const platform = {
    profile: { id: "7" },
    epoch: 0,
    async request(route, options) {
      assert(!options.method || options.method === "GET")
      assert.match(route, /exam\/cover/)
      return {
        status: 200,
        body: {
          success: true,
          data: {
            online_proctor: 1,
            result: { status: 0 },
          },
        },
      }
    },
  }
  const item = {
    id: "42:exam:9",
    courseId: "42",
    type: 5,
    source: "classroom-exam",
    examId: "9",
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({}),
  })
  t.after(() => runner.close())
  const preview = await runner.preview(item)
  assert.equal(preview.officialAction, "only")
  assert.deepEqual(preview.questions, [])
  const job = await runner.requestStart(item, { useAI: false, interactive: true })
  assert.equal(job.status, "error")
  assert.equal(job.officialAction, "only")
  assert.match(job.message, /监考/)
  assert.doesNotMatch(job.message, /托管/)
  assert.equal(job.canRetry, false)
})

test("a restricted exercise never carries a prior login into the next account", async (t) => {
  const { item, data, runner, platform } = setup(t)
  data.problems = []
  assert.equal((await runner.preview(item)).officialAction, "start")
  platform.profile = { id: "8" }
  platform.epoch++
  data.problems = [
    {
      problem_id: 1,
      ProblemType: 1,
      Body: "另一份练习",
      Options: [],
    },
  ]
  assert.equal((await runner.preview(item)).questions[0].body, "另一份练习")
})
