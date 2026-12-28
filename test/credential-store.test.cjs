const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { createCredentialStore } = require("../lib/credential-store.cjs")
const { prepareVault } = require("../scripts/prepare-vault.cjs")

const available = process.platform === "win32"
let helper
test.before((t) => {
  if (!available)
    return
  const directory = fixture(t)
  helper = prepareVault({
    output: path.join(directory, "vault.exe"),
  })
})
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-vault-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
test(
  "Windows credentials survive a fresh application profile and unchanged values do not rewrite the file",
  { skip: !available },
  (t) => {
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
