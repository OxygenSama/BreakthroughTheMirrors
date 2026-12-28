const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const fs = require("node:fs")
const test = require("node:test")
const vm = require("node:vm")

test("the native exam viewer receives an internal existing session, skips login and pauses media on hide", async () => {
  let contents
  const cookies = []
  const muted = []
  const scripts = []
  const storage = {
    async clearStorageData() {},
    cookies: {
      async set(cookie) {
        cookies.push(cookie)
      },
      async remove() {},
    },
  }
  class View {
    constructor() {
      contents = this.webContents = new EventEmitter()
      contents.setWindowOpenHandler = () => {}
      contents.loadURL = async value => (contents.url = value)
      contents.insertCSS = async () => {}
      contents.setAudioMuted = value => muted.push(value)
      contents.executeJavaScript = async code => scripts.push(code)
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
  const viewer = module.exports.officialCourses(
    {
      getContentSize: () => [1200, 800],
      contentView: {
        addChildView() {},
        removeChildView() {},
      },
    },
    () => "",
    () => {},
    () => null,
  )
  await assert.rejects(viewer.open({ id: "42" }), /登录/)
  const withSession = module.exports.officialCourses(
    {
      getContentSize: () => [1200, 800],
      contentView: {
        addChildView() {},
        removeChildView() {},
      },
    },
    () => "sessionid=synthetic",
    () => {},
    () => ({
      origin: "https://examination.xuetangx.com",
      examId: "11",
      cookies: [
        ["exam_session", "synthetic-exam"],
      ],
    }),
  )
  await withSession.open({
    id: "42",
    activity: { kind: "classroom-exam", examId: "11" },
    bounds: {
      x: 80,
      y: 100,
      width: 900,
      height: 600,
    },
  })
  assert.equal(contents.url, "https://examination.xuetangx.com/exam/11?isFrom=2")
  assert(cookies.some(c => c.name === "exam_session" && c.httpOnly))
  assert(!contents.url.includes("login"))
  withSession.hide()
  assert.equal(muted.at(-1), true)
  assert(scripts[0].includes("media.pause()"))
  withSession.show()
  assert.equal(muted.at(-1), false)
})
