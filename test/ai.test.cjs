const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")

const problem = {
  type: 1,
  title: "测试题",
  body: "题干",
  options: [
    { label: "A", content: "选项" },
  ],
}
test("compatible request carries only question and configured model, key is not exposed", async () => {
  let request
  const ai = new AI(async (url, opts) => {
    request = { url, opts }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: "{\"answers\":[\"A\"],\"explanation\":\"test\"}" },
          },
        ],
      }),
    )
  })
  const status = ai.configure({ url: "https://example.com/v1", model: "model", key: "secret" })
  assert(!JSON.stringify(status).includes("secret"))
  assert.deepEqual((await ai.solve(problem)).answers, ["A"])
  assert.equal(request.url, "https://example.com/v1/chat/completions")
  assert.equal(request.opts.headers.Authorization, "Bearer secret")
  assert(!request.opts.body.includes("secret"))
})
test("invalid model answers and polls are not accepted", async () => {
  const ai = new AI(
    async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: "{\"answers\":[\"Z\"]}" },
            },
          ],
        }),
      ),
  )
  ai.configure({ url: "https://example.com/v1", model: "model" })
  await assert.rejects(ai.solve(problem), /无效/)
  await assert.rejects(ai.solve({ ...problem, type: 3 }), /投票/)
  assert.throws(() => ai.configure({ url: "http://example.com", model: "model" }), /HTTPS/)
})
