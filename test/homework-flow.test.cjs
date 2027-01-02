const assert = require("node:assert/strict")
const test = require("node:test")
const { Connections } = require("../lib/connections.cjs")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkDiscovery } = require("../lib/homework-discovery.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { createSpeechDeployment } = require("../lib/speech-deployment.cjs")
const { resolveHomeworkPolicy } = require("../public/ai-policy.js")

const model = "00000000-0000-0000-0000-000000000042"
function setup(
  t,
  {
    submit = "2min",
    rate = 100,
    seconds = 600,
    external = 0,
    listening = false,
    initial = [],
    initialTime = 2e12,
    failedSave = false,
    random = () => 0.5,
  } = {},
) {
  let clock = initialTime
  let official = external
  let stored = []
  let listed = []
  let downloaded = false
  let failOnce = failedSave
  let modelAvailable = true
  const calls = []
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const events = []
  const course = {
    autoStart: "on",
    generate: model,
    submit,
    targetRate: rate,
  }
  const settings = {
    homeworkCoursePolicies: {
      7: { 42: course },
    },
  }
  const item = {
    id: "42:11",
    type: 5,
    courseId: "42",
    title: "样例",
    courseName: "英语",
    listening,
  }
  const questions = [
    ...new Array(20),
  ].map((_, i) => ({
    id: String(i + 1),
    type: 1,
    body: `题目 ${i + 1}`,
    options: [
      { key: "A", label: "A", content: "甲" },
      { key: "B", label: "B", content: "乙" },
    ],
    raw: {
      ...(listening
        ? { audio: "https://mock.yuketang.cn/audio.mp3" }
        : {}),
      user: { answer: "secret" },
    },
  }))
  const reference = questions.map(q => ({
    problem_id: q.id,
    result: ["A"],
  }))
  let written
  let submitted
  let timingReads = 0
  const exam = {
    async cover() {
      calls.push("cover")
      return {
        result: { status: official },
        problem_count: questions.length,
      }
    },
    async start() {
      this.beforeStart()
      calls.push("start")
      official = 1
      return { started: true }
    },
    async timing() {
      timingReads++
      return seconds === null
        ? { has_limit: false }
        : { has_limit: true, time_left: seconds }
    },
    async prepare() {
      calls.push("read")
      return { questions, timing: await this.timing() }
    },
    async saveAnswers(results) {
      this.beforeWrite()
      calls.push("save")
      written = structuredClone(results)
      clock += 9000
      if (failOnce) {
        failOnce = false
        throw new Error("连接超时")
      }
      return { saved: true, verifiedAnswers: results.length }
    },
    async submitSaved(results) {
      this.beforeSubmit()
      this.onSubmitRequested()
      submitted = structuredClone(results)
      calls.push("submit")
      return { confirmed: true }
    },
  }
  const speech = createSpeechDeployment({
    engine: {
      isReady: () => downloaded,
      async prepare() {
        calls.push("deploy")
        downloaded = true
      },
      async transcribe() {
        calls.push("transcribe")
        return "A local listening transcript."
      },
    },
    now: () => clock,
  })
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    makeExam: () => exam,
    makeExercise: () => exam,
    makeQuiz: () => exam,
    initial,
    getSettings: () => settings,
    persist: v => (stored = structuredClone(v)),
    homework: {
      scan: async () => ({ items: listed }),
    },
    onProgress: (owner) => {
      assert.equal(owner, "7")
      events.push(stored[0]?.activityStage || stored[0]?.status)
    },
    now: () => clock,
    random,
    speech,
    getAI: id =>
      id === model && modelAvailable
        ? {
            config: { id, model: "fake" },
            async answerAssignment(_qs, transcripts) {
              if (listening)
                assert.equal(transcripts[0]?.text, "A local listening transcript.")
              calls.push("generate")
              clock += 13000
              return reference
            },
          }
        : null,
  })
  t.after(() => {
    runner.close()
    speech.close()
  })
  return {
    item,
    platform,
    course,
    runner,
    speech,
    calls,
    exam,
    questions,
    reference,
    events,
    removeModel() {
      modelAvailable = false
    },
    set official(value) {
      official = value
    },
    set clock(value) {
      clock = value
    },
    get clock() {
      return clock
    },
    get written() {
      return written
    },
    get submitted() {
      return submitted
    },
    get stored() {
      return stored
    },
    get timingReads() {
      return timingReads
    },
    observe(items) {
      listed = items
      return runner.observe({ items })
    },
    get job() {
      return runner.status()[0]
    },
    async run() {
      await runner.requestStart(item, { automatic: true })
      await runner.pump()
    },
  }
}

test("default handling preserves answers and a deliberate 5% step adjusts only the submitted copy", async (t) => {
  for (const rate of [100, 95]) {
    const f = setup(t, { rate, submit: "immediate" })
    await f.run()
    assert.equal(f.job.status, "submitted")
    assert.equal(f.job.modifiedCount, rate === 100
      ? 0
      : 1)
    assert.deepEqual(f.submitted, f.written)
    assert.equal(f.written.filter(a => a.result[0] === "B").length, rate === 100
      ? 0
      : 1)
    assert(f.reference.every(a => a.result[0] === "A"))
    const answers = f.runner.answers(f.item.id).answers
    assert(answers.every(a => a.answer === "A 甲"))
    assert.equal(answers.filter(a => a.adjustedAnswer === "B 乙").length, rate === 100
      ? 0
      : 1)
  }
})
test("a reassigned leaf retires a scheduled hand-in without treating the new exam as a receipt", async (t) => {
  const f = setup(t)
  Object.assign(f.item, { leafId: "11", resourceId: "93" })
  await f.run()
  assert.equal(f.job.status, "waiting")
  const due = f.job.submitAt
  f.observe([
    { ...f.item, resourceId: "94", completed: true },
  ])
  f.clock = due
  await f.runner.pump()
  assert.equal(f.job.status, "cancelled")
  assert.equal(f.job.submitAt, undefined)
  assert.equal(f.submitted, undefined)
})
test("a manual click while the first cover is pending replaces the automatic attempt", async (t) => {
  const f = setup(t)
  await f.runner.pump()
  f.observe([f.item])
  const read = Promise.withResolvers()
  const cover = f.exam.cover
  f.exam.cover = () => read.promise
  f.exam.savedAnswers = async () => new Map()
  const automatic = f.runner.pump()
  f.exam.cover = cover
  const manual = f.runner.requestStart(f.item, { useAI: false, interactive: true })
  read.resolve({
    result: { status: 0 },
  })
  await Promise.all([automatic, manual])
  await f.runner.pump()
  assert.ok(f.job.interactive)
  assert.equal(f.calls.filter(event => event === "start").length, 1)
  assert.ok(!f.calls.includes("generate") && !f.written && !f.submitted)
})

test("a delayed task waits two minutes after readback and submits once under concurrent ticks in the same login", async (t) => {
  const f = setup(t, { rate: 95 })
  await f.run()
  const submitAt = f.job.submitAt
  assert.equal(submitAt, f.job.savedAt + 120000)
  assert.equal(submitAt, f.job.generatedAt + 129000)
  f.clock = submitAt - 1
  await f.runner.pump()
  assert(!f.calls.includes("submit"))
  f.clock = submitAt
  await Promise.all([
    f.runner.pump(),
    f.runner.pump(),
  ])
  assert.equal(f.job.status, "submitted")
  assert.equal(f.calls.filter(x => x === "submit").length, 1)
  assert.deepEqual(f.submitted, f.written)
  assert.equal(f.calls.filter(x => x === "generate").length, 1)
})
test("an existing countdown keeps its time but closing automatic submission cancels it", async (t) => {
  for (const mode of ["on", "off", "1min", "5min"]) {
    const f = setup(t)
    await f.run()
    const due = f.job.submitAt
    f.course.submit = mode
    f.clock = due - 1
    await f.runner.pump()
    assert.equal(f.submitted, undefined)
    if (mode === "on")
      assert.equal(f.job.submitAt, due)
    f.clock = due
    await f.runner.pump()
    assert.equal(f.job.status, mode === "on"
      ? "submitted"
      : "saved")
    assert.equal(f.job.submitAt, undefined)
    assert.equal(f.calls.filter(x => x === "submit").length, mode === "on"
      ? 1
      : 0)
  }
})

test("restarting keeps verified answers without restoring a submission timer or contacting the platform", async (t) => {
  const first = setup(t, { rate: 95 })
  await first.run()
  assert.equal(first.job.status, "waiting")
  const submitAt = first.job.submitAt
  const initial = first.stored
  first.runner.close()
  const f = setup(t, {
    rate: 95,
    external: 1,
    initial,
    initialTime: submitAt - 1,
  })
  f.observe([
    { ...f.item, status: "in-progress" },
  ])
  await f.runner.pump()
  assert.equal(f.job.status, "saved")
  assert.equal(f.job.savedVerified, true)
  assert.equal(f.job.submitAt, undefined)
  assert.equal(f.runner.answers(f.item.id).answers.length, f.questions.length)
  f.clock = submitAt
  await Promise.all([
    f.runner.pump(),
    f.runner.pump(),
    f.runner.syncCompleted(),
  ])
  assert.deepEqual(f.calls, [])
  assert.equal(f.timingReads, 0)
  assert.equal(f.job.status, "saved")
})
test("failed saving reuses the adjusted copy and arms a timer only on successful retry", async (t) => {
  const f = setup(t, { rate: 95, failedSave: true })
  await f.run()
  const saved = f.written
  assert.equal(f.job.status, "error")
  assert.equal(f.job.submitAt, undefined)
  f.clock = f.job.retryAt
  await f.runner.pump()
  assert.equal(f.job.submitAt, f.clock + 120000)
  assert.deepEqual(f.written, saved)
  assert.equal(f.calls.filter(c => c === "generate").length, 1)
})
test("two minutes that cannot fit before expiry never turn into an early hand-in", async (t) => {
  const f = setup(t, { seconds: 135 })
  await f.run()
  assert.equal(f.job.status, "saved")
  assert.equal(f.job.submissionIssue, "deadline")
  assert.equal(f.job.submitAt, undefined)
  assert(!f.submitted)
  f.clock += 150000
  await f.runner.pump()
  assert(!f.submitted)
})
test("a deadline draw is made once and can fall at both ends of the 2–3 minute interval", async (t) => {
  for (const fraction of [0, 0.4, 1]) {
    let draws = 0
    const f = setup(t, {
      submit: "on",
      random: () => {
        draws++
        return fraction
      },
    })
    await f.run()
    assert.equal(f.job.submitAt, f.job.end - (120000 + 60000 * fraction))
    await f.runner.pump()
    assert.equal(draws, 1)
    f.clock = f.job.submitAt
    await f.runner.pump()
    assert.equal(f.job.status, "submitted")
  }
})
test("removing a model while waiting retains saved answers without submitting them", async (t) => {
  const f = setup(t, { submit: "2min" })
  await f.run()
  assert.equal(f.job.status, "waiting")
  f.removeModel()
  f.clock = f.job.submitAt
  await f.runner.pump()
  assert.equal(f.job.status, "saved")
  assert.ok(!f.submitted)
})
test("a trusted assignment deadline is used when the platform reports no separate countdown", async (t) => {
  const f = setup(t, { submit: "on", seconds: null })
  f.item.deadline = f.clock + 700000
  await f.run()
  assert.equal(f.job.submitAt, f.item.deadline - 150000)
})
test("the runner schedules against the earlier limit and preserves the independent exam timer", async (t) => {
  for (const source of ["calendar", "cover", "before-write"]) {
    const f = setup(t, { seconds: 720, submit: "on" })
    const start = f.clock
    const deadline = start + 181000
    const cover = { deadline: deadline / 1000 }
    if (source === "calendar") {
      f.item.deadline = deadline
    }
    else if (source === "cover") {
      const prepare = f.exam.prepare
      f.exam.prepare = async () => ({
        ...(await prepare.call(f.exam)),
        cover,
      })
    }
    else {
      const save = f.exam.saveAnswers
      f.exam.saveAnswers = async (results) => {
        f.exam.beforeWrite({ cover })
        return save.call(f.exam, results)
      }
    }
    await f.run()
    assert.equal(f.job.end, start + 720000)
    assert.equal(f.job.deadline, deadline)
    assert.equal(f.job.submitAt, deadline - 150000)
    f.clock = f.job.submitAt - 1
    await f.runner.pump()
    assert(!f.submitted)
    f.clock++
    await Promise.all([
      f.runner.pump(),
      f.runner.pump(),
    ])
    assert.equal(f.calls.filter(x => x === "submit").length, 1)
  }
})
test("a late model submits after verified saving only while the earlier deadline is still open", async (t) => {
  for (const remaining of [160000, 18000, 9000]) {
    const f = setup(t, { submit: "on" })
    f.item.deadline = f.clock + remaining
    await f.run()
    assert.equal(f.calls.includes("save"), remaining > 13000)
    assert.equal(f.calls.includes("submit"), remaining > 22000)
    if (f.submitted)
      assert.deepEqual(f.calls.slice(-4), ["read", "save", "read", "submit"])
    assert.equal(f.job.retryAt, undefined)
  }
})
test("a faster running clock advances an existing deadline draw without more probes or redraws", async (t) => {
  let draws = 0
  const f = setup(t, {
    submit: "on",
    random: () => {
      draws++
      return 0.4
    },
  })
  await f.run()
  const first = f.job.submitAt
  f.clock = first - 299000
  f.exam.timing = async () => ({ has_limit: true, time_left: 320 })
  await f.runner.pump()
  assert.equal(f.job.submitAt, f.clock + 176000)
  assert.equal(f.job.end, f.clock + 320000)
  f.observe([
    { ...f.item, deadline: f.clock + 180000 },
  ])
  const earlier = f.clock + 36000
  assert.equal(f.job.submitAt, earlier)
  f.observe([
    { ...f.item, deadline: f.clock + 900000 },
  ])
  assert.equal(f.job.submitAt, earlier)
  assert.equal(draws, 1)
  f.clock = earlier
  await f.runner.pump()
  assert.equal(f.job.status, "submitted")
})
test("a deadline learned only on save can still move earlier without redrawing the lead", async (t) => {
  let draws = 0
  const f = setup(t, {
    submit: "on",
    seconds: null,
    random: () => {
      draws++
      return 0.5
    },
  })
  const cutoff = f.clock + 700000
  const save = f.exam.saveAnswers
  f.exam.saveAnswers = async (results) => {
    f.exam.beforeWrite({
      cover: { deadline: cutoff },
    })
    return save.call(f.exam, results)
  }
  await f.run()
  assert.equal(f.job.submitAt, cutoff - 150000)
  f.observe([
    { ...f.item, deadline: cutoff - 300000 },
  ])
  assert.equal(f.job.submitAt, cutoff - 450000)
  assert.equal(draws, 1)
})
test("a later classroom alias shortens the waiting timer but not another course or a cancelled job", async (t) => {
  const f = setup(t, { submit: "on" })
  f.item.resourceId = "96"
  await f.run()
  const first = f.job.submitAt
  const alias = {
    ...f.item,
    id: "42:exam:96",
    examId: "96",
    deadline: f.clock + 110000,
  }
  f.observe([
    { ...alias, courseId: "44", id: "44:exam:96" },
  ])
  assert.equal(f.job.submitAt, first)
  f.observe([alias])
  assert.equal(f.job.submitAt, f.clock)
  f.runner.cancel(f.item.id)
  await f.runner.pump()
  assert.equal(f.job.status, "cancelled")
  assert(!f.submitted)
})
test("shortening the deadline never turns a two-minute hold into immediate submission", async (t) => {
  for (const expired of [false, true]) {
    const f = setup(t)
    await f.run()
    const due = f.job.submitAt
    f.observe([
      { ...f.item, deadline: due, expired },
    ])
    assert.equal(f.job.status, expired ? "platform" : "saved")
    assert.equal(f.job.savedVerified, true)
    assert.equal(f.job.submissionIssue, "deadline")
    assert.equal(f.job.submitAt, undefined)
    f.clock = due
    await f.runner.pump()
    assert(!f.submitted)
  }
})
test("deadline changes before the final write prevent both a new answer and a late submit", async (t) => {
  for (const method of ["saveAnswers", "submitSaved"]) {
    const f = setup(t, { submit: "immediate" })
    f.exam[method] = async function () {
      this.beforeWrite({
        cover: { deadline: f.clock / 1000 },
      })
      f.calls.push("sent-after-expiry")
    }
    await f.run()
    await f.runner.pump()
    assert(!f.calls.includes("sent-after-expiry"))
    assert(!f.submitted)
    assert.equal(f.job.submitAt, undefined)
    assert.equal(f.job.retryAt, undefined)
    if (method === "submitSaved")
      assert.equal(f.job.submissionIssue, "deadline")
  }
})
test("a save retry requires the currently visible paper revision and preserves the original answers", async (t) => {
  const f = setup(t, { failedSave: true })
  await f.run()
  const revision = f.job.paperRevision
  const retryAt = f.job.retryAt
  assert.ok(revision)
  assert.equal(f.job.failureStage, "save")
  for (const stale of [undefined, "stale"]) {
    await assert.rejects(f.runner.retry(f.item.id, { revision: stale }), /试卷已变化/)
    assert.equal(f.job.retryAt, retryAt)
    assert.equal(f.calls.filter(x => x === "save").length, 1)
  }
  await f.runner.retry(f.item.id, { revision })
  assert.notEqual(f.job.paperRevision, revision)
  assert.equal(f.job.status, "waiting")
  assert.equal(f.calls.filter(x => x === "generate").length, 1)
  assert.equal(f.calls.filter(x => x === "save").length, 2)
})
for (const type of [5, 9]) {
  test(`type ${type} rejects a changed paper before the first generated save`, async (t) => {
    const f = setup(t, { submit: "immediate" })
    f.item.type = type
    const prepare = f.exam.prepare.bind(f.exam)
    f.exam.prepare = async (options) => {
      const paper = structuredClone(await prepare())
      if (f.calls.includes("generate")) {
        assert.equal(options.readOnly, true)
        paper.questions[0].options[0].content = "改后选项"
      }
      return paper
    }
    await f.run()
    assert.equal(f.written, undefined)
    assert.equal(f.submitted, undefined)
    assert.match(f.job.message, /试卷内容已变化/)
    assert.equal(f.job.canResume, true)
    assert.equal(f.job.hasAnswers, false)
    assert.equal(f.job.retryAt, undefined)
    assert.equal(f.job.submitAt, undefined)
  })

  test(`type ${type} rechecks a saved paper after the countdown, even under concurrent ticks`, async (t) => {
    const f = setup(t)
    f.item.type = type
    await f.run()
    assert.equal(f.job.status, "waiting")
    let checks = 0
    f.exam.prepare = async ({ readOnly }) => {
      assert.equal(readOnly, true)
      checks++
      const questions = structuredClone(f.questions)
      questions[0].body = "相同题号下的新题"
      return { questions }
    }
    f.clock = f.job.submitAt
    await Promise.all([
      f.runner.pump(),
      f.runner.pump(),
    ])
    await f.runner.pump()
    assert.equal(f.submitted, undefined)
    assert.equal(checks, 1)
    assert.equal(f.calls.filter(op => op === "save").length, 1)
    assert.match(f.job.message, /试卷内容已变化/)
    assert.equal(f.job.canResume, true)
    assert.equal(f.job.savedVerified, false)
    assert.equal(f.job.paperRevision, undefined)
    assert.equal(f.job.submitAt, undefined)
    assert.equal(f.job.retryAt, undefined)
  })
}
test("a failed paper check or external submission at the due time never triggers a second write", async (t) => {
  for (const submitted of [false, true]) {
    const f = setup(t)
    await f.run()
    f.exam.prepare = async () => submitted
      ? { submitted }
      : { unavailable: true }
    f.clock = f.job.submitAt
    await f.runner.pump()
    await f.runner.pump()
    assert.equal(f.submitted, undefined)
    assert.equal(f.job.savedVerified, true)
    assert.equal(f.job.status, submitted ? "submitted" : "saved")
    assert.equal(f.job.submissionIssue, submitted ? undefined : "preflight")
    assert.equal(f.job.submitAt, undefined)
  }
})

test("saving again never reuses answers after a change to a question with the same ID", async (t) => {
  for (const [changed, automatic] of [
    [
      q => (q.body = "another question"),
      true,
    ],
    [
      q => (q.options[0].content = "changed option"),
      false,
    ],
    [
      q => (q.groupHtml = "new reading passage"),
      true,
    ],
    [
      q => (q.raw.audio = "https://mock.yuketang.cn/new.mp3"),
      false,
    ],
  ]) {
    const f = setup(t, { failedSave: true, submit: "immediate" })
    await f.run()
    const prepare = f.exam.prepare
    f.exam.prepare = async () => {
      const paper = structuredClone(await prepare.call(f.exam))
      changed(paper.questions[0])
      return paper
    }
    if (automatic) {
      f.clock = f.job.retryAt
      await f.runner.pump()
    }
    else {
      await f.runner.retry(f.item.id, { revision: f.job.paperRevision })
    }
    assert.equal(f.job.status, "error")
    assert.match(f.job.message, /试卷内容已变化/)
    assert.equal(f.job.canRetry, false)
    assert.equal(f.job.canResume, true)
    assert.equal(f.job.hasAnswers, false)
    assert.equal(f.job.paperRevision, undefined)
    assert(!f.job.submitAt)
    assert(!f.job.retryAt)
    f.clock += 20000
    await f.runner.pump()
    assert.equal(f.calls.filter(s => s === "generate").length, 1)
    assert.equal(f.calls.filter(s => s === "save").length, 1)
    assert(!f.submitted)
  }
})
test("an expired timing probe cancels the wait without a write", async (t) => {
  for (const value of [0, -1, null, "invalid"]) {
    const f = setup(t, { submit: "on" })
    await f.run()
    f.clock = f.job.submitAt - 50000
    f.exam.timing = async () => ({ has_limit: true, time_left: value })
    await f.runner.pump()
    assert.equal(f.job.submissionIssue, "deadline")
    assert.equal(f.job.submitAt, undefined)
    assert(!f.submitted)
  }
})
test("late receipt, cover changes and manual starts cannot turn into automatic answers", async (t) => {
  const f = setup(t, { listening: true })
  f.item.status = "in-progress"
  await f.run()
  assert.equal(f.job.status, "external")
  assert.deepEqual(f.calls, [])
  const g = setup(t, { listening: true, external: 1 })
  await g.run()
  assert.equal(g.job.status, "external")
  assert.deepEqual(g.calls, ["cover"])
  const h = setup(t, { listening: true })
  const waiting = h.run()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.speech.status().phase, "prompt")
  assert.equal(h.job.activityStage, "deploy")
  h.official = 1
  h.speech.deploy()
  await waiting
  assert.equal(h.job.status, "external")
  assert.deepEqual(h.calls, ["cover", "deploy", "cover"])
  const m = setup(t)
  await m.runner.requestStart(m.item, { useAI: false })
  await m.runner.pump()
  assert.deepEqual(m.calls, ["cover", "start"])
  assert.equal(m.job.status, "active")
})
test("explicit refusal to deploy cancels only this task with no automatic retries", async (t) => {
  const f = setup(t, { listening: true })
  const waiting = f.run()
  await new Promise(resolve => setImmediate(resolve))
  f.speech.skip()
  await waiting
  f.clock += 90000
  await f.runner.pump()
  assert.equal(f.job.status, "cancelled")
  assert.deepEqual(f.calls, ["cover"])
})
test("authorized listening tasks transcribe before generation and verification before submission", async (t) => {
  const f = setup(t, { listening: true, submit: "immediate" })
  const waiting = f.run()
  await new Promise(resolve => setImmediate(resolve))
  f.speech.deploy()
  await waiting
  assert.deepEqual(f.calls, [
    "cover",
    "deploy",
    "cover",
    "start",
    "read",
    "transcribe",
    "generate",
    "read",
    "save",
    "read",
    "submit",
  ])
  assert.deepEqual(
    f.events.filter(x => [
      "deploy",
      "transcribe",
      "generate",
      "saving",
      "submitted",
    ].includes(x)),
    [
      "deploy",
      "transcribe",
      "generate",
      "saving",
      "submitted",
    ],
  )
})
test("exam and quiz previews never read a paper before start, and exercise previews do not start it", async (t) => {
  const f = setup(t)
  for (const type of [5, 9]) {
    const page = await f.runner.preview({ ...f.item, type })
    assert.equal(page.status, "pending")
    assert.equal(page.questionCount, 20)
    assert.deepEqual(page.questions, [])
  }
  assert.deepEqual(f.calls, ["cover", "cover"])
  f.questions[0].html = "<p>问题<br>第二行</p>"
  f.questions[0].raw.content = {
    Options: [
      { value: "<sup>2</sup>", answer: "secret" },
    ],
  }
  const page = await f.runner.preview({ ...f.item, type: 6 })
  assert.equal(page.questions.length, 20)
  assert.equal(page.questions[0].body, f.questions[0].html)
  assert.equal(page.questions[0].options[0].content, "<sup>2</sup>")
  assert.equal(JSON.stringify(page).includes("secret"), false)
  assert(!f.job)
  f.official = 1
  assert.equal((await f.runner.preview(f.item)).questions.length, 20)
  assert(!f.calls.includes("start"))
  assert(!f.calls.includes("save"))
})
test("an external exam without an existing local session cannot trigger a login during preview", async () => {
  const exam = new ExamClient(
    {
      profile: { id: "7" },
      epoch: 1,
    },
    { courseId: "42" },
  )
  exam.cover = async () =>
    (exam.coverInfo = {
      result: { status: 1 },
    })
  exam.login = () => assert.fail("no new exam login")
  exam.transport = () => assert.fail("no paper access")
  assert.deepEqual(await exam.prepare({ readOnly: true }), { unavailable: true })
})
test("a newly opened task can be discovered once, but a manual start during its delay is final", () => {
  let now = 1000000
  const d = createHomeworkDiscovery({
    now: () => now,
    resolvePolicy: () => ({ autoStart: true, startDelayMs: 120000 }),
  })
  const existing = { id: "42:8", type: 5, courseId: "42" }
  d.observe("7", [
    { ...existing, locked: true },
  ])
  now++
  const fresh = { ...existing, id: "42:9", publishedAt: now }
  const manuallyStarted = { ...fresh, id: "42:10" }
  assert.deepEqual(
    d.observe("7", [
      existing,
      { ...fresh, locked: true },
      { ...manuallyStarted, locked: true },
    ]),
    [existing.id],
  )
  assert.deepEqual(
    d.candidates("7", [
      existing,
      { ...fresh, locked: true },
      { ...manuallyStarted, locked: true },
    ]),
    [],
  )
  d.observe("7", [existing, fresh, manuallyStarted])
  assert(d.hasPending("7"))
  now += 119999
  assert.deepEqual(d.candidates("7", [existing, fresh, manuallyStarted]), [])
  d.observe("7", [
    existing,
    fresh,
    { ...manuallyStarted, status: "in-progress" },
  ])
  now++
  assert.deepEqual(
    d.candidates("7", [existing, fresh, manuallyStarted]).map(candidate => candidate.item.id),
    [fresh.id],
  )
  d.consume("7", fresh.id)
  assert(!d.hasPending("7"))
})
test("old start-only preferences stay inactive and model order survives edits and reloading", () => {
  const p = resolveHomeworkPolicy(
    {
      courseAIPolicies: {
        7: {
          42: { autoStart: "on", generate: "off", submit: "immediate" },
        },
      },
    },
    "7",
    "42",
  )
  assert(!p.autoStart && !p.submit && !p.generate)
  const c = new Connections()
  const url = "https://mock.invalid/v1"
  const first = c.save({
    name: "first",
    url,
    models: ["a", "b"],
  }).groups[0]
  c.save({ name: "second", url, model: "c" })
  c.save({
    id: first.id,
    name: "first",
    url,
    models: ["b", "a", "d"],
  })
  const restored = new Connections(c.export())
  const ordered = restored.status().connections
  assert.deepEqual(restored.status().groups[0].models, ["b", "a", "d"])
  assert.deepEqual(
    ordered.map(row => row.model),
    ["a", "b", "c", "d"],
  )
})

test("the manual action removes a delayed assignment before opening the official page", async (t) => {
  const f = setup(t)
  f.course.autoStart = "2"
  f.observe([])
  f.item.publishedAt = ++f.clock
  f.observe([f.item])
  await f.runner.pump()
  f.runner.selectManual(f.item)
  f.clock += 120001
  await f.runner.pump()
  assert.deepEqual(f.calls, [])
  assert(!f.job)
})

test("a manual start while waiting for a listening download clears its countdown", async (t) => {
  const f = setup(t, { listening: true })
  const task = f.run()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.speech.status().phase, "prompt")
  f.runner.selectManual(f.item)
  await task
  assert.equal(f.job.status, "cancelled")
  assert.equal(f.speech.status().phase, "idle")
  f.clock += 30000
  f.speech.tick()
  await f.runner.pump()
  assert.deepEqual(f.calls, ["cover"])
})

test("a pending listening prompt does not hold the next scan or start another copy", async (t) => {
  const f = setup(t, { listening: true })
  f.observe([])
  f.item.publishedAt = ++f.clock
  f.observe([f.item])
  const first = f.runner.pump()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.speech.status().phase, "prompt")
  f.official = 1
  const second = {
    ...f.item,
    id: "42:12",
    listening: false,
    publishedAt: ++f.clock,
  }
  f.observe([f.item, second])
  await f.runner.pump()
  assert.equal(f.runner.status().find(j => j.id === second.id)?.status, "external")
  f.speech.skip()
  await first
  assert.deepEqual(f.calls, ["cover", "cover"])
})

test("once a start is sent the manual action cannot silently interrupt its confirmation", async (t) => {
  const f = setup(t)
  let finish
  f.exam.start = async function () {
    this.beforeStart()
    this.onStartRequested()
    await new Promise((resolve) => {
      finish = resolve
    })
    return { started: true }
  }
  const running = f.runner.requestStart(f.item, { automatic: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.throws(() => f.runner.selectManual(f.item), /已发送开始请求/)
  finish()
  await running
  assert(f.job.appStarted)
})

test("a new externally-started list entry cancels retry even when the cover is stale", async (t) => {
  const f = setup(t)
  f.exam.cover = async () => {
    throw new Error("timeout")
  }
  await f.runner.requestStart(f.item, { automatic: true })
  assert(f.job.canRetry && f.job.retryAt)
  f.item.status = "in-progress"
  await f.runner.requestStart(f.item, { automatic: true })
  assert.equal(f.job.status, "external")
  assert(!f.job.canRetry && !f.job.retryAt)
})
test("a malformed accuracy setting cannot silently change model answers", () => {
  const policy = require("../public/ai-policy.js")
  assert.throws(() => policy.updatePolicy({}, "7", "42", "targetRate", 97), /步进/)
  const settings = {
    courseAIPolicies: {
      7: {
        42: { targetRate: 97, autoStart: "on", generate: model },
      },
    },
  }
  assert.equal(resolveHomeworkPolicy(settings, "7", "42").targetRate, 100)
})
test("an external start just before login does not acquire a second exam session", async () => {
  const p = {
    profile: { id: "7" },
    epoch: 1,
    request: () => assert.fail("no login or start after a foreign start"),
  }
  const exam = new ExamClient(p, { courseId: "42" })
  let calls = 0
  exam.cover = async () => ({
    result: {
      status: calls++
        ? 1
        : 0,
    },
  })
  assert.deepEqual(await exam.start(), { external: true })
  assert.equal(calls, 2)
})
test("ambiguous or locked status at the final cover check blocks the start write", async () => {
  for (const last of [
    {
      result: { status: null },
    },
    {
      result: { status: "" },
    },
    {
      result: { status: false },
    },
    {
      result: {
        status: [0],
      },
    },
    {
      result: { status: 0 },
      is_locked: true,
    },
  ]) {
    const exam = new ExamClient(
      {
        profile: { id: "7" },
        epoch: 1,
      },
      { courseId: "42" },
    )
    let final = false
    exam.cover = async () =>
      final
        ? last
        : {
            result: { status: 0 },
          }
    exam.login = async () => {}
    exam.transport = async (route) => {
      assert(route.includes("entry_info"))
      final = true
    }
    await assert.rejects(exam.start(), /未开始/)
    assert.equal(exam.startRequested, false)
  }
})
test("null, boolean and empty quiz statuses cannot become a zero start flag", async () => {
  const { QuizClient } = require("../lib/activity-client.cjs")
  for (const status of [
    null,
    "",
    false,
    [0],
  ]) {
    const quiz = new QuizClient(
      {
        profile: { id: "7" },
        epoch: 1,
      },
      { courseId: "42" },
    )
    quiz.api = async (name) => {
      assert.equal(name, "user_quiz_status")
      return { status }
    }
    await assert.rejects(quiz.start(), /不可确认/)
  }
})
