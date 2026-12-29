const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { createServer } = require("../server.cjs")

test("answer-only HTTP flow returns generated answers without any official answer or exam write", async (t) => {
  const calls = []
  const p = new EventEmitter()
  p.profile = { id: "7" }
  p.epoch = 0
  p.publicLesson = () => null
  p.cookie = () => ""
  p.logout = () => {}
  p.requireLogin = () => assert(p.profile)
  p.request = async (route, options = {}) => {
    calls.push({ route, method: options.method || "GET" })
    assert.equal(options.method, undefined, "all official exercise calls must be reads")
    let data
    if (route.includes("/courses/list")) {
      data = {
        list: [
          {
            classroom_id: 42,
            course: { name: "示例课程" },
          },
        ],
      }
    }
    else if (route.includes("/classrooms/")) {
      data = { sku_id: 5 }
    }
    else if (route.includes("/todo_list/")) {
      data = {
        result: [
          { leaf_id: 9, type: 6, name: "示例作业" },
        ],
      }
    }
    else if (route.includes("/leaf_info/")) {
      data = {
        content_info: { leaf_type_id: 11 },
      }
    }
    else if (route.includes("/get_exercise_list/")) {
      data = {
        problems: [
          {
            problem_id: 1,
            content: {
              ProblemType: 1,
              Body: "题干",
              Options: [
                { key: "opaque-key", value: "选项" },
              ],
            },
          },
        ],
      }
    }
    else {
      throw new Error("unexpected route")
    }
    return {
      body: { data },
    }
  }
  const previous = AI.prototype.answerAssignment
  AI.prototype.answerAssignment = async function () {
    assert.equal(this.config.model, "fixture")
    return [
      {
        problem_id: "1",
        result: ["opaque-key"],
        explanation: "简要说明",
      },
    ]
  }
  const app = createServer({
    port: 0,
    platform: p,
    getAutomationSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: { autoStart: "20", generate: "on", submit: "off" },
        },
      },
    }),
    aiConfig: { url: "https://unused.example/v1", model: "fixture" },
    aiOwnerId: "7",
  })
  const origin = await app.start()
  t.after(async () => {
    AI.prototype.answerAssignment = previous
    await new Promise((resolve) => {
      app.server.close(resolve)
      app.server.closeAllConnections()
    })
  })
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const headers = { "X-Local-Token": boot.token, "Content-Type": "application/json" }
  const get = async (route) => {
    const r = await fetch(`${origin}/api${route}`, { headers })
    return { status: r.status, data: await r.json() }
  }
  assert.equal((await get("/homework")).data.items.length, 1)
  const post = (route, owner) =>
    fetch(`${origin}/api/homework/${route}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "42:9", owner }),
    })
  const preview = await get("/homework/preview?id=42%3A9")
  assert.equal(preview.status, 200)
  assert.equal(preview.data.questions[0].body, "题干")
  assert.equal((await post("manual", "8")).status, 409)
  const manual = await post("manual", "7")
  assert.equal(manual.status, 200)
  assert.equal((await manual.json()).activity.kind, "exercise")
  for (const route of [
    "takeover",
    "review",
    "review-shown",
    "save-retained",
    "confirm-start",
    "defer-start",
  ]) {
    assert.equal((await post(route, "7")).status, 410)
  }
  assert.deepEqual((await get("/homework/jobs?local=1")).data.jobs, [])
  const start = await fetch(`${origin}/api/homework/start`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id: "42:9", ai: true }),
  })
  assert.equal(start.status, 200)
  const deadline = Date.now() + 3500
  let result
  do {
    result = await get("/homework/jobs")
    if (result.data.jobs[0]?.status === "ready")
      break
    await new Promise(resolve => setTimeout(resolve, 25))
  } while (Date.now() < deadline)
  assert.equal(result.data.jobs[0].status, "ready")
  assert.equal(result.data.jobs[0].submitAt, undefined)
  assert.equal(result.data.jobs[0].hasAnswers, true)
  const answer = await get("/homework/answers?id=42%3A9")
  assert.equal(answer.status, 200)
  assert.equal(answer.data.answers[0].answer, "A 选项")
  assert.equal(answer.data.answers[0].explanation, "简要说明")
  assert(!calls.some(c => /apply|submit|start_paper|answer_problem/.test(c.route)))
  p.profile = { id: "8" }
  p.epoch++
  const other = await get("/homework/answers?id=42%3A9")
  assert.equal(other.status, 400)
})
