const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")
const { createServer } = require("../server.cjs")

const identity = "/v/course_meta/user_info"
function user(id = 7, headers = {}) {
  return Response.json(
    {
      data: {
        user_profile: { id, name: "同学" },
      },
    },
    { headers },
  )
}
const expired = () => new Response("Expired", { status: 401 })
const savedSession = {
  profile: { id: "7" },
  cookie: "sessionid=first",
}
function fixture(fetcher) {
  const p = new Platform({
    requestGate: createRequestGate({ intervalMs: 0 }),
    fetcher,
  })
  p.profile = { id: "7" }
  p.cookies.set("sessionid", "first")
  return p
}
async function serve(t, p, options = {}) {
  const saved = []
  const app = createServer({
    port: 0,
    platform: p,
    onSession: s => saved.push(structuredClone(s)),
    ...options,
  })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const { token } = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const post = (route, data = { owner: "7" }) =>
    fetch(`${origin}/api/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Local-Token": token },
      body: JSON.stringify(data),
    })
  return { post, saved, app }
}

for (const method of ["GET", "POST"]) {
  test(`${method} identity rejection verifies one embedded replacement and never repeats the original action`, async (t) => {
    const requests = []
    const frames = []
    let reads = 0
    const p = fixture(async (url, { headers, method }) => {
      const path = new URL(url).pathname
      requests.push([path, method])
      if (path === identity) {
        return headers.Cookie === "sessionid=second"
          ? user()
          : expired()
      }
      return Response.json({ errcode: 401 })
    })
    p.lesson = {
      id: "3",
      owner: "7",
      slides: [],
      presentations: [],
      problems: [],
      events: [],
    }
    p.checkins = new Map([
      [
        "3",
        { owner: "7", id: "3" },
      ],
    ])
    p.lessonContexts.set("3", { classroomId: "4" })
    p.on("state", () => frames.push({ signedIn: !!p.profile, inRoom: !!p.lesson }))
    const { saved } = await serve(t, p, {
      getOfficialCookie: async () => {
        reads++
        return "sessionid=second"
      },
    })
    const action
      = method === "GET"
        ? p.lessons({ discover: true })
        : p.request("/example", {
            method,
            data: { ok: true },
          })
    await assert.rejects(action, e => e.code === 409 && e.message.includes("核对"))
    assert.deepEqual(requests, [
      [
        method === "GET"
          ? "/api/v3/classroom/on-lesson-upcoming-exam"
          : "/example",
        method,
      ],
      [identity, "GET"],
      [identity, "GET"],
    ])
    assert.equal(reads, 1)
    assert.deepEqual(
      saved.map(s => s.cookie),
      ["sessionid=second"],
    )
    assert.equal(p.profile.id, "7")
    assert.equal(p.lesson, null)
    assert.equal(p.checkins.size, 0)
    assert.equal(p.lessonContexts.size, 0)
    assert.equal(
      frames.some(frame => !frame.signedIn && frame.inRoom),
      false,
    )
    assert.doesNotThrow(() =>
      p.requestGate.assert({
        scope: p.requestScope(),
      }),
    )
  })
}

for (const startup of [true, false]) {
  test(`${startup ? "startup" : "maintenance"} rejects another account before accepting any rotated cookies`, async (t) => {
    const p = fixture(async () => user(8, { "Set-Cookie": "sessionid=foreign; Path=/" }))
    if (startup)
      p.profile = null
    const { post, saved, app } = await serve(t, p, startup
      ? { savedSession }
      : {})
    if (!startup)
      assert.equal((await post("session/check")).status, 401)
    assert.equal(p.profile, null)
    assert.equal(p.cookie(), "sessionid=first")
    assert.equal(app.state().sessionRestore.pending, false)
    assert.equal(saved.length, 0)
  })
}

test("the same numeric ID on another node cannot restore the previous account", async (t) => {
  const p = fixture(async () => user())
  p.profile = null
  const { saved } = await serve(t, p, {
    savedSession: { ...savedSession, origin: "https://www.yuketang.cn" },
    getOfficialCookie: async () => "sessionid=second",
  })
  assert.equal(p.profile, null)
  assert.equal(p.cookie(), "sessionid=first")
  assert.deepEqual(saved, [])
})

for (const [label, responder] of [
  [
    "HTTP 503 with a stale code",
    () =>
      Response.json(
        { code: 401 },
        {
          status: 503,
          headers: { "Set-Cookie": "sessionid=foreign" },
        },
      ),
  ],
  [
    "HTTP 502 containing a cached profile",
    () =>
      Response.json(
        {
          data: {
            user_profile: { id: 8 },
          },
        },
        { status: 502 },
      ),
  ],
  [
    "service error in a successful HTTP response",
    () =>
      Response.json(
        { errcode: 503 },
        {
          headers: { "Set-Cookie": "sessionid=foreign" },
        },
      ),
  ],
  [
    "network outage",
    async () => {
      throw new Error("offline")
    },
  ],
]) {
  test(`identity maintenance keeps the active account during ${label}`, async (t) => {
    const p = fixture(responder)
    let reads = 0
    const { post, saved } = await serve(t, p, {
      getOfficialCookie: async () => {
        reads++
        return "sessionid=second"
      },
    })
    const response = await post("session/check")
    assert.equal(response.ok, false)
    assert.notEqual((await response.json()).code, 401)
    assert.equal(p.profile.id, "7")
    assert.equal(p.cookie(), "sessionid=first")
    assert.equal(reads, 0)
    assert.equal(saved.length, 0)
  })
}

test("concurrent identity checks share one verification and one replacement probe", async (t) => {
  let reads = 0
  let calls = 0
  const p = fixture(async (_url, { headers }) => {
    calls++
    return headers.Cookie === "sessionid=second"
      ? user()
      : expired()
  })
  const { saved } = await serve(t, p, {
    getOfficialCookie: async () => {
      reads++
      return "sessionid=second"
    },
  })
  const results = await Promise.all(Array.from({ length: 20 }, () => p.checkSession()))
  assert(results.every(r => r.recoveredFromOfficial && r.profile === p.profile))
  assert.deepEqual({ reads, calls, saves: saved.length }, { reads: 1, calls: 2, saves: 1 })
  assert.equal(p.sessionCheck, null)
})

for (const phase of ["local read", "remote verification"]) {
  test(`logout takes precedence over a pending ${phase}`, { timeout: 10000 }, async (t) => {
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    let attempts = 0
    const pause = async () => {
      entered.resolve()
      await resume.promise
    }
    const p = fixture(async (_url, { headers }) => {
      if (headers.Cookie === "sessionid=first")
        return expired()
      attempts++
      if (phase === "remote verification")
        await pause()
      return user()
    })
    const { app, post, saved } = await serve(t, p, {
      getOfficialCookie: async () => {
        if (phase === "local read")
          await pause()
        return "sessionid=second"
      },
    })
    const check = post("session/check")
    try {
      await entered.promise
      assert.equal(app.canRestart(), false)
      const snapshot = app.state()
      assert.equal(snapshot.profile, null)
      assert.equal(snapshot.sessionRestore.checkingOwner, "7")
      assert.equal((await post("logout")).status, 200)
    }
    finally {
      resume.resolve()
    }
    assert.equal((await check).ok, false)
    assert.equal((await post("session/check", {})).status, 401)
    assert.equal(attempts, phase === "local read"
      ? 0
      : 1)
    assert.equal(p.profile, null)
    assert.equal(p.cookie(), "")
    assert.deepEqual(saved, [null])
    assert.equal(app.state().sessionRestore.checkingOwner, undefined)
  })
}

test("a rejected replacement always publishes the final signed-out state", async (t) => {
  const p = fixture(async (_url, { headers }) =>
    headers.Cookie === "sessionid=first"
      ? expired()
      : user(8),
  )
  const { app, post, saved } = await serve(t, p, {
    getOfficialCookie: async () => "sessionid=second",
  })
  const events = []
  p.on("state", () => events.push(app.state().sessionRestore.checkingOwner))
  assert.equal((await post("session/check")).status, 401)
  assert.deepEqual(events, ["7", undefined])
  assert.equal(p.profile, null)
  assert.equal(p.cookie(), "sessionid=first")
  assert.deepEqual(saved, [])
})

test("stale account actions cannot check or end the current login", async (t) => {
  let reads = 0
  const p = fixture(async () => {
    reads++
    return user()
  })
  const { post } = await serve(t, p)
  for (const path of ["session/check", "logout"])
    assert.equal((await post(path, { owner: "8" })).status, 409)
  await assert.rejects(p.checkSession("8"), e => e.code === 409)
  assert.equal(reads, 0)
  assert.equal(p.profile.id, "7")
})

test(
  "a body finishing after logout cannot write old cookies into the new login",
  { timeout: 10000 },
  async () => {
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const p = fixture(async () => ({
      status: 200,
      ok: true,
      headers: new Headers({ "Set-Cookie": "sessionid=stale" }),
      json: async () => {
        entered.resolve()
        await resume.promise
        return { code: 0 }
      },
    }))
    const read = p.request("/example")
    await entered.promise
    p.logout()
    p.profile = { id: "8" }
    p.cookies.set("sessionid", "another")
    resume.resolve()
    await assert.rejects(read, e => e.code === 409)
    assert.equal(p.cookie(), "sessionid=another")
    assert.equal(p.profile.id, "8")
  },
)

test(
  "late embedded verification during startup does not revive an ended session",
  { timeout: 10000 },
  async (t) => {
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const p = fixture(async (_url, { headers }) => {
      if (headers.Cookie === "sessionid=first")
        return expired()
      entered.resolve()
      await resume.promise
      return user()
    })
    p.profile = null
    const opening = serve(t, p, {
      savedSession,
      getOfficialCookie: async () => "sessionid=second",
    })
    await entered.promise
    p.logout()
    resume.resolve()
    const { saved, app } = await opening
    assert.equal(app.state().sessionRestore.pending, false)
    assert.equal(app.state().profile, null)
    assert.equal(p.cookie(), "")
    assert.deepEqual(saved, [])
  },
)

for (const mode of [
  "different account",
  "no new session",
  "cancel during verification",
  "success",
]) {
  test(`fresh QR login — ${mode}`, { timeout: 10000 }, async (t) => {
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const cookies = []
    const p = fixture(async (url, { headers }) => {
      if (url.endsWith("pre-info")) {
        return Response.json({
          code: 0,
          data: { token: "sample" },
        })
      }
      if (url.endsWith("/login")) {
        cookies.push(headers.Cookie)
        const headersOut = mode === "no new session"
          ? {}
          : { "Set-Cookie": "sessionid=second" }
        return Response.json(
          {
            code: 0,
            data: { user_id: 7 },
          },
          { headers: headersOut },
        )
      }
      if (mode === "cancel during verification") {
        entered.resolve()
        await resume.promise
      }
      return user(mode === "different account"
        ? 8
        : 7)
    })
    p.profile = null
    const { post, saved } = await serve(t, p)
    assert.equal((await post("login/qr", {})).status, 200)
    const pending = post("login/poll", {})
    if (mode === "cancel during verification") {
      try {
        await entered.promise
        assert.equal((await post("login/cancel", {})).status, 200)
      }
      finally {
        resume.resolve()
      }
    }
    const response = await pending
    assert.deepEqual(cookies, [undefined])
    if (mode === "success") {
      assert.equal(response.status, 200)
      assert.equal((await response.json()).status, "logged-in")
      assert.equal((await post("login/cancel", {})).status, 200)
      assert.equal(p.profile.id, "7")
      assert.deepEqual(
        saved.map(s => s.cookie),
        ["sessionid=second"],
      )
    }
    else {
      assert.equal(response.ok, false)
      assert.equal(p.profile, null)
      assert.deepEqual(saved, [])
    }
  })
}

test("a blocked sign-out keeps the owner available for retry without exposing local paths", async (t) => {
  const p = fixture(async () => assert.fail("no upstream call expected"))
  let locked = true
  let clears = 0
  let stored = true
  const { app, post } = await serve(t, p, {
    onSession(value) {
      if (value === null && locked)
        throw new Error("EACCES private-file-location")
      stored = !!value
    },
    async clearOfficialSession() {
      clears++
      if (!locked)
        throw new Error("private-browser-location")
    },
  })
  const blocked = await post("logout")
  assert.equal(blocked.ok, false)
  const { error } = await blocked.json()
  assert.match(error, /重新退出/)
  assert.doesNotMatch(error, /private-file-location/)
  assert.equal(app.state().profile.id, "7")
  assert.equal(stored, true)
  assert.equal(clears, 1)
  locked = false
  const retry = await post("logout")
  assert.equal(retry.ok, true)
  const { warning } = await retry.json()
  assert.match(warning, /官方页面/)
  assert.doesNotMatch(warning, /private-browser-location/)
  assert.equal(clears, 2)
  assert.equal(stored, false)
  assert.equal(app.state().profile, null)
  assert.equal((await post("session/check")).status, 401)
})

test("a local session write failure does not undo a confirmed check-in or stop the next save", async (t) => {
  let count = 0
  const p = fixture(async (url) => {
    if (url.endsWith(identity))
      return user()
    count++
    return Response.json({
      code: 0,
      data: { lessonToken: "example" },
    })
  })
  let locked = true
  const saved = []
  const { app, post } = await serve(t, p, {
    onSession(value) {
      if (locked)
        throw new Error("EACCES private-file-location")
      saved.push(value)
    },
  })
  const record = () => post("checkin", { id: "42", owner: "7" }).then(res => res.json())
  assert.deepEqual(await record(), { accepted: true })
  assert.equal(app.state().sessionRestore.saveFailed, true)
  assert.equal(app.flushPendingSaves(), false)
  assert.equal(app.canRestart(), false)
  assert.deepEqual(await record(), { accepted: true })
  assert.equal(count, 1)
  locked = false
  assert.equal(app.flushPendingSaves(), true)
  assert.ok(!app.state().sessionRestore.saveFailed)
  assert.equal(count, 1)
  assert.equal((await post("session/check")).status, 200)
  assert.ok(!app.state().sessionRestore.saveFailed)
  assert.equal(saved.at(-1).checkins[0].id, "42")
  locked = true
})

test("read-only frames skip credential persistence while rotations and check-in changes are saved", async (t) => {
  const p = fixture(async (url) => {
    if (url.endsWith(identity))
      return user()
    if (url.endsWith("/rotate")) {
      return Response.json(
        { code: 0 },
        {
          headers: { "Set-Cookie": "sessionid=rotated" },
        },
      )
    }
    return Response.json({
      code: 0,
      data: { lessonToken: "example" },
    })
  })
  const { post, saved } = await serve(t, p)
  assert.equal((await post("session/check")).status, 200)
  assert.equal(saved.length, 1)
  for (let i = 0; i < 1000; i++) p.emit("state")
  await p.request("/unchanged")
  assert.equal(saved.length, 1)
  await p.request("/rotate")
  await p.request("/rotate")
  assert.equal(saved.length, 2)
  assert.equal(saved.at(-1).cookie, "sessionid=rotated")
  await p.checkin("42")
  assert.equal(saved.at(-1).checkins.length, 1)
  p.lesson = { id: "42", events: [] }
  p.handle({ op: "hello", status: false })
  assert.equal(saved.at(-1).checkins.length, 0)
  assert.equal(saved.length, 4)
})
