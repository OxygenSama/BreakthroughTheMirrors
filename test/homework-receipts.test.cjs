const assert = require("node:assert/strict")
const test = require("node:test")
const { QuizClient } = require("../lib/activity-client.cjs")
const { loadCourses, setCoursePinned } = require("../lib/courses.cjs")
const { ExamClient } = require("../lib/exam-client.cjs")
const { homeworkData } = require("../lib/homework.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

function fixture(request) {
  return {
    request,
    requireLogin() {},
    profile: { id: "7" },
    epoch: 1,
    requestGate: createRequestGate({ intervalMs: 0 }),
  }
}

function quizScenario(response) {
  const starts = []
  const platform = fixture(async (path, options) => {
    options.beforeSend()
    if (path.includes("start_quiz"))
      starts.push(path)
    if (path.includes("user_quiz_status")) {
      return {
        ...response,
        body: {
          ...response.body,
          data: { status: starts.length },
        },
      }
    }
    return {
      status: 200,
      body: {
        errcode: 0,
        data: { title: "Quiz" },
      },
    }
  })
  const quiz = new QuizClient(platform, { courseId: "42" })
  quiz.quizId = "9"
  return { quiz, starts }
}

for (const response of [
  {
    status: 503,
    body: { errcode: 0 },
  },
  {
    status: 403,
    body: { success: true, errcode: 0 },
  },
  {
    status: 200,
    body: { errcode: null },
  },
  {
    status: 200,
    body: { errcode: false },
  },
  {
    status: 200,
    body: { errcode: " " },
  },
  {
    status: 200,
    body: { errcode: 0, success: false },
  },
  {
    status: 200,
    body: { errcode: "0", code: 50000 },
  },
  {
    status: 200,
    body: { errcode: 0, error_code: 50000 },
  },
]) {
  test(`failed or inconsistent responses cannot start a quiz or certify an empty list ${JSON.stringify(response)}`, async () => {
    const { quiz, starts } = quizScenario(response)
    await assert.rejects(quiz.start())
    assert.deepEqual(starts, [])
    const list = {
      ...response,
      body: { ...response.body, data: [] },
    }
    assert.throws(() => homeworkData(list))
    await assert.rejects(loadCourses(fixture(async () => list)))
  })
}

test("a confirmed new quiz still starts once for numeric and string codes", async () => {
  for (const errcode of [0, "0"]) {
    const { quiz, starts } = quizScenario({
      status: 200,
      body: { errcode, success: true },
    })
    assert.deepEqual(await quiz.start(), { started: true })
    assert.deepEqual(await quiz.start(), { external: true })
    assert.deepEqual(starts, ["/v2/api/web/quiz/start_quiz"])
  }
})

for (const action of ["start_paper", "answer_problem", "submit_paper"]) {
  test(`a redirected exam write is never replayed for ${action}`, async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const calls = []
      const exam = new ExamClient(
        fixture(),
        {},
        {
          fetcher: async (url, options) => {
            calls.push(options.method)
            return new Response(null, {
              status,
              headers: { location: `/exam_room/${action}` },
            })
          },
        },
      )
      exam.origin = "https://exam.invalid"
      await assert.rejects(
        exam.transport(`/exam_room/${action}`, {
          method: "POST",
          data: { exam_id: "9" },
          json: true,
        }),
        error => error.code === status && error.message.includes("未重复发送"),
      )
      assert.deepEqual(calls, ["POST"])
    }
  })
}

test("the exam login still follows same-site read redirects", async () => {
  const calls = []
  const exam = new ExamClient(
    fixture(),
    {},
    {
      fetcher: async (url, options) => {
        calls.push([url.pathname, options.method])
        return calls.length === 1
          ? new Response(null, {
              status: 302,
              headers: { location: "/exam/9" },
            })
          : new Response("ready")
      },
    },
  )
  exam.origin = "https://exam.invalid"
  await exam.transport("/login")
  assert.deepEqual(calls, [
    ["/login", "GET"],
    ["/exam/9", "GET"],
  ])
})

test("a conflicting exam status cannot authorize an answer or report success", async () => {
  for (const body of [
    { errcode: null },
    { errcode: 0, success: false },
    { errcode: 0, code: 50000 },
  ]) {
    const exam = new ExamClient(
      fixture(),
      {},
      {
        fetcher: async () => Response.json(body),
      },
    )
    exam.origin = "https://exam.invalid"
    await assert.rejects(
      exam.transport("/exam_room/answer_problem", {
        method: "POST",
        data: {},
        json: true,
      }),
      /未确认操作/,
    )
  }
})

test("a failed pin acknowledgement cannot masquerade as an unpin via a null flag", async () => {
  for (const reply of [
    {
      status: 200,
      body: {
        errcode: 0,
        data: { flag: null },
      },
    },
    {
      status: 503,
      body: {
        errcode: 0,
        data: { flag: 0 },
      },
    },
    {
      status: 200,
      body: {
        errcode: 0,
        success: false,
        data: { flag: 0 },
      },
    },
  ]) {
    const platform = fixture(async (_route, options) =>
      options.method === "POST"
        ? reply
        : {
            status: 200,
            body: {
              data: [
                { id: 42, top_time: 123 },
              ],
            },
          },
    )
    await assert.rejects(setCoursePinned(platform, "42", false), /置顶|503/)
  }
})
