const assert = require("node:assert/strict")
const test = require("node:test")
const { parseAttachment } = require("../lib/chat-attachments.cjs")
const policy = require("../public/ai-policy.js")

test("rate is persisted by owner, bounded, removes legacy count and defaults to unchanged", () => {
  let map = policy.updatePolicy({}, "7", "42", "targetCorrect", 8)
  map = policy.updatePolicy(map, "7", "42", "targetRate", 80)
  assert.equal(policy.resolvePolicy({ courseAIPolicies: map }, "7", "42").targetRate, 80)
  assert.equal(policy.resolvePolicy({ courseAIPolicies: map }, "7", "42").targetCorrect, null)
  assert.equal(policy.resolvePolicy({ courseAIPolicies: map }, "8", "42").targetRate, 100)
  assert.throws(() => policy.updatePolicy(map, "7", "42", "targetRate", 101))
  map = policy.updatePolicy(map, "7", "42", "targetRate", "")
  assert.equal(policy.resolvePolicy({ courseAIPolicies: map }, "7", "42").targetRate, 100)
  assert.deepEqual(policy.updatePolicy(map, "7", "42", "targetRate", "inherit"), {})
})
test("arbitrary text extensions work and undecodable binaries give an honest error", async () => {
  const a = await parseAttachment({
    name: "sample.rs",
    data: Buffer.from("fn main() {}").toString("base64"),
  })
  assert.equal(a.text, "fn main() {}")
  await assert.rejects(
    () =>
      parseAttachment({
        name: "sample.exe",
        data: Buffer.from([0, 1, 255, 254]).toString("base64"),
      }),
    /无法解析此二进制/,
  )
})
