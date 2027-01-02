const assert = require("node:assert/strict")
const test = require("node:test")
const { QuizClient } = require("../lib/activity-client.cjs")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { assignmentTime, timeLeftMs } = require("../lib/homework-time.cjs")
const { createHomeworkService } = require("../lib/homework.cjs")

const now = Math.floor(Date.now() / 1000) * 1000
const past = now - 5000
const future = now + 3600000

test("partial notices distinguish missing deadline data from a cleared cutoff", () => {
  assert.equal(assignmentTime(null, {}).deadlineCleared, undefined)
  assert.equal(assignmentTime(null, { deadline: null }).deadlineCleared, true)
  assert.equal(assignmentTime(null, { deadline: 0 }).deadlineCleared, true)
  assert.equal(assignmentTime(null, { deadline: null, end_time: future }).deadline, future)
})

test("only valid raw dates can shorten a normalized millisecond deadline", () => {
  const rows = [
    { deadline: false, end_time: "0" },
    { score_deadline: 1e20, deadline: -1 },
  ]
  assert.deepEqual(assignmentTime(null, ...rows), { deadline: null, expired: false })
  assert.equal(assignmentTime({ deadline: 12345678 }, ...rows).deadline, 12345678)
  assert.equal(
    assignmentTime(null, {
      deadline: new Date(future).toISOString(),
    }).deadline,
    future,
  )
  assert.equal(timeLeftMs({ has_limit: "0", time_left: 0 }), null)
  assert.equal(timeLeftMs({ has_limit: true, time_left: "45" }), 45000)
  assert.throws(() => timeLeftMs({ has_limit: true, time_left: true }), /无法确认/)
})

// The first complete scan is empty. Only the subsequent scan lists the activity.
// The real clients read the details, but no exam or quiz can start a remote session.
async function discover(t, { type = 5, todo = [{}], classroom = [], cover = {}, late = {} }) {
  let clock = now - 10000
  let listed = false
  let checking = false
  const actions = []
  const unexpected = []
  const platform = {
    profile: { id: "7" },
    epoch: 1,
    requireLogin() {},
    async request(route) {
      const path = route.split("?")[0]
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
          return reply({ sku_id: 3 })
        case "/v2/api/web/logs/learn/42":
          return reply({
            activities: listed
              ? classroom.map(row => ({ type: 5, courseware_id: 99, ...row }))
              : [],
          })
        case "/c27/online_courseware/course/classroom/42/3/todo_list/":
          return reply(listed
            ? todo.map(row => ({ type, leaf_id: 11, ...row }))
            : [])
        case "/mooc-api/v1/lms/learn/leaf_info/42/11/":
          return reply({
            content_info: { leaf_type_id: 99 },
            ...(checking && late.leaf),
          })
        case "/v/exam/cover":
          return reply({
            classroom_id: 42,
            result: { status: 0 },
            ...cover,
            ...(checking && late.cover),
          })
        case "/mooc-api/v1/lms/exercise/get_exercise_list/99/3/":
          return reply({
            problems: [
              { id: 1, ProblemType: 1, Body: "Question" },
            ],
          })
        case "/edu_admin/leaf_level_info/":
          return reply({ classroom_id: 42, courseware_id: 99 })
        case "/v2/api/web/quiz/user_quiz_status":
          return reply({ status: 0 })
        case "/v2/api/web/quiz/quiz_info":
          return reply({ name: "Quiz", ...late.quiz })
        default:
          unexpected.push(path)
          throw new Error(`Unexpected request ${path}`)
      }
    },
  }
  function watchStart(client) {
    client.start = async () => {
      actions.push("start")
      return { external: true }
    }
    return client
  }
  const homework = createHomeworkService()
  const runner = createHomeworkRunner({
    homework,
    getPlatform: () => platform,
    now: () => clock,
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "on", generate: "on" },
        },
      },
    }),
    makeExam: (p, item) => watchStart(new ExamClient(p, item)),
    makeQuiz: (p, item) => watchStart(new QuizClient(p, item)),
    getAI: () => ({
      config: { id: "fixture" },
      async answerAssignment() {
        actions.push("generate")
        return [
          {
            problem_id: "1",
            result: ["A"],
          },
        ]
      },
    }),
  })
  t.after(() => runner.close())
  await runner.pump()
  listed = true
  clock = now
  const list = await homework.scan(platform, { force: true })
  assert.equal(list.items.length, 1)
  assert.equal(list.detailFailures, 0)
  runner.observe(list)
  checking = true
  await runner.pump()
  assert.deepEqual(unexpected, [])
  assert.equal(runner.hasScheduledStart(), false)
  return { item: list.items[0], actions }
}

for (const [name, input] of [
  [
    "zero deadline plus an expired score deadline",
    {
      type: 6,
      todo: [
        { deadline: 0, score_deadline: past },
      ],
    },
  ],
  [
    "earlier score deadline in seconds",
    {
      type: 6,
      todo: [
        { deadline: future, score_deadline_ts: past / 1000 },
      ],
    },
  ],
  [
    "duplicate exercise with missing deadline",
    {
      type: 6,
      todo: [
        { deadline: past },
        {},
      ],
    },
  ],
  [
    "duplicate classroom log with missing deadline",
    {
      todo: [],
      classroom: [
        { deadline: past },
        {},
      ],
    },
  ],
  [
    "unlimited cover with a closed course deadline",
    {
      todo: [
        { deadline: past },
      ],
      cover: { deadline: 0 },
    },
  ],
  [
    "later cover than the course deadline",
    {
      todo: [
        { deadline: past },
      ],
      cover: { deadline: future },
    },
  ],
  [
    "classroom alias of an expired course paper",
    {
      todo: [
        { deadline: past },
      ],
      classroom: [{}],
    },
  ],
  [
    "explicit course expiry despite a future cover deadline",
    {
      todo: [
        { is_expired: true },
      ],
      cover: { deadline: future },
    },
  ],
  [
    "explicit expiry in the classroom log",
    {
      todo: [],
      classroom: [
        { is_expired: true },
      ],
    },
  ],
  [
    "expired cover on the pre-start read",
    {
      late: {
        cover: { deadline: past },
      },
    },
  ],
  [
    "expired quiz details",
    {
      type: 9,
      late: {
        quiz: { deadline: past },
      },
    },
  ],
  [
    "expired exercise details",
    {
      type: 6,
      late: {
        leaf: { score_deadline: past },
      },
    },
  ],
]) {
  test(`automatic work stops for ${name}`, async (t) => {
    const { actions } = await discover(t, input)
    assert.deepEqual(actions, [])
  })
}

for (const [name, input, deadline, action] of [
  [
    "undated quiz",
    {
      type: 9,
      todo: [
        { deadline: 0 },
      ],
    },
    null,
    "start",
  ],
  [
    "exercise with only a future end time",
    {
      type: 6,
      todo: [
        { deadline: 0, end_time: future },
      ],
    },
    future,
    "generate",
  ],
  [
    "course deadline with a zero cover deadline",
    {
      todo: [
        { deadline: future },
      ],
      cover: { deadline: 0 },
    },
    future,
    "start",
  ],
  [
    "classroom alias with only a course deadline",
    {
      todo: [
        { deadline: future },
      ],
      classroom: [{}],
    },
    future,
    "start",
  ],
]) {
  test(`automatic work remains available for ${name}`, async (t) => {
    const result = await discover(t, input)
    assert.deepEqual(result.actions, [action])
    assert.equal(result.item.deadline, deadline)
  })
}
