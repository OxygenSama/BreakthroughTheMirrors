const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { createHomeworkService } = require("../lib/homework.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

const login = Date.UTC(2026, 1, 1)
const beforeLogin = login - 60000
const problem = {
  id: 1,
  ProblemType: 1,
  Body: "Question",
  Options: [
    { key: "A", value: "Choice" },
  ],
}

// Use the actual pending-list merge, discovery, runner and activity clients.
// Both platform requests and the separate exam transport terminate in this fixture.
async function setup(
  t,
  type,
  {
    autoStart = "on",
    submit = "off",
    dated = "",
    publishedAt = beforeLogin,
    failFirstLeaf = false,
    classroomAtLogin = false,
    startedOnLeaf = false,
    lostStart,
    quizStatus = {},
    pause,
    storage = {},
  } = {},
) {
  let clock = login
  let listed = false
  let status = 0
  let classroom = classroomAtLogin
  let failNextCover = false
  let leafRead
  let completedOnLeaf = false
  let saved = []
  let dateRead = false
  const writes = []
  const unexpected = []
  function publication(source) {
    if (dated !== source)
      return {}
    dateRead = true
    return source === "cover"
      ? { start_time: publishedAt }
      : { publish_time: publishedAt }
  }
  function unknown(path) {
    unexpected.push(path)
    throw new Error(`Unexpected fixture request ${path}`)
  }
  const platform = {
    profile: { id: "7" },
    epoch: 1,
    cookies: new Map(),
    requestGate: createRequestGate({ intervalMs: 0 }),
    requireLogin() {},
    async request(route, { beforeSend, method = "GET" } = {}) {
      beforeSend?.()
      const path = route.split("?")[0]
      if (method === "POST")
        writes.push(path)
      const reply = data => ({
        status: 200,
        body: { errcode: 0, data },
      })
      switch (path) {
        case "/v2/api/web/courses/list":
          return reply([
            { id: 42 },
          ])
        case "/v2/api/web/classrooms/42":
          return reply({ sku_id: 33 })
        case "/v2/api/web/logs/learn/42":
          return reply({
            activities: classroom
              ? [
                  { type: 5, courseware_id: 99 },
                ]
              : [],
          })
        case "/c27/online_courseware/course/classroom/42/33/todo_list/":
          return reply(listed
            ? [
                { type, leaf_id: 2 },
              ]
            : [])
        case "/mooc-api/v1/lms/learn/leaf_info/42/2/":
          if (leafRead) {
            const gate = leafRead
            leafRead = null
            gate.reached?.()
            await gate.promise
          }
          if (failFirstLeaf) {
            failFirstLeaf = false
            throw new Error("Transient leaf failure")
          }
          return reply({
            content_info: { leaf_type_id: 99 },
            ...publication("leaf"),
            is_completed: completedOnLeaf,
            ...(startedOnLeaf
              ? { is_started: true }
              : {}),
          })
        case "/mooc-api/v1/lms/exercise/get_exercise_list/99/33/":
          return reply({
            problems: [problem],
          })
        case "/edu_admin/leaf_level_info/":
          return reply({
            classroom_id: 42,
            courseware_id: 99,
            ...publication("quizLeaf"),
          })
        case "/v2/api/web/quiz/user_quiz_status":
          return reply({ status, ...quizStatus })
        case "/v2/api/web/quiz/quiz_info":
          return reply({
            name: "Quiz",
            ...publication("quiz"),
          })
        case "/v2/api/web/quiz/start_quiz":
          throw Object.assign(new Error("Unexpected quiz start"), { code: 403 })
        case "/v/exam/cover":
          if (failNextCover) {
            failNextCover = false
            throw new Error("Transient cover failure")
          }
          return reply({
            classroom_id: 42,
            result: { status },
            ...publication("cover"),
          })
        case "/v/exam/gen_token":
          return reply({ user_id: 7, token: "fixture" })
        default:
          return unknown(path)
      }
    },
  }
  async function fetcher(url, { method, body }) {
    const path = url.pathname
    if (pause?.path === path) {
      pause.reached.resolve()
      await pause.resume.promise
    }
    if (method === "POST")
      writes.push(path)
    const reply = data => Response.json({ errcode: 0, data })
    switch (path) {
      case "/login":
        return new Response(null, {
          headers: { "Set-Cookie": "fixture=1" },
        })
      case "/exam_room/entry_info":
        return reply({})
      case "/exam_room/start_paper":
        if (lostStart !== undefined) {
          status = lostStart
          throw new Error("start receipt unavailable")
        }
        status = 1
        return reply({})
      case "/exam_room/refresh_time":
        return reply({ has_limit: true, time_left: 600 })
      case "/exam_room/show_paper":
        return reply({
          problems: [problem],
        })
      case "/exam_room/cache_results":
        return reply({ results: saved })
      case "/exam_room/answer_problem":
        saved = JSON.parse(body).results
        return reply({})
      case "/exam_room/submit_paper":
        status = 2
        return reply({})
      default:
        return unknown(path)
    }
  }
  const homework = createHomeworkService()
  const policy = { autoStart, generate: "on", submit }
  const runner = createHomeworkRunner({
    homework,
    ...storage,
    getPlatform: () => platform,
    now: () => clock,
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: { 42: policy },
      },
    }),
    makeExam: (p, item) => new ExamClient(p, item, { fetcher }),
    getAI: () => ({
      config: { id: "fixture" },
      async answerAssignment() {
        writes.push("AI")
        return [
          {
            problem_id: "1",
            result: ["A"],
          },
        ]
      },
    }),
  })
  t.after(() => {
    runner.close()
    assert.deepEqual(unexpected, [])
    if (dated)
      assert.ok(dateRead, `the fixture must deliver the ${dated} date`)
  })
  await runner.pump()
  listed = true
  classroom = false
  async function scan(elapsed = 10000) {
    clock += elapsed
    const list = await homework.scan(platform, { force: true })
    const existing = runner.observe(list)
    assert.equal(list.items.length, 1)
    return { item: list.items[0], existing, failures: list.detailFailures }
  }
  return {
    runner,
    writes,
    scan,
    homework,
    platform,
    listLeaf(value) {
      listed = value
    },
    status(value) {
      status = value
    },
    reportProgress(value) {
      startedOnLeaf = value === 1
      completedOnLeaf = value === 2
    },
    lookup: id => homework.findItem(platform, id),
    holdLeaf(reached) {
      const gate = Promise.withResolvers()
      leafRead = { promise: gate.promise, reached }
      return gate.resolve
    },
    supplyDate(source) {
      dated = source
    },
    failCover() {
      failNextCover = true
    },
    // The classroom log starts listing the same exam while the cover lags behind.
    showAlias() {
      classroom = true
      status = 0
    },
  }
}

for (const quizStatus of [
  { publish_time: beforeLogin },
  { start_time: beforeLogin },
  { is_started: 1 },
  { is_expired: 1 },
  { deadline: beforeLogin },
  {
    result: { status: 1 },
  },
]) {
  test(`quiz status evidence outweighs an empty quiz cover ${JSON.stringify(quizStatus)}`, async (t) => {
    const f = await setup(t, 9, { quizStatus })
    await f.scan()
    await f.runner.pump()
    await f.scan(60000)
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
    assert.equal(f.runner.hasScheduledStart(), false)
  })
}

for (const [type, dated] of [
  [6, "leaf"],
  [9, "quizLeaf"],
  [9, "quiz"],
]) {
  test(`pre-login publication learned from ${dated} blocks automatic work`, async (t) => {
    const f = await setup(t, type, { dated })
    await f.scan()
    await f.runner.pump()
    await f.scan(120000)
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
    assert.equal(f.runner.hasScheduledStart(), false)
  })
}

for (const [type, activity] of [
  [5, "exam with a stale cover"],
  [6, "exercise without saved answers"],
]) {
  test(`leaf progress prevents automatic work on an ${activity}`, async (t) => {
    const f = await setup(t, type, { startedOnLeaf: true })
    await f.scan()
    await f.runner.pump()
    await f.scan(60000)
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
    assert.equal(f.runner.hasScheduledStart(), false)
  })
}

for (const dated of ["leaf", "cover"]) {
  test(`an undated exam is rechecked when ${dated} first reports its age during start`, async (t) => {
    const f = await setup(t, 5)
    const list = await f.scan()
    assert.equal(list.failures, 0)
    assert.deepEqual(list.existing, [])
    f.supplyDate(dated)
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
    assert.equal(f.runner.hasScheduledStart(), false)
  })

  test(`an exam with a failed detail read stays inactive when ${dated} dates it before login`, async (t) => {
    const f = await setup(t, 5, { dated, failFirstLeaf: true })
    assert.equal((await f.scan()).failures, 1)
    await f.runner.pump()
    const recovered = await f.scan(60000)
    assert.equal(recovered.failures, 0)
    assert.deepEqual(recovered.existing, [recovered.item.id])
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
    assert.equal(f.runner.hasScheduledStart(), false)
  })
}

test("a new undated exercise after a complete baseline still generates exactly once", async (t) => {
  const f = await setup(t, 6)
  await f.scan()
  await f.runner.pump()
  await f.scan(60000)
  await f.runner.pump()
  assert.deepEqual(f.writes, ["AI"])
  assert.equal(f.runner.status()[0].status, "ready")
})

test("a later opening date keeps the full configured delay after the exercise opens", async (t) => {
  const f = await setup(t, 6, { autoStart: "2", dated: "leaf", publishedAt: login + 240000 })
  // The list sees it at 10 s. Detail becomes available on the original 130 s due tick.
  for (const elapsed of [10000, 120000, 110000, 119999]) {
    await f.scan(elapsed)
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
  }
  await f.scan(1)
  await f.runner.pump()
  assert.deepEqual(f.writes, ["AI"])
})

test("late resolution of an exam ID cannot revive a classroom paper seen at login", async (t) => {
  const f = await setup(t, 5, { classroomAtLogin: true, failFirstLeaf: true })
  assert.equal((await f.scan()).failures, 1)
  await f.runner.pump()
  const recovered = await f.scan(60000)
  assert.deepEqual(recovered.existing, [recovered.item.id])
  await f.runner.pump()
  assert.deepEqual(f.writes, [])
  assert.equal(f.runner.hasScheduledStart(), false)
})

test("temporary detail failure does not permanently block a new undated exam", async (t) => {
  const f = await setup(t, 5, { failFirstLeaf: true })
  assert.equal((await f.scan()).failures, 1)
  await f.runner.pump()
  assert.equal((await f.scan(60000)).failures, 0)
  await f.runner.pump()
  assert.deepEqual(f.writes, [
    "/v/exam/gen_token",
    "/exam_room/start_paper",
    "AI",
    "/exam_room/answer_problem",
  ])
  assert.equal(f.runner.status()[0].savedVerified, true)
})

test("an explicit request can still generate a draft for a pre-login exercise", async (t) => {
  const f = await setup(t, 6, { dated: "leaf" })
  const { item } = await f.scan()
  await f.runner.generate(item)
  await f.runner.pump()
  assert.deepEqual(f.writes, ["AI"])
  assert.equal(f.runner.status()[0].status, "ready")
  assert.equal(f.runner.hasScheduledStart(), false)
})

test("an explicit manual start clears the delay even if the exam later uses a classroom ID", async (t) => {
  const f = await setup(t, 5, { autoStart: "2" })
  const { item } = await f.scan()
  assert.equal(f.runner.hasScheduledStart(), true)
  const job = await f.runner.requestStart(item, { useAI: false, interactive: true })
  assert.equal(job.interactive, true)
  const scheduledAfterStart = f.runner.hasScheduledStart()
  f.showAlias()
  const merged = await f.scan(120001)
  assert.equal(merged.item.id, "42:exam:99")
  await f.runner.pump()
  assert.deepEqual(f.writes, ["/v/exam/gen_token", "/exam_room/start_paper"])
  assert.equal(scheduledAfterStart, false)
  assert.equal(f.runner.hasScheduledStart(), false)
})

test("a preview confirming activity prevents a delayed start even after the list regresses", async (t) => {
  for (const status of [1, 2]) {
    const f = await setup(t, 5, { autoStart: "2" })
    const { item } = await f.scan()
    assert.ok(f.runner.hasScheduledStart())
    f.status(status)
    const preview = await f.runner.preview(item)
    assert.equal(preview.status, status === 1
      ? "in-progress"
      : "submitted")
    f.status(0)
    await f.scan(120001)
    await f.runner.pump()
    assert.deepEqual(f.writes, [])
    assert.equal(f.runner.hasScheduledStart(), false)
  }
})

test("a new exam route keeps the original timer unless it reveals a pre-login publication", async (t) => {
  for (const old of [true, false]) {
    const f = await setup(t, 5, { submit: "2min" })
    const { item } = await f.scan()
    await f.runner.pump()
    assert.equal(f.runner.status()[0].status, "waiting")
    f.showAlias()
    f.status(1)
    if (old)
      f.supplyDate("leaf")
    const merged = await f.scan(10000)
    assert.equal((await f.lookup(item.id)).id, merged.item.id)
    if (!old)
      await assert.rejects(f.runner.adopt(merged.item), /处理/)
    await f.scan(120000)
    await f.runner.pump()
    assert.equal(f.writes.filter(entry => entry === "/exam_room/submit_paper").length, old ? 0 : 1)
    assert.equal(f.runner.status().length, 1)
  }
})

test("a due submission waits for a concurrent list refresh and only submits a new paper once", async (t) => {
  for (const old of [true, false]) {
    const f = await setup(t, 5, { submit: "2min" })
    await f.scan()
    await f.runner.pump()
    if (old)
      f.supplyDate("leaf")
    const release = f.holdLeaf()
    const manualRefresh = f.scan(120001)
    const due = f.runner.pump()
    await f.runner.pump()
    assert.ok(!f.writes.includes("/exam_room/submit_paper"))
    release()
    await Promise.all([manualRefresh, due])
    await f.runner.pump()
    assert.equal(f.writes.filter(path => path === "/exam_room/submit_paper").length, old ? 0 : 1)
  }
})

test("a slower scan cannot put a removed paper back or treat the login batch as new", async (t) => {
  for (const scenario of ["login", "relisted during login", "later refresh"]) {
    const firstScan = scenario !== "later refresh"
    const f = await setup(t, 5)
    const { runner, homework, platform } = f
    const reached = Promise.withResolvers()
    const release = f.holdLeaf(reached.resolve)
    if (firstScan)
      platform.epoch++
    const earlier = firstScan
      ? runner.pump()
      : f.scan()
    await reached.promise
    // A different classroom exam invalidates the cache during the leaf read.
    await homework.observeExam(platform, "https://changjiang.yuketang.cn/v2/web/exam/42/98")
    f.listLeaf(false)
    let newer = await homework.scan(platform, { force: true })
    if (scenario === "relisted during login") {
      f.listLeaf(true)
      newer = await homework.scan(platform, { force: true })
    }
    release()
    await earlier
    assert.equal(await homework.scan(platform), newer)
    assert.equal(runner.hasScheduledStart(), false)
    await runner.pump()
    assert.deepEqual(f.writes, [])

    f.listLeaf(true)
    const restored = await homework.scan(platform, { force: true })
    assert.equal(runner.observe(restored).includes("42:2"), firstScan)
    await runner.pump()
    assert.equal(f.writes.filter(path => path === "/exam_room/start_paper").length, firstScan ? 0 : 1)
  }
})

test("an older scan can still supply the pre-login date missing from a newer classroom route", async (t) => {
  const f = await setup(t, 5, { submit: "2min" })
  await f.scan()
  await f.runner.pump()
  const reached = Promise.withResolvers()
  const release = f.holdLeaf(reached.resolve)
  const earlier = f.scan()
  await reached.promise
  await f.homework.observeExam(f.platform, "https://changjiang.yuketang.cn/v2/web/exam/42/99")
  f.showAlias()
  f.status(1)
  f.listLeaf(false)
  const newer = await f.scan(120001)
  assert.deepEqual(newer.existing, [])
  const due = f.runner.pump()
  f.supplyDate("leaf")
  release()
  await Promise.all([earlier, due])
  await f.runner.pump()
  assert.equal(f.runner.status()[0].status, "saved")
  assert.ok(!f.writes.includes("/exam_room/submit_paper"))
})

test("restoring the same profile without advancing the epoch discards reads from the old login", async (t) => {
  const f = await setup(t, 5)
  const reached = Promise.withResolvers()
  const release = f.holdLeaf(reached.resolve)
  const earlier = f.scan()
  await reached.promise
  f.platform.profile = null
  f.runner.syncSession()
  f.platform.profile = { id: "7" }
  f.listLeaf(false)
  await f.runner.pump()
  release()
  await assert.rejects(earlier, { code: 409 })
  await f.runner.pump()
  assert.deepEqual(f.writes, [])
  f.listLeaf(true)
  await f.scan()
  await f.runner.pump()
  assert.equal(f.writes.filter(path => path === "/exam_room/start_paper").length, 1)
})

test("a cached list respects the pre-login date established by a later preview", async (t) => {
  const f = await setup(t, 6, { autoStart: "2" })
  const { item } = await f.scan()
  f.supplyDate("leaf")
  await f.runner.preview(item)
  const cached = await f.homework.scan(f.platform)
  assert.deepEqual(f.runner.observe(cached), [item.id])
  assert.equal(f.runner.hasScheduledStart(), false)
  assert.deepEqual(f.writes, [])
})

test("a refresh started mid-request can still prevent the next automatic action", async (t) => {
  for (const [path, next] of [
    ["/exam_room/entry_info", "/exam_room/start_paper"],
    ["/exam_room/show_paper", "AI"],
    ["/exam_room/cache_results", "/exam_room/answer_problem"],
  ]) {
    const pause = {
      path,
      reached: Promise.withResolvers(),
      resume: Promise.withResolvers(),
    }
    const f = await setup(t, 5, { pause })
    await f.scan()
    const running = f.runner.pump()
    await pause.reached.promise
    const release = f.holdLeaf()
    f.supplyDate("leaf")
    const list = f.scan(0)
    pause.resume.resolve()
    await new Promise(resolve => setImmediate(resolve))
    release()
    await Promise.all([list, running])
    await f.runner.pump()
    assert.ok(!f.writes.includes(next), next)
  }
})

test("a manual start respects newer progress while the exam entrance is still pending", async (t) => {
  for (const progress of [0, 1, 2]) {
    const pause = {
      path: "/exam_room/entry_info",
      reached: Promise.withResolvers(),
      resume: Promise.withResolvers(),
    }
    const f = await setup(t, 5, { pause })
    const { item } = await f.scan()
    const opening = f.runner.requestStart(item, { useAI: false, interactive: true })
    await pause.reached.promise
    const release = f.holdLeaf()
    f.reportProgress(progress)
    const list = f.homework.scan(f.platform, { force: true })
    pause.resume.resolve()
    await new Promise(resolve => setImmediate(resolve))
    const sentEarly = f.writes.includes("/exam_room/start_paper")
    release()
    const [job] = await Promise.all([opening, list])
    assert.equal(sentEarly, false)
    assert.equal(job.status, ["active", "external", "submitted"][progress])
    assert.equal(f.writes.filter(path => path === "/exam_room/start_paper").length, progress ? 0 : 1)
  }
})

test("a refresh during an adopted save prevents writing over a submission from another device", async (t) => {
  const pause = {
    reached: Promise.withResolvers(),
    resume: Promise.withResolvers(),
  }
  const f = await setup(t, 5, { pause })
  f.status(1)
  const { item } = await f.scan()
  const { paperRevision } = await f.runner.adopt(item)
  pause.path = "/exam_room/cache_results"
  const sending = f.runner.turnIn(item, [
    {
      id: "1",
      values: ["A"],
    },
  ], paperRevision)
  await pause.reached.promise
  const release = f.holdLeaf()
  f.reportProgress(2)
  const list = f.homework.scan(f.platform, { force: true })
  pause.resume.resolve()
  await new Promise(resolve => setImmediate(resolve))
  release()
  const [job] = await Promise.all([sending, list])
  assert.equal(job.status, "submitted")
  assert.ok(!f.writes.includes("/exam_room/answer_problem"))
  assert.ok(!f.writes.includes("/exam_room/submit_paper"))
})

test("a disk failure while learning the publication date cannot release the pending answer", async (t) => {
  const pause = {
    path: "/exam_room/cache_results",
    reached: Promise.withResolvers(),
    resume: Promise.withResolvers(),
  }
  const changes = []
  let writable = true
  const persist = () => {
    if (!writable)
      throw new Error("disk full")
  }
  const f = await setup(t, 5, {
    pause,
    submit: "immediate",
    storage: {
      persist,
      persistDiscovery: persist,
      onStorageError: failed => changes.push(failed),
    },
  })
  await f.scan()
  const running = f.runner.pump()
  await pause.reached.promise
  writable = false
  f.supplyDate("leaf")
  try {
    await f.scan()
  }
  finally {
    pause.resume.resolve()
  }
  await running
  assert.equal(f.runner.hasUnsavedProgress(), true)
  writable = true
  await f.scan(120000)
  await f.runner.pump()
  assert.deepEqual(changes, [true, false])
  assert.equal(f.runner.hasUnsavedProgress(), false)
  assert.ok(!f.writes.includes("/exam_room/answer_problem"))
  assert.ok(!f.writes.includes("/exam_room/submit_paper"))
})

test("a transient file lock after confirmed submission retries only the local receipt", async (t) => {
  let locked = true
  let saved
  const f = await setup(t, 5, {
    submit: "immediate",
    storage: {
      persist(rows) {
        if (locked && rows[0]?.status === "submitted") {
          locked = false
          throw new Error("file locked")
        }
        saved = structuredClone(rows)
      },
    },
  })
  await f.scan()
  await f.runner.pump()
  assert.equal(locked, false)
  assert.equal(saved[0].status, "submitted")
  assert.equal(f.runner.hasUnsavedProgress(), false)
  await f.runner.pump()
  assert.equal(f.writes.filter(path => path === "/exam_room/submit_paper").length, 1)
})

test("an unwritable record stops scheduled submission until the user confirms it", async (t) => {
  let writable = true
  const f = await setup(t, 5, {
    submit: "2min",
    storage: {
      persist() {
        if (!writable)
          throw new Error("read-only disk")
      },
    },
  })
  const { item } = await f.scan()
  await f.runner.pump()
  assert.equal(f.runner.status()[0].status, "waiting")
  writable = false
  await f.scan(120000)
  await f.runner.pump()
  assert.equal(f.runner.status()[0].submissionIssue, "storage")
  writable = true
  await f.scan(65000)
  await f.runner.pump()
  assert.ok(!f.writes.includes("/exam_room/submit_paper"))
  const { paperRevision, savedVerified } = f.runner.status()[0]
  assert.equal(savedVerified, true)
  await f.runner.turnIn(item, [
    {
      id: "1",
      values: ["A"],
    },
  ], paperRevision)
  assert.equal(f.runner.status()[0].status, "submitted")
  assert.equal(f.writes.filter(path => path === "/exam_room/answer_problem").length, 1)
  assert.equal(f.writes.filter(path => path === "/exam_room/submit_paper").length, 1)
})

test("choosing manual start after a failed generation attempt does not retry AI", async (t) => {
  const f = await setup(t, 5, { autoStart: "2" })
  const { item } = await f.scan()
  f.failCover()
  const failed = await f.runner.generate(item)
  assert.equal(failed.status, "error")
  assert.deepEqual(f.writes, [])
  await f.runner.requestStart(item, { useAI: false, interactive: true })
  await f.scan(10000)
  await f.runner.pump()
  assert.deepEqual(f.writes, ["/v/exam/gen_token", "/exam_room/start_paper"])
  assert.equal(f.runner.status()[0].status, "active")
})

for (const observed of [0, 1]) {
  test(`an uncertain interactive start never sends another start or answers after switching to manual (${observed})`, async (t) => {
    const f = await setup(t, 5, { autoStart: "2", lostStart: observed })
    const { item } = await f.scan()
    const lost = await f.runner.generate(item)
    assert.equal(lost.startUnconfirmed, true)
    const checked = await f.runner.requestStart(item, { useAI: false, interactive: true })
    assert.equal(checked.status, observed ? "external" : "error")
    assert.equal(checked.officialAction, observed ? undefined : "start")
    assert.equal(checked.canRetry, false)
    assert.equal(checked.retryAt, undefined)
    assert.equal(checked.startUnconfirmed, !observed)
    await f.scan(120001)
    await f.runner.pump()
    assert.deepEqual(f.writes, ["/v/exam/gen_token", "/exam_room/start_paper"])
    assert.equal(f.runner.hasScheduledStart(), false)
  })
}
