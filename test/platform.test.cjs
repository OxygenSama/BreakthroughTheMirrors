const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { Platform, normalizeProblem, BASE } = require("../lib/platform.cjs")
const withCredentials = require("./fixtures/credential-url.cjs")

function response(body, headers = {}) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", ...headers },
  })
}
test("normalizes embedded question and strips markup without executing content", () => {
  const p = normalizeProblem({
    problem: {
      id: 12,
      problemType: 2,
      body: "<script>x()</script><b>问题</b>",
      dt: 1700000000,
      options: [
        { key: "B", value: "<img src=x>文本" },
      ],
    },
  })
  assert.equal(p.id, "12")
  assert.equal(p.dt, 1700000000000)
  assert.equal(p.options[0].content, "文本")
  assert.equal(p.type, 2)
})
test("QR flow carries response cookies and exposes only public profile", async () => {
  const calls = []
  const p = new Platform({
    fetcher: async (url, opts) => {
      calls.push({ url, opts })
      if (url.endsWith("pre-info")) {
        return response({
          code: 0,
          data: { token: "private-qr", qrImage: "https://mp.weixin.qq.com/x", qrContent: "wx:qr" },
        })
      }
      if (url.endsWith("/login")) {
        return response(
          {
            code: 0,
            data: { user_id: 3 },
          },
          { "set-cookie": "sessionid=secret; HttpOnly; Secure" },
        )
      }
      return response({
        code: 0,
        data: {
          user_profile: { user_id: 3, name: "同学", school: "示例学校" },
        },
      })
    },
  })
  assert.equal((await p.qr()).image, "https://mp.weixin.qq.com/x")
  assert.equal((await p.poll()).status, "logged-in")
  assert.equal(calls[2].opts.headers.Cookie, "sessionid=secret")
  assert(!JSON.stringify(p.profile).includes("secret"))
  assert(calls.every(x => x.url.startsWith(`${BASE}/`)))
  p.logout()
  assert.equal(p.cookie(), "")
})
test("dynamic QR restriction remains a server failure, never local success", async () => {
  const p = new Platform({
    fetcher: async () => response({ code: 50070, msg: "动态码" }),
  })
  p.profile = { id: "3" }
  await assert.rejects(p.enter("42"), e => e.code === 50070)
  assert.equal(p.lesson, null)
})
test("late login response cannot resurrect a logged-out session", async () => {
  let resolve
  const p = new Platform({
    fetcher: () => new Promise(r => (resolve = r)),
  })
  const pending = p.request("/api/v3/user/login")
  p.logout()
  resolve(response({ code: 0 }, { "set-cookie": "sessionid=stale" }))
  await assert.rejects(pending, /会话已切换/)
  assert.equal(p.cookie(), "")
})
test("classroom handshake, question event, close and leave lifecycle", async () => {
  class Socket extends EventEmitter {
    constructor() {
      super()
      this.readyState = 1
      this.sent = []
    }

    send(x) {
      this.sent.push(JSON.parse(x))
    }

    close() {
      this.readyState = 3
    }

    terminate() {
      this.readyState = 3
    }
  }
  let socket
  const p = new Platform({
    socketFactory: () => (socket = new Socket()),
    fetcher: async url =>
      url.endsWith("checkin")
        ? response(
            {
              code: 0,
              data: { lessonToken: "lesson-secret" },
            },
            { "set-auth": "bearer-secret" },
          )
        : response({
            code: 0,
            data: { presentationList: [] },
          }),
  })
  p.profile = { id: "3", name: "学生" }
  await p.enter("42")
  socket.emit("open")
  assert.equal(socket.sent[0].auth, "lesson-secret")
  socket.emit("message", Buffer.from(JSON.stringify({ op: "hello", status: true })))
  assert.equal(p.connection, "connected")
  p.handle({
    op: "unlockproblem",
    prob: 5,
    problemType: 1,
    body: "题干",
    options: [
      { key: "A", value: "选项" },
    ],
  })
  p.handle({ op: "closeproblem", prob: 5 })
  assert.equal(p.lesson.problems[0].closed, true)
  assert(!JSON.stringify(p.publicLesson()).includes("secret"))
  p.disconnect()
  assert.equal(socket.sent.at(-1).op, "leavelesson")
  assert.equal(p.connection, "offline")
})
test("answer is scoped to received problems and checks server acceptance", async () => {
  let calls = 0
  const p = new Platform({
    fetcher: async () => {
      calls++
      return response({ code: 50028, msg: "ALREADY_ANSWERED" })
    },
  })
  p.profile = { id: "3" }
  p.lesson = {
    id: "42",
    bearer: "private",
    problems: [
      {
        id: "5",
        type: 1,
        options: [
          { label: "A" },
        ],
        dt: Date.now(),
        closed: true,
      },
    ],
    events: [],
  }
  await assert.rejects(
    p.answer({
      problemId: "77",
      result: ["A"],
    }),
    /尚未发布/,
  )
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["A"],
    }),
    /收题/,
  )
  assert.equal(calls, 0)
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["A"],
      retry: true,
    }),
    e => e.code === 50028,
  )
  assert.equal(p.lesson.problems[0].submitted, true)
  assert.equal(calls, 1)
})
test("classroom single choice is sent as a one-element array in both official submit modes", async () => {
  const submissions = []
  const p = new Platform({
    fetcher: async (url, options) => {
      const result = JSON.parse(options.body)
      const retry = url.endsWith("/retry")
      const item = retry ? result.problems[0] : result
      submissions.push({ retry, item })
      return Array.isArray(item.result)
        ? response({ code: 0 })
        : response({})
    },
  })
  p.profile = { id: "3" }
  const problem = {
    id: "5",
    type: 1,
    options: [
      { label: "A" },
      { label: "B" },
    ],
    dt: 1700000000000,
  }
  p.lesson = {
    id: "42",
    bearer: "fixture",
    problems: [problem],
    events: [],
  }
  assert.deepEqual(
    await p.answer({
      problemId: "5",
      result: ["B"],
    }),
    {
      accepted: true,
      submittedAnswer: ["B"],
    },
  )
  p.lesson.problems = [
    {
      ...problem,
      id: "6",
      submitted: false,
      submittedAnswer: undefined,
      closed: true,
    },
  ]
  assert.deepEqual(await p.answer({ problemId: "6", result: "A", retry: true }), {
    accepted: true,
    submittedAnswer: ["A"],
  })
  assert.deepEqual(submissions, [
    {
      retry: false,
      item: {
        problemId: "5",
        dt: 1700000000,
        problemType: 1,
        result: ["B"],
      },
    },
    {
      retry: true,
      item: {
        problemId: "6",
        dt: 1700000000,
        problemType: 1,
        result: ["A"],
        retry_times: null,
      },
    },
  ])
  p.disconnect()
})
test("classroom submit requires an affirmative receipt and updates state on explicit closure", async () => {
  const replies = [
    Response.json({ code: null }),
    Response.json({ code: 0 }, { status: 500 }),
    Response.json({ code: 50026 }),
  ]
  const p = new Platform({
    fetcher: async () => replies.shift(),
  })
  p.profile = { id: "3" }
  const problem = {
    id: "5",
    type: 1,
    options: [
      { label: "A" },
    ],
    dt: 1700000000000,
  }
  p.lesson = {
    id: "42",
    bearer: "fixture",
    problems: [problem],
    events: [],
  }
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["A"],
    }),
    /缺少提交成功回执/,
  )
  assert.equal(problem.submitted, undefined)
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["A"],
    }),
    /HTTP 500/,
  )
  assert.equal(problem.submitted, undefined)
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["A"],
    }),
    error => error.code === 50026,
  )
  assert.equal(problem.closed, true)
  assert.equal(problem.submitted, undefined)
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["A"],
    }),
    /收题/,
  )
  assert.equal(replies.length, 0)
  p.disconnect()
})
test("malformed choice and cookie line injection are rejected before request", async () => {
  let calls = 0
  const p = new Platform({
    fetcher: async () => {
      calls++
      return response({ code: 0 })
    },
  })
  p.profile = { id: "3" }
  p.lesson = {
    id: "42",
    bearer: "x",
    problems: [
      {
        id: "5",
        type: 1,
        options: [
          { label: "A" },
        ],
        dt: Date.now(),
      },
    ],
  }
  await assert.rejects(
    p.answer({
      problemId: "5",
      result: ["Z"],
    }),
    /有效选项/,
  )
  await assert.rejects(p.importCookie("a=b\r\nx=y"), /格式/)
  assert.equal(calls, 0)
})
test("confirmed checkin cache is cleared when the account logs out", async () => {
  const p = new Platform({
    fetcher: async () =>
      response(
        {
          code: 0,
          data: { lessonToken: "t" },
        },
        { "set-auth": "b" },
      ),
  })
  p.profile = { id: "3" }
  await p.checkin("42")
  assert.equal(p.checkins.get("42").token, "t")
  p.logout()
  assert.equal(p.checkins.size, 0)
})
test("classroom identity propagates from the live list and can be resolved by a read-only fallback", async () => {
  const calls = []
  const p = new Platform({
    fetcher: async (url) => {
      calls.push(url)
      if (url.endsWith("on-lesson")) {
        return response({
          code: 0,
          data: {
            onLessonClassrooms: [
              { lessonId: 9, classroomId: 42 },
            ],
          },
        })
      }
      if (url.endsWith("checkin"))
        return response({ code: 0, data: {} })
      if (url.includes("basic-info")) {
        return response({
          code: 0,
          data: { classroomId: 43 },
        })
      }
      return response({
        code: 0,
        data: { presentationList: [] },
      })
    },
  })
  p.profile = { id: "7" }
  await p.lessons()
  assert.equal((await p.enter("9")).classroomId, "42")
  assert(!calls.some(url => url.includes("basic-info")))
  assert.equal((await p.enter("10")).classroomId, "43")
  assert(calls.some(url => url.endsWith("basic-info?lesson_id=10")))
  p.logout()
  assert.equal(p.lessonContexts.size, 0)
})

test("live course timing retains the official start and the first observation across scans", async () => {
  let scan = 0
  const p = new Platform({
    fetcher: async () =>
      response({
        code: 0,
        data: {
          onLessonClassrooms: [
            {
              lessonId: 9,
              ...(++scan === 1
                ? { startTime: 1793760000 }
                : {}),
            },
          ],
        },
      }),
  })
  p.profile = { id: "7" }
  const first = (await p.lessons())[0]
  const second = (await p.lessons())[0]
  assert.equal(first.startedAt, 1793760000000)
  assert.equal(second.startedAt, first.startedAt)
  assert.equal(second.firstSeenAt, first.firstSeenAt)
  p.logout()
  assert.equal(p.lessonContexts.size, 0)
})

test("the live room list distinguishes a server-reported join from a locally cached one", async () => {
  let joined = false
  const platform = new Platform({
    fetcher: async () =>
      response({
        code: 0,
        data: {
          onLessonClassrooms: [
            {
              lessonId: 9,
              isJoined: joined ? "1" : "0",
            },
          ],
        },
      }),
  })
  platform.profile = { id: "7" }
  platform.checkins = new Map([
    ["9", {}],
  ])
  const [cached] = await platform.lessons()
  assert.equal(cached.rawJoined, true)
  assert.equal(cached.serverJoined, false)
  joined = true
  const [reported] = await platform.lessons()
  assert.equal(reported.serverJoined, true)
})

test("school nodes isolate local account IDs and keep official user IDs and cookies on their own origin", async () => {
  const origin = "https://pro.yuketang.cn"
  const calls = []
  const platform = new Platform({
    origin,
    fetcher: async (url, options) => {
      calls.push({ url, headers: options.headers, redirect: options.redirect })
      return Response.json({
        code: 0,
        data: {
          user_profile: {
            id: 7,
            name: "同学",
            school: { name: "测试学校" },
          },
        },
      })
    },
  })
  const profile = await platform.importCookie("sessionid=fixture")
  assert.equal(profile.id, "pro.yuketang.cn:7")
  assert.equal(profile.userId, "7")
  assert.equal(profile.school, "测试学校")
  assert.equal(calls[0].url, `${origin}/v/course_meta/user_info`)
  assert.equal(calls[0].headers.Cookie, "sessionid=fixture")
  assert.equal(calls[0].redirect, "error")
  const policy = require("../public/ai-policy.js")
  const saved = policy.updatePolicy({}, profile.id, "42", "generate", "on")
  assert.equal(policy.resolvePolicy({ courseAIPolicies: saved }, profile.id, "42").generate, true)
  assert.equal(policy.resolvePolicy({ courseAIPolicies: saved }, "7", "42").generate, false)
})

test("school site input accepts official campus subdomains and rejects external credential destinations", () => {
  const { rainOrigin } = require("../lib/rain-node.cjs")
  assert.equal(rainOrigin("campus.yuketang.cn/web/"), "https://campus.yuketang.cn")
  for (const url of [
    "https://outside.invalid",
    "http://pro.yuketang.cn",
    "https://pro.yuketang.cn.outside.invalid",
    withCredentials("https://pro.yuketang.cn"),
    "https://pro.yuketang.cn:444",
  ])
    assert.throws(() => rainOrigin(url))
})

test("official course logs recover an active V3 room missing from the homepage list", async () => {
  const calls = []
  const platform = new Platform({
    fetcher: async (url, init) => {
      calls.push({ url, method: init.method })
      if (url.endsWith("on-lesson-upcoming-exam")) {
        return response({
          code: 0,
          data: { onLessonClassrooms: [] },
        })
      }
      if (url.includes("/courses/list")) {
        return response({
          code: 0,
          data: {
            list: [
              {
                classroom_id: 31,
                course: { name: "已加入的课程" },
              },
            ],
          },
        })
      }
      if (url.includes("/logs/learn/31?")) {
        return response({
          errcode: 0,
          data: {
            activities: [
              {
                type: 14,
                courseware_id: 81,
                title: "正在授课",
                is_finished: false,
                attend_status: 0,
              },
              {
                type: 14,
                courseware_id: 82,
                title: "已完成",
                is_finished: true,
                attend_status: 1,
              },
              {
                type: 6,
                courseware_id: 89,
                title: "课程公告",
                start_time: 1760000000,
                publish_time: 1750000000,
              },
              {
                type: 9,
                courseware_id: 90,
                title: "新<span>版</span>公告",
                content: { html: "请<b>及时</b>查看" },
              },
              { type: 9, courseware_id: 91, title: "课程通知" },
            ],
          },
        })
      }
      if (url.includes("/link/notice?classroom_id=31&notice_id=89&is_teacher=0")) {
        return response({
          errcode: 0,
          data: { content: "<p>公告正文</p>" },
        })
      }
      if (url.includes("/v/discussion/v2/topic/90/")) {
        return response({
          success: true,
          data: {
            data: {
              topic: {
                content: { text: "<p>新版正文</p>" },
              },
            },
          },
        })
      }
      if (url.includes("/v/discussion/v2/topic/91/")) {
        return response({
          success: false,
          error_code: 1,
          msg: "无权限",
          data: {},
        })
      }
      if (url.includes("/v/discussion/v2/announcements/")) {
        const params = new URL(url).searchParams
        assert.equal(params.get("cid"), "31")
        assert.equal(params.get("type"), "9")
        assert.equal(params.get("content"), "课程通知")
        return response({
          success: true,
          data: {
            results: [
              {
                id: 92,
                topic_name: "课程通知",
                content: { text: "同名公告" },
              },
              {
                id: 91,
                topic_name: "课程通知",
                content: { text: "<p>第一段</p><p>第二段</p>" },
              },
            ],
          },
        })
      }
      if (url.endsWith("/lesson/checkin"))
        return response({ code: 0, data: {} })
      return response({
        code: 0,
        data: { presentationList: [] },
      })
    },
  })
  platform.profile = { id: "7" }
  const list = await platform.lessons({ discover: true })
  assert.deepEqual(
    list.map(({ id, rawJoined, source }) => [id, rawJoined, source]),
    [
      ["81", false, "course-log"],
    ],
  )
  assert.deepEqual(
    platform.publicCourseNotices().map(item => item.title),
    ["课程公告", "新版公告", "课程通知"],
  )
  assert.equal(platform.publicCourseNotices()[0].at, 1750000000000)
  assert.equal(platform.publicCourseNotices()[1].description, "请及时查看")
  assert.equal(platform.publicCourseNotices()[1].descriptionFormat, 2)
  assert.equal((await platform.courseNoticeDetail("announcement:31:89")).description, "公告正文")
  assert.equal((await platform.courseNoticeDetail("announcement:31:90")).description, "新版正文")
  assert.equal(
    (await platform.courseNoticeDetail("announcement:31:91")).description,
    "第一段\n第二段",
  )
  await assert.rejects(
    platform.courseNoticeDetail("announcement:99:89"),
    error => error.code === 404,
  )
  assert.equal(calls.filter(call => call.url.includes("/v/discussion/")).length, 3)
  assert(calls.every(call => call.method === "GET"))
  await platform.enter("81")
  assert.equal(
    calls.filter(call => call.url.endsWith("/lesson/checkin") && call.method === "POST").length,
    1,
  )
  assert.equal(platform.publicLesson().classroomId, "31")
  platform.logout()
})

test("check-in only caches a confirmed receipt after the scanner-required response", async () => {
  const replies = [
    response({ code: 50070, msg: "需要当次二维码" }),
    response({ code: 50070, msg: "二维码已失效" }),
    response({ code: null }),
    Response.json({ code: 0 }, { status: 500 }),
    response({
      code: "0",
      data: { lessonToken: "confirmed" },
    }),
  ]
  let calls = 0
  let saves = 0
  const p = new Platform({
    fetcher: async (_url, options) => {
      assert.deepEqual(JSON.parse(options.body), { source: 91, lessonId: "42", joinIfNotIn: true })
      return replies[calls++]
    },
  })
  p.profile = { id: "3" }
  p.on("session", () => saves++)
  for (const error of [
    e => e.code === 50070,
    e => e.code === 50070,
    /缺少签到成功回执/,
    /HTTP 500|服务器/,
  ]) {
    await assert.rejects(p.checkin("42"), error)
    assert.equal(p.checkins?.has("42") ?? false, false)
    assert.equal(saves, 0)
  }
  assert.equal((await p.checkin("42")).token, "confirmed")
  assert.equal((await p.checkin("42")).token, "confirmed")
  assert.equal(calls, 5)
  assert.equal(saves, 1)
})
