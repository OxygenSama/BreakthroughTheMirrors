const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkDiscovery } = require("../lib/homework-discovery.cjs")
const { normalizeHomework, createHomeworkService } = require("../lib/homework.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

test("homework scan includes unfinished assignments and papers but excludes attendance, completed items and invalid IDs", () => {
  const items = normalizeHomework(
    {
      result: [
        {
          leaf_id: 1,
          type: 6,
          name: "<b>作业</b>",
          deadline: 1800000000,
        },
        { leaf_id: 2, type: 5, title: "试卷" },
        { leaf_id: 3, type: 8 },
        { leaf_id: 4, type: 6, completed: true },
        { leaf_id: "bad", type: 6 },
      ],
    },
    { id: "42", name: "课程" },
    9,
  )
  assert.equal(items.length, 2)
  assert.equal(items[0].title, "作业")
  assert.equal(items[0].deadline, 1800000000000)
  assert.equal(items[1].kind, "试卷")
  assert.throws(() => normalizeHomework({}, { id: "42" }, 9), /格式异常/)
})
function platform() {
  const calls = []
  let fail = false
  return {
    profile: { id: "7" },
    requireLogin() {
      assert(this.profile)
    },
    calls,
    setFail: value => (fail = value),
    async request(url) {
      calls.push(url)
      if (url.includes("/courses/list")) {
        return {
          body: {
            data: {
              list: [
                {
                  classroom_id: 42,
                  course: { name: "课程" },
                },
              ],
            },
          },
        }
      }
      if (url.includes("/classrooms/")) {
        return {
          body: {
            errcode: 0,
            data: { sku_id: 9 },
          },
        }
      }
      if (url.includes("/logs/learn/")) {
        return {
          body: {
            data: { activities: [], has_more: false },
          },
        }
      }
      if (url.includes("/todo_list/")) {
        return {
          body: fail
            ? { success: false }
            : {
                success: true,
                data: {
                  result: [
                    { leaf_id: 1, type: 6, name: "作业" },
                  ],
                },
              },
        }
      }
      if (url.includes("/leaf_info/42/1/")) {
        return {
          body: {
            success: true,
            data: { content: "<p>求解方程</p>", secret: "should-not-send" },
          },
        }
      }
      throw new Error("unexpected route")
    },
  }
}
function pendingFixture(intercept) {
  const p = platform()
  const request = p.request.bind(p)
  const methods = []
  p.request = async (url, options = {}) => {
    methods.push(options.method ?? "GET")
    const response = await request(url, options)
    return intercept(url, response, p) ?? response
  }
  return {
    p,
    methods,
    matching: part => p.calls.filter(url => url.includes(part)),
  }
}
for (const route of ["/classrooms/", "/todo_list/"]) {
  test(`pending scan retries only the failed GET on ${route} and uses the nonzero free SKU`, async () => {
    let attempt = 0
    const { p, methods, matching } = pendingFixture((url, response) => {
      if (url.includes(route) && ++attempt === 1) {
        if (route === "/classrooms/")
          return { status: 502, body: response.body }
        throw Object.assign(new Error("temporary disconnect"), { code: "ECONNRESET" })
      }
      if (url.includes("/classrooms/"))
        response.body.data = { sku_id: "0", free_sku_id: 77 }
    })
    const service = createHomeworkService()
    const result = await service.scan(p)
    assert.deepEqual(result.issues, [])
    assert.equal(result.items[0].skuId, "77")
    assert.deepEqual(service.coverage(result).complete, new Set(["42:exam", "42:todo"]))
    assert.deepEqual(new Set(methods), new Set(["GET"]))
    for (const part of [
      "/courses/list",
      "/logs/learn/",
      "/classrooms/",
      "/todo_list/",
    ]) {
      assert.equal(matching(part).length, part === route
        ? 2
        : 1, part)
    }
    assert.equal(matching(route)[0], matching(route)[1])
    assert.match(matching("/todo_list/")[0], /\/42\/77\/todo_list\//)
  })
}
for (const [code, cause, attempts] of [
  [403, "access", 1],
  [429, "limit", 1],
  [503, "server", 2],
  [504, "timeout", 2],
  ["ECONNRESET", "network", 2],
]) {
  test(`pending scan limits attempts and redacts upstream details for ${code}`, async () => {
    const { p, matching } = pendingFixture((url) => {
      if (!url.includes("/todo_list/"))
        return
      if (typeof code === "string")
        throw Object.assign(new Error("private-upstream-detail"), { code })
      return {
        body: { success: false, code, msg: "private-upstream-detail" },
      }
    })
    const service = createHomeworkService()
    const result = await service.scan(p)
    assert.equal(matching("/todo_list/").length, attempts)
    assert.equal(result.scanned, 0)
    assert.equal(result.failedCourses, 1)
    assert.deepEqual(result.issues, [
      { courseName: "课程", stage: "todo", cause },
    ])
    assert.doesNotMatch(JSON.stringify(result), /private-upstream-detail/)
    assert.deepEqual(service.coverage(result).complete, new Set(["42:exam"]))
  })
}
test("HTTP rate limiting aborts the scan and prevents replay or partial caching during cooldown", async () => {
  let now = 1000
  const gate = createRequestGate({
    now: () => now,
  })
  const { p, matching } = pendingFixture((url) => {
    if (url.includes("/todo_list/") && now === 1000)
      throw gate.rateLimited("90")
  })
  p.requestGate = gate
  const service = createHomeworkService()
  await assert.rejects(service.scan(p), { code: 429, retryAt: 91000 })
  now = 90000
  await assert.rejects(service.scan(p), { code: 429, retryAt: 91000 })
  assert.equal(matching("/courses/list").length, 1)
  assert.equal(matching("/todo_list/").length, 1)
  now = 91001
  const recovered = await service.scan(p)
  assert.equal(matching("/todo_list/").length, 2)
  assert.equal(recovered.items.length, 1)
  assert.deepEqual(recovered.issues, [])
})
test("pending scan rejects all-zero SKUs without sending a to-do request", async () => {
  const { p, matching } = pendingFixture((url, response) => {
    if (url.includes("/classrooms/"))
      response.body.data = { sku_id: "0", free_sku_id: "00" }
  })
  const service = createHomeworkService()
  const result = await service.scan(p)
  assert.deepEqual(result.issues, [
    { courseName: "课程", stage: "sku", cause: "unavailable" },
  ])
  assert.equal(matching("/todo_list/").length, 0)
  assert.equal(service.coverage(result).complete.has("42:todo"), false)
})
test("a failed classroom log does not hide a readable to-do list or mark the exam baseline complete", async () => {
  const service = createHomeworkService({
    classroomExams: {
      async list() {
        throw Object.assign(new Error("private-upstream-detail"), { code: 403 })
      },
    },
  })
  const result = await service.scan(platform())
  assert.equal(result.items.length, 1)
  assert.equal(result.failedCourses, 0)
  assert.deepEqual(result.issues, [
    { courseName: "课程", stage: "exam", cause: "access" },
  ])
  assert.deepEqual(service.coverage(result).complete, new Set(["42:todo"]))
})
test("after both course reads fail, recovery establishes the backlog before new work becomes eligible", async () => {
  let phase = "failed"
  const { p, matching } = pendingFixture((url, response) => {
    if (phase === "failed" && url.includes("/classrooms/"))
      return { status: 503, body: {} }
    if (phase === "new" && url.includes("/todo_list/"))
      response.body.data.result.push({ leaf_id: 2, type: 6, name: "新增作业" })
  })
  const service = createHomeworkService()
  const discovery = createHomeworkDiscovery({
    resolvePolicy: () => ({ autoStart: true, startDelayMs: 0 }),
  })
  discovery.begin("7")
  async function observe() {
    const result = await service.scan(p, { force: true })
    discovery.observe("7", result.items, {
      coverage: service.coverage(result),
    })
    return result
  }
  const failed = await observe()
  assert.equal(matching("/classrooms/").length, 2)
  assert.deepEqual(failed.issues, [
    { courseName: "课程", stage: "course", cause: "server" },
  ])
  assert.deepEqual(service.coverage(failed).complete, new Set(["42:exam"]))
  phase = "recovery"
  const recovered = await observe()
  assert.deepEqual(
    recovered.items.map(item => item.id),
    ["42:1"],
  )
  assert.deepEqual(discovery.candidates("7", recovered.items), [])
  phase = "new"
  const next = await observe()
  assert.deepEqual(
    discovery.candidates("7", next.items).map(({ item }) => item.id),
    ["42:2"],
  )
})
test("pending scan stops before retrying a failed GET under another account", async () => {
  const { p, matching } = pendingFixture((url, response, owner) => {
    if (!url.includes("/todo_list/"))
      return
    owner.profile = { id: "8" }
    throw Object.assign(new Error("temporary disconnect"), { code: "ECONNRESET" })
  })
  await assert.rejects(createHomeworkService().scan(p), /登录状态已变化/)
  assert.equal(matching("/todo_list/").length, 1)
})
test("a fresh login with the same account invalidates cached and in-flight homework scans", async () => {
  const p = platform()
  const service = createHomeworkService()
  p.epoch = 0
  await service.scan(p)
  const originalRequest = p.request.bind(p)
  let resume, started
  const pending = new Promise((resolve) => {
    started = resolve
  })
  const pause = new Promise((resolve) => {
    resume = resolve
  })
  p.request = async (url, options) => {
    if (url.includes("/courses/list")) {
      started()
      await pause
    }
    return originalRequest(url, options)
  }
  p.epoch++
  const scan = service.scan(p)
  await pending
  p.epoch++
  resume()
  await assert.rejects(scan, { code: 409 })
  assert.equal((await service.scan(p)).items.length, 1)
})
test("scan caches only the current account and refreshes explicitly; errors remain visible", async () => {
  const p = platform()
  const service = createHomeworkService()
  let result = await service.scan(p)
  assert.equal(result.items.length, 1)
  const count = p.calls.length
  await service.scan(p)
  assert.equal(p.calls.length, count)
  p.setFail(true)
  result = await service.scan(p, { force: true })
  assert.equal(result.failedCourses, 1)
  assert.equal(result.scanned, 0)
  p.setFail(false)
  p.profile = { id: "8" }
  result = await service.scan(p)
  assert.equal(result.items.length, 1)
  assert(p.calls.length > count)
})
test("homework routing uses only a current item and does not fetch hidden question fields", async () => {
  const p = platform()
  const service = createHomeworkService()
  const target = await service.target(p, "42:1")
  assert.equal(target.activity.kind, "exercise")
  assert.equal(target.activity.courseId, "42")
  assert.equal(await service.findItem(p, "42:2"), undefined)
  await assert.rejects(service.target(p, "42:2"), /暂不可查看/)
  assert(!JSON.stringify(target).includes("should-not-send"))
  assert(!p.calls.some(url => /leaf_info|apply|submit/.test(url)))
})
test("legacy plan and import endpoints cannot trigger model calls or platform writes", async (t) => {
  const { EventEmitter } = require("node:events")
  const { createServer } = require("../server.cjs")
  const p = Object.assign(new EventEmitter(), platform())
  p.publicLesson = () => null
  p.cookie = () => ""
  p.logout = () => {}
  p.connection = "offline"
  const app = createServer({ port: 0, platform: p })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const headers = { "X-Local-Token": boot.token, "Content-Type": "application/json" }
  const list = await fetch(`${origin}/api/homework`, { headers }).then(r => r.json())
  assert.equal(list.items.length, 1)
  const before = p.calls.length
  for (const route of ["plan", "import-exam"]) {
    const response = await fetch(`${origin}/api/homework/${route}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "42:1" }),
    })
    assert.equal(response.status, 404)
  }
  assert.equal(p.calls.length, before)
})
