const assert = require("node:assert/strict")
const test = require("node:test")
const { createCoursePins } = require("../public/course-pins.js")

test("pin button feedback changes before the official request completes", async () => {
  let courses = [
    { id: "1", pinned: false },
    { id: "2", pinned: false },
  ]
  let release
  const owner = "7"
  let paints = 0
  const pins = createCoursePins({
    getOwner: () => owner,
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: () => new Promise(resolve => (release = resolve)),
    onChange: () => paints++,
  })
  const request = pins.toggle("2")
  assert.equal(courses.find(c => c.id === "2").pinned, true)
  assert(pins.isPending("2"))
  assert.equal(paints, 1)
  assert.equal(
    pins
      .merge([
        { id: "1", pinned: false },
        { id: "2", pinned: false },
      ])
      .find(c => c.id === "2").pinned,
    true,
  )
  await Promise.resolve()
  release({
    verified: true,
    courses: [
      { id: "2", pinned: true },
      { id: "1", pinned: false },
    ],
    pinned: true,
  })
  await request
  assert(!pins.isPending("2"))
  assert.equal(courses[0].id, "2")
})
test("failed pin synchronization restores the previous status and order", async () => {
  let courses = [
    { id: "1", pinned: false },
    { id: "2", pinned: false },
  ]
  let error
  const pins = createCoursePins({
    getOwner: () => "7",
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: async () => {
      throw new Error("离线")
    },
    onError: e => (error = e),
  })
  await pins.toggle("2")
  assert.deepEqual(courses, [
    { id: "1", pinned: false },
    { id: "2", pinned: false },
  ])
  assert.equal(error.message, "离线")
  assert(!pins.isPending("2"))
})
test("different course requests are serialized while both update immediately", async () => {
  let courses = [
    { id: "1", pinned: false },
    { id: "2", pinned: false },
  ]
  let release
  const calls = []
  const pins = createCoursePins({
    getOwner: () => "7",
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: async (id) => {
      calls.push(id)
      if (id === "1")
        await new Promise(resolve => (release = resolve))
      return {
        verified: true,
        courses: [
          { id: "1", pinned: true },
          { id: "2", pinned: id === "2" },
        ],
      }
    },
  })
  const first = pins.toggle("1")
  const second = pins.toggle("2")
  assert(courses.every(c => c.pinned))
  await Promise.resolve()
  assert.deepEqual(calls, ["1"])
  release()
  await Promise.all([first, second])
  assert.deepEqual(calls, ["1", "2"])
  assert(courses.every(c => c.pinned))
})
test("an old account response cannot replace the newly logged-in account course list", async () => {
  let owner = "7"
  let courses = [
    { id: "1", pinned: false },
  ]
  let release
  const pins = createCoursePins({
    getOwner: () => owner,
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: () => new Promise(resolve => (release = resolve)),
  })
  const pending = pins.toggle("1")
  await Promise.resolve()
  owner = "8"
  pins.reset()
  courses = [
    { id: "9", pinned: false },
  ]
  release({
    verified: true,
    courses: [
      { id: "1", pinned: true },
    ],
  })
  await pending
  assert.deepEqual(courses, [
    { id: "9", pinned: false },
  ])
})

test("a second click during synchronization applies the latest intent instead of being ignored", async () => {
  let courses = [
    { id: "1", pinned: false },
  ]
  let release
  const calls = []
  const pins = createCoursePins({
    getOwner: () => "7",
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: async (id, pinned) => {
      calls.push(pinned)
      if (calls.length === 1)
        await new Promise(resolve => (release = resolve))
      return {
        verified: true,
        pinned,
        courses: [
          { id, pinned },
        ],
      }
    },
  })
  const first = pins.toggle("1")
  await Promise.resolve()
  const last = pins.toggle("1")
  assert.equal(courses[0].pinned, false)
  release()
  await Promise.all([first, last])
  assert.deepEqual(calls, [true, false])
  assert.equal(courses[0].pinned, false)
  assert(!pins.isPending("1"))
})
test("an old list response cannot overwrite either an intent or its confirmed result", async () => {
  let courses = [
    { id: "1", pinned: false },
  ]
  let release
  const pins = createCoursePins({
    getOwner: () => "7",
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: () => new Promise(resolve => (release = resolve)),
  })
  const stale = pins.revision()
  const pending = pins.toggle("1")
  assert.equal(pins.merge([
    { id: "1", pinned: false },
  ], { revision: stale })[0].pinned, true)
  const during = pins.revision()
  await Promise.resolve()
  release({
    verified: true,
    courses: [
      { id: "1", pinned: true },
    ],
  })
  await pending
  assert.equal(pins.merge([
    { id: "1", pinned: false },
  ], { revision: during })[0].pinned, true)
})
test("unconfirmed server results restore the last confirmed state and report a failure", async () => {
  let courses = [
    { id: "1", pinned: false },
  ]
  let failed = 0
  const pins = createCoursePins({
    getOwner: () => "7",
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: async () => ({
      verified: false,
      courses: [
        { id: "1", pinned: false },
      ],
    }),
    onError: () => failed++,
  })
  await pins.toggle("1")
  assert.equal(courses[0].pinned, false)
  assert.equal(failed, 1)
})
test("one unpin click survives acknowledged but delayed official list propagation", async () => {
  let courses = [
    { id: "1", pinned: true },
  ]
  let calls = 0
  const pins = createCoursePins({
    getOwner: () => "7",
    getCourses: () => courses,
    setCourses: c => (courses = c),
    save: async (id, pinned) => {
      calls++
      return {
        verified: false,
        accepted: true,
        pinned,
        courses: [
          { id, pinned: true },
        ],
      }
    },
  })
  await pins.toggle("1")
  assert.equal(calls, 1)
  assert.equal(courses[0].pinned, false)
  assert.equal(pins.merge([
    { id: "1", pinned: true },
  ])[0].pinned, false)
  assert.equal(pins.merge([
    { id: "1", pinned: false },
  ])[0].pinned, false)
})
