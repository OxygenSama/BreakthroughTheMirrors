const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

function setup(
  t,
  {
    enabled = true,
    initial = [],
    saveFails = false,
    noDeadline = false,
    outcome = "confirmed",
    targetRate = 100,
    beforeHandIn,
    verifiedCount,
  } = {},
) {
  let clock = 2000000000000
  let persisted
  let reads = 0
  let saves = 0
  let submits = 0
  let generations = 0
  const prefs = { homeworkAuto: false, homeworkExamSubmit: enabled }
  const platform = {
    profile: { id: "7" },
    epoch: 4,
  }
  let officialStatus = initial.length ? 1 : 0
  const question = {
    id: "1",
    type: 1,
    body: "题目",
    options: [
      { key: "A", label: "A", content: "第一项" },
      { key: "B", label: "B", content: "第二项" },
    ],
  }
  const item = {
    id: "42:9",
    courseId: "42",
    type: 5,
    title: "示例试卷",
  }
  const options = {
    getPlatform: () => platform,
    getSettings: () => ({
      ...prefs,
      homeworkCoursePolicies: {
        7: {
          42: {
            autoStart: "on",
            submit: prefs.homeworkExamSubmit ? "on" : "off",
            targetRate,
          },
        },
      },
    }),
    getAI: () => ({
      config: {},
      async answerAssignment() {
        generations++
        return [
          {
            problem_id: "1",
            result: ["A"],
          },
        ]
      },
    }),
    persist: value => (persisted = structuredClone(value)),
    now: () => clock,
    random: () => 0,
    initial,
    makeExam: () => ({
      async cover() {
        return {
          result: { status: officialStatus },
        }
      },
      async start() {
        this.beforeStart()
        officialStatus = 1
        return { started: true }
      },
      async timing() {
        return noDeadline
          ? {}
          : { has_limit: true, time_left: 600 }
      },
      async prepare() {
        reads++
        return {
          questions: [question],
          timing: noDeadline
            ? {}
            : { has_limit: true, time_left: 600 },
          cover: {},
        }
      },
      async saveAnswers(results) {
        this.beforeWrite()
        saves++
        assert.deepEqual(results[0].result, ["A"])
        if (saveFails)
          throw new Error("缓存核验失败")
        return { saved: true, verifiedAnswers: verifiedCount ?? results.length }
      },
      async submitSaved() {
        this.beforeSubmit()
        beforeHandIn?.({ platform, prefs })
        this.beforeSubmit()
        if (outcome === "changed")
          throw new Error("官方未完整保存答案，已阻止交卷")
        this.onSubmitRequested()
        submits++
        if (outcome === "receipt-expired")
          throw Object.assign(new Error("late timing error"), { submissionIssue: "deadline" })
        return { confirmed: outcome === "confirmed" }
      },
    }),
  }
  const runner = createHomeworkRunner(options)
  t.after(() => runner.close())
  return {
    runner,
    options,
    item,
    prefs,
    platform,
    get counts() {
      return { reads, saves, submits, generations }
    },
    get persisted() {
      return persisted
    },
    set clock(value) {
      clock = value
    },
    get clock() {
      return clock
    },
    set officialStatus(value) {
      officialStatus = value
    },
  }
}

test("a random hand-in is scheduled only after the answers were saved and verified", async (t) => {
  const f = setup(t)
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  const job = f.runner.status()[0]
  assert.deepEqual(f.counts, {
    reads: 2,
    saves: 1,
    submits: 0,
    generations: 1,
  })
  assert.equal(job.status, "waiting")
  assert.equal(job.submitAt, job.end - 120000)
  assert.equal(f.runner.reviewShown, undefined)
  assert.equal(f.runner.review, undefined)
})
test("a scheduled hand-in waits until its due time and runs once", async (t) => {
  const f = setup(t)
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  f.clock = f.runner.status()[0].submitAt - 1
  await f.runner.pump()
  assert.equal(f.counts.submits, 0)
  f.clock++
  await f.runner.pump()
  await f.runner.pump()
  assert.equal(f.counts.submits, 1)
  assert.equal(f.counts.saves, 1)
})
test("a missed deadline leaves collection to the platform", async (t) => {
  const f = setup(t)
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  f.clock = f.runner.status()[0].end + 1
  await f.runner.pump()
  assert.equal(f.counts.submits, 0)
  assert.equal(f.runner.status()[0].status, "platform")
})
test("an expired waiting session is reported before submission and its credentials are not reused", async (t) => {
  let clock = 2000000000000
  let probes = 0
  let submissions = 0
  const paused = []
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const item = {
    id: "42:9",
    courseId: "42",
    leafId: "9",
    type: 5,
    title: "测试作业",
  }
  let started = false
  const exam = {
    async cover() {
      return {
        result: { status: 0 },
      }
    },
    async start() {
      this.beforeStart()
      return { started: true }
    },
    origin: "https://examination.xuetangx.com",
    examId: "9",
    cookies: new Map([
      ["exam_session", "synthetic"],
    ]),
    async prepare() {
      return {
        questions: [
          { id: "1" },
        ],
        timing: { has_limit: true, time_left: 1200 },
      }
    },
    async saveAnswers(results) {
      this.beforeWrite()
      return { saved: true, verifiedAnswers: results.length }
    },
    async submitSaved() {
      submissions++
    },
    async timing() {
      if (!started) {
        started = true
        return { has_limit: true, time_left: 1200 }
      }
      if (++probes === 1)
        return { has_limit: true, time_left: 400 }
      this.authBlocked = true
      throw Object.assign(new Error("session replaced"), { code: 10011 })
    },
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "on", submit: "on" },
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
    makeExam: () => exam,
    homework: {
      scan: async () => ({ items: [] }),
    },
    now: () => clock,
    random: () => 0,
    notify: message => paused.push(message),
  })
  t.after(() => runner.close())
  await runner.requestStart(item, { useAI: true })
  await runner.pump()
  const due = runner.status()[0].submitAt
  assert(runner.examSession("42", { kind: "exam", leafId: "9" }))
  clock = due - 300000
  await runner.pump()
  await runner.pump()
  assert.equal(probes, 1)
  assert.equal(runner.status()[0].status, "waiting")
  clock = due - 60000
  await runner.pump()
  await runner.pump()
  assert.equal(probes, 2)
  const job = runner.status()[0]
  assert.equal(job.status, "error")
  assert.equal(job.submissionIssue, "session")
  assert.equal(job.savedVerified, true)
  assert.equal(job.submitAt, undefined)
  assert.equal(runner.examSession("42", { kind: "exam", leafId: "9" }), null)
  assert.equal(paused.filter(message => message.includes("会话失效")).length, 1)
  clock = due
  await runner.pump()
  assert.equal(submissions, 0)
})
test("save-only, disabled submission and cancellation never close or erase saved answers", async (t) => {
  for (const mode of ["off", "disable", "cancel"]) {
    const f = setup(t, { enabled: mode !== "off" })
    await f.runner.requestStart(f.item, { useAI: true })
    await f.runner.pump()
    if (mode === "disable")
      f.prefs.homeworkExamSubmit = false
    if (mode === "cancel")
      f.runner.cancel(f.item.id)
    f.clock += 900000
    await f.runner.pump()
    assert.equal(f.counts.submits, 0)
    assert.equal(f.counts.saves, 1)
    assert(f.runner.status()[0].savedVerified)
  }
})
test("failed save verification and missing exam deadlines both leave submission unscheduled", async (t) => {
  for (const config of [
    { saveFails: true },
    { noDeadline: true },
  ]) {
    const f = setup(t, config)
    await f.runner.requestStart(f.item, { useAI: true })
    await f.runner.pump()
    const job = f.runner.status()[0]
    assert.equal(job.status, config.saveFails ? "error" : "saved")
    assert.equal(job.failureStage, config.saveFails ? "save" : undefined)
    assert.equal(job.submissionIssue, config.saveFails ? undefined : "deadline")
    assert.equal(job.submitAt, undefined)
    assert.equal(f.counts.submits, 0)
  }
})
test("a restart during a scheduled preflight preserves the saved work without an uncertain receipt", async (t) => {
  let snapshot
  const f = setup(t, {
    beforeHandIn() {
      snapshot = f.persisted
      throw new Error("read unavailable")
    },
  })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  f.clock = f.runner.status()[0].submitAt
  await f.runner.pump()
  assert.equal(f.counts.submits, 0)
  assert.equal(f.runner.status()[0].submissionIssue, "preflight")
  assert.equal(snapshot[0].status, "submitting")
  assert.equal(snapshot[0].submitPreflight, true)
  const restored = setup(t, { initial: snapshot })
  restored.clock = f.clock
  await restored.runner.pump()
  const job = restored.runner.status()[0]
  assert.equal(job.status, "saved")
  assert.equal(job.savedVerified, true)
  assert.equal(job.submitAt, undefined)
  assert.notEqual(job.submissionIssue, "uncertain")
  assert.equal(restored.counts.submits, 0)
})

test("a timing error after dispatch cannot establish that a scheduled hand-in was never sent", async (t) => {
  const f = setup(t, { outcome: "receipt-expired" })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  f.clock = f.runner.status()[0].submitAt
  await f.runner.pump()
  await f.runner.pump()
  assert.equal(f.counts.submits, 1)
  assert.equal(f.runner.status()[0].submissionIssue, "uncertain")
})

test("unknown receipts remain pending until a read confirms completion, including across restarts", async (t) => {
  const f = setup(t, { outcome: "unknown" })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  f.clock = f.runner.status()[0].submitAt
  await f.runner.pump()
  const job = f.runner.status()[0]
  assert.equal(job.status, "platform")
  assert.equal(job.failureStage, "submit")
  assert.equal(job.submissionIssue, "uncertain")
  assert.equal(job.canRetry, false)
  assert.equal(job.submitAt, undefined)
  assert.equal((await f.runner.requestStart(f.item)).submissionIssue, "uncertain")
  await assert.rejects(f.runner.retry(f.item.id), /不可重试/)
  await f.runner.pump()
  assert.equal(f.counts.submits, 1)
  const persisted = f.persisted
  persisted[0].status = "submitting"
  const restored = setup(t, { initial: persisted })
  await restored.runner.pump()
  assert.equal(restored.runner.status()[0].submissionIssue, "uncertain")
  assert.equal(restored.counts.submits, 0)
  restored.officialStatus = 2
  await restored.runner.syncCompleted()
  assert.equal(restored.runner.status()[0].submissionIssue, "uncertain")
  assert.equal((await restored.runner.preview(restored.item)).status, "submitted")
  assert.equal(restored.counts.submits, 0)
  const completed = restored.runner.status()[0]
  assert.equal(completed.status, "submitted")
  assert.equal(completed.submissionIssue, undefined)
  assert.equal(completed.failureStage, undefined)
  assert.equal(completed.retryAt, undefined)
  assert.equal(completed.canRetry, false)
})
test("a changed readback blocks the final hand-in and keeps the reference answers", async (t) => {
  const f = setup(t, { outcome: "changed" })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  f.clock = f.runner.status()[0].submitAt
  await f.runner.pump()
  await f.runner.pump()
  const job = f.runner.status()[0]
  assert.equal(f.counts.submits, 0)
  assert.equal(job.status, "error")
  assert.equal(job.failureStage, "submit")
  assert.equal(job.submissionIssue, "answers")
  assert.equal(job.savedVerified, false)
  assert.equal(job.hasAnswers, true)
  assert.equal(job.canRetry, false)
})
test("a legacy target rate never changes reported or saved model answers", async (t) => {
  const f = setup(t, { targetRate: 0, enabled: false })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  assert.equal(f.runner.answers(f.item.id).answers[0].answer, "A 第一项")
  assert.equal(f.runner.status()[0].modifiedCount, 0)
  assert.equal(f.runner.status()[0].status, "saved")
  assert.equal(f.persisted[0].policySnapshot.targetRate, 100)
})
test("an affirmative save with an incomplete verification count cannot authorize hand-in", async (t) => {
  const f = setup(t, { verifiedCount: 0 })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  const job = f.runner.status()[0]
  assert.equal(job.status, "error")
  assert.equal(job.failureStage, "save")
  assert.equal(job.savedVerified, false)
  assert.equal(job.submitAt, undefined)
  assert.equal(f.counts.submits, 0)
})
test("the final send guard checks live authorization and the current login epoch", async (t) => {
  for (const reason of ["authorization", "session"]) {
    const f = setup(t, {
      beforeHandIn: ({ platform, prefs }) => {
        if (reason === "authorization")
          prefs.homeworkExamSubmit = false
        else platform.epoch++
      },
    })
    await f.runner.requestStart(f.item, { useAI: true })
    await f.runner.pump()
    f.clock = f.runner.status()[0].submitAt
    await f.runner.pump()
    await f.runner.pump()
    const job = f.runner.status()[0]
    assert.equal(job.submissionIssue, reason)
    assert.equal(job.submitAt, undefined)
    assert.equal(f.counts.submits, 0)
  }
})
test("assignment calendar deadline cannot override the actual exam countdown", async (t) => {
  const f = setup(t)
  f.item.deadline = f.clock + 300000
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  assert.equal(f.runner.status()[0].end, f.clock + 600000)
})
test("a restored legacy review retains answers and cannot silently become a scheduled hand-in", async (t) => {
  const first = setup(t)
  await first.runner.requestStart(first.item, { useAI: true })
  await first.runner.pump()
  const saved = first.persisted
  Object.assign(saved[0], {
    status: "review",
    reviewNonce: "old",
    reviewDueAt: first.clock + 500,
    reviewApproved: true,
  })
  const f = setup(t, { initial: saved })
  f.clock = first.runner.status()[0].submitAt
  await f.runner.pump()
  const job = f.runner.status()[0]
  assert.equal(job.status, "saved")
  assert.equal(job.submitAt, undefined)
  assert.equal(job.reviewDueAt, undefined)
  assert.equal(job.savedVerified, true)
  assert.equal(f.counts.submits, 0)
})
test("saved answers changed by a user are not overwritten during final closure", async () => {
  let answerWrites = 0
  let finalWrites = 0
  let cached = []
  const c = new ExamClient(
    {
      profile: { id: "7" },
      epoch: 0,
    },
    {},
  )
  c.examId = "11"
  c.questions = [
    { id: "1" },
  ]
  c.cover = async () => ({
    result: { status: 1 },
  })
  c.transport = async (route, options) => {
    if (route.includes("refresh_time"))
      return { has_limit: true, time_left: 90 }
    if (route.includes("answer_problem")) {
      answerWrites++
      cached = options.data.results
    }
    if (route.includes("cache_results"))
      return { results: cached }
    if (route.includes("submit_paper"))
      finalWrites++
    return {}
  }
  const results = [
    {
      problem_id: "1",
      result: ["A"],
    },
  ]
  await c.saveAnswers(results)
  await c.saveAnswers(results)
  assert.equal(finalWrites, 0)
  cached = [
    {
      problem_id: "1",
      result: ["B"],
    },
  ]
  await assert.rejects(c.saveAnswers(results), /未覆盖/)
  await assert.rejects(c.submitSaved(results), /阻止交卷/)
  assert.equal(answerWrites, 1)
  assert.equal(finalWrites, 0)
})
