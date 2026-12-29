const numeric = value => /^\d{1,30}$/.test(String(value ?? ""))
function activityPath(id, activity) {
  if (
    !numeric(id)
    || !activity
    || String(activity.courseId) !== String(id)
    || !numeric(activity.leafId)
  ) {
    throw new Error("作业地址无效")
  }
  if (activity.kind === "classroom-exam" && numeric(activity.examId))
    return `/v2/web/exam/${id}/${activity.examId}?lesson=1`
  if (activity.kind === "exam") {
    if (typeof activity.courseSign !== "string" || !/^[\w-]{1,128}$/.test(activity.courseSign))
      throw new Error("课程地址无效")
    return `/v2/web/lms/${encodeURIComponent(activity.courseSign)}/${id}/exam/${activity.leafId}`
  }
  if (activity.kind === "exercise" && numeric(activity.skuId))
    return `/v2/web/cloud/student/exercise/${id}/${activity.leafId}/${activity.skuId}`
  if (activity.kind === "quiz" && numeric(activity.coursewareId))
    return `/v2/web/quizSummary/${id}/${activity.coursewareId}`
  throw new Error("暂未取得可查看的作业地址")
}
module.exports = { activityPath }
