const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkDiscovery } = require("../lib/homework-discovery.cjs")
const { createHomeworkService, mergeActivities } = require("../lib/homework.cjs")
const { resolveHomeworkPolicy } = require("../public/ai-policy.js")

function classroomPaper(courseId, examId) {
  return {
    id: `${courseId}:exam:${examId}`,
    courseId,
    examId,
    source: "classroom-exam",
    type: 5,
    status: "pending",
    canOpen: true,
  }
}

function fixture(courseIds, autoStart = "on") {
  const owner = "7"
  const todo = new Map()
  const classroom = new Map()
  const failedTodo = new Set()
  const unavailableCovers = new Set()
  const incompleteClassroom = new Set()
  const policies = Object.fromEntries(
    courseIds.map(id => [
      id,
      { autoStart, generate: "on", submit: "off" },
    ]),
  )
  const settings = {
    courseAIPolicies: { [owner]: policies },
  }
  let clock = Date.UTC(2026, 0, 5)
  const discovery = createHomeworkDiscovery({
    now: () => clock,
    resolvePolicy: (account, course) => resolveHomeworkPolicy(settings, account, course),
  })
  discovery.begin(owner)

  const platform = {
    profile: { id: owner },
    epoch: 0,
    requireLogin() {},
    async request(route) {
      const { pathname } = new URL(route, "https://fixture.invalid")
      const result = data => ({
        body: { data },
      })
      if (pathname === "/v2/api/web/courses/list") {
        return result({
          list: courseIds.map(classroom_id => ({ classroom_id })),
        })
      }
      if (/^\/v2\/api\/web\/classrooms\/\d+$/.test(pathname))
        return result({ sku_id: 41 })
      const todoMatch = pathname.match(/\/classroom\/(\d+)\/41\/todo_list\/$/)
      if (todoMatch) {
        const [, courseId] = todoMatch
        if (failedTodo.has(courseId))
          throw new Error("Course to-do failure")
        return result({ items: todo.get(courseId) || [] })
      }
      const leafMatch = pathname.match(/\/leaf_info\/(\d+)\/(\d+)\/$/)
      if (leafMatch) {
        const [, courseId, leafId] = leafMatch
        const leaf = todo.get(courseId).find(item => String(item.leaf_id) === leafId)
        return result({
          content_info: { leaf_type_id: leaf.detail_resource || leaf.leaf_type_id },
        })
      }
      if (pathname === "/v/exam/cover") {
        if (
          unavailableCovers.has(
            new URL(route, "https://fixture.invalid").searchParams.get("exam_id"),
          )
        ) {
          throw new Error("Cover unavailable")
        }
        return result({
          result: { status: 0 },
        })
      }
      assert.fail(`Unexpected fixture request ${route}`)
    },
  }
  const service = createHomeworkService({
    classroomExams: {
      async list(_platform, course) {
        const listIncomplete = incompleteClassroom.has(course.id)
        return {
          items: classroom.get(course.id) || [],
          detailFailures: Number(listIncomplete),
          listIncomplete,
        }
      },
    },
  })
  return {
    todo,
    classroom,
    failedTodo,
    incompleteClassroom,
    discovery,
    owner,
    unavailableCovers,
    advance(ms) {
      clock += ms
    },
    async scan() {
      const list = await service.scan(platform, { force: true })
      const coverage = service.coverage(list)
      const existingIds = discovery.observe(owner, list.items, { coverage })
      const readyIds = discovery.candidates(owner, list.items).map(({ item }) => item.id)
      return {
        ...list,
        coverage,
        existingIds,
        readyIds,
      }
    },
  }
}

test("partial course scans establish a baseline only for sources they successfully read", async () => {
  const f = fixture(["42", "43"])
  const first = { leaf_id: 1, type: 6 }
  f.todo.set("42", [first])
  f.failedTodo.add("43")
  f.incompleteClassroom.add("43")
  const login = await f.scan()
  assert.equal(login.failedCourses, 1)
  assert.equal(login.coverage.complete.has("43:todo"), false)
  assert.equal(login.coverage.complete.has("43:exam"), false)
  assert.deepEqual(login.existingIds, ["42:1"])
  assert.deepEqual(login.readyIds, [])

  const missed = { leaf_id: 2, type: 6 }
  f.advance(1000)
  f.failedTodo.delete("43")
  f.todo.set("43", [missed])
  f.todo.set("42", [
    first,
    { leaf_id: 3, type: 6 },
  ])
  const recoveredTodo = await f.scan()
  assert.equal(recoveredTodo.coverage.complete.has("43:todo"), true)
  assert.equal(recoveredTodo.coverage.complete.has("43:exam"), false)
  assert.deepEqual([...recoveredTodo.existingIds].sort(), ["42:1", "43:2"])
  assert.deepEqual(recoveredTodo.readyIds, ["42:3"])
  f.discovery.consume(f.owner, "42:3")

  f.incompleteClassroom.delete("43")
  const latePaper = classroomPaper("43", "91")
  f.classroom.set("43", [latePaper])
  f.todo.set("43", [
    missed,
    { leaf_id: 4, type: 6 },
  ])
  const recoveredClassroom = await f.scan()
  assert.equal(recoveredClassroom.coverage.complete.has("43:exam"), true)
  assert.deepEqual([...recoveredClassroom.existingIds].sort(), ["42:1", "43:2", latePaper.id])
  assert.deepEqual(recoveredClassroom.readyIds, ["43:4"])
})

test("a login-time paper stays protected when course and classroom scans merge its IDs", async () => {
  const f = fixture(["42"])
  const leaf = { leaf_id: 31, leaf_type_id: 81, type: 5 }
  const exam = classroomPaper("42", "81")
  f.todo.set("42", [leaf])
  assert.deepEqual((await f.scan()).existingIds, ["42:31"])

  f.classroom.set("42", [exam])
  const both = await f.scan()
  assert.deepEqual(
    both.items.map(item => item.id),
    [exam.id],
  )
  assert.deepEqual([
    ...both.coverage.aliases.get(exam.id),
  ].sort(), ["42:31", exam.id])
  assert.deepEqual(both.existingIds, [exam.id])
  assert.deepEqual(both.readyIds, [])

  f.todo.delete("42")
  const classroomOnly = await f.scan()
  assert.deepEqual(classroomOnly.existingIds, [exam.id])
  assert.deepEqual(classroomOnly.readyIds, [])
})

test("a newly detected paper keeps one delayed start when its merged exam ID replaces the leaf ID", async () => {
  const f = fixture(["42"], "2")
  await f.scan()
  f.advance(1000)
  f.todo.set("42", [
    { leaf_id: 32, leaf_type_id: 82, type: 5 },
  ])
  const first = await f.scan()
  assert.deepEqual(
    first.items.map(item => item.id),
    ["42:32"],
  )
  assert.deepEqual(first.readyIds, [])
  assert.equal(f.discovery.hasPending(f.owner), true)

  f.advance(60000)
  const exam = classroomPaper("42", "82")
  f.classroom.set("42", [exam])
  const merged = await f.scan()
  assert.deepEqual(
    merged.items.map(item => item.id),
    [exam.id],
  )
  assert.deepEqual(merged.existingIds, [])
  assert.deepEqual(merged.readyIds, [])

  f.advance(60000)
  assert.deepEqual((await f.scan()).readyIds, [exam.id])
  f.discovery.consume(f.owner, exam.id)
  assert.equal(f.discovery.hasPending(f.owner), false)
  assert.deepEqual((await f.scan()).readyIds, [])
})

test("a recovered course resolves its old leaf before allowing an undated classroom exam", async () => {
  const f = fixture(["42"])
  f.failedTodo.add("42")
  await f.scan()
  f.failedTodo.clear()
  f.advance(1000)
  const leaf = { type: 5, leaf_id: 31 }
  f.todo.set("42", [leaf])
  const other = classroomPaper("42", "82")
  f.classroom.set("42", [
    classroomPaper("42", "81"),
    other,
  ])
  assert.deepEqual((await f.scan()).readyIds, [])
  leaf.detail_resource = 81
  other.publishedAt = Date.UTC(2026, 0, 5) + 1000
  const linked = await f.scan()
  assert.deepEqual(linked.existingIds, ["42:exam:81"])
  assert.deepEqual(linked.readyIds, ["42:exam:82"])
})

test("a paper discovered by a manual page visit is never promoted to an automatic start", async () => {
  const f = fixture(["42"])
  await f.scan()
  const paper = classroomPaper("42", "90")
  f.classroom.set("42", [
    { ...paper, observedOnly: true },
  ])
  const observed = await f.scan()
  assert.deepEqual(observed.existingIds, [paper.id])
  assert.deepEqual(observed.readyIds, [])
  f.classroom.set("42", [
    paper,
    classroomPaper("42", "91"),
  ])
  assert.deepEqual((await f.scan()).readyIds, ["42:exam:91"])
})

test("a merged paper retains an earlier publication date than the displayed opening date", async () => {
  const f = fixture(["42"])
  await f.scan()
  const login = Date.UTC(2026, 0, 5)
  f.advance(120000)
  f.todo.set("42", [
    {
      leaf_id: 35,
      leaf_type_id: 81,
      type: 5,
      publish_time: login - 60000,
    },
  ])
  const exam = {
    ...classroomPaper("42", "81"),
    publishedAt: login + 60000,
  }
  f.classroom.set("42", [exam])
  const result = await f.scan()
  assert.equal(result.items[0].publishedAt, exam.publishedAt)
  assert.deepEqual(result.existingIds, [exam.id])
  assert.deepEqual(result.readyIds, [])
})

test("a merged row cannot bypass a failed course login scan using a successful classroom scan", async () => {
  const f = fixture(["42"])
  f.failedTodo.add("42")
  await f.scan()
  f.failedTodo.clear()
  const exam = classroomPaper("42", "81")
  f.todo.set("42", [
    { leaf_id: 35, leaf_type_id: 81, type: 5 },
  ])
  f.classroom.set("42", [exam])
  const recovered = await f.scan()
  assert.deepEqual(recovered.existingIds, [exam.id])
  assert.deepEqual(recovered.readyIds, [])
  f.classroom.set("42", [
    exam,
    classroomPaper("42", "82"),
  ])
  assert.deepEqual((await f.scan()).readyIds, ["42:exam:82"])
})

test("an exam identity learned before a failed cover request survives a change of source", async () => {
  const f = fixture(["42"])
  f.todo.set("42", [
    { leaf_id: 5, type: 5, detail_resource: 98 },
  ])
  f.unavailableCovers.add("98")
  const login = await f.scan()
  assert.deepEqual(login.existingIds, ["42:5"])
  assert.equal(login.detailFailures, 1)
  f.todo.clear()
  f.classroom.set("42", [
    classroomPaper("42", "98"),
    classroomPaper("42", "99"),
  ])
  const next = await f.scan()
  assert.deepEqual(next.existingIds, ["42:exam:98"])
  assert.deepEqual(next.readyIds, ["42:exam:99"])
})

test("duplicate course rows retain pre-login publication and progress, even with missing values in the last row", async () => {
  const f = fixture(["42"])
  await f.scan()
  const before = Date.UTC(2026, 0, 4)
  const after = Date.UTC(2026, 0, 6)
  f.advance(2 * 86400000)
  f.todo.set("42", [
    {
      leaf_id: 71,
      leaf_type_id: 91,
      type: 5,
      publish_time: before,
    },
    {
      leaf_id: 71,
      leaf_type_id: 91,
      type: 5,
      publish_time: after,
    },
    {
      leaf_id: 72,
      leaf_type_id: 92,
      type: 5,
      is_started: 1,
    },
    { leaf_id: 72, leaf_type_id: 92, type: 5 },
    {
      leaf_id: 73,
      leaf_type_id: 93,
      type: 5,
      result: { status: 2 },
    },
    {
      leaf_id: 74,
      leaf_type_id: 94,
      type: 5,
      is_completed: "1",
    },
    {
      leaf_id: 75,
      leaf_type_id: 95,
      type: 5,
      publish_time: after,
    },
  ])
  const next = await f.scan()
  assert.deepEqual(next.existingIds, ["42:71"])
  assert.equal(next.items.find(x => x.id === "42:72").status, "in-progress")
  assert.deepEqual(
    next.items.map(x => x.id),
    ["42:71", "42:72", "42:75"],
  )
  assert.deepEqual(next.readyIds, ["42:75"])
})

test("student work in progress survives a stale unopened cover and classroom merge", async () => {
  const f = fixture(["42"])
  await f.scan()
  f.todo.set("42", [
    {
      leaf_id: 31,
      leaf_type_id: 81,
      type: 5,
      is_started: true,
    },
    {
      leaf_id: 32,
      leaf_type_id: 82,
      type: 5,
      result: { status: 1 },
    },
    { leaf_id: 33, leaf_type_id: 83, type: 5 },
  ])
  f.classroom.set("42", [
    classroomPaper("42", "82"),
  ])
  const result = await f.scan()
  assert.deepEqual(result.readyIds, ["42:33"])
  for (const id of ["42:31", "42:exam:82"]) {
    const paper = result.items.find(item => item.id === id)
    assert.equal(paper.status, "in-progress")
    assert.equal(paper.statusLabel, "进行中")
  }
})

test("merging duplicate exams always keeps completion ahead of progress, independent of row order", () => {
  const classroom = classroomPaper("42", "81")
  const course = {
    id: "42:31",
    courseId: "42",
    resourceId: "81",
    type: 5,
    status: "in-progress",
  }
  for (const reverse of [false, true]) {
    const merge = (a, b) => mergeActivities(reverse
      ? [b, a]
      : [a, b])[0]
    assert.equal(merge(classroom, course).status, "in-progress")
    assert.equal(merge({ ...classroom, completed: true }, course).status, "submitted")
    const finished = merge(classroom, { ...course, status: "submitted" })
    assert.equal(finished.completed, true)
    assert.equal(finished.status, "submitted")
    assert.equal(finished.id, classroom.id)
  }
})

test("completion from the course prevents a stale classroom row from starting now or on a later scan", async () => {
  const f = fixture(["42"])
  await f.scan()
  const finished = {
    leaf_id: 31,
    leaf_type_id: 81,
    type: 5,
    is_completed: true,
  }
  f.todo.set("42", [
    finished,
    { ...finished, is_completed: false },
  ])
  f.classroom.set("42", [
    classroomPaper("42", "81"),
  ])
  const merged = await f.scan()
  assert.deepEqual(merged.items, [])
  assert.deepEqual(merged.existingIds, [])
  f.todo.clear()
  f.classroom.set("42", [
    classroomPaper("42", "81"),
    classroomPaper("42", "82"),
  ])
  assert.deepEqual((await f.scan()).readyIds, ["42:exam:82"])
})
