const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { createSettingsStore } = require("../lib/settings-store.cjs")
const { resolvePolicy, updatePolicy, normalizePolicies } = require("../public/ai-policy.js")
const withCredentials = require("./fixtures/credential-url.cjs")

test("course generation and submission override independently and stay within the account", () => {
  let policies = updatePolicy({}, "7", "42", "generate", "on")
  policies = updatePolicy(policies, "7", "42", "submit", "off")
  const settings = { aiGenerate: false, aiSubmit: true, courseAIPolicies: policies }
  assert.equal(resolvePolicy(settings, "7", "42").generate, true)
  assert.equal(resolvePolicy(settings, "7", "42").submit, false)
  assert.equal(resolvePolicy(settings, "8", "42").generate, false)
  assert.equal(resolvePolicy(settings, "8", "42").submit, false)
  assert.equal(resolvePolicy(settings, "7", "43").submit, false)
  assert.equal(resolvePolicy(settings, "7", null).generate, false)
  assert.equal(resolvePolicy(settings, "7", null).submit, false)
  policies = updatePolicy(policies, "7", "42", "generate", "inherit")
  policies = updatePolicy(policies, "7", "42", "submit", "inherit")
  assert.deepEqual(policies, {})
  assert.deepEqual(
    normalizePolicies({
      bad: {
        42: { generate: "on" },
      },
      7: {
        42: { generate: "bad" },
        43: { submit: "off" },
      },
    }),
    {
      7: {
        43: { generate: "inherit", submit: "off" },
      },
    },
  )
})
test("theme and course exceptions survive partial saves and a restart", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pojing-policy-"))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const store = createSettingsStore({ directory })
  store.setUI({
    themeColor: "lavender",
    courseAIPolicies: updatePolicy({}, "7", "42", "submit", "on"),
  })
  store.flush()
  const restarted = createSettingsStore({ directory })
  restarted.setUI({ glass: true })
  restarted.flush()
  const again = createSettingsStore({ directory })
  assert.equal(again.ui.themeColor, "lavender")
  assert.equal(resolvePolicy(again.ui, "7", "42").submit, true)
})
test("API form validates inline without requiring a replacement key for existing connections", () => {
  const { validateConnection: validate } = require("../public/form-validation.js")
  assert.deepEqual(Object.keys(validate({})), ["url", "model"])
  assert.deepEqual(validate({ url: "https://api.example.com/v1", model: "model", key: "" }), {})
  assert.deepEqual(validate({ url: "http://localhost:3000/v1", model: "model" }), {})
  for (const url of [
    "http://example.com",
    withCredentials("https://example.com"),
    "https://example.com?key=secret",
    "javascript:alert(1)",
  ])
    assert(validate({ url, model: "x" }).url)
  assert(validate({ url: "https://example.com", model: "x", key: "key\nextra" }).key)
})
