const { createHash, randomUUID } = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { gzipSync, gunzipSync } = require("node:zlib")

// Keep the original array of jobs readable by earlier builds. The Windows
// helper accepts at most 4 MiB of base64, including encryption overhead.
// Offload bulky data while keeping identities and receipts in the array.
const headLimit = 1536 * 1024
const inlineBatch = 512 * 1024
const indexLimit = 2752 * 1024
const blockSize = 1536 * 1024
const maxPage = 96 * 1024 * 1024
const maxBlocks = Math.ceil(maxPage / blockSize) + 1
const fields = [
  "questions",
  "originalResults",
  "referenceFingerprint",
  "results",
  "comparison",
  "modified",
  "policySnapshot",
  "progress",
  "stageStartedAt",
  "startRequestSent",
  "epoch",
]
const itemFields = [
  "description",
  "kind",
  "skuId",
  "universityId",
  "platformId",
  "courseSign",
]
// After a confirmed submission the runner only needs the identity and
// receipt for deduplication. Keep the title and progress in the old view.
const submittedFields = fields.concat([
  "manual",
  "automatic",
  "interactive",
  "startKind",
  "mode",
  "generatedByPolicy",
  "targetCorrect",
  "appliedRate",
  "generatedAt",
  "listening",
  "end",
])
const submittedItemFields = itemFields.concat([
  "courseName",
  "status",
  "publishedAt",
  "deadline",
  "expired",
  "locked",
  "canOpen",
])
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const keyOf = row => JSON.stringify([row.owner, row.item.id])
const fingerprint = extra => createHash("sha256").update(JSON.stringify(extra)).digest("hex")

function currentAttempt(row) {
  if (!row?.detailPage || !(row.questions?.length || row.originalResults?.length || row.results?.length))
    return row
  // A prior build or a session with a missing block can write a fresh
  // attempt into the summary. Never mix it with the previous answers.
  const { detailPage, ...current } = row
  return current
}

function records(vault, file, valid) {
  const rows = vault.load(file)
  if (rows == null && !fs.existsSync(file))
    return []
  if (!Array.isArray(rows) || !rows.every(row => row && valid(row)))
    throw new Error("本机作业记录格式无效")
  return rows
}

function split(row) {
  const head = { ...row }
  const extra = {}
  const submitted = row.status === "submitted"
  for (const field of submitted ? submittedFields : fields) {
    if (head[field] !== undefined) {
      extra[field] = head[field]
      delete head[field]
    }
  }
  const details = {}
  for (const field of submitted ? submittedItemFields : itemFields) {
    if (head.item?.[field] !== undefined) {
      if (head.item === row.item)
        head.item = { ...row.item }
      details[field] = head.item[field]
      delete head.item[field]
    }
  }
  if (Object.keys(details).length)
    extra.item = details
  return { head, extra }
}

// A legacy reader cannot see answers in a page. Present the same stopped
// state as the runner would after a restart instead of cancelling a saved job.
function summarize(head, extra, ref) {
  if (["waiting", "saving", "review"].includes(head.status) && extra.results?.length) {
    const status = head.savedVerified ? "saved" : "ready"
    const message = head.savedVerified ? "答案已保存，不会自动交卷" : "答案已保留，请到雨课堂核对"
    const detailPage = { ...ref, stage: head.status, message: head.message }
    return { ...head, status, message, detailPage }
  }
  return { ...head, detailPage: ref }
}

function createHomeworkStore({ vault, file, onError = () => {} }) {
  const part = (id, i) => `${file}.${id}.${i}`
  const pages = new Map()
  let known = new Map()
  function readPage({ id, count, index }) {
    if (typeof id !== "string" || !validId.test(id)
      || !Number.isInteger(count) || count < 1 || count > maxBlocks
      || !Number.isSafeInteger(index) || index < 0) {
      throw new Error("作业记录索引无效")
    }
    const cached = pages.get(id)
    if (cached) {
      return cached.count === count
        ? cached.entries?.[index]
        : null
    }
    // One unreadable block should cost only one attempted read at startup.
    pages.set(id, { count })
    const blocks = []
    for (let i = 0; i < count; i++) {
      const data = vault.load(part(id, i))
      if (typeof data !== "string")
        throw new TypeError("作业记录不完整")
      blocks.push(Buffer.from(data, "base64"))
    }
    const page = JSON.parse(gunzipSync(Buffer.concat(blocks), { maxOutputLength: maxPage }).toString("utf8"))
    if (page.id !== id || !Array.isArray(page.entries))
      throw new Error("作业记录与索引不一致")
    pages.set(id, { count, entries: page.entries })
    return page.entries[index]
  }
  const source = records(vault, file, row => row.owner && row.item?.id)
  let incomplete = false
  const initial = source.map(currentAttempt).map((row) => {
    const ref = row?.detailPage
    if (!ref)
      return row
    try {
      const entry = readPage(ref)
      if (!entry || entry.owner !== row.owner || entry.item !== row.item.id)
        throw new Error("作业记录不匹配")
      const { detailPage, ...head } = row
      const { item, ...answers } = entry.extra
      const { stage, message, ...location } = detailPage
      known.set(keyOf(row), {
        ref: location,
        fingerprint: fingerprint(entry.extra),
      })
      const value = {
        ...answers,
        ...head,
      }
      // The official response can be refreshed even if regenerating the
      // explanation then failed. Keep the previous reference in that case.
      if (head.comparison?.length && answers.results?.length) {
        const latest = new Map(head.comparison)
        value.results = answers.results.map((entry) => {
          const id = String(entry.problem_id)
          return latest.has(id)
            ? {
                ...entry,
                result: latest.get(id),
              }
            : entry
        })
      }
      if (stage && !head.stopAutomaticSubmit && ["ready", "saved"].includes(head.status)) {
        value.status = stage
        if (message !== undefined)
          value.message = message
        else delete value.message
      }
      if (item) {
        value.item = {
          ...item,
          ...head.item,
        }
      }
      return value
    }
    catch {
      // Retain the pointer and the encrypted originals for recovery. A
      // damaged optional detail must not discard a receipt or stop startup.
      incomplete = true
      return row
    }
  })
  if (incomplete)
    onError()
  pages.clear()

  const obsolete = new Map()
  function removeParts(id, count) {
    obsolete.delete(id)
    for (let i = 0; i < count; i++) {
      try {
        vault.remove(part(id, i), { forget: true })
      }
      catch {
        // Retry only pages this process knows it replaced. Never scan or
        // remove unknown files on disk to recover space.
        obsolete.set(id, count)
      }
    }
  }

  function save(rows) {
    const next = new Map()
    const head = rows.map(currentAttempt).map((row) => {
      const key = keyOf(row)
      const prev = known.get(key)
      if (!prev)
        return row
      const { head, extra } = split(row)
      if (fingerprint(extra) !== prev.fingerprint)
        return row
      next.set(key, prev)
      return summarize(head, extra, prev.ref)
    })
    const entries = []
    let id
    let count = 0
    // A large index can exceed headLimit even with every detail archived.
    // Leave room to accumulate new small rows instead of paying for an
    // extra Windows decryption process on startup for each one.
    const size = Buffer.byteLength(JSON.stringify(head))
    if (size > headLimit && (!next.size || size > indexLimit
      || Buffer.byteLength(JSON.stringify(head.filter(row => !row.detailPage))) >= inlineBatch)) {
      id = randomUUID()
      for (const [i, row] of head.entries()) {
        if (row.detailPage)
          continue
        const { head: slim, extra } = split(row)
        if (!Object.keys(extra).length)
          continue
        const ref = { id, index: entries.length }
        entries.push({ owner: row.owner, item: row.item.id, extra })
        next.set(keyOf(row), {
          ref,
          fingerprint: fingerprint(extra),
        })
        head[i] = summarize(slim, extra, ref)
      }
    }
    // Write a fresh page before atomically replacing the index. Older pages
    // remain intact on any failure, including failure of the final rename.
    try {
      if (entries.length) {
        const raw = Buffer.from(JSON.stringify({ id, entries }))
        if (raw.length > maxPage)
          throw new Error("单次作业记录过大")
        const bytes = gzipSync(raw, { level: 1 })
        while (count * blockSize < bytes.length) {
          const block = bytes.subarray(count * blockSize, (count + 1) * blockSize)
          vault.save(part(id, count), block.toString("base64"))
          count++
        }
        for (const row of head) {
          if (row.detailPage?.id === id) {
            row.detailPage.count = count
            next.get(keyOf(row)).ref.count = count
          }
        }
      }
      vault.save(file, head)
    }
    catch (error) {
      if (count)
        removeParts(id, count)
      throw error
    }
    const keep = new Set(head.map(row => row.detailPage?.id))
    for (const { ref } of known.values()) {
      if (!keep.has(ref.id))
        obsolete.set(ref.id, ref.count)
    }
    for (const [id, count] of [...obsolete]) {
      if (!keep.has(id))
        removeParts(id, count)
    }
    known = next
  }
  return { initial, save }
}

function openHomeworkStorage({ vault, directory, onError = () => {} }) {
  const file = path.join(directory, "homework-jobs.enc")
  const discovery = path.join(directory, "homework-discovery.enc")
  const observed = path.join(directory, "observed-classroom-exams.enc")
  const data = {}
  try {
    const store = createHomeworkStore({
      vault,
      file,
      onError: () => onError("homework-archive"),
    })
    data.homeworkJobs = store.initial
    data.homeworkDiscovery = records(vault, discovery, row =>
      typeof row.owner === "string" && (Array.isArray(row.known) || Array.isArray(row.pending)))
    data.observedExams = records(vault, observed, row => row.owner && row.courseId && row.examId)
    return {
      ...data,
      onHomeworkJobs: store.save,
      onHomeworkDiscovery: rows => vault.save(discovery, rows),
      onObservedExams: rows => vault.save(observed, rows),
    }
  }
  catch {
    // Do not replace an unreadable index with an empty first-login snapshot.
    onError("homework-locked")
    return { ...data, homeworkReadOnly: true }
  }
}
module.exports = { createHomeworkStore, openHomeworkStorage }
