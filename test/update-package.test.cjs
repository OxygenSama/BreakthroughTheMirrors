"use strict"
const assert = require("node:assert/strict")
const { generateKeyPairSync, sign } = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const {
  splitPackage,
  verifyPackage,
  headerFor,
  manifest,
  runtimeId,
  MAX_HEADER,
} = require("../lib/update-package.cjs")
const { createUpdateStore } = require("../lib/update-store.cjs")
const { bundle, appFiles } = require("../scripts/build-update.cjs")

const pair = generateKeyPairSync("ed25519")
const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
const runtime = "a".repeat(64)
const bytes = Buffer.from("application bytes")
function create(version = "1.0.1", extra) {
  return bundle(bytes, {
    key: pair.privateKey,
    publicKey,
    runtime,
    version,
    ...extra,
  })
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-slot-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = options =>
    createUpdateStore({
      root,
      publicKey,
      runtime,
      baseVersion: "1.0.0",
      ...options,
    })
  const valid = (version) => {
    const instance = store()
    instance.start()
    instance.install(version, create(version))
    const started = store()
    assert.equal(started.start().version, version)
    started.healthy()
  }
  return { root, store, valid }
}

test("signed ASAR checks exact product, target version, runtime and bytes", () => {
  const input = splitPackage(create())
  const options = { publicKey, version: "1.0.1", runtime }
  assert.equal(verifyPackage(input, options).size, bytes.length)
  for (const invalid of [
    "1.0.0",
    "1.0.2",
    "v1.0.1",
    "../1.0.1",
    "1.0.1\n",
    "1.0.1:other",
    "1.0.1-preview",
  ]) {
    assert.throws(() => verifyPackage(input, { ...options, version: invalid }), {
      code: "integrity",
    })
  }
  assert.throws(
    () =>
      verifyPackage(input, {
        ...options,
        runtime: "b".repeat(64),
      }),
    { code: "runtime" },
  )
  assert.throws(() => verifyPackage(input, { ...options, publicKey: "invalid" }), {
    code: "signature",
  })
  const unrelated = generateKeyPairSync("ed25519")
    .publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64")
  assert.throws(() => verifyPackage(input, { ...options, publicKey: unrelated }), {
    code: "signature",
  })
  const data = Buffer.from(
    JSON.stringify({
      ...JSON.parse(manifest({ ...options, bytes })),
      product: "another",
    }),
  )
  const header = headerFor(data, sign(null, data, pair.privateKey))
  assert.throws(() => verifyPackage({ header, bytes }, options), { code: "integrity" })
  for (const off of [
    14,
    75,
    77,
    input.header.length - 1,
    input.header.length,
  ]) {
    const file = create()
    file[off] ^= 1
    assert.throws(() => verifyPackage(splitPackage(file), options), {
      code: off >= input.header.length
        ? "integrity"
        : "signature",
    })
  }
})

test("rejects oversized declarations, trailing data and truncated files before installing", () => {
  const file = create()
  const options = { publicKey, version: "1.0.1", runtime }
  for (const length of [
    0,
    1,
    11,
    75,
    76,
    splitPackage(file).header.length,
  ]) {
    assert.throws(() => splitPackage(file.subarray(0, length)), { code: "asset" })
  }
  for (const input of [
    file.subarray(0, file.length - 1),
    Buffer.concat([
      file,
      Buffer.from("x"),
    ]),
  ]) {
    assert.throws(() => verifyPackage(splitPackage(input), options), { code: "integrity" })
  }
  file.writeUInt32BE(MAX_HEADER + 1, 8)
  assert.throws(() => splitPackage(file), { code: "asset" })
  assert.throws(() => splitPackage("not binary"), { code: "asset" })
})

test("runtime fingerprint changes only with runtime, native or production dependencies", () => {
  const lock = {
    packages: {
      "": { version: "1.0.0" },
      "app": { version: "1.0.0", integrity: "one" },
      "tool": { dev: true, version: "3" },
    },
  }
  const id = runtimeId(lock, "native", "runtime")
  lock.packages[""].version = "1.0.1"
  lock.packages.tool.version = "4"
  assert.equal(id, runtimeId(lock, "native", "runtime"))
  assert.notEqual(id, runtimeId(lock, "native", "other"))
  assert.notEqual(id, runtimeId(lock, "other", "runtime"))
  lock.packages.app.integrity = "two"
  assert.notEqual(id, runtimeId(lock, "native", "runtime"))
})

test("packaging selects only audited application files and omits tests and publishing tools", () => {
  const files = new Map(
    [
      "LICENSE",
      "package.json",
      "server.cjs",
      "electron/main.cjs",
      "electron/preload.cjs",
      "public/index.html",
      "public/app.js",
      "lib/update-key.cjs",
      "lib/homework-store.cjs",
      "lib/homework-persistence.cjs",
      "lib/speech-cache.cjs",
      "scripts/publisher.cjs",
      "test/fixture.cjs",
      "docs/logo.png",
      "docs/wechat-tip.png",
      "docs/使用说明.md",
      "README.md",
      "electron/vault.exe",
      "native/Vault.cs",
      "profile.enc",
      "electron/prepare-runtime.cjs",
      "electron/launch.cjs",
      "electron/dev-notification-link.cjs",
      "scripts/dev-restart.cjs",
    ].map(name => [
      name,
      Buffer.from(name),
    ]),
  )
  assert.deepEqual([
    ...appFiles(files).keys(),
  ], [
    ...files.keys(),
  ].slice(0, 11))
  for (const name of ["lib/homework-store.cjs", "lib/homework-persistence.cjs", "lib/speech-cache.cjs"]) {
    const incomplete = new Map(files)
    incomplete.delete(name)
    assert.throws(() => appFiles(incomplete), /资源不完整/)
  }
  const noLicense = new Map(files)
  noLicense.delete("LICENSE")
  assert.throws(() => appFiles(noLicense), /资源不完整/)
  files.delete("electron/main.cjs")
  assert.throws(() => appFiles(files), /资源不完整/)
})

test("stages beside the current version, promotes only after renderer health and retains the prior one", (t) => {
  const { store, root, valid } = fixture(t)
  valid("1.0.1")
  const active = store()
  const first = active.start()
  assert.equal(first.trial, false)
  active.install("1.1.0", create("1.1.0"))
  assert.equal(active.ready(), "1.1.0")
  assert.deepEqual(fs.readFileSync(first.archive), bytes)
  const updated = store()
  assert.equal(updated.start().trial, true)
  updated.healthy()
  const current = store().start()
  assert.equal(current.version, "1.1.0")
  assert.equal(current.trial, false)
  assert(fs.existsSync(first.archive))
  valid("1.2.0")
  assert(!fs.existsSync(first.archive))
  assert(fs.existsSync(current.archive))
  assert(!fs.readdirSync(root).some(name => name.endsWith(".tmp")))
})

test("a crashed trial rolls back and an explicit retry can later succeed", (t) => {
  const { store, valid } = fixture(t)
  valid("1.0.1")
  const next = store()
  next.start()
  next.install("1.0.2", create("1.0.2"))
  assert.equal(store().start().trial, true)
  const back = store()
  assert.equal(back.start().version, "1.0.1")
  assert.equal(back.failed(), "1.0.2")
  assert.equal(back.ready(), "")
  assert.equal(store().start().version, "1.0.1")
  valid("1.0.2")
  assert.equal(store().start().version, "1.0.2")
  assert.equal(store().failed(), "")
})

test("changing a staged or active archive cannot cause it to load", (t) => {
  const { store, valid, root } = fixture(t)
  valid("1.0.1")
  const current = store()
  const first = current.start()
  current.install("1.0.2", create("1.0.2"))
  fs.appendFileSync(path.join(root, "packages", "1.0.2", "application.asar"), "changed")
  assert.equal(current.ready(), "")
  assert.equal(store().start().version, "1.0.1")
  valid("1.0.2")
  const bad = store().start()
  fs.writeFileSync(bad.archive, "not an application")
  const back = store().start()
  assert.equal(back.archive, first.archive)
  assert.equal(back.failed, "1.0.2")
  fs.unlinkSync(first.archive)
  assert.equal(store().start().archive, "")
})

test("an incompatible update or downgrade leaves the working release in place", (t) => {
  const { store, valid } = fixture(t)
  valid("1.0.2")
  const current = store()
  current.start()
  for (const version of [
    "1.0.0",
    "1.0.1",
    "1.0.2",
    "v1.1.0",
    "..",
    "1.3.0/../",
  ]) {
    assert.throws(() => current.install(version, create()), { code: "invalid-version" })
  }
  assert.throws(
    () =>
      current.install(
        "1.0.3",
        create("1.0.3", {
          runtime: "b".repeat(64),
        }),
      ),
    { code: "runtime" },
  )
  assert.equal(store().start().version, "1.0.2")
  assert.equal(store({ baseVersion: "1.0.3" }).start().version, "1.0.3")
  assert.equal(
    store({
      runtime: "c".repeat(64),
    }).start().version,
    "1.0.0",
  )
})

test("malformed state, path injection and a failed state save never launch an unchecked slot", (t) => {
  const { store, root } = fixture(t)
  const state = path.join(root, "versions.json")
  for (const value of [
    "{",
    "null",
    JSON.stringify({
      pending: "../run",
      active: "C:/app",
      trying: 12,
      previous: "2.0.0\u0000",
    }),
  ]) {
    fs.writeFileSync(state, value)
    assert.equal(store().start().archive, "")
  }
  const current = store()
  current.start()
  fs.unlinkSync(state)
  fs.mkdirSync(state)
  assert.throws(() => current.install("1.0.1", create()), { code: "storage" })
  assert.equal(store().start().version, "1.0.0")
  assert.equal(current.ready(), "")
})

test("an inaccessible version index cannot discard the last healthy build or re-enable a failed trial", (t) => {
  const { root, store, valid } = fixture(t)
  valid("1.0.1")
  const current = store()
  const active = current.start()
  current.install("1.0.2", create("1.0.2"))
  assert.equal(store().start().trial, true)
  assert.equal(store().start().failed, "1.0.2")
  const file = path.join(root, "versions.json")
  const before = fs.readFileSync(file)
  const read = fs.readFileSync
  let failures = 1
  const locked = t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (name === file && failures-- > 0)
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    return read(name, ...args)
  })
  assert.equal(store().start().version, "1.0.1")
  failures = Infinity
  const unavailable = store()
  unavailable.start()
  assert.throws(() => unavailable.install("1.0.2", create("1.0.2")), { code: "storage" })
  locked.mock.restore()
  assert.deepEqual(fs.readFileSync(file), before)
  assert.deepEqual(fs.readFileSync(active.archive), bytes)
  const recovered = store().start()
  assert.equal(recovered.version, "1.0.1")
  assert.equal(recovered.failed, "1.0.2")
})
