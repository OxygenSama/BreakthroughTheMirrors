const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")

const question = {
  id: "1",
  type: 1,
  body: "test",
  options: [
    { label: "A", key: "a", content: "test" },
  ],
}
for (const [remainingMs, timeoutMs, urgent] of [
  [undefined, 600000, false],
  [1200000, 600000, false],
  [360000, 350000, false],
  [300000, 290000, true],
  [60000, 50000, true],
]) {
  test(`assignment budget and prompt: ${remainingMs}`, async () => {
    const ai = new AI()
    let captured
    ai.complete = async (messages, options) => {
      captured = { messages, options }
      return JSON.stringify({
        answers: [
          {
            id: "1",
            answer: ["A"],
          },
        ],
      })
    }
    const result = await ai.answerAssignment([question], [], { remainingMs })
    assert.equal(captured.options.timeoutMs, timeoutMs)
    assert.equal(captured.messages[0].content.includes("快速答题"), urgent)
    assert.equal(captured.messages[0].content.includes("brief reason"), !urgent)
    assert.deepEqual(result[0].result, ["a"])
  })
}
test("no request is sent when there is insufficient time to save", async () => {
  const ai = new AI()
  ai.complete = async () => {
    assert.fail("must not request")
  }
  for (const remainingMs of [10000, 0, -1])
    await assert.rejects(ai.answerAssignment([question], [], { remainingMs }), /剩余时间不足/)
})
