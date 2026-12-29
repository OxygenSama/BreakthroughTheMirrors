const assert = require("node:assert/strict")
const test = require("node:test")
const { normalizeCourses, loadCourses, setCoursePinned } = require("../lib/courses.cjs")

test("official pinned and ordinary course groups are merged without duplicates", () => {
  const courses = normalizeCourses({
    top_list: [
      {
        classroom_id: 9,
        course: { name: "置顶课程" },
      },
    ],
    list: [
      {
        classroom_id: 9,
        course: { name: "置顶课程" },
      },
      {
        classroom_id: 10,
        course: { name: "普通课程" },
      },
      { classroom_id: "invalid" },
    ],
  })
  assert.equal(courses.length, 2)
  assert.equal(courses[0].id, "9")
  assert(courses[0].pinned)
  assert(!courses[1].pinned)
  assert.equal(courses[0].url, "https://changjiang.yuketang.cn/v2/web/studentLog/9")
})
test("pin toggles use the official student classroom endpoint and reread the official list", async () => {
  let pinned = false
  const calls = []
  const platform = {
    requireLogin() {},
    cookies: new Map([
      ["csrftoken", "local-test"],
    ]),
    async request(url, options) {
      calls.push({ url, options })
      if (options?.method === "POST") {
        pinned = options.data.flag === 1
        return {
          body: {
            errcode: 0,
            data: {
              flag: Number(pinned),
            },
          },
        }
      }
      return {
        body: {
          data: {
            list: [
              {
                classroom_id: 42,
                course: { name: "课程" },
                top_time: pinned ? 123 : 0,
              },
            ],
          },
        },
      }
    },
  }
  let result = await setCoursePinned(platform, "42", true)
  assert(result.verified)
  assert(result.courses[0].pinned)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[1], {
    url: "/v2/api/web/classrooms/toggletop",
    options: {
      method: "POST",
      headers: { "xtbz": "ykt", "x-csrftoken": "local-test" },
      data: { classroom_id: "42", flag: 1 },
    },
  })
  result = await setCoursePinned(platform, "42", false)
  assert(result.verified)
  assert(!result.courses[0].pinned)
  await assert.rejects(setCoursePinned(platform, "43", true), /当前账号/)
  await assert.rejects(setCoursePinned(platform, "42", "true"), /参数/)
})
test("pin failures and delayed synchronization cannot be reported as confirmed success", async () => {
  let fail = true
  const platform = {
    requireLogin() {},
    async request(_url, options) {
      return {
        body:
          options?.method === "POST"
            ? fail
              ? { errcode: 401, errmsg: "Expired" }
              : {
                  errcode: 0,
                  data: { flag: 1 },
                }
            : {
                data: {
                  list: [
                    { classroom_id: 42, top_time: "0" },
                  ],
                },
              },
      }
    },
  }
  await assert.rejects(setCoursePinned(platform, "42", true), /Expired/)
  fail = false
  const result = await setCoursePinned(platform, "42", true)
  assert.equal(result.verified, false)
  assert.equal(result.courses[0].pinned, false)
})
test("all-course loading uses the official list endpoint and never treats an error as an empty list", async () => {
  let requestPath
  const platform = {
    requireLogin() {},
    async request(path) {
      requestPath = path
      return {
        body: {
          data: {
            list: [
              {
                classroom_id: 10,
                course: { name: "课程" },
              },
            ],
          },
        },
      }
    },
  }
  assert.equal((await loadCourses(platform)).length, 1)
  assert.equal(requestPath, "/v2/api/web/courses/list?identity=2")
  platform.request = async () => ({
    body: { success: false, errmsg: "Expired" },
  })
  await assert.rejects(loadCourses(platform), /Expired/)
})

test("pinning an already loaded course skips a redundant membership request", async () => {
  let calls = 0
  let pinned = false
  const p = {
    profile: { id: "7" },
    epoch: 0,
    requireLogin() {},
    async request(_url, options) {
      calls++
      if (options?.method === "POST") {
        pinned = true
        return {
          body: {
            errcode: 0,
            data: { flag: 1 },
          },
        }
      }
      return {
        body: {
          data: {
            list: [
              { classroom_id: 42, is_top: pinned },
            ],
          },
        },
      }
    },
  }
  await loadCourses(p)
  const result = await setCoursePinned(p, "42", true)
  assert(result.verified)
  assert.equal(calls, 3)
  p.profile = { id: "8" }
  p.epoch++
  await setCoursePinned(p, "42", true)
  assert.equal(calls, 6)
})

test("an explicit unpinned flag takes precedence over a historical top timestamp", () => {
  const courses = normalizeCourses({
    list: [
      { classroom_id: 42, is_top: false, top_time: 123 },
      { classroom_id: 43, is_top: "0", top_time: 123 },
    ],
  })
  assert(courses.every(course => !course.pinned))
})
test("verification retries only reads while the official list catches up", async () => {
  let pinned = false
  let reads = 0
  let writes = 0
  let lag = 2
  const p = {
    profile: { id: "7" },
    epoch: 0,
    requireLogin() {},
    async request(_url, options) {
      if (options?.method === "POST") {
        writes++
        pinned = options.data.flag === 1
        return {
          body: {
            errcode: 0,
            data: {
              flag: Number(pinned),
            },
          },
        }
      }
      reads++
      return {
        body: {
          data: {
            list: [
              { classroom_id: 42, is_top: pinned && lag-- <= 0 },
            ],
          },
        },
      }
    },
  }
  const result = await setCoursePinned(p, "42", true, {
    wait: async () => {},
  })
  assert(result.verified)
  assert.equal(writes, 1)
  assert.equal(reads, 4)
})
test("a lost write response is recovered by reading the state without repeating the write", async () => {
  let pinned = false
  let writes = 0
  const p = {
    profile: { id: "7" },
    epoch: 0,
    requireLogin() {},
    async request(_url, options) {
      if (options?.method === "POST") {
        writes++
        pinned = true
        throw new Error("response lost")
      }
      return {
        body: {
          data: {
            list: [
              { classroom_id: 42, is_top: pinned },
            ],
          },
        },
      }
    },
  }
  assert((await setCoursePinned(p, "42", true)).verified)
  assert.equal(writes, 1)
})
test("a fresh explicit false flag overrides a duplicate stale top group entry", () => {
  const courses = normalizeCourses({
    top_list: [
      { classroom_id: 42, is_top: true },
    ],
    list: [
      { classroom_id: 42, is_top: false, top_time: 123 },
    ],
  })
  assert.equal(courses.length, 1)
  assert.equal(courses[0].pinned, false)
})
