const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")
const { canRestart } = require("../lib/restart-guard.cjs")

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
    initial,
    persist,
    onProgress,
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
      if (path.startsWith("/mooc-api/v1/lms/learn/leaf_info/42/11/")) {
        return {
          body: {
            data: {
              content_info: { leaf_type_id: state.leafNumber ?? 93 },
            },
          },
        }
      }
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
          state.events.push("timing")
          state.beforeTiming?.()
          return response({ has_limit: true, time_left: 600 })
        case "/exam_room/show_paper":
          state.events.push("paper")
          await state.beforePaper?.()
          return response({ problems: state.questions || questions })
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
    initial,
    persist,
    onProgress,
    now: () => state.now,
    homework: {
      scan: async () => ({ items: [] }),
      pendingScan: () => state.pendingScan?.(),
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

test("a lost receipt blocks a second hand-in from either exam route after re-login", async (t) => {
  for (const leafFirst of [false, true]) {
    const { runner, item, platform, state } = fixture(t, { confirmed: false })
    const exam = { ...item, id: "42:exam:93" }
    const leaf = {
      type: 5,
      courseId: "42",
      id: "42:11",
      leafId: "11",
      skuId: "33",
      status: "in-progress",
    }
    const [first, next] = leafFirst
      ? [leaf, exam]
      : [exam, leaf]
    const job = await runner.adopt(first)
    await assert.rejects(runner.turnIn(first, entries(), job.paperRevision), /核对/)
    platform.epoch++
    runner.syncSession()
    await assert.rejects(runner.adopt(next), /重复交卷/)
    assert.equal(state.writes.filter(entry => entry.kind === "submit").length, 1)
    assert.equal(runner.status().length, 1)
  }
})

const courseExam = {
  type: 5,
  courseId: "42",
  id: "42:11",
  leafId: "11",
  skuId: "33",
  resourceId: "93",
  status: "in-progress",
}
const classroomExam = {
  ...courseExam,
  id: "42:exam:93",
  examId: "93",
  source: "classroom-exam",
}

test("an older duplicate job cannot hide a lost receipt after upgrade in either storage order", async (t) => {
  const editor = {
    owner: "7",
    item: courseExam,
    status: "active",
    appStarted: true,
    interactive: true,
  }
  const receipt = {
    owner: "7",
    item: classroomExam,
    status: "platform",
    submissionIssue: "uncertain",
  }
  for (const initial of [
    [editor, receipt],
    [receipt, editor],
  ]) {
    for (const route of [classroomExam, courseExam]) {
      const { runner, state, platform } = fixture(t, { initial })
      await runner.preview(route)
      await assert.rejects(runner.adopt(route), /请勿重复交卷/)
      await assert.rejects(runner.turnIn(route, entries(), "old"), /请勿重复交卷/)
      platform.epoch++
      await assert.rejects(runner.adopt(route), /请勿重复交卷/)
      runner.observe({
        items: [
          { ...courseExam, completed: true },
        ],
      })
      await assert.rejects(runner.adopt(classroomExam), /已结束/)
      assert.equal(runner.status().some(job => job.submissionIssue === "uncertain"), false)
      assert.deepEqual(state.writes, [])
    }
  }
})

test("an unrelated owner's or course's receipt cannot prevent a fresh adoption", async (t) => {
  const receipt = {
    owner: "8",
    item: classroomExam,
    status: "platform",
    submissionIssue: "uncertain",
  }
  const { runner } = fixture(t, {
    initial: [
      receipt,
      {
        ...receipt,
        owner: "7",
        item: { ...classroomExam, id: "43:exam:93", courseId: "43" },
      },
    ],
  })
  assert.equal((await runner.adopt(courseExam)).status, "active")
})

test("changing a course leaf's exam number invalidates the old confirmation and permits a fresh adoption", async (t) => {
  const { runner, state } = fixture(t)
  const old = await runner.adopt(courseExam)
  const replacement = { ...courseExam, resourceId: "94" }
  state.leafNumber = 94
  runner.observe({
    items: [replacement],
  })
  assert.equal((await runner.preview(replacement)).paperRevision, undefined)
  await assert.rejects(runner.turnIn(courseExam, entries(), old.paperRevision), /试卷已变化/)
  await assert.rejects(runner.turnIn(replacement, entries(), old.paperRevision), /试卷已变化/)
  const current = await runner.adopt(replacement)
  assert.equal(current.examId, "94")
  assert.notEqual(current.paperRevision, old.paperRevision)
  await assert.rejects(runner.turnIn(replacement, entries(), old.paperRevision), /试卷已变化/)
  assert.deepEqual(state.writes, [])
  await runner.turnIn(replacement, entries(), current.paperRevision)
  assert.deepEqual(state.writes.map(w => [w.kind, w.payload.exam_id]), [
    ["save", "94"],
    ["submit", "94"],
  ])
})

test("only evidence from the original exam can resolve a lost receipt for a reused leaf", async (t) => {
  const { runner, state, status } = fixture(t, { confirmed: false })
  const old = await runner.adopt(courseExam)
  await assert.rejects(runner.turnIn(courseExam, entries(), old.paperRevision), /未确认/)
  state.leafNumber = 94
  const completed = { ...courseExam, resourceId: "94", completed: true }
  runner.observe({
    items: [completed],
  })
  await runner.preview(completed)
  assert.equal(status().submissionIssue, "uncertain")
  await assert.rejects(runner.adopt(classroomExam), /请勿重复交卷/)
  runner.observe({
    items: [
      { ...classroomExam, completed: true },
    ],
  })
  assert.equal(status().status, "submitted")
  assert.equal(state.writes.filter(w => w.kind === "submit").length, 1)
})

test("a reassigned leaf stops a stale course write even when the list has not refreshed", async (t) => {
  for (const afterSave of [false, true]) {
    const { runner, state, status } = fixture(t)
    const { paperRevision } = await runner.adopt(courseExam)
    if (afterSave) {
      state.beforeSave = () => {
        state.leafNumber = 94
      }
    }
    else {
      state.leafNumber = 94
    }
    await assert.rejects(runner.turnIn(courseExam, entries(), paperRevision), /试卷编号已变化/)
    assert.equal(status().paperRevision, undefined)
    assert.equal(status().status, "cancelled")
    assert.deepEqual(state.writes.map(w => w.kind), afterSave
      ? ["save"]
      : [])
  }
})

test("the start marker cannot authorize opening an expired exam after a slow local write", async (t) => {
  for (const automatic of [false, true]) {
    let persisted
    let reached = false
    const f = fixture(t, {
      official: 0,
      persist(rows) {
        const job = rows[0]
        if (job?.startRequestSent && !job.appStarted) {
          reached = true
          f.state.now = job.item.deadline
        }
        persisted = structuredClone(rows)
      },
    })
    f.item.deadline = f.state.now + 100
    await f.runner.requestStart(f.item, { automatic, interactive: !automatic, useAI: automatic })
    assert.equal(reached, true)
    assert.equal(f.status().startUnconfirmed, false)
    assert.equal(!!persisted[0].startRequestSent, false)
    assert.match(f.status().message, /已截止/)
    assert.deepEqual(f.state.writes.map(w => w.kind), ["login"])
  }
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

test("manual submission rejects edited options under unchanged IDs before saving", async (t) => {
  const { runner, item, state } = fixture(t)
  const adopted = await runner.adopt(item)
  state.questions = structuredClone(questions)
  state.questions[0].Options[0].value = "改后"
  await assert.rejects(runner.turnIn(item, entries(), adopted.paperRevision), /试卷内容已变化/)
  assert.deepEqual(state.writes, [])
})

for (const changed of [false, true]) {
  test(`a fresh adoption only reuses an explanation for matching content (changed: ${changed})`, async (t) => {
    const { runner, item, state, platform, status } = fixture(t)
    await runner.adopt(item)
    await runner.generate(item)
    await runner.pump()
    assert.equal(state.generations, 1)
    platform.epoch++
    runner.syncSession()
    state.questions = structuredClone(questions)
    if (changed)
      state.questions[1].Options[0].value = "不同选项"
    const preview = await runner.preview(item)
    const cached = runner.answers(item.id)
    assert.ok(preview.paperFingerprint)
    assert.equal(preview.paperFingerprint === cached.paperFingerprint, !changed)
    const adopted = await runner.adopt(item)
    assert.equal(adopted.hasAnswers, !changed)
    await runner.generate(item)
    await runner.pump()
    assert.equal(status().status, "ready")
    assert.equal(state.generations, changed ? 2 : 1)
    assert.deepEqual(state.writes, [])
  })
}

test("a legacy reference remains readable but cannot fill a new attempt without a content fingerprint", async (t) => {
  let rows
  const first = fixture(t, {
    persist: jobs => (rows = structuredClone(jobs)),
  })
  await first.runner.adopt(first.item)
  await first.runner.generate(first.item)
  await first.runner.pump()
  assert.ok(rows[0].referenceFingerprint)
  delete rows[0].referenceFingerprint
  const { runner, state, item } = fixture(t, { initial: rows })
  assert.ok(runner.answers(item.id).answers.length)
  assert.equal((await runner.adopt(item)).hasAnswers, false)
  await runner.generate(item)
  await runner.pump()
  assert.equal(state.generations, 1)
  assert.deepEqual(state.writes, [])
})

test("a change after the manual save invalidates the paper before hand-in", async (t) => {
  const { runner, item, state, status } = fixture(t)
  const { paperRevision } = await runner.adopt(item)
  state.beforeSave = () => {
    state.questions = structuredClone(questions)
    state.questions[1].Body = "保存期间更新的题目"
  }
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /试卷内容已变化/)
  await runner.pump()
  assert.deepEqual(state.writes.map(w => w.kind), ["save"])
  assert.equal(status().paperRevision, undefined)
  assert.equal(status().canResume, true)
  assert.equal(status().submissionIssue, undefined)
})

test("the final exam check catches question changes during the first pre-submit readback", async (t) => {
  const { runner, item, state, status } = fixture(t)
  const { paperRevision } = await runner.adopt(item)
  state.beforeReadback = () => {
    const savedAt = state.events.indexOf("save")
    if (savedAt >= 0 && state.events.slice(savedAt).filter(event => event === "readback").length === 2) {
      state.questions = structuredClone(questions)
      state.questions[1].Body = "交卷核对期间更换的题目"
    }
  }
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /试卷内容已变化/)
  await runner.pump()
  assert.equal(status().canResume, true)
  assert.equal(status().paperRevision, undefined)
  assert.equal(status().submissionIssue, undefined)
  assert.deepEqual(state.writes.map(w => w.kind), ["save"])
})

test("a retry of verified answers checks for changes during the last timing request", async (t) => {
  const { runner, item, state, status } = fixture(t)
  const { paperRevision } = await runner.adopt(item)
  state.beforeTiming = () => {
    if (state.events.includes("save"))
      throw new Error("offline")
  }
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /未交卷/)
  assert.equal(status().submissionIssue, "preflight")
  state.events.length = 0
  state.beforeTiming = () => {
    if (state.events.includes("readback"))
      state.saved.set("2", [choiceB])
  }
  await assert.rejects(runner.turnIn(item, entries(), status().paperRevision), /答案不完整或已变化/)
  await runner.pump()
  assert.equal(status().submissionIssue, "answers")
  assert.equal(status().savedVerified, false)
  assert.deepEqual(state.writes.map(w => w.kind), ["save"])
})

test("external completion detected by the write guard stops before reading a closed paper", async (t) => {
  for (const afterSave of [false, true]) {
    const { runner, item, state } = fixture(t)
    const { paperRevision } = await runner.adopt(item)
    state.events.length = 0
    if (afterSave) {
      state.beforeSave = () => {
        state.official = 2
      }
    }
    else {
      state.official = 2
    }
    const job = await runner.turnIn(item, entries(), paperRevision)
    assert.equal(job.status, "submitted")
    assert.equal(job.submissionIssue, undefined)
    assert.equal(state.events.filter(event => event === "paper").length, afterSave ? 1 : 0)
    assert.deepEqual(state.writes.map(w => w.kind), afterSave
      ? ["save"]
      : [])
  }
})

test("a fresh explanation cannot attach a new question to an older open editor", async (t) => {
  const { runner, item, state, status } = fixture(t)
  const { paperRevision } = await runner.adopt(item)
  state.questions = structuredClone(questions)
  state.questions[1].Body = "已换题"
  runner.requestExplanation(item)
  await t.waitFor(() => assert.equal(status().reviewPending, false))
  assert.equal(state.generations, 0)
  assert.equal(status().canResume, true)
  assert.equal(status().hasAnswers, false)
  assert.match(status().message, /试卷内容已变化/)
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /试卷已变化/)
  assert.deepEqual(state.writes, [])
})

test("manual confirmation locks the paper during reread and reports preflight separately from dispatch", async (t) => {
  const stages = []
  const f = fixture(t, {
    onProgress() {
      const job = f.status()
      if (job?.status === "submitting")
        stages.push(job.message)
    },
  })
  const { paperRevision } = await f.runner.adopt(f.item)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  f.state.beforePaper = () => {
    entered.resolve()
    return release.promise
  }
  const result = f.runner.turnIn(f.item, entries(), paperRevision)
  try {
    await Promise.race([entered.promise, result])
    assert.equal(f.status().status, "saving")
    assert.deepEqual(f.state.writes, [])
    await assert.rejects(f.runner.turnIn(f.item, entries(), paperRevision), /正在处理/)
  }
  finally {
    release.resolve()
  }
  assert.equal((await result).status, "submitted")
  assert.deepEqual(stages, ["正在核对交卷条件", "正在提交试卷"])
})

test("failure to persist the dispatch marker blocks the write and permits an explicit retry", async (t) => {
  let locked = true
  let lastSaved
  const { runner, item, state, status } = fixture(t, {
    persist(rows) {
      const job = rows[0]
      if (locked && job?.status === "submitting" && !job.submitPreflight)
        throw new Error("disk unavailable")
      lastSaved = structuredClone(job)
    },
  })
  const { paperRevision } = await runner.adopt(item)
  await assert.rejects(runner.turnIn(item, entries(), paperRevision), /尚未交卷/)
  assert.equal(lastSaved.submitPreflight, true)
  assert.equal(status().submissionIssue, "storage")
  assert.equal(status().savedVerified, true)
  locked = false
  await runner.pump()
  assert.deepEqual(state.writes.map(w => w.kind), ["save"])
  await runner.turnIn(item, entries(), status().paperRevision)
  assert.deepEqual(state.writes.map(w => w.kind), ["save", "submit"])
  assert.equal(lastSaved.status, "submitted")
})

for (const automatic of [false, true]) {
  test(`expiry while persisting the dispatch marker prevents hand-in (automatic: ${automatic})`, async (t) => {
    let persisted
    let delayed = false
    const f = fixture(t, {
      official: automatic ? 0 : 1,
      persist(rows) {
        const job = rows[0]
        if (job?.status === "submitting" && !job.submitPreflight) {
          delayed = true
          f.state.now = job.deadline
        }
        persisted = structuredClone(rows)
      },
    })
    if (automatic) {
      f.state.saved.clear()
      await f.runner.requestStart(f.item, { automatic: true })
      await f.runner.pump()
    }
    else {
      const { paperRevision } = await f.runner.adopt(f.item)
      await assert.rejects(f.runner.turnIn(f.item, entries(), paperRevision), /已结束/)
    }
    await f.runner.pump()
    assert.equal(delayed, true)
    assert.equal(f.state.writes.filter(w => w.kind === "save").length, 1)
    assert.equal(f.state.writes.some(w => w.kind === "submit"), false)
    assert.equal(f.status().savedVerified, true)
    assert.equal(f.status().submissionIssue, "deadline")
    const restored = fixture(t, { initial: persisted })
    assert.equal(restored.status().submissionIssue, "deadline")
  })
}

for (const source of ["clock", "list"]) {
  test(`a deadline reached during the final list wait keeps verified answers (${source})`, async (t) => {
    const { runner, item, state, status, platform } = fixture(t)
    const adopted = await runner.adopt(item)
    const scan = Promise.withResolvers()
    const waiting = Promise.withResolvers()
    state.pendingScan = () => {
      if (!state.events.includes("save"))
        return
      waiting.resolve()
      return scan.promise
    }
    const result = assert.rejects(runner.turnIn(item, entries(), adopted.paperRevision), /答案已保存，未交卷/)
    await waiting.promise
    assert.equal(status().savedVerified, true)
    if (source === "clock")
      state.now = item.deadline + 1
    state.pendingScan = undefined
    scan.resolve({
      items: [
        source === "list"
          ? { ...item, expired: true, deadline: state.now - 1 }
          : item,
      ],
    })
    await result
    await runner.pump()
    assert.equal(status().submissionIssue, "deadline")
    assert.equal(status().status, "platform")
    assert.equal(status().savedVerified, true)
    assert.equal(canRestart({
      jobs: runner.status(),
    }), true)
    platform.epoch++
    runner.syncSession()
    assert.notEqual(status().submissionIssue, "uncertain")
    assert.deepEqual(state.writes.map(w => w.kind), ["save"])
  })
}

test("a timing outage before submit permits retry without another save", async (t) => {
  const { runner, item, state, status } = fixture(t)
  const adopted = await runner.adopt(item)
  state.beforeTiming = () => {
    if (state.events.includes("save"))
      throw new Error("offline")
  }
  await assert.rejects(runner.turnIn(item, entries(), adopted.paperRevision), /未交卷/)
  assert.equal(status().submissionIssue, "preflight")
  assert.equal(status().status, "saved")
  assert.equal(status().savedDraftRevision, adopted.paperRevision)
  assert.notEqual(status().paperRevision, adopted.paperRevision)
  state.beforeTiming = undefined
  await runner.turnIn(item, entries(), status().paperRevision)
  assert.equal(status().savedDraftRevision, adopted.paperRevision)
  assert.deepEqual(state.writes.map(w => w.kind), ["save", "submit"])
})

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
    /试卷已变化/,
  )
  await assert.rejects(
    runner.turnIn(item, entries(choiceB, choiceA), status().paperRevision),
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
  state.events.length = 0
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
  assert.deepEqual(state.events, [
    "cover",
    "paper",
    "timing",
    "readback",
    "save",
    "readback",
    "cover",
    "paper",
    "timing",
    "readback",
    "cover",
    "paper",
    "timing",
    "readback",
    "submit",
    "cover",
  ])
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

test("a completed list or cached preview settles a lost manual receipt without resubmitting", async (t) => {
  for (const source of ["list", "preview"]) {
    const { runner, item, state, status } = fixture(t, { confirmed: false })
    const { paperRevision } = await runner.adopt(item)
    await assert.rejects(runner.turnIn(item, entries(), paperRevision), /待核对|未确认/)
    runner.observe({
      items: [
        { ...item, status: "in-progress" },
      ],
    })
    assert.equal(status().submissionIssue, "uncertain")
    const completed = { ...item, completed: true, status: "submitted" }
    if (source === "preview") {
      assert.equal((await runner.preview(completed)).status, "submitted")
    }
    else {
      runner.observe({
        items: [completed],
      })
    }
    assert.equal(status().status, "submitted")
    assert.equal(status().submissionIssue, undefined)
    assert.deepEqual(state.writes.map(write => write.kind), ["save", "submit"])
  }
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
