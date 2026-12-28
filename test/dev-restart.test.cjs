"use strict"

const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const test = require("node:test")
const { createRestart } = require("../electron/restart.cjs")
const { createDevRestart, requestRestart } = require("../scripts/dev-restart.cjs")

const project = "/checkout"
const command = `--pojing-dev-restart=homework-${"1".repeat(32)}`
function page(id) {
  return {
    executeJavaScript: async () => id,
  }
}

test("a cold dev launch reports the requested page only after the renderer is ready", async () => {
  const launch = (args) => {
    const dev = createDevRestart({
      args: [project, ...args],
      project,
    })
    assert.deepEqual(dev.args, [project])
    dev.ready(page(dev.openHomework ? "homework-page" : "classroom"), true)
    return new EventEmitter()
  }
  assert.match(await requestRestart(launch, true), /作业页/)
  assert.doesNotMatch(await requestRestart(launch, false), /作业页/)
})

test("same-project command shares save and relaunch guards, uses a one-shot argument and checks the new page", async () => {
  const events = []
  const restart = createRestart({
    args: [project, "--autostart"],
    getWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async (code) => {
          assert.match(code, /pojingPrepareRestart.*true/)
          events.push("save")
          return true
        },
      },
    }),
    flush: () => events.push("flush"),
    onError: assert.fail,
    app: {
      relaunch({ args }) {
        events.push("relaunch")
        assert.equal(args.length, 2)
        assert.match(args[1], /^--pojing-dev-launch=homework-/)
        const next = createDevRestart({ args, project })
        assert.equal(next.openHomework, true)
        assert.deepEqual(next.args, [project])
        assert.equal(next.handle({ project, command: args[1] }), false)
        next.ready(page("homework-page"), true)
      },
      quit: () => events.push("quit"),
    },
  })
  const dev = createDevRestart({
    project,
    args: [project],
    canRestart: () => true,
    restart,
  })
  const message = await requestRestart(([command]) => {
    assert(dev.handle({ command, project }))
    return new EventEmitter()
  }, true)
  assert.match(message, /作业页/)
  assert.deepEqual(events, ["save", "flush", "relaunch", "quit"])
})

test("reject busy, foreign, malformed and duplicate commands and do not falsely report readiness", async () => {
  const results = []
  const dev = createDevRestart({
    args: [project, command],
    project,
    canRestart: () => false,
    restart: assert.fail,
    reply: (_, status) => results.push(status),
  })
  assert.equal(dev.handle({}), false)
  assert.equal(dev.handle({ command: `${command}-invalid`, project }), false)
  assert.equal(
    dev.handle({
      command: command.replace("homework", "other"),
      project,
    }),
    false,
  )
  assert.equal(dev.handle({ command, project: "/other" }), true)
  assert.equal(dev.handle({ command, project }), true)
  await dev.ready(page("classroom"), true)
  await dev.ready(page("homework-page"), false)
  assert.deepEqual(results, ["project", "busy", "failed", "consent"])
})

test("the CLI reports a guarded refusal without closing the application", async () => {
  const dev = createDevRestart({
    project,
    args: [],
    canRestart: () => true,
    restart: async () => ({ error: "busy" }),
  })
  await assert.rejects(
    requestRestart(([command]) => {
      dev.handle({ project, command })
      return new EventEmitter()
    }, false),
    /保留当前窗口/,
  )
})
