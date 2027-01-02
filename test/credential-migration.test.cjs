const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { migrateCredentials } = require("../lib/credential-migration.cjs")
const { temporaryProfile } = require("./fixtures/desktop.cjs")

const model = "model-config.enc"
const session = "rain-session.enc"
const marker = "credentials-migrated.json"
function put(root, name, value, time = 1000) {
  const file = path.join(root, name)
  fs.writeFileSync(file, value)
  fs.utimesSync(file, time, time)
}
function read(root, name) {
  const file = path.join(root, name)
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8")
    : null
}

test("the most recently used profile migrates as a unit and logout stays effective", (t) => {
  const target = temporaryProfile(t)
  const old = temporaryProfile(t)
  const recent = temporaryProfile(t)
  put(old, model, "old-model", 300)
  put(old, session, "old-login", 100)
  put(recent, model, "new-model", 200)
  put(recent, session, "new-login", 400)
  const run = () => migrateCredentials(target, [target, old, recent])
  assert.equal(run().trustedOwner, true)
  assert.equal(read(target, model), "new-model")
  assert.equal(read(target, session), "new-login")
  assert.equal(run().trustedOwner, true)
  fs.unlinkSync(path.join(target, session))
  assert.equal(run().trustedOwner, false)
  assert.equal(read(target, session), null)
})

test("an existing profile cannot be overwritten or completed with a different account", (t) => {
  for (const present of [
    [model],
    [session],
    [model, session],
  ]) {
    const target = temporaryProfile(t)
    const source = temporaryProfile(t)
    for (const name of present) put(target, name, "current", 100)
    put(source, model, "unreadable-newer-model")
    put(source, session, "different-account")
    const result = migrateCredentials(target, [target, source])
    assert.equal(result.trustedOwner, present.length === 2)
    for (const name of [model, session]) {
      assert.equal(read(target, name), present.includes(name)
        ? "current"
        : null)
    }
  }
})

test("an orphan connection cannot borrow another login or its deleted legacy copy", (t) => {
  const target = temporaryProfile(t)
  const source = temporaryProfile(t)
  const older = temporaryProfile(t)
  put(source, model, "single-model")
  put(source, `${session}.legacy`, "deleted-login", 2000)
  put(older, session, "different-account", 700)
  const run = () => migrateCredentials(target, [older, source])
  assert.equal(run().trustedOwner, false)
  assert.equal(read(target, model), "single-model")
  assert.equal(read(target, session), null)
  put(target, session, "later-login")
  assert.equal(run().trustedOwner, false)
})

test("obsolete and unreadable markers carry no ownership evidence and prevent reimport", (t) => {
  const oldMarker = JSON.stringify({ format: 1, migrated: true })
  for (const record of [oldMarker, "damaged"]) {
    const target = temporaryProfile(t)
    const source = temporaryProfile(t)
    put(target, marker, record)
    put(target, model, "old-model")
    put(target, session, "unrelated-login")
    put(source, session, "deleted-login")
    const run = () => migrateCredentials(target, [source])
    assert.equal(run().trustedOwner, false)
    fs.unlinkSync(path.join(target, session))
    assert.equal(run().trustedOwner, false)
    assert.equal(read(target, session), null)
    assert.equal(read(target, marker), record)
  }
})

test("an interrupted import can retry only while the destination is empty", (t) => {
  const target = temporaryProfile(t)
  const source = temporaryProfile(t)
  put(source, model, "original-model")
  put(source, session, "original-login")
  const run = () => migrateCredentials(target, [source])
  const failure = t.mock.method(fs, "copyFileSync", () => {
    throw new Error("interrupted")
  })
  assert.throws(run, /interrupted/)
  failure.mock.restore()
  assert.equal(run().trustedOwner, true)
  assert.equal(read(target, model), "original-model")
  assert.equal(read(target, session), "original-login")
})

test("a partial copy never resumes from a different profile or overwrites a newly created file", (t) => {
  for (const collision of [false, true]) {
    const target = temporaryProfile(t)
    const source = temporaryProfile(t)
    const other = temporaryProfile(t)
    put(source, model, "original-model")
    put(source, session, "original-login")
    put(other, session, "other-login")
    const copy = fs.copyFileSync
    const failure = t.mock.method(fs, "copyFileSync", (from, to, flags) => {
      if (to === path.join(target, session)) {
        if (!collision)
          throw new Error("interrupted")
        put(target, session, "concurrent-login")
      }
      return copy(from, to, flags)
    })
    assert.throws(() => migrateCredentials(target, [source]), /interrupted|EEXIST/)
    failure.mock.restore()
    assert.equal(migrateCredentials(target, [other]).trustedOwner, false)
    assert.equal(read(target, model), "original-model")
    assert.equal(read(target, session), collision ? "concurrent-login" : null)
  }
})
