const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const fs = require("node:fs")
const test = require("node:test")
const vm = require("node:vm")

const BASE = "https://changjiang.yuketang.cn"
const EXAM = "https://examination.xuetangx.com"
function fixture({ getExamSession, beforeSet, beforeClear, beforeGet } = {}) {
  const cookies = new Map()
  const clears = []
  const writes = []
  const observed = []
  const state = { cookie: "sessionid=first; csrftoken=old", origin: BASE }
  const storage = {
    async clearStorageData(options) {
      clears.push(options)
      await beforeClear?.(options)
      cookies.clear()
    },
    cookies: {
      async set(c) {
        writes.push(c.name)
        await beforeSet?.(c)
        cookies.set(`${c.url}:${c.name}`, c.value)
      },
      async remove(url, name) {
        cookies.delete(`${url}:${name}`)
      },
      async get({ url }) {
        await beforeGet?.()
        const prefix = `${new URL(url).origin}:`
        return [...cookies]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({
            name: key.slice(prefix.length),
            value,
          }))
      },
    },
  }
  class View {
    constructor() {
      const contents = (state.contents = this.webContents = new EventEmitter())
      contents.setWindowOpenHandler = fn => (contents.open = fn)
      contents.loadURL = async (url) => {
        contents.url = url
      }
      contents.insertCSS = async () => {}
      contents.close = () => {}
    }

    setBorderRadius() {}
    setBounds() {}
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(require.resolve("../electron/official.cjs"), "utf8"), {
    module,
    require: name =>
      name === "./text-menu.cjs"
        ? {
            attachTextMenu() {},
          }
        : name === "electron"
          ? {
              WebContentsView: View,
              session: {
                fromPartition: () => storage,
              },
            }
          : name.endsWith("ui-motion.js")
            ? {
                courseOffset: () => 0,
              }
            : name.endsWith("rain-node.cjs")
              ? require("../lib/rain-node.cjs")
              : require("node:module").createRequire(require.resolve("../electron/official.cjs"))(
                  name,
                ),
    setTimeout,
    clearTimeout,
    URL,
    Date,
  })
  const api = module.exports.officialCourses(
    {
      getContentSize: () => [1200, 800],
      contentView: {
        addChildView() {},
        removeChildView() {},
      },
    },
    () => state.cookie,
    url => observed.push(url),
    getExamSession,
    () => state.origin,
  )
  return {
    api,
    readCookie: module.exports.readOfficialCookie,
    state,
    cookies,
    clears,
    writes,
    observed,
  }
}
test("official view allows exam navigation, retains exam cookies on rotation, and clears on logout", async () => {
  const { api, cookies, clears, state } = fixture()
  await api.open({
    id: "42",
    bounds: {
      x: 80,
      y: 100,
      width: 900,
      height: 600,
    },
  })
  const { contents } = state
  let prevented = false
  contents.emit(
    "will-navigate",
    {
      preventDefault() {
        prevented = true
      },
    },
    "https://examination.xuetangx.com/login?crypt=synthetic",
  )
  assert(!prevented)
  contents.emit(
    "will-navigate",
    {
      preventDefault() {
        prevented = true
      },
    },
    "https://outside.invalid/",
  )
  assert(prevented)
  assert.equal(contents.open({ url: "https://examination.xuetangx.com/start/123" }).action, "deny")
  assert.equal(contents.url, "https://examination.xuetangx.com/start/123")
  cookies.set("https://examination.xuetangx.com:exam_session", "synthetic")
  state.cookie = "sessionid=rotated"
  await api.open({ id: "42" })
  assert.equal(clears.length, 1)
  assert.equal(cookies.get("https://examination.xuetangx.com:exam_session"), "synthetic")
  assert.equal(cookies.get(`${BASE}:sessionid`), "rotated")
  assert(!cookies.has(`${BASE}:csrftoken`))
  prevented = false
  contents.emit(
    "will-redirect",
    {
      preventDefault() {
        prevented = true
      },
    },
    "https://outside.invalid/",
    false,
    true,
  )
  assert(prevented)
  const origin = (state.origin = "https://pro.yuketang.cn")
  state.cookie = "sessionid=second-node"
  await api.open({ id: "42" })
  assert.notEqual(state.contents, contents)
  assert.equal(state.contents.url, `${origin}/v2/web/studentLog/42`)
  assert.equal(cookies.get(`${origin}:sessionid`), "second-node")
  assert(!cookies.has(`${BASE}:sessionid`))
  assert(!cookies.has("https://examination.xuetangx.com:exam_session"))
  await api.clear()
  assert.equal(cookies.size, 0)
})

for (const blocked of ["sessionid", "exam_session"]) {
  test(`logout waits for an in-flight ${blocked} write, cancels the rest and precedes the next login`, async () => {
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const { api, state, cookies, clears, writes } = fixture({
      beforeSet(c) {
        if (c.name === blocked && c.value === "first") {
          entered.resolve()
          return resume.promise
        }
      },
      getExamSession: () => ({
        origin: EXAM,
        examId: "11",
        cookies: [
          ["exam_session", "first"],
          ["old_exam_token", "old"],
        ],
      }),
    })
    const old = api.open({
      id: "42",
      activity: { kind: "classroom-exam", examId: "11" },
    })
    await entered.promise
    state.cookie = ""
    const clearing = api.clear()
    state.cookie = "sessionid=second"
    const fresh = api.open({ id: "43" })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clears.length, 1, "the full clear must wait until the active write finishes")
    resume.resolve()
    assert.equal((await old).opened, false)
    await clearing
    assert.equal((await fresh).opened, true)
    assert.equal(clears[1], undefined)
    assert.deepEqual(
      writes,
      blocked === "sessionid"
        ? ["sessionid", "sessionid"]
        : [
            "sessionid",
            "csrftoken",
            "exam_session",
            "sessionid",
          ],
    )
    assert.deepEqual([...cookies], [
      [`${BASE}:sessionid`, "second"],
    ])
    assert.equal(state.contents.url, `${BASE}/v2/web/studentLog/43`)
  })
}

test("late exam lookup and detached navigation cannot alter the next account", async () => {
  const lookup = Promise.withResolvers()
  const { api, state, cookies, observed } = fixture({
    getExamSession: () => lookup.promise,
  })
  await api.open({ id: "42" })
  const previous = state.contents
  const old = api.open({
    id: "42",
    activity: { kind: "classroom-exam", examId: "11" },
  })
  await api.clear()
  state.cookie = "sessionid=second"
  await api.open({ id: "43" })
  lookup.resolve({
    origin: EXAM,
    examId: "11",
    cookies: [
      ["exam_session", "first"],
    ],
  })
  assert.equal((await old).opened, false)
  previous.open({ url: `${EXAM}/exam/11` })
  previous.insertCSS = () => assert.fail("detached window received styles")
  previous.emit("did-finish-load")
  previous.emit("did-frame-navigate", {}, `${EXAM}/exam/11`)
  previous.emit("did-navigate-in-page", {}, `${EXAM}/exam/11`)
  state.contents.emit("did-frame-navigate", {}, `${EXAM}/exam/22`)
  assert.deepEqual(observed, [`${EXAM}/exam/22`])
  assert.equal(state.contents.url, `${BASE}/v2/web/studentLog/43`)
  assert.deepEqual([...cookies], [
    [`${BASE}:sessionid`, "second"],
  ])
})

test("logout invalidates a pending session recovery read", async () => {
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const { api, readCookie } = fixture({
    beforeGet() {
      entered.resolve()
      return resume.promise
    },
  })
  await api.open({ id: "42" })
  const reading = readCookie(BASE)
  await entered.promise
  const clearing = api.clear()
  resume.resolve()
  assert.equal(await reading, "")
  await clearing
})

test("a failed logout blocks cookie recovery until a full clear succeeds on reopen", async () => {
  let fault = true
  const { api, state, readCookie, clears } = fixture({
    beforeClear(options) {
      if (!options && fault) {
        fault = false
        throw new Error("storage unavailable")
      }
    },
  })
  await api.open({ id: "42" })
  await assert.rejects(api.clear(), /storage unavailable/)
  assert.equal(await readCookie(BASE), "")
  state.cookie = "sessionid=second"
  assert.equal((await api.open({ id: "43" })).opened, true)
  assert.equal(clears.at(-1), undefined)
  assert.equal(await readCookie(BASE), "sessionid=second")
})
