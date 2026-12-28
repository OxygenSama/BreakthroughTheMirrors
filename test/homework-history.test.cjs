const assert = require("node:assert/strict")
const test = require("node:test")
const { activityPath } = require("../electron/course-route.cjs")
const { publishedLeaves, historyItem, applyExamCover } = require("../lib/homework-history.cjs")
const { createHomeworkService, timestamp } = require("../lib/homework.cjs")
const { PlatformError } = require("../lib/platform.cjs")

test("only published homework, papers, and quizzes enter history, including nested sections", () => {
  const data = {
    course_chapter: [
      {
        section_leaf_list: [
          {
            leaf_list: [
              { id: 1, leaf_type: 5, start_time: 1000 },
              {
                id: 2,
                leaf_type: 6,
                start_time: 1000,
                is_show: false,
              },
              { id: 3, leaf_type: 7 },
              { id: 4, leaf_type: 9, start_time: 3000 },
              { id: 5, leaf_type: 6, start_time: 1000 },
            ],
          },
        ],
      },
    ],
  }
  assert.deepEqual(
    publishedLeaves(data, 2000000).map(x => x.id),
    [1, 5],
  )
})
test("exam history preserves zero scores and unanswered counts without inventing completion", () => {
  const base = historyItem(
    {
      id: 1,
      leaf_type: 5,
      start_time: 1000,
      score_deadline: 9999999,
    },
    { id: "42", name: "课程" },
    { skuId: "9", courseSign: "sample" },
    null,
    { timestamp, now: 2000000 },
  )
  const result = applyExamCover(
    base,
    {
      content_info: { leaf_type_id: 11 },
    },
    {
      result: {
        status: 4,
        score: 0,
        unfinished_count: 25,
        incorrect_count: 0,
        score_finish: true,
      },
      total_score: 35,
      problem_count: 25,
      show_perm: true,
      show_score: true,
      deadline: 0,
    },
    { timestamp, now: 2000000 },
  )
  assert.equal(result.score, 0)
  assert.equal(result.unanswered, 25)
  assert.equal(result.answered, 0)
  assert.equal(result.statusLabel, "已交卷")
  assert.equal(result.deadline, null)
  assert.equal(result.canViewPaper, true)
  const hidden = applyExamCover(
    base,
    {},
    {
      result: { status: 4, score: 15 },
      show_score: false,
      show_perm: false,
    },
    { timestamp },
  )
  assert.equal(hidden.score, null)
  assert.equal(hidden.canOpen, false)
  assert.equal(hidden.canViewPaper, false)
})
test("grades scheduled for later are not exposed early", () => {
  const item = applyExamCover(
    { locked: false },
    {},
    {
      show_score: true,
      show_score_time: 9000,
      server_time: 3000,
      result: { status: 2, score: 8, score_finish: false },
      total_score: 10,
    },
    { timestamp, now: 3000000 },
  )
  assert.equal(item.score, null)
  assert.equal(item.statusLabel, "待批阅")
})
test("a delayed cover cannot undo progress or completion already confirmed by the course", () => {
  const apply = (item, status) =>
    applyExamCover(
      item,
      {},
      {
        result: { status },
      },
      { timestamp },
    )
  assert.equal(apply({ status: "in-progress" }, 0).status, "in-progress")
  assert.equal(apply({ status: "in-progress" }, 2).status, "submitted")
  assert.equal(apply({ completed: true }, 0).status, "submitted")
  assert.equal(apply({ status: "submitted" }, 1).completed, true)
})
function fixture() {
  const calls = []
  const p = {
    profile: { id: "7" },
    epoch: 0,
    requireLogin() {
      assert(this.profile)
    },
    async request(url, options = {}) {
      calls.push(url)
      assert.equal(options.method, undefined, "history must use read-only requests")
      let data
      if (url.includes("/courses/list")) {
        data = {
          list: [
            {
              classroom_id: 42,
              course: { name: "示例课程" },
            },
          ],
        }
      }
      else if (url.includes("/classrooms/")) {
        data = { free_sku_id: 9, course_sign: "course_sign", uv_id: 1 }
      }
      else if (url.includes("/course/chapter")) {
        assert(url.includes("sign=course_sign"))
        data = {
          course_chapter: [
            {
              section_leaf_list: [
                {
                  leaf_list: [
                    {
                      id: 1,
                      leaf_type: 5,
                      name: "试卷",
                      start_time: 1000,
                    },
                    {
                      id: 2,
                      leaf_type: 6,
                      name: "作业",
                      start_time: 2000,
                    },
                  ],
                },
              ],
            },
          ],
        }
      }
      else if (url.includes("/course/schedule")) {
        data = {
          leaf_schedules: {
            1: {
              status: 5,
              total: 25,
              done: 25,
              score: 0,
            },
            2: 1,
          },
        }
      }
      else if (url.includes("/leaf_info/")) {
        data = {
          content_info: { leaf_type_id: 11 },
        }
      }
      else if (url.includes("/v/exam/cover")) {
        data = {
          result: { status: 4, score: 0, unfinished_count: 25 },
          problem_count: 25,
          total_score: 35,
          show_perm: true,
          show_score: true,
        }
      }
      else if (url.includes("/logs/learn/")) {
        data = { activities: [], has_more: false }
      }
      else if (url.includes("/todo_list/")) {
        data = { result: [] }
      }
      else {
        throw new Error("unexpected route")
      }
      return {
        body: { success: true, data },
      }
    },
  }
  return { p, calls }
}
for (const stage of ["chapter", "schedule"]) {
  test(`history repeats only the failed ${stage} GET with the same free SKU and course sign`, async () => {
    const { p, calls } = fixture()
    const request = p.request.bind(p)
    let attempts = 0
    p.request = async (url, options) => {
      const response = await request(url, options)
      if (url.includes("/classrooms/"))
        response.body.data.sku_id = "0"
      if (url.includes(`/course/${stage}`) && ++attempts === 1) {
        if (stage === "chapter")
          return { status: 503, body: response.body }
        throw new PlatformError("连接雨课堂失败，请检查节点和网络")
      }
      return response
    }
    const result = await createHomeworkService().history(p)
    assert.equal(result.items.length, 2)
    assert.deepEqual(result.issues, [])
    assert.equal(result.failedCourses, 0)
    assert.equal(result.detailFailures, 0)
    for (const part of [
      "courses/list",
      "classrooms/",
      "logs/learn/",
      "course/chapter",
      "course/schedule",
    ]) {
      const urls = calls.filter(url => url.includes(`/${part}`))
      assert.equal(urls.length, part === `course/${stage}`
        ? 2
        : 1, part)
      if (part.startsWith("course/"))
        assert.match(urls[0], /[?&]sku_id=9&sign=course_sign/)
      assert.equal(new Set(urls).size, 1)
    }
  })
}
for (const [stage, code, cause] of [
  ["chapter", 403, "access"],
  ["schedule", 429, "limit"],
]) {
  test(`history reports a sanitized ${stage} failure without replaying HTTP ${code} or caching a partial result`, async () => {
    const { p, calls } = fixture()
    const service = createHomeworkService()
    const request = p.request.bind(p)
    const original = await service.history(p)
    p.request = async (url, options) => {
      const response = await request(url, options)
      if (url.includes(`/course/${stage}`)) {
        return {
          status: code,
          body: { msg: "private-upstream-detail" },
        }
      }
      return response
    }
    calls.length = 0
    const partial = await service.history(p, { force: true })
    assert.equal(calls.filter(url => url.includes(`/course/${stage}`)).length, 1)
    assert.equal(partial.failedCourses, stage === "chapter"
      ? 1
      : 0)
    assert.equal(partial.detailFailures, stage === "schedule"
      ? 1
      : 0)
    assert.deepEqual(partial.issues, [
      { courseName: "示例课程", stage, cause },
    ])
    assert.doesNotMatch(JSON.stringify(partial), /private-upstream-detail/)
    assert.deepEqual(
      partial.items.map(item => item.id),
      original.items.map(item => item.id),
    )
    p.request = request
    const recovered = await service.history(p)
    assert.equal(calls.filter(url => url.includes(`/course/${stage}`)).length, 2)
    assert.deepEqual(recovered.issues, [])
  })
}
test("a session change while reading history cancels the retry and discards the partial response", async () => {
  const { p, calls } = fixture()
  const request = p.request.bind(p)
  const service = createHomeworkService()
  const progress = []
  p.request = async (url, options) => {
    const response = await request(url, options)
    if (url.includes("/course/schedule")) {
      p.epoch++
      throw new PlatformError("雨课堂请求超时，请重试")
    }
    return response
  }
  await assert.rejects(
    service.history(p, {
      onProgress: value => progress.push(value),
    }),
    /账号已切换/,
  )
  assert.equal(calls.filter(url => url.includes("/course/schedule")).length, 1)
  assert.deepEqual(progress, [])
  p.request = request
  assert.equal((await service.history(p)).items.length, 2)
})
test("owned history uses signed course metadata, sorts by time, caches, and resolves a specific paper", async () => {
  const { p, calls } = fixture()
  const service = createHomeworkService()
  const result = await service.history(p)
  assert.equal(result.items.length, 2)
  assert.equal(result.items[0].leafId, "2")
  assert.equal(result.items[1].score, 0)
  assert.equal(result.detailFailures, 0)
  const count = calls.length
  await service.history(p)
  assert.equal(calls.length, count)
  const target = await service.target(p, "42:1", { historical: true })
  assert.equal(activityPath("42", target.activity), "/v2/web/lms/course_sign/42/exam/1")
  await assert.rejects(service.target(p, "99:1", { historical: true }), /暂不可查看/)
  assert(!calls.some(x => /gen_token|start_paper|submit|answer_problem/.test(x)))
  p.profile = { id: "8" }
  p.epoch++
  await service.history(p)
  assert(calls.length > count)
})
test("opening a known history paper does not wait for a rescan of a partially loaded course", async () => {
  const { p, calls } = fixture()
  const request = p.request
  p.request = async (url, options) => {
    if (url.includes("/course/schedule"))
      throw new Error("fixture schedule unavailable")
    return request(url, options)
  }
  const service = createHomeworkService()
  const result = await service.history(p)
  assert(result.detailFailures)
  const count = calls.length
  const target = await service.target(p, "42:1", { historical: true })
  assert.equal(activityPath("42", target.activity), "/v2/web/lms/course_sign/42/exam/1")
  assert.equal(calls.length, count)
})
test("history requests are discarded when the account changes during reading", async () => {
  const { p } = fixture()
  const original = p.request
  p.request = async function (...args) {
    const result = await original.apply(this, args)
    if (args[0].includes("/course/chapter")) {
      this.profile = { id: "8" }
      this.epoch++
    }
    return result
  }
  await assert.rejects(createHomeworkService().history(p), /账号已切换/)
})
test("native routes are confined to the selected course and supported task types", () => {
  assert.equal(
    activityPath("42", {
      kind: "exercise",
      courseId: "42",
      leafId: "2",
      skuId: "9",
    }),
    "/v2/web/cloud/student/exercise/42/2/9",
  )
  assert.equal(
    activityPath("42", {
      kind: "quiz",
      courseId: "42",
      leafId: "3",
      coursewareId: "5",
    }),
    "/v2/web/quizSummary/42/5",
  )
  for (const activity of [
    {
      kind: "exam",
      courseId: "43",
      leafId: "1",
      courseSign: "sample",
    },
    {
      kind: "exam",
      courseId: "42",
      leafId: "1",
      courseSign: "../teacher",
    },
    {
      kind: "exercise",
      courseId: "42",
      leafId: "bad",
      skuId: "9",
    },
  ])
    assert.throws(() => activityPath("42", activity))
})
test("confirmed ordinary homework appears before a slow exam detail finishes", async () => {
  const { p } = fixture()
  const request = p.request.bind(p)
  let finishCover, coverStarted, firstSnapshot
  const waiting = new Promise((resolve) => {
    coverStarted = resolve
  })
  p.request = async (path, options) => {
    if (path.includes("/v/exam/cover")) {
      await new Promise((resolve) => {
        finishCover = resolve
        coverStarted()
      })
    }
    return request(path, options)
  }
  const result = createHomeworkService().history(p, {
    onProgress: (snapshot) => {
      firstSnapshot ??= snapshot
    },
  })
  await waiting
  try {
    assert.deepEqual(
      firstSnapshot?.items.map(item => item.leafId),
      ["2"],
    )
  }
  finally {
    finishCover()
  }
  assert.deepEqual(
    (await result).items.map(item => item.leafId),
    ["2", "1"],
  )
})

test("student-log completion includes numeric strings and statuses above two", () => {
  const course = { id: "42", name: "课程" }
  const context = { skuId: "9" }
  const leaf = { id: 8, leaf_type: 6, name: "作业" }
  const result = progress => historyItem(leaf, course, context, progress, { timestamp })
  assert.equal(result("1").completed, true)
  assert.equal(result({ status: "3", done: 0, total: 1 }).completed, true)
  assert.equal(result({ status: 2, done: 1, total: 1 }).completed, false)
  assert.equal(result({ done: 1, total: 1 }).completed, true)
})
test("history retains expired work and holds cached entries across a partial refresh", async () => {
  const { p } = fixture()
  const request = p.request.bind(p)
  let unavailable = false
  p.request = async function (url, options) {
    if (unavailable && url.includes("/course/chapter"))
      throw new Error("temporary outage")
    const result = await request(url, options)
    if (url.includes("/course/chapter")) {
      result.body.data.course_chapter[0].section_leaf_list[0].leaf_list.push({
        id: 3,
        leaf_type: 6,
        name: "已截止的作业",
        start_time: 3000,
        score_deadline: 4000,
      })
    }
    return result
  }
  const service = createHomeworkService()
  const first = await service.history(p)
  assert.deepEqual(
    first.items.map(item => item.leafId),
    ["3", "2", "1"],
  )
  assert.equal(first.items[0].status, "expired")
  unavailable = true
  const partial = await service.history(p, { force: true })
  assert.equal(partial.failedCourses, 1)
  assert.deepEqual(
    partial.items.map(item => item.leafId),
    ["3", "2", "1"],
  )
})
