const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { createLogger } = require("../lib/logger.cjs")

test("plain JSONL stays in the program root and preserves readable diagnostics without credentials or payloads", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-log-"))
  const log = createLogger({
    rootDir,
    version: "1.0.0",
    now: () => new Date("2026-11-02T04:05:06Z"),
  })
  const secret = `sk-${"x".repeat(24)}`
  const cookie = "sessionid=private-cookie"
  log.write("app.start", { mode: "installed", cookie })
  log.write("api.complete", {
    route: "/api/login/cookie",
    method: "POST",
    status: 400,
    duration_ms: 19,
    body: { cookie },
    key: secret,
    account: "private-account",
  })
  const error = new TypeError(`${secret} ${cookie}`)
  error.stack = `TypeError: ${secret}\n at load (/fixtures/PrivateName/app/platform.cjs:44:12)`
  log.error(error, { source: "server" })
  log.write("notice.accept", { notice_version: 3 })
  assert.equal(log.directory, path.join(rootDir, "log"))
  const raw = fs.readFileSync(path.join(log.directory, "2026-11-02.jsonl"), "utf8")
  for (const forbidden of [
    secret,
    cookie,
    "private-account",
    "PrivateName",
    "\"body\"",
    "\"key\"",
  ])
    assert(!raw.includes(forbidden))
  const records = raw.trim().split("\n").map(JSON.parse)
  assert.equal(records.length, 4)
  assert.deepEqual(records[2].frames, ["platform.cjs:44:12"])
  assert.equal(records[3].version, "1.0.0")
  assert.equal(records[3].notice_version, 3)
})
test("unknown URLs, events, and error names cannot inject arbitrary text into logs", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-log-"))
  const log = createLogger({ rootDir, version: "0.0.29" })
  assert.equal(log.write("secret-event", { cookie: "private" }), false)
  log.write("api.complete", {
    route: "/api/login/cookie?cookie=private",
    method: "POST",
    status: 400,
  })
  log.error({ name: "private", stack: "private" })
  const raw = fs
    .readdirSync(log.directory)
    .map(file => fs.readFileSync(path.join(log.directory, file), "utf8"))
    .join("")
  assert(!raw.includes("private"))
  assert(raw.includes("unknown"))
})

test("local API logging records the outcome while excluding login input and returned identity", async (t) => {
  const { Platform } = require("../lib/platform.cjs")
  const { createServer } = require("../server.cjs")
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-log-api-"))
  const log = createLogger({ rootDir, version: "0.0.29" })
  const platform = new Platform({
    fetcher: async (url) => {
      if (url.endsWith("/login/pre-info")) {
        return Response.json({
          code: 0,
          data: { token: "private-login-token" },
        })
      }
      if (url.endsWith("/login")) {
        return Response.json(
          { code: 0, data: {} },
          {
            headers: { "Set-Cookie": "sessionid=sample-cookie; Path=/" },
          },
        )
      }
      if (url.endsWith("/on-lesson")) {
        return Response.json({
          code: 0,
          data: {
            onLessonClassrooms: [
              { lessonId: 9, name: "private-class-name", joined: "0" },
              { lessonId: 10, name: "private-class-name", isJoined: true },
            ],
          },
        })
      }
      return Response.json({
        data: {
          user_profile: { id: "private-user-id", name: "private-name" },
        },
      })
    },
  })
  const app = createServer({ port: 0, platform, log })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  const boot = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const post = route =>
    fetch(`${origin}/api${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Local-Token": boot.token },
      body: "{}",
    })
  const qr = await post("/login/qr")
  assert.equal(qr.status, 200)
  await qr.json()
  const response = await post("/login/poll")
  assert.equal(response.status, 200)
  await response.json()
  const listing = await fetch(`${origin}/api/lessons`, {
    headers: { "X-Local-Token": boot.token },
  })
  assert.equal(listing.status, 200)
  await listing.json()
  const raw = fs
    .readdirSync(log.directory)
    .map(file => fs.readFileSync(path.join(log.directory, file), "utf8"))
    .join("")
  for (const value of [
    "private-user-id",
    "private-name",
    "private-class-name",
    "sample-cookie",
    "private-login-token",
    boot.token,
  ])
    assert(!raw.includes(value))
  const records = raw.trim().split("\n").map(JSON.parse)
  assert(records.some(record => record.route === "/api/login/poll" && record.status === 200))
  const lessonLog = records.find(record => record.route === "/api/lessons")
  assert.equal(lessonLog.live_count, 2)
  assert.equal(lessonLog.joined_count, 1)
})
