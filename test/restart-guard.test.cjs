"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const { createRestart } = require("../electron/restart.cjs")
const { canRestart } = require("../lib/restart-guard.cjs")

test("a live classroom, pending paper, listening deployment or response defers restarts", () => {
  for (const busy of [
    { lesson: {} },
    { scheduledStart: true },
    { pendingAnswers: 1 },
    { streaming: 1 },
    {
      speech: { phase: "deploying" },
    },
    {
      speech: { required: true },
    },
  ]) {
    assert(!canRestart({ jobs: [], ...busy }))
  }
  for (const status of [
    "checking",
    "starting",
    "active",
    "preparing",
    "answering",
    "saving",
    "waiting",
    "submitting",
    "review",
  ]) {
    assert(
      !canRestart({
        jobs: [
          { status },
        ],
      }),
    )
  }
  for (const job of [
    { interactive: true },
    { retryAt: 1 },
    { reviewPending: true },
    { submitAt: 1 },
  ]) {
    assert(
      !canRestart({
        jobs: [job],
      }),
    )
  }
  assert(
    canRestart({
      jobs: [
        { status: "submitted", interactive: true },
        { status: "cancelled" },
        { status: "external" },
      ],
    }),
  )
})

test("busy and invalidated updates never quit, even when a task arrives during flush", async () => {
  const events = []
  let idle = false
  let saved = true
  let interrupted = false
  const restart = createRestart({
    app: {
      relaunch: () => events.push("relaunched"),
      quit: () => events.push("quit"),
    },
    canRestart: () => idle,
    getWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async () => saved,
      },
    }),
    flush: () => {
      if (interrupted)
        idle = false
    },
    args: [],
    onError: assert.fail,
  })
  const run = (validate = () => true) => restart({ forUpdate: true, validate })
  assert.equal((await run()).error, "busy")
  idle = true
  assert.equal((await run(() => false)).error, "unavailable")
  saved = false
  assert.equal((await run()).error, "busy")
  saved = true
  interrupted = true
  assert.equal((await run()).error, "busy")
  assert.deepEqual(events, [])
  idle = true
  interrupted = false
  assert.equal((await run()).error, "")
  assert.deepEqual(events, ["relaunched", "quit"])
})
