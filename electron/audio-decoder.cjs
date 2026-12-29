"use strict"

const fs = require("node:fs/promises")
const path = require("node:path")

const maxSamples = 16000 * 60 * 45
const maxBytes = 64 * 1024 * 1024
const invalidAudio = () => new Error("无法解码这段听力录音，请检查格式或安装 FFmpeg")

function waveHeader(size) {
  const header = Buffer.alloc(44)
  header.write("RIFF", 0)
  header.writeUInt32LE(size + 36, 4)
  header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36)
  header.writeUInt32LE(size, 40)
  return header
}

async function decodeAudio(input, output, { signal } = {}) {
  signal?.throwIfAborted()
  const { size } = await fs.stat(input)
  if (size <= 0 || size > maxBytes)
    throw new Error("听力录音为空或超过 64 MB，请检查文件或安装 FFmpeg")
  const data = await fs.readFile(input, { signal })
  signal?.throwIfAborted()
  const { BrowserWindow } = require("electron")
  const window = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 1,
    height: 1,
    focusable: false,
    webPreferences: {
      partition: "audio-decoder",
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      devTools: false,
      preload: path.join(__dirname, "audio-preload.cjs"),
    },
  })
  const view = window.webContents
  const result = Promise.withResolvers()
  const abort = () => result.reject(signal.reason)
  const failed = () => result.reject(invalidAudio())
  const timer = setTimeout(() => result.reject(new Error("听力录音解码超时")), 120000)
  try {
    signal?.addEventListener("abort", abort, { once: true })
    view.setWindowOpenHandler(() => ({ action: "deny" }))
    view.on("will-navigate", event => event.preventDefault())
    view.once("render-process-gone", failed)
    window.once("closed", failed)
    view.ipc.once("recording-pcm", (event, value) => {
      if (
        event.senderFrame !== view.mainFrame
        || !(value instanceof Int16Array)
        || !value.length
        || value.length > maxSamples
      ) {
        return failed()
      }
      result.resolve(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    })
    const page = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`
    view
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
      .then(() => {
        if (!view.isDestroyed())
          view.send("decode-recording", data, maxSamples)
      })
      .catch(failed)
    const pcm = await result.promise
    signal?.throwIfAborted()
    await fs.writeFile(output, [
      waveHeader(pcm.length),
      pcm,
    ], { flag: "wx", signal })
  }
  finally {
    signal?.removeEventListener("abort", abort)
    clearTimeout(timer)
    if (!window.isDestroyed())
      window.destroy()
  }
}
module.exports = { decodeAudio, waveHeader }
