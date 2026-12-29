const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")

for (const code of [401, 403, 10011]) {
  test(`authentication failure ${code} never receives an automatic job retry`, async (t) => {
    let time = 100000
    let calls = 0
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => ({}),
      now: () => time,
      makeExam: () => ({
        cover: async () => {
          calls++
          throw Object.assign(new Error("request rejected"), { code })
        },
      }),
    })
    t.after(() => runner.close())
    await runner.requestStart({ id: "42:11", courseId: "42", type: 5 })
    assert.equal(runner.status()[0].retryAt, undefined)
    time += 600000
    await runner.pump()
    assert.equal(calls, 1)
  })
}
test("429 job retries use the actual cooldown rather than five seconds", async (t) => {
  let time = 100000
  let calls = 0
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => ({}),
    now: () => time,
    makeExam: () => ({
      cover: async () => {
        calls++
        throw Object.assign(new Error("limited"), { code: 429, retryAt: 340000 })
      },
    }),
  })
  t.after(() => runner.close())
  await runner.requestStart({ id: "42:11", courseId: "42", type: 5 })
  assert.equal(runner.status()[0].retryAt, 340000)
  time += 15000
  await runner.pump()
  assert.equal(calls, 1)
  time = 340000
  await runner.pump()
  assert.equal(calls, 2)
})
