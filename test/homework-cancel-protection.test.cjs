const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { canRestart } = require("../lib/restart-guard.cjs")
const { createSpeechDeployment } = require("../lib/speech-deployment.cjs")
const { reconcile } = require("../public/homework-paper.js")

const questions = [
  {
    id: "1",
    type: 1,
    body: "Choice",
    options: [
      { key: "A" },
      { key: "B" },
    ],
  },
  { id: "2", type: 5, body: "Text" },
]
const modelAnswers = [
  {
    problem_id: "1",
    result: ["A"],
  },
  {
    problem_id: "2",
    result: { content: "generated" },
  },
]

async function setup(t, { type = 5, manual = false, automatic = false, listening = false } = {}) {
  const platform = {
    profile: { id: "7" },
    epoch: 1,
  }
  const state = {
    clock: 2e12,
    official: manual || automatic
      ? 0
      : 1,
    writes: [],
    calls: 0,
  }
  const item = {
    id: "42:9",
    courseId: "42",
    type,
    deadline: state.clock + 600000,
  }
  const speech = createSpeechDeployment({
    engine: {
      isReady: () => false,
    },
    now: () => state.clock,
  })
  const client = {
    async cover() {
      return {
        result: { status: state.official },
      }
    },
    async start() {
      this.beforeStart()
      state.official = 1
      return { started: true }
    },
    async timing() {
      return { has_limit: true, time_left: 300 }
    },
    async prepare() {
      await state.beforeRead?.()
      const paper = listening
        ? questions.map(q => ({
            ...q,
            raw: { audio: "https://mock.yuketang.cn/clip.mp3" },
          }))
        : questions
      return { questions: paper, timing: await this.timing() }
    },
    async savedAnswers() {
      return new Map([
        [
          "1",
          ["B"],
        ],
      ])
    },
    async saveAnswers(results) {
      this.beforeWrite()
      state.writes.push(results)
      return { saved: true, verifiedAnswers: results.length }
    },
    async submitSaved() {
      this.beforeSubmit()
      await state.beforeSubmit?.()
      state.official = 2
      return { confirmed: true }
    },
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    now: () => state.clock,
    makeExam: () => client,
    makeQuiz: () => client,
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "on", generate: "on", submit: "immediate" },
        },
      },
    }),
    homework: {
      scan: async () => ({ items: [] }),
    },
    speech,
    getAI: () => ({
      config: { id: "fixture" },
      async answerAssignment(_paper, _clips, options) {
        state.calls++
        return state.answer
          ? state.answer(options)
          : modelAnswers
      },
    }),
  })
  t.after(() => {
    runner.close()
    speech.close()
  })
  const opened
    = automatic || manual
      ? await runner.requestStart(item, { automatic, useAI: automatic, interactive: manual })
      : await runner.adopt(item)
  const restartable = () =>
    canRestart({
      jobs: runner.status(),
      scheduledStart: runner.hasScheduledStart(),
      speech: speech.status(),
    })
  return {
    state,
    item,
    runner,
    platform,
    speech,
    opened,
    restartable,
    job: () => runner.status()[0],
  }
}

function assertEditing(f, revision = f.opened.paperRevision) {
  const job = f.job()
  assert.equal(job.status, "active")
  assert.equal(job.interactive, true)
  assert.equal(job.paperRevision, revision)
  assert.equal(job.canRetry, false)
  assert.equal(job.retryAt, undefined)
  assert.equal(job.submitAt, undefined)
  assert.equal(job.progress, undefined)
  assert.equal(f.restartable(), false)
}

for (const manual of [false, true]) {
  test(`stopping queued AI keeps ${manual ? "a manually opened quiz" : "an adopted exam"} editable`, async (t) => {
    const f = await setup(t, {
      manual,
      type: manual ? 9 : 5,
    })
    const draft = new Map()
    const render = () => reconcile(questions, f.runner.responses(f.item.id), draft, false)
    const rows = render()
    rows[1].values = ["manual edit"]
    rows[1].dirty = true
    assert.equal((await f.runner.generate(f.item)).status, "queued")
    for (let i = 0; i < 2; i++) {
      f.runner.cancel(f.item.id)
      assertEditing(f)
    }
    await f.runner.pump()
    assert.equal(f.state.calls, 0)
    assert.equal(render()[0].locked, true)
    assert.deepEqual(render()[1].values, ["manual edit"])
    assert.deepEqual(f.state.writes, [])
    f.state.official = 2
    await f.runner.syncCompleted()
    assert.equal(f.job().status, "submitted")
    assert.equal(f.restartable(), true)
  })
}

test("a cancelled model cannot block manual submission or replace the receipt when it returns late", async (t) => {
  const f = await setup(t)
  const entered = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const submitting = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  f.state.answer = ({ signal }) => {
    entered.resolve(signal)
    return answer.promise
  }
  f.state.beforeSubmit = () => {
    submitting.resolve()
    return receipt.promise
  }
  await f.runner.generate(f.item)
  const processing = f.runner.pump()
  const signal = await entered.promise
  assert.equal(f.job().status, "answering")
  f.runner.cancel(f.item.id)
  assert.equal(signal.aborted, true)
  assertEditing(f)
  const submitted = f.runner.turnIn(
    f.item,
    [
      {
        id: "1",
        values: ["B"],
      },
      {
        id: "2",
        values: ["manual edit"],
      },
    ],
    f.opened.paperRevision,
  )
  await submitting.promise
  f.runner.cancel(f.item.id)
  assert.equal(f.job().status, "submitting")
  assert.equal(f.restartable(), false)
  receipt.resolve()
  await submitted
  answer.resolve(modelAnswers)
  await processing
  assert.equal(f.state.writes.length, 1)
  assert.equal(f.state.writes[0][1].result.content, "manual edit")
  assert.equal(f.job().status, "submitted")
  assert.equal(f.job().hasAnswers, false)
  assert.equal(f.restartable(), true)
})

test("cancelling a paper reread keeps the consent revision and a later manual generation still works", async (t) => {
  const f = await setup(t)
  const consent = await f.runner.adopt(f.item, {
    overwrite: true,
    revision: f.opened.paperRevision,
  })
  const read = Promise.withResolvers()
  f.state.beforeRead = () => read.promise
  await f.runner.generate(f.item)
  const processing = f.runner.pump()
  assert.equal(f.job().status, "preparing")
  f.runner.cancel(f.item.id)
  assertEditing(f, consent.paperRevision)
  assert.equal(f.job().overwriteAnswers, true)
  read.resolve()
  await processing
  assert.equal(f.state.calls, 0)
  await f.runner.generate(f.item)
  await f.runner.pump()
  assert.equal(f.job().status, "ready")
  assert.notEqual(f.job().paperRevision, consent.paperRevision)
  assert.equal(f.restartable(), false)
  assert.deepEqual(f.state.writes, [])
})

test("a delayed result cannot displace a second generation started immediately after cancel", async (t) => {
  const f = await setup(t)
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const entered = Promise.withResolvers()
  f.state.answer = () => {
    entered.resolve()
    return first.promise
  }
  await f.runner.generate(f.item)
  const original = f.runner.pump()
  await entered.promise
  f.runner.cancel(f.item.id)
  const restarted = Promise.withResolvers()
  f.state.answer = ({ signal }) => {
    restarted.resolve(signal)
    return second.promise
  }
  await f.runner.generate(f.item)
  const replacement = f.runner.pump()
  const signal = await restarted.promise
  first.resolve(modelAnswers)
  // Either pump may have dispatched the replacement after its scan finished.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.job().status, "answering")
  assert.equal(f.job().hasAnswers, false)
  assert.equal(signal.aborted, false)
  second.resolve(modelAnswers)
  await Promise.all([original, replacement])
  assert.equal(f.job().status, "ready")
  assert.equal(f.state.calls, 2)
  assert.deepEqual(f.state.writes, [])
})

test("cancelling after the paper expired or the account changed never reactivates the editor", async (t) => {
  for (const changed of [false, true]) {
    const f = await setup(t)
    await f.runner.generate(f.item)
    if (changed)
      f.platform.epoch++
    else f.state.clock = f.job().deadline
    f.runner.cancel(f.item.id)
    await f.runner.pump()
    assert.equal(f.job().status, "cancelled")
    assert.equal(f.job().interactive, false)
    assert.equal(f.restartable(), true)
    assert.equal(f.state.calls, 0)
    assert.deepEqual(f.state.writes, [])
  }
})

test("cancelling a retry leaves no scheduled generation or submission and expires with the paper", async (t) => {
  const f = await setup(t)
  f.state.answer = () => {
    throw new Error("Transient model failure")
  }
  await f.runner.generate(f.item)
  await f.runner.pump()
  assert.ok(f.job().retryAt)
  f.runner.cancel(f.item.id)
  f.state.clock += 60000
  await f.runner.pump()
  assertEditing(f)
  assert.equal(f.state.calls, 1)
  f.state.clock = f.job().deadline
  assert.equal(f.restartable(), true)
  assert.equal(f.job().interactive, false)
  await assert.rejects(f.runner.generate(f.item), /已结束/)
  assert.deepEqual(f.state.writes, [])
})

for (const skip of [false, true]) {
  test(`${skip ? "declining listening setup" : "stopping pending listening generation"} preserves an adopted paper only for this login`, async (t) => {
    const f = await setup(t, { listening: true })
    await f.runner.generate(f.item)
    const pending = f.runner.pump()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.speech.status().required, true)
    if (skip)
      f.speech.skip()
    else f.runner.cancel(f.item.id)
    await pending
    assertEditing(f)
    assert.equal(f.speech.status().required, false)
    f.platform.epoch++
    assert.equal(f.job().interactive, false)
    assert.equal(f.job().paperRevision, undefined)
    assert.equal(f.restartable(), true)
    assert.equal(f.state.calls, 0)
    assert.deepEqual(f.state.writes, [])
  })
}

test("stopping automatic work or abandoning an idle manual paper does not create an editor", async (t) => {
  const f = await setup(t, { automatic: true })
  const entered = Promise.withResolvers()
  const answer = Promise.withResolvers()
  f.state.answer = () => {
    entered.resolve()
    return answer.promise
  }
  const pending = f.runner.pump()
  await entered.promise
  f.runner.cancel(f.item.id)
  answer.resolve(modelAnswers)
  await pending
  const direct = await setup(t, { manual: true })
  direct.runner.cancel(direct.item.id)
  for (const fixture of [f, direct]) {
    assert.equal(fixture.job().status, "cancelled")
    assert.equal(fixture.job().interactive, false)
    assert.equal(fixture.restartable(), true)
    assert.deepEqual(fixture.state.writes, [])
  }
})
