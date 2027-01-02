const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

function setup(
  t,
  {
    external = false,
    generate = true,
    coverDetails = {},
    speech,
    now,
    onSubmit,
    onModel,
    onBeforeStart,
    onCover,
    defaultModel,
    configured = () => true,
  } = {},
) {
  let state = external ? 1 : 0
  let writes = 0
  let saves = 0
  let generations = 0
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const item = {
    id: "42:exam:11",
    courseId: "42",
    type: 5,
    title: "合成试卷",
  }
  const prefs = {
    homeworkCoursePolicies: {
      7: {
        42: {
          autoStart: "on",
          generate: generate ? "on" : "off",
          submit: "off",
        },
      },
    },
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => prefs,
    getAI: id =>
      configured(id)
        ? {
            config: {
              id: id || (typeof defaultModel === "function"
                ? defaultModel()
                : defaultModel),
            },
            async answerAssignment() {
              onModel?.(id)
              generations++
              return [
                {
                  problem_id: "1",
                  result: ["A"],
                },
              ]
            },
          }
        : null,
    homework: {
      scan: async () => ({
        items: [item],
      }),
    },
    speech,
    now,
    makeExam: () => ({
      examId: "11",
      cover: async () => {
        onCover?.(platform)
        return {
          result: { status: state },
          limit: 600,
          ...coverDetails,
        }
      },
      async start() {
        this.beforeStart()
        onBeforeStart?.()
        if (state === 1)
          return { external: true }
        writes++
        state = 1
        return { started: true }
      },
      transport: async () => ({ has_limit: true, time_left: 600 }),
      prepare: async () => ({
        questions: [
          { id: "1", body: "合成题" },
        ],
        timing: { has_limit: true, time_left: 600 },
        cover: {},
      }),
      async saveAnswers(results) {
        this.beforeWrite()
        saves++
        return { saved: true, verifiedAnswers: results.length }
      },
      async submitSaved() {
        this.beforeSubmit()
        onSubmit?.()
        state = 2
        return { confirmed: true }
      },
    }),
  })
  t.after(() => runner.close())
  return {
    runner,
    item,
    prefs,
    platform,
    get counts() {
      return { writes, saves, generations }
    },
    external() {
      state = 1
    },
  }
}
test("a start click begins once without a confirmation step", async (t) => {
  const f = setup(t)
  await f.runner.requestStart(f.item)
  assert.equal(f.runner.status()[0].startNonce, undefined)
  assert.equal(f.counts.writes, 1)
  await f.runner.pump()
  assert.deepEqual(f.counts, { writes: 1, saves: 1, generations: 1 })
  await f.runner.requestStart(f.item)
  assert.equal(f.counts.writes, 1)
})
test("generation off starts immediately without calling AI", async (t) => {
  const f = setup(t, { generate: false })
  await f.runner.requestStart(f.item)
  await f.runner.pump()
  assert.deepEqual(f.counts, { writes: 1, saves: 0, generations: 0 })
  assert.equal(f.runner.status()[0].status, "active")
})
test("explicit manual AI answering uses the active connection with course automation off", async (t) => {
  const models = []
  const defaultModel = "00000000-0000-0000-0000-000000000007"
  const f = setup(t, {
    generate: false,
    defaultModel,
    onModel: id => models.push(id),
    onSubmit: () => assert.fail("unexpected submission"),
  })
  Object.assign(f.prefs.homeworkCoursePolicies[7][42], {
    autoStart: "off",
    generate: "off",
    submit: "on",
  })
  await f.runner.requestStart(f.item, { useAI: true })
  await f.runner.pump()
  assert.deepEqual(models, [defaultModel])
  assert.deepEqual(f.counts, { writes: 1, saves: 1, generations: 1 })
  assert.equal(f.runner.status()[0].status, "saved")
})
test("listening components are prepared before the start transaction", async (t) => {
  let prepared = 0
  const f = setup(t, {
    coverDetails: { description: "<audio src=\"https://qn-c27.xuetangx.com/listen.mp3\"></audio>" },
    speech: {
      prepare: async () => {
        prepared++
        assert.equal(f.counts.writes, 0)
      },
    },
  })
  await f.runner.requestStart(f.item)
  assert.equal(prepared, 1)
  assert.equal(f.counts.writes, 1)
  assert.equal(f.runner.status()[0].startNonce, undefined)
})
test("an activity started elsewhere is not taken over", async (t) => {
  for (const initial of [true, false]) {
    const f = setup(t, {
      external: initial,
      onBeforeStart: initial
        ? undefined
        : () => f.external(),
    })
    await f.runner.requestStart(f.item)
    await f.runner.pump()
    assert.equal(f.runner.status()[0].status, "external")
    assert.deepEqual(f.counts, { writes: 0, saves: 0, generations: 0 })
  }
})
test("an account change while reading the cover blocks the start", async (t) => {
  const f = setup(t, {
    onCover: p => (p.profile = { id: "8" }),
  })
  await f.runner.requestStart(f.item)
  assert.equal(f.counts.writes, 0)
})
test("unknown task types are rejected", async (t) => {
  const f = setup(t)
  await assert.rejects(f.runner.requestStart({ ...f.item, type: 99 }), /暂不支持/)
  assert.equal(f.counts.writes, 0)
})
test("exam protocol checks the start guard and external state before writing", async () => {
  for (const mode of ["start", "blocked", "external"]) {
    const c = new ExamClient(
      {
        profile: { id: "7" },
        epoch: 0,
      },
      {},
    )
    let state = 0
    let posts = 0
    c.examId = "11"
    c.cover = async () => ({
      result: { status: state },
    })
    c.login = async () => {}
    c.beforeStart = () => {
      if (mode === "blocked")
        throw new Error("stopped")
    }
    c.transport = async (route, options) => {
      if (route.includes("entry_info") && mode === "external")
        state = 1
      if (options?.method === "POST") {
        posts++
        state = 1
      }
      return {}
    }
    if (mode === "blocked") {
      await assert.rejects(c.start(), /stopped/)
    }
    else {
      assert.deepEqual(
        await c.start(),
        mode === "external"
          ? { external: true }
          : { started: true },
      )
    }
    assert.equal(posts, mode === "start"
      ? 1
      : 0)
  }
})
test("a new task starts after its configured delay with no confirmation prompt", async (t) => {
  let clock = 1000000
  const f = setup(t, {
    now: () => clock,
  })
  f.prefs.homeworkCoursePolicies[7][42].autoStart = "2"
  f.runner.observe({ items: [] })
  f.item.publishedAt = ++clock
  await f.runner.pump()
  assert.equal(f.counts.writes, 0)
  clock += 119999
  await f.runner.pump()
  assert.equal(f.counts.writes, 0)
  clock++
  await f.runner.pump()
  assert.equal(f.counts.writes, 1)
  assert.equal(f.runner.status()[0].startNonce, undefined)
  await f.runner.pump()
  assert.equal(f.counts.writes, 1)
})
test("changing a delay during preflight defers the start from its original detection time", async (t) => {
  let clock = 1000000
  let first = true
  const f = setup(t, {
    now: () => clock,
    onCover: () => {
      if (!first)
        return
      first = false
      clock += 10000
      f.prefs.homeworkCoursePolicies[7][42].autoStart = "2"
    },
  })
  f.runner.observe({ items: [] })
  await f.runner.pump()
  assert.equal(f.counts.writes, 0)
  assert.deepEqual(f.runner.status(), [])
  clock += 109999
  await f.runner.pump()
  assert.equal(f.counts.writes, 0)
  clock++
  await f.runner.pump()
  assert.equal(f.counts.writes, 1)
  await f.runner.pump()
  assert.equal(f.counts.writes, 1)
})
test("before a new start is sent the most recent model and submission settings win", async (t) => {
  const selected = "00000000-0000-0000-0000-000000000002"
  let model
  let submissions = 0
  const f = setup(t, {
    onModel: id => (model = id),
    onSubmit: () => submissions++,
    onCover: () => {
      Object.assign(f.prefs.homeworkCoursePolicies[7][42], {
        generate: selected,
        submit: "immediate",
      })
    },
  })
  f.runner.observe({ items: [] })
  await f.runner.pump()
  assert.equal(model, selected)
  assert.equal(submissions, 1)
})
test("late evidence that a claimed assignment predates this login stops it before start", async (t) => {
  const f = setup(t, {
    now: () => 1000000,
    onCover: () => {
      f.runner.observe({
        items: [
          { ...f.item, publishedAt: 900000 },
        ],
      })
    },
  })
  f.runner.observe({ items: [] })
  await f.runner.pump()
  await f.runner.pump()
  assert.deepEqual(f.runner.status(), [])
  assert.deepEqual(f.counts, { writes: 0, saves: 0, generations: 0 })
})
test("a task retains its model and hand-in timing, and revoking submission stops its pending request", async (t) => {
  let clock = 1000000
  let model
  let submissions = 0
  const f = setup(t, {
    now: () => clock,
    onSubmit: () => submissions++,
    onModel: id => (model = id),
  })
  const id = "00000000-0000-0000-0000-000000000001"
  Object.assign(f.prefs.homeworkCoursePolicies[7][42], { generate: id, submit: "on" })
  f.runner.observe({ items: [] })
  f.item.publishedAt = ++clock
  await f.runner.pump()
  const job = f.runner.status()[0]
  assert.equal(model, id)
  assert.equal(job.savedVerified, true)
  assert.equal(job.status, "waiting")
  f.prefs.homeworkCoursePolicies[7][42].submit = "immediate"
  await f.runner.pump()
  assert.equal(f.runner.status()[0].submitAt, job.submitAt)
  assert.equal(submissions, 0)
  f.prefs.homeworkCoursePolicies[7][42].submit = "off"
  clock = job.submitAt - 1
  await f.runner.pump()
  assert.equal(f.runner.status()[0].status, "saved")
  assert.equal(f.runner.status()[0].submitAt, undefined)
  f.prefs.homeworkCoursePolicies[7][42].submit = "on"
  clock++
  await f.runner.pump()
  assert.equal(submissions, 0)
})
test("no configured model stops an automatic start before the trial opens", async (t) => {
  for (const generate of [true, false]) {
    let reads = 0
    const f = setup(t, {
      generate,
      configured: () => false,
      onCover: () => reads++,
    })
    await f.runner.requestStart(f.item, { automatic: true })
    const job = f.runner.status()[0]
    assert.equal(job.status, "error")
    assert.equal(job.failureStage, "start")
    assert.match(job.message, /配置 AI 连接/)
    assert.equal(reads, 0)
    assert.equal(f.counts.writes, 0)
  }
})
test("model removal during cover checks stops the automatic start write", async (t) => {
  let available = true
  const f = setup(t, {
    configured: () => available,
    onCover: () => (available = false),
  })
  await f.runner.requestStart(f.item, { automatic: true })
  assert.equal(f.runner.status()[0].failureStage, "start")
  assert.equal(f.counts.writes, 0)
})
test("a task pins its default model and cannot fall back after that model is deleted", async (t) => {
  const first = "00000000-0000-0000-0000-000000000001"
  const second = "00000000-0000-0000-0000-000000000002"
  for (const remove of [false, true]) {
    const models = []
    let active = first
    let firstExists = true
    const f = setup(t, {
      defaultModel: () => active,
      configured: id => id !== first || firstExists,
      onModel: id => models.push(id),
    })
    // This paper is new. The first list after login is never eligible for automation.
    f.runner.observe({ items: [] })
    await f.runner.requestStart(f.item, { automatic: true })
    active = second
    firstExists = !remove
    await f.runner.pump()
    assert.deepEqual(models, remove
      ? []
      : [first])
    assert.equal(f.counts.saves, remove ? 0 : 1)
    assert.equal(f.runner.status()[0].failureStage, remove ? "prepare" : undefined)
  }
})
test("immediate submission sends only after saving and bypasses the random wait", async (t) => {
  const time = Date.UTC(2026, 10, 18)
  let submissions = 0
  const f = setup(t, {
    now: () => time,
    onSubmit: () => {
      assert.equal(f.counts.saves, 1)
      submissions++
    },
  })
  f.prefs.homeworkCoursePolicies[7][42].submit = "immediate"
  await f.runner.requestStart(f.item)
  assert.equal(submissions, 0)
  await f.runner.pump()
  assert.equal(submissions, 1)
  assert.equal(f.runner.status()[0].status, "submitted")
  await f.runner.pump()
  assert.equal(submissions, 1)
})

test(
  "a second assignment can finish while the first is waiting for AI and uses the new settings",
  { timeout: 2500 },
  async (t) => {
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const first = {
      id: "42:exam:11",
      courseId: "42",
      type: 5,
      title: "第一份",
    }
    const second = { ...first, id: "42:exam:12", title: "第二份" }
    const prefs = {
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "on", generate: "on", submit: "off" },
        },
      },
    }
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const saves = []
    const submissions = []
    const generations = []
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => prefs,
      homework: {
        scan: async () => ({ items: [] }),
      },
      getAI: () => ({
        config: {},
        async answerAssignment([question]) {
          generations.push(question.id)
          if (question.id === first.id) {
            entered.resolve()
            await release.promise
          }
          return [
            {
              problem_id: question.id,
              result: ["A"],
            },
          ]
        },
      }),
      makeExam: (_platform, item) => ({
        cover: async () => ({
          result: { status: 0 },
        }),
        async start() {
          this.beforeStart()
          return { started: true }
        },
        timing: async () => ({ has_limit: true, time_left: 600 }),
        prepare: async () => ({
          questions: [
            { id: item.id, body: item.title },
          ],
        }),
        async saveAnswers([answer]) {
          this.beforeWrite()
          assert.equal(answer.problem_id, item.id)
          saves.push(item.id)
          return { saved: true, verifiedAnswers: 1 }
        },
        async submitSaved() {
          this.beforeSubmit()
          submissions.push(item.id)
          return { confirmed: true }
        },
      }),
    })
    t.after(() => {
      release.resolve()
      runner.close()
    })
    await runner.requestStart(first)
    const firstPump = runner.pump()
    await entered.promise
    prefs.homeworkCoursePolicies[7][42].submit = "immediate"
    await Promise.all([
      runner.requestStart(second),
      runner.requestStart(second),
    ])
    await Promise.all([
      runner.pump(),
      runner.pump(),
    ])
    assert.deepEqual(saves, [second.id])
    assert.deepEqual(submissions, [second.id])
    assert.equal(runner.status().find(job => job.id === first.id).status, "answering")
    release.resolve()
    await firstPump
    assert.deepEqual(generations, [first.id, second.id])
    assert.deepEqual(saves, [second.id, first.id])
    assert.deepEqual(submissions, [second.id])
    assert.equal(runner.status().find(job => job.id === first.id).status, "saved")
  },
)
