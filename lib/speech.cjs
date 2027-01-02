const { execFile, execFileSync } = require("node:child_process")
const crypto = require("node:crypto")
const { addAbortListener } = require("node:events")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { Readable, Transform } = require("node:stream")
const { pipeline } = require("node:stream/promises")
const { promisify } = require("node:util")

const run = promisify(execFile)
const { audioSources, fetchRecording } = require("./recordings.cjs")
const { engineFiles, stamp, verify, installEngine } = require("./speech-engine.cjs")
const { modelSpec, digestOf, downloadSpeechModel } = require("./speech-model.cjs")

function audioCacheKey(url) {
  const u = new URL(url)
  for (const key of [
    ...u.searchParams.keys(),
  ]) {
    if (
      /^(?:token|sign|signature|expires?|auth_key|x-oss-(?:signature|expires|credential|date|security-token))$/i.test(
        key,
      )
    ) {
      u.searchParams.delete(key)
    }
  }
  u.searchParams.sort()
  return crypto.createHash("sha256").update(u.href).digest("hex")
}
function createSpeech({
  directory,
  speechFolder = "PojingSpeech",
  fetcher = fetch,
  ffmpeg,
  decodeAudio,
  cache = null,
} = {}) {
  const root = path.resolve(directory)
  const executionRoot = /[^\x00-\x7F]/.test(root)
    ? path.join(process.env.LOCALAPPDATA || os.tmpdir(), speechFolder)
    : path.join(root, "runtime")
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(executionRoot, { recursive: true })
  let preparing, preparationProgress
  const preparationListeners = new Set()
  const transcriptions = new Map()
  const currentOwner = () => cache?.scope?.() || ""
  const portableModel = path.join(executionRoot, "ggml-small.en.bin")
  const binaries = engineFiles(executionRoot)
  const modelFiles = [
    { file: portableModel, ...modelSpec },
  ]
  const installation = [
    ...binaries,
    ...modelFiles,
  ]
  let installedStamp, inspecting
  function isReady() {
    const current = stamp(installation)
    return !!current && (installedStamp === undefined || current === installedStamp)
  }
  // A matching length is enough for a fast startup hint, never for opening a
  // timed paper. Share one read-only verification and reuse it until a file changes.
  async function verifyInstalled() {
    const current = isReady()
    if (!current || installedStamp)
      return current
    if (!inspecting) {
      inspecting = verify(installation, digestOf)
        .catch(() => null)
        .then((verified) => {
          if (installedStamp === undefined)
            installedStamp = verified
          return isReady()
        })
        .finally(() => {
          inspecting = null
        })
    }
    return inspecting
  }
  async function download(url, file, digest, onProgress, { signal, recording = false } = {}) {
    signal?.throwIfAborted()
    if (fs.existsSync(file) && (!digest || (await digestOf(file)) === digest))
      return
    const timeout = AbortSignal.timeout(600000)
    const transferSignal = signal
      ? AbortSignal.any([signal, timeout])
      : timeout
    const response = recording
      ? await fetchRecording(url, { fetcher, signal: transferSignal })
      : await fetcher(url, { signal: transferSignal })
    if (!response.ok || !response.body)
      throw new Error("听力组件下载失败")
    const partial = `${file}.part`
    const hash = digest
      ? crypto.createHash("sha256")
      : null
    const total = Number(response.headers.get("content-length")) || null
    let size = 0
    let lastNotice = 0
    const progress = new Transform({
      transform(chunk, _encoding, next) {
        size += chunk.length
        if (size > 700 * 1024 * 1024)
          return next(new Error("听力文件过大"))
        hash?.update(chunk)
        const current = Date.now()
        if (onProgress && (current - lastNotice >= 350 || size === total)) {
          lastNotice = current
          try {
            onProgress(size, total)
          }
          catch (error) {
            return next(error)
          }
        }
        next(null, chunk)
      },
    })
    try {
      // A Node readable lets pipeline cancel the web stream even while a read is pending.
      const input = signal
        ? Readable.fromWeb(response.body)
        : response.body
      await pipeline(
        input,
        progress,
        fs.createWriteStream(partial),
        signal
          ? { signal: transferSignal }
          : {},
      )
      signal?.throwIfAborted()
      if (hash && hash.digest("hex") !== digest)
        throw new Error("听力组件校验失败")
      await fs.promises.rename(partial, file)
    }
    catch (error) {
      await fs.promises.unlink(partial).catch(() => {})
      throw error
    }
  }
  function find(dir, name, depth = 0) {
    if (depth > 4 || !fs.existsSync(dir))
      return null
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isFile() && entry.name === name)
        return file
      if (entry.isDirectory()) {
        const result = find(file, name, depth + 1)
        if (result)
          return result
      }
    }
    return null
  }
  function converterPath() {
    if (ffmpeg !== undefined)
      return ffmpeg
    try {
      const exe = execFileSync("where.exe", ["ffmpeg.exe"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      })
        .trim()
        .split(/\r?\n/)
        .find(file => fs.existsSync(file) && fs.statSync(file).size > 0)
      if (exe)
        return exe
    }
    catch {}
    const packages = path.join(process.env.LOCALAPPDATA || root, "Microsoft", "WinGet", "Packages")
    if (fs.existsSync(packages)) {
      for (const entry of fs.readdirSync(packages).filter(name => /ffmpeg/i.test(name))) {
        const exe = find(path.join(packages, entry), "ffmpeg.exe")
        if (exe)
          return exe
      }
    }
  }
  async function installOrRepair(notify) {
    let engineStamp = await verify(binaries, digestOf)
    if (!engineStamp) {
      notify("正在准备听力组件")
      engineStamp = await installEngine({
        root,
        files: binaries,
        download,
        run,
        find,
        notify,
        digestOf,
      })
    }
    let modelStamp = await verify(modelFiles, digestOf)
    if (!modelStamp) {
      const model = path.join(root, "ggml-small.en.bin")
      notify("正在下载听力模型")
      await downloadSpeechModel(model, fetcher, (done, total) =>
        notify("正在下载听力模型", { done, total }))
      notify("正在安装听力模型")
      const staged = `${portableModel}.part`
      try {
        await fs.promises.unlink(staged).catch(() => {})
        try {
          await fs.promises.link(model, staged)
        }
        catch {
          await fs.promises.copyFile(model, staged, fs.constants.COPYFILE_EXCL)
        }
        await fs.promises.rename(staged, portableModel)
      }
      finally {
        await fs.promises.unlink(staged).catch(() => {})
      }
      modelStamp = await verify(modelFiles, digestOf)
    }
    installedStamp = `${engineStamp}/${modelStamp}`
    if (!modelStamp || !isReady())
      throw new Error("听力模型部署不完整")
  }
  async function initialize(notify) {
    if (!installedStamp || !isReady())
      await installOrRepair(notify)
    return {
      cli: path.join(executionRoot, "avx2", "whisper-cli.exe"),
      fallback: path.join(executionRoot, "portable", "whisper-cli.exe"),
      model: portableModel,
      converter: converterPath(),
    }
  }
  async function prepare(notify = () => {}, { signal } = {}) {
    signal?.throwIfAborted()
    if (preparing && installedStamp && !isReady()) {
      preparing = null
      installedStamp = null
    }
    preparationListeners.add(notify)
    let abortListener
    try {
      if (!preparing) {
        preparing = initialize((...detail) => {
          preparationProgress = detail
          for (const listener of preparationListeners) {
            try {
              listener(...detail)
            }
            catch {
              preparationListeners.delete(listener)
            }
          }
        })
          .catch((error) => {
            preparing = null
            throw error
          })
          .finally(() => {
            preparationProgress = null
          })
      }
      else if (preparationProgress) {
        notify(...preparationProgress)
      }
      if (!signal)
        return await preparing
      // The caller can stop waiting for the shared deployment without cancelling it.
      const aborted = new Promise((_, reject) => {
        abortListener = addAbortListener(signal, () => reject(signal.reason))
      })
      return await Promise.race([preparing, aborted])
    }
    finally {
      abortListener?.[Symbol.dispose]()
      preparationListeners.delete(notify)
    }
  }
  async function transcribe(url, notify, { signal } = {}) {
    signal?.throwIfAborted()
    const owner = currentOwner()
    const key = `${owner}:${audioCacheKey(url)}`
    const cached = cache?.get?.(key)
    signal?.throwIfAborted()
    if (typeof cached === "string" && cached.length >= 15) {
      notify?.("已读取本机听力转写")
      signal?.throwIfAborted()
      return cached
    }

    let task = transcriptions.get(key)
    function release() {
      if (transcriptions.get(key) === task)
        transcriptions.delete(key)
    }
    if (!task) {
      const controller = new AbortController()
      task = {
        controller,
        listeners: new Set(),
      }
      transcriptions.set(key, task)
      const broadcast = (...detail) => {
        controller.signal.throwIfAborted()
        task.progress = detail
        for (const listener of task.listeners) listener(...detail)
        controller.signal.throwIfAborted()
      }
      task.promise = recognize(url, owner, key, broadcast, controller.signal).finally(release)
    }

    const { promise: cancelled, reject } = Promise.withResolvers()
    function detach(reason) {
      if (!task.listeners.delete(report))
        return
      if (task.listeners.size) {
        reject(reason)
      }
      else {
        // Let the last caller await cleanup, but a retry can start immediately.
        release()
        task.controller.abort(reason)
      }
    }
    function report(...detail) {
      try {
        notify?.(...detail)
      }
      catch (error) {
        detach(error)
      }
    }
    task.listeners.add(report)
    const abortListener = signal && addAbortListener(signal, () => detach(signal.reason))
    try {
      if (task.progress)
        report(...task.progress)
      const text = await Promise.race([task.promise, cancelled])
      signal?.throwIfAborted()
      return text
    }
    finally {
      abortListener?.[Symbol.dispose]()
      task.listeners.delete(report)
    }
  }
  async function recognize(url, owner, key, report, signal) {
    const { cli, fallback, model, converter } = await prepare(report, { signal })
    signal?.throwIfAborted()
    const workRoot = path.join(executionRoot, "work")
    const suffix = path.extname(new URL(url).pathname).toLowerCase()
    const extension = /^\.[a-z0-9]{1,8}$/.test(suffix)
      ? suffix
      : ".bin"
    fs.mkdirSync(workRoot, { recursive: true })
    const work = fs.mkdtempSync(path.join(workRoot, "audio-"))
    const input = path.join(work, `input${extension}`)
    const wav = path.join(work, "audio.wav")
    const output = path.join(work, "transcript")
    try {
      report("正在下载听力音频")
      await download(
        url,
        input,
        null,
        (done, total) => report("正在下载听力音频", { done, total }),
        { signal, recording: true },
      )
      report("转换听力音频")
      let source = input
      if (converter) {
        await run(
          converter,
          [
            "-nostdin",
            "-y",
            "-protocol_whitelist",
            "file",
            "-i",
            path.basename(input),
            "-ar",
            "16000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            path.basename(wav),
          ],
          {
            cwd: work,
            windowsHide: true,
            timeout: 180000,
            maxBuffer: 1024 * 1024,
            signal,
          },
        )
        source = wav
      }
      else if (![".mp3", ".wav", ".flac", ".ogg"].includes(extension)) {
        if (!decodeAudio)
          throw new Error("此听力格式需要音频转换组件 ffmpeg")
        await decodeAudio(input, wav, { signal })
        source = wav
      }
      report("转写听力音频")
      // Windows preserves Unicode in cwd, but the bundled CLI can lose it in argv.
      const args = [
        "-m",
        path.relative(work, model),
        "-f",
        path.basename(source),
        "-l",
        "en",
        "-otxt",
        "-of",
        path.basename(output),
        "-nt",
        "-np",
        "-t",
        String(Math.max(1, Math.min(8, os.cpus().length - 1))),
      ]
      const options = {
        cwd: work,
        windowsHide: true,
        timeout: 20 * 60 * 1000,
        maxBuffer: 2 * 1024 * 1024,
        signal,
      }
      try {
        await run(cli, args, options)
      }
      catch (error) {
        signal?.throwIfAborted()
        if (error.killed)
          throw new Error("听力音频转写超时")
        await run(fallback, args, options)
      }
      signal?.throwIfAborted()
      const text = (
        await fs.promises.readFile(`${output}.txt`, { encoding: "utf8", signal })
      ).trim()
      if (text.length < 15)
        throw new Error("听力转写未得到有效内容")
      signal?.throwIfAborted()
      if (currentOwner() !== owner)
        throw new Error("听力任务所属账号已变更")
      await cache?.set?.(key, text)
      signal?.throwIfAborted()
      return text
    }
    catch (error) {
      signal?.throwIfAborted()
      if (error.message?.includes("听力"))
        throw error
      throw new Error("听力音频转写失败")
    }
    finally {
      const target = path.resolve(work)
      if (target.startsWith(path.resolve(workRoot) + path.sep)) {
        await fs.promises
          .rm(target, {
            recursive: true,
            force: true,
            maxRetries: 3,
            retryDelay: 50,
          })
          .catch((error) => {
            if (!signal?.aborted)
              throw error
          })
      }
    }
  }
  return {
    prepare,
    transcribe,
    isReady,
    verifyInstalled,
  }
}
module.exports = { audioSources, createSpeech }
