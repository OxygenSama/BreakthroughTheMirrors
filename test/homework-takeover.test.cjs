const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

const item = {
  id: "42:11",
  type: 5,
  courseId: "42",
  title: "样例",
}
const platform = {
  profile: { id: "7" },
  epoch: 0,
}
const results = [
  {
    problem_id: "1",
    result: ["A"],
    explanation: "保留解析",
  },
]

test("answer details expose original option keys, ordered blanks, and short text separately from adjusted answers", (t) => {
  const questions = [
    {
      id: "1",
      type: 1,
      options: [
        { key: "opaque-1", label: "A", content: "甲" },
        { key: "opaque-2", label: "B", content: "乙" },
      ],
    },
    {
      id: "2",
      type: 4,
      body: "____ 与 ____",
      options: [],
    },
    { id: "3", type: 5, options: [] },
  ]
  const originalResults = [
    {
      problem_id: "1",
      result: ["opaque-1"],
    },
    {
      problem_id: "2",
      result: { 2: "第二空", 1: "第一空" },
    },
    {
      problem_id: "3",
      result: { content: "参考短答", pics: [] },
    },
  ]
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({}),
    initial: [
      {
        owner: "7",
        item,
        status: "submitted",
        questions,
        originalResults,
        modified: ["1"],
        results: [
          {
            problem_id: "1",
            result: ["opaque-2"],
          },
          ...originalResults.slice(1),
        ],
      },
    ],
  })
  t.after(() => runner.close())
  const { answers } = runner.answers(item.id)
  assert.deepEqual(
    answers.map(answer => answer.referenceValues),
    [
      ["opaque-1"],
      ["第一空", "第二空"],
      ["参考短答"],
    ],
  )
  assert.equal(answers[0].adjusted, true)
  assert.equal(answers[0].adjustedAnswer, "B 乙")
  assert.equal(answers[1].adjusted, undefined)
  assert.equal(answers[2].adjusted, undefined)
})
for (const [before, legacy, after] of [
  [
    "error",
    { retryStage: "takeover", retryAt: 0 },
    "external",
  ],
  [
    "error",
    { overwrite: false, retryStage: "start", retryAt: 0 },
    "external",
  ],
  [
    "active",
    { takenOver: true },
    "external",
  ],
  [
    "saved",
    { takenOver: true, savedVerified: true },
    "external",
  ],
  [
    "waiting",
    { startKind: "takeover", savedVerified: true, submitAt: 1 },
    "external",
  ],
  [
    "submitting",
    { takenOver: true },
    "platform",
  ],
  [
    "platform",
    { takenOver: true, submissionIssue: "uncertain" },
    "platform",
  ],
  [
    "submitted",
    { takenOver: true },
    "submitted",
  ],
]) {
  test(`legacy handoff cannot resume after restart: ${before} ${Object.keys(legacy)[0]}`, async (t) => {
    let writes = 0
    let persisted
    const initial = [
      {
        item,
        owner: "7",
        epoch: 0,
        mode: "exam-owned-v2",
        manual: true,
        appStarted: true,
        results,
        end: 900000,
        policySnapshot: { generate: true, submit: true, submitMode: "immediate" },
        status: before,
        ...legacy,
      },
    ]
    for (let round = 0; round < 2; round++) {
      const runner = createHomeworkRunner({
        getPlatform: () => platform,
        getSettings: () => ({
          homeworkCoursePolicies: {
            7: {
              42: { autoStart: "on", submit: "immediate" },
            },
          },
        }),
        now: () => 5000,
        homework: {
          scan: async () => ({
            items: [item],
          }),
        },
        initial: persisted || initial,
        persist: data => (persisted = structuredClone(data)),
        getAI: () => {
          writes++
          throw new Error("unexpected model")
        },
        makeExam: () => {
          writes++
          throw new Error("unexpected activity")
        },
      })
      t.after(() => runner.close())
      assert.equal(runner.takeover, undefined)
      await runner.pump()
      const job = runner.status()[0]
      assert.equal(job.status, after)
      assert.equal(job.canRetry, false)
      assert.equal(job.submitAt, undefined)
      if (after === "platform")
        assert.equal(job.submissionIssue, "uncertain")
      await assert.rejects(runner.retry(item.id), /不可重试/)
      assert.equal(runner.answers(item.id).answers[0].explanation, "保留解析")
      runner.close()
      assert.equal(writes, 0)
    }
  })
}

test("interrupted starts cannot grant ownership or resume model calls after a restart", async (t) => {
  let activityCalls = 0
  const initial = [
    "active",
    "awaiting-start",
    "checking",
    "awaiting-confirmation",
    "review",
  ].map(
    (status, i) => ({
      owner: "7",
      epoch: 0,
      item: { ...item, id: `42:${i}` },
      status,
      appStarted: true,
      manual: true,
      retryAt: 0,
      startConsent: true,
      policySnapshot: { generate: true, submit: true },
    }),
  )
  const runner = createHomeworkRunner({
    initial,
    getPlatform: () => platform,
    getSettings: () => ({}),
    makeExam: () => {
      activityCalls++
      throw new Error("unexpected activity")
    },
  })
  t.after(() => runner.close())
  assert.equal(runner.queue, undefined)
  await runner.pump()
  assert.equal(activityCalls, 0)
  assert.ok(
    runner.status().every(job => job.status === "cancelled" && !job.canRetry && !job.retryAt),
  )
})

test("read-only explanations preserve answers from another device", async (t) => {
  const { ExamClient } = require("../lib/exam-client.cjs")
  const item = {
    id: "42:11",
    examId: "93",
    type: 5,
    courseId: "42",
    title: "样例",
  }
  const profile = { id: "7" }
  const platform = { profile, epoch: 0 }
  const questions = ["1", "2"].map(id => ({
    id,
    type: 1,
    body: `题目 ${id}`,
    options: [
      { key: "A", label: "A", content: "参考" },
      { key: "B", label: "B", content: "已填" },
    ],
  }))
  const saved = new Map([
    [
      "1",
      ["B"],
    ],
  ])
  const posted = []
  let generations = 0
  let latest = []
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({}),
    persist: jobs => (latest = structuredClone(jobs)),
    getAI: () => ({
      config: {},
      answerAssignment: async () => {
        generations++
        return questions.map(q => ({
          problem_id: q.id,
          result: ["A"],
          explanation: "简短解析",
        }))
      },
    }),
    makeExam: () => {
      const exam = new ExamClient(platform, item)
      exam.questions = questions
      exam.examId = "93"
      exam.cover = async () => ({
        result: { status: 1 },
      })
      exam.prepare = async () => ({ questions })
      exam.transport = async (route, options) => {
        if (route.includes("cache_results")) {
          return {
            results: [...saved].map(([problem_id, result]) => ({ problem_id, result })),
          }
        }
        if (route.includes("refresh_time"))
          return { has_limit: false }
        assert.match(route, /answer_problem/)
        posted.push(options.data.results.map(r => r.problem_id))
        for (const entry of options.data.results) saved.set(entry.problem_id, entry.result)
      }
      return exam
    },
  })
  t.after(() => runner.close())
  runner.requestExplanation(item)
  runner.requestExplanation(item)
  for (let attempt = 0; attempt < 100 && runner.status()[0].reviewPending; attempt++)
    await new Promise(resolve => setTimeout(resolve, 5))
  const before = runner.answers(item.id).answers
  assert.deepEqual(
    before.map(a => [a.yourAnswer, a.match]),
    [
      ["B 已填", false],
      [undefined, undefined],
    ],
  )
  assert.equal(generations, 1)
  assert.deepEqual(posted, [])
  await runner.requestStart(item, { useAI: true })
  await runner.pump()
  assert.equal(runner.status()[0].status, "external")
  assert.equal(generations, 1)
  assert.deepEqual(posted, [])
  assert.deepEqual(saved.get("1"), ["B"])
  assert.equal(latest[0].originalResults[0].explanation, "简短解析")
  assert.deepEqual(runner.answers(item.id).answers, before)
})

test(
  "multiple explanations expose wait stages and keep raw output out of the jobs feed",
  { timeout: 2500 },
  async (t) => {
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const paper = Promise.withResolvers()
    const finish = Promise.withResolvers()
    let modelCalls = 0
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => ({}),
      makeExam: (_platform, item) => ({
        prepare: async () => {
          await paper.promise
          return {
            questions: [
              { id: item.id, body: "合成题", options: [] },
            ],
          }
        },
      }),
      getAI: () => ({
        config: { model: "fixture" },
        async answerAssignment([question], _transcripts, { onOutput, onProgress }) {
          modelCalls++
          onOutput(`partial ${question.id}`)
          await finish.promise
          onProgress("validating")
          if (question.id === "42:11")
            throw new Error("模型返回的作业答案格式不完整或无效")
          return [
            {
              problem_id: question.id,
              result: ["A"],
            },
          ]
        },
      }),
    })
    t.after(() => {
      paper.resolve()
      finish.resolve()
      runner.close()
    })
    const items = ["42:11", "42:12", "42:13"].map(id => ({
      id,
      type: 5,
      courseId: "42",
      title: id,
    }))
    for (const item of items)
      assert.match(runner.requestExplanation(item).reviewProgress.message, /读取题目/)
    assert.equal(runner.requestExplanation(items[0]).reviewPending, true)
    paper.resolve()
    for (
      let attempt = 0;
      attempt < 100 && !runner.status().some(job => /名额/.test(job.reviewProgress?.message));
      attempt++
    )
      await new Promise(resolve => setTimeout(resolve, 5))
    let jobs = runner.status()
    assert.equal(modelCalls, 2)
    assert.match(jobs[2].reviewProgress.message, /名额/)
    assert.match(jobs[0].reviewProgress.message, /等待模型/)
    assert.equal(jobs[0].modelName, "fixture")
    assert.equal("modelOutput" in jobs[0], false)
    finish.resolve()
    for (
      let attempt = 0;
      attempt < 100 && runner.status().some(job => job.reviewPending);
      attempt++
    )
      await new Promise(resolve => setTimeout(resolve, 5))
    jobs = runner.status()
    assert.equal(modelCalls, 3)
    assert.equal(jobs[0].reviewPending, false)
    assert.match(jobs[0].reviewError, /校验模型返回的答案.*格式不完整/)
    assert.equal(jobs[0].modelName, "fixture")
    assert.equal("modelOutput" in jobs[0], false)
    assert(jobs.slice(1).every(job => job.hasAnswers))
  },
)
