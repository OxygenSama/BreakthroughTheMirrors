"use strict"

const running = new Set([
  "checking",
  "starting",
  "active",
  "queued",
  "preparing",
  "answering",
  "saving",
  "waiting",
  "submitting",
  "awaiting-confirmation",
  "awaiting-start",
  "review",
])

function canRestart({ lesson, streaming, speech, jobs, pendingAnswers, scheduledStart }) {
  if (
    lesson
    || streaming
    || pendingAnswers
    || scheduledStart
    || speech?.required
    || speech?.phase === "deploying"
  ) {
    return false
  }
  return !jobs.some(
    job =>
      running.has(job.status)
      || job.reviewPending
      || (job.status !== "submitted" && (job.interactive || job.retryAt || job.submitAt)),
  )
}

module.exports = { canRestart }
