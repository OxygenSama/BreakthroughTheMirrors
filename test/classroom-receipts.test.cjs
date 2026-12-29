const assert = require("node:assert/strict")
const test = require("node:test")
const { Platform } = require("../lib/platform.cjs")
const { createRequestGate } = require("../lib/request-gate.cjs")

function fixture(handler) {
  const requests = []
  const gate = createRequestGate({ intervalMs: 0 })
  const platform = new Platform({
    requestGate: gate,
    fetcher: async (url, options) => {
      requests.push({
        path: new URL(url).pathname,
        data: JSON.parse(options.body),
      })
      return handler()
    },
  })
  const question = {
    id: "5",
    type: 1,
    options: [
      { label: "A" },
      { label: "B" },
    ],
    dt: 1700000000000,
  }
  platform.profile = { id: "7" }
  platform.connection = "connected"
  platform.lesson = {
    id: "42",
    owner: "7",
    bearer: "synthetic",
    presentationId: "deck",
    danmuEnabled: true,
    slides: [],
    presentations: [],
    problems: [question],
    events: [],
  }
  function hold() {
    const blocked = Promise.withResolvers()
    const busy = gate.run({}, () => blocked.promise)
    return () => {
      blocked.resolve()
      return busy
    }
  }
  const submit = (answer, options) =>
    platform.answer(
      {
        problemId: "5",
        result: [answer],
      },
      options,
    )
  return {
    platform,
    question,
    requests,
    hold,
    submit,
  }
}

for (const body of [
  { code: 0, success: false },
  { code: 0, success: true, errcode: 50000 },
  { code: 0, success: true, error_code: 50000 },
  { code: 0, success: true, errcode: null },
  { code: "0", success: true, errcode: false },
  { code: 0, success: "true" },
  { code: 0, success: true, errcode: "not a code" },
]) {
  test(`contradictory or malformed classroom receipts never confirm a write ${JSON.stringify(body)}`, async () => {
    const { platform: p, question, requests, submit } = fixture(() => Response.json(body))
    await assert.rejects(p.sendDanmu("测试"))
    await assert.rejects(p.contribute("测试"))
    await assert.rejects(submit("A"))
    await assert.rejects(p.checkin("42"))
    assert.equal(!!question.submitted, false)
    assert.equal(p.checkins?.size ?? 0, 0)
    assert.deepEqual(p.lesson.events, [])
    assert.equal(requests.length, 4)
  })
}

test("a refusal never reports a conflicting success message as the error", async () => {
  for (const msg of ["Success", "发送成功！", "ok"]) {
    const { platform: p, submit } = fixture(() =>
      Response.json({
        code: 0,
        errcode: 50123,
        msg,
        errmsg: "课堂已结束",
      }),
    )
    await assert.rejects(p.sendDanmu("测试"), /课堂已结束/)
    await assert.rejects(p.contribute("测试"), /课堂已结束/)
    await assert.rejects(submit("B"), /课堂已结束/)
    await assert.rejects(p.checkin("42"), /课堂已结束/)
  }
})

test("consistent zero codes and a positive flag acknowledge each classroom action once", async () => {
  const {
    platform: p,
    question,
    requests,
    submit,
  } = fixture(() => Response.json({ success: true, code: "0", errcode: 0 }))
  assert.equal((await p.sendDanmu("测试")).accepted, true)
  assert.equal((await p.contribute("测试")).accepted, true)
  assert.equal((await submit("A")).accepted, true)
  assert.equal((await p.checkin("42")).id, "42")
  assert.equal(question.submitted, true)
  assert.deepEqual(question.submittedAnswer, ["A"])
  assert.equal(requests.length, 4)
})

test("a delayed successful answer allows exactly one dispatch and never overwrites the accepted answer", async () => {
  const accepted = Promise.withResolvers()
  const { submit, question, requests } = fixture(() => accepted.promise)
  const first = submit("A")
  await assert.rejects(submit("B"), e => e.code === 409)
  await assert.rejects(submit("B", { automatic: true }), e => e.code === 409)
  accepted.resolve(Response.json({ code: 0 }))
  await first
  assert.deepEqual(question.submittedAnswer, ["A"])
  assert.equal(requests.length, 1)
})

test("a manual answer wins over a queued automatic answer before dispatch", async () => {
  const { hold, submit, requests } = fixture(() => Response.json({ code: 0 }))
  const release = hold()
  const pending = assert.rejects(submit("B", { automatic: true }), /已改为手动作答/)
  const manual = submit("A")
  await release()
  await pending
  assert.deepEqual((await manual).submittedAnswer, ["A"])
  assert.deepEqual(
    requests.map(request => request.data.result),
    [
      ["A"],
    ],
  )
})

test("a manual answer cannot replace an automatic answer which is already in flight", async () => {
  const receipt = Promise.withResolvers()
  const { submit, requests } = fixture(() => receipt.promise)
  const pending = submit("B", { automatic: true })
  await assert.rejects(submit("A"), /正在提交/)
  receipt.resolve(Response.json({ code: 0 }))
  assert.deepEqual((await pending).submittedAnswer, ["B"])
  assert.equal(requests.length, 1)
})

test("when a manual receipt is missing a later generated answer cannot overwrite it", async () => {
  let replies = 0
  const { submit, requests } = fixture(() => Response.json(++replies === 1
    ? {}
    : { code: 0 }))
  await assert.rejects(submit("A"), /缺少提交成功回执/)
  await assert.rejects(submit("B", { automatic: true }), /已手动/)
  assert.equal(requests.length, 1)
  assert.deepEqual((await submit("A")).submittedAnswer, ["A"])
  assert.equal(requests.length, 2)
})

for (const [label, change] of [
  [
    "account",
    (p) => {
      p.profile = { id: "8" }
    },
  ],
  [
    "lesson",
    (p) => {
      p.lesson = { ...p.lesson }
    },
  ],
  [
    "room credential",
    (p) => {
      p.lesson.bearer = "another"
    },
  ],
  [
    "socket",
    (p) => {
      p.ws = { readyState: 1 }
    },
  ],
  [
    "question object",
    (p) => {
      p.lesson.problems = [
        { ...p.lesson.problems[0] },
      ]
    },
  ],
  [
    "publication",
    (p) => {
      p.lesson.problems[0].dt++
    },
  ],
  [
    "closure",
    (p) => {
      p.lesson.problems[0].closed = true
    },
  ],
  [
    "answer on another device",
    (p) => {
      p.lesson.problems[0].submitted = true
    },
  ],
  [
    "end of class",
    (p) => {
      p.lesson.ended = true
    },
  ],
]) {
  test(`a queued classroom answer rechecks the ${label}`, async () => {
    const { platform: p, hold, submit, requests } = fixture(() => Response.json({ code: 0 }))
    const release = hold()
    const pending = assert.rejects(submit("A"), /切换|收题|已提交/)
    change(p)
    await release()
    await pending
    assert.equal(requests.length, 0)
  })
}

test("a queued generated answer rechecks the latest policy before sending", async () => {
  const { hold, submit, requests } = fixture(() => Response.json({ code: 0 }))
  const release = hold()
  let enabled = true
  const pending = assert.rejects(
    submit("B", {
      automatic: true,
      eligible: () => enabled,
    }),
    /设置/,
  )
  enabled = false
  await release()
  await pending
  assert.equal(requests.length, 0)
  assert.equal((await submit("A")).accepted, true)
})

test("a stale receipt cannot mark a republished question submitted", async () => {
  const receipt = Promise.withResolvers()
  const { submit, question, requests } = fixture(() => receipt.promise)
  const pending = submit("B")
  question.dt++
  receipt.resolve(Response.json({ code: 0 }))
  await assert.rejects(pending, /核对提交结果/)
  assert.equal(!!question.submitted, false)
  assert.equal(requests.length, 1)
})
