const assert = require("node:assert/strict")
const test = require("node:test")
const { activityPath } = require("../electron/course-route.cjs")
const { createClassroomExams, parseClassroomExamUrl } = require("../lib/classroom-exams.cjs")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkDiscovery } = require("../lib/homework-discovery.cjs")
const { createHomeworkService } = require("../lib/homework.cjs")
const withCredentials = require("./fixtures/credential-url.cjs")

function fixture() {
  let activityRows = [
    {
      type: 5,
      courseware_id: "101",
      title: "课堂试卷",
      create_time: 1000,
    },
    { type: 4, courseware_id: "999", title: "课堂投票" },
  ]
  const calls = []
  const p = {
    profile: { id: "7" },
    epoch: 0,
    requireLogin() {
      assert(this.profile)
    },
    async request(route, options = {}) {
      calls.push(route)
      assert(!options.method || options.method === "GET")
      let data
      if (route.includes("/courses/list")) {
        data = {
          list: [
            {
              classroom_id: 42,
              course: { name: "课程" },
            },
          ],
        }
      }
      else if (route.includes("/classrooms/")) {
        data = { sku_id: 9, course_sign: "sign" }
      }
      else if (route.includes("/logs/learn/")) {
        data = { activities: activityRows, has_more: false }
      }
      else if (route.includes("/todo_list/")) {
        data = { result: [] }
      }
      else if (route.includes("/v/exam/cover")) {
        const id = new URL(route, "https://example.com").searchParams.get("exam_id")
        data = {
          classroom_id: 42,
          title: id === "102"
            ? "课堂正在发布的试卷"
            : "课堂试卷",
          deadline: 0,
          start_time: 1000,
          result: {
            status: id === "103"
              ? 2
              : 0,
          },
          problem_count: 2,
          total_score: 2,
          limit: 0,
          show_perm: true,
        }
      }
      else if (route.includes("/course/chapter")) {
        data = { course_chapter: [] }
      }
      else if (route.includes("/course/schedule")) {
        data = { leaf_schedules: {} }
      }
      else {
        throw new Error(`unexpected request ${route}`)
      }
      return {
        body: { success: true, data },
        status: 200,
      }
    },
  }
  return {
    p,
    calls,
    setRows: rows => (activityRows = rows),
  }
}
test("only official student exam URLs can be captured", () => {
  assert.deepEqual(
    parseClassroomExamUrl("https://changjiang.yuketang.cn/v2/web/exam/42/102?lesson=1&refresh=2"),
    { courseId: "42", examId: "102" },
  )
  for (const url of [
    "https://evil.example/v2/web/exam/42/102",
    "https://changjiang.yuketang.cn/v2/web/exam/42/102?leaf_id=3",
    "https://changjiang.yuketang.cn/teacher/exam/42/102",
    withCredentials("https://changjiang.yuketang.cn/v2/web/exam/42/102"),
  ])
    assert.equal(parseClassroomExamUrl(url), null)
})
test("published classroom exam metadata includes unlimited undated papers and excludes classroom polls", async () => {
  const f = fixture()
  const source = createClassroomExams()
  const result = await source.list(f.p, { id: "42", name: "课程" })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].source, "classroom-exam")
  assert.equal(result.items[0].resourceId, "101")
  assert.equal(result.items[0].deadline, null)
  assert.equal(result.items[0].completed, false)
  assert.equal(result.detailFailures, 0)
  assert(!f.calls.some(x => /start_paper|gen_token|submit|checkin/.test(x)))
})
test("viewed exams stay marked as local observations until the official learning log includes them", async () => {
  const f = fixture()
  const course = { id: "42", name: "课程" }
  const url = "https://changjiang.yuketang.cn/v2/web/exam/42/102"
  let saved
  const source = createClassroomExams({
    persist: value => (saved = value),
  })
  assert(await source.observe(f.p, `${url}?lesson=1`))
  assert.equal(await source.observe(f.p, url), false)
  assert.equal(saved.length, 1)

  const local = await source.list(f.p, course)
  assert.equal(local.items.length, 2)
  const viewed = local.items.find(item => item.examId === "102")
  assert.equal(viewed.title, "课堂正在发布的试卷")
  assert.equal(viewed.observedOnly, true)
  assert.equal(local.items.find(item => item.examId === "101").observedOnly, undefined)

  f.setRows([
    { type: 5, courseware_id: "102" },
  ])
  const official = await source.list(f.p, course)
  assert.equal(official.items.length, 1)
  assert.equal(official.items[0].id, viewed.id)
  assert.equal(official.items[0].observedOnly, undefined)

  f.setRows([])
  f.p.profile = { id: "8" }
  assert.deepEqual((await source.list(f.p, course)).items, [])
})
test("an undated local observation remains distinct even when its exam cover cannot be read", async () => {
  const f = fixture()
  const course = { id: "42", name: "课程" }
  const request = f.p.request.bind(f.p)
  let failedCover = false
  f.setRows([])
  f.p.request = async (route, options) => {
    if (!route.includes("/v/exam/cover"))
      return request(route, options)
    if (failedCover)
      throw new Error("Fixture cover unavailable")
    return {
      body: {
        data: {
          classroom_id: 42,
          result: { status: 0 },
        },
      },
      status: 200,
    }
  }
  const source = createClassroomExams({
    initial: [
      {
        owner: "7",
        courseId: "42",
        examId: "102",
        seenAt: 2710000,
      },
    ],
  })
  const available = await source.list(f.p, course)
  assert.equal(available.items.length, 1)
  assert.equal(available.items[0].publishedAt, null)
  assert.equal(available.items[0].observedOnly, true)
  assert.equal(available.items[0].canOpen, true)

  failedCover = true
  const unavailable = await source.list(f.p, course)
  assert.equal(unavailable.detailFailures, 1)
  assert.equal(unavailable.items[0].id, available.items[0].id)
  assert.equal(unavailable.items[0].publishedAt, null)
  assert.equal(unavailable.items[0].observedOnly, true)
  assert.equal(unavailable.items[0].detailsUnavailable, true)

  f.setRows([
    {
      type: 5,
      courseware_id: "102",
      title: "官方日志中的试卷",
      create_time: 1100,
    },
  ])
  const official = await source.list(f.p, course)
  assert.equal(official.items.length, 1)
  assert.equal(official.items[0].title, "官方日志中的试卷")
  assert.equal(official.items[0].publishedAt, 1100000)
  assert.equal(official.items[0].observedOnly, undefined)
})
test("only the matching exam activity can date an otherwise newly opened classroom paper before login", async () => {
  const login = 2_000_000_000_000
  const older = login - 5000
  const opening = login + 1000
  const f = fixture()
  const request = f.p.request
  const service = createHomeworkService()
  let now = login
  const discovery = createHomeworkDiscovery({
    now: () => now,
    resolvePolicy: () => ({ autoStart: true, startDelayMs: 0 }),
  })
  discovery.begin("7")
  f.p.request = async (route, options) => {
    const response = await request(route, options)
    if (route.includes("/v/exam/cover")) {
      const id = new URL(route, "https://fixture.invalid").searchParams.get("exam_id")
      const cover = response.body.data
      cover.create_time = older
      cover.start_time = id === "108"
        ? null
        : opening
    }
    return response
  }
  async function scan() {
    const result = await service.scan(f.p, { force: true })
    const coverage = service.coverage(result)
    const existing = discovery.observe("7", result.items, { coverage })
    const ready = discovery.candidates("7", result.items).map(({ item }) => item.examId)
    return {
      items: result.items,
      existing: existing.sort(),
      ready: ready.sort(),
    }
  }
  f.setRows([])
  await scan()
  now = opening + 1000
  const exam = (id, extra) => ({ type: 5, courseware_id: id, ...extra })
  f.setRows([
    exam("101", { create_time: older / 1000 }),
    exam("101"),
    exam("102", { publish_time: older, create_time: opening }),
    exam("104", { publish_time: opening, create_time: older }),
    exam("105"),
    { type: 14, courseware_id: "105", create_time: older },
    exam("106", { classroom_id: 43, create_time: older }),
    exam("106", { classroom_id: 42, create_time: opening }),
    exam("107", { create_time: null }),
    exam("108"),
  ])
  const result = await scan()
  assert.equal(result.items.find(item => item.examId === "101").publishedAt, opening)
  assert.equal(result.items.find(item => item.examId === "108").publishedAt, null)
  assert.deepEqual(result.existing, ["42:exam:101", "42:exam:102"])
  assert.deepEqual(result.ready, ["104", "105", "106", "107", "108"])
  f.setRows([
    exam("101"),
    exam("102"),
  ])
  assert.deepEqual((await scan()).existing, result.existing)
})
test("foreign courses are rejected before fetching an exam cover", async () => {
  const f = fixture()
  const source = createClassroomExams()
  await assert.rejects(
    source.observe(f.p, "https://changjiang.yuketang.cn/v2/web/exam/999/102"),
    /不属于/,
  )
  assert(!f.calls.some(x => x.includes("/v/exam/cover")))
})
test("pending list, history and the native viewer use direct exam identities rather than LMS leaf IDs", async () => {
  const f = fixture()
  const source = createClassroomExams()
  const service = createHomeworkService({ classroomExams: source })
  await service.observeExam(f.p, "https://changjiang.yuketang.cn/v2/web/exam/42/102?lesson=1")
  const result = await service.scan(f.p)
  assert.equal(result.items.length, 2)
  const item = result.items.find(x => x.examId === "102")
  const target = await service.target(f.p, item.id)
  assert.equal(activityPath("42", target.activity), "/v2/web/exam/42/102?lesson=1")
  const client = new ExamClient(f.p, item)
  await assert.rejects(client.prepare(), /官方页面开始/)
  assert(!f.calls.some(x => /leaf_info|gen_token|start_paper/.test(x)))
  const history = await service.history(f.p)
  assert(!history.items.some(x => x.examId === "102"))
})
test("completed classroom exams are historical rather than pending", async () => {
  const f = fixture()
  f.setRows([
    { type: 5, courseware_id: "103" },
  ])
  const service = createHomeworkService()
  const pending = await service.scan(f.p)
  assert.equal(pending.items.length, 0)
  const historical = await service.history(f.p)
  assert.equal(historical.items[0].status, "submitted")
})
test("partial failures are visible instead of silently reporting a complete list", async () => {
  const f = fixture()
  const original = f.p.request
  f.p.request = async (route, options) => {
    if (route.includes("/logs/learn/"))
      throw new Error("network")
    return original(route, options)
  }
  const result = await createHomeworkService().scan(f.p)
  assert.equal(result.detailFailures, 1)
})
test("a locked assignment remains visible without attempting to read its restricted paper", async () => {
  const f = fixture()
  const original = f.p.request
  f.setRows([])
  f.p.request = async (route, options) => {
    if (route.includes("/todo_list/")) {
      return {
        body: {
          data: {
            result: [
              {
                id: 56,
                type: 5,
                name: "Reading exercise",
                is_locked: true,
                deadline: 1800000000,
              },
            ],
          },
        },
      }
    }
    return original(route, options)
  }
  const service = createHomeworkService()
  const result = await service.scan(f.p)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].title, "Reading exercise")
  assert.equal(result.items[0].locked, true)
  assert.equal(result.items[0].deadline, 1800000000000)
  assert.equal(result.detailFailures, 0)
  assert(!f.calls.some(route => /leaf_info|\/v\/exam\/cover/.test(route)))
  await assert.rejects(service.target(f.p, result.items[0].id), /暂不可查看/)
})
test("capturing an exam during an older scan cannot cache the old incomplete result", async () => {
  const f = fixture()
  let release
  let began
  let count = 0
  const entered = new Promise(resolve => (began = resolve))
  const source = {
    observe: async () => true,
    async list() {
      count++
      if (count === 1) {
        began()
        await new Promise(resolve => (release = resolve))
        return { items: [], detailFailures: 0 }
      }
      return {
        items: [
          { id: "42:exam:102", completed: false },
        ],
        detailFailures: 0,
      }
    },
  }
  const service = createHomeworkService({ classroomExams: source })
  const pending = service.scan(f.p)
  await entered
  await service.observeExam(f.p, "https://changjiang.yuketang.cn/v2/web/exam/42/102")
  release()
  await pending
  const current = await service.scan(f.p)
  assert.equal(count, 2)
  assert.equal(current.items[0].id, "42:exam:102")
})
