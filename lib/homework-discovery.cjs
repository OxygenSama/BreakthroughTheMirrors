// Only identifiers are durable. Logging in can never authorize a job left in an older queue.
function createHomeworkDiscovery({
  initial = [],
  resolvePolicy,
  now = Date.now,
  persist = () => {},
}) {
  const knownByOwner = new Map()
  const sessions = new Map()
  for (const row of initial) {
    if (!row || typeof row.owner !== "string")
      continue
    const ids = new Set(
      Array.isArray(row.known)
        ? row.known.filter(id => typeof id === "string")
        : [],
    )
    if (Array.isArray(row.pending)) {
      for (const entry of row.pending) {
        if (typeof entry?.id === "string")
          ids.add(entry.id)
      }
    }
    knownByOwner.set(row.owner, ids)
  }
  function save() {
    persist(
      [...knownByOwner].map(([owner, known]) => ({
        owner,
        known: [...known],
      })),
    )
  }
  function begin(owner, previous = []) {
    sessions.clear()
    if (!owner)
      return
    const known = knownByOwner.get(owner) || new Set()
    for (const item of previous) {
      for (const id of keys(item)) known.add(id)
    }
    knownByOwner.set(owner, known)
    sessions.set(owner, {
      since: now(),
      known,
      existing: new Set(known),
      unresolved: new Map(),
      pending: new Map(),
      covered: new Map(),
      complete: false,
    })
  }
  function state(owner) {
    if (!sessions.has(owner))
      begin(owner)
    return sessions.get(owner)
  }
  function keys(item, coverage) {
    const exam = item.type === 5 && (item.examId || item.resourceId)
    const key = exam
      ? `${item.courseId}:exam:${exam}`
      : item.id
    return new Set([
      item.id,
      key,
      ...(coverage?.aliases?.get(key) || []),
    ])
  }
  function startedOrEnded(item, time) {
    return (
      item.status === "in-progress"
      || item.status === "submitted"
      || item.status === "expired"
      || item.completed
      || item.expired
      || (item.deadline > 0 && item.deadline <= time)
    )
  }
  function available(item, time) {
    return (
      item
      && !startedOrEnded(item, time)
      && !item.locked
      && item.canOpen !== false
      && !item.detailsUnavailable
    )
  }
  function removePending(s, record) {
    if (record) {
      for (const id of record.ids) s.pending.delete(id)
    }
  }
  function rememberUnresolved(s, item) {
    if (item.type !== 5 || !item.leafId || item.examId || item.resourceId)
      return
    const course = String(item.courseId)
    if (!s.unresolved.has(course))
      s.unresolved.set(course, new Set())
    s.unresolved.get(course).add(item.id)
  }
  function retire(s, ids, existing) {
    const count = s.known.size
    // A leaf ID and a classroom exam ID can point at the very same paper.
    for (const id of ids) {
      const pending = s.pending.get(id)
      if (pending) {
        for (const alias of pending.ids) ids.add(alias)
      }
      removePending(s, pending)
      s.known.add(id)
      if (existing)
        s.existing.add(id)
    }
    if (s.known.size !== count)
      save()
  }
  function dueAt(item, record) {
    return Math.max(Number(item.publishedAt) || 0, record.detectedAt, record.opensAt || 0)
  }
  function update(owner) {
    const s = state(owner)
    // Disabling a course drops delayed starts. Re-enabling it must not resurrect them.
    for (const record of s.pending.values()) {
      if (!resolvePolicy(owner, record.courseId).autoStart)
        removePending(s, record)
    }
    return s
  }
  function observe(owner, items, { coverage, partial = false } = {}) {
    const s = update(owner)
    const time = now()
    const existingIds = []
    s.listed = new Map()
    const size = s.known.size
    // A completed paper disappears from the pending list. Remember its aliases
    // so a delayed row from the other source cannot revive it.
    for (const item of coverage?.completed || []) {
      rememberUnresolved(s, item)
      for (const id of keys(item, coverage)) {
        removePending(s, s.pending.get(id))
        s.known.add(id)
        s.existing.add(id)
      }
    }
    // An exam can first appear as a course leaf with no exam ID. Once a
    // successful read links the two IDs, the ordinary alias check is enough.
    for (const [exam, aliases] of coverage?.aliases || []) {
      const unresolved = s.unresolved.get(exam.split(":")[0])
      if (unresolved) {
        for (const id of aliases) {
          if (unresolved.delete(id))
            s.existing.add(exam)
        }
      }
    }
    // Process course leaves first even when the classroom endpoint replied first.
    const classroom = item => item.source === "classroom-exam"
    // An overlapping refresh can finish before the login scan. Only a scan
    // that started earlier can establish a baseline for this response.
    const coveredBefore = source => s.covered.has(source)
      && (!coverage.sequence || s.covered.get(source) < coverage.sequence)
    for (const item of [
      ...items.filter(item => !classroom(item)),
      ...items.filter(classroom),
    ]) {
      const ids = keys(item, coverage)
      const queued = new Set()
      for (const id of ids) {
        const record = s.pending.get(id)
        if (!record)
          continue
        queued.add(record)
        for (const alias of record.ids) ids.add(alias)
        removePending(s, record)
      }
      const allIds = [...ids]
      const previous = [...queued]
      const seen = allIds.some(id => s.known.has(id))
      const source = item.courseId + (item.source === "classroom-exam"
        ? ":exam"
        : ":todo")
      const fromTodo = allIds.some(id => coverage?.todoPublished?.has(id))
      const baseline = coverage
        ? coveredBefore(source) && (!fromTodo || coveredBefore(`${item.courseId}:todo`))
        : s.complete
      // A third request can re-list this ID and queue it while the first
      // request is still reading details. That queue cannot predate its source.
      const queuedLater = previous.some(record => coverage?.sequence < record.firstScan)
      // A later, more complete cover can reveal that this paper predates login.
      const predatesLogin = date => date > 0 && date <= s.since
      const existing
        = !!item.observedOnly
          || allIds.some(id => s.existing.has(id))
          || (!baseline && (!seen || queuedLater))
          || predatesLogin(item.publishedAt)
          || allIds.some(
            id =>
              predatesLogin(coverage?.todoPublished?.get(id))
              || predatesLogin(coverage?.examPublished?.get(id)),
          )
      for (const id of ids) {
        s.known.add(id)
        if (existing)
          s.existing.add(id)
      }
      if (existing)
        existingIds.push(item.id)
      // Classroom and course lists can choose different IDs for the very same exam.
      if (existing || startedOrEnded(item, time)) {
        rememberUnresolved(s, item)
        continue
      }
      if (
        (queued.size || !seen)
        && [5, 6, 9].includes(item.type)
        && resolvePolicy(owner, item.courseId).autoStart
      ) {
        const record = previous.find(entry => entry.claimed)
          || previous[0] || { courseId: item.courseId }
        record.firstScan = Math.min(coverage?.sequence ?? Infinity, ...previous.map(entry => entry.firstScan))
        record.detectedAt = Math.min(time, ...previous.map(entry => entry.detectedAt))
        // A partial refresh can omit a scheduled opening seen on a previous scan.
        record.opensAt = Math.max(
          0,
          Number(item.publishedAt) || 0,
          ...previous.map(entry => entry.opensAt || 0),
        )
        record.ids = ids
        // An undated classroom-only paper might be one of the unresolved
        // leaves. Defer it without permanently excluding a genuine new paper.
        record.unresolved = classroom(item) && !fromTodo && !item.publishedAt
          && !!s.unresolved.get(String(item.courseId))?.size
        s.listed.set(item.id, item)
        for (const id of ids) s.pending.set(id, record)
      }
    }
    // Failed courses and incomplete classroom logs get their own first successful scan.
    if (coverage) {
      for (const source of coverage.complete)
        s.covered.set(source, Math.min(s.covered.get(source) ?? Infinity, coverage.sequence ?? 0))
    }
    else if (!partial) {
      s.complete = true
    }
    if (s.known.size !== size)
      save()
    return existingIds
  }
  function candidates(owner, items) {
    const s = update(owner)
    const ready = []
    const time = now()
    const included = new Set()
    for (const item of items) {
      const record = s.pending.get(item.id)
      if (!record || record.unresolved || record.claimed || included.has(record) || !available(item, time))
        continue
      const policy = resolvePolicy(owner, item.courseId)
      if (policy.autoStart && time >= dueAt(item, record) + policy.startDelayMs) {
        included.add(record)
        ready.push({
          item,
          record: {
            id: item.id,
            courseId: item.courseId,
            detectedAt: record.detectedAt,
            policy,
          },
        })
      }
    }
    return ready
  }
  // Keep the original detection time while the cover or listening model loads.
  // Rechecking after every await lets a later scan invalidate this claim.
  function claim(owner, id) {
    const s = sessions.get(owner)
    const record = s?.pending.get(id)
    if (!record || record.claimed)
      return
    record.claimed = true
    return {
      get valid() {
        return sessions.get(owner) === s && s.pending.get(id) === record
      },
      inspect({ examId, dates }) {
        if (!this.valid)
          return
        const alias = examId && `${record.courseId}:exam:${examId}`
        const known = alias && !record.ids.has(alias) && s.known.has(alias)
        if (dates.some(date => date <= s.since) || known) {
          const ids = new Set(record.ids)
          if (alias)
            ids.add(alias)
          retire(s, ids, true)
          return
        }
        if (alias && !record.ids.has(alias)) {
          record.ids.add(alias)
          s.pending.set(alias, record)
          s.known.add(alias)
          save()
        }
        record.opensAt = Math.max(record.opensAt || 0, ...dates)
      },
      due(policy) {
        const item = s.listed.get(id)
        const time = now()
        return !record.unresolved && available(item, time) && time >= dueAt(item, record) + policy.startDelayMs
      },
      finish() {
        if (!this.valid)
          return
        if (this.deferred)
          record.claimed = false
        else removePending(s, record)
      },
    }
  }
  function consume(owner, item, { existing = false } = {}) {
    const s = state(owner)
    rememberUnresolved(s, item)
    retire(s, typeof item === "string"
      ? new Set([item])
      : keys(item), existing)
  }
  function existing(owner, item) {
    const s = state(owner)
    return (
      !!item.observedOnly
      || [
        ...keys(item),
      ].some(id => s.existing.has(id))
      || (item.publishedAt > 0 && item.publishedAt <= s.since)
    )
  }
  // A restart intentionally drops session-only starts. Defer the update
  // while a new, open paper is waiting for its delay or a processing slot.
  function hasScheduledStart(owner) {
    const session = sessions.get(owner)
    const time = now()
    if (!session?.pending.size)
      return false
    for (const item of session.listed.values()) {
      const record = session.pending.get(item.id)
      if (!record || record.unresolved || !available(item, time) || dueAt(item, record) > time)
        continue
      if (resolvePolicy(owner, item.courseId).autoStart)
        return true
    }
    return false
  }
  return {
    begin,
    update,
    observe,
    candidates,
    claim,
    consume,
    existing,
    hasScheduledStart,
    hasPending: owner => !!sessions.get(owner)?.pending.size,
    close: save,
  }
}
module.exports = { createHomeworkDiscovery }
