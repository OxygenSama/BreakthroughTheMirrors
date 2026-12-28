const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")

test("combined cookie headers without getSetCookie retain the login session", async () => {
  const p = new Platform({
    fetcher: async url =>
      url.endsWith("/login")
        ? {
            status: 200,
            headers: {
              get: name =>
                name === "set-cookie"
                  ? "csrftoken=csrf; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/, sessionid=fixture; HttpOnly; Path=/"
                  : null,
            },
            json: async () => ({
              code: 0,
              data: { user_id: 7 },
            }),
          }
        : Response.json({
            data: {
              user_profile: { id: 7, name: "测试" },
            },
          }),
  })
  p.qrToken = "qr"
  await p.poll()
  assert.equal(p.cookies.get("sessionid"), "fixture")
  assert.equal(p.cookies.get("csrftoken"), "csrf")
})
test("CSRF and language cookies cannot authenticate a QR fallback identity", async () => {
  const p = new Platform({
    fetcher: async () =>
      Response.json({ url: "/v/login", op: "redirect", msg: "页面正在跳转，请稍候..." }),
  })
  p.cookies.set("csrftoken", "fixture")
  p.profile = { id: "7" }
  await assert.rejects(p.loadProfile({ user_id: 7, name: "旧账号" }), e => e.code === 401)
  assert.equal(p.profile, null)
})
for (const message of ["Unauthenticated.", "unauthentiated", "Unauthorized"]) {
  test(`expired sign-in returns an actionable login error: ${message}`, async () => {
    const calls = []
    const p = new Platform({
      fetcher: async (url) => {
        calls.push(url)
        return url.includes("user_info")
          ? Response.json({ url: "/v/login", op: "redirect", msg: "页面正在跳转，请稍候..." })
          : Response.json({ code: 50000, msg: message })
      },
    })
    p.profile = { id: "7", userId: "7" }
    p.cookies.set("sessionid", "expired")
    p.checkins = new Map([
      [
        "40",
        { token: "old" },
      ],
    ])
    await assert.rejects(p.checkin("42"), e => e.code === 401 && e.message.includes("重新扫码"))
    assert.equal(p.profile, null)
    assert.equal(p.checkins.size, 0)
    assert.equal(calls.filter(x => x.endsWith("checkin")).length, 1)
  })
}
test("a rejected app check-in preserves an independently valid web login and never retries the write", async () => {
  let writes = 0
  const p = new Platform({
    fetcher: async url =>
      url.includes("user_info")
        ? Response.json({
            data: {
              user_profile: { id: 7, name: "测试" },
            },
          })
        : (writes++, Response.json({ code: 50000, msg: "Unauthenticated." })),
  })
  p.profile = { id: "7" }
  p.cookies.set("sessionid", "fixture")
  await assert.rejects(p.checkin("42"), e => e.code === 403)
  assert.equal(p.profile.id, "7")
  assert.equal(writes, 1)
})
test("all nodes keep an official numeric user ID for the check-in header", async () => {
  let uid
  const p = new Platform({
    origin: "https://www.yuketang.cn",
    fetcher: async (url, options) =>
      url.endsWith("checkin")
        ? ((uid = options.headers["x-uid"]),
          Response.json({
            code: 0,
            data: { lessonToken: "fixture" },
          }))
        : Response.json({
            data: {
              user_profile: { id: 7, name: "测试" },
            },
          }),
  })
  await p.importCookie("sessionid=fixture")
  await p.checkin("42")
  assert.equal(uid, "7")
  assert.equal(p.profile.userId, "7")
})
