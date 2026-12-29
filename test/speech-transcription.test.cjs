const assert = require("node:assert/strict")
const childProcess = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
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

function fixture(
  t,
  {
    fetcher,
    command = unexpected,
    digestOf,
    expectedUrl = audioUrl,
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
      assert.equal(url, expectedUrl)
      requests.push(options)
      return fetcher
        ? fetcher(options)
        : new Response("synthetic audio")
    },
    cache: {
      scope: () => {
        cacheReads++
        return "fixture-account"
      },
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
      let child
      const app = fixture(t, {
        command(file, _args, options, callback) {
          assert.equal(options.signal, controller.signal)
          if (phase === "avx2" && file === converter) {
            callback(null, "")
            return
          }
          assert.equal(file === converter
            ? "converter"
            : path.basename(path.dirname(file)), phase)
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
      assert.equal(options.signal, undefined)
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
          assert.equal(signal, undefined)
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
      assert.equal(signal, controller.signal)
      fs.writeFileSync(output, "partial audio")
      controller.abort(reason)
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
