const assert = require("node:assert/strict")
const test = require("node:test")
const { ExamClient } = require("../lib/exam-client.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { dataOf } = require("../lib/homework.cjs")

test("official failure messages and numeric codes are preserved", () => {
  assert.throws(
    () => dataOf({ success: false, errcode: 42, errmsg: "授权信息未返回" }),
    e => e.code === 42 && e.message.includes("授权信息未返回"),
  )
})
for (const sent of [false, true]) {
  test(`start failure clearly records whether the write was sent: ${sent}`, async (t) => {
    const platform = {
      profile: { id: "7" },
      epoch: 0,
    }
    const runner = createHomeworkRunner({
      getPlatform: () => platform,
      getSettings: () => ({}),
      makeExam: () => ({
        phase: "获取考试授权",
        startRequested: false,
        cover: async () => ({
          result: { status: 0 },
        }),
        async start() {
          this.beforeStart()
          this.startRequested = sent
          throw new Error("官方未能返回作业信息：具体原因")
        },
      }),
    })
    t.after(() => runner.close())
    await runner.requestStart({
      id: "42:11",
      courseId: "42",
      type: 5,
      title: "合成试卷",
    })
    const job = runner.status()[0]
    assert.equal(job.status, "error")
    assert.equal(job.startRequestSent, sent)
    assert(job.message.includes(sent ? "已发送开始请求" : "尚未发送开始请求"))
    assert(job.message.includes("具体原因"))
  })
}
test("an unconfirmed start response remains marked as sent", async () => {
  const c = new ExamClient(
    {
      profile: { id: "7" },
      epoch: 0,
    },
    {},
  )
  c.examId = "11"
  c.cover = async () => ({
    result: { status: 0 },
  })
  c.login = async () => {}
  c.transport = async (route) => {
    if (route.endsWith("start_paper")) {
      c.startRequested = true
      throw new Error("lost response")
    }
    return {}
  }
  await assert.rejects(c.start(), /lost response/)
  assert.equal(c.startRequested, true)
})
