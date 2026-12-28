const { DEFAULT_ORIGIN } = require("../lib/rain-node.cjs")

const origins = new Set([
  "https://examination.xuetangx.com",
  "https://examination.yuketang.cn",
  "https://changjiang-exam.yuketang.cn",
])
function allowedOfficialNavigation(value, origin = DEFAULT_ORIGIN) {
  try {
    const url = new URL(value)
    return !url.username && !url.password && (url.origin === origin || origins.has(url.origin))
  }
  catch {
    return false
  }
}
module.exports = { allowedOfficialNavigation }
