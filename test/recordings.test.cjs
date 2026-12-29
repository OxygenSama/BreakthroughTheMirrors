"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const { isListening, isListeningCover } = require("../lib/assignment-kind.cjs")
const { audioSources, fetchRecording } = require("../lib/recordings.cjs")

const host = "https://mock.yuketang.cn/"

test("ordinary media, disclaimed sections and negative titles do not request a listening model", () => {
  for (const title of [
    "期末练习（不含听力）",
    "单词练习 · 无听力",
    "本次不考听力",
    "Reading without listening",
    "No listening section",
  ]) {
    assert.equal(isListeningCover({ title }), false, title)
  }
  const video = `<video><source type="video/mp4" src="${host}lecture.mp4"></video>`
  assert.equal(isListeningCover({ description: video }), false)
  const raw = {
    media: `${host}photo.jpg`,
    audio: { poster: `${host}cover.png` },
    sound: `${host}cover.jpg`,
    html: video,
  }
  assert.deepEqual(audioSources([
    { raw },
  ]), [])
  assert.equal(isListening({ title: "阅读练习" }, [
    { raw },
  ]), false)
})

test("recordings keep question order and accept nested and opaque CDN sources only with audio context", () => {
  const first = `${host}audio?id=8&clip=2`
  const second = `${host}track?id=5`
  const groupHtml = `<audio controls><source src="${first.replace("&", "&amp;")}"></audio>`
  const questions = [
    { groupHtml },
    {
      raw: {
        audio: { url: first },
      },
    },
    {
      raw: {
        attachments: [
          { mimeType: "audio/aac", src: second },
        ],
      },
    },
    {
      raw: {
        Body: `听录音 ${host}clip.mp3。`,
        audio: [
          { url: `${host}clip.mp3#t=1` },
        ],
      },
    },
    {
      raw: { sound: `${host}opaque`, media: `${host}other`, answer: `${host}private.mp3` },
    },
  ]
  assert.deepEqual(audioSources(questions), [
    first,
    second,
    `${host}clip.mp3`,
    `${host}opaque`,
  ])
  assert.ok(isListening({ title: "不含听力" }, questions))
  for (const title of [
    "单元听力",
    "听录音选择",
    "Listen and choose",
    "Listening comprehension",
  ]) {
    assert.equal(isListeningCover({ title }), true, title)
  }
})

test("the recording host policy covers every redirect and sends no credentials", async () => {
  const seen = []
  const fetcher = async (url, options) => {
    assert.equal(options.credentials, "omit")
    assert.equal(options.redirect, "manual")
    seen.push(url)
    if (seen.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: "/cdn/track" },
      })
    }
    if (seen.length === 2) {
      return new Response(null, {
        status: 307,
        headers: { location: "https://media.xuetangx.com/clip" },
      })
    }
    return new Response("local fixture")
  }
  const result = await fetchRecording(`${host}file.aac`, { fetcher })
  assert.equal(await result.text(), "local fixture")
  assert.deepEqual(seen, [`${host}file.aac`, `${host}cdn/track`, "https://media.xuetangx.com/clip"])
})

test("an off-platform recording, insecure redirect or redirect loop stops before another download", async () => {
  for (const location of [
    "https://example.invalid/a.mp3",
    "http://mock.yuketang.cn/data",
    "//mock.yuketang.cn.example.invalid/data",
    "https://mock.yuketang.cn:8443/abc",
  ]) {
    let calls = 0
    const fetcher = async () => {
      calls++
      return new Response(null, {
        status: 302,
        headers: { location },
      })
    }
    await assert.rejects(fetchRecording(`${host}file.aac`, { fetcher }), /录音地址不可用/)
    await assert.rejects(fetchRecording(location, { fetcher }), /录音地址不可用/)
    assert.equal(calls, 1)
  }
  let requests = 0
  await assert.rejects(
    fetchRecording(`${host}loop`, {
      fetcher: async () => {
        requests++
        return new Response(null, {
          status: 302,
          headers: { location: "/loop" },
        })
      },
    }),
    /录音地址不可用/,
  )
  assert.equal(requests, 5)
})
