const DEFAULT_ORIGIN = "https://changjiang.yuketang.cn"

function rainOrigin(value = DEFAULT_ORIGIN) {
  if (typeof value !== "string" || !value.trim())
    throw new Error("请填写学校的雨课堂地址")
  const input = value.trim()
  const url = new URL(input.includes("://")
    ? input
    : `https://${input}`)
  if (
    url.protocol !== "https:"
    || url.port
    || url.username
    || url.password
    || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.yuketang\.cn$/.test(url.hostname)
  ) {
    throw new Error("请使用学校提供的 HTTPS 雨课堂地址（yuketang.cn）")
  }
  return url.origin
}

function scopedAccountId(origin, id) {
  return origin === DEFAULT_ORIGIN
    ? String(id)
    : `${new URL(origin).hostname}:${id}`
}

// A numeric ID is unique only within the node that issued it.
function savedAccountId(session) {
  const profile = session?.profile
  const scalar = id => typeof id === "string" || Number.isSafeInteger(id)
  if (!profile?.id || !scalar(profile.id) || (profile.userId != null && !scalar(profile.userId)))
    return null
  const account = String(profile.id)
  const userId = String(profile.userId ?? account.split(":").at(-1))
  try {
    return /^\d{1,30}$/.test(userId) && scopedAccountId(rainOrigin(session.origin), userId) === account
      ? account
      : null
  }
  catch {
    return null
  }
}

module.exports = {
  DEFAULT_ORIGIN,
  rainOrigin,
  scopedAccountId,
  savedAccountId,
}
