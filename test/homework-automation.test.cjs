const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { ExamClient, checkCover, normalizePaper } = require("../lib/exam-client.cjs")

const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { audioSources } = require("../lib/speech.cjs")

test("protected papers are rejected and audio URLs are scoped to course CDNs", () => {
  assert.throws(() => checkCover({ online_proctor: 1 }), /监考/)
  assert.throws(() => checkCover({ identity_auth: 1 }), /身份/)
  assert.deepEqual(checkCover({ online_proctor: 0 }), { online_proctor: 0 })
  const urls = audioSources([
    {
      groupHtml: "<audio src=\"https://qn-c27.xuetangx.com/a.mp3\"></audio>",
      raw: {
        Body: "<source src=\"https://qn-c27.xuetangx.com/a.mp3\">",
        audio: "https://127.0.0.1/private.wav",
        token: "https://qn-c27.xuetangx.com/token.mp3",
      },
    },
  ])
  assert.deepEqual(urls, ["https://qn-c27.xuetangx.com/a.mp3"])
})
test("model answers map displayed labels back to official option keys and reject incomplete results", async () => {
  let reply = {
    answers: [
      {
        id: "1",
        answer: ["B"],
      },
      {
        id: "2",
        answer: { 1: "word" },
      },
    ],
  }
  const ai = new AI(
    async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(reply),
              },
            },
          ],
        }),
      ),
  )
  ai.configure({ url: "https://model.example/v1", model: "model" })
  const questions = normalizePaper({
    problems: [
      {
        problem_id: 1,
        ProblemType: 1,
        Body: "题目",
        Options: [
          { key: "opaque-a", value: "甲" },
          { key: "opaque-b", value: "乙" },
        ],
      },
      { problem_id: 2, ProblemType: 4, Body: "<span class=\"blank-item\">空</span>" },
    ],
  })
  const answers = await ai.answerAssignment(questions, ["transcript"])
  assert.deepEqual(answers[0].result, ["opaque-b"])
  assert.deepEqual(answers[1].result, { 1: "word" })
  reply = {
    answers: [
      {
        id: "1",
        answer: ["Z"],
      },
      {
        id: "2",
        answer: { 1: "word" },
      },
    ],
  }
  await assert.rejects(ai.answerAssignment(questions), /答案无效/)
  reply = { answers: [] }
  await assert.rejects(ai.answerAssignment(questions), /全部题目/)
})
test("exam access reads an already-started paper without saving or closing it", async () => {
  const calls = []
  const platform = {
    profile: { id: "7" },
    epoch: 0,
    cookies: new Map([
      ["csrftoken", "rain-csrf"],
    ]),
    async request(url, opts) {
      calls.push({ url, opts })
      if (url.includes("leaf_info")) {
        return {
          body: {
            data: {
              content_info: { leaf_type_id: 11 },
            },
          },
        }
      }
      if (url.includes("/cover")) {
        return {
          body: {
            data: {
              result: { status: 1 },
              limit: 2400,
            },
          },
        }
      }
      if (url.includes("gen_token")) {
        return {
          body: {
            data: {
              token: "test-token",
              user_id: 7,
              exam_host: "https://examination.xuetangx.com",
            },
          },
        }
      }
      throw new Error("unexpected rain route")
    },
  }
  const fetcher = async (url, opts) => {
    url = new URL(url)
    calls.push({ url: url.pathname, opts })
    assert.equal(opts.method, "GET")
    if (url.pathname === "/login") {
      assert.equal(opts.headers.Cookie, undefined)
      return new Response("", {
        status: 302,
        headers: { "location": "/exam/11", "set-cookie": "exam_session=exam-only; Path=/" },
      })
    }
    assert.equal(opts.headers.Cookie, "exam_session=exam-only")
    if (url.pathname === "/exam/11")
      return new Response("<html></html>")
    return new Response(
      JSON.stringify({
        errcode: 0,
        data: url.pathname.endsWith("refresh_time")
          ? { time_left: 2300, has_limit: true }
          : {
              problems: [
                {
                  problem_id: 1,
                  ProblemType: 1,
                  Body: "题干",
                  Options: [
                    { key: "A", value: "选项" },
                  ],
                },
              ],
            },
      }),
    )
  }
  const client = new ExamClient(platform, { courseId: "42", leafId: "9", skuId: "5" }, { fetcher })
  const paper = await client.prepare({ start: true })
  assert.equal(paper.questions.length, 1)
  assert.equal(typeof client.submit, "function")
  assert(!calls.some(x => /start_paper|answer_problem|submit_paper/.test(x.url)))
  platform.epoch++
  await assert.rejects(client.prepare(), /账号已切换/)
})

test("an unstarted timed paper cannot be started even with a legacy start flag", async () => {
  const calls = []
  const platform = {
    profile: { id: "7" },
    epoch: 0,
    async request(url) {
      calls.push(url)
      return {
        body: {
          data: url.includes("leaf_info")
            ? {
                content_info: { leaf_type_id: 11 },
              }
            : {
                result: { status: 0 },
              },
        },
      }
    },
  }
  const client = new ExamClient(
    platform,
    { courseId: "42", leafId: "9", skuId: "5" },
    {
      fetcher: () => {
        throw new Error("exam login must not run")
      },
    },
  )
  await assert.rejects(client.prepare({ start: true }), /先在官方页面开始/)
  assert(!calls.some(x => x.includes("gen_token")))
})

test("runner saves exam answers, survives restart, and does not close papers when auto-submit is off", async (t) => {
  let clock = 1000
  let saved
  let aiCalls = 0
  let reads = 0
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const item = {
    id: "42:9",
    type: 5,
    courseId: "42",
    title: "试卷",
    deadline: 9999999,
  }
  const question = {
    id: "1",
    body: "题干",
    options: [
      { label: "A", key: "opaque", content: "选项" },
    ],
  }
  const ai = {
    config: {},
    async answerAssignment() {
      aiCalls++
      return [
        {
          problem_id: "1",
          result: ["opaque"],
          explanation: "理由",
        },
      ]
    },
  }
  const options = {
    getPlatform: () => platform,
    getAI: () => ai,
    getSettings: () => ({ homeworkAuto: false }),
    homework: {
      scan: async () => ({ items: [] }),
    },
    speech: {
      prepare: async () => {
        throw new Error("text tasks must not download speech")
      },
    },
    persist: value => (saved = structuredClone(value)),
    now: () => clock,
    makeExam: () => ({
      cover: async () => ({
        result: { status: 0 },
      }),
      start: async () => ({ started: true }),
      timing: async () => ({ has_limit: true, time_left: 2400 }),
      async prepare(options) {
        reads++
        assert.deepEqual(options, reads === 1
          ? undefined
          : { readOnly: true })
        return {
          questions: [question],
          timing: { time_left: 2400, has_limit: true },
          cover: {},
        }
      },
      async saveAnswers(results) {
        return { saved: true, verifiedAnswers: results.length }
      },
      async submitSaved() {
        throw new Error("must never submit")
      },
    }),
  }
  let runner = createHomeworkRunner(options)
  t.after(() => runner.close())
  await runner.requestStart(item, { useAI: true })
  await runner.pump()
  assert.equal(aiCalls, 1)
  assert.equal(runner.status()[0].status, "saved")
  assert.equal(runner.status()[0].submitAt, undefined)
  assert.equal(runner.answers(item.id).answers[0].answer, "A 选项")
  assert.equal(runner.answers(item.id).answers[0].explanation, "理由")
  runner.close()
  runner = createHomeworkRunner({ ...options, initial: saved })
  clock = 99999999
  await runner.pump()
  assert.equal(reads, 2)
  assert.equal(aiCalls, 1)
  assert.equal(runner.status()[0].status, "saved")
  platform.profile = { id: "8" }
  assert.throws(() => runner.answers(item.id), /尚未生成/)
  assert.deepEqual(runner.status(), [])
})

test("legacy scheduled submissions become local answers and cannot resume writes", async (t) => {
  const item = { id: "42:9", type: 5, title: "试卷" }
  const platform = {
    profile: { id: "7" },
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({ homeworkAuto: true }),
    homework: {
      scan: async () => ({ items: [] }),
    },
    initial: [
      {
        owner: "7",
        item,
        manual: true,
        status: "waiting",
        end: Date.now() + 600000,
        submitAt: 0,
        results: [
          {
            problem_id: "1",
            result: ["A"],
          },
        ],
      },
    ],
    makeExam: () => {
      throw new Error("must not run")
    },
    persist() {},
  })
  t.after(() => runner.close())
  await runner.pump()
  assert.equal(runner.status()[0].status, "ready")
  assert.equal(runner.answers(item.id).answers[0].answer, "A")
})

test("obsolete global switches cannot start background scans or answer tasks", async (t) => {
  const platform = {
    profile: { id: "7" },
  }
  let clock = 0
  let scans = 0
  const items = [
    { id: "a", courseId: "42", type: 6 },
  ]
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    now: () => clock,
    getSettings: () => ({
      homeworkAuto: true,
      homeworkNotifications: true,
      homeworkExamSubmit: true,
    }),
    homework: {
      scan: async () => {
        scans++
        return { items }
      },
    },
  })
  t.after(() => runner.close())
  await runner.pump()
  runner.observe({ items })
  items.push({ ...items[0], id: "b" })
  clock += 120001
  await runner.pump()
  assert.equal(scans, 0)
  assert.deepEqual(runner.status(), [])
})

test("ordinary homework reads questions and only stores local answers", async (t) => {
  const calls = []
  const item = {
    id: "42:9",
    type: 6,
    courseId: "42",
    leafId: "9",
    skuId: "5",
    title: "作业",
  }
  const platform = {
    profile: { id: "7" },
    epoch: 0,
    async request(url, opts) {
      calls.push(url)
      assert.equal(opts.method, undefined)
      return {
        body: {
          data: url.includes("leaf_info")
            ? {
                content_info: { leaf_type_id: 11 },
              }
            : {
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
    },
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({ homeworkAuto: false }),
    getAI: () => ({
      config: {},
      answerAssignment: async () => [
        {
          problem_id: "1",
          result: ["A"],
        },
      ],
    }),
    persist() {},
  })
  t.after(() => runner.close())
  await runner.requestStart(item, { useAI: true })
  await runner.pump()
  assert.equal(runner.status()[0].status, "ready")
  assert.equal(calls.length, 4)
  assert(!calls.some(x => x.includes("problem_apply")))
})

test("switching accounts while the model runs cannot store or expose its answer", async (t) => {
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const item = { id: "42:9", type: 5, title: "试卷" }
  let release, started
  const pending = new Promise(resolve => (started = resolve))
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({}),
    getAI: () => ({
      config: {},
      answerAssignment: () => {
        started()
        return new Promise(resolve => (release = resolve))
      },
    }),
    makeExam: () => ({
      cover: async () => ({
        result: { status: 0 },
      }),
      start: async () => ({ started: true }),
      timing: async () => ({}),
      prepare: async () => ({
        questions: [
          { id: "1", body: "题目", options: [] },
        ],
        timing: {},
        cover: {},
      }),
    }),
  })
  t.after(() => runner.close())
  await runner.requestStart(item, { useAI: true })
  const work = runner.pump()
  await pending
  platform.profile = { id: "8" }
  platform.epoch++
  release([
    {
      problem_id: "1",
      result: ["A"],
    },
  ])
  await work
  assert.deepEqual(runner.status(), [])
  assert.throws(() => runner.answers(item.id), /尚未生成/)
  platform.profile = { id: "7" }
  assert.equal(runner.status()[0].hasAnswers, false)
})
