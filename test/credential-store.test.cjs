const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { AccountConnections } = require("../lib/account-connections.cjs")
const { createCredentialStore, createSessionStore, openAccountStores } = require("../lib/credential-store.cjs")
const { createSettingsStore } = require("../lib/settings-store.cjs")
const { prepareVault } = require("../scripts/prepare-vault.cjs")
const { temporaryProfile: fixture } = require("./fixtures/desktop.cjs")

const available = process.platform === "win32"
let helperPath
test.before((t) => {
  if (available)
    helperPath = path.join(fixture(t), "vault.exe")
})

function simulatedStore(t) {
  const file = path.join(fixture(t), "rain-session.enc")
  const records = new Map()
  const open = () => createCredentialStore({
    runHelper(_helper, [action], { input }) {
      if (action === "protect") {
        const reference = Buffer.from(`record-${records.size}`).toString("base64")
        records.set(reference, input)
        return reference
      }
      if (!records.has(input))
        throw new Error("unknown fixture")
      return records.get(input)
    },
    legacyDecrypt: bytes => bytes.toString(),
  })
  return { file, open }
}

function busy() {
  return Object.assign(new Error("fixture busy"), { code: "EBUSY" })
}

test("restoring a legacy connection during an account switch cannot make it the new user's model", (t) => {
  for (const missing of [true, false]) {
    const { file, open } = simulatedStore(t)
    const directory = path.dirname(file)
    const model = path.join(directory, "model-config.enc")
    const start = () => openAccountStores({
      vault: open(),
      directory,
      settings: createSettingsStore({ directory }),
    })
    const login = id => ({
      profile: { id },
      cookie: `sessionid=test-${id}`,
    })
    open().save(file, login("7"))
    if (!missing)
      open().save(model, { version: 1, accounts: [] })
    const first = start()
    const restored = { url: "https://example.org/v1", model: "original" }
    open().save(model, restored)
    assert.throws(() => first.onAIConfig({ version: 1, accounts: [] }), /已变化/)
    assert.throws(() => first.onAIConfig(null), /已变化/)
    first.session.save(null)
    first.session.save(login("8"))
    const next = start()
    const bank = new AccountConnections(next.aiConfig, next.session.legacyOwner)
    assert.equal(next.session.initial.profile.id, "8")
    bank.activate(next.session.initial.profile)
    assert.equal(bank.status().configured, false)
    assert.deepEqual(open().load(model), restored)
  }
})

test("a temporary login waits for the original session before migrating older connections", (t) => {
  const { file, open } = simulatedStore(t)
  const directory = path.dirname(file)
  const model = path.join(directory, "model-config.enc")
  const legacy = { url: "https://example.org/v1", model: "original" }
  open().save(file, {
    profile: { id: "7" },
    cookie: "sessionid=prior",
  })
  open().save(model, legacy)
  const vault = open()
  const read = vault.load
  vault.load = (name) => {
    if (name === file)
      throw busy()
    return read(name)
  }
  const settings = createSettingsStore({ directory })
  const first = openAccountStores({ vault, directory, settings })
  assert.equal(first.aiReadOnly, true)
  assert.equal(first.aiConfig, null)
  first.session.save({
    profile: { id: "8" },
    cookie: "sessionid=temporary",
  })
  const next = openAccountStores({
    vault: open(),
    directory,
    settings,
  })
  assert.equal(next.session.initial, null)
  const bank = new AccountConnections(next.aiConfig, next.session.legacyOwner)
  bank.activate({ id: "8" })
  assert.equal(bank.status().configured, false)
  bank.activate({ id: "7" })
  assert.equal(bank.status().model, legacy.model)
})

test("ambiguous and invalid account identities preserve the archive without loading any connection", (t) => {
  const { file, open } = simulatedStore(t)
  const directory = path.dirname(file)
  const model = path.join(directory, "model-config.enc")
  const config = { url: "https://example.org/v1", model: "example" }
  for (const ids of [
    ["7", "7"],
    ["7", 7],
    [
      ["7"],
    ],
    [
      { toString: 42 },
    ],
  ]) {
    const archive = {
      version: 1,
      accounts: ids.map(accountId => ({ accountId, config })),
    }
    open().save(model, archive)
    const store = openAccountStores({
      vault: open(),
      directory,
      settings: createSettingsStore({ directory }),
    })
    assert.equal(store.aiReadOnly, true)
    assert.equal(store.aiConfig, null)
    assert.throws(() => store.onAIConfig(null))
    assert.deepEqual(open().load(model), archive)
  }
})

test("damaged API data stays untouched and cannot be rebound to another account by a temporary login", (t) => {
  const { file, open } = simulatedStore(t)
  const directory = path.dirname(file)
  const model = path.join(directory, "model-config.enc")
  const previous = {
    profile: { id: "7" },
    cookie: "sessionid=original",
  }
  open().save(file, previous)
  open().save(model, {
    version: 1,
    accounts: [
      {
        accountId: "7",
        config: {
          connections: [null],
        },
      },
    ],
  })
  const before = fs.readFileSync(model)
  const recover = () => openAccountStores({
    vault: open(),
    directory,
    settings: createSettingsStore({ directory }),
  })
  const first = recover()
  assert.equal(first.aiReadOnly, true)
  assert.deepEqual(first.session.initial, previous)
  assert.throws(() => first.onAIConfig({}), /原文件/)
  first.session.save({
    profile: { id: "8" },
    cookie: "sessionid=other",
  })
  assert.equal(recover().session.initial, null)
  assert.deepEqual(open().load(file), previous)
  assert.deepEqual(fs.readFileSync(model), before)
  const old = { url: "https://example.org/v1", model: "example" }
  open().save(model, old)
  const next = recover()
  assert.equal(next.aiReadOnly, false)
  assert.equal(next.session.legacyOwner, "7")
  assert.deepEqual(next.aiConfig, old)
})

test("an unreadable login does not suppress scoped models or authorize restoring another account", (t) => {
  const { file, open } = simulatedStore(t)
  const directory = path.dirname(file)
  const model = path.join(directory, "model-config.enc")
  const config = {
    version: 1,
    accounts: [
      {
        accountId: "7",
        config: { version: 2, connections: [] },
      },
    ],
  }
  open().save(model, config)
  fs.writeFileSync(file, "unreadable")
  const record = openAccountStores({
    vault: open(),
    directory,
    settings: createSettingsStore({ directory }),
  })
  assert.equal(record.session.initial, null)
  assert.equal(record.session.temporary, true)
  assert.deepEqual(record.aiConfig, config)
  record.session.save({
    profile: { id: "9" },
    cookie: "sessionid=new",
  })
  record.session.save(null)
  assert.equal(fs.readFileSync(file, "utf8"), "unreadable")
  assert.equal(fs.statSync(`${file}.inactive`).size, 0)
})

test("a simulated partial write or failed replacement keeps the original and removes staging", (t) => {
  for (const operation of ["writeFileSync", "renameSync"]) {
    const { file, open } = simulatedStore(t)
    const vault = open()
    const original = { account: "7" }
    const replacement = { account: "8" }
    vault.save(file, original)
    const before = fs.readFileSync(file)
    const real = fs[operation]
    const fail = t.mock.method(fs, operation, (...args) => {
      if (args[0] !== `${file}.tmp`)
        return real(...args)
      if (operation === "writeFileSync")
        real(args[0], args[1].subarray(0, 2))
      throw busy()
    })
    assert.throws(() => vault.save(file, replacement), { code: "EBUSY" })
    fail.mock.restore()
    assert.deepEqual(fs.readFileSync(file), before)
    assert.equal(fs.existsSync(`${file}.tmp`), false)
    assert.deepEqual(open().load(file), original)
    vault.save(file, replacement)
    assert.deepEqual(open().load(file), replacement)
  }
})

test("an identical save cannot report success after a different login replaced the encrypted file", (t) => {
  const { file, open } = simulatedStore(t)
  const restart = () => createSessionStore({
    file,
    vault: open(),
    settings: createSettingsStore({
      directory: path.dirname(file),
    }),
  })
  const original = {
    profile: { id: "7" },
    cookie: "sessionid=first",
  }
  const replacement = {
    profile: { id: "8" },
    cookie: "sessionid=second",
  }
  const first = restart()
  first.save(original)
  open().save(file, replacement)
  const before = fs.readFileSync(file)
  assert.throws(() => first.save(original), /已变化/)
  assert.throws(() => first.save({ ...original, cookie: "sessionid=changed" }), /已变化/)
  assert.deepEqual(fs.readFileSync(file), before)
  assert.equal(restart().initial, null)
  assert.deepEqual(open().load(file), replacement)
  restart().save(original)
  assert.deepEqual(restart().initial, original)
})

test("a failed account switch cannot sign back into the previous school on restart", (t) => {
  const { file, open } = simulatedStore(t)
  const restart = () => createSessionStore({
    file,
    vault: open(),
    settings: createSettingsStore({
      directory: path.dirname(file),
    }),
  })
  const first = {
    profile: { id: "7" },
    cookie: "sessionid=first",
  }
  const next = {
    origin: "https://school.yuketang.cn",
    profile: { id: "school.yuketang.cn:7", userId: "7" },
    cookie: "sessionid=second",
  }
  const session = restart()
  session.save(first)
  const rename = fs.renameSync
  const lock = t.mock.method(fs, "renameSync", (src, dst) => {
    if (dst === file || dst.endsWith("user-settings.json"))
      throw busy()
    return rename(src, dst)
  })
  assert.throws(() => session.save({ ...first, cookie: "sessionid=rotated" }), { code: "EBUSY" })
  assert.deepEqual(restart().initial, first)
  assert.throws(() => session.save(next), { code: "EBUSY" })
  assert.equal(restart().initial, null)
  assert.equal(restart().legacyOwner, "7")
  assert.equal(fs.statSync(`${file}.inactive`).size, 0)
  assert.deepEqual(open().load(file), first)
  lock.mock.restore()
  session.save(next)
  assert.deepEqual(restart().initial, next)
  assert.equal(fs.existsSync(`${file}.inactive`), false)
  session.save(null)
  assert.equal(restart().initial, null)
})

test("an unavailable account migration cannot restore an unscoped school identity", (t) => {
  const { file, open } = simulatedStore(t)
  const restart = () => createSessionStore({
    file,
    vault: open(),
    settings: createSettingsStore({
      directory: path.dirname(file),
    }),
  })
  const old = {
    origin: "https://school.yuketang.cn",
    profile: { id: "7" },
  }
  const next = {
    profile: { id: "7" },
    cookie: "sessionid=current",
  }
  open().save(file, old)
  const current = restart()
  assert.equal(current.legacyOwner, null)
  const write = fs.writeFileSync
  const lock = t.mock.method(fs, "writeFileSync", (name, ...args) => {
    if (name === `${file}.inactive`)
      throw busy()
    return write(name, ...args)
  })
  current.blockPrevious(next.profile)
  assert.equal(restart().initial, null)
  assert.deepEqual(open().load(file), old)
  lock.mock.restore()
  current.save(next)
  assert.deepEqual(restart().initial, next)
})

test("a simulated migration failure leaves the legacy original intact and retryable", (t) => {
  const { file, open } = simulatedStore(t)
  const original = { account: "7" }
  const bytes = JSON.stringify(original)
  fs.writeFileSync(file, bytes)
  const fail = t.mock.method(fs, "renameSync", () => {
    throw busy()
  })
  assert.throws(() => open().load(file), { code: "EBUSY" })
  fail.mock.restore()
  assert.equal(fs.readFileSync(file, "utf8"), bytes)
  assert.equal(fs.readFileSync(`${file}.legacy`, "utf8"), bytes)
  assert.equal(fs.existsSync(`${file}.tmp`), false)
  assert.deepEqual(open().load(file), original)
  assert.notEqual(fs.readFileSync(file, "utf8"), bytes)
  assert.deepEqual(open().load(file), original)
})

test("a simulated cleanup failure reports both errors and keeps the old login until retry", (t) => {
  const { file, open } = simulatedStore(t)
  const vault = open()
  const original = { account: "7" }
  vault.save(file, original)
  const fail = () => {
    throw busy()
  }
  const rename = t.mock.method(fs, "renameSync", fail)
  const unlink = t.mock.method(fs, "unlinkSync", fail)
  assert.throws(() => vault.save(file, { account: "8" }), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.equal(error.errors.length, 2)
    return true
  })
  rename.mock.restore()
  unlink.mock.restore()
  assert.deepEqual(open().load(file), original)
  assert.equal(fs.existsSync(`${file}.tmp`), true)
  vault.remove(file)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [])
})

test("a simulated restart never promotes temporary or legacy sessions over a damaged or missing primary", (t) => {
  const { file, open } = simulatedStore(t)
  const vault = open()
  vault.save(file, { account: "7" })
  fs.copyFileSync(file, `${file}.legacy`)
  vault.save(file, { account: "8" })
  fs.copyFileSync(file, `${file}.tmp`)
  fs.writeFileSync(file, "damaged")
  assert.throws(() => open().load(file))
  assert.equal(fs.readFileSync(file, "utf8"), "damaged")
  fs.unlinkSync(file)
  assert.equal(open().load(file), null)
  open().remove(file)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [])
})

test("a simulated logout attempts every side file before removing the active session", (t) => {
  for (const locked of [
    [".tmp"],
    [".legacy"],
    [".tmp", ".legacy"],
    [""],
  ]) {
    const { file, open } = simulatedStore(t)
    const vault = open()
    const original = { account: "7" }
    vault.save(file, original)
    for (const suffix of [".tmp", ".legacy"]) fs.copyFileSync(file, file + suffix)
    const unlink = fs.unlinkSync
    const attempts = []
    const fail = t.mock.method(fs, "unlinkSync", (name) => {
      attempts.push(name)
      if (locked.some(suffix => name === file + suffix))
        throw busy()
      return unlink(name)
    })
    assert.throws(() => vault.remove(file), locked.length > 1
      ? AggregateError
      : { code: "EBUSY" })
    fail.mock.restore()
    assert.deepEqual(attempts.slice(0, 2).sort(), [`${file}.legacy`, `${file}.tmp`])
    assert.equal(attempts.includes(file), locked.includes(""))
    assert.deepEqual(open().load(file), original)
    vault.remove(file)
    vault.remove(file)
    assert.equal(open().load(file), null)
    assert.deepEqual(fs.readdirSync(path.dirname(file)), [])
  }
})

test("a simulated false absence cannot hide read errors or silently skip logout", (t) => {
  const { file, open } = simulatedStore(t)
  const vault = open()
  vault.save(file, { account: "7" })
  const exists = fs.existsSync
  const hidden = t.mock.method(fs, "existsSync", name => name === file
    ? false
    : exists(name))
  const denied = t.mock.method(fs, "readFileSync", () => {
    throw busy()
  })
  assert.throws(() => open().load(file), { code: "EBUSY" })
  denied.mock.restore()
  vault.remove(file)
  hidden.mock.restore()
  assert.equal(open().load(file), null)
})

test(
  "Windows credentials survive a fresh application profile and unchanged values do not rewrite the file",
  { skip: !available },
  (t) => {
    const helper = prepareVault({ output: helperPath })
    const root = fixture(t)
    const file = path.join(root, "model-config.enc")
    const value = { key: "private-test-value", model: "test-model" }
    const first = createCredentialStore({ helper })
    first.save(file, value)
    const encrypted = fs.readFileSync(file)
    assert(!encrypted.includes(Buffer.from(value.key)))
    const independent = createCredentialStore({ helper, legacyProfiles: [] })
    assert.deepEqual(independent.load(file), value)
    independent.save(file, value)
    assert.deepEqual(fs.readFileSync(file), encrypted)
    independent.remove(file)
    assert.equal(independent.load(file), null)
  },
)
test(
  "legacy Electron profile encryption migrates once without losing the original and remains readable after that profile is removed",
  { skip: !available },
  (t) => {
    const helper = prepareVault({ output: helperPath })
    const root = fixture(t)
    const profile = path.join(root, "legacy-profile")
    const file = path.join(root, "rain-session.enc")
    const key = crypto.randomBytes(32)
    const iv = crypto.randomBytes(12)
    const value = {
      cookie: "sessionid=test-only",
      profile: { id: "test-only" },
    }
    fs.mkdirSync(profile)
    const wrapped = Buffer.from(
      execFileSync(helper, ["protect"], {
        input: key.toString("base64"),
        encoding: "utf8",
        windowsHide: true,
      }).trim(),
      "base64",
    )
    fs.writeFileSync(
      path.join(profile, "Local State"),
      JSON.stringify({
        os_crypt: {
          encrypted_key: Buffer.concat([
            Buffer.from("DPAPI"),
            wrapped,
          ]).toString("base64"),
        },
      }),
    )
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
    const encrypted = Buffer.concat([
      Buffer.from("v10"),
      iv,
      cipher.update(JSON.stringify(value)),
      cipher.final(),
      cipher.getAuthTag(),
    ])
    fs.writeFileSync(file, encrypted)
    assert.deepEqual(
      createCredentialStore({
        helper,
        legacyProfiles: [profile],
      }).load(file),
      value,
    )
    assert.deepEqual(fs.readFileSync(`${file}.legacy`), encrypted)
    fs.rmSync(profile, { recursive: true })
    const fresh = createCredentialStore({ helper })
    assert.deepEqual(fresh.load(file), value)
    fresh.remove(file)
    assert(!fs.existsSync(`${file}.legacy`))
    assert.equal(fresh.load(file), null)
  },
)
test(
  "a damaged encrypted credential is preserved and reported instead of silently resetting",
  { skip: !available },
  (t) => {
    const helper = prepareVault({ output: helperPath })
    const root = fixture(t)
    const file = path.join(root, "model-config.enc")
    createCredentialStore({ helper }).save(file, { key: "test-only" })
    const damaged = fs.readFileSync(file)
    damaged[damaged.length - 1] ^= 1
    fs.writeFileSync(file, damaged)
    assert.throws(() => createCredentialStore({ helper }).load(file), /原始凭据已保留/)
    assert.deepEqual(fs.readFileSync(file), damaged)
  },
)
