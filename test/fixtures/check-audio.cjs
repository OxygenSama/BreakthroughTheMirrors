"use strict"

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { app, BrowserWindow } = require("electron")
const { decodeAudio, waveHeader } = require("../../electron/audio-decoder.cjs")

function stereoFixture() {
  const rate = 44100
  const frames = rate / 5
  const samples = Buffer.alloc(frames * 4)
  for (let i = 0; i < frames; i++) samples.writeInt16LE(12000, i * 4)
  const header = waveHeader(samples.length)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 4, 28)
  header.writeUInt16LE(4, 32)
  return Buffer.concat([header, samples])
}

app.disableHardwareAcceleration()
app.on("window-all-closed", () => {})
app
  .whenReady()
  .then(async () => {
    const root = app.getPath("userData")
    const input = path.join(root, "source.bin")
    const output = path.join(root, "output.wav")
    const failed = path.join(root, "unexpected.wav")
    let visible = 0
    let decodedWindows = 0
    app.on("browser-window-created", (_event, win) => {
      decodedWindows++
      if (win.isVisible())
        visible++
      win.on("show", () => visible++)
      win.webContents.session.webRequest.onBeforeRequest((details, reply) => {
        reply({ cancel: !details.url.startsWith("data:") })
      })
    })
    fs.writeFileSync(input, stereoFixture())
    await decodeAudio(input, output)
    const data = fs.readFileSync(output)
    const length = data.length - 44
    assert.equal(data.toString("ascii", 0, 4), "RIFF")
    assert.equal(data.toString("ascii", 8, 16), "WAVEfmt ")
    assert.equal(data.readUInt32LE(4), data.length - 8)
    assert.equal(data.readUInt16LE(20), 1)
    assert.equal(data.readUInt16LE(22), 1)
    assert.equal(data.readUInt32LE(24), 16000)
    assert.equal(data.readUInt16LE(34), 16)
    assert.equal(data.readUInt32LE(40), length)
    assert.ok(Math.abs(length / 2 - 3200) < 3)
    assert.ok(Math.abs(data.readInt16LE(44 + 3000) - 6000) < 20)
    assert.equal(BrowserWindow.getAllWindows().length, 0)

    const control = new AbortController()
    const reason = new Error("cancel")
    app.once("browser-window-created", () => queueMicrotask(() => control.abort(reason)))
    await assert.rejects(
      decodeAudio(input, failed, { signal: control.signal }),
      e => e === reason,
    )
    await assert.rejects(
      decodeAudio(input, failed, { signal: control.signal }),
      e => e === reason,
    )
    fs.writeFileSync(input, "invalid")
    await assert.rejects(decodeAudio(input, failed), /无法解码/)
    fs.truncateSync(input, 0)
    await assert.rejects(decodeAudio(input, failed), /为空/)
    fs.truncateSync(input, 64 * 1024 * 1024 + 1)
    await assert.rejects(decodeAudio(input, failed), /超过 64 MB/)
    assert.equal(fs.existsSync(failed), false)
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    assert.equal(visible, 0)
    assert.equal(decodedWindows, 3)
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
