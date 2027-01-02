const assert = require("node:assert/strict")
const { randomBytes } = require("node:crypto")
const { EventEmitter } = require("node:events")
const path = require("node:path")
const test = require("node:test")
const { createHomeworkStore, openHomeworkStorage } = require("../lib/homework-store.cjs")
const { createServer } = require("../server.cjs")

const file = "homework-jobs.enc"
const mb = 1024 * 1024

function fixture() {
  const disk = new Map()
  const errors = []
  const writes = []
  const vault = {
    load(name) {
      return disk.has(name)
        ? JSON.parse(disk.get(name))
        : null
    },
    save(name, rows) {
      const text = JSON.stringify(rows)
      if (Buffer.byteLength(text) >= 3 * mb - 1024)
        throw new Error("too large")
      writes.push(name)
      disk.set(name, text)
    },
    remove: name => disk.delete(name),
  }
  return {
    vault,
    disk,
    errors,
    writes,
    open: () => createHomeworkStore({
      vault,
      file,
      onError: () => errors.push("incomplete"),
    }),
  }
}

function job(owner, body) {
  return {
    owner,
    item: {
      id: "42:1",
      courseId: "42",
      type: 5,
      description: "说明",
    },
    status: "submitted",
    questions: [
      { id: "1", body },
    ],
    results: [
      {
        problem_id: "1",
        result: ["A"],
      },
    ],
    savedVerified: true,
  }
}

test("a legacy snapshot can grow past the vault limit and retain separate receipts for the same paper", () => {
  const { open, vault, writes, disk } = fixture()
  const first = job("1", "旧题目")
  vault.save(file, [first])
  const store = open()
  assert.deepEqual(store.initial, [first])
  const rows = [
    ...store.initial,
    {
      ...job("2", "试题📝".repeat(400000)),
      referenceFingerprint: "a".repeat(64),
      status: "waiting",
    },
  ]
  store.save(rows)
  assert.deepEqual(vault.load(file).map(row => row.status), ["submitted", "saved"])
  assert.equal(vault.load(file)[1].referenceFingerprint, undefined)
  const restored = open()
  assert.deepEqual(restored.initial, rows)
  writes.length = 0
  rows[1].status = "platform"
  rows[1].submissionIssue = "uncertain"
  restored.save(rows)
  assert.deepEqual(writes, [file])
  assert.deepEqual(open().initial, rows)
  restored.save([first])
  assert.deepEqual(open().initial, [first])
  restored.save([])
  assert.equal(disk.size, 1)
})

test("failed writes to a later block or the final index preserve the entire previous snapshot", () => {
  const { open, vault, disk } = fixture()
  const store = open()
  const previous = [
    job("1", "题".repeat(mb)),
  ]
  store.save(previous)
  const before = new Map(disk)
  const next = [
    job("1", randomBytes(3 * mb).toString("base64")),
  ]
  const write = vault.save
  for (const index of [false, true]) {
    let blocks = 0
    vault.save = (name, data) => {
      if (index
        ? name === file
        : name !== file && ++blocks === 2) {
        throw new Error("disk full")
      }
      write(name, data)
    }
    assert.throws(() => store.save(next), /disk full/)
    assert.deepEqual(disk, before)
    assert.deepEqual(open().initial, previous)
  }
  vault.save = write
  store.save(next)
  assert.deepEqual(open().initial, next)
})

test("a locked retired page is reclaimed after the next commit without touching unrelated records", () => {
  const { disk, open, vault } = fixture()
  disk.set("unrelated", "other application data")
  const store = open()
  store.save([
    job("1", "题".repeat(mb)),
  ])
  const remove = vault.remove
  vault.remove = () => {
    throw new Error("busy")
  }
  const next = [
    job("1", "new"),
  ]
  store.save(next)
  assert.deepEqual(open().initial, next)
  assert.ok(disk.size > 2)
  vault.remove = remove
  store.save(next)
  assert.deepEqual([
    ...disk.keys(),
  ].sort(), [file, "unrelated"])
  assert.deepEqual(open().initial, next)
})

test("a large receipt index does not require one encrypted file per new small homework", () => {
  const { disk, open } = fixture()
  const item = (i) => {
    const entry = job("7", "例题")
    entry.item.id = `42:${i}`
    entry.item.title = "单元练习".repeat(50)
    return entry
  }
  const rows = Array.from({ length: 2050 }, (_, i) => item(i))
  const store = open()
  store.save(rows)
  const files = disk.size
  for (let i = 0; i < 3; i++) {
    rows.push(item(rows.length))
    store.save(rows)
  }
  assert.equal(disk.size, files)
  assert.deepEqual(open().initial, rows)
})

test("missing details preserve receipts and cannot replace a newer answer on recovery", () => {
  const { open, disk, errors } = fixture()
  const original = [
    job("1", "题".repeat(mb)),
    job("2", "另一份答卷"),
  ]
  open().save(original)
  const block = [
    ...disk.keys(),
  ].find(key => key !== file)
  const copy = disk.get(block)
  disk.delete(block)
  const partial = open()
  assert.deepEqual(errors, ["incomplete"])
  const rows = partial.initial
  assert.deepEqual(rows.map(row => row.status), ["submitted", "submitted"])
  rows[0].questions = [
    { id: "1", body: "新版本" },
  ]
  rows[0].comparison = [
    [
      "1",
      ["B"],
    ],
  ]
  partial.save(rows)
  disk.set(block, copy)
  const [fresh, intact] = open().initial
  assert.equal(fresh.results, undefined)
  assert.deepEqual(fresh.comparison, rows[0].comparison)
  assert.deepEqual(intact, original[1])
})

test("a failed regeneration retains the previous explanation and the latest official response", () => {
  const { open, vault } = fixture()
  const original = job("1", "题".repeat(mb))
  original.originalResults = [
    {
      problem_id: "1",
      result: ["A"],
      explanation: "原解析",
    },
  ]
  open().save([original])
  const header = vault.load(file)
  header[0].comparison = [
    [
      "1",
      ["B"],
    ],
  ]
  header[0].reviewError = "模型暂时不可用"
  vault.save(file, header)
  const [recovered] = open().initial
  assert.deepEqual(recovered.originalResults, original.originalResults)
  assert.deepEqual(recovered.results[0].result, ["B"])
  assert.deepEqual(recovered.questions, original.questions)
})

test("an unreadable index leaves files intact and still serves a read-only homework view", async (t) => {
  const { vault, disk, errors } = fixture()
  const directory = "local"
  disk.set(path.join(directory, file), "damaged")
  const original = new Map(disk)
  const storage = openHomeworkStorage({
    directory,
    vault,
    onError: code => errors.push(code),
  })
  assert.equal(errors.length, 1)
  const platform = Object.assign(new EventEmitter(), {
    profile: { id: "7" },
    logout() {},
    cookie: () => "",
    publicLesson: () => null,
  })
  const app = createServer({ port: 0, platform, ...storage })
  const origin = await app.start()
  t.after(() => new Promise((resolve) => {
    app.server.close(resolve)
    app.server.closeAllConnections()
  }))
  const { token } = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  const headers = { "X-Local-Token": token, "Content-Type": "application/json" }
  const state = await fetch(`${origin}/api/state`, { headers }).then(r => r.json())
  assert.equal(state.homeworkReadOnly, true)
  assert.equal(state.profile.id, "7")
  for (const action of [
    "begin",
    "adopt",
    "retry",
    "generate",
    "submit",
  ]) {
    const r = await fetch(`${origin}/api/homework/${action}`, {
      headers,
      method: "POST",
      body: JSON.stringify({ owner: "7", id: "42:1" }),
    })
    assert.equal(r.status, 503)
    assert.match((await r.json()).error, /官方页面/)
  }
  assert.equal(app.flushPendingSaves(), true)
  assert.deepEqual(disk, original)
})
