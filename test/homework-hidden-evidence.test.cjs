const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { createHomeworkService } = require("../lib/homework.cjs")

const login = 2_000_000_000_000
const old = login - 60000
const fresh = login + 1000
const exam = (id, extra) => ({ type: 5, courseware_id: id, ...extra })
const todo = (id, extra) => ({ type: 5, leaf_id: id, ...extra })

async function setup(t, autoStart = "on") {
  let clock = login
  const data = {
    todo: [],
    log: [],
    leaf: {},
    cover: {},
    actions: [],
  }
  const unexpected = []
  const platform = {
    profile: { id: "7" },
    epoch: 1,
    requireLogin() {},
    async request(route) {
      const path = route.split("?")[0]
      const reply = value => ({
        status: 200,
        body: { errcode: 0, data: value },
      })
      if (path === "/v2/api/web/courses/list") {
        return reply([
          { id: 42 },
        ])
      }
      if (path === "/v2/api/web/classrooms/42")
        return reply({ sku_id: 33 })
      if (path === "/v2/api/web/logs/learn/42")
        return reply({ activities: data.log })
      if (path === "/c27/online_courseware/course/classroom/42/33/todo_list/")
        return reply(data.todo)
      const leaf = path.match(/^\/mooc-api\/v1\/lms\/learn\/leaf_info\/42\/(\d+)\/$/)
      if (leaf) {
        return reply({
          content_info: { leaf_type_id: leaf[1] },
          ...data.leaf[leaf[1]],
        })
      }
      if (path === "/v/exam/cover") {
        const id = new URLSearchParams(route.split("?")[1]).get("exam_id")
        if (data.cover[id] === false)
          throw new Error("Temporary cover failure")
        return reply({
          classroom_id: 42,
          result: { status: 0 },
          ...data.cover[id],
        })
      }
      if (path.includes("/exercise/get_exercise_list/")) {
        return reply({
          problems: [
            { id: 1, ProblemType: 1, Body: "Question" },
          ],
        })
      }
      unexpected.push(path)
      throw new Error("Unexpected fixture request")
    },
  }
  // The final pre-start cover has no dates or progress. A call to start already
  // indicates the runner relied on that stale cover instead of the scan evidence.
  const client = (_platform, item) => ({
    cover: async () => ({
      result: { status: 0 },
    }),
    async start() {
      this.beforeStart()
      data.actions.push(item.id)
      return { external: true }
    },
  })
  const homework = createHomeworkService()
  const runner = createHomeworkRunner({
    homework,
    getPlatform: () => platform,
    now: () => clock,
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: { autoStart, generate: "on" },
        },
      },
    }),
    makeExam: client,
    makeQuiz: client,
    getAI: () => ({
      config: { id: "fixture" },
      async answerAssignment() {
        data.actions.push("AI")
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
  })
  await runner.pump()
  data.scan = async (at = clock + 10000) => {
    clock = at
    const list = await homework.scan(platform, { force: true })
    const existing = runner.observe(list)
    await runner.pump()
    return {
      ...list,
      existing: existing.sort(),
    }
  }
  return data
}

test("invalid publication values cannot hide pre-login dates on an exam, exercise or quiz", async (t) => {
  const f = await setup(t)
  f.todo = [
    todo(1, { publish_time: 0, start_time: old / 1000 }),
    todo(2, {
      type: 6,
      publish_time: "",
      start_time: new Date(old).toISOString(),
    }),
    todo(3, {
      type: 9,
      publish_time: "invalid",
      start_time: 0,
      create_time: old,
    }),
    todo(4, { publish_time: fresh, start_time: old }),
  ]
  const ids = ["42:1", "42:2", "42:3", "42:4"]
  assert.deepEqual((await f.scan()).existing, ids)
  f.todo = f.todo.map(({ type, leaf_id }) => ({ type, leaf_id }))
  assert.deepEqual((await f.scan()).existing, ids)
  assert.deepEqual(f.actions, [])
})

test("the classroom row retains an earlier log, leaf or cover date across a merge", async (t) => {
  const f = await setup(t)
  f.log = [
    exam(1, { publish_time: "", start_time: old }),
    exam(1),
    exam(2),
    exam(3),
  ]
  f.todo = [
    todo(2),
  ]
  f.leaf[2] = { start_time: old }
  f.cover[3] = { publish_time: old, start_time: fresh }
  assert.deepEqual((await f.scan()).existing, ["42:exam:1", "42:exam:2", "42:exam:3"])
  assert.deepEqual(f.actions, [])
})

test("duplicate classroom rows retain student progress and completion despite a stale unopened cover", async (t) => {
  const f = await setup(t)
  f.log = [
    exam(1, { is_started: 1 }),
    exam(1, { is_started: false }),
    exam(2),
    exam(2, {
      result: { status: 1 },
    }),
    exam(3, {
      result: { status: 2 },
    }),
    exam(3, { is_started: 1 }),
    exam(4),
    exam(4, { is_completed: "1" }),
  ]
  f.todo = [
    todo(1),
    todo(3),
  ]
  const { items } = await f.scan()
  assert.deepEqual(
    items.map(item => [item.id, item.status]),
    [
      ["42:exam:1", "in-progress"],
      ["42:exam:2", "in-progress"],
    ],
  )
  f.log = [1, 2, 3, 4].map(id => exam(id))
  await f.scan()
  assert.deepEqual(f.actions, [])
})

test("a failed cover does not discard progress already seen in the log or course leaf", async (t) => {
  const f = await setup(t)
  f.log = [
    exam(1, { is_started: true }),
  ]
  f.todo = [
    todo(2),
  ]
  f.leaf[2] = { is_started: true }
  f.cover = { 1: false, 2: false }
  assert.equal((await f.scan()).detailFailures, 2)
  f.log = [
    exam(1),
  ]
  f.leaf = {}
  f.cover = {}
  await f.scan()
  assert.deepEqual(f.actions, [])
})

test("new undated work and a freshly published exam created earlier still start once", async (t) => {
  const f = await setup(t)
  f.todo = [
    todo(1, { type: 6, publish_time: 0, start_time: "" }),
  ]
  f.log = [
    exam(2, { classroom_id: 43, is_started: true }),
    exam(2, { type: 14, is_completed: true }),
    exam(2, { publish_time: fresh, create_time: old }),
  ]
  await f.scan()
  await f.scan()
  assert.deepEqual(f.actions.sort(), ["42:exam:2", "AI"])
})

test("the full delay follows a future opening even when another source published earlier", async (t) => {
  const f = await setup(t, "2")
  const opening = login + 300000
  f.todo = [
    todo(1, { publish_time: fresh, start_time: opening }),
    todo(2, {
      type: 9,
      publish_time: 0,
      start_time: opening,
      create_time: old,
    }),
  ]
  f.log = [
    exam(1, { publish_time: fresh }),
  ]
  f.cover[1] = { start_time: fresh }
  await f.scan()
  await f.scan(opening + 119999)
  assert.deepEqual(f.actions, [])
  await f.scan(opening + 120000)
  assert.deepEqual(f.actions.sort(), ["42:2", "42:exam:1"])
})

test("a later list with no timestamps does not open a scheduled paper early", async (t) => {
  const f = await setup(t)
  const opening = login + 300000
  f.todo = [
    todo(1, { start_time: opening }),
    todo(2, { type: 9, start_time: opening / 1000 }),
  ]
  f.log = [
    exam(3, { start_time: opening }),
  ]
  await f.scan()
  f.todo = [
    todo(1),
    todo(2, { type: 9 }),
  ]
  f.log = [
    exam(3),
  ]
  await f.scan(opening - 1)
  assert.deepEqual(f.actions, [])
  await f.scan(opening)
  // The runner admits two papers at a time. A fresh pump picks up the third.
  assert.equal(f.actions.length, 2)
  await f.scan(opening + 1000)
  assert.deepEqual(f.actions.sort(), ["42:1", "42:2", "42:exam:3"])
})

test("a future opening from a classroom log or course leaf survives an undated cover", async (t) => {
  const f = await setup(t)
  const opening = login + 60000
  f.log = [
    exam(1, { publish_time: fresh, start_time: opening }),
    exam(1),
  ]
  f.todo = [
    todo(2, { publish_time: fresh }),
  ]
  f.leaf[2] = { start_time: opening }
  await f.scan(opening - 1)
  assert.deepEqual(f.actions, [])
  await f.scan(opening)
  assert.deepEqual(f.actions.sort(), ["42:2", "42:exam:1"])
})
