const assert = require("node:assert/strict")
const childProcess = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { createSpeechDeployment } = require("../lib/speech-deployment.cjs")
const engineModule = require("../lib/speech-engine.cjs")
const modelModule = require("../lib/speech-model.cjs")

const speechModule = require.resolve("../lib/speech.cjs")
const execFile = childProcess.execFile
const audioUrl = "https://mock.yuketang.cn/speech.mp3"
const converter = "fixture-ffmpeg.exe"
const transcript = "This is a synthetic transcript."
const unexpected = () => assert.fail("Unexpected local fixture call")

function writeTranscript(args, { cwd }) {
  const output = args[args.indexOf("-of") + 1]
  assert.equal(output, "transcript")
  fs.writeFileSync(path.join(cwd, `${output}.txt`), transcript)
}

function finishCommand(file, args, options, callback) {
  if (file !== converter)
    writeTranscript(args, options)
  callback(null, "")
}

function fixture(
  t,
  {
    fetcher,
    command = unexpected,
    digestOf,
    expectedUrl = audioUrl,
    scope = () => "fixture-account",
    ffmpeg = converter,
    decodeAudio,
    unicodePath = false,
  } = {},
) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), unicodePath ? "听力 测试-" : "pojing-speech-transcription-"),
  )
  const unicode = /[^\x00-\x7F]/.test(directory)
  const localAppData = process.env.LOCALAPPDATA
  if (unicode)
    process.env.LOCALAPPDATA = directory
  const runtime = path.join(directory, unicode ? "PojingSpeech" : "runtime")
  const source = Buffer.from("synthetic model")
  const originalSpec = modelModule.modelSpec
  const files = engineModule.engineFiles
  t.mock.method(engineModule, "engineFiles", root =>
    files(root).map(part => ({ ...part, bytes: 7, digest: originalSpec.digest })))
  modelModule.modelSpec = { ...originalSpec, bytes: source.length }
  fs.mkdirSync(runtime, { recursive: true })
  fs.writeFileSync(path.join(runtime, "ggml-small.en.bin"), source)
  for (const [variant, cpu] of [
    ["avx2", "ggml-cpu-haswell.dll"],
    ["portable", "ggml-cpu-x64.dll"],
  ]) {
    const subdir = path.join(runtime, variant)
    fs.mkdirSync(subdir)
    for (const name of [
      "whisper-cli.exe",
      "whisper.dll",
      "ggml.dll",
      "ggml-base.dll",
      cpu,
    ])
      fs.writeFileSync(path.join(subdir, name), "fixture")
  }
  const originalSpeech = require.cache[speechModule]
  delete require.cache[speechModule]
  t.after(() => {
    if (originalSpeech)
      require.cache[speechModule] = originalSpeech
    else delete require.cache[speechModule]
    modelModule.modelSpec = originalSpec
    childProcess.execFile = execFile
    if (unicode) {
      if (localAppData === undefined)
        delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = localAppData
    }
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    })
  })
  const commands = []
  const requests = []
  const cache = []
  let cacheReads = 0
  t.mock.method(modelModule, "digestOf", digestOf || (() => Promise.resolve(originalSpec.digest)))
  childProcess.execFile = (file, args, options, callback) => {
    commands.push(file === converter
      ? "converter"
      : path.basename(path.dirname(file)))
    return command(file, args, options, callback)
  }
  const { createSpeech } = require(speechModule)
  const speech = createSpeech({
    directory,
    ffmpeg,
    decodeAudio,
    fetcher: (url, options) => {
      if (Array.isArray(expectedUrl))
        assert.ok(expectedUrl.includes(url))
      else
        assert.equal(url, expectedUrl)
      requests.push(options)
      return fetcher
        ? fetcher(options)
        : new Response("synthetic audio")
    },
    cache: {
      scope: () => {
        cacheReads++
        return scope()
      },
      get: key => cache.find(([saved]) => saved === key)?.[1],
      set: (...entry) => cache.push(entry),
    },
  })
  const work = () => {
    const folder = path.join(runtime, "work")
    return fs.existsSync(folder)
      ? fs.readdirSync(folder)
      : []
  }
  return {
    speech,
    commands,
    requests,
    cache,
    work,
    runtime,
    get cacheReads() {
      return cacheReads
    },
  }
}

test("same-size damaged files must be repaired before a listening task starts", async (t) => {
  const app = fixture(t, {
    digestOf: async file => file.endsWith(".bin")
      ? "damaged"
      : modelModule.modelSpec.digest,
  })
  const prompt = Promise.withResolvers()
  const deployment = createSpeechDeployment({
    engine: app.speech,
    emit(status) {
      if (status.phase === "prompt")
        prompt.resolve(status)
    },
  })
  t.after(() => deployment.close())
  const pending = deployment.prepare()
  const state = await Promise.race([
    prompt.promise,
    pending.then(() => null),
  ])
  assert.equal(state?.required, true)
  assert.equal(state.ready, false)
  deployment.skip()
  await assert.rejects(pending, /取消/)
  assert.deepEqual(app.requests, [])
  assert.deepEqual(app.commands, [])
})

test("settings and listening tasks share one verification and recheck account ownership", async (t) => {
  const release = Promise.withResolvers()
  let current = true
  let reads = 0
  const app = fixture(t, {
    async digestOf(file) {
      if (file.endsWith(".bin"))
        reads++
      await release.promise
      return modelModule.modelSpec.digest
    },
  })
  const deployment = createSpeechDeployment({ engine: app.speech })
  t.after(() => deployment.close())
  const view = deployment.inspect()
  const first = deployment.prepare(() => {}, () => {
    if (!current)
      throw new Error("account changed")
  })
  const second = deployment.prepare()
  current = false
  release.resolve()
  await assert.rejects(first, /account changed/)
  assert.equal((await view).ready, true)
  await second
  await app.speech.prepare()
  assert.equal(reads, 1)
  assert.deepEqual(app.requests, [])
  fs.truncateSync(path.join(app.runtime, "ggml-small.en.bin"), 0)
  assert.equal((await deployment.inspect()).ready, false)
})

test("an already cancelled transcription does not read cache, prepare, or fetch", async (t) => {
  const app = fixture(t, { digestOf: unexpected })
  const reason = new Error("fixture account changed")
  await assert.rejects(
    app.speech.transcribe(audioUrl, unexpected, {
      signal: AbortSignal.abort(reason),
    }),
    error => error === reason,
  )
  assert.equal(app.cacheReads, 0)
  assert.deepEqual(app.requests, [])
  assert.deepEqual(app.work(), [])
})

test("a renewed signature shares work and progress while other clips stay independent", async (t) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const first = `${audioUrl}?token=old&part=1`
  const renewed = `${audioUrl}?part=1&signature=renewed`
  const other = `${audioUrl}?part=2`
  const app = fixture(t, {
    expectedUrl: [first, other],
    async fetcher() {
      started.resolve()
      await release.promise
      return new Response("synthetic audio")
    },
    command: finishCommand,
  })
  const original = []
  const joined = []
  const a = app.speech.transcribe(first, (...progress) => original.push(progress))
  await started.promise
  const b = app.speech.transcribe(renewed, (...progress) => joined.push(progress))
  const c = app.speech.transcribe(other)
  assert.deepEqual(joined, [
    ["正在下载听力音频"],
  ])
  release.resolve()
  assert.deepEqual(await Promise.all([a, b, c]), [transcript, transcript, transcript])
  assert.deepEqual(joined, original)
  assert.ok(joined.some(([, progress]) => progress?.done > 0))
  assert.equal(joined.at(-1)[0], "转写听力音频")
  assert.equal(await app.speech.transcribe(renewed), transcript)
  assert.equal(app.requests.length, 2)
  assert.equal(app.commands.filter(step => step === "converter").length, 2)
  assert.equal(app.commands.filter(step => step === "avx2").length, 2)
  assert.equal(app.cache.length, 2)
  assert.equal(new Set(app.cache.map(([key]) => key)).size, 2)
  assert.deepEqual(app.work(), [])
})

test("one caller cancelling or throwing leaves another caller's recording running", async (t) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const controller = new AbortController()
  const reason = new Error("withdrawn")
  const app = fixture(t, {
    async fetcher() {
      started.resolve()
      await release.promise
      return new Response("synthetic audio")
    },
    command: finishCommand,
  })
  const stages = []
  const first = app.speech.transcribe(audioUrl, stage => stages.push(stage), { signal: controller.signal })
  const remaining = app.speech.transcribe(audioUrl)
  await started.promise
  const broken = app.speech.transcribe(audioUrl, () => {
    throw new Error("stale progress handler")
  })
  await assert.rejects(broken, /stale progress handler/)
  controller.abort(reason)
  await assert.rejects(first, error => error === reason)
  assert.equal(app.requests[0].signal.aborted, false)
  release.resolve()
  assert.equal(await remaining, transcript)
  assert.deepEqual(stages, ["正在下载听力音频"])
  assert.equal(app.requests.length, 1)
  assert.deepEqual(app.commands, ["converter", "avx2"])
  assert.equal(app.cache.length, 1)
  assert.deepEqual(app.work(), [])
})

test("the last withdrawal releases the key before cleanup and cannot remove a retry", async (t) => {
  const started = [
    Promise.withResolvers(),
    Promise.withResolvers(),
  ]
  const release = [
    Promise.withResolvers(),
    Promise.withResolvers(),
  ]
  let attempt = 0
  const app = fixture(t, {
    async fetcher({ signal }) {
      const index = attempt++
      started[index].resolve()
      await release[index].promise
      signal.throwIfAborted()
      return new Response("synthetic audio")
    },
    command: finishCommand,
  })
  const a = new AbortController()
  const b = new AbortController()
  const first = app.speech.transcribe(audioUrl, undefined, { signal: a.signal })
  const second = app.speech.transcribe(audioUrl, undefined, { signal: b.signal })
  await started[0].promise
  a.abort(new Error("first left"))
  b.abort(new Error("second left"))
  const stopped = Promise.all([
    assert.rejects(first, /first left/),
    assert.rejects(second, /second left/),
  ])
  assert.equal(app.requests[0].signal.aborted, true)
  const retry = app.speech.transcribe(audioUrl)
  await started[1].promise
  release[0].resolve()
  await stopped
  assert.equal(app.work().length, 1)
  const joined = app.speech.transcribe(audioUrl)
  release[1].resolve()
  assert.deepEqual(await Promise.all([retry, joined]), [transcript, transcript])
  assert.equal(app.requests.length, 2)
  assert.deepEqual(app.commands, ["converter", "avx2"])
  assert.equal(app.cache.length, 1)
  assert.deepEqual(app.work(), [])
})

test("a failed shared download can be retried with no stale cache or work files", async (t) => {
  let failed = false
  const app = fixture(t, {
    fetcher() {
      if (failed)
        return new Response("synthetic audio")
      failed = true
      return new Response(null, { status: 503 })
    },
    command: finishCommand,
  })
  await Promise.all([
    assert.rejects(app.speech.transcribe(audioUrl), /下载失败/),
    assert.rejects(app.speech.transcribe(audioUrl), /下载失败/),
  ])
  assert.equal(app.requests.length, 1)
  assert.deepEqual(app.cache, [])
  assert.deepEqual(app.work(), [])
  assert.equal(await app.speech.transcribe(audioUrl), transcript)
  assert.equal(app.requests.length, 2)
  assert.equal(app.cache.length, 1)
})

test("a late result cannot be stored after an account switch or shared with the new owner", async (t) => {
  let owner = "first"
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const app = fixture(t, {
    scope: () => owner,
    async fetcher() {
      started.resolve()
      await release.promise
      return new Response("synthetic audio")
    },
    command: finishCommand,
  })
  const old = app.speech.transcribe(audioUrl)
  await started.promise
  owner = "second"
  const next = app.speech.transcribe(audioUrl)
  release.resolve()
  await assert.rejects(old, /账号已变更/)
  assert.equal(await next, transcript)
  assert.equal(app.requests.length, 2)
  assert.equal(app.cache.length, 1)
  assert.match(app.cache[0][0], /^second:/)
  assert.deepEqual(app.work(), [])
})

test("cancelling one transcription stops waiting without interrupting shared preparation", async (t) => {
  const checked = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const digestOf = () => {
    checked.resolve()
    return finish.promise
  }
  const app = fixture(t, { digestOf })
  const shared = app.speech.prepare()
  await checked.promise
  const controller = new AbortController()
  const reason = new Error("fixture account changed")
  const pending = app.speech.transcribe(audioUrl, unexpected, { signal: controller.signal })
  try {
    controller.abort(reason)
    await assert.rejects(pending, error => error === reason)
    assert.deepEqual(app.requests, [])
  }
  finally {
    finish.resolve(modelModule.modelSpec.digest)
  }
  assert.equal((await shared).converter, converter)
})

test(
  "cancelling a streamed download closes the body and removes staged audio",
  { timeout: 5000 },
  async (t) => {
    const streaming = Promise.withResolvers()
    const controller = new AbortController()
    let bodyCancelled = false
    const app = fixture(t, {
      fetcher: () =>
        new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(Buffer.from("synthetic audio prefix"))
            },
            cancel() {
              bodyCancelled = true
            },
          }),
        ),
    })
    const reason = new Error("fixture account changed")
    const pending = app.speech.transcribe(
      audioUrl,
      (_label, progress) => {
        if (progress?.done)
          streaming.resolve()
      },
      { signal: controller.signal },
    )
    const rejected = assert.rejects(pending, error => error === reason)
    await Promise.race([streaming.promise, rejected])
    controller.abort(reason)
    await rejected
    assert.equal(app.requests[0].signal.aborted, true)
    assert.equal(bodyCancelled, true)
    assert.deepEqual(app.commands, [])
    assert.deepEqual(app.cache, [])
    assert.deepEqual(app.work(), [])
  },
)

for (const phase of ["converter", "avx2"]) {
  test(
    `cancellation stops the running ${phase} process without a fallback`,
    { timeout: 5000 },
    async (t) => {
      const spawned = Promise.withResolvers()
      const closed = Promise.withResolvers()
      const controller = new AbortController()
      let child, childSignal
      const app = fixture(t, {
        command(file, _args, options, callback) {
          assert.equal(options.signal.aborted, false)
          if (phase === "avx2" && file === converter) {
            callback(null, "")
            return
          }
          assert.equal(file === converter
            ? "converter"
            : path.basename(path.dirname(file)), phase)
          childSignal = options.signal
          child = execFile(
            process.execPath,
            ["-e", "setInterval(() => {}, 1000)"],
            options,
            callback,
          )
          child.once("spawn", spawned.resolve)
          child.once("close", closed.resolve)
          return child
        },
      })
      t.after(() => child?.kill())
      const reason = new Error("fixture account changed")
      const pending = app.speech.transcribe(audioUrl, undefined, { signal: controller.signal })
      const rejected = assert.rejects(pending, error => error === reason)
      await Promise.race([spawned.promise, rejected])
      controller.abort(reason)
      await rejected
      await closed.promise
      assert.equal(childSignal.reason, reason)
      assert.deepEqual(app.commands, phase === "converter"
        ? ["converter"]
        : ["converter", "avx2"])
      assert.deepEqual(app.cache, [])
      assert.deepEqual(app.work(), [])
    },
  )
}

test("a completed child cannot write transcript cache after cancellation", async (t) => {
  const controller = new AbortController()
  const reason = new Error("fixture account changed")
  const app = fixture(t, {
    command(file, args, options, callback) {
      if (file !== converter) {
        writeTranscript(args, options)
        controller.abort(reason)
      }
      callback(null, "")
    },
  })
  await assert.rejects(
    app.speech.transcribe(audioUrl, undefined, { signal: controller.signal }),
    error => error === reason,
  )
  assert.deepEqual(app.commands, ["converter", "avx2"])
  assert.deepEqual(app.cache, [])
  assert.deepEqual(app.work(), [])
})

test("an ordinary child failure still falls back and successful transcription is cached", async (t) => {
  const app = fixture(t, {
    command(file, args, options, callback) {
      assert.equal(options.signal.aborted, false)
      if (path.basename(path.dirname(file)) === "avx2") {
        callback(new Error("fixture primary failed"))
        return
      }
      if (file !== converter)
        writeTranscript(args, options)
      callback(null, "")
    },
  })
  assert.equal(await app.speech.transcribe(audioUrl), transcript)
  assert.deepEqual(app.commands, ["converter", "avx2", "portable"])
  assert.deepEqual(
    app.cache.map(([, text]) => text),
    [transcript],
  )
  assert.deepEqual(app.work(), [])
})

test("Unicode profile paths stay out of converter and recognizer arguments, including fallback", async (t) => {
  const folders = new Set()
  const app = fixture(t, {
    unicodePath: true,
    command(file, args, options, callback) {
      const { cwd } = options
      folders.add(cwd)
      assert.match(cwd, /听力 测试-/)
      assert.equal(path.dirname(cwd), path.join(app.runtime, "work"))
      assert.ok(args.every(value => /^[\x20-\x7E]+$/.test(value)))
      if (file === converter) {
        assert.equal(args[args.indexOf("-i") + 1], "input.mp3")
        assert.equal(args.at(-1), "audio.wav")
        fs.copyFileSync(path.join(cwd, "input.mp3"), path.join(cwd, "audio.wav"))
      }
      else {
        assert.equal(
          path.resolve(cwd, args[args.indexOf("-m") + 1]),
          path.join(app.runtime, "ggml-small.en.bin"),
        )
        assert.equal(
          fs.readFileSync(path.resolve(cwd, args[args.indexOf("-f") + 1]), "utf8"),
          "synthetic audio",
        )
        if (path.basename(path.dirname(file)) === "avx2") {
          callback(new Error("primary failed"))
          return
        }
        writeTranscript(args, options)
      }
      callback(null, "")
    },
  })
  assert.equal(await app.speech.transcribe(audioUrl), transcript)
  assert.equal(folders.size, 1)
  assert.deepEqual(app.commands, ["converter", "avx2", "portable"])
  assert.deepEqual(app.work(), [])
})

test("M4A and extensionless links convert locally and pass only mono WAV to the recognizer", async (t) => {
  for (const suffix of [
    ".m4a?token=temporary",
    ".AAC",
    ".opus",
    "",
    ".%20unusual",
  ]) {
    await t.test(suffix || "extensionless", async (sub) => {
      const expectedUrl = `https://mock.yuketang.cn/listening${suffix}`
      let decoded = 0
      const app = fixture(sub, {
        expectedUrl,
        ffmpeg: null,
        async decodeAudio(input, output, { signal }) {
          assert.equal(signal.aborted, false)
          assert.equal(fs.readFileSync(input, "utf8"), "synthetic audio")
          assert.match(path.basename(input), /^input\.(m4a|aac|opus|bin)$/)
          fs.writeFileSync(output, "decoded")
          decoded++
        },
        command(file, args, options, callback) {
          assert.notEqual(file, converter)
          const input = args[args.indexOf("-f") + 1]
          assert.equal(path.basename(input), "audio.wav")
          assert.equal(fs.readFileSync(path.resolve(options.cwd, input), "utf8"), "decoded")
          writeTranscript(args, options)
          callback(null, "")
        },
      })
      assert.equal(await app.speech.transcribe(expectedUrl), transcript)
      assert.equal(decoded, 1)
      assert.deepEqual(app.commands, ["avx2"])
      assert.deepEqual(
        app.cache.map(([, text]) => text),
        [transcript],
      )
      assert.deepEqual(app.work(), [])
    })
  }
})

test("cancellation during local decoding removes partial audio and never starts the recognizer", async (t) => {
  const expectedUrl = "https://mock.yuketang.cn/test.m4a"
  const controller = new AbortController()
  const reason = new Error("account changed")
  const app = fixture(t, {
    expectedUrl,
    ffmpeg: null,
    decodeAudio: async (_input, output, { signal }) => {
      assert.equal(signal.aborted, false)
      fs.writeFileSync(output, "partial audio")
      controller.abort(reason)
      assert.equal(signal.reason, reason)
      signal.throwIfAborted()
    },
  })
  await assert.rejects(
    app.speech.transcribe(expectedUrl, undefined, { signal: controller.signal }),
    e => e === reason,
  )
  assert.deepEqual(app.commands, [])
  assert.deepEqual(app.cache, [])
  assert.deepEqual(app.work(), [])
})

test("a decoder failure is visible and leaves no raw or partially converted recording", async (t) => {
  const expectedUrl = "https://mock.yuketang.cn/test.m4a"
  const app = fixture(t, {
    expectedUrl,
    ffmpeg: null,
    decodeAudio: async (_input, output) => {
      fs.writeFileSync(output, "partial audio")
      throw new Error("无法解码这段听力录音")
    },
  })
  await assert.rejects(app.speech.transcribe(expectedUrl), /无法解码这段听力录音/)
  assert.deepEqual(app.commands, [])
  assert.deepEqual(app.cache, [])
  assert.deepEqual(app.work(), [])
})

test("native input formats do not launch an extra decoder and FFmpeg is restricted to local files", async (t) => {
  for (const external of [false, true]) {
    await t.test(external ? "FFmpeg" : "native", async (sub) => {
      const app = fixture(sub, {
        ffmpeg: external ? converter : null,
        decodeAudio: unexpected,
        command(file, args, options, callback) {
          if (file === converter) {
            const index = args.indexOf("-protocol_whitelist")
            assert.ok(index >= 0 && index < args.indexOf("-i"))
            assert.equal(args[index + 1], "file")
          }
          else {
            assert.equal(
              path.basename(args[args.indexOf("-f") + 1]),
              external ? "audio.wav" : "input.mp3",
            )
            writeTranscript(args, options)
          }
          callback(null, "")
        },
      })
      assert.equal(await app.speech.transcribe(audioUrl), transcript)
      assert.deepEqual(app.commands, external
        ? ["converter", "avx2"]
        : ["avx2"])
    })
  }
})

test("extra course audio types are scoped to the original trusted media hosts", () => {
  const { audioSources } = require(speechModule)
  const base = "https://qn-c27.xuetangx.com/"
  const valid = ["a.flac", "b.aac?part=1", "c.opus"].map(name => base + name)
  const body = [...valid, `${base}ignore.mp3.png`, "https://example.invalid/a.aac"].join(" ")
  assert.deepEqual(
    audioSources([
      {
        raw: { Body: body },
      },
    ]),
    valid,
  )
})
