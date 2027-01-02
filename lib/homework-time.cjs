// Leave time after generation to save and verify the answers.
const MODEL_RESERVE_MS = 10000

// Platform responses mix seconds, milliseconds and date strings. Convert only
// raw fields here. A deadline already stored on a course item is in milliseconds.
function timestamp(value) {
  if (typeof value !== "number" && typeof value !== "string")
    return null
  const n = Number(value)
  const ms = Number.isFinite(n)
    ? (n < 1e12
        ? n * 1000
        : n)
    : Date.parse(value)
  return ms > 0 && ms <= 8.64e15
    ? ms
    : null
}

function earliest(...values) {
  let end = null
  for (const value of values) {
    if (Number.isFinite(value) && value > 0 && value <= 8.64e15 && (end === null || value < end))
      end = value
  }
  return end
}

// Keep the earliest evidence for the login cutoff and the latest opening for
// scheduling. Only list entries can use creation time as a publication fallback.
function recordPublication(dates, id, row, previous, { fromList = false } = {}) {
  const published = timestamp(row.publish_time)
  const opening = timestamp(row.start_time)
  const first = earliest(published, opening) ?? (fromList
    ? timestamp(row.create_time)
    : null)
  dates?.set(id, earliest(dates.get(id), first))
  return Math.max(previous || 0, published || 0, opening || 0, first || 0) || null
}

function assignmentTime(previous, ...responses) {
  let deadline = previous?.deadline ?? null
  let expired = !!previous?.expired
  for (const row of responses) {
    if (!row)
      continue
    deadline = earliest(
      deadline,
      timestamp(row.deadline),
      timestamp(row.score_deadline),
      timestamp(row.score_deadline_ts),
      timestamp(row.end_time),
    )
    expired
      ||= row.status === "expired" || [true, 1, "1"].includes(row.is_expired) || row.expired === true
  }
  // A partial list response must not erase the deadline in an existing notice.
  // This flag is for display only. Keep the conservative scheduler cutoff above.
  if (deadline === null && responses.some(row => row?.deadline === null || row?.deadline === 0))
    return { deadline, expired, deadlineCleared: true }
  return { deadline, expired }
}

function timeLeftMs(timing) {
  if (!timing?.has_limit || timing.has_limit === "0")
    return null
  const raw = timing.time_left
  const ms = typeof raw === "number" || typeof raw === "string"
    ? Number(raw) * 1000
    : NaN
  if (!Number.isFinite(ms) || ms <= 0 || ms > 8.64e15) {
    throw Object.assign(new Error("答题时间已结束或无法确认"), { submissionIssue: "deadline" })
  }
  return ms
}

module.exports = {
  timestamp,
  earliest,
  recordPublication,
  assignmentTime,
  timeLeftMs,
  MODEL_RESERVE_MS,
}
