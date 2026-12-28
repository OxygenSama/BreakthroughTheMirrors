"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

const badReplies = [
  [
    "HTTP error",
    { code: 0 },
    503,
  ],
  [
    "failed success flag",
    { code: 0, success: false },
  ],
  [
    "contradictory errcode",
    { code: 0, errcode: 50000 },
  ],
  [
    "contradictory error_code",
    { code: 0, error_code: 7 },
  ],
  [
    "null code",
    { code: null },
  ],
  [
    "empty code",
    { code: " " },
  ],
  [
    "boolean code",
    { code: false },
  ],
]

function fixture(t, fetcher) {
  const p = new Platform({
    requestGate: createRequestGate({ intervalMs: 0 }),
    fetcher,
  })
  p.profile = { id: "7", name: "原账号" }
  p.cookies.set("sessionid", "fixture")
  t.after(() => p.disconnect())
  return p
}
function withDeck(p) {
  const q = {
    id: "7",
    type: 1,
    body: "Q",
    presentationId: "A",
    dt: Date.now(),
  }
  p.lesson = {
    id: "1",
    events: [],
    slides: [
      { id: "old" },
    ],
    presentations: [
      { id: "A" },
    ],
    problems: [q],
    presentationId: "A",
  }
  return q
}
const slide = {
  id: "1",
  problem: {
    id: "7",
    type: 1,
    body: "Q",
    Result: ["A"],
  },
}

for (const [label, fields, status = 200] of badReplies) {
  test(`${label} cannot publish a classroom or replace a deck or a submitted result`, async (t) => {
    const p = fixture(t, async (url) => {
      const data = url.includes("on-lesson")
        ? {
            onLessonClassrooms: [
              { lessonId: 41, classroomId: 1 },
            ],
          }
        : url.includes("lesson_info")
          ? {
              presentationList: [
                { id: "B" },
              ],
            }
          : {
              slides: [slide],
            }
      return Response.json({ ...fields, data }, { status })
    })
    await assert.rejects(p.lessons())
    await assert.rejects(p.lessons({ discover: true }))
    assert.equal(p.lessonContexts.size, 0)
    const q = withDeck(p)
    const sync = (p.lessonAnswerSync = {
      controller: new AbortController(),
    })
    await p.syncLessonAnswers(p.lesson, sync, true)
    assert.equal(q.submitted, undefined)
    await assert.rejects(p.refreshPresentations())
    await assert.rejects(p.presentation("B"))
    assert.deepEqual(p.lesson.presentations, [
      { id: "A" },
    ])
    assert.equal(p.lesson.presentationId, "A")
    assert.deepEqual(p.lesson.slides, [
      { id: "old" },
    ])
  })

  test(`${label} cannot change the active identity or its session`, async (t) => {
    const p = fixture(t, () =>
      Response.json(
        {
          ...fields,
          data: {
            user_profile: { id: 7, name: "旧快照" },
          },
        },
        {
          status,
          headers: { "Set-Cookie": "sessionid=foreign" },
        },
      ))
    let recoveries = 0
    p.recoverSession = async () => {
      recoveries++
      return false
    }
    await assert.rejects(p.checkSession(), error => error.code !== 401)
    assert.equal(p.profile.name, "原账号")
    assert.equal(p.cookies.get("sessionid"), "fixture")
    assert.equal(recoveries, 0)
  })
}
test("a missing or malformed slide list cannot switch the active deck or credit a partial answer", async (t) => {
  for (const data of [
    {},
    { slides: null },
    {
      slides: [slide, null],
    },
    {
      slides: [slide, 42],
    },
    { slides: "broken" },
  ]) {
    const p = fixture(t, () => Response.json({ code: 0, data }))
    const q = withDeck(p)
    const sync = (p.lessonAnswerSync = {
      controller: new AbortController(),
    })
    await p.syncLessonAnswers(p.lesson, sync, true)
    assert.equal(q.submitted, undefined)
    await assert.rejects(p.presentation("B"))
    assert.equal(p.lesson.presentationId, "A")
    assert.deepEqual(p.lesson.slides, [
      { id: "old" },
    ])
  }
})
test("a failed course log refresh cannot re-offer a cached lesson for check-in or replace valid notices", async (t) => {
  let failed = false
  const p = fixture(t, (url) => {
    if (url.includes("/courses/list")) {
      return Response.json({
        code: 0,
        data: {
          list: [
            { classroom_id: 31 },
          ],
        },
      })
    }
    return Response.json({
      errcode: 0,
      success: !failed,
      data: {
        activities: [
          {
            type: 14,
            courseware_id: failed ? 62 : 61,
            is_finished: false,
          },
          {
            type: 9,
            courseware_id: 75,
            title: failed ? "无效公告" : "有效公告",
          },
        ],
      },
    })
  })
  assert.deepEqual(
    (await p.scanCourseLogs([])).map(x => x.id),
    ["61"],
  )
  failed = true
  assert.deepEqual(await p.scanCourseLogs([]), [])
  assert.equal(p.publicCourseNotices()[0].title, "有效公告")
  failed = false
  assert.deepEqual(
    (await p.scanCourseLogs([])).map(x => x.id),
    ["61"],
  )
})
test("a rejected QR challenge or polling result cannot advance login", async (t) => {
  const p = fixture(t, () =>
    Response.json({
      code: 0,
      success: false,
      data: { token: "invalid", user_id: 7 },
    }))
  p.logout()
  await assert.rejects(p.qr())
  assert.ok(!p.qrToken)
  p.qrToken = "pending"
  await assert.rejects(p.poll())
  assert.equal(p.qrToken, "pending")
  assert.equal(p.profile, null)
})
test("a good fallback can recover a malformed live list and a web deck with no explicit status", async (t) => {
  const p = fixture(t, (url) => {
    if (url.endsWith("on-lesson-upcoming-exam"))
      return Response.json({ code: 0, data: {} })
    if (url.endsWith("on-lesson")) {
      return Response.json({
        code: "0",
        data: {
          onLessonClassrooms: [
            { lessonId: 44 },
          ],
        },
      })
    }
    if (url.includes("courses/list")) {
      return Response.json({
        code: 0,
        data: { list: [] },
      })
    }
    if (url.includes("lesson_info")) {
      return Response.json({
        data: {
          presentationList: [
            { presentationID: "A", Title: "课件" },
          ],
        },
      })
    }
    return Response.json({
      code: "0",
      success: true,
      data: {
        presentationData: {
          Slides: [slide],
        },
      },
    })
  })
  assert.deepEqual(
    (await p.lessons({ discover: true })).map(x => x.id),
    ["44"],
  )
  withDeck(p)
  await p.refreshPresentations()
  assert.deepEqual(p.lesson.presentations, [
    { id: "A", title: "课件" },
  ])
  assert.equal(p.lesson.slides[0].id, "1")
})
test("rejected classroom responses cannot rotate a session before payload validation", async (t) => {
  let valid = false
  const p = fixture(t, () =>
    Response.json(
      {
        code: 0,
        success: valid,
        data: { onLessonClassrooms: [] },
      },
      {
        headers: { "Set-Cookie": `sessionid=${valid ? "verified" : "other"}` },
      },
    ))
  const persisted = []
  p.on("session", () => persisted.push(p.cookie()))
  await assert.rejects(p.lessons())
  assert.equal(p.cookie(), "sessionid=fixture")
  assert.deepEqual(persisted, [])
  valid = true
  assert.deepEqual(await p.lessons(), [])
  assert.deepEqual(persisted, ["sessionid=verified"])
})
test("a missing identity is inconclusive even with a QR fallback and a rotated cookie", async (t) => {
  for (const data of [
    {},
    { user_profile: null },
    {
      user: { id: {} },
    },
    {
      user_profile: { id: " " },
    },
  ]) {
    const p = fixture(t, () =>
      Response.json(
        { code: 0, data },
        {
          headers: { "Set-Cookie": "sessionid=other" },
        },
      ))
    const original = p.profile
    await assert.rejects(p.checkSession(), error => error.code !== 401)
    assert.equal(p.profile, original)
    p.profile = null
    await assert.rejects(p.loadProfile({ user_id: 7 }, "7"))
    assert.equal(p.profile, null)
    assert.equal(p.cookies.get("sessionid"), "fixture")
  }
})
test("invalid announcement details and search responses cannot display an old body", async (t) => {
  let success = false
  const p = fixture(t, (url) => {
    const data = url.includes("/announcements/")
      ? {
          results: [
            { id: 90, content: "列表正文" },
          ],
        }
      : {
          topic: { content: "详情正文" },
        }
    return Response.json({
      success: true,
      error_code: success ? 0 : 2,
      data,
    })
  })
  p.courseLogScan = {
    owner: "7",
    epoch: p.epoch,
    results: new Map([
      [
        "31",
        {
          notices: [
            { id: "announcement:31:90", title: "公告", noticeType: 9 },
          ],
        },
      ],
    ]),
  }
  await assert.rejects(p.courseNoticeDetail("announcement:31:90"), error => error.code === 404)
  success = true
  assert.deepEqual(await p.courseNoticeDetail("announcement:31:90"), {
    description: "详情正文",
    descriptionFormat: 2,
  })
})
test("an invalid classroom list cannot replace a verified lesson with a fabricated ID", async (t) => {
  for (const entry of [
    null,
    {
      lessonId: [71],
    },
    { lessonId: {} },
    { id: false },
    {},
  ]) {
    const p = fixture(t, () =>
      Response.json({
        code: 0,
        data: {
          onLessonClassrooms: [entry],
        },
      }))
    await assert.rejects(p.lessons())
    assert.equal(p.lessonContexts.size, 0)
  }
})
test("an incomplete presentation list cannot request a missing deck or replace its selector", async (t) => {
  for (const item of [
    null,
    {},
    { id: "" },
    { id: false },
    { id: [] },
    { id: {} },
  ]) {
    const p = fixture(t, (url) => {
      assert.ok(url.includes("lesson_info"))
      return Response.json({
        data: {
          presentationList: [
            { id: "A" },
            item,
          ],
        },
      })
    })
    withDeck(p)
    await assert.rejects(p.refreshPresentations(), /课件列表/)
    assert.deepEqual(p.lesson.presentations, [
      { id: "A" },
    ])
  }
})
test("a lost check-in receipt cannot be mistaken for a local scheduling conflict", async (t) => {
  for (const handler of [
    () => {
      throw new Error("network")
    },
    () => Response.json({ code: 0 }, { status: 503 }),
    () => Response.json({ code: 0 }, { status: 409 }),
    () => Response.json({ code: null }),
    () => new Response("invalid"),
  ]) {
    let writes = 0
    const p = fixture(t, () => {
      writes++
      return handler()
    })
    await assert.rejects(p.checkin("51"), { unconfirmed: true })
    assert.equal(writes, 1)
    assert.equal(p.checkins?.size ?? 0, 0)
  }
})
test("a recovered account cannot silently replay a dispatched check-in", async (t) => {
  let writes = 0
  const p = fixture(t, () => {
    writes++
    return new Response("", { status: 401 })
  })
  p.checkSession = async () => ({ recoveredFromOfficial: true })
  await assert.rejects(p.checkin("51"), { code: 409, unconfirmed: true })
  assert.equal(writes, 1)
})
