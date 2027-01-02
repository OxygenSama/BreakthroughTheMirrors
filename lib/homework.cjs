const { classify, isListeningCover } = require("./assignment-kind.cjs")
const { createClassroomExams } = require("./classroom-exams.cjs")
const { loadCourses } = require("./courses.cjs")
const {
  publishedLeaves,
  historyItem,
  applyExamCover,
  reportedProgress,
} = require("./homework-history.cjs")
const { timestamp, earliest, recordPublication, assignmentTime } = require("./homework-time.cjs")
const { cleanText, PlatformError } = require("./platform.cjs")

const numeric = value => /^\d{1,30}$/.test(String(value || ""))
const { inspectReceipt, httpBody } = require("./api-receipt.cjs")

function dataOf(body) {
  const { consistent, failure } = inspectReceipt(body)
  if (!consistent) {
    const reason = [body?.errmsg, body?.msg, body?.message]
      .filter(value => typeof value === "string")
      .map(value =>
        cleanText(value)
          .replace(/[\r\n]+/g, " ")
          .slice(0, 240),
      )
      .find(value => value && !/^(?:success|ok|成功)[.!。！]*$/i.test(value))
    const error = new Error(`官方未能返回作业信息${reason
      ? `，${reason}`
      : ""}`)
    if (failure !== undefined)
      error.code = failure
    throw error
  }
  const data = body.data ?? body
  return data?.data && typeof data.data === "object"
    ? data.data
    : data
}
const homeworkData = response => dataOf(httpBody(response))
function failureCause(error) {
  const code = Number(error?.code)
  if ([401, 403, 10011].includes(code))
    return "access"
  if (code === 429)
    return "limit"
  if (
    code === 408
    || code === 504
    || error?.name === "TimeoutError"
    || error?.code === "ETIMEDOUT"
    || (error instanceof PlatformError && error.message.includes("请求超时"))
  ) {
    return "timeout"
  }
  if (code >= 500 && code <= 599)
    return "server"
  if (
    ["ECONNRESET", "ENETUNREACH", "EAI_AGAIN"].includes(error?.code)
    || (error instanceof PlatformError && error.message.includes("连接雨课堂失败"))
  ) {
    return "network"
  }
  return "unavailable"
}
// Retry only the failed GET, through the same account and rate-limit checks.
async function readCourseData(platform, route, headers, check) {
  for (let attempt = 0; ; attempt++) {
    check()
    try {
      const value = homeworkData(await platform.request(route, { headers }))
      check()
      return value
    }
    catch (error) {
      check()
      if (attempt || !["timeout", "network", "server"].includes(failureCause(error)))
        throw error
    }
  }
}
function courseSku(info) {
  const sku = [info?.sku_id, info?.free_sku_id].find(
    value => numeric(value) && !/^0+$/.test(String(value)),
  )
  if (sku === undefined)
    throw new Error("课程未返回作业编号")
  return String(sku)
}
function courseIssue(course, stage, error) {
  // Keep upstream error text, URLs and account details out of the rendered warning.
  return {
    courseName: course.name,
    stage,
    cause: failureCause(error),
  }
}
function retainProgress(item, row, previous = item) {
  const progress = reportedProgress(row, item.type === 5)
  if (previous?.completed || progress >= 2) {
    item.completed = true
    item.status = "submitted"
  }
  else if (previous?.status === "in-progress" || progress === 1) {
    item.status = "in-progress"
  }
}
function normalizeHomework(data, course, sku, { includeCompleted = false, todoPublished } = {}) {
  const list = Array.isArray(data)
    ? data
    : data?.result || data?.results || data?.list || data?.items
  if (!Array.isArray(list))
    throw new TypeError("官方作业列表格式异常")
  const found = new Map()
  for (const item of list) {
    const type = Number(item.type ?? item.leaf_type ?? item.activity_type)
    const leaf = String(item.leaf_id ?? item.leafId ?? item.id ?? "")
    if (![5, 6, 9].includes(type) || !numeric(leaf))
      continue
    const id = `${course.id}:${leaf}`
    const previous = found.get(id)
    const publishedAt = recordPublication(todoPublished, id, item, previous?.publishedAt, {
      fromList: true,
    })
    found.set(id, {
      id,
      courseId: course.id,
      courseName: course.name,
      leafId: leaf,
      skuId: String(sku),
      resourceId: String(item.leaf_type_id ?? ""),
      universityId: String(course.universityId || ""),
      platformId: String(course.platformId || 3),
      courseSign: String(course.courseSign || ""),
      publishedAt,
      type,
      kind: { 5: "试卷", 6: "作业", 9: "小测" }[type],
      title: cleanText(item.name ?? item.title ?? item.leaf_name ?? "未命名作业"),
      description: cleanText(item.description ?? item.body ?? "").slice(0, 4000),
      listening: isListeningCover(item),
      ...assignmentTime(previous, item),
      locked: !!(item.is_locked || item.locked),
    })
    const normalized = found.get(id)
    const count = Number(item.question_count ?? item.problem_count ?? item.questionCount)
    if (Number.isSafeInteger(count) && count > 0)
      normalized.questionCount = count
    if (!normalized.resourceId && previous?.resourceId)
      normalized.resourceId = previous.resourceId
    retainProgress(normalized, item, previous)
  }
  return [
    ...found.values(),
  ].filter(item => includeCompleted || !item.completed)
}
function mergeActivities(items) {
  const found = new Map()
  for (const item of items) {
    const exam
      = item.type === 5 && numeric(item.examId || item.resourceId)
        ? String(item.examId || item.resourceId)
        : null
    const key = exam
      ? `${item.courseId}:exam:${exam}`
      : item.id
    const old = found.get(key)
    if (!old) {
      found.set(key, item)
      continue
    }
    const preferred = item.source === "classroom-exam"
      ? item
      : old
    const other = preferred === item
      ? old
      : item
    const completed = !!(
      old.completed
      || item.completed
      || old.status === "submitted"
      || item.status === "submitted"
    )
    const started = old.status === "in-progress" || item.status === "in-progress"
    const merged = {
      ...other,
      ...preferred,
      listening: !!(old.listening || item.listening),
      completed,
      publishedAt: Math.max(old.publishedAt || 0, item.publishedAt || 0) || null,
      deadline: earliest(old.deadline, item.deadline),
      expired: !!(old.expired || item.expired),
    }
    if (completed)
      Object.assign(merged, { status: "submitted", statusLabel: "已交卷" })
    else if (merged.expired)
      Object.assign(merged, { status: "expired", statusLabel: "已截止" })
    else if (started)
      Object.assign(merged, { status: "in-progress", statusLabel: "进行中" })
    found.set(key, merged)
  }
  return [
    ...found.values(),
  ]
}
function createHomeworkService({
  classroomExams = createClassroomExams(),
  onScanState = () => {},
} = {}) {
  const caches = new WeakMap()
  const historyCaches = new WeakMap()
  const pendingScans = new WeakMap()
  const pendingHistory = new WeakMap()
  const logins = new WeakMap()
  let discoveryRevision = 0
  let scanSequence = 0
  const scanCoverage = new WeakMap()
  const scanListeners = new Set()
  function captureLogin(platform) {
    const owner = platform.profile?.id
    const epoch = platform.epoch
    const login = logins.get(platform)
    return (source = platform) =>
      source === platform && platform.profile?.id === owner
      && platform.epoch === epoch && logins.get(platform) === login
  }
  function resetSession(platform) {
    // A session reset makes cached or in-flight results obsolete for the next scan.
    discoveryRevision++
    logins.set(platform, Symbol("homework login"))
    caches.delete(platform)
    historyCaches.delete(platform)
    pendingScans.delete(platform)
    pendingHistory.delete(platform)
  }
  // Finding a new exam route invalidates cached lists, but an older scan in
  // this login can still prove that a paper predates login or was completed.
  function inFlight(platform, pending, revision) {
    for (const request of pending.get(platform) || []) {
      if (request.owner === platform.profile?.id && request.epoch === platform.epoch
        && (revision === undefined || request.revision === revision)) {
        return request.promise
      }
    }
  }
  function readOnce(platform, options, pending, read) {
    const existing = inFlight(platform, pending, discoveryRevision)
    if (existing)
      return existing
    const requests = pending.get(platform) || new Set()
    const owner = platform.profile?.id
    const epoch = platform.epoch
    const revision = discoveryRevision
    const request = { owner, epoch, revision }
    const report = (failed) => {
      if (
        owner
        && platform.profile?.id === owner
        && platform.epoch === epoch
        && revision === discoveryRevision
      ) {
        onScanState({ owner, historical: pending === pendingHistory, failed })
      }
    }
    request.promise = read(platform, options)
      .then(
        (result) => {
          report(!!(result.failedCourses || result.detailFailures || result.issues?.length))
          return result
        },
        (error) => {
          report(true)
          throw error
        },
      )
      .finally(() => requests.delete(request))
    requests.add(request)
    pending.set(platform, requests)
    return request.promise
  }
  const scan = (platform, options = {}) => readOnce(platform, options, pendingScans, scanPending)
  const history = (platform, options = {}) =>
    readOnce(platform, options, pendingHistory, scanHistory)
  async function scanPending(platform, { force = false } = {}) {
    platform.requireLogin()
    const current = captureLogin(platform)
    const owner = platform.profile.id
    const epoch = platform.epoch
    const revision = discoveryRevision
    const previous = caches.get(platform)
    const check = () => {
      if (!current())
        throw new PlatformError("登录状态已变化，请重新扫描作业", 409)
    }
    if (
      !force
      && previous?.revision === revision
      && previous.owner === owner
      && previous.epoch === epoch
      && Date.now() - previous.at < (previous.value.issues?.length ? 15000 : 60000)
    ) {
      return previous.value
    }
    const sequence = ++scanSequence
    platform.requestGate?.assert({ bypassAuth: true })
    const courses = await loadCourses(platform)
    check()
    const items = []
    const failures = []
    const issues = []
    let index = 0
    let detailFailures = 0
    // Knowing that one source succeeded must not make another course's backlog eligible.
    const complete = new Set()
    const aliases = new Map()
    const todoPublished = new Map()
    const examPublished = new Map()
    await Promise.all(
      Array.from(
        {
          length: Math.min(3, courses.length),
        },
        async () => {
          while (index < courses.length) {
            const course = courses[index++]
            check()
            let stage = "course"
            const [classResult, todoResult] = await Promise.allSettled([
              classroomExams.list(platform, course),
              (async () => {
                const info = await readCourseData(
                  platform,
                  `/v2/api/web/classrooms/${course.id}?role=5`,
                  { xtbz: "ykt" },
                  check,
                )
                stage = "sku"
                const sku = courseSku(info)
                const headers = { "xtbz": "ykt", "classroom-id": course.id }
                const university = info.uv_id || info.university_id
                if (numeric(university))
                  headers["university-id"] = String(university)
                stage = "todo"
                const data = await readCourseData(
                  platform,
                  `/c27/online_courseware/course/classroom/${course.id}/${sku}/todo_list/?client_type=web`,
                  headers,
                  check,
                )
                stage = "format"
                return normalizeHomework(
                  data,
                  {
                    ...course,
                    courseSign: info.course_sign,
                    universityId: university,
                    platformId: info.platform || info.platform_id || 3,
                  },
                  sku,
                  { includeCompleted: true, todoPublished },
                )
              })(),
            ])
            check()
            if (classResult.status === "fulfilled") {
              items.push(...classResult.value.items)
              for (const [id, date] of classResult.value.examPublished || [])
                examPublished.set(id, date)
              detailFailures += classResult.value.detailFailures
              if (!classResult.value.listIncomplete)
                complete.add(`${course.id}:exam`)
            }
            else {
              detailFailures++
            }
            if (todoResult.status === "fulfilled") {
              if (classResult.status === "rejected" || classResult.value.listIncomplete)
                issues.push(courseIssue(course, "exam", classResult.reason))
              complete.add(`${course.id}:todo`)
              for (let item of todoResult.value) {
                if (item.type === 5 && !item.locked && !item.completed) {
                  try {
                    const leaf = homeworkData(
                      await platform.request(
                        `/mooc-api/v1/lms/learn/leaf_info/${item.courseId}/${
                          item.leafId
                        }/?classroom_id=${item.courseId}&sku_id=${item.skuId}`,
                        {
                          headers: homeworkHeaders(item),
                        },
                      ),
                    )
                    check()
                    retainProgress(item, leaf)
                    item.publishedAt = recordPublication(
                      todoPublished,
                      item.id,
                      leaf,
                      item.publishedAt,
                    )
                    const examId = String(leaf.content_info?.leaf_type_id || item.resourceId || "")
                    if (!numeric(examId))
                      throw new Error("试卷编号缺失")
                    // The cover may fail while this same exam later appears under its classroom ID.
                    item.resourceId = examId
                    Object.assign(item, assignmentTime(item, leaf))
                    const cover = homeworkData(
                      await platform.request(
                        `/v/exam/cover?exam_id=${examId}&classroom_id=${item.courseId}`,
                        {
                          headers: homeworkHeaders(item),
                        },
                      ),
                    )
                    check()
                    const publishedAt = recordPublication(
                      todoPublished,
                      item.id,
                      cover,
                      item.publishedAt,
                    )
                    item = {
                      ...applyExamCover(item, leaf, cover, { timestamp }),
                      publishedAt,
                    }
                  }
                  catch {
                    check()
                    detailFailures++
                    item = { ...item, detailsUnavailable: true }
                  }
                }
                items.push(item)
              }
            }
            else {
              issues.push(courseIssue(course, stage, todoResult.reason))
              if (classResult.status === "fulfilled" && classResult.value.items.length)
                detailFailures++
              else failures.push(course.id)
            }
          }
        },
      ),
    )
    check()
    platform.requestGate?.assert({ bypassAuth: true })
    // A paper can move between the course to-do list and the classroom exam log.
    // Preserve the leaf ID even when mergeActivities selects the classroom entry.
    for (const item of items) {
      const exam = item.examId || item.resourceId
      if (item.type !== 5 || !numeric(exam))
        continue
      const key = `${item.courseId}:exam:${exam}`
      if (!aliases.has(key))
        aliases.set(key, new Set())
      aliases.get(key).add(item.id)
    }
    const merged = mergeActivities(items)
    const unique = merged.filter(x => !x.completed)
    unique.sort((a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity))
    const value = {
      items: unique.map(classify),
      scanned: courses.length - failures.length,
      totalCourses: courses.length,
      failedCourses: failures.length,
      detailFailures,
      issues,
    }
    scanCoverage.set(value, {
      current,
      sequence,
      complete,
      aliases,
      todoPublished,
      examPublished,
      completed: merged.filter(item => item.completed),
    })
    if (revision === discoveryRevision) {
      caches.set(platform, {
        owner,
        epoch,
        revision,
        at: Date.now(),
        value,
      })
    }
    // Opening an official route or resolving a stale row can refresh the list
    // without going through the list screen. Deliver its evidence before any
    // queued write is allowed to resume.
    for (const listener of scanListeners)
      listener(platform, value)
    return value
  }

  async function scanHistory(platform, { force = false, onProgress } = {}) {
    platform.requireLogin()
    const current = captureLogin(platform)
    const owner = platform.profile.id
    const epoch = platform.epoch
    const check = () => {
      if (!current())
        throw new Error("账号已切换，请重新读取历史作业")
    }
    const revision = discoveryRevision
    const cached = historyCaches.get(platform)
    if (
      !force
      && cached?.revision === discoveryRevision
      && cached?.owner === owner
      && cached.epoch === epoch
      && Date.now() - cached.at < 300000
    ) {
      return cached.value
    }
    platform.requestGate?.assert({ bypassAuth: true })
    const courses = await loadCourses(platform)
    check()
    const items = []
    const failures = []
    const issues = []
    const partialCourses = new Set()
    let index = 0
    let detailFailures = 0
    let lastPublished = 0
    let settled = 0
    const inHistory = item => item.completed || item.expired
    const snapshot = () => ({
      items: mergeActivities(items)
        .filter(inHistory)
        .map(classify)
        .sort((a, b) => (b.publishedAt || b.deadline || 0) - (a.publishedAt || a.deadline || 0)),
      scanned: settled - failures.length,
      totalCourses: courses.length,
      failedCourses: failures.length,
      detailFailures,
      issues: [...issues],
    })
    function publish() {
      if (!onProgress)
        return
      const time = Date.now()
      if (!items.some(inHistory) || time - lastPublished < 350)
        return
      lastPublished = time
      onProgress(snapshot())
    }
    await Promise.all(
      Array.from(
        {
          length: Math.min(3, courses.length),
        },
        async () => {
          while (index < courses.length) {
            const course = courses[index++]
            check()
            const classExamResult = classroomExams
              .list(platform, course)
              .then((extra) => {
                check()
                items.push(...extra.items)
                detailFailures += extra.detailFailures
                if (extra.detailFailures)
                  partialCourses.add(course.id)
                publish()
              })
              .catch(() => {
                detailFailures++
                partialCourses.add(course.id)
              })
            let stage = "course"
            try {
              const info = await readCourseData(
                platform,
                `/v2/api/web/classrooms/${course.id}?role=5`,
                { xtbz: "ykt" },
                check,
              )
              stage = "sku"
              const sku = courseSku(info)
              const context = {
                courseId: course.id,
                skuId: String(sku),
                universityId: String(info.uv_id || info.university_id || ""),
                platformId: String(info.platform || info.platform_id || 3),
                courseSign: String(info.course_sign || ""),
              }
              const headers = homeworkHeaders(context)
              const query = `?cid=${course.id}&classroom_id=${course.id}&sku_id=${sku}&sign=${encodeURIComponent(context.courseSign)}`
              stage = "chapter"
              const [chapterResult, scheduleResult] = await Promise.allSettled([
                readCourseData(
                  platform,
                  `/mooc-api/v1/lms/learn/course/chapter${query}`,
                  headers,
                  check,
                ),
                readCourseData(
                  platform,
                  `/mooc-api/v1/lms/learn/course/schedule${query}`,
                  headers,
                  check,
                ),
              ])
              check()
              if (chapterResult.status !== "fulfilled")
                throw chapterResult.reason
              const schedule
                = scheduleResult.status === "fulfilled"
                  ? scheduleResult.value.leaf_schedules || {}
                  : {}
              if (scheduleResult.status !== "fulfilled") {
                detailFailures++
                partialCourses.add(course.id)
                issues.push(courseIssue(course, "schedule", scheduleResult.reason))
              }
              const leaves = publishedLeaves(chapterResult.value).sort(
                (a, b) => Number(Number(a.leaf_type) === 5) - Number(Number(b.leaf_type) === 5),
              )
              for (const leaf of leaves) {
                check()
                let item = historyItem(leaf, course, context, schedule[leaf.id], { timestamp })
                if (item.type === 5 && !item.locked) {
                  try {
                    const data = homeworkData(
                      await platform.request(
                        `/mooc-api/v1/lms/learn/leaf_info/${course.id}/${item.leafId}/?classroom_id=${course.id}&sku_id=${sku}`,
                        { headers },
                      ),
                    )
                    check()
                    const examId = String(data.content_info?.leaf_type_id || "")
                    if (!numeric(examId))
                      throw new Error("未返回试卷编号")
                    const cover = homeworkData(
                      await platform.request(
                        `/v/exam/cover?exam_id=${examId}&classroom_id=${course.id}`,
                        { headers },
                      ),
                    )
                    check()
                    item = applyExamCover(item, data, cover, { timestamp })
                  }
                  catch {
                    check()
                    detailFailures++
                    partialCourses.add(course.id)
                    item = { ...item, canOpen: false, detailsUnavailable: true }
                  }
                }
                items.push(item)
                if (inHistory(item))
                  publish()
              }
            }
            catch (error) {
              check()
              failures.push(course.id)
              partialCourses.add(course.id)
              issues.push(courseIssue(course, stage, error))
            }
            finally {
              await classExamResult
              settled++
            }
          }
        },
      ),
    )
    check()
    platform.requestGate?.assert({ bypassAuth: true })
    if (cached?.owner === owner && cached.epoch === epoch) {
      const known = new Set(items.filter(inHistory).map(item => item.id))
      for (const item of cached.value.items) {
        if (partialCourses.has(item.courseId) && !known.has(item.id))
          items.push(item)
      }
    }
    const value = snapshot()
    if (revision === discoveryRevision) {
      historyCaches.set(platform, {
        owner,
        epoch,
        revision,
        at: value.failedCourses || value.detailFailures
          ? 0
          : Date.now(),
        value,
      })
    }
    return value
  }
  async function findItem(platform, id, { historical = false } = {}) {
    platform.requireLogin()
    const current = captureLogin(platform)
    const owner = platform.profile.id
    const epoch = platform.epoch
    const cache = (historical ? historyCaches : caches).get(platform)
    const key = String(id)
    function lookup(list) {
      const exact = list.items.find(item => item.id === key)
      if (exact || historical)
        return exact
      // A refresh can merge a leaf into a classroom exam while its details
      // remain open. Only accept aliases established by this same scan.
      const aliases = scanCoverage.get(list)?.aliases
      return list.items.find((item) => {
        const exam = item.type === 5 && (item.examId || item.resourceId)
        if (!exam)
          return false
        const examKey = `${item.courseId}:exam:${exam}`
        return examKey === key || aliases?.get(examKey)?.has(key)
      })
    }
    const cached
      = cache?.owner === owner && cache.epoch === epoch && cache.revision === discoveryRevision
        ? lookup(cache.value)
        : null
    if (cached)
      return cached
    const { readHomeworkStep } = require("./homework-read.cjs")
    const list = await readHomeworkStep(
      historical
        ? history(platform)
        : scan(platform),
      45000,
      "读取作业列表超时，可稍后重试",
    )
    if (!current())
      throw new Error("账号已切换")
    return lookup(list)
  }
  async function target(platform, id, { historical = false } = {}) {
    const current = captureLogin(platform)
    const item = await findItem(platform, id, { historical })
    if (!current())
      throw new Error("账号已切换")
    if (!item || item.locked || item.canOpen === false || item.publishedAt > Date.now())
      throw new Error("当前作业暂不可查看")
    const activity = {
      courseId: item.courseId,
      leafId: item.leafId,
      skuId: item.skuId,
      kind:
        item.source === "classroom-exam"
          ? "classroom-exam"
          : { 5: "exam", 6: "exercise", 9: "quiz" }[item.type],
      examId: item.examId,
      courseSign: item.courseSign,
    }
    if (item.type === 9) {
      const data = homeworkData(
        await platform.request(`/edu_admin/leaf_level_info/?leaf_level_id=${item.leafId}`, {
          headers: homeworkHeaders(item),
        }),
      )
      if (!current())
        throw new Error("账号已切换")
      if (String(data.classroom_id) !== item.courseId || !numeric(data.courseware_id))
        throw new Error("未取得小测地址")
      activity.coursewareId = String(data.courseware_id)
    }
    require("../electron/course-route.cjs").activityPath(item.courseId, activity)
    return { activity }
  }
  return {
    scan,
    onPendingList(listener) {
      scanListeners.add(listener)
      return () => scanListeners.delete(listener)
    },
    pendingScan: platform => inFlight(platform, pendingScans),
    resetSession,
    coverage: list => scanCoverage.get(list),
    history,
    findItem,
    target,
    async observeExam(platform, url) {
      const added = await classroomExams.observe(platform, url)
      if (added) {
        discoveryRevision++
        caches.delete(platform)
        historyCaches.delete(platform)
      }
      return added
    },
  }
}
function homeworkHeaders(item) {
  return {
    "xtbz": "ykt",
    "classroom-id": item.courseId,
    "platform-id": item.platformId || "3",
    ...(numeric(item.universityId)
      ? { "university-id": item.universityId }
      : {}),
  }
}
module.exports = {
  mergeActivities,
  normalizeHomework,
  createHomeworkService,
  homeworkHeaders,
  dataOf,
  homeworkData,
  timestamp,
}
