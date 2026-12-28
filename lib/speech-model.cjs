const crypto = require("node:crypto")
const fs = require("node:fs")
const { Readable, Transform, Writable } = require("node:stream")
const { pipeline } = require("node:stream/promises")
const { setTimeout: delay } = require("node:timers/promises")

// Public LFS pointer: https://huggingface.co/ggerganov/whisper.cpp/raw/main/ggml-small.en.bin
const modelSpec = {
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin",
  digest: "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d",
  bytes: 487614201,
}
async function digestOf(file) {
  const hash = crypto.createHash("sha256")
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

const blockSize = 8 * 1024 * 1024
async function downloadSpeechModel(
  file,
  fetcher,
  notify,
  {
    spec = modelSpec,
    chunkBytes = blockSize,
    retryMs = 1000,
    parallel = spec.bytes >= 2 * blockSize,
  } = {},
) {
  const partial = `${file}.part`
  const valid = async path =>
    (await fs.promises.stat(path).catch(() => null))?.size === spec.bytes
    && (await digestOf(path)) === spec.digest
  if (await valid(file))
    return
  const size = async () => (await fs.promises.stat(partial).catch(() => null))?.size || 0
  if ((await size()) > spec.bytes)
    await fs.promises.unlink(partial)
  let lastNotice = 0
  let lastProgress = 0
  let failures = 0
  function report(done, force = false) {
    const now = Date.now()
    if (done < lastProgress || (!force && now - lastNotice < 350))
      return
    lastNotice = now
    lastProgress = done
    notify(done, spec.bytes)
  }
  // The first stream owns the contiguous .part file. After a verified 206,
  // at most one more block is read ahead, in memory, never into a sparse file.
  async function transfer(
    from,
    to,
    { ahead = false, controller = new AbortController(), onRange, onProgress },
  ) {
    const idle = setTimeout(() => controller.abort(), 90000)
    idle.unref?.()
    try {
      const response = await fetcher(spec.url, {
        headers: { Range: `bytes=${from}-${to}` },
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Object.assign(new Error("听力模型下载失败，请重试"), {
          retry: response.status >= 500,
        })
      }
      const ranged = response.status === 206
      if (ranged && response.headers.get("content-range") !== `bytes ${from}-${to}/${spec.bytes}`) {
        await response.body.cancel()
        throw new Error("听力模型续传位置异常，请重试")
      }
      if (ahead && !ranged) {
        await response.body.cancel()
        return null
      }
      if (ranged)
        onRange?.()
      let done = ranged ? from : 0
      const end = ranged
        ? to + 1
        : spec.bytes
      const meter = new Transform({
        transform(chunk, _encoding, next) {
          idle.refresh()
          done += chunk.length
          if (done > end)
            return next(new Error("听力模型下载大小异常"))
          try {
            onProgress(done)
          }
          catch (error) {
            return next(error)
          }
          next(null, chunk)
        },
      })
      const bytes = ahead
        ? Buffer.alloc(end - from)
        : null
      let offset = 0
      const destination = ahead
        ? new Writable({
            write(chunk, _encoding, next) {
              offset += chunk.copy(bytes, offset)
              next()
            },
          })
        : fs.createWriteStream(partial, {
            flags: ranged && from
              ? "a"
              : "w",
          })
      await pipeline(Readable.fromWeb(response.body), meter, destination, {
        signal: controller.signal,
      })
      if (done !== end || (ahead && offset !== bytes.length))
        throw Object.assign(new Error("听力模型下载中断，请重试"), { retry: true })
      return bytes
    }
    catch (error) {
      if (controller.signal.aborted)
        throw Object.assign(new Error("听力模型下载超时，请重试"), { retry: true })
      throw error
    }
    finally {
      clearTimeout(idle)
    }
  }
  while (true) {
    const from = await size()
    if (from >= spec.bytes)
      break
    const to = Math.min(spec.bytes - 1, from + chunkBytes - 1)
    let ahead
    let stop
    let stored = from
    let extra = 0
    const progress = () => report(Math.min(spec.bytes - 1, stored + extra))
    try {
      await transfer(from, to, {
        onProgress(done) {
          stored = done
          progress()
        },
        onRange() {
          if (!parallel || chunkBytes > blockSize || to + 1 >= spec.bytes)
            return
          stop = new AbortController()
          ahead = transfer(to + 1, Math.min(spec.bytes - 1, to + chunkBytes), {
            ahead: true,
            controller: stop,
            onProgress(done) {
              extra = done - to - 1
              progress()
            },
          }).catch(error => ({ error }))
        },
      })
      if (ahead) {
        const result = await ahead
        if (!result || result.error)
          parallel = false
        if (result?.error)
          throw result.error
        if (result)
          await fs.promises.appendFile(partial, result)
      }
      report(await size(), true)
      failures = 0
    }
    catch (error) {
      if (ahead) {
        stop.abort()
        await ahead
        parallel = false
      }
      const transient
        = error.retry
          || error.name === "AbortError"
          || error instanceof TypeError
          || ["ECONNRESET", "ETIMEDOUT", "EPIPE"].includes(error.code)
      if (!transient)
        throw error
      if ((await size()) > from)
        failures = 0
      if (++failures > 3)
        throw error
      await delay(retryMs * failures)
    }
  }
  if (!(await valid(partial))) {
    await fs.promises.unlink(partial).catch(() => {})
    throw new Error("听力模型校验失败，请重新部署")
  }
  await fs.promises.rename(partial, file)
}
module.exports = { modelSpec, digestOf, downloadSpeechModel }
