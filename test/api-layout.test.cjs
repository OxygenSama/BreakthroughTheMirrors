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

test("the last visible settings button has balanced spacing at 150% DPI", windows, () => {
  for (const [top, bottom] of [snapshot.deployed, snapshot.folderOnly]) {
    assert.ok(top > 0 && Math.abs(top - bottom) <= 1, `insets: ${top} / ${bottom}`)
  }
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

test("the first attachment batch stays together and blocks sending only until it finishes", windows, () => {
  assert.equal(snapshot.chatActions.blocked, true)
  assert.equal(snapshot.chatActions.ready, true)
  assert.deepEqual(snapshot.chatActions.files, [
    [],
    ["1.txt", "2.txt"],
  ])
  assert.equal(snapshot.chatActions.stopped, true)
  assert.deepEqual(snapshot.chatActions.remaining, ["1.txt", "2.txt"])
})

test("typing before the first file finishes binds the entire import to that conversation and account", windows, () => {
  assert.deepEqual(snapshot.earlyImport, {
    group: [
      ["第二段对话", "two", []],
      [
        "第一段对话",
        "one",
        ["early.txt", "late.txt"],
      ],
    ],
    active: [],
    cancelled: 0,
    other: 0,
    recovered: "失效的草稿",
    files: 0,
  })
})

test("immediate send uses the selected model and deletion identifies the saved connection", windows, () => {
  assert.deepEqual(snapshot.chatActions.requests, ["two", "group"])
  assert.deepEqual(snapshot.chatActions.models, ["one", "two"])
  assert.deepEqual(snapshot.chatActions.deletion, ["Saved", true])
  assert.equal(snapshot.chatActions.duplicate, "Saved · example.invalid (2)")
})

test("a changed provider keeps the text and attachment until a new send and binds the title to that send", windows, () => {
  const { kept, requests, roles } = snapshot.changedModel
  assert.deepEqual(kept, ["原问题", "note.txt", "原问题", 0, 1])
  const next = { url: "https://second.invalid/v1", model: "demo" }
  assert.deepEqual(requests, [
    { url: "https://first.invalid/v1", model: "demo" },
    next,
    next,
  ])
  assert.deepEqual(roles, ["user", "assistant"])
})

test("browser and desktop resume the teacher's current page only after saving the preference", windows, () => {
  const [browser, desktop] = snapshot.follow
  for (const result of [browser, desktop]) {
    assert.deepEqual(result.manual, ["B", 0, false, false])
    assert.deepEqual(result.failed, result.manual)
    assert.equal(result.restored, true)
    assert.deepEqual(result.resumed, ["A", 1, true, true])
    assert.deepEqual(result.switches, [
      ["B", false],
      ["A", true],
    ])
  }
  assert.deepEqual(browser.changes, [
    ["7", "42", false],
    ["7", "42", true],
  ])
  assert.deepEqual(desktop.changes, [false, true])
})

test("manual paging survives teacher events until the preference is saved or rolled back", windows, () => {
  const pending = [1, false, true]
  assert.deepEqual(snapshot.manualPaging, [
    {
      pending,
      finished: [2, false, false],
      count: 1,
    },
    {
      pending,
      finished: [1, true, true],
      count: 1,
    },
  ])
})

test("policy choices are applied on click, and an open menu cannot change the next classroom", windows, () => {
  assert.deepEqual(snapshot.policySwitch, {
    clicked: ["1min", true],
    courses: ["1min", "off"],
    saving: ["off", true],
    writes: 2,
    homework: "off",
  })
})

test("a closed exam opened via another route protects edits until the same job and revision are saved", windows, () => {
  const { before, restored, edited, prompt, logouts, unrelated, saved } = snapshot.homework
  assert.equal(before, true)
  assert.equal(restored, "A")
  assert.equal(edited, false)
  assert.equal(prompt, true)
  assert.equal(logouts, 0)
  assert.equal(unrelated, true)
  assert.equal(saved, true)
})

test("a fresh preview only displays an explanation verified for its question content", windows, () => {
  assert.deepEqual(snapshot.homework.references, [
    [true, false],
    [true, true],
    [true, false],
  ])
})

test("open assignment notices refresh without losing read state or clearing omitted deadlines", windows, () => {
  assert.deepEqual(snapshot.homework.updated, [
    "新题",
    true,
    true,
    true,
    true,
  ])
  assert.equal(snapshot.homework.cleared, true)
})

test("a course and classroom share one exam notice without merging a different course", windows, () => {
  assert.deepEqual(snapshot.homework.aliasNotice, [
    "课堂中的试卷",
    true,
    true,
    1,
    1,
    true,
    true,
  ])
})

test("duplicate legacy jobs protect both editor orders and a changed exam cancels the confirmation", windows, () => {
  const { locked, confirming, invalidated, writes } = snapshot.examIdentity
  assert.deepEqual(locked, [
    ["uncertain", true, true],
    ["uncertain", true, true],
  ])
  assert.equal(confirming, true)
  assert.equal(invalidated, true)
  assert.equal(writes, 0)
})

test("classroom placeholder leaf numbers cannot merge distinct notices even after an upgrade", windows, () => {
  assert.equal(snapshot.examIdentity.newAlias, false)
  assert.deepEqual(snapshot.examIdentity.titles, [
    "课堂试卷",
    "另一张试卷",
    "独立练习",
    "另一个课程任务",
    "第二张试卷",
  ].sort())
})

test("a failed completed paper preview keeps the score and offers retry only on failure", windows, () => {
  const { previews, reads } = snapshot.homework
  assert.equal(previews.length, 6)
  assert.equal(reads.length, 6)
  for (let i = 0; i < previews.length; i += 2) {
    const type = [5, 9, 6][i / 2]
    const url = `/api/homework/preview?id=42%3A${type}${type === 9
      ? "&history=1"
      : ""}`
    assert.deepEqual(reads[i], [url, "GET"])
    assert.deepEqual(reads[i + 1], [`${url}&refresh=1`, "GET"])
    assert.deepEqual(previews[i], ["false", "预览失败，点击重试", "预览超时 · 得分 90"])
    assert.deepEqual(previews[i + 1], ["true", "暂无可查看的题目", "得分 90"])
  }
})

test("the homework card distinguishes failed preflight from an unconfirmed receipt", windows, () => {
  assert.deepEqual(snapshot.homework.phases, ["未交卷", "待核对"])
})

test("malformed refreshes preserve homework, history and job state until a valid empty response", windows, () => {
  const cached = ["缓存作业", "缓存作业", "active", true]
  const empty = [null, null, null, false]
  assert.deepEqual(snapshot.homeworkRefresh, [
    [...cached, false, false, false],
    [...cached, true, true, true],
    [...cached, true, true, true],
    [...empty, false, false, false],
  ])
})

test("invalid homework delays ask for reselection and a changed mode identifies existing plans", windows, () => {
  assert.deepEqual(snapshot.homework.modes, [
    "仅保存，请重选交卷方式",
    "仅保存，请重选交卷方式",
    "保存后 2 分钟交卷",
    "截止前交卷",
    "仅保存",
  ])
  assert.equal(snapshot.homework.planned, true)
})

test("a conversation never falls back to another provider after its model is removed", windows, () => {
  assert.equal(snapshot.account.restored, "saved")
  assert.equal(snapshot.account.fallback, "")
})

test("sign-in keeps guest text separate, and failed saves preserve the conversation for retry", windows, () => {
  const { guest, afterSend, afterDelete, removed } = snapshot.drafts
  assert.equal(guest, "  登录前的提问  ")
  assert.deepEqual(afterSend, ["上次编辑的内容", "notes.txt", "旧对话", 0])
  assert.deepEqual(afterDelete, ["上次编辑的内容", "notes.txt", true])
  assert.equal(removed, true)
})

test("switching a connection with unsaved edits waits for confirmation and can be cancelled", windows, () => {
  assert.deepEqual(snapshot.drafts.cancelled, ["A", "修改中", 0])
  assert.deepEqual(snapshot.drafts.confirmed, ["B", "B", 1])
  assert.equal(snapshot.drafts.quitEditing, false)
  assert.equal(snapshot.drafts.quitSaved, true)
})

test("session expiry preserves an edited draft and a clear, and never discards a guest question", windows, () => {
  assert.deepEqual(snapshot.interrupted, {
    safeToQuit: false,
    saved: true,
    texts: ["guest", "edited", ""],
    active: "guest",
  })
})
