const { httpBody, inspectReceipt } = require("./api-receipt.cjs")
const { DEFAULT_ORIGIN: BASE } = require("./rain-node.cjs")

const recentCourses = new WeakMap()
function normalizeCourses(data, origin = BASE) {
  const result = new Map()
  const pinnedGroups = new Set()
  const groups = Array.isArray(data)
    ? [
        [data, false],
      ]
    : [
        ["top_list", true],
        ["topList", true],
        ["top", true],
        ["pinned_list", true],
        ["list", false],
        ["courses", false],
        ["classroom_list", false],
      ].map(([key, pinned]) => [data?.[key], pinned])
  for (const [list, pinned] of groups) {
    if (!Array.isArray(list))
      continue
    for (const item of list) {
      const id = String(item.classroom_id ?? item.classroomId ?? item.id ?? "")
      if (!/^\d+$/.test(id))
        continue
      if (pinned)
        pinnedGroups.add(id)
      const course = item.course ?? {}
      const old = result.get(id)
      const explicit = ["is_top", "isTop", "top"]
        .map(key => item[key])
        .find(value => value !== undefined && value !== null)
      const isPinned
        = explicit !== undefined
          ? explicit === true || explicit === "true" || Number(explicit) > 0
          : pinnedGroups.has(id)
            || (item.top_time !== undefined
              ? Number(item.top_time) > 0
              : !!old?.pinned)
      result.set(id, {
        id,
        name: String(course.name ?? item.name ?? item.classroom_name ?? "未命名课程"),
        teacher: String(item.teacher?.name ?? item.created_user?.name ?? item.teacher_name ?? ""),
        cover: String(course.cover ?? course.cover_url ?? item.cover ?? ""),
        pinned: isPinned,
        url: `${origin}/v2/web/studentLog/${id}`,
      })
    }
  }
  return [
    ...result.values(),
  ].sort((a, b) => Number(b.pinned) - Number(a.pinned))
}
async function loadCourses(platform) {
  platform.requireLogin()
  const body = httpBody(
    await platform.request("/v2/api/web/courses/list?identity=2", {
      headers: { xtbz: "ykt" },
    }),
  )
  const receipt = inspectReceipt(body)
  if (!receipt.consistent || (body.errmsg && body.errmsg !== "Success")) {
    const message = body?.errmsg && body.errmsg !== "Success"
      ? body.errmsg
      : "课程列表请求失败"
    throw Object.assign(new Error(message), { code: receipt.failure ?? -1 })
  }
  const data = body.data
  if (!data)
    throw new Error("官方未返回课程列表")
  const courses = normalizeCourses(data, platform.origin)
  recentCourses.set(platform, {
    owner: platform.profile?.id,
    epoch: platform.epoch,
    at: Date.now(),
    courses,
  })
  return courses
}
async function setCoursePinned(
  platform,
  id,
  pinned,
  { wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {},
) {
  const owner = platform.profile?.id
  const epoch = platform.epoch
  const check = () => {
    if (platform.profile?.id !== owner || platform.epoch !== epoch)
      throw new Error("账号已切换，置顶操作已停止")
  }
  platform.requireLogin()
  if (!/^\d{1,30}$/.test(String(id)) || typeof pinned !== "boolean")
    throw new Error("课程置顶参数无效")
  const cached = recentCourses.get(platform)
  const before
    = cached
      && cached.owner === platform.profile?.id
      && cached.epoch === platform.epoch
      && Date.now() - cached.at < 30000
      ? cached.courses
      : await loadCourses(platform)
  check()
  if (!before.some(course => course.id === String(id)))
    throw new Error("只能设置当前账号的课程")
  const headers = { xtbz: "ykt" }
  const csrf = platform.cookies?.get("csrftoken")
  if (csrf)
    headers["x-csrftoken"] = csrf
  let response
  try {
    response = await platform.request("/v2/api/web/classrooms/toggletop", {
      method: "POST",
      headers,
      data: {
        classroom_id: String(id),
        flag: pinned ? 1 : 0,
      },
    })
  }
  catch (error) {
    check()
    try {
      const courses = await loadCourses(platform)
      check()
      if (courses.find(course => course.id === String(id))?.pinned === pinned)
        return { courses, pinned, verified: true }
    }
    catch {
      check()
    }
    throw error
  }
  check()
  const body = httpBody(response)
  if (!inspectReceipt(body).consistent || (body.errcode === undefined && body.code === undefined)) {
    throw new Error(body?.errmsg && body.errmsg !== "Success"
      ? body.errmsg
      : "官方未接受置顶设置")
  }
  if (![
    Number(pinned),
    String(Number(pinned)),
    pinned,
  ].includes(body.data?.flag)) {
    throw new Error("官方返回的置顶状态与请求不一致")
  }
  let courses
  for (const delay of [0, 180, 420, 900, 1800]) {
    if (delay)
      await wait(delay)
    check()
    courses = await loadCourses(platform)
    check()
    if (courses.find(course => course.id === String(id))?.pinned === pinned)
      return { courses, pinned, verified: true }
  }
  return {
    courses,
    pinned,
    verified: false,
    accepted: true,
  }
}
module.exports = { normalizeCourses, loadCourses, setCoursePinned }
