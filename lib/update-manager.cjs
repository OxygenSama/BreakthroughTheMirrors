const { RELEASES_URL, checkRelease, parseVersion, compareVersion: compare, publicationTime } = require('./release-check.cjs');

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RETRY_DELAYS = [15 * MINUTE, HOUR, 4 * HOUR, DAY];
const ERROR_CODES = new Set([
  'invalid-version', 'access', 'rate-limit', 'timeout', 'aborted', 'redirect',
  'network', 'response', 'incomplete', 'storage',
  'asset', 'integrity', 'signature', 'runtime',
]);

function time(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function safeAvailable(value, current) {
  const version = parseVersion(value?.version);
  const prefix = RELEASES_URL + '/tag/';
  if (!current || !version || compare(version, current) <= 0 ||
      typeof value.url !== 'string' || !value.url.startsWith(prefix)) return null;
  const tag = parseVersion(value.url.slice(prefix.length));
  if (!tag || tag.version !== version.version) return null;
  const publishedTime = publicationTime(value.publishedAt);
  if (publishedTime === null) return null;
  return { version: version.version, url: value.url, publishedAt: new Date(publishedTime).toISOString() };
}

function restore(read, current) {
  let saved;
  try { saved = read(); } catch {}
  saved = saved && typeof saved === 'object' ? saved : {};
  const failures = Math.min(RETRY_DELAYS.length, time(saved.failures));
  const lastCheckedAt = time(saved.lastCheckedAt), lastAttemptAt = time(saved.lastAttemptAt);
  const notified = parseVersion(saved.notifiedVersion);
  const lastError = saved.error;
  return {
    enabled: saved.enabled !== false,
    lastCheckedAt,
    lastAttemptAt,
    dueAt: time(saved.dueAt) || (failures && lastAttemptAt
      ? lastAttemptAt + RETRY_DELAYS[failures - 1] : lastCheckedAt ? lastCheckedAt + DAY : 0),
    retryAt: time(saved.retryAt),
    error: ERROR_CODES.has(lastError) ? lastError : '',
    available: safeAvailable(saved.available, current),
    failures,
    notifiedVersion: notified && current && compare(notified, current) > 0 ? notified.version : '',
  };
}

function createUpdateManager({
  currentVersion, read = () => null, write = () => {}, check = checkRelease, prepare, now = Date.now,
  onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, startupDelayMs = 1000,
} = {}) {
  const current = parseVersion(currentVersion);
  const data = restore(read, current);
  let started = false, stopped = false, startupUntil = 0;
  let active = null, timer = null;
  const due = () => Math.max(data.dueAt, data.retryAt, startupUntil);
  const copyAvailable = () => data.available ? { ...data.available } : null;
  function state() {
    return {
      enabled: data.enabled, checking: !!active,
      lastCheckedAt: data.lastCheckedAt, lastAttemptAt: data.lastAttemptAt,
      nextCheckAt: data.enabled && !active && !stopped ? due() : 0,
      retryAt: data.retryAt > now() ? data.retryAt : 0, error: data.error,
      available: copyAvailable(),
    };
  }
  function persist() {
    try {
      write({ ...data, available: copyAvailable() });
      return true;
    } catch { return false; }
  }
  function publish(notify = false) {
    try { onChange(state(), notify); } catch {}
  }
  function clearSchedule() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }
  function schedule() {
    clearSchedule();
    if (!started || stopped || active || !data.enabled) return;
    const delay = Math.min(2147483647, Math.max(0, due() - now()));
    const handle = setTimer(() => {
      if (timer !== handle) return;
      timer = null;
      resume();
    }, delay);
    timer = handle;
    timer?.unref?.();
  }
  function cancelActive() {
    const run = active;
    if (!run) return;
    active = null;
    run.controller.abort();
    run.resolve(state());
  }
  async function execute(run) {
    let result, error;
    try {
      result = await check({ currentVersion, signal: run.controller.signal, now: run.at });
    } catch (failure) {
      const code = failure?.code;
      error = ERROR_CODES.has(code) ? code : 'network';
      if (error === 'rate-limit') run.retryAt = time(failure?.retryAt);
    }
    if (active !== run) return;
    const available = safeAvailable(result, current);
    if (!error && result !== null && !available) error = 'response';
    if (!error && prepare) {
      // Keep a verified release visible even if the download is cancelled.
      data.available = available;
      data.error = '';
      data.retryAt = 0;
      run.installing = true;
      try {
        await prepare({available, signal:run.controller.signal, enabled:data.enabled, explicit:run.install});
      } catch (failure) {
        error = ERROR_CODES.has(failure?.code) ? failure.code : 'network';
        if (error === 'rate-limit') run.retryAt = time(failure?.retryAt);
      }
      if (active !== run) return;
    }
    const finishedAt = now(), previousNotified = data.notifiedVersion;
    let notify = false;
    active = null;
    if (error) {
      data.failures = Math.min(RETRY_DELAYS.length, data.failures + 1);
      data.dueAt = finishedAt + RETRY_DELAYS[data.failures - 1];
      data.retryAt = error === 'rate-limit'
        ? run.retryAt > finishedAt ? run.retryAt : finishedAt + MINUTE : 0;
      data.error = error;
    } else {
      data.lastCheckedAt = finishedAt;
      data.dueAt = finishedAt + DAY;
      data.retryAt = 0;
      data.failures = 0;
      data.error = '';
      data.available = available;
      const previous = parseVersion(previousNotified);
      if (available && (!previous || compare(parseVersion(available.version), previous) > 0)) {
        data.notifiedVersion = available.version;
        notify = true;
      }
    }
    if (!persist() && notify) {
      data.notifiedVersion = previousNotified;
      notify = false;
    }
    schedule();
    const snapshot = state();
    publish(notify);
    run.resolve(snapshot);
  }
  function begin(automatic, install = false) {
    const at = now();
    if (stopped || automatic && !data.enabled) return Promise.resolve(state());
    if (active) {
      if (!automatic) active.automatic = false;
      return active.promise;
    }
    if (data.retryAt > at) return Promise.resolve(state());
    clearSchedule();
    const { promise, resolve } = Promise.withResolvers();
    const run = { at, promise, resolve, automatic, install, controller: new AbortController() };
    active = run;
    data.lastAttemptAt = at;
    persist();
    publish();
    if (active === run) void execute(run);
    return promise;
  }
  function start() {
    if (started || stopped) return;
    started = true;
    startupUntil = now() + startupDelayMs;
    persist();
    schedule();
    publish();
  }
  function resume() {
    if (!started || stopped || !data.enabled || active) return;
    if (now() >= due()) return begin(true);
    schedule();
  }
  function setEnabled(value) {
    if (typeof value !== 'boolean' || data.enabled === value || stopped) return state();
    data.enabled = value;
    if (!value && (active?.automatic || active?.installing && !active.install)) cancelActive();
    persist();
    schedule();
    publish();
    return state();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearSchedule();
    cancelActive();
  }
  return { start, resume, state, setEnabled, checkNow: () => begin(false), installNow: () => begin(false, true), stop };
}

module.exports = { createUpdateManager };
