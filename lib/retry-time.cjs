function timestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime())
    ? value
    : 0
}

function retryTime(headers, receivedAt = Date.now()) {
  // Delay values start at receipt. For absolute deadlines, the response date
  // avoids shortening the wait when the desktop clock runs ahead of the server.
  const reference = timestamp(Date.parse(headers.get("date") || "")) || receivedAt
  const relative = target =>
    timestamp(target)
      ? timestamp(receivedAt + (target - reference))
      : 0
  const retry = headers.get("retry-after")?.trim()
  const retryAt = /^\d+$/.test(retry ?? "")
    ? timestamp(receivedAt + Number(retry) * 1000)
    : relative(Date.parse(retry ?? ""))
  if (retryAt > receivedAt)
    return retryAt
  const reset = headers.get("x-ratelimit-reset")?.trim()
  const resetAt = /^\d+$/.test(reset ?? "")
    ? relative(Number(reset) * 1000)
    : 0
  return resetAt > receivedAt
    ? resetAt
    : receivedAt + 60000
}

module.exports = { retryTime, timestamp }
