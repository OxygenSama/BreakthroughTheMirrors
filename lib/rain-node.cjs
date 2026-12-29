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
  return origin === "https://changjiang.yuketang.cn"
    ? String(id)
    : `${new URL(origin).hostname}:${id}`
}

module.exports = { DEFAULT_ORIGIN, rainOrigin, scopedAccountId }
