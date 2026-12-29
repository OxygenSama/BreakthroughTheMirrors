"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { temporaryProfile, runDesktop } = require("./fixtures/desktop.cjs")

const windows = { skip: process.platform !== "win32" }
let snapshot
test.before((t) => {
  if (windows.skip)
    return
  const profile = temporaryProfile(t)
  runDesktop(profile, "check-api-layout.cjs", {
    args: ["--force-device-scale-factor=1.5"],
  })
  snapshot = JSON.parse(fs.readFileSync(path.join(profile, "layout.json"), "utf8"))
})

test(
  "Windows API labels stay on one line at 150% DPI, including saved models and inline errors",
  windows,
  () => {
    const { checks } = snapshot
    assert.equal(checks.length, 6)
    for (const { width, scale, rows, overflow } of checks) {
      assert.equal(scale, 1.5)
      assert.equal(rows.length, 4)
      assert.equal(overflow, 0)
      for (const row of rows) {
        const hint = `${width}px ${row.label}`
        assert.equal(row.lines, 1, hint)
        assert.ok(row.textWidth <= row.room + 0.5, hint)
        assert.ok(Math.abs(row.x - rows[0].x) < 0.5, hint)
        assert.ok(row.errorOffset < 0.5, hint)
        assert.ok(width >= 352
          ? row.sideGap > 0
          : row.topGap > 0, hint)
      }
    }
  },
)

test(
  "Windows chat and detached menus use the chat weight with the same Western text and title faces",
  windows,
  () => {
    const { ui, title, chat, picker, headings, nav } = snapshot.fonts
    assert.deepEqual(snapshot.fonts.weights, [430, 530, 630, 430])
    assert.equal(nav, ui)
    for (const [normal, scoped] of [
      [
        ui,
        [...chat, picker],
      ],
      [title, headings],
    ]) {
      assert.match(normal, /"Source Han Sans CN"/)
      const expected = normal.replace("\"Source Han Sans CN\"", "\"Source Han Sans CN Chat\"")
      for (const stack of scoped) assert.equal(stack, expected)
    }
  },
)

test(
  "the model field and other API fields dim once together, retaining the input hint",
  windows,
  () => {
    const { disabled, enabled } = snapshot.fields
    assert.ok(disabled.plain > 0 && disabled.plain < 1)
    assert.equal(disabled.model, disabled.plain)
    assert.equal(disabled.nested, 1)
    assert.equal(enabled.model, 1)
    assert.equal(enabled.plain, 1)
    assert.match(disabled.placeholder, /模型/)
  },
)

test(
  "the chat send arrow is visible before login and switches to a stop icon only while busy",
  windows,
  () => {
    const { initial, busy, idle } = snapshot.composer
    assert.deepEqual(initial, {
      type: "submit",
      label: "发送问题",
      arrow: true,
      stop: false,
    })
    assert.deepEqual(busy, {
      type: "button",
      label: "停止生成",
      arrow: false,
      stop: true,
    })
    assert.deepEqual(idle, initial)
  },
)

test(
  "repeated sends without an AI connection keep the draft and show one hint above the composer",
  windows,
  () => {
    const { hints, keptInput, hintAbove } = snapshot.composer
    assert.deepEqual(hints, ["请先在设置中添加 AI 连接"])
    assert.ok(keptInput && hintAbove)
  },
)

test(
  "short high-DPI windows keep long model names and attachments inside the chat composer",
  windows,
  () => {
    const c = snapshot.composer
    assert.ok(Math.abs(c.width - 522) <= 2 && Math.abs(c.height - 330) <= 2)
    assert.ok(c.navigation)
    assert.ok(c.offset <= 1)
    assert.ok(c.accessible)
    assert.equal(c.attachmentOverflow, 0)
    assert.ok(c.fullModel && c.fullName)
    assert.ok(c.room >= 50)
    assert.ok(c.removed)
  },
)

test("the composer leaves room for messages even on a very short work area", windows, () => {
  const { room, sideBySide, visible } = snapshot.compact
  assert.ok(room >= 50 && sideBySide && visible)
})

test("chat keeps text and files while login or setup is incomplete and sends no request", windows, () => {
  const { checking, pending, signedOut, missing, requests, text, files } = snapshot.account
  assert.deepEqual(checking, ["正在确认登录状态，请稍候"])
  assert.deepEqual(pending, checking)
  assert.deepEqual(signedOut, ["请先登录雨课堂"])
  assert.deepEqual(missing, ["请先在设置中添加 AI 连接"])
  assert.equal(requests, 0)
  assert.equal(text, "unfinished")
  assert.deepEqual(files, ["notes.txt"])
})

test("reopening a conversation restores its model and falls back to an available model", windows, () => {
  assert.equal(snapshot.account.restored, "saved")
  assert.equal(snapshot.account.fallback, "latest")
})
