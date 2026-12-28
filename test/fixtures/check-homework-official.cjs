"use strict"
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const { setTimeout: delay } = require("node:timers/promises")
const { app, BrowserWindow } = require("electron")
const { AI } = require("../../lib/ai.cjs")
const { createServer } = require("../../server.cjs")

app.disableHardwareAcceleration()
app.commandLine.appendSwitch("disable-background-networking")
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1")
app.on("window-all-closed", () => {}) // Report assertions after the hidden window is destroyed.

async function check() {
  const calls = []
  const actions = []
  const generated = []
  const blocked = []
  let readable = false
  let started = false
  const platform = Object.assign(new EventEmitter(), {
    profile: { id: "7", name: "同学" },
    epoch: 0,
    cookie: () => "",
    logout() {},
    publicLesson: () => null,
    requireLogin() {
      assert(this.profile)
    },
    async lessons() {
      return []
    },
    async request(route, { method = "GET" } = {}) {
      calls.push({ route, method })
      assert.equal(method, "GET")
      let data
      if (route.includes("/courses/list")) {
        data = {
          list: [
            {
              classroom_id: 42,
              course: { name: "课程甲" },
            },
            {
              classroom_id: 43,
              course: { name: "课程乙" },
            },
          ],
        }
      }
      else if (route.includes("/logs/learn/")) {
        data = { activities: [], has_more: false }
      }
      else if (route.includes("/classrooms/43")) {
        return {
          body: { code: 403, msg: "private-upstream-detail" },
        }
      }
      else if (route.includes("/classrooms/42")) {
        data = { sku_id: 5 }
      }
      else if (route.includes("/todo_list/")) {
        data = {
          result: readable
            ? [
                {
                  type: 6,
                  leaf_id: 9,
                  name: "课后练习",
                  question_count: 1,
                },
              ]
            : [],
        }
      }
      else if (route.includes("/leaf_info/42/9/")) {
        data = {
          content_info: { leaf_type_id: 11 },
          is_started: started,
        }
      }
      else if (route.includes("/get_exercise_list/11/5/")) {
        data = {
          problems: started
            ? [
                {
                  problem_id: 1,
                  content: {
                    ProblemType: 1,
                    Body: "示例问题",
                    Options: [
                      { key: "A", value: "甲" },
                      { key: "B", value: "乙" },
                    ],
                  },
                },
              ]
            : [],
        }
      }
      else {
        throw new Error(`Unexpected platform route: ${route}`)
      }
      return {
        status: 200,
        body: { success: true, data },
      }
    },
  })
  const previous = AI.prototype.answerAssignment
  const fetch = globalThis.fetch
  globalThis.fetch = async (...args) => {
    const url = new URL(args[0]?.url || args[0])
    if (url.hostname !== "127.0.0.1") {
      blocked.push(url.hostname)
      throw new Error("External request blocked")
    }
    return fetch(...args)
  }
  AI.prototype.answerAssignment = async (questions) => {
    generated.push(questions.length)
    return [
      {
        problem_id: "1",
        result: ["B"],
        explanation: "示例说明",
      },
    ]
  }
  const alertEvents = []
  const desktopAlerts = require("../../electron/error-alerts.cjs").createDesktopAlerts({
    transport: {
      show(event) {
        alertEvents.push(event)
        return true
      },
      clear() {},
    },
  })
  const local = createServer({
    port: 0,
    platform,
    desktopAlerts,
    aiOwnerId: "7",
    aiConfig: { url: "http://127.0.0.1:1/v1", model: "fixture" },
  })
  const origin = await local.start()
  local.server.on("request", (req) => {
    const url = new URL(req.url, origin)
    if (url.pathname.startsWith("/api/homework")) {
      actions.push([
        req.method,
        url.pathname.slice("/api/homework".length),
        url.searchParams.get("refresh"),
      ])
    }
  })
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 724,
    height: 670,
    webPreferences: { backgroundThrottling: false },
  })
  const view = win.webContents
  view.session.webRequest.onBeforeRequest((details, reply) => {
    const url = new URL(details.url)
    const cancel = url.origin !== origin
    if (cancel && /^https?:$/.test(url.protocol))
      blocked.push(url.hostname)
    reply({ cancel })
  })
  const evaluate = (fn, ...args) =>
    view.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`)
  async function waitFor(label, condition) {
    const end = Date.now() + 8000
    do {
      if (await evaluate(condition))
        return
      await delay(30)
    } while (Date.now() < end)
    const status = await evaluate(() =>
      ["#homework-list", "#homework-plan-result", "#official-surface"].map(
        s => document.querySelector(s).innerText,
      ),
    )
    throw new Error(`Timed out: ${label} ${JSON.stringify({ status, actions, generated })}`)
  }
  const click = selector =>
    evaluate((s) => {
      const button = document.querySelector(s)
      if (!button?.getClientRects().length || button.disabled)
        throw new Error(`Unavailable button: ${s}`)
      button.click()
    }, selector)
  const writes = () => actions.filter(([method]) => method === "POST").map(([, path]) => path)
  try {
    await win.loadURL(origin)
    await view.executeJavaScript("window.pojingApplicationReady")
    // Simulate the native child view without instantiating or navigating any official page.
    await evaluate(() => {
      const history = (window.courseEvents = [])
      window.failureEvents = []
      window.pojingDesktop = {
        acceptNotice: async () => ({ accepted: true }),
        reportError: (...event) => window.failureEvents.push(event),
        openCourse: async (input) => {
          history.push(["open", input])
          return { opened: true }
        },
        courseBounds: async bounds => history.push(["bounds", bounds]),
        showCourse: async () => history.push(["show"]),
        hideCourse: async () => history.push(["hide"]),
      }
    })
    await click("#notice-accept")
    await waitFor(
      "initial scan",
      () =>
        !!document.querySelector("[data-homework-reload]")
        && !document.querySelector("dialog[open]"),
    )
    await click("[data-tab=\"homework-page\"]")
    await waitFor(
      "homework list",
      () => !!document.querySelector("#homework-refresh[aria-busy=\"false\"]"),
    )
    const failed = await evaluate(() => ({
      text: document.querySelector("#homework-list").innerText,
      count: document.querySelector("#homework-count").textContent,
    }))
    assert.match(failed.text, /课程乙.*课程信息/)
    assert.doesNotMatch(failed.text, /暂无未完成作业|private-upstream-detail/)
    assert.equal(failed.count, "—")
    assert.deepEqual(
      alertEvents.map(alert => alert.kind),
      ["homework-list"],
    )
    assert.doesNotMatch(JSON.stringify(alertEvents), /课程乙|private-upstream-detail/)
    readable = true
    await click("[data-homework-reload]")
    await waitFor(
      "healthy course alongside failed course",
      () =>
        document.querySelector("[data-homework-official=\"42:9\"]")
        && !!document.querySelector("#homework-list .homework-scan-warning"),
    )
    assert.equal(await evaluate(() => !!document.querySelector("[data-homework-adopt]")), false)
    for (const confirmed of [false, true]) {
      await evaluate(() => {
        window.courseEvents.length = 0
      })
      await click("[data-homework-official=\"42:9\"]")
      await waitFor("native official page", () =>
        window.courseEvents.some(([name]) => name === "show"))
      const events = await evaluate(() => window.courseEvents)
      const open = events.find(([name]) => name === "open")[1]
      assert.deepEqual(
        events.map(([name]) => name).filter(name => name === "open" || name === "show"),
        ["open", "show"],
      )
      assert.equal(open.id, "42")
      assert.equal(open.reveal, false)
      assert.equal(open.activity.kind, "exercise")
      assert.equal(open.activity.leafId, "9")
      assert.equal(open.activity.skuId, "5")
      assert(events.some(([name, box]) => name === "bounds" && box.width > 0 && box.height > 0))
      assert.equal(
        await evaluate(() => document.querySelector("#official-homework-explanation").innerText),
        "返回并核对",
      )
      const before = actions.length
      const reads = calls.length
      started = confirmed
      await click(confirmed ? "#official-homework-explanation" : "#official-back")
      await waitFor(
        "refreshed preview",
        () =>
          document.querySelector("#homework-plan-dialog[open]")
          && document.querySelector("#homework-refresh[aria-busy=\"false\"]")
          && /开始答题|托管答题/.test(document.querySelector("#homework-plan-result").innerText),
      )
      assert(
        await evaluate(
          () =>
            window.courseEvents.at(-1)[0] === "hide"
            && document.querySelector("#official-page").classList.contains("hidden"),
        ),
      )
      const refreshes = actions
        .slice(before)
        .filter(([method, , refresh]) => method === "GET" && refresh === "1")
        .map(([, route]) => route)
      assert(refreshes.includes("") && refreshes.includes("/preview"))
      for (const part of ["/leaf_info/", "/get_exercise_list/"])
        assert(calls.slice(reads).some(({ route }) => route.includes(part)))
      assert.deepEqual(generated, [])
      assert.deepEqual(writes(), confirmed
        ? ["/manual", "/manual"]
        : ["/manual"])
      const state = await evaluate(() => ({
        adopt: document.querySelector("#homework-plan-takeover").innerText,
        visible: !!document.querySelector("#homework-plan-takeover").getClientRects().length,
        listing: document.querySelector("[data-homework-adopt]")?.textContent || "",
        submit: !!document.querySelector("#homework-plan-submit:not(:disabled):not([hidden])"),
      }))
      assert.equal(state.submit, false)
      assert.equal(state.visible, confirmed)
      assert.equal(state.listing, confirmed ? "托管答题" : "")
      if (!confirmed) {
        await click("#homework-plan-close")
        await waitFor(
          "closed preview",
          () => !document.querySelector("#homework-plan-dialog[open]"),
        )
      }
      else {
        assert.equal(state.adopt, "托管答题")
        const overflow = await evaluate(() =>
          [
            ...document.querySelectorAll(".homework-actions button,#homework-plan-takeover"),
          ]
            .filter((button) => {
              const box = button.getBoundingClientRect()
              return (
                box.width <= 0
                || box.left < -1
                || box.right > innerWidth + 1
                || button.scrollWidth > button.clientWidth + 1
              )
            })
            .map(button => button.innerText),
        )
        assert.deepEqual(overflow, [], "homework buttons fit the narrow window")
      }
    }
    assert.equal(alertEvents.filter(alert => alert.kind === "homework-list").length, 1)
    const alerts = await evaluate(() => window.failureEvents)
    assert.ok(alerts.some(([kind, failed]) => kind === "homework-start" && failed))
    assert.ok(alerts.some(([kind, failed]) => kind === "homework-start" && !failed))
    assert.doesNotMatch(JSON.stringify(alerts), /课程乙|课后练习|private-upstream-detail/)
    await click("#homework-plan-takeover")
    await waitFor("local reference answers", () =>
      document.querySelector("#homework-plan-result").innerText.includes("参考答案已生成"))
    assert.deepEqual(writes(), [
      "/manual",
      "/manual",
      "/adopt",
      "/generate",
    ])
    assert.deepEqual(generated, [1])
    assert(calls.every(({ method }) => method === "GET"))
    assert.deepEqual(blocked, [])
  }
  finally {
    win.destroy()
    await new Promise((resolve) => {
      local.server.close(resolve)
      local.server.closeAllConnections()
    })
    AI.prototype.answerAssignment = previous
    globalThis.fetch = fetch
  }
}
app
  .whenReady()
  .then(check)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    },
  )
