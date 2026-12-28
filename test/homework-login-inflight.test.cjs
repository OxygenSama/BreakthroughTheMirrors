const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

const profile = { id: "7" }
const courseId = "42"
function item(leaf, props = {}) {
  return {
    id: `${courseId}:${leaf}`,
    type: 5,
    courseId,
    title: `合成试卷 ${leaf}`,
    ...props,
  }
}
function answer(id, key) {
  return [
    {
      problem_id: id,
      result: [key],
    },
  ]
}

test("a login cancellation reaches the underlying model fetch with and without search", async () => {
  for (const webSearch of [false, true]) {
    const controller = new AbortController()
    let calls = 0
    let actual
    const ai = new AI(async (_url, options) => {
      calls++
      actual = options.signal
      return new Promise((_, reject) => {
        actual.addEventListener("abort", () => reject(actual.reason), { once: true })
      })
    })
    ai.config = { url: "https://fixture.invalid/v1", model: "fixture" }
    const running = ai.answerAssignment(
      [
        {
          id: "1",
          body: "Fixture prompt",
          type: 1,
          options: [],
        },
      ],
      [],
      {
        signal: controller.signal,
        webSearch,
        search: () => assert.fail("Unexpected search"),
      },
    )
    assert.equal(calls, 1)
    assert.equal(actual.aborted, false)
    controller.abort()
    assert.equal(actual.aborted, true)
    await assert.rejects(running)
    assert.equal(calls, 1)
  }
})

function fixture(t, { scan, cover, generate, transcribe } = {}) {
  let clock = 2_000_000_000_000
  let listed = []
  const platform = {
    profile,
    epoch: 0,
    request() {
      throw new Error("The fixture cannot make real platform requests")
    },
  }
  const coursePolicy = { autoStart: "on", generate: "on", submit: "immediate" }
  const official = new Map()
  const activity = []
  const persistedDiscovery = []
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    now: () => clock,
    getSettings: () => ({
      homeworkCoursePolicies: {
        [profile.id]: { [courseId]: coursePolicy },
      },
    }),
    homework: { scan: scan ?? (async () => ({ items: listed })) },
    persistDiscovery(rows) {
      persistedDiscovery.push(structuredClone(rows))
    },
    getAI: () => ({
      config: {},
      async answerAssignment([question], transcripts, options) {
        return generate?.(question, transcripts, options) ?? answer(question.id, "B")
      },
    }),
    speech: {
      async prepare() {},
      async transcribe(url, progress, options) {
        return transcribe?.(url, progress, options) ?? "Offline transcript from a fixture."
      },
    },
    makeExam(_platform, paper) {
      const epoch = platform.epoch
      const record = action => activity.push({ id: paper.id, epoch, action })
      const timing = { has_limit: true, time_left: 600 }
      record("client")
      return {
        async cover() {
          record("cover")
          await cover?.(paper)
          return {
            result: { status: official.get(paper.id) ?? 0 },
          }
        },
        async start() {
          this.beforeStart()
          record("start")
          official.set(paper.id, 1)
          return { started: true }
        },
        async timing() {
          record("timing")
          return timing
        },
        async prepare() {
          record("prepare")
          const question = {
            id: paper.id,
            type: 1,
            body: "合成题干",
            options: [
              { key: "A", label: "A", content: "选项甲" },
              { key: "B", label: "B", content: "选项乙" },
            ],
          }
          if (paper.listening)
            question.raw = { Body: "<audio src=\"https://mock.yuketang.cn/fixture.mp3\"></audio>" }
          return {
            questions: [question],
            timing,
          }
        },
        async savedAnswers() {
          record("read-saved")
          return new Map()
        },
        async saveAnswers(results) {
          this.beforeWrite()
          record("save")
          return { saved: true, verifiedAnswers: results.length }
        },
        async submitSaved() {
          this.beforeSubmit()
          record("submit")
          official.set(paper.id, 2)
          return { confirmed: true }
        },
      }
    },
  })
  t.after(() => runner.close())
  return {
    runner,
    platform,
    coursePolicy,
    activity,
    persistedDiscovery,
    get clock() {
      return clock
    },
    set clock(value) {
      clock = value
    },
    observe(items) {
      listed = items
      return runner.observe({ items })
    },
    job(id) {
      return runner.status().find(job => job.id === id)
    },
  }
}

function signInAgain({ platform, runner }, transition) {
  if (transition === "relogin") {
    platform.profile = null
    platform.epoch++
    runner.syncSession()
    assert.deepEqual(runner.status(), [])
    platform.profile = { ...profile }
  }
  platform.epoch++
  runner.syncSession()
}

for (const transition of ["epoch", "relogin"]) {
  test(
    `old AI and speech cannot write after same-account ${transition}, even if they finish late`,
    { timeout: 2500 },
    async (t) => {
      const aiItem = item(11)
      const speechItem = item(12, { listening: true })
      const enteredAI = Promise.withResolvers()
      const enteredSpeech = Promise.withResolvers()
      const releaseAI = Promise.withResolvers()
      const releaseSpeech = Promise.withResolvers()
      const generated = []
      t.after(() => {
        releaseAI.resolve()
        releaseSpeech.resolve()
      })
      const f = fixture(t, {
        async generate(question, _transcripts, { signal } = {}) {
          generated.push(question.id)
          if (question.id === aiItem.id && f.platform.epoch === 0) {
            enteredAI.resolve(signal)
            await releaseAI.promise
            return answer(question.id, "A")
          }
          return answer(question.id, "B")
        },
        async transcribe(_url, _progress, { signal } = {}) {
          enteredSpeech.resolve(signal)
          await releaseSpeech.promise
          return "A late transcript from the previous login."
        },
      })
      await Promise.all([
        f.runner.requestStart(aiItem),
        f.runner.requestStart(speechItem),
      ])
      const oldPump = f.runner.pump()
      const signals = await Promise.all([enteredAI.promise, enteredSpeech.promise])
      assert.ok(signals.every(signal => signal instanceof AbortSignal && !signal.aborted))
      assert.equal(f.job(aiItem.id).activityStage, "generate")
      assert.equal(f.job(speechItem.id).activityStage, "transcribe")

      signInAgain(f, transition)
      assert.ok(signals.every(signal => signal.aborted))
      assert.equal(f.job(aiItem.id).status, "cancelled")
      assert.equal(f.job(speechItem.id).status, "cancelled")

      f.observe([])
      const newItem = item(13, { publishedAt: ++f.clock })
      f.observe([newItem])
      const reopened = { ...aiItem, status: "in-progress" }
      const adopted = await f.runner.adopt(reopened)
      assert.equal(adopted.status, "active")
      await f.runner.generate(reopened)
      await f.runner.pump()

      assert.equal(f.job(newItem.id).status, "submitted")
      assert.equal(f.job(aiItem.id).status, "ready")
      const newRevision = f.job(aiItem.id).paperRevision
      const newResponses = [
        {
          id: aiItem.id,
          values: ["B"],
          locked: false,
        },
      ]
      assert.ok(newRevision)
      assert.deepEqual(f.runner.responses(aiItem.id), newResponses)

      releaseAI.resolve()
      releaseSpeech.resolve()
      await oldPump
      assert.equal(f.job(aiItem.id).paperRevision, newRevision)
      assert.deepEqual(f.runner.responses(aiItem.id), newResponses)
      assert.equal(f.job(speechItem.id).status, "cancelled")
      assert.equal(f.job(speechItem.id).hasAnswers, false)
      assert.ok(!generated.includes(speechItem.id))
      assert.deepEqual(
        f.activity.filter(call => ["save", "submit"].includes(call.action)),
        [
          { id: newItem.id, epoch: f.platform.epoch, action: "save" },
          { id: newItem.id, epoch: f.platform.epoch, action: "submit" },
        ],
      )
    },
  )
}

test(
  "the first scan from an older same-account login cannot establish the new baseline",
  { timeout: 2500 },
  async (t) => {
    const oldStarted = Promise.withResolvers()
    const newStarted = Promise.withResolvers()
    const oldScan = Promise.withResolvers()
    const newScan = Promise.withResolvers()
    t.after(() => {
      oldScan.resolve({ items: [] })
      newScan.resolve({ items: [] })
    })
    let scanCount = 0
    const f = fixture(t, {
      scan() {
        scanCount++
        if (scanCount === 1) {
          oldStarted.resolve()
          return oldScan.promise
        }
        assert.equal(scanCount, 2)
        newStarted.resolve()
        return newScan.promise
      },
    })
    const oldPump = f.runner.pump()
    await oldStarted.promise
    f.clock++
    signInAgain(f, "relogin")
    const newPump = f.runner.pump()
    await newStarted.promise

    const stale = item(11)
    oldScan.resolve({
      items: [stale],
    })
    await oldPump
    const baseline = item(12, { publishedAt: ++f.clock })
    newScan.resolve({
      items: [baseline],
    })
    await newPump

    assert.deepEqual(f.activity, [])
    assert.deepEqual(f.runner.status(), [])
    const known = f.persistedDiscovery.at(-1).find(row => row.owner === profile.id).known
    assert.deepEqual(known, [baseline.id])
    const fresh = item(13, { publishedAt: ++f.clock })
    assert.deepEqual(f.observe([baseline, fresh]), [baseline.id])
    await f.runner.pump()
    assert.equal(f.job(fresh.id).status, "submitted")
    assert.ok(f.activity.every(call => call.id === fresh.id))
  },
)

test("same-account relogin leaves earlier pending submission and retry inert after their due times", async (t) => {
  const waiting = item(11)
  const retry = item(12)
  const f = fixture(t, {
    cover(paper) {
      if (paper.id === retry.id)
        throw new Error("Temporary fixture read failure")
    },
  })
  f.coursePolicy.submit = "2min"
  await f.runner.requestStart(waiting)
  await f.runner.requestStart(retry)
  await f.runner.pump()
  const waitingJob = f.job(waiting.id)
  const retryJob = f.job(retry.id)
  assert.equal(waitingJob.status, "waiting")
  assert.ok(waitingJob.savedVerified && waitingJob.submitAt > f.clock)
  assert.equal(retryJob.status, "error")
  assert.ok(retryJob.retryAt > f.clock)
  const previousCalls = [...f.activity]

  signInAgain(f, "relogin")
  f.observe([
    { ...waiting, status: "in-progress" },
    retry,
  ])
  f.clock = Math.max(waitingJob.submitAt, retryJob.retryAt) + 1
  await Promise.all([
    f.runner.pump(),
    f.runner.pump(),
    f.runner.syncCompleted(),
  ])

  assert.deepEqual(f.activity, previousCalls)
  assert.equal(f.job(waiting.id).status, "saved")
  assert.equal(f.job(waiting.id).savedVerified, true)
  assert.equal(f.job(waiting.id).submitAt, undefined)
  assert.equal(f.job(retry.id).retryAt, undefined)
  assert.equal(f.job(retry.id).canRetry, false)
})
