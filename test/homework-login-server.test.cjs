const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { setTimeout: wait } = require("node:timers/promises")
const { AI } = require("../lib/ai.cjs")
const { resolveHomeworkPolicy } = require("../public/ai-policy.js")
const { createServer } = require("../server.cjs")

test("same-account login leaves the backlog untouched and applies current automation to later discoveries", async (t) => {
  const owner = "7"
  const courseId = "42"
  const id = leaf => `${courseId}:${leaf}`
  const expectIds = (actual, expected) => {
    assert.ok(Array.isArray(actual), "Expected the HTTP response to include the ID list")
    assert.deepEqual([...actual].sort(), expected.map(id).sort())
  }
  const coursePolicy = { autoStart: "on", generate: "on", submit: "immediate" }
  const homeworkCoursePolicies = {
    [owner]: { [courseId]: coursePolicy },
  }
  const previousPolicy = resolveHomeworkPolicy(
    { courseAIPolicies: homeworkCoursePolicies },
    owner,
    courseId,
  )
  const now = Date.now()
  const due = now - 1000
  const item = leaf => ({
    id: id(leaf),
    courseId,
    leafId: String(leaf),
    skuId: "5",
    type: 9,
    title: `合成小测 ${leaf}`,
  })
  const homeworkJobs = [
    {
      owner,
      epoch: 0,
      item: item(9),
      status: "waiting",
      mode: "exam-owned-v2",
      automatic: true,
      manual: true,
      appStarted: true,
      savedVerified: true,
      savedAt: due - 1000,
      end: now + 600000,
      submitAt: due,
      policySnapshot: previousPolicy,
      results: [
        {
          problem_id: "1",
          result: ["A"],
          explanation: "保留旧答案",
        },
      ],
    },
    {
      owner,
      epoch: 0,
      item: item(10),
      status: "error",
      automatic: true,
      retryStage: "start",
      retryAt: due,
      policySnapshot: previousPolicy,
    },
  ]
  const homeworkDiscovery = [
    {
      owner,
      initialized: true,
      signature: JSON.stringify(homeworkCoursePolicies[owner]),
      known: [
        id(9),
        id(10),
        id(11),
        id(14),
      ],
      pending: [
        {
          id: id(11),
          detectedAt: due,
          policy: previousPolicy,
        },
      ],
    },
  ]

  const platform = new EventEmitter()
  const profile = { id: owner, userId: owner }
  platform.profile = profile
  platform.epoch = 0
  platform.publicLesson = () => null
  platform.cookie = () => ""
  platform.requireLogin = () => assert.ok(platform.profile)
  platform.logout = () => {
    platform.profile = null
    platform.epoch++
    platform.emit("state")
  }
  platform.poll = async () => {
    assert.equal(platform.profile, null)
    platform.profile = profile
    platform.epoch++
    platform.emit("session")
    return { status: "logged-in", profile }
  }

  const leaves = [9, 10, 11]
  let freshPublishedAt
  const activity = []
  platform.request = async (route, { method = "GET", beforeSend } = {}) => {
    const { pathname, searchParams } = new URL(route, "https://fixture.invalid")
    const respond = data => ({
      status: 200,
      body: { data },
    })
    switch (pathname) {
      case "/v2/api/web/courses/list":
        return respond({
          list: [
            {
              classroom_id: 42,
              course: { name: "示例课程" },
            },
          ],
        })
      case "/v2/api/web/classrooms/42":
        return respond({ sku_id: 5 })
      case "/c27/online_courseware/course/classroom/42/5/todo_list/":
        return respond({
          result: leaves.map(leaf => ({
            leaf_id: leaf,
            type: 9,
            name: item(leaf).title,
            is_started: leaf === 9,
            ...(leaf === 13
              ? { publish_time: freshPublishedAt }
              : {}),
          })),
        })
      case "/v2/api/web/logs/learn/42":
        return respond({ activities: [], has_more: false })
      default:
        activity.push({ pathname, method })
        beforeSend?.()
        assert.equal(method, "GET")
        if (pathname === "/edu_admin/leaf_level_info/") {
          assert.equal(searchParams.get("leaf_level_id"), "13")
          return {
            status: 200,
            body: {
              success: true,
              data: { classroom_id: 42, courseware_id: 99 },
            },
          }
        }
        assert.equal(searchParams.get("quiz_id"), "99")
        if (pathname === "/v2/api/web/quiz/user_quiz_status") {
          return {
            status: 200,
            body: {
              errcode: 0,
              data: { status: 1 },
            },
          }
        }
        if (pathname === "/v2/api/web/quiz/quiz_info") {
          return {
            status: 200,
            body: {
              errcode: 0,
              data: { name: item(13).title, problem_count: 2 },
            },
          }
        }
        throw new Error(`Unexpected activity: ${route}`)
    }
  }
  const generate = t.mock.method(AI.prototype, "answerAssignment", () => {
    throw new Error("The fixture must not generate answers")
  })
  const nativeFetch = globalThis.fetch
  let origin
  t.mock.method(globalThis, "fetch", (target, options) => {
    assert.equal(new URL(target).origin, origin, "Only the local HTTP server may receive requests")
    return nativeFetch(target, options)
  })
  const app = createServer({
    port: 0,
    platform,
    homeworkJobs,
    homeworkDiscovery,
    aiConfig: { url: "https://fixture.invalid/v1", model: "fixture" },
    aiOwnerId: owner,
    getAutomationSettings: () => ({ homeworkCoursePolicies }),
  })
  origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const bootstrap = await fetch(`${origin}/api/bootstrap`).then(response => response.json())
  const headers = { "X-Local-Token": bootstrap.token, "Content-Type": "application/json" }
  const request = async (path, method = "GET") => {
    const response = await fetch(`${origin}/api${path}`, {
      headers,
      method,
      ...(method === "POST"
        ? { body: "{}" }
        : {}),
    })
    const data = await response.json()
    assert.equal(response.status, 200, data.error)
    return data
  }

  assert.equal(bootstrap.profile.id, owner)
  const stale = await fetch(`${origin}/api/logout`, {
    headers,
    method: "POST",
    body: JSON.stringify({ owner: "stale" }),
  })
  assert.equal(stale.status, 409)
  assert.equal(platform.profile.id, owner)
  expectIds((await request("/homework?refresh=1")).existingIds, leaves)
  await request("/logout", "POST")
  leaves.push(12)
  coursePolicy.autoStart = "off"
  coursePolicy.submit = "off"
  const login = await request("/login/poll", "POST")
  assert.equal(login.profile.id, owner)
  const baseline = await request("/homework?refresh=1")
  expectIds(
    baseline.items.map(entry => entry.id),
    leaves,
  )
  expectIds(baseline.existingIds, leaves)
  await wait(1100)
  const { jobs, scheduledStart } = await request("/homework/jobs")
  assert.equal(scheduledStart, false)
  assert.equal(app.canRestart(), true)
  expectIds(
    jobs.map(job => job.id),
    [9, 10],
  )
  for (const job of jobs) {
    assert.equal(job.submitAt, undefined)
    assert.equal(job.retryAt, undefined)
    assert.equal(job.canRetry, false)
  }
  assert.deepEqual(activity, [])
  assert.equal(generate.mock.callCount(), 0)

  coursePolicy.autoStart = "20"
  freshPublishedAt = Date.now()
  leaves.push(13, 14)
  const updated = await request("/homework?refresh=1")
  assert.ok(updated.items.some(entry => entry.id === id(13)))
  assert.ok(updated.items.some(entry => entry.id === id(14)))
  expectIds(updated.existingIds, [9, 10, 11, 12, 14])
  assert.equal((await request("/homework/jobs?local=1")).scheduledStart, true)
  assert.equal(app.canRestart(), false)
  await wait(1100)
  assert.deepEqual(activity, [])

  coursePolicy.autoStart = "on"
  let detected
  const timeout = Date.now() + 4500
  do {
    detected = (await request("/homework/jobs?local=1")).jobs.find(job => job.id === id(13))
    if (detected?.status === "external")
      break
    await wait(30)
  } while (Date.now() < timeout)
  assert.equal(detected?.status, "external", detected?.message)
  assert.equal((await request("/homework/jobs?local=1")).scheduledStart, false)
  assert.equal(app.canRestart(), true)
  assert.deepEqual(activity, [
    { method: "GET", pathname: "/edu_admin/leaf_level_info/" },
    { method: "GET", pathname: "/v2/api/web/quiz/user_quiz_status" },
    { method: "GET", pathname: "/v2/api/web/quiz/quiz_info" },
  ])
  assert.equal(generate.mock.callCount(), 0)
})
