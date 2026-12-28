const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

function fixture() {
  const calls = []
  const client = new ExamClient(
    {
      profile: { id: "7" },
      epoch: 0,
    },
    { courseId: "42" },
  )
  client.examId = "11"
  client.questions = [
    { id: "1" },
  ]
  let submitted = false
  let saved = []
  client.cover = async () => ({
    result: {
      status: submitted ? 2 : 1,
    },
  })
  client.transport = async (route, options) => {
    calls.push(route)
    if (route.includes("refresh_time"))
      return { has_limit: true, time_left: 30 }
    if (route.includes("answer_problem"))
      saved = options.data.results
    if (route.includes("cache_results"))
      return { results: saved }
    if (route.includes("submit_paper"))
      submitted = true
    return {}
  }
  return { client, calls }
}
test("an independent exam saves, verifies the cache, submits and confirms the official status", async () => {
  const f = fixture()
  assert.deepEqual(
    await f.client.submit([
      {
        problem_id: "1",
        result: ["A"],
      },
    ]),
    { confirmed: true },
  )
  assert(
    f.calls.findIndex(x => x.includes("cache_results"))
    < f.calls.findIndex(x => x.includes("submit_paper")),
  )
})
test("incomplete answers cannot cause any official write", async () => {
  for (const results of [
    [],
    [
      {
        problem_id: "2",
        result: ["A"],
      },
    ],
    [
      { problem_id: "1", result: [] },
    ],
    [
      {
        problem_id: "1",
        result: [""],
      },
    ],
  ]) {
    const f = fixture()
    await assert.rejects(f.client.submit(results), /不完整/)
    assert.equal(f.calls.length, 0)
  }
})
test("missing cached answers block final submission", async () => {
  const f = fixture()
  const original = f.client.transport
  f.client.transport = (route, options) =>
    route.includes("cache_results")
      ? Promise.resolve({ results: [] })
      : original(route, options)
  await assert.rejects(
    f.client.submit([
      {
        problem_id: "1",
        result: ["A"],
      },
    ]),
    /阻止交卷/,
  )
  assert(!f.calls.some(x => x.includes("submit_paper")))
})
test("switching the setting off after saving prevents final submission", async () => {
  const f = fixture()
  let allowed = true
  f.client.beforeWrite = () => {
    if (!allowed)
      throw new Error("disabled")
  }
  const original = f.client.transport
  f.client.transport = async (route, options) => {
    const result = await original(route, options)
    if (route.includes("cache_results"))
      allowed = false
    return result
  }
  await assert.rejects(
    f.client.submit([
      {
        problem_id: "1",
        result: ["A"],
      },
    ]),
    /disabled/,
  )
  assert(!f.calls.some(x => x.includes("submit_paper")))
})
test("expired or submitted exams never receive answer writes", async () => {
  for (const expired of [true, false]) {
    const f = fixture()
    if (expired) {
      f.client.transport = async () => ({ has_limit: true, time_left: 0 })
    }
    else {
      f.client.cover = async () => ({
        result: { status: 2 },
      })
    }
    await assert.rejects(
      f.client.submit([
        {
          problem_id: "1",
          result: ["A"],
        },
      ]),
      /已结束|不在作答状态/,
    )
    assert.equal(f.calls.length, 0)
  }
})
test("runner can submit an exam without an active classroom only when the separate option is on", async (t) => {
  for (const enabled of [false, true]) {
    let submits = 0
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => ({
        homeworkCoursePolicies: {
          7: {
            42: {
              autoStart: "on",
              generate: "on",
              submit: enabled ? "on" : "off",
            },
          },
        },
      }),
      getAI: () => ({
        config: {},
        answerAssignment: async () => [
          {
            problem_id: "1",
            result: ["A"],
          },
        ],
      }),
      makeExam: () => ({
        cover: async () => ({
          result: { status: 0 },
        }),
        start: async () => ({ started: true }),
        timing: async () => ({ has_limit: true, time_left: 600 }),
        prepare: async () => ({
          questions: [
            { id: "1" },
          ],
          timing: { has_limit: true, time_left: 600 },
          cover: {},
        }),
        async saveAnswers(results) {
          this.beforeWrite()
          return { saved: true, verifiedAnswers: results.length }
        },
        async submitSaved() {
          this.beforeSubmit()
          submits++
          return { confirmed: true }
        },
      }),
    })
    t.after(() => runner.close())
    await runner.requestStart(
      {
        id: "42:9",
        courseId: "42",
        type: 5,
        title: "测试试卷",
      },
      { useAI: true },
    )
    await runner.pump()
    assert.equal(submits, 0)
    assert.equal(runner.status()[0].status, enabled ? "waiting" : "saved")
  }
})
