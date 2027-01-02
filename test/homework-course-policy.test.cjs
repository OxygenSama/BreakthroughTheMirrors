const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const policy = require("../public/ai-policy.js")

test("classroom-only delays never authorize homework submission", () => {
  for (const submit of ["1min", "5min"]) {
    const settings = {
      courseAIPolicies: {
        7: {
          42: { generate: "on", autoStart: "on", submit },
        },
      },
    }
    assert.equal(policy.resolvePolicy(settings, "7", "42").submit, true)
    const homework = policy.resolveHomeworkPolicy(settings, "7", "42")
    assert.equal(homework.submit, false)
    assert.equal(homework.submitMode, "off")
    assert.equal(homework.invalidSubmitMode, true)
  }
})

test("classroom settings remain separate and cannot silently authorize homework submissions", () => {
  const { mergeSettings } = require("../public/settings.js")
  const old = {
    courseAIPolicies: {
      7: {
        42: { generate: "on", submit: "on" },
      },
    },
  }
  const migrated = mergeSettings(old)
  assert.equal(migrated.courseAIPolicies[7][42].submit, "on")
  assert.equal(migrated.homeworkCoursePolicies[7][42].submit, "off")
  assert.equal(migrated.homeworkCoursePolicies[7][42].manualStart, "on")
  migrated.homeworkCoursePolicies[7][42].submit = "on"
  assert.equal(
    mergeSettings(migrated, { themeColor: "mint" }).homeworkCoursePolicies[7][42].submit,
    "on",
  )
})
test("new course defaults are manual start with generation and submission off, isolated by account", () => {
  let map = {}
  for (const field of ["manualStart", "generate", "submit"]) {
    map = policy.updatePolicy(map, "7", "42", field, field === "manualStart"
      ? "on"
      : "off")
  }
  const p = policy.resolvePolicy({ courseAIPolicies: map }, "7", "42")
  assert(p.manualStart)
  assert(!p.generate && !p.submit)
  assert(!policy.resolvePolicy({ courseAIPolicies: map }, "8", "42").generate)
})

test("legacy manual/generation flags do not turn on automatic starting", async (t) => {
  let reads = 0
  const r = createHomeworkRunner({
    getPlatform: () => ({
      profile: { id: "7" },
      epoch: 0,
    }),
    getSettings: () => ({
      homeworkCoursePolicies: {
        7: {
          42: { manualStart: "off", generate: "on", submit: "on" },
        },
      },
    }),
    homework: {
      scan: async () => {
        reads++
        return { items: [] }
      },
    },
  })
  t.after(() => r.close())
  await r.pump()
  assert.equal(reads, 0)
  assert(
    !policy.resolvePolicy(
      {
        courseAIPolicies: {
          7: {
            42: { manualStart: "off", generate: "on" },
          },
        },
      },
      "7",
      "42",
    ).autoStart,
  )
})
