const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { downloadSpeechModel } = require("../lib/speech-model.cjs")

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-speech-parts-"))
  const file = path.join(dir, "mock.bin")
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const content = Buffer.from("only synthetic bytes, not a model")
  const spec = {
    bytes: content.length,
    url: "https://mock.invalid/local",
    digest: crypto.createHash("sha256").update(content).digest("hex"),
  }
  const requests = []
  const reports = []
  const read = async (_url, { headers }) => {
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number)
    requests.push([from, to])
    return new Response(content.subarray(from, to + 1), {
      status: 206,
      headers: { "content-range": `bytes ${from}-${to}/${spec.bytes}` },
    })
  }
  const load = (fetch = read) =>
    downloadSpeechModel(file, fetch, (value, total) => reports.push([value, total]), {
      spec,
      chunkBytes: 9,
      retryMs: 0,
    })
  return {
    content,
    spec,
    requests,
    reports,
    file,
    read,
    load,
  }
}
test("a resumed speech model verifies its entire prefix and downloads only missing ranges", async (t) => {
  const f = setup(t)
  fs.writeFileSync(`${f.file}.part`, f.content.subarray(0, 6))
  await f.load()
  assert.deepEqual(f.requests, [
    [6, 14],
    [15, 23],
    [24, 32],
  ])
  assert.deepEqual(fs.readFileSync(f.file), f.content)
  assert.equal(fs.existsSync(`${f.file}.part`), false)
  assert.deepEqual(f.reports.at(-1), [f.content.length, f.content.length])
  await f.load(() => assert.fail("downloaded a verified file twice"))
})
test("a server that ignores Range cannot append a second copy to existing bytes", async (t) => {
  const f = setup(t)
  fs.writeFileSync(`${f.file}.part`, f.content.subarray(0, 8))
  await f.load(async () => new Response(f.content))
  assert.deepEqual(fs.readFileSync(f.file), f.content)
})
test("a transient failure retries from the last completed range", async (t) => {
  const f = setup(t)
  let fails = 0
  await f.load(async (url, options) => {
    if (options.headers.Range === "bytes=9-17" && fails++ === 0)
      throw new TypeError("offline")
    return f.read(url, options)
  })
  assert.equal(fails, 2)
  assert.deepEqual(fs.readFileSync(f.file), f.content)
})
test("a bad byte range or invalid digest is rejected before installing anything", async (t) => {
  const f = setup(t)
  await assert.rejects(
    f.load(
      async () =>
        new Response("invalid", {
          status: 206,
          headers: { "content-range": "bytes 4-9/99" },
        }),
    ),
    /续传位置/,
  )
  assert(!fs.existsSync(f.file))
  fs.writeFileSync(`${f.file}.part`, "oops")
  await assert.rejects(f.load(), /校验失败/)
  assert(!fs.existsSync(f.file))
  assert(!fs.existsSync(`${f.file}.part`))
  await f.load()
  assert.deepEqual(fs.readFileSync(f.file), f.content)
})
test("repeated partial progress is resumable, while a stalled connection stops after bounded retries", async (t) => {
  const f = setup(t)
  let attempts = 0
  await assert.rejects(
    f.load(async () => {
      attempts++
      throw new TypeError("no connection")
    }),
    /no connection/,
  )
  assert.equal(attempts, 4)
  let partials = 0
  await f.load(async (url, options) => {
    const response = await f.read(url, options)
    if (partials++ >= 5)
      return response
    return new Response((await response.arrayBuffer()).slice(0, 3), {
      status: 206,
      headers: response.headers,
    })
  })
  assert.deepEqual(
    f.requests.slice(0, 6).map(([from]) => from),
    [0, 3, 6, 9, 12, 15],
  )
  assert.deepEqual(fs.readFileSync(f.file), f.content)
})

function parallelLoad(f, fetcher) {
  return downloadSpeechModel(f.file, fetcher, (value, total) => f.reports.push([value, total]), {
    spec: f.spec,
    chunkBytes: 9,
    retryMs: 0,
    parallel: true,
  })
}
test(
  "the model reads at most one block ahead, writes in order and keeps progress monotonic",
  { timeout: 3000 },
  async (t) => {
    const f = setup(t)
    fs.writeFileSync(`${f.file}.part`, f.content.subarray(0, 3))
    let active = 0
    let max = 0
    const firstWaiting = Promise.withResolvers()
    const secondReady = Promise.withResolvers()
    await parallelLoad(f, async (url, options) => {
      const original = await f.read(url, options)
      const payload = new Uint8Array(await original.arrayBuffer())
      const first = options.headers.Range === "bytes=3-11"
      const second = options.headers.Range === "bytes=12-20"
      return new Response(
        new ReadableStream({
          async start(controller) {
            active++
            max = Math.max(active, max)
            if (first) {
              firstWaiting.resolve()
              await secondReady.promise
            }
            controller.enqueue(payload)
            controller.close()
            active--
            if (second) {
              await firstWaiting.promise
              secondReady.resolve()
            }
          },
        }),
        { status: 206, headers: original.headers },
      )
    })
    assert.equal(max, 2)
    assert.deepEqual(f.requests, [
      [3, 11],
      [12, 20],
      [21, 29],
      [30, 32],
    ])
    assert.deepEqual(fs.readFileSync(f.file), f.content)
    assert.ok(
      f.reports.every(
        ([done, total], i) => done <= total && (i === 0 || done >= f.reports[i - 1][0]),
      ),
    )
    assert.deepEqual(f.reports.at(-1), [f.content.length, f.content.length])
  },
)

test("a server ignoring just the second range does not append or keep downloading a full duplicate", async (t) => {
  const f = setup(t)
  let cancelled = false
  let attempts = 0
  await parallelLoad(f, async (url, options) => {
    if (options.headers.Range === "bytes=9-17" && attempts++ === 0) {
      return new Response(
        new ReadableStream({
          cancel() {
            cancelled = true
          },
        }),
      )
    }
    return f.read(url, options)
  })
  assert.equal(cancelled, true)
  assert.equal(attempts, 2)
  assert.deepEqual(fs.readFileSync(f.file), f.content)
})

test(
  "when the prefix breaks the pending second stream is cancelled and only contiguous bytes survive",
  { timeout: 3000 },
  async (t) => {
    const f = setup(t)
    const started = Promise.withResolvers()
    let cancelled = false
    await assert.rejects(
      parallelLoad(f, async (url, options) => {
        const response = await f.read(url, options)
        const first = options.headers.Range === "bytes=0-8"
        const stream = new ReadableStream({
          start(controller) {
            if (first) {
              controller.enqueue(f.content.subarray(0, 4))
              started.promise.then(() =>
                setImmediate(() => controller.error(new Error("stopped fixture"))),
              )
            }
            else {
              started.resolve()
            }
          },
          cancel() {
            if (!first)
              cancelled = true
          },
        })
        return new Response(stream, { status: 206, headers: response.headers })
      }),
      /stopped fixture/,
    )
    assert.equal(cancelled, true)
    assert.equal(fs.existsSync(f.file), false)
    const bytes = fs.readFileSync(`${f.file}.part`)
    assert.ok(bytes.length <= 4)
    assert.deepEqual(bytes, f.content.subarray(0, bytes.length))
    await f.load()
    assert.deepEqual(fs.readFileSync(f.file), f.content)
  },
)

test("a rate-limited or mismatched second range leaves the verified prefix and stops further requests", async (t) => {
  for (const mode of ["limited", "mismatch"]) {
    const f = setup(t)
    let count = 0
    await assert.rejects(
      parallelLoad(f, async (url, options) => {
        if (++count === 1)
          return f.read(url, options)
        return mode === "limited"
          ? new Response(null, { status: 429 })
          : new Response("wrong", {
              status: 206,
              headers: { "content-range": "bytes 0-8/33" },
            })
      }),
      mode === "limited"
        ? /下载失败/
        : /续传位置/,
    )
    assert.equal(count, 2)
    assert.deepEqual(fs.readFileSync(`${f.file}.part`), f.content.subarray(0, 9))
    await f.load()
    assert.deepEqual(fs.readFileSync(f.file), f.content)
  }
})
