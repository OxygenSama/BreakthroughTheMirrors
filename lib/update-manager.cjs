const {
  RELEASES_URL,
  checkRelease,
  parseVersion,
  compareVersion: compare,
  publicationTime,
  timestamp,
} = require("./release-check.cjs")

const MINUTE = 60000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const RETRY_DELAYS = [15 * MINUTE, HOUR, 4 * HOUR, DAY]
const ERROR_CODES = new Set([
  "invalid-version",
  "access",
  "rate-limit",
  "timeout",
  "aborted",
  "redirect",
  "network",
  "response",
  "incomplete",
  "storage",
  "file-busy",
  "asset",
  "integrity",
  "signature",
  "runtime",
])

// Keep intervals intact when Windows corrects a clock that was running ahead.
function rebase(data, correction) {
  for (const key of [
    "lastCheckedAt",
    "lastAttemptAt",
    "dueAt",
    "retryAt",
  ]) {
    data[key] = Math.max(0, data[key] - correction)
  }
}

function safeAvailable(value, current) {
  const version = parseVersion(value?.version)
  const prefix = `${RELEASES_URL}/tag/`
  if (
    !current
    || !version
    || compare(version, current) <= 0
    || typeof value.url !== "string"
    || !value.url.startsWith(prefix)
  ) {
    return null
  }
  const tag = parseVersion(value.url.slice(prefix.length))
  if (!tag || tag.version !== version.version)
    return null
  const publishedTime = publicationTime(value.publishedAt)
  if (publishedTime === null)
    return null
  return {
    version: version.version,
    url: value.url,
    publishedAt: new Date(publishedTime).toISOString(),
  }
}

function restore(read, current, at) {
  let saved
  let readError
  try {
    saved = read()
  }
  catch {
    try {
      saved = read()
    }
    catch (error) {
      readError = error?.code === "update-record"
        ? "update-record"
        : "update-settings"
      saved = { enabled: false, autoInstall: false }
    }
  }
  saved = saved && typeof saved === "object"
    ? saved
    : {}
  const failures = Number.isSafeInteger(saved.failures)
    ? Math.min(RETRY_DELAYS.length, Math.max(0, saved.failures))
    : 0
  const notified = parseVersion(saved.notifiedVersion)
  const data = {
    enabled: saved.enabled !== false,
    // Older profiles only stored the check switch. Remember the user's install
    // preference separately even while checks are disabled.
    autoInstall: saved.autoInstall === undefined || saved.autoInstall === true,
    lastCheckedAt: timestamp(saved.lastCheckedAt),
    lastAttemptAt: timestamp(saved.lastAttemptAt),
    dueAt: timestamp(saved.dueAt),
    retryAt: timestamp(saved.retryAt),
    error: readError || (ERROR_CODES.has(saved.error)
      ? saved.error
      : ""),
    available: safeAvailable(saved.available, current),
    failures,
    notifiedVersion: notified && current && compare(notified, current) > 0
      ? notified.version
      : "",
  }
  const lastKnown = Math.max(timestamp(saved.savedAt), data.lastCheckedAt, data.lastAttemptAt)
  if (lastKnown > at)
    rebase(data, lastKnown - at)
  const offered = parseVersion(saved.available?.version)
  const applied = offered && current && compare(offered, current) <= 0
  if (applied && data.lastAttemptAt && (saved.inProgress === true || data.error === "file-busy")) {
    // The installed build may be running before the final check write survived.
    data.lastCheckedAt = data.lastAttemptAt
    data.dueAt = data.lastCheckedAt + DAY
    data.failures = data.retryAt = 0
    data.error = ""
  }
  else if (saved.inProgress === true && data.lastAttemptAt) {
    // An interrupted process has no final response. Count it once and let
    // manual checks run immediately, subject to an existing server limit.
    data.failures = Math.min(RETRY_DELAYS.length, data.failures + 1)
    data.error = "aborted"
    data.dueAt = data.lastAttemptAt + RETRY_DELAYS[data.failures - 1]
  }
  else if (saved.installFailed === true && data.available && data.error) {
    data.installFailed = true
  }
  // The local schedule never exceeds its current interval. A server-specified
  // wait is independent and may legitimately last longer than a day.
  const interval = data.failures
    ? RETRY_DELAYS[data.failures - 1]
    : DAY
  if (!data.dueAt || data.dueAt > at + interval) {
    const from = data.failures ? data.lastAttemptAt : data.lastCheckedAt
    data.dueAt = from
      ? from + interval
      : 0
  }
  return data
}

function createUpdateManager({
  currentVersion,
  read = () => null,
  write = () => {},
  check = checkRelease,
  prepare,
  retryVersion = () => "",
  now = Date.now,
  monotonic = () => performance.now(),
  onChange = () => {},
  onSaveError = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  startupDelayMs = 1000,
} = {}) {
  const current = parseVersion(currentVersion)
  let observedAt = now()
  let observedTick = Math.floor(monotonic())
  const data = restore(read, current, observedAt)
  const unreadable = () => data.error === "update-settings" || data.error === "update-record"
  let started = false
  let stopped = false
  let startupUntil = 0
  let active = null
  let timer = null
  // A cached release ahead of the last displayed offer survives a late
  // renderer subscription or a restart into a previously staged update.
  let pendingOffer = !data.error && unannounced()
    ? data.available.version
    : ""
  const due = () => Math.max(data.dueAt, data.retryAt, startupUntil)
  function observeClock() {
    const at = now()
    const tick = Math.floor(monotonic())
    const drift = observedAt + Math.max(0, tick - observedTick) - at
    observedAt = at
    observedTick = tick
    if (drift <= 1000)
      return false
    rebase(data, drift)
    startupUntil = Math.max(0, startupUntil - drift)
    return true
  }
  const copyAvailable = () => (data.available
    ? { ...data.available }
    : null)
  function unannounced() {
    const previous = parseVersion(data.notifiedVersion)
    return data.available && (!previous || compare(parseVersion(data.available.version), previous) > 0)
  }
  function state() {
    return {
      enabled: data.enabled,
      autoInstall: data.autoInstall,
      checking: !!active,
      lastCheckedAt: data.lastCheckedAt,
      lastAttemptAt: data.lastAttemptAt,
      nextCheckAt: data.enabled && !active && !stopped
        ? due()
        : 0,
      retryAt: data.retryAt > now()
        ? data.retryAt
        : 0,
      error: data.error,
      ...(data.installFailed && { installFailed: true }),
      available: copyAvailable(),
      ...(!data.error && pendingOffer === data.available?.version
        ? { pendingOffer: true }
        : {}),
    }
  }
  function persist({ inProgress = !!active, preference = false } = {}) {
    if (unreadable())
      return false
    try {
      write({
        ...data,
        savedAt: observedAt,
        inProgress,
        available: copyAvailable(),
      })
      return true
    }
    catch {
      // Preference errors are reported directly to the caller, exactly once.
      if (!preference) {
        try {
          onSaveError()
        }
        catch {}
      }
      return false
    }
  }
  function publish(notify = false) {
    try {
      onChange(state(), notify)
    }
    catch {}
  }
  function clearSchedule() {
    if (timer !== null)
      clearTimer(timer)
    timer = null
  }
  function schedule() {
    clearSchedule()
    if (!started || stopped || active || !data.enabled)
      return
    const delay = Math.min(2147483647, Math.max(0, due() - now()))
    const handle = setTimer(() => {
      if (timer !== handle)
        return
      timer = null
      resume()
    }, delay)
    timer = handle
    timer?.unref?.()
  }
  function cancelActive() {
    const run = active
    if (!run)
      return
    active = null
    run.controller.abort()
    run.resolve(state())
  }
  function recordSuccess(available, offer = false) {
    delete data.installFailed
    data.lastCheckedAt = observedAt
    data.dueAt = observedAt + DAY
    data.retryAt = 0
    data.failures = 0
    data.error = ""
    data.available = available
    if (!unannounced())
      return false
    if (!offer)
      data.notifiedVersion = available.version
    return true
  }
  function queueOffer(notify) {
    const version = data.available?.version
    if (pendingOffer !== version)
      pendingOffer = ""
    if (!notify)
      return false
    // Only the renderer knows when an offer or a check-only notice was seen.
    const first = !pendingOffer
    pendingOffer = version === data.notifiedVersion
      ? ""
      : version
    return first
  }
  function confirmOffer(version) {
    if (stopped || !pendingOffer || version !== pendingOffer || version !== data.available?.version)
      return
    const previous = data.notifiedVersion
    data.notifiedVersion = version
    if (persist())
      pendingOffer = ""
    else data.notifiedVersion = previous
  }
  async function execute(run) {
    let result, error
    let offer = !prepare
    try {
      result = await check({
        currentVersion,
        knownVersion: data.available?.version,
        signal: run.controller.signal,
        now: run.at,
        clock: now,
      })
    }
    catch (failure) {
      const code = failure?.code
      error = ERROR_CODES.has(code)
        ? code
        : "network"
      run.retryAt = timestamp(failure?.retryAt)
    }
    if (active !== run)
      return
    const available = safeAvailable(result, current)
    if (!error && result !== null && !available)
      error = "response"
    if (!error && prepare) {
      // A refreshed feed may replace the version the user chose. Show the
      // replacement for a new decision, even when automatic installs are on.
      const changed = run.install && run.offeredVersion && available?.version !== run.offeredVersion
      // Keep a verified release visible even if the download is cancelled.
      data.available = available
      data.error = ""
      delete data.installFailed
      data.retryAt = 0
      run.installing = true
      if (available) {
        observeClock()
        persist()
      }
      try {
        // The route belongs to this attempt only. The next check starts on GitHub.
        const prepared = await prepare({
          available,
          viaMirror: result?.viaMirror === true,
          signal: run.controller.signal,
          enabled: !changed && data.enabled && data.autoInstall,
          explicit: !changed && run.install,
        })
        offer = prepared?.offer === true
      }
      catch (failure) {
        error = ERROR_CODES.has(failure?.code)
          ? failure.code
          : "network"
        run.retryAt = timestamp(failure?.retryAt)
      }
      if (active !== run)
        return
    }
    observeClock()
    const finishedAt = observedAt
    const previousNotified = data.notifiedVersion
    let notify = false
    active = null
    if (error) {
      data.failures = Math.min(RETRY_DELAYS.length, data.failures + 1)
      data.dueAt = finishedAt + RETRY_DELAYS[data.failures - 1]
      data.retryAt
        = run.retryAt > finishedAt
          ? run.retryAt
          : error === "rate-limit"
            ? finishedAt + MINUTE
            : 0
      data.error = error
      if (run.installing && available && error !== "file-busy")
        data.installFailed = true
      else delete data.installFailed
    }
    else {
      notify = recordSuccess(available, offer)
    }
    if (!persist() && notify) {
      data.notifiedVersion = previousNotified
      notify = false
    }
    notify = queueOffer(notify)
    schedule()
    const snapshot = state()
    publish(notify)
    run.resolve(snapshot)
  }
  function begin(automatic, install = false, selected) {
    if (stopped || (automatic && !data.enabled))
      return Promise.resolve(state())
    if (unreadable()) {
      if (install || data.error === "update-record")
        return Promise.resolve(state())
      observeClock()
      Object.assign(data, restore(read, current, observedAt))
      if (unreadable())
        return Promise.resolve(state())
      pendingOffer = !data.error && unannounced()
        ? data.available.version
        : ""
      schedule()
      publish()
    }
    // A scheduled check can finish before its change event reaches the
    // renderer. Never promote a different release to an explicit install.
    // A failed trial can still be visible when its feed entry is gone or replaced.
    const offeredVersion = (!data.installFailed && retryVersion()) || data.available?.version
    if (install && typeof selected === "string" && selected !== offeredVersion)
      return active?.promise || Promise.resolve(state())
    if (active) {
      if (!automatic)
        active.automatic = false
      if (install)
        active.install = true
      return active.promise
    }
    const corrected = observeClock()
    const at = observedAt
    if (data.retryAt > at) {
      if (corrected) {
        persist()
        schedule()
        publish()
      }
      return Promise.resolve(state())
    }
    clearSchedule()
    const { promise, resolve } = Promise.withResolvers()
    const run = {
      at,
      promise,
      resolve,
      automatic,
      install,
      offeredVersion,
      controller: new AbortController(),
    }
    active = run
    data.lastAttemptAt = at
    persist()
    publish()
    if (active === run)
      void execute(run)
    return promise
  }
  function start() {
    if (started || stopped)
      return
    started = true
    observeClock()
    startupUntil = observedAt + startupDelayMs
    persist()
    schedule()
    publish()
  }
  function resume() {
    if (!started || stopped || active)
      return
    if (observeClock()) {
      persist()
      publish()
    }
    if (!data.enabled)
      return
    if (observedAt >= due())
      return begin(true)
    schedule()
  }
  function setPreference(name, value) {
    if (unreadable() || typeof value !== "boolean" || data[name] === value || stopped)
      return state()
    if (name === "autoInstall" && !data.enabled)
      return state()
    observeClock()
    const previous = { ...data }
    data[name] = value
    const cancel
      = !value
        && active
        && !active.install
        && (active.installing || (name === "enabled" && active.automatic))
    // Stopping only the download leaves a successful metadata check. Keep its
    // daily interval and announce the release instead of checking again now.
    const notify = cancel && data.enabled && recordSuccess(data.available, true)
    // Do not abort a live request until its cancellation is durable.
    if (!persist({ inProgress: !!active && !cancel, preference: true })) {
      Object.assign(data, previous)
      throw new Error("无法保存更新设置")
    }
    if (cancel)
      cancelActive()
    schedule()
    publish(queueOffer(!!notify))
    return state()
  }
  function stop() {
    if (stopped)
      return
    stopped = true
    clearSchedule()
    cancelActive()
  }
  return {
    start,
    resume,
    state,
    stop,
    setEnabled: value => setPreference("enabled", value),
    setAutoInstall: value => setPreference("autoInstall", value),
    confirmOffer,
    checkNow: () => begin(false),
    installNow: selected => begin(false, true, selected),
  }
}

module.exports = { createUpdateManager }
