const { httpBody, inspectReceipt } = require("./api-receipt.cjs")
const { loadCourses } = require("./courses.cjs")
const { applyExamCover, reportedProgress } = require("./homework-history.cjs")
const { cleanText } = require("./platform.cjs")
const { DEFAULT_ORIGIN } = require("./rain-node.cjs")

const numeric = value => /^\d{1,30}$/.test(String(value ?? ""))
const { timestamp, recordPublication, assignmentTime } = require("./homework-time.cjs")

function parseClassroomExamUrl(value, origin = DEFAULT_ORIGIN) {
  try {
    const u = new URL(value)
    if (u.origin !== origin || u.username || u.password || u.searchParams.has("leaf_id"))
      return null
    const m = u.pathname.match(/^\/v2\/web\/exam\/(\d{1,30})\/(\d{1,30})\/?$/)
    return m
      ? { courseId: m[1], examId: m[2] }
      : null
  }
  catch {
    return null
  }
}
async function read(platform, route) {
  const body = httpBody(
    await platform.request(route, {
      headers: { xtbz: "ykt" },
    }),
  )
  if (!inspectReceipt(body).consistent)
    throw new Error("课堂试卷列表暂不可读取")
  return body.data ?? body
}
function createClassroomExams({ initial = [], persist = () => {} } = {}) {
  const records = initial
    .filter(
      x =>
        /^(?:[a-z0-9-]+\.yuketang\.cn:)?\d{1,30}$/.test(String(x.owner))
        && numeric(x.courseId)
        && numeric(x.examId),
    )
    .map(x => ({
      owner: String(x.owner),
      courseId: String(x.courseId),
      examId: String(x.examId),
      seenAt: Number(x.seenAt) || 0,
    }))
  function scoped(platform) {
    const owner = platform.profile?.id
    const epoch = platform.epoch
    return () => {
      if (platform.profile?.id !== owner || platform.epoch !== epoch)
        throw new Error("账号已切换，课堂试卷读取已停止")
    }
  }
  async function observe(platform, url) {
    const parsed = parseClassroomExamUrl(url, platform.origin)
    if (!parsed || !platform.profile)
      return false
    const check = scoped(platform)
    const owner = platform.profile.id
    if (
      records.some(
        x => x.owner === owner && x.courseId === parsed.courseId && x.examId === parsed.examId,
      )
    ) {
      return false
    }
    const courses = await loadCourses(platform)
    check()
    if (!courses.some(x => x.id === parsed.courseId))
      throw new Error("试卷不属于当前账号课程")
    const cover = await read(
      platform,
      `/v/exam/cover?exam_id=${parsed.examId}&classroom_id=${parsed.courseId}`,
    )
    check()
    if (String(cover.classroom_id) !== parsed.courseId)
      throw new Error("试卷课程不匹配")
    if (
      records.some(
        x => x.owner === owner && x.courseId === parsed.courseId && x.examId === parsed.examId,
      )
    ) {
      return false
    }
    const record = {
      owner,
      ...parsed,
      seenAt: Date.now(),
    }
    records.push(record)
    try {
      await persist(records.map(x => ({ ...x })))
    }
    catch (error) {
      records.splice(records.indexOf(record), 1)
      throw error
    }
    return true
  }
  async function list(platform, course) {
    const check = scoped(platform)
    const candidates = new Map()
    let detailFailures = 0
    let listIncomplete = false
    // A local record supplies the identity until the official log supplies the exam metadata.
    for (const x of records) {
      if (x.owner === platform.profile?.id && x.courseId === course.id)
        candidates.set(x.examId, null)
    }
    // Only an activity for this specific exam can establish when it appeared.
    // Keep that evidence even when the cover reports a later opening time.
    const examPublished = new Map()
    try {
      for (let page = 0; page < 50; page++) {
        const d = await read(
          platform,
          `/v2/api/web/logs/learn/${course.id}?actype=5&page=${page}&offset=20&sort=-1`,
        )
        check()
        if (!Array.isArray(d.activities))
          throw new TypeError("课堂试卷列表格式异常")
        for (const activity of d.activities) {
          if (Number(activity.type) !== 5 || !numeric(activity.courseware_id))
            continue
          if (activity.classroom_id != null && String(activity.classroom_id) !== String(course.id))
            continue
          const examId = String(activity.courseware_id)
          const id = `${course.id}:exam:${examId}`
          const previous = candidates.get(examId)
          const publishedAt = recordPublication(
            examPublished,
            id,
            activity,
            previous?.publishedAt,
            { fromList: true },
          )
          // A repeated log entry or a stale cover must not reset the student's progress.
          candidates.set(examId, {
            title: activity.title || previous?.title,
            publishedAt,
            ...assignmentTime(previous, activity),
            progress: Math.max(previous?.progress || 0, reportedProgress(activity)),
          })
        }
        if (!d.has_more)
          break
        if (!d.activities.length || page === 49)
          throw new Error("课堂试卷列表尚未完整读取")
      }
    }
    catch {
      check()
      detailFailures++
      listIncomplete = true
    }
    const items = []
    for (const [examId, official] of candidates) {
      check()
      const raw = official ?? {}
      const id = `${course.id}:exam:${examId}`
      const base = {
        id,
        source: "classroom-exam",
        courseId: course.id,
        courseName: course.name,
        examId,
        resourceId: examId,
        leafId: examId,
        type: 5,
        kind: "课堂试卷",
        title: cleanText(raw.title || "课堂试卷"),
        publishedAt: raw.publishedAt ?? null,
        deadline: raw.deadline ?? null,
        expired: !!raw.expired,
        locked: false,
        completed: raw.progress >= 2,
        canOpen: true,
        ...(!official
          ? { observedOnly: true }
          : {}),
      }
      if (base.completed)
        Object.assign(base, { status: "submitted", statusLabel: "已交卷" })
      else if (raw.progress === 1)
        Object.assign(base, { status: "in-progress", statusLabel: "进行中" })
      try {
        const cover = await read(
          platform,
          `/v/exam/cover?exam_id=${examId}&classroom_id=${course.id}`,
        )
        check()
        if (String(cover.classroom_id) !== course.id)
          throw new Error("试卷课程不匹配")
        const item = applyExamCover(
          base,
          {
            content_info: { leaf_type_id: examId },
          },
          cover,
          { timestamp },
        )
        const publishedAt = recordPublication(examPublished, id, cover, base.publishedAt)
        items.push({
          ...item,
          publishedAt,
          title: cleanText(cover.title || raw.title || base.title),
          universityId: String(cover.university_id ?? course.universityId ?? ""),
          platformId: "3",
          locked: !item.canOpen,
        })
      }
      catch {
        check()
        detailFailures++
        items.push({
          status: "unknown",
          statusLabel: "详情暂不可读取",
          ...base,
          locked: true,
          canOpen: false,
          detailsUnavailable: true,
        })
      }
    }
    return {
      items,
      detailFailures,
      listIncomplete,
      examPublished,
    }
  }
  return { list, observe }
}
module.exports = { createClassroomExams, parseClassroomExamUrl }
