const assert = require("node:assert/strict")
const test = require("node:test")
const { sortLessons } = require("../public/checkin-schedule.js")

test("latest official start sorts first; absent times use stable discovery and numeric identity", () => {
  assert.deepEqual(
    sortLessons([
      { id: "1", startedAt: 100 },
      { id: "2", startedAt: 300 },
      { id: "3", startedAt: 200 },
    ]).map(x => x.id),
    ["2", "3", "1"],
  )
  assert.deepEqual(
    sortLessons([
      { id: "9", firstSeenAt: 1 },
      { id: "10", firstSeenAt: 1 },
    ]).map(x => x.id),
    ["10", "9"],
  )
})
test("check-in defaults to off and preserves explicit valid settings", () => {
  const { mergeSettings } = require("../public/settings.js")
  assert.equal(mergeSettings().checkin, "off")
  assert.equal(mergeSettings().delayedCheckin, false)
  assert.equal(mergeSettings({ checkin: "immediate" }).checkin, "immediate")
  assert.equal(mergeSettings({ delayedCheckin: true }).delayedCheckin, true)
  assert.equal(mergeSettings({ checkin: "unsupported" }).checkin, "off")
})
