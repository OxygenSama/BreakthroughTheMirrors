const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

const startTime = 2_000_000_000_000
const modelId = "00000000-0000-4000-8000-000000000027"
const examOrigin = "https://examination.yuketang.cn"
const choiceA = "opaque-a"
const choiceB = "opaque-b"
const questions = ["1", "2"].map(id => ({
  problem_id: id,
  ProblemType: 1,
  Body: `合成题 ${id}`,
  Options: [
    { key: choiceA, value: "甲" },
    { key: choiceB, value: "乙" },
  ],
}))
function entries(first = choiceB, second = choiceA) {
  return [
    {
      id: "1",
      values: [first],
    },
    {
      id: "2",
      values: [second],
    },
  ]
}

function fixture(
  t,
  {
    official = 1,
    protectedPaper = false,
    confirmed = true,
    savesAnswers = true,
    manualOpenFails = false,
    configured = true,
    sharedSession = true,
  } = {},
) {
  const state = {
    official,
    now: startTime,
    generations: 0,
    events: [],
    writes: [],
    saved: new Map([
      [
        "1",
        [choiceB],
      ],
    ]),
    beforeSave: undefined,
    beforeReadback: undefined,
    beforeTiming: undefined,
  }
  const item = {
    id: "42:11",
    source: "classroom-exam",
    examId: "93",
    courseId: "42",
    type: 5,
    title: "合成作业",
    status: official === 0
      ? "pending"
      : "in-progress",
    deadline: startTime + 900_000,
  }
  const platform = {
    profile: { id: "7" },
    epoch: 0,
    cookies: new Map(),
    requestGate: createRequestGate({ intervalMs: 0 }),
    async request(path, options) {
      if (path.startsWith("/v/exam/cover?")) {
        state.events.push("cover")
        return {
          body: {
            data: {
              result: { status: state.official },
              problem_count: questions.length,
              online_proctor: protectedPaper,
            },
          },
        }
      }
      assert.equal(path, "/v/exam/gen_token")
      assert.equal(options.method, "POST")
      state.writes.push({ kind: "login" })
      return {
        body: {
          data: { exam_host: examOrigin, user_id: "7", token: "local-fixture" },
        },
      }
    },
  }
  const response = data => Response.json({ errcode: 0, data })
  async function fetcher(url, { method, body }) {
    assert.equal(url.origin, examOrigin)
    if (method === "GET") {
      switch (url.pathname) {
        case "/login":
          return new Response("local fixture")
        case "/exam_room/entry_info":
          return response({})
        case "/exam_room/refresh_time":
          state.beforeTiming?.()
          return response({ has_limit: true, time_left: 600 })
        case "/exam_room/show_paper":
          state.events.push("paper")
          return response({ problems: questions })
        case "/exam_room/cache_results":
          state.events.push("readback")
          state.beforeReadback?.()
          return response({
            results: [...state.saved].map(([problem_id, result]) => ({ problem_id, result })),
          })
        default:
          assert.fail(`Unexpected local exam GET ${url.pathname}`)
      }
    }
    assert.equal(method, "POST")
    const payload = JSON.parse(body)
    switch (url.pathname) {
      case "/exam_room/start_paper":
        state.writes.push({ kind: "start", payload })
        if (manualOpenFails)
          return new Response(null, { status: 502 })
        state.official = 1
        break
      case "/exam_room/answer_problem":
        state.events.push("save")
        state.writes.push({ kind: "save", payload })
        await state.beforeSave?.()
        if (savesAnswers) {
          for (const { problem_id, result } of payload.results) state.saved.set(problem_id, result)
        }
        break
      case "/exam_room/submit_paper":
        state.events.push("submit")
        state.writes.push({ kind: "submit", payload })
        if (confirmed)
          state.official = 2
        break
      default:
        assert.fail(`Unexpected local exam POST ${url.pathname}`)
    }
    return response({})
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    now: () => state.now,
    homework: {
      scan: async () => ({ items: [] }),
    },
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: {
            autoStart: "on",
            generate: modelId,
            submit: "immediate",
            targetRate: 0,
          },
        },
      },
    }),
    getAI: id =>
      configured
        ? {
            config: { id: modelId, model: "本地测试模型" },
            async answerAssignment(paper) {
              assert.equal(id, modelId)
              state.generations++
              return paper.map(question => ({
                problem_id: question.id,
                result: [choiceA],
                explanation: "合成解析",
              }))
            },
          }
        : null,
    makeExam: (p, i) =>
      new ExamClient(p, i, {
        fetcher,
        readSession: async () =>
          sharedSession
            ? {
                origin: examOrigin,
                cookies: [
                  ["session", "local-fixture"],
                ],
              }
            : undefined,
      }),
  })
  t.after(() => runner.close())
  return {
    runner,
    item,
    platform,
    state,
    status: () => runner.status().find(job => job.id === item.id),
  }
}

test("preview of a pending exam reads its cover without logging in or starting", async (t) => {
  const { runner, item, state } = fixture(t, { official: 0 })
  const preview = await runner.preview(item)
  assert.equal(preview.status, "pending")
  assert.equal(preview.questionCount, 2)
  assert.deepEqual(preview.questions, [])
  assert.deepEqual(state.events, ["cover"])
  assert.deepEqual(state.writes, [])
  assert.deepEqual(runner.status(), [])
})

test("preview of an in-progress exam never creates platform authentication", async (t) => {
  const { runner, item, state } = fixture(t, { sharedSession: false })
  const preview = await runner.preview(item)
  assert.equal(preview.status, "in-progress")
  assert.equal(preview.questionCount, 2)
  assert.deepEqual(preview.questions, [])
  assert.deepEqual(state.events, ["cover", "cover"])
  assert.deepEqual(state.writes, [])
  assert.deepEqual(runner.status(), [])
})

test("explicit adoption requires an open platform paper and honors exam restrictions", async (t) => {
  const pending = fixture(t, { official: 0 })
  await assert.rejects(pending.runner.adopt(pending.item), /尚未开始/)
  assert.deepEqual(pending.runner.status(), [])
  assert.deepEqual(pending.state.writes, [])

  const blocked = fixture(t, { protectedPaper: true })
  await assert.rejects(blocked.runner.adopt(blocked.item), /身份验证或监考/)
  assert.deepEqual(blocked.runner.status(), [])
  assert.deepEqual(blocked.state.writes, [])

  const completed = fixture(t, { official: 2 })
  const job = await completed.runner.adopt(completed.item)
  assert.equal(job.status, "submitted")
  await assert.rejects(
    completed.runner.turnIn(completed.item, entries(), job.paperRevision),
    /已结束/,
  )
  assert.deepEqual(completed.state.writes, [])
})

test("adoption is idempotent, and generating a draft never starts or writes an in-progress exam", async (t) => {
  const { runner, item, state, status } = fixture(t)
  await assert.rejects(runner.generate(item), /先接管/)
  const before = await runner.preview(item)
  assert.equal(before.status, "in-progress")
  assert.equal(before.paperRevision, undefined)
  assert.deepEqual(before.responses, [
    {
      id: "1",
      values: [choiceB],
      locked: true,
    },
  ])

  const job = await runner.adopt(item)
  assert.equal(job.status, "active")
  assert.equal(job.interactive, true)
  assert.ok(job.paperRevision)
  const reads = state.events.length
  assert.equal((await runner.adopt(item)).paperRevision, job.paperRevision)
  assert.equal(state.events.length, reads)

  await runner.generate(item)
  await runner.pump()
  const generated = status()
  assert.equal(generated.status, "ready")
  assert.equal(generated.submitAt, undefined)
  assert.notEqual(generated.paperRevision, job.paperRevision)
  assert.deepEqual(runner.responses(item.id), [
    {
      id: "1",
      values: [choiceB],
      locked: true,
    },
    {
      id: "2",
      values: [choiceA],
      locked: false,
    },
  ])
  assert.equal(state.generations, 1)
  await runner.generate(item)
  await runner.pump()
  assert.equal(state.generations, 1)
  await assert.rejects(runner.turnIn(item, entries(), job.paperRevision), /试卷已变化/)
  assert.deepEqual(state.writes, [])
})

test("interactive generation preserves previous answers and ignores client-supplied draft values", async (t) => {
  const { runner, item, state, status } = fixture(t)
  await runner.adopt(item)
  await runner.generate(item, {
    entries: entries(choiceA, choiceB),
  })
  await runner.pump()
  assert.equal(status().targetCorrect, null)
  assert.equal(status().modifiedCount, 0)
  assert.deepEqual(runner.responses(item.id), [
    {
      id: "1",
      values: [choiceB],
      locked: true,
    },
    {
      id: "2",
      values: [choiceA],
      locked: false,
    },
  ])
  assert.deepEqual(state.writes, [])
})

test("overwrite is an explicit choice for the current adoption, and only final confirmation writes answers", async (t) => {
  const { runner, item, state, status } = fixture(t)
  await assert.rejects(runner.adopt(item, { overwrite: true, revision: "invented" }), /重新接管/)
  assert.deepEqual(state.events, [])

  const adopted = await runner.adopt(item)
  assert.equal(adopted.adoptedAnswerCount, 1)
  assert.equal(adopted.overwriteAnswers, false)
  await assert.rejects(runner.adopt(item, { overwrite: true, revision: "stale" }), /重新接管/)
  assert.deepEqual(runner.responses(item.id), [
    {
      id: "1",
      values: [choiceB],
      locked: true,
    },
  ])
  const reads = state.events.length

  const editable = await runner.adopt(item, { overwrite: true, revision: adopted.paperRevision })
  assert.equal(editable.overwriteAnswers, true)
  assert.equal(editable.adoptedAnswerCount, 1)
  assert.notEqual(editable.paperRevision, adopted.paperRevision)
  assert.equal(state.events.length, reads)
  assert.deepEqual(runner.responses(item.id), [
    {
      id: "1",
      values: [choiceB],
      locked: false,
    },
  ])
  await assert.rejects(runner.turnIn(item, entries(), adopted.paperRevision), /试卷已变化/)

  await runner.generate(item)
  await runner.pump()
  await runner.generate(item)
  await runner.pump()
  assert.equal(state.generations, 1)
  assert.equal(status().submitAt, undefined)
  assert.equal(status().overwriteAnswers, true)
  assert.deepEqual(runner.responses(item.id), [
    {
      id: "1",
      values: [choiceA],
      locked: false,
    },
    {
      id: "2",
      values: [choiceA],
      locked: false,
    },
  ])
  assert.deepEqual(state.saved.get("1"), [choiceB])
  assert.deepEqual(
    runner.answers(item.id).answers.map(answer => answer.referenceValues),
    [
      [choiceA],
      [choiceA],
    ],
  )
  assert.deepEqual(state.writes, [])

  const submitted = await runner.turnIn(item, entries(choiceA, choiceB), status().paperRevision)
  assert.equal(submitted.status, "submitted")
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save", "submit"],
  )
  assert.deepEqual(
    state.writes[0].payload.results.map(({ problem_id, result }) => [problem_id, result]),
    [
      [
        "1",
        [choiceA],
      ],
      [
        "2",
        [choiceB],
      ],
    ],
  )
})

for (const [description, change] of [
  [
    "changed",
    saved => saved.set("1", [choiceA]),
  ],
  [
    "cleared",
    saved => saved.delete("1"),
  ],
  [
    "added",
    saved => saved.set("2", [choiceA]),
  ],
]) {
  test(`an external answer ${description} after adoption blocks overwrite without rebasing on generation`, async (t) => {
    const { runner, item, state, status } = fixture(t)
    const adopted = await runner.adopt(item)
    await runner.adopt(item, { overwrite: true, revision: adopted.paperRevision })
    change(state.saved)
    await runner.generate(item)
    await runner.pump()
    assert.equal(status().status, "ready")
    await assert.rejects(
      runner.turnIn(item, entries(choiceA, choiceA), status().paperRevision),
      /发生变化，未覆盖/,
    )
    assert.deepEqual(state.writes, [])
    assert.equal(status().canRetry, false)
  })
}

test("an answer changed during final preflight stops the hand-in after verified saving", async (t) => {
  const { runner, item, state, status } = fixture(t)
  const adopted = await runner.adopt(item)
  const editable = await runner.adopt(item, { overwrite: true, revision: adopted.paperRevision })
  state.beforeTiming = () => {
    const savedAt = state.events.indexOf("save")
    if (
      savedAt >= 0
      && state.events.slice(savedAt).filter(event => event === "readback").length === 2
    ) {
      state.saved.set("1", [choiceB])
    }
  }
  await assert.rejects(
    runner.turnIn(item, entries(choiceA, choiceA), editable.paperRevision),
    /答案不完整或已变化/,
  )
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save"],
  )
  assert.equal(status().submissionIssue, "answers")
  assert.equal(status().canRetry, false)
  state.beforeTiming = undefined
  state.saved.set("1", [choiceA])
  await assert.rejects(
    runner.turnIn(item, entries(choiceB, choiceA), editable.paperRevision),
    /发生变化，未覆盖/,
  )
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save"],
  )
})

test("a new login cannot reuse a prior adoption revision or overwrite authorization", async (t) => {
  const { runner, item, platform, state } = fixture(t)
  const adopted = await runner.adopt(item)
  const editable = await runner.adopt(item, { overwrite: true, revision: adopted.paperRevision })
  platform.epoch++
  await assert.rejects(
    runner.adopt(item, { overwrite: true, revision: editable.paperRevision }),
    /重新接管/,
  )
  await assert.rejects(
    runner.turnIn(item, entries(choiceA, choiceA), editable.paperRevision),
    /试卷已变化/,
  )
  const fresh = await runner.adopt(item)
  assert.equal(fresh.overwriteAnswers, false)
  assert.notEqual(fresh.paperRevision, editable.paperRevision)
  assert.deepEqual(state.writes, [])
})

test("submitting validates choices, saves edits, reads back, and serializes competing clicks", async (t) => {
  const { runner, item, state, status } = fixture(t)
  await runner.adopt(item)
  await runner.generate(item)
  await runner.pump()
  const revision = status().paperRevision
  await assert.rejects(runner.turnIn(item, entries(choiceA, choiceB), revision), /平台已有不同作答/)
  await assert.rejects(runner.turnIn(item, entries(choiceB, "unknown"), revision), /检查第 2 题/)
  assert.deepEqual(state.writes, [])

  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.beforeSave = () => {
    entered.resolve()
    return release.promise
  }
  const submitting = runner.turnIn(item, entries(choiceB, choiceB), revision)
  try {
    await Promise.race([entered.promise, submitting])
    await assert.rejects(runner.turnIn(item, entries(choiceB, choiceB), revision), /正在处理/)
  }
  finally {
    release.resolve()
  }
  assert.equal((await submitting).status, "submitted")

  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save", "submit"],
  )
  assert.deepEqual(state.writes[0].payload.results, [
    {
      problem_id: "2",
      result: [choiceB],
      time: startTime,
    },
  ])
  assert.deepEqual(
    state.writes[1].payload.results.map(({ problem_id, result }) => ({ problem_id, result })),
    [
      {
        problem_id: "1",
        result: [choiceB],
      },
      {
        problem_id: "2",
        result: [choiceB],
      },
    ],
  )
  const savedAt = state.events.indexOf("save")
  const submittedAt = state.events.indexOf("submit")
  assert.ok(state.events.slice(savedAt + 1, submittedAt).includes("readback"))
  await assert.rejects(runner.turnIn(item, entries(choiceB, choiceB), revision), /已结束/)
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save", "submit"],
  )
})

test("a save missing in readback stops before submission and never retries automatically", async (t) => {
  const { runner, item, state, status } = fixture(t, { savesAnswers: false })
  const { paperRevision } = await runner.adopt(item)
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /未完整保存/)
  assert.equal(status().status, "error")
  assert.equal(status().savedVerified, false)
  assert.equal(status().canRetry, false)
  state.now += 60_000
  await runner.pump()
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save"],
  )
})

test("manual completion remains available with no model configured", async (t) => {
  const { runner, item, state } = fixture(t, { configured: false })
  const { paperRevision } = await runner.adopt(item)
  await assert.rejects(runner.generate(item), /请先配置 API 连接/)
  assert.deepEqual(state.writes, [])
  assert.equal((await runner.turnIn(item, entries(), paperRevision)).status, "submitted")
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save", "submit"],
  )
  assert.equal(state.generations, 0)
})

test("local paper expiry blocks writes even while the assignment deadline is in the future", async (t) => {
  const { runner, item, state } = fixture(t)
  const { paperRevision, end } = await runner.adopt(item)
  assert.ok(end < item.deadline)
  state.now = end
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /答题时间已结束/)
  assert.deepEqual(state.writes, [])
})

test("unconfirmed submission is never resent and a later cover read confirms it", async (t) => {
  const { runner, item, state, status } = fixture(t, { confirmed: false })
  const { paperRevision } = await runner.adopt(item)
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /待核对|未确认/)
  assert.equal(status().status, "platform")
  assert.equal(status().submissionIssue, "uncertain")
  assert.equal(status().canRetry, false)
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /待核对/)
  state.now += 60_000
  await runner.pump()
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save", "submit"],
  )

  state.official = 2
  state.now += 30_000
  await runner.syncCompleted()
  assert.equal(status().status, "submitted")
  assert.equal(status().submissionIssue, undefined)
  assert.equal(status().failureStage, undefined)
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["save", "submit"],
  )
})

test("changing the login epoch invalidates revision and blocks submission during save", async (t) => {
  const old = fixture(t)
  const { paperRevision: oldRevision } = await old.runner.adopt(old.item)
  old.platform.epoch++
  await assert.rejects(old.runner.turnIn(old.item, entries(), oldRevision), /试卷已变化/)
  assert.deepEqual(old.state.writes, [])

  const inFlight = fixture(t)
  const { paperRevision } = await inFlight.runner.adopt(inFlight.item)
  inFlight.state.beforeSave = () => {
    inFlight.platform.epoch++
  }
  await assert.rejects(
    inFlight.runner.turnIn(inFlight.item, entries(), paperRevision),
    /账号已切换|任务已停止/,
  )
  assert.deepEqual(
    inFlight.state.writes.map(write => write.kind),
    ["save"],
  )
  assert.equal(inFlight.status().status, "error")
  assert.equal(inFlight.status().canRetry, false)
  const reopened = await inFlight.runner.adopt(inFlight.item)
  assert.equal(reopened.status, "active")
  assert.notEqual(reopened.paperRevision, paperRevision)
  assert.deepEqual(inFlight.runner.responses(inFlight.item.id), [
    {
      id: "1",
      values: [choiceB],
      locked: true,
    },
    {
      id: "2",
      values: [choiceA],
      locked: true,
    },
  ])
  assert.deepEqual(
    inFlight.state.writes.map(write => write.kind),
    ["save"],
  )
})

test("changing the login epoch during adoption allows a fresh explicit adoption", async (t) => {
  const { runner, item, platform, state } = fixture(t)
  state.beforeReadback = () => {
    platform.epoch++
  }
  await assert.rejects(runner.adopt(item), /账号已切换|任务已停止/)
  assert.deepEqual(runner.status(), [])
  state.beforeReadback = undefined
  assert.equal((await runner.adopt(item)).status, "active")
  assert.deepEqual(state.writes, [])
})

test("failure of an explicitly opened exam does not schedule a retry or model call", async (t) => {
  const { runner, item, state } = fixture(t, { official: 0, manualOpenFails: true })
  const failed = await runner.requestStart(item, { useAI: false, interactive: true })
  assert.equal(failed.status, "error")
  assert.equal(failed.failureStage, "manual")
  assert.equal(failed.startRequestSent, true)
  assert.equal(failed.startUnconfirmed, true)
  assert.equal(failed.canRetry, false)
  assert.equal(failed.retryAt, undefined)
  await assert.rejects(runner.retry(item.id), /不可重试/)
  assert.equal(
    (await runner.requestStart(item, { useAI: false, interactive: true })).startUnconfirmed,
    true,
  )
  assert.equal((await runner.generate(item)).startUnconfirmed, true)
  state.now += 90_000
  await runner.pump()
  assert.deepEqual(
    state.writes.map(write => write.kind),
    ["login", "start"],
  )
  assert.equal(state.generations, 0)
})
