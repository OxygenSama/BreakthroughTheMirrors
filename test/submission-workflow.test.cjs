const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { applyTarget } = require("../lib/answer-target.cjs")
const { classify } = require("../lib/assignment-kind.cjs")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { Platform, cleanText } = require("../lib/platform.cjs")
const policy = require("../public/ai-policy.js")

test("successful and concurrent check-ins reuse one request and survive manual classroom exit", async () => {
  let count = 0
  const p = new Platform({
    fetcher: async () => {
      count++
      await new Promise(r => setTimeout(r, 5))
      return new Response(
        JSON.stringify({
          code: 0,
          data: { lessonToken: "synthetic" },
        }),
      )
    },
  })
  p.profile = { id: "7" }
  await Promise.all([
    p.checkin("1"),
    p.checkin("1"),
  ])
  await p.checkin("1")
  assert.equal(count, 1)
  p.lesson = null
  await p.checkin("1")
  assert.equal(count, 1)
  p.logout()
  await assert.rejects(p.checkin("1"), /登录/)
})
test("concurrent enter operations share a single execution and connected enter is idempotent", async () => {
  const p = new Platform()
  p.profile = { id: "7" }
  let calls = 0
  p.performEnter = async (id) => {
    calls++
    await new Promise(r => setTimeout(r, 5))
    p.lesson = { id }
    p.connection = "connected"
    return { id }
  }
  await Promise.all([
    p.enter("1"),
    p.enter("1"),
  ])
  await p.enter("1")
  assert.equal(calls, 1)
})
test("prepare reuses the started exam session instead of logging in again", async () => {
  const p = {
    profile: { id: "7" },
    epoch: 0,
  }
  const c = new ExamClient(p, {})
  c.examId = "11"
  c.origin = "https://examination.xuetangx.com"
  c.cookies.set("exam_session", "synthetic")
  c.cover = async () =>
    (c.coverInfo = {
      result: { status: 1 },
    })
  c.login = async () => {
    throw new Error("Unexpected second login")
  }
  c.transport = async route =>
    route.includes("refresh_time")
      ? { has_limit: true, time_left: 600 }
      : {
          problems: [
            {
              problem_id: 1,
              ProblemType: 1,
              Body: "题",
              Options: [
                { key: "A", value: "甲" },
              ],
            },
          ],
        }
  assert.equal((await c.prepare()).questions.length, 1)
})
test("10011 reports replaced exam session and never automatically retries a write", async () => {
  let calls = 0
  const c = new ExamClient(
    {
      profile: { id: "7" },
      epoch: 0,
    },
    {},
    {
      fetcher: async () => {
        calls++
        return new Response(JSON.stringify({ errcode: 10011 }))
      },
    },
  )
  c.origin = "https://examination.xuetangx.com"
  c.examId = "11"
  await assert.rejects(
    c.transport("/exam_room/answer_problem", { method: "POST", data: {}, json: true }),
    e => e.code === 10011 && /其他页面或设备/.test(e.message),
  )
  assert.equal(calls, 1)
})
test("an exam save writes only missing answers, then verifies the entire paper", async () => {
  const c = new ExamClient(
    {
      profile: { id: "7" },
      epoch: 0,
    },
    {},
  )
  c.questions = [
    { id: "1" },
    { id: "2" },
  ]
  const results = [
    {
      problem_id: "1",
      result: ["B"],
    },
    {
      problem_id: "2",
      result: ["C"],
    },
  ]
  const saved = [results[0]]
  const writes = []
  c.cover = async () => ({
    result: { status: 1 },
  })
  c.timing = async () => ({})
  c.transport = async (route, options) => {
    if (route.includes("cache_results"))
      return { results: saved }
    assert.match(route, /answer_problem/)
    writes.push(...options.data.results)
    saved.push(...options.data.results)
  }
  assert.equal((await c.saveAnswers(results)).verifiedAnswers, 2)
  assert.deepEqual(writes, [results[1]])
})
test("completed jobs cannot be retried and do not expose an exam session", async (t) => {
  const r = createHomeworkRunner({
    getPlatform: () => ({
      profile: { id: "7" },
      epoch: 0,
    }),
    getSettings: () => ({}),
    initial: [
      {
        owner: "7",
        item: { id: "1", type: 5 },
        status: "submitted",
        appStarted: true,
        results: [
          {
            problem_id: "1",
            result: ["A"],
          },
        ],
      },
    ],
  })
  t.after(() => r.close())
  await assert.rejects(r.retry("1"), /不可重试/)
  assert.equal(r.examSession("42", { kind: "exam", leafId: "1" }), null)
})
test(
  "newly discovered papers start concurrently in deadline order",
  { timeout: 2000 },
  async (t) => {
    let clock = 1000000
    const publishedAt = clock + 1
    const started = []
    const bothStarted = Promise.withResolvers()
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const prefs = {
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "on", generate: "on", submit: "off" },
        },
      },
    }
    const items = [
      {
        id: "later",
        courseId: "42",
        type: 5,
        publishedAt,
        deadline: publishedAt + 200000,
      },
      {
        id: "first",
        courseId: "42",
        type: 5,
        publishedAt,
        deadline: publishedAt + 100000,
      },
    ]
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => prefs,
      now: () => clock,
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
        scan: async () => ({ items }),
      },
      makeExam: (_p, item) => ({
        cover: async () => ({
          result: { status: 0 },
        }),
        async start() {
          this.beforeStart()
          started.push(item.id)
          if (started.length === items.length)
            bothStarted.resolve()
          await bothStarted.promise
          return { started: true }
        },
        transport: async () => ({}),
        prepare: async () => ({
          questions: [
            { id: "1", body: "题干" },
          ],
        }),
        saveAnswers: async () => ({ saved: true, verifiedAnswers: 1 }),
      }),
    })
    t.after(() => {
      bothStarted.resolve()
      runner.close()
    })
    runner.observe({ items: [] })
    clock = publishedAt
    await runner.pump()
    await runner.pump()
    assert.deepEqual(started, ["first", "later"])
  },
)
test("multiple audio clips retain question associations; no clip is silently skipped", async (t) => {
  const qs = [1, 2].map(n => ({
    id: String(n),
    body: "题目",
    options: [],
    raw: { Body: `<audio src="https://qn-scd1.yuketang.cn/${n}.mp3"></audio>` },
  }))
  const seen = []
  let transcripts
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const r = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({}),
    speech: {
      prepare: async () => {},
      transcribe: async (url) => {
        seen.push(url)
        return "合成转写内容"
      },
    },
    getAI: () => ({
      config: {},
      answerAssignment: async (_qs, audio) => {
        transcripts = audio
        return qs.map(q => ({
          problem_id: q.id,
          result: ["A"],
        }))
      },
    }),
    makeExam: () => ({
      cover: async () => ({
        result: { status: 0 },
      }),
      start: async () => ({ started: true }),
      timing: async () => ({}),
      prepare: async () => ({ questions: qs, timing: {} }),
      saveAnswers: async results => ({ saved: true, verifiedAnswers: results.length }),
    }),
  })
  t.after(() => r.close())
  await r.requestStart(
    {
      id: "1",
      courseId: "42",
      type: 5,
      title: "listening",
    },
    { useAI: true },
  )
  await r.pump()
  assert.equal(seen.length, 2)
  assert.deepEqual(
    transcripts.map(x => x.questionIds),
    [
      ["1"],
      ["2"],
    ],
  )
  assert(r.status()[0].listening)
  assert.equal(r.status()[0].savedVerified, true)
})
test("random changes preserve original results, are limited to eligible choices and do not promise correctness", () => {
  const qs = [1, 2, 3].map(id => ({
    id: String(id),
    type: 1,
    options: [
      { key: "A" },
      { key: "B" },
    ],
  }))
  const original = qs.map(q => ({
    problem_id: q.id,
    result: ["A"],
  }))
  const out = applyTarget(qs, original, 1, () => 0.1)
  assert.equal(out.modified.length, 2)
  assert.equal(out.results.filter(x => x.result[0] === "B").length, 2)
  assert(original.every(x => x.result[0] === "A"))
  assert.equal(applyTarget(qs, original, null).modified.length, 0)
})
test("one adjusted answer may be drawn from any eligible position and multiple selections keep their count", () => {
  const options = ["A", "B", "C", "D"].map(key => ({ key }))
  const questions = Array.from({ length: 10 }, (_, i) => ({
    id: String(i + 1),
    type: 2,
    options,
  }))
  const original = questions.map(({ id }) => ({
    problem_id: id,
    result: ["A", "B"],
    explanation: "原解析",
  }))
  for (let i = 0; i < questions.length; i++) {
    const { results, modified } = applyTarget(
      questions,
      original,
      9,
      () => (i + 0.5) / questions.length,
    )
    assert.deepEqual(modified, [questions[i].id])
    assert.equal(results[i].result.length, 2)
    assert.notDeepEqual(results[i].result, original[i].result)
    assert.equal(results[i].explanation, "原解析")
  }
  assert(original.every(entry => entry.result.join("") === "AB"))
})
test("target policy persists by account and is removed with its course", () => {
  let map = policy.updatePolicy({}, "7", "42", "targetCorrect", 8)
  assert.equal(policy.resolvePolicy({ courseAIPolicies: map }, "7", "42").targetCorrect, 8)
  assert.equal(policy.resolvePolicy({ courseAIPolicies: map }, "8", "42").targetCorrect, null)
  map = policy.updatePolicy(map, "7", "42", "targetCorrect", "inherit")
  assert.deepEqual(map, {})
})
test("listening detection preserves the item kind and source", () => {
  const item = {
    title: "listening 3",
    source: "classroom-exam",
    type: 5,
    kind: "试卷",
  }
  assert.deepEqual(classify(item), { ...item, listening: true })
  assert.deepEqual(classify({ ...item, title: "Reading exercise" }), {
    ...item,
    title: "Reading exercise",
    listening: false,
  })
})
test("answer text removes audio fallback content and decodes invisible entities", () => {
  assert.equal(cleanText("&#8203;<audio src=\"x\">浏览器不支持音频</audio>&#8203;1__"), "1__")
})
test("standalone chat validates roles and returns the configured model response", async () => {
  const ai = new AI(
    async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: "合成回复" },
            },
          ],
        }),
      ),
  )
  ai.configure({ url: "https://synthetic.example/v1", model: "test" })
  assert.equal((await ai.chat([
    { role: "user", content: "问题" },
  ])).reply, "合成回复")
  await assert.rejects(ai.chat([
    { role: "system", content: "bad" },
  ]), /无效/)
})
