const assert = require("node:assert/strict")
const test = require("node:test")
const { createAccountAvatar } = require("../lib/account-avatar.cjs")
const { resolveAvatar } = require("../lib/chat-images.cjs")
const { Platform } = require("../lib/platform.cjs")

function fixture(header) {
  const p = new Platform({
    fetcher: async () =>
      Response.json(
        {
          data: {
            user_profile: { id: 7, name: "测试" },
          },
        },
        {
          headers: header
            ? { "set-cookie": header }
            : {},
        },
      ),
  })
  p.cookies.set("sessionid", "old")
  p.profile = { id: "7" }
  return p
}
test("maintenance accepts a server-issued replacement session and emits it for encrypted persistence", async () => {
  const p = fixture("sessionid=new; Max-Age=600; HttpOnly; Secure")
  const saved = []
  p.on("session", () => saved.push(p.cookie()))
  const result = await p.checkSession()
  assert.equal(result.credentialsUpdated, true)
  assert(result.expiresAt > Date.now())
  assert.equal(p.cookies.get("sessionid"), "new")
  assert(saved.some(value => value.includes("sessionid=new")))
  assert(!JSON.stringify(result).includes("sessionid"))
})
test("extending the same cookie reports the server update without inventing a new token", async () => {
  const p = fixture("sessionid=old; Max-Age=600; HttpOnly")
  assert.equal((await p.checkSession()).credentialsUpdated, true)
  assert.equal(p.cookies.get("sessionid"), "old")
})
test("ordinary verification is not reported as a renewal without a session cookie response", async () => {
  const p = fixture("csrftoken=csrf; Path=/")
  const result = await p.checkSession()
  assert.equal(result.checked, true)
  assert.equal(result.credentialsUpdated, false)
  assert.equal(result.expiresAt, null)
})
test("profile refresh picks up a new avatar when only the alternate avatar field is filled", async () => {
  let avatar = "http://profile.example.invalid/old.png"
  const p = new Platform({
    fetcher: async () =>
      Response.json({
        data: {
          user_profile: {
            id: 7,
            name: "测试",
            avatar: "",
            avatar_96: avatar,
          },
        },
      }),
  })
  p.cookies.set("sessionid", "fixture")
  assert.equal((await p.checkSession()).profile.avatar, "https://profile.example.invalid/old.png")
  avatar = "https://profile.example.invalid/new.png"
  assert.equal((await p.checkSession()).profile.avatar, avatar)
  assert.equal(p.profile.avatar, avatar)
})
test("concurrent maintenance calls share one network read and expired sessions never report success", async () => {
  let reads = 0
  let release
  const p = new Platform({
    fetcher: () => {
      reads++
      return new Promise(resolve => (release = resolve))
    },
  })
  p.cookies.set("sessionid", "expired")
  p.profile = { id: "7" }
  const a = p.checkSession()
  const b = p.checkSession()
  assert.equal(reads, 1)
  release(Response.json({ op: "redirect", url: "/login" }))
  const results = await Promise.allSettled([a, b])
  assert(results.every(r => r.status === "rejected" && r.reason.code === 401))
  assert.equal(p.profile, null)
})

test("avatar cache survives restart and keeps the last good picture through failed and unchanged checks", async () => {
  const persisted = new Map()
  let picture = "original"
  let writes = 0
  let downloads = 0
  const open = () =>
    createAccountAvatar({
      load: id => persisted.get(id),
      save: (id, data) => {
        writes++
        persisted.set(id, data)
      },
      async download() {
        downloads++
        if (!picture)
          throw new Error("fixture unavailable")
        return picture
      },
      prepare: data => (data === "invalid"
        ? null
        : data),
    })
  const profile = { id: "7", avatar: "https://example.org/avatar" }
  const current = () => true
  assert.equal(await open().refresh(profile, current), "original")
  const reopened = open()
  assert.equal(reopened.cached("7"), "original")
  assert.equal(reopened.cached("pro.yuketang.cn:7"), null)
  assert.equal(downloads, 1)
  assert.equal(await reopened.refresh(profile, current), "original")
  assert.equal(writes, 1)
  for (const failed of [null, "invalid"]) {
    picture = failed
    assert.equal(await reopened.refresh(profile, current), "original")
  }
  assert.equal(await reopened.refresh({ ...profile, avatar: "" }, current), "original")
  assert.equal(writes, 1)
  picture = "updated"
  assert.equal(await reopened.refresh(profile, current), "updated")
  assert.equal(writes, 2)
  assert.equal(open().cached("7"), "updated")
})

test("avatar refresh ignores a late image from a previous account", async (t) => {
  const { createServer } = require("../server.cjs")
  const platform = new Platform()
  const old = { id: "7", avatar: "https://example.org/old" }
  let deliver
  let started
  let writes = 0
  const loading = new Promise((resolve) => {
    started = resolve
  })
  const accountAvatar = createAccountAvatar({
    async download() {
      started()
      return new Promise((resolve) => {
        deliver = resolve
      })
    },
    load: id => (id === "7"
      ? "previous"
      : null),
    save: () => {
      writes++
    },
  })
  platform.profile = old
  const app = createServer({ port: 0, platform, accountAvatar })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const boot = await (await fetch(`${origin}/api/bootstrap`)).json()
  const read = async (query = "") =>
    (
      await fetch(`${origin}/api/account/avatar${query}`, {
        headers: { "X-Local-Token": boot.token },
      })
    ).json()
  assert.deepEqual(await read(), { data: "previous" })
  const pending = read("?refresh=1")
  await loading
  platform.profile = { id: "8", avatar: "https://example.org/new" }
  deliver("late")
  assert.deepEqual(await pending, { data: null })
  assert.deepEqual(await read(), { data: null })
  assert.equal(accountAvatar.cached("7"), "previous")
  assert.equal(writes, 0)
})

test("Rain Classroom CDN avatars use the app network without credentials or redirects", async () => {
  const url = "https://qn-sx.yuketang.cn/avatar.png"
  const source = Buffer.from("fixture image")
  const data = await resolveAvatar(url, async (actual, options) => {
    assert.equal(actual, url)
    assert.equal(options.credentials, "omit")
    assert.equal(options.redirect, "error")
    return new Response(source, {
      headers: { "Content-Type": "image/png" },
    })
  })
  assert.equal(data, `data:image/png;base64,${source.toString("base64")}`)
  await assert.rejects(
    resolveAvatar(
      url,
      async () =>
        new Response(Buffer.alloc(512 * 1024 + 1), {
          headers: { "Content-Type": "image/png" },
        }),
    ),
    /超过大小限制/,
  )
  await assert.rejects(
    resolveAvatar(url, async () => Response.redirect("https://example.org/photo.png")),
    /头像图片不可用/,
  )
  let calls = 0
  await assert.rejects(
    resolveAvatar("https://127.0.0.1/avatar.png", async () => {
      calls++
    }),
    /私有网络/,
  )
  assert.equal(calls, 0)
})
