const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { test } = require("node:test")
const { createSpeech } = require("../lib/speech.cjs")

test("interrupted speech downloads clear staging and permit another attempt", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-speech-download-"))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  let calls = 0
  const speech = createSpeech({
    directory,
    fetcher: async () => {
      if (calls++ > 0)
        return new Response("incomplete component")
      return new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("connection interrupted"))
          },
        }),
      )
    },
  })
  const zip = path.join(directory, "whisper-v1.9.2.zip")
  await assert.rejects(speech.prepare(), /connection interrupted/)
  assert.equal(fs.existsSync(`${zip}.part`), false)
  await assert.rejects(speech.prepare(), /校验失败/)
  assert.equal(calls, 2)
  assert.equal(fs.existsSync(`${zip}.part`), false)
  assert.equal(fs.existsSync(zip), false)
})
