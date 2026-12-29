const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { migrateCredentials } = require("../lib/credential-migration.cjs")

test("the newest local encrypted data migrates once and deleted login data is never resurrected", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-creds-"))
  const target = path.join(base, "shared")
  const old = path.join(base, "old")
  const recent = path.join(base, "recent")
  for (const directory of [old, recent]) fs.mkdirSync(directory)
  fs.writeFileSync(path.join(old, "model-config.enc"), "older encrypted bytes")
  fs.utimesSync(path.join(old, "model-config.enc"), new Date(0), new Date(0))
  fs.writeFileSync(path.join(recent, "model-config.enc"), "new encrypted bytes")
  fs.writeFileSync(path.join(recent, "rain-session.enc"), "encrypted session")
  migrateCredentials(target, [old, recent])
  assert.equal(
    fs.readFileSync(path.join(target, "model-config.enc"), "utf8"),
    "new encrypted bytes",
  )
  fs.unlinkSync(path.join(target, "rain-session.enc"))
  migrateCredentials(target, [old, recent])
  assert(!fs.existsSync(path.join(target, "rain-session.enc")))
})
