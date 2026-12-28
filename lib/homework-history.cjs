const { isListening, isListeningCover } = require("./assignment-kind.cjs")
const { assignmentTime } = require("./homework-time.cjs")
const { cleanText } = require("./platform.cjs")

const numeric = value => /^\d{1,30}$/.test(String(value ?? ""))
function finite(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
    ? Number(value)
    : null
}
const enabled = value => value === true || value === 1 || value === "1"
function reportedProgress(data, exam = true) {
  const code = finite(data?.result?.status)
  if (
    enabled(data?.is_completed)
    || enabled(data?.completed)
    || data?.status === "submitted"
    || (exam && code >= 2)
  ) {
    return 2
  }
  if (enabled(data?.is_started) || data?.status === "in-progress" || code === 1)
    return 1
  return 0
}
function publishedLeaves(data, now = Date.now()) {
  const found = new Map()
  function walk(value) {
    if (!value || typeof value !== "object")
      return
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (numeric(value.id) && [5, 6, 9].includes(Number(value.leaf_type))) {
      const raw = value.publish_time ?? value.start_time ?? value.create_time
      const n = Number(raw)
      const published = Number.isFinite(n)
        ? (n < 1e12
            ? n * 1000
            : n)
        : Date.parse(raw)
      if (value.is_show !== false && value.is_show !== 0 && !(published > now))
        found.set(String(value.id), value)
      return
    }
    for (const key of [
      "course_chapter",
      "section_leaf_list",
      "leaf_list",
      "children",
      "result_list",
    ]) {
      if (value[key])
        walk(value[key])
    }
  }
  walk(data)
  return [
    ...found.values(),
  ]
}
function historyItem(leaf, course, context, schedule, { timestamp, now = Date.now() } = {}) {
  const type = Number(leaf.leaf_type)
  const progress = schedule && typeof schedule === "object"
    ? schedule
    : {}
  const status = finite(progress.status)
  const completed
    = typeof schedule === "number" || typeof schedule === "string"
      ? (finite(schedule) ?? 0) >= 1
      : status !== null
        ? status > 2
        : Number(progress.total) > 0 && Number(progress.done) >= Number(progress.total)
  const time = assignmentTime(null, leaf)
  const { deadline } = time
  const expired = time.expired || (!!deadline && deadline <= now)
  const locked = !!leaf.is_locked
  return {
    id: `${course.id}:${leaf.id}`,
    courseId: course.id,
    courseName: course.name,
    leafId: String(leaf.id),
    skuId: context.skuId,
    universityId: context.universityId,
    platformId: context.platformId,
    courseSign: context.courseSign,
    type,
    kind: { 5: "试卷", 6: "作业", 9: "小测" }[type],
    title: cleanText(leaf.name || "未命名作业"),
    publishedAt: timestamp(leaf.publish_time ?? leaf.start_time ?? leaf.create_time),
    deadline,
    completed,
    expired,
    locked,
    status: completed
      ? "submitted"
      : locked
        ? "locked"
        : expired
          ? "expired"
          : Number(progress.done) > 0
            ? "in-progress"
            : "pending",
    statusLabel: completed
      ? "已完成"
      : locked
        ? "未开放"
        : expired
          ? "已截止"
          : Number(progress.done) > 0
            ? "进行中"
            : "未完成",
    score: finite(progress.score),
    totalScore: finite(leaf.total_score ?? leaf.exam?.total_score),
    answered: finite(progress.done),
    questionCount: finite(progress.total),
    canOpen: !locked,
    canViewPaper: false,
  }
}
function applyExamCover(item, leaf, cover, { timestamp, now = Date.now() } = {}) {
  const result = cover.result || {}
  const status = finite(result.status)
  // The cover can lag behind the student's progress in the course.
  const progress = Math.max(reportedProgress(leaf), reportedProgress(cover))
  const completed = !!item.completed || item.status === "submitted" || progress >= 2
  const started = item.status === "in-progress" || progress === 1
  const scoreTime = timestamp(cover.show_score_time)
  const scoreVisible
    = cover.show_score !== false
      && cover.show_score !== 0
      && (!scoreTime || scoreTime <= (timestamp(cover.server_time) || now))
  const canOpen = !item.locked && cover.show_perm !== false && cover.show_perm !== 0
  const time = assignmentTime(item, leaf, cover)
  // The final receipt controls the displayed deadline of a completed paper.
  const deadline
    = completed && cover.deadline !== undefined
      ? timestamp(cover.deadline)
      : time.deadline
  const expired = time.expired || (!!deadline && deadline <= now)
  const unanswered = finite(result.unfinished_count)
  const questionCount = finite(cover.problem_count) ?? item.questionCount
  return {
    ...item,
    listening: isListening(item) || isListeningCover(cover),
    resourceId: String(leaf.content_info?.leaf_type_id || item.resourceId || ""),
    publishedAt: timestamp(cover.start_time) || timestamp(leaf.publish_time) || item.publishedAt,
    deadline,
    expired,
    completed,
    status: completed
      ? "submitted"
      : expired
        ? "expired"
        : started
          ? "in-progress"
          : status === 0
            ? "pending"
            : item.status,
    statusLabel: completed
      ? result.score_finish === false
        ? "待批阅"
        : "已交卷"
      : expired
        ? "已截止"
        : started
          ? "进行中"
          : status === 0
            ? "未开始"
            : item.statusLabel,
    score: scoreVisible
      ? finite(result.score)
      : null,
    totalScore: scoreVisible
      ? finite(cover.total_score)
      : null,
    unanswered,
    incorrect: finite(result.incorrect_count),
    questionCount,
    answered:
      questionCount !== null && unanswered !== null
        ? Math.max(0, questionCount - unanswered)
        : item.answered,
    canOpen,
    canViewPaper: completed && canOpen,
  }
}
module.exports = {
  publishedLeaves,
  historyItem,
  applyExamCover,
  reportedProgress,
}
