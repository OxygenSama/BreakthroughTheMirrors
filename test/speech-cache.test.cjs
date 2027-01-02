const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createCredentialStore } = require("../lib/credential-store.cjs")
const { createSpeechCache } = require("../lib/speech-cache.cjs")
const { temporaryProfile } = require("./fixtures/desktop.cjs")

const first = `school.test:7:${"a".repeat(64)}`
const second = `7:${"a".repeat(64)}`
const third = `7:${"b".repeat(64)}`
const text = "Synthetic listening transcript."

function simulatedVault() {
  return createCredentialStore({
    runHelper(_helper, [action], { input, maxBuffer }) {
      // Simulate the helper's base64 limits with a synthetic 512-byte envelope.
      assert.ok(input.length <= 4194304)
      const data = Buffer.from(input, "base64")
      const output = action === "protect"
        ? Buffer.concat([
            Buffer.alloc(512),
            data,
          ])
        : data.subarray(512)
      const encoded = output.toString("base64")
      assert.ok(encoded.length <= maxBuffer)
      return encoded
    },
  })
}

function fixture(t) {
  const file = path.join(temporaryProfile(t), "speech-transcripts.enc")
  const errors = []
  const settings = {
    file,
    vault: simulatedVault(),
    scope: () => "7",
    onError: (...args) => errors.push(args),
  }
  return {
    settings,
    errors,
    read: () => simulatedVault().load(file),
  }
}

test("the original account keys survive switching schools, relogin and restart", (t) => {
  const { settings, errors } = fixture(t)
  let owner = "school.test:7"
  const cache = createSpeechCache({
    ...settings,
    scope: () => owner,
  })
  const key = () => `${cache.scope()}:${"a".repeat(64)}`
  cache.set(key(), text)
  owner = "7"
  assert.equal(cache.get(key()), undefined)
  cache.set(key(), "A separate synthetic transcript.")
  owner = "school.test:7"
  assert.equal(cache.get(key()), text)
  const reopened = createSpeechCache({
    ...settings,
    vault: simulatedVault(),
  })
  assert.equal(reopened.get(first), text)
  assert.equal(reopened.get(second), "A separate synthetic transcript.")
  assert.deepEqual(errors, [])
})

test("unreadable archives and invalid data stay intact while memory hits still work", (t) => {
  for (const value of [
    undefined,
    null,
    [],
    "invalid",
    { [first]: 42 },
    { [first]: "   " },
  ]) {
    const { settings, errors } = fixture(t)
    if (value === undefined)
      fs.writeFileSync(settings.file, "truncated synthetic data")
    else
      settings.vault.save(settings.file, value)
    const original = fs.readFileSync(settings.file)
    const cache = createSpeechCache(settings)
    cache.set(second, text)
    assert.equal(cache.get(second), text)
    assert.equal(cache.flush(), false)
    assert.deepEqual(errors, [
      [true],
    ])
    assert.deepEqual(fs.readFileSync(settings.file), original)
  }
})

test("a temporary read failure merges saved accounts with newer memory entries", (t) => {
  const { settings, errors, read } = fixture(t)
  settings.vault.save(settings.file, { [first]: text, [second]: "Earlier synthetic transcript." })
  const locked = t.mock.method(settings.vault, "load", () => {
    throw new Error("Synthetic read failure")
  })
  const cache = createSpeechCache(settings)
  cache.set(second, "A newer synthetic transcript.")
  assert.equal(cache.get(second), "A newer synthetic transcript.")
  assert.equal(read()[second], "Earlier synthetic transcript.")
  locked.mock.restore()
  assert.equal(cache.flush(), true)
  assert.deepEqual(read(), { [first]: text, [second]: "A newer synthetic transcript." })
  assert.deepEqual(errors, [
    [true],
    [false],
  ])
})

test("a one-off write failure is retried on a hit, another write or exit", (t) => {
  for (const retry of ["hit", "write", "exit"]) {
    const { settings, errors, read } = fixture(t)
    const cache = createSpeechCache(settings)
    const temporary = `${settings.file}.tmp`
    fs.mkdirSync(temporary)
    assert.equal(cache.set(first, text), undefined)
    assert.equal(read(), null)
    assert.deepEqual(errors, [
      [true],
    ])
    fs.rmdirSync(temporary)
    if (retry === "hit")
      assert.equal(cache.get(first), text)
    else if (retry === "write")
      cache.set(second, text)
    else
      assert.equal(cache.flush(), true)
    assert.deepEqual(read(), retry === "write"
      ? { [first]: text, [second]: text }
      : { [first]: text })
    assert.deepEqual(errors, [
      [true],
      [false],
    ])
  }
})

test("repeated failures back off without losing later entries or reporting private details", (t) => {
  const { settings, errors, read } = fixture(t)
  let now = 0
  t.mock.method(Date, "now", () => now)
  const blocked = t.mock.method(settings.vault, "save", () => {
    throw new Error(text)
  })
  const cache = createSpeechCache({
    ...settings,
    onError(...args) {
      errors.push(args)
      throw new Error("A notification failure must not stop the caller")
    },
  })
  cache.set(first, text)
  assert.equal(cache.get(first), text)
  cache.set(second, text)
  assert.equal(cache.get(second), text)
  assert.equal(blocked.mock.callCount(), 2)
  assert.deepEqual(errors, [
    [true],
  ])
  blocked.mock.restore()
  now += 30000
  assert.equal(cache.get(first), text)
  assert.deepEqual(errors, [
    [true],
    [false],
  ])
  assert.deepEqual(read(), { [first]: text, [second]: text })
})

test("the exact UTF-8 JSON budget leaves room for encoded input and output", (t) => {
  const { settings, errors, read } = fixture(t)
  const cache = createSpeechCache(settings)
  const prefix = "合成文字\"\n".repeat(110000)
  const padding = 2 * 1024 * 1024 - Buffer.byteLength(JSON.stringify({ [first]: prefix }))
  const exact = prefix + "a".repeat(padding)
  cache.set(first, exact)
  assert.equal(Buffer.byteLength(JSON.stringify(read())), 2 * 1024 * 1024)
  cache.set(second, exact + "x".repeat(first.length - second.length + 1))
  assert.equal(cache.get(second), undefined)
  assert.equal(read()[first], exact)
  assert.deepEqual(errors, [])
})

test("recent hits are retained when another transcript exceeds the remaining space", (t) => {
  const { settings, errors, read } = fixture(t)
  const cache = createSpeechCache(settings)
  const large = "合成\n".repeat(95000)
  cache.set(first, large)
  cache.set(second, large)
  assert.equal(cache.get(first), large)
  cache.set(third, large)
  assert.equal(cache.get(second), undefined)
  assert.deepEqual(Object.keys(read()), [first, third])
  assert.deepEqual(errors, [])
})
