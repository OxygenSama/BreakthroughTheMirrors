const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")

function configured(fetcher) {
  const ai = new AI(fetcher)
  ai.configure({ url: "https://example.invalid/v1", model: "fixture" })
  return ai
}
test("assignment uses 600 seconds while connectivity tests keep 45 seconds", async () => {
  const original = AbortSignal.timeout
  const limits = []
  AbortSignal.timeout = (ms) => {
    limits.push(ms)
    return original(60000)
  }
  try {
    const ai = configured(async (_url, init) => {
      const m = JSON.parse(init.body)
      return Response.json({
        choices: [
          {
            message: {
              content:
                m.messages[0].content === "Reply OK."
                  ? "OK"
                  : JSON.stringify({
                      answers: [
                        {
                          id: "1",
                          answer: ["A"],
                        },
                      ],
                    }),
            },
          },
        ],
      })
    })
    await ai.test()
    await ai.answerAssignment([
      {
        id: "1",
        type: 1,
        body: "test",
        options: [
          { label: "A", key: "a", content: "test" },
        ],
      },
    ])
    assert.deepEqual(limits, [45000, 600000])
  }
  finally {
    AbortSignal.timeout = original
  }
})
test("network failure is distinct from deadline expiry", async () => {
  const ai = configured(async () => {
    throw new Error("socket reset")
  })
  await assert.rejects(ai.test(), e => e.message === "模型连接失败")
})
test("timeout during headers or response body is reported as a timeout", async () => {
  const original = AbortSignal.timeout
  AbortSignal.timeout = () => AbortSignal.abort()
  try {
    for (const bodyFailure of [false, true]) {
      const ai = configured(async () => {
        if (!bodyFailure)
          throw new Error("aborted")
        return {
          ok: true,
          json: async () => {
            throw new Error("aborted")
          },
        }
      })
      await assert.rejects(ai.complete([], { timeoutMs: 180000 }), /响应超时（180 秒）/)
    }
  }
  finally {
    AbortSignal.timeout = original
  }
})

test("deadlines and caller cancellation remain distinct through headers, JSON and SSE reads", async (t) => {
  let deadline
  t.mock.method(AbortSignal, "timeout", () => {
    deadline = new AbortController()
    return deadline.signal
  })
  for (const mode of ["timeout", "cancel"]) {
    for (const phase of ["headers", "json", "stream"]) {
      const caller = new AbortController()
      const ai = configured(async (_url, { signal }) => {
        const interrupt = () => {
          if (mode === "cancel")
            caller.abort()
          else deadline.abort()
          assert.equal(signal.aborted, true)
          throw new Error("private network detail")
        }
        if (phase === "headers")
          return interrupt()
        if (phase === "json") {
          return {
            ok: true,
            headers: new Headers(),
            json: interrupt,
          }
        }
        return new Response(new ReadableStream({ pull: interrupt }), {
          headers: { "Content-Type": "text/event-stream" },
        })
      })
      const request = ai.chatTurn([], { signal: caller.signal, timeoutMs: 90000 })
      await assert.rejects(
        request,
        mode === "timeout"
          ? /模型响应超时（90 秒）/
          : { name: "AbortError" },
      )
    }
  }
})
test("a cancelled request does not reach the configured model", async () => {
  let contacted = 0
  const ai = configured(async () => {
    contacted++
    throw new Error("unreachable")
  })
  const signal = AbortSignal.abort()
  await assert.rejects(ai.chatTurn([], { signal }), { name: "AbortError" })
  await assert.rejects(ai.complete([], { signal }), { name: "AbortError" })
  assert.equal(contacted, 0)
})
