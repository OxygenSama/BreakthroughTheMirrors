"use strict"

const { ipcRenderer } = require("electron")

// The empty decoder window receives only audio bytes. Downmix and resample
// locally, without starting audio playback or loading a page from the network.
ipcRenderer.once("decode-recording", async (_event, bytes, maxSamples) => {
  try {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const pcm = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(buffer)
    if (
      pcm.sampleRate !== 16000
      || !pcm.length
      || pcm.length > maxSamples
      || !pcm.numberOfChannels
    ) {
      ipcRenderer.send("recording-pcm", null)
      return
    }
    const channels = Array.from({ length: pcm.numberOfChannels }, (_, n) => pcm.getChannelData(n))
    const samples = new Int16Array(pcm.length)
    for (let i = 0; i < samples.length; ++i) {
      let sum = 0
      for (const data of channels) sum += data[i]
      const value = Math.max(-1, Math.min(1, sum / channels.length))
      samples[i] = Math.round(value * (value < 0
        ? 32768
        : 32767))
    }
    ipcRenderer.send("recording-pcm", samples)
  }
  catch {
    ipcRenderer.send("recording-pcm", null)
  }
})
