const { createHash } = require("node:crypto")
const { isDeepStrictEqual } = require("node:util")
const { resolveHomeworkPolicy, resolvePolicy } = require("../public/ai-policy.js")
const { examNumber, homeworkKey, sameHomework, jobPriority } = require("../public/homework-paper.js")
const { ExerciseClient, QuizClient, officialExercise } = require("./activity-client.cjs")
const { applyTarget } = require("./answer-target.cjs")
const { isListening, isListeningCover } = require("./assignment-kind.cjs")
const { ExamClient, coverStatus, hasAnswer, sameAnswer } = require("./exam-client.cjs")
const { reportedProgress } = require("./homework-history.cjs")
const { createHomeworkPersistence } = require("./homework-persistence.cjs")
const {
  timestamp,
  earliest,
  assignmentTime,
  timeLeftMs,
  MODEL_RESERVE_MS,
} = require("./homework-time.cjs")
const {
  previewQuestions,
  responseValues,
  responseList,
  buildResults,
} = require("./paper-answers.cjs")
const { audioSources } = require("./speech.cjs")

function answerText(result, question) {
  if (Array.isArray(result)) {
    return result
      .map((value) => {
        const option = question?.options?.find(o => String(o.key) === String(value))
        return option
          ? `${option.label} ${option.content}`
          : String(value)
      })
      .join("、")
  }
  if (result && typeof result === "object") {
    return result.content !== undefined
      ? String(result.content)
      : Object.entries(result)
          .map(([key, value]) => `${key}. ${value}`)
          .join("\n")
  }
  return String(result ?? "")
}
// The persisted question summaries omit passages, markup and recordings. Keep
// a digest for comparison across logins without persisting raw platform objects.
function paperFingerprint(questions, content = previewQuestions(questions).questions) {
  const recordings = questions.map(question => audioSources([question]))
  return createHash("sha256").update(JSON.stringify([content, recordings])).digest("hex")
}
function referenceAnswers(job) {
  if (!job || job.paperChanged)
    return
  return job.originalResults?.length
    ? job.originalResults
    : job.interactive
      ? undefined
      : job.results
}
function referenceState(job) {
  if (!referenceAnswers(job)?.length)
    return {}
  return {
    originalResults: referenceAnswers(job),
    referenceFingerprint: job.referenceFingerprint,
    questions: job.questions,
    generatedAt: job.generatedAt,
    comparison: job.comparison,
    comparisonRevision: job.comparisonRevision,
  }
}
function comparisonAnswer(value, question) {
  if (![1, 2, 6].includes(question?.type) || typeof value !== "string")
    return value
  const keys = new Set(question.options?.map(option => String(option.key)))
  if (keys.has(value))
    return [value]
  return [...value].every(key => keys.has(key))
    ? [...value]
    : value
}
// Persist work and receipts, never authorization. Use a new object so an old
// asynchronous continuation cannot mutate a replacement job after login.
function inactiveJob(previous) {
  const job = { ...previous, stopAutomaticSubmit: true }
  if (job.status === "submitting" && job.submitPreflight)
    job.status = "saving"
  delete job.submitPreflight
  const takeover
    = job.takenOver
      || job.startKind === "takeover"
      || job.retryStage === "takeover"
      || job.overwrite !== undefined
  for (const field of [
    "epoch",
    "policySnapshot",
    "resumePending",
    "retryAt",
    "modelRetryAt",
    "retryStage",
    "autoRetries",
    "receiptCheckAt",
    "submitAt",
    "plannedSubmitAt",
    "startNonce",
    "startConsent",
    "startRequestSent",
    "takenOver",
    "overwrite",
    "reviewAt",
    "reviewNonce",
    "reviewDueAt",
    "reviewApproved",
    "activityStage",
    "progress",
  ])
    delete job[field]
  if (takeover) {
    job.appStarted = false
    delete job.startKind
  }
  // A previous build saved the official-site prerequisite as a retryable failure.
  if (
    job.item.type === 6
    && job.status === "error"
    && !job.appStarted
    && /该作业需在官方页面作答|该作业需要在官方页面确认/.test(job.message)
  ) {
    Object.assign(job, officialExercise(false), { failureStage: "start" })
  }
  if (
    job.status !== "submitted"
    && (job.status === "submitting" || job.submissionIssue === "uncertain")
  ) {
    job.status = "platform"
    job.submissionIssue = "uncertain"
    job.failureStage = "submit"
    job.message = "上次交卷结果尚未确认，请到雨课堂核对"
  }
  else if (takeover && job.status !== "submitted") {
    job.status = "external"
    job.message = "上次接管已结束，请手动继续作答"
    delete job.failureStage
  }
  else if (["waiting", "saving", "saved", "review"].includes(job.status) && job.results?.length) {
    job.status = job.savedVerified ? "saved" : "ready"
    job.message = job.savedVerified ? "答案已保存，不会自动交卷" : "答案已保留，请到雨课堂核对"
  }
  else if (
    [
      "active",
      "queued",
      "preparing",
      "answering",
      "saving",
      "waiting",
      "awaiting-start",
      "starting",
      "awaiting-confirmation",
      "checking",
      "review",
      "start-deferred",
      "official-start",
    ].includes(job.status)
  ) {
    job.status = "cancelled"
    job.message = "上次任务已停止"
  }
  if (job.reviewPending && !referenceAnswers(job)?.length)
    job.reviewError = "上次解析已中断，可重新生成"
  delete job.reviewPending
  return job
}
function createHomeworkRunner({
  getPlatform,
  getAI,
  getSettings,
  homework,
  speech,
  search,
  initial = [],
  initialDiscovery = [],
  persistDiscovery = () => {},
  persist = () => {},
  notify = () => {},
  onProgress = () => {},
  onJobState = () => {},
  onStorageError = () => {},
  onJobsChanged = () => {},
  now = Date.now,
  random = Math.random,
  makeExam = (p, i) => new ExamClient(p, i),
  makeQuiz = (p, i) => new QuizClient(p, i),
  makeExercise = (p, i) => new ExerciseClient(p, i),
} = {}) {
  const makeClient = (p, i) =>
    i.type === 9
      ? makeQuiz(p, i)
      : i.type === 6
        ? makeExercise(p, i)
        : makeExam(p, i)
  const jobs = new Map(
    initial
      .filter(j => j?.owner && j.item?.id)
      .map(j => [
        `${j.owner}:${j.item.id}`,
        inactiveJob(j),
      ]),
  )
  const exams = new Map()
  const terminal = new Set([
    "ready",
    "saved",
    "submitted",
    "error",
    "cancelled",
    "external",
    "platform",
  ])
  const jobPlatforms = new WeakMap()
  const concurrency = 2
  const pendingStarts = new WeakMap()
  const manualStarts = new WeakSet()
  const papers = new WeakMap()
  const resumedEditors = new WeakSet()
  const lastStage = new WeakMap()
  const modelNames = new WeakMap()
  let closed = false
  const keyOf = job => `${job.owner}:${job.item.id}`
  function referenceKey(job) {
    const examId = job.item.type === 5
      && (examNumber(job.item) || exams.get(keyOf(job))?.examId)
    return examId
      ? `${job.owner}:${job.item.courseId}:exam:${examId}`
      : keyOf(job)
  }
  // The course list and the classroom log use different IDs for one paper.
  // Keep one job (and one write lock) while using the latest platform route.
  function canonicalItem(item) {
    if (item?.type !== 5 || !item.id)
      return item
    const owner = getPlatform().profile?.id
    const previous = jobs.get(`${owner}:${item.id}`)
    const key = referenceKey(!examNumber(item) && previous
      ? previous
      : { owner, item })
    let selected
    for (const job of jobs.values()) {
      if (job.owner === owner && referenceKey(job) === key && (!selected || jobPriority(job) > jobPriority(selected)))
        selected = job
    }
    // Reserve the old leaf key for its original receipts. A replacement can
    // only acquire a fresh editor, under a different key and revision.
    const id = selected?.item.id || (previous && !sameHomework(previous.item, item)
      ? homeworkKey(item)
      : item.id)
    return id === item.id
      ? item
      : { ...item, id }
  }
  function linkExam(job, activity) {
    if (job.item.type !== 5 || !activity.examId)
      return
    const examId = String(activity.examId)
    if (examNumber(job.item) && examNumber(job.item) !== examId)
      throw new Error("试卷编号已变化，请重新核对作业")
    const item = { ...job.item, examId }
    // A previously missing leaf ID may resolve to an attempt already opened
    // via another route. Never give it a second writer or drop a lost receipt.
    const key = referenceKey({ owner: job.owner, item })
    for (const other of jobs.values()) {
      if (other === job || other.referenceOnly || referenceKey(other) !== key)
        continue
      if (other.submissionIssue === "uncertain")
        throw new Error("交卷结果待核对，请勿重复交卷")
      if (other.status === "submitted" || (bound(other) && other.status !== "cancelled"))
        throw new Error("这份试卷已在其他入口处理，请刷新作业")
    }
    if (job.item.examId !== examId)
      job.item = item
  }
  function cachedReference(job) {
    if (referenceAnswers(job)?.length)
      return job
    const key = referenceKey(job)
    return [
      ...jobs.values(),
    ].find(
      candidate => referenceKey(candidate) === key && referenceAnswers(candidate)?.length,
    )
  }
  const storage = createHomeworkPersistence({
    persist,
    persistDiscovery,
    now,
    onChange(failed) {
      if (closed)
        return
      onStorageError(failed)
      if (failed)
        notify("本机作业记录未保存，将自动重试")
    },
  })
  function save() {
    const rows = [
      ...jobs.values(),
    ]
    storage.jobs(rows)
    onJobsChanged(rows)
  }
  function update(job, status, message) {
    if (status !== "submitting")
      delete job.submitPreflight
    if (status !== "error") {
      delete job.modelRetryAt
      delete job.receiptCheckAt
      delete job.deploymentFailed
    }
    if (!["starting", "answering"].includes(status))
      delete job.activityStage
    if (status === "submitted") {
      if (session)
        session.lastScan = -Infinity
      delete job.submissionIssue
      delete job.officialAction
      delete job.officialHandoff
      delete job.retryAt
      delete job.retryStage
    }
    if (!["error", "platform"].includes(status))
      delete job.failureStage
    if (job.status !== status || job.message !== message)
      job.stageStartedAt = now()
    job.status = status
    job.message = message
    job.updatedAt = now()
    if (["cancelled", "submitted", "external"].includes(status) && pendingStarts.has(job)) {
      finishStartClaim(job.owner, job.item.id, pendingStarts.get(job).claim)
    }
    save()
    const stage = job.submitPreflight
      ? "preflight"
      : `${status}:${job.activityStage || ""}`
    if (lastStage.get(job) !== stage) {
      lastStage.set(job, stage)
      onProgress(job.owner)
    }
    if (getPlatform().profile?.id === job.owner) {
      onJobState(job)
      if (["ready", "error"].includes(status))
        notify(message)
    }
  }
  function retryFits(job, at) {
    if (job.retryStage !== "prepare")
      return true
    const end = job.deadline || job.item.deadline
    return !end || end - at > MODEL_RESERVE_MS || (end > at && !!cachedReference(job))
  }
  function checkRetryTime(job, at) {
    if (job.modelRetryAt > at)
      throw new Error("模型服务要求等待，请稍后重试")
    if (!retryFits(job, at))
      throw new Error("答题剩余时间不足，未重试生成")
  }
  function fail(job, error, stage) {
    if (job.paperChanged || ["cancelled", "submitted", "external"].includes(job.status) || jobs.get(keyOf(job)) !== job)
      return
    if (error.speechDeployment)
      job.deploymentFailed = true
    // Never replay an unconfirmed start. The official page and a fresh cover
    // are the only way back to an explicitly adopted, interactive paper.
    if (
      error.officialAction
      || (stage === "start" && !job.appStarted && (job.startRequestSent || error.startRefused))
    ) {
      job.officialAction = error.officialAction || "start"
      job.failureStage = job.interactive && !policy(job).generate
        ? "manual"
        : "start"
      job.stopAutomaticSubmit = true
      delete job.retryAt
      delete job.retryStage
      delete job.startConsent
      papers.delete(job)
      exams.delete(keyOf(job))
      session.officialStarts.add(job.item.id)
      // One read-only receipt check for a lost response, never another start.
      if (
        job.startRequestSent
        && !job.appStarted
        && job.officialAction === "start"
        && job.failureStage !== "manual"
      ) {
        job.receiptCheckAt = now() + 5000
      }
      const hint = job.startRequestSent
        ? "请在官方页面核对，若尚未开始，请手动点击「开始答题」，再返回破镜点击「托管答题」。"
        : officialExercise(false).message
      const message = error.officialAction
        ? error.message
        : `${hint} ${error.message}`
      update(job, "error", message)
      return
    }
    // A manual open is never permission to retry a timed start or generate answers.
    if (stage === "start" && job.interactive && !policy(job).generate) {
      delete job.retryAt
      delete job.retryStage
      job.failureStage = "manual"
      update(job, "error", error.message || "读取试卷失败，请核对作答状态")
      return
    }
    if (error.speechDeclined) {
      if (resumeEditor(job))
        return
      delete job.retryAt
      delete job.retryStage
      update(job, "cancelled", "已取消听力模型部署，作业处理已停止")
      return
    }
    const phase
      = stage === "prepare" && ["preparing", "answering"].includes(job.status)
        ? job.message
        : ""
    job.retryStage = stage
    job.failureStage = stage
    job.autoRetries = job.autoRetries || 0
    delete job.retryAt
    const current = now()
    const model = error.modelStatus
    const permanent = model >= 400 && model < 500 && ![408, 425, 429].includes(model)
    if (model && Number.isFinite(error.retryAfterMs))
      job.modelRetryAt = current + error.retryAfterMs
    else delete job.modelRetryAt
    if (
      job.autoRetries < 2
      && !permanent
      && !error.speechDeployment
      && ![401, 403, 10011].includes(Number(error.code))
      && !/账号|登录|认证|会话已失效|unauth|监考|身份验证|访问限制|配置|未开放|已截止|已结束|已交卷|不同作答|不支持|未读取到|剩余时间不足|任务已停止|自动.*关闭/i.test(
        error.message || "",
      )
    ) {
      const next
        = Number(error.code) === 429
          ? Math.max(current + 60000, Number(error.retryAt) || 0)
          : Math.max(current + [5000, 15000][job.autoRetries], job.modelRetryAt || 0)
      if (retryFits(job, next))
        job.retryAt = next
    }
    const reason = error.message || "处理失败"
    update(job, "error", phase
      ? `「${phase}」失败：${reason}`
      : reason)
  }
  function livePolicy(job) {
    return resolveHomeworkPolicy(
      { courseAIPolicies: getSettings()?.homeworkCoursePolicies || {} },
      job.owner,
      job.item.courseId,
    )
  }
  function policy(job) {
    return job.policySnapshot || livePolicy(job)
  }
  function submissionBlock(job) {
    const planned = policy(job)
    if (job.stopAutomaticSubmit || !planned.submit || !livePolicy(job).submit)
      return "自动交卷已关闭，已保存答案保留"
    if (planned.modelId && !getAI?.(planned.modelId)?.config)
      return "原模型已不可用，答案已保存，请手动交卷"
    return ""
  }
  function snapshotPolicy(policy) {
    const snapshot = structuredClone(policy)
    if (snapshot.generate && !snapshot.modelId)
      snapshot.modelId = getAI?.(null)?.config?.id || null
    return snapshot
  }
  const discovery = require("./homework-discovery.cjs").createHomeworkDiscovery({
    initial: initialDiscovery,
    now,
    persist: storage.discovery,
    resolvePolicy: (owner, courseId) =>
      livePolicy({
        owner,
        item: { courseId },
      }),
  })
  let session
  let scannedList = null
  const completionChecks = new Map()
  function syncSession() {
    if (closed)
      return
    const platform = getPlatform()
    const owner = platform.profile?.id
    const epoch = platform.epoch
    if (session?.platform === platform && session.owner === owner && session.epoch === epoch)
      return session
    if (session && owner)
      homework?.resetSession?.(platform)
    // Keep asynchronous work scoped to its login. Late finally handlers only
    // release their own slots, including when the same account signs back in.
    const previousSession = session
    session = {
      platform,
      owner,
      epoch,
      lastScan: -Infinity,
      observedLists: new WeakSet(),
      controller: new AbortController(),
      processing: new Map(),
      closingJobs: new Set(),
      reviewing: new Map(),
      officialStarts: new Set(),
      referenceRequests: new Map(),
      referenceWaiters: [],
      runningReferences: 0,
    }
    scannedList = null
    exams.clear()
    completionChecks.clear()
    const previous = []
    let changed = false
    for (const [key, job] of jobs) {
      if (jobPlatforms.has(job) || job.reviewPending) {
        jobs.set(key, inactiveJob(job))
        changed = true
      }
      if (owner && job.owner === owner) {
        previous.push(job.item)
        if (job.officialAction)
          session.officialStarts.add(job.item.id)
      }
    }
    discovery.begin(owner, previous)
    stopWork(previousSession)
    if (changed) {
      speech?.tick?.()
      save()
    }
    return session
  }
  function stopWork(current) {
    if (!current)
      return
    current.controller.abort()
    for (const release of current.referenceWaiters.splice(0)) release()
  }
  function bound(job) {
    const platform = getPlatform()
    return (
      !closed
      && platform.profile?.id === job.owner
      && jobPlatforms.get(job) === platform
      && platform.epoch === job.epoch
      && jobs.get(keyOf(job)) === job
    )
  }
  function allowed(job) {
    return (
      bound(job)
      && job.status !== "cancelled"
      && (job.manual || job.status === "checking" || policy(job).generate || policy(job).autoStart)
    )
  }
  function check(job) {
    if (!allowed(job))
      throw new Error("任务已停止")
    if (job.status === "submitted")
      throw new Error("平台已完成交卷")
    if (job.status === "external")
      throw new Error("已在其他端开始作答")
    if (
      job.automatic
      && job.generatedByPolicy
      && [
        "queued",
        "preparing",
        "answering",
        "saving",
      ].includes(job.status)
      && !livePolicy(job).generate
    ) {
      throw new Error("自动生成已关闭")
    }
  }
  const ended = job => job.item.expired || (job.deadline > 0 && job.deadline <= now())
  function status() {
    syncSession()
    const { reviewing } = session
    const owner = getPlatform().profile?.id
    return [
      ...jobs.values(),
    ]
      .filter(job => job.owner === owner)
      .map((job) => {
        const {
          item,
          results,
          status,
          message,
          end,
          deadline,
          submitAt,
          savedVerified,
          answered,
          updatedAt,
          appStarted,
          total,
          progress,
          listening,
          modified,
          targetCorrect,
          generatedAt,
          submissionIssue,
        } = job
        const key = keyOf(job)
        const paper = allowed(job) && papers.get(job)
        // An idle editor cannot accept another answer once its clock has expired.
        const expiredEditor
          = paper && job.interactive && status === "active" && !policy(job).generate && ended(job)
        return {
          id: item.id,
          title: item.title,
          course: item.courseName,
          courseId: item.courseId,
          activityType: item.type,
          examId: String(item.examId || item.resourceId || exams.get(key)?.examId || ""),
          listening: listening ?? isListening(item),
          status: expiredEditor ? "cancelled" : status,
          message: expiredEditor ? "作答已截止" : message,
          officialAction: job.officialAction,
          officialHandoff: job.officialHandoff,
          activityStage: job.activityStage,
          stageStartedAt: job.stageStartedAt,
          progress,
          end: end ?? deadline,
          deadline,
          submitAt,
          appStarted: !!appStarted,
          startKind: job.startKind,
          startRequestSent: job.startRequestSent,
          startUnconfirmed:
            !!job.startRequestSent && !appStarted && ["error", "platform"].includes(status),
          interactive: !!job.interactive && !!paper && !expiredEditor && status !== "platform",
          paperRevision: paper?.revision,
          savedDraftRevision: paper?.savedDraftRevision,
          adoptedAnswerCount: paper?.adoptedAnswerCount,
          overwriteAnswers: paper?.overwriteAnswers === true,
          canResume:
            !!appStarted
            && !paper
            && !job.retryStage
            && [
              "cancelled",
              "active",
              "ready",
              "saved",
              "error",
            ].includes(status),
          modelName: modelNames.get(job),
          total,
          answered: answered || results?.length || 0,
          generatedAt,
          targetCorrect,
          modifiedCount: modified?.length || 0,
          savedAt: job.savedAt,
          savedVerified: !!savedVerified,
          submissionIssue,
          failureStage: job.failureStage || (status === "error"
            ? job.retryStage
            : undefined),
          canRetry:
            status === "error"
            && !!job.retryStage
            && retryFits(job, Math.max(now(), job.modelRetryAt || 0)),
          retryAt: job.retryAt,
          receiptCheckAt: job.receiptCheckAt,
          modelRetryAt: job.modelRetryAt,
          autoRetries: job.autoRetries || 0,
          hasAnswers: !!referenceAnswers(job)?.length,
          referenceOnly: !!job.referenceOnly,
          reviewPending: reviewing.has(key),
          reviewProgress: reviewing.get(key),
          reviewError: job.reviewError,
          comparisonRevision: job.comparisonRevision,
          updatedAt,
        }
      })
  }
  function answers(id) {
    const owner = getPlatform().profile?.id
    if (!owner)
      throw new Error("请先登录")
    const job = jobs.get(`${owner}:${id}`)
    const reference = referenceAnswers(job)
    if (!reference?.length)
      throw new Error("尚未生成解析")
    const comparison = new Map(job.comparison || [])
    const saved = new Map(job.results?.map(entry => [
      String(entry.problem_id),
      entry.result,
    ]))
    return {
      id: job.item.id,
      title: job.item.title,
      paperFingerprint: job.referenceFingerprint,
      answers: reference.map((entry, index) => {
        const id = String(entry.problem_id)
        const question = job.questions?.find(q => q.id === id)
        const raw = comparison.get(id)
        const user = comparisonAnswer(raw, question)
        const answer = comparisonAnswer(entry.result, question)
        const result = hasAnswer(user)
          ? {
              yourAnswer: answerText(user, question),
              match: sameAnswer(user, answer),
            }
          : {}
        const adjusted = comparisonAnswer(saved.get(id), question)
        if (job.modified?.includes(id) && hasAnswer(adjusted) && !sameAnswer(adjusted, answer)) {
          result.adjusted = true
          result.adjustedAnswer = answerText(adjusted, question)
        }
        return {
          id,
          number: index + 1,
          body: require("./platform.cjs").cleanText(question?.body || `题目 ${index + 1}`),
          answer: answerText(answer, question),
          referenceValues: responseValues(question, entry.result),
          explanation: String(entry.explanation || "").replace(/\n已按预计正确率改动答案。$/, ""),
          ...result,
        }
      }),
    }
  }
  function bindPaper(
    job,
    questions,
    saved = new Map(),
    { adoptedAnswerCount, overwriteAnswers = false } = {},
  ) {
    if (!questions?.length || new Set(questions.map(q => String(q.id))).size !== questions.length)
      throw new Error("试卷题号不完整，无法作答")
    const paper = {
      questions,
      fingerprint: paperFingerprint(questions),
      saved: structuredClone(saved),
      revision: require("node:crypto").randomUUID(),
      adoptedAnswerCount,
      overwriteAnswers,
    }
    // Historical results stay readable, but a newly opened attempt must not
    // inherit an explanation whose content is different or cannot be verified.
    if (job.originalResults && job.referenceFingerprint !== paper.fingerprint) {
      delete job.originalResults
      delete job.referenceFingerprint
      delete job.questions
      delete job.generatedAt
      delete job.comparison
    }
    papers.set(job, paper)
    job.total = questions.length
    return paper
  }
  function confirmPaperUnchanged(job, questions) {
    const original = papers.get(job)
    if (original && questions?.length && original.fingerprint === paperFingerprint(questions))
      return true
    // A paper can reuse the same IDs after the teacher edits the text or choices.
    // Retain the earlier work locally, but detach it from the updated paper.
    job.paperChanged = true
    job.stopAutomaticSubmit = true
    job.savedVerified = false
    delete job.retryAt
    delete job.retryStage
    delete job.submitAt
    papers.delete(job)
    exams.delete(keyOf(job))
    update(job, "error", "试卷内容已变化，已停止处理，请重新接管并核对题目")
    return false
  }
  // Share the client's fresh cover and time check. Read the questions in
  // between so a slow paper download cannot extend the reported time left.
  async function paperCheckForWrite(job, exam, { reconnect = false } = {}) {
    function verify(latest) {
      if ((latest.submitted || job.status === "submitted") && bound(job)) {
        confirmCompleted(job)
        throw new Error(job.message)
      }
      exam.beforeWrite(latest)
      if (latest.unavailable || !latest.questions?.length)
        throw new Error("暂时无法核对试卷，未交卷")
      if (!confirmPaperUnchanged(job, latest.questions))
        throw new Error(job.message)
    }
    // Reconnecting also needs to initialize the client's answer keys.
    if (reconnect || typeof exam.readQuestions !== "function") {
      verify(await exam.prepare(reconnect
        ? undefined
        : { readOnly: true }))
      return
    }
    return async (cover) => {
      const status = coverStatus(cover)
      if (status >= 2)
        return verify({ submitted: true })
      if (status !== 1)
        throw new Error("试卷不在作答状态，未交卷")
      exam.beforeWrite({ cover })
      verify({ questions: await exam.readQuestions() })
    }
  }
  function responses(id) {
    const job = jobs.get(`${getPlatform().profile?.id}:${id}`)
    if (!job || job.paperChanged)
      return []
    const paper = papers.get(job)
    const saved
      = job.savedVerified && job.results?.length
        ? new Map(job.results.map(r => [
            String(r.problem_id),
            r.result,
          ]))
        : paper?.saved || new Map(job.comparison || [])
    return responseList(paper?.questions || job.questions, saved, job.results, {
      overwrite: paper?.overwriteAnswers === true && !job.savedVerified,
    })
  }
  function confirmCompleted(job) {
    if (!job || jobs.get(keyOf(job)) !== job || job.status === "submitted")
      return
    delete job.submitAt
    job.stopAutomaticSubmit = true
    update(job, "submitted", "平台已完成交卷")
  }
  // Positive evidence from the current account can settle an earlier lost
  // receipt. This only records completion, it never reopens an old attempt.
  function applyProgress(job, progress) {
    if (!progress)
      return false
    if (progress >= 2) {
      if (job.submissionIssue === "uncertain" || job.status === "submitting" || job.officialAction
        || (!job.automatic && bound(job))) {
        confirmCompleted(job)
        return true
      }
    }
    else if (manualStarts.has(job) && bound(job) && !job.startRequestSent && !job.appStarted
      && (job.status === "checking" || job.status === "starting" || job.retryStage === "start")) {
      delete job.startConsent
      delete job.retryAt
      delete job.retryStage
      update(job, "external", "已在其他端开始作答，可返回作业详情接管")
      return true
    }
    return false
  }
  // A later read can revoke an automatic start even after its delay elapsed.
  // Detach the old object so an in-flight model, save or retry cannot re-arm it.
  function retireAutomatic(job, completed) {
    if (!job?.automatic || !bound(job) || job.referenceOnly
      || ["submitted", "cancelled", "external"].includes(job.status)) {
      return
    }
    const key = keyOf(job)
    const pending = pendingStarts.get(job)
    if (pending && !job.startRequestSent && !job.appStarted) {
      restoreBeforeStart(job, pending.prior)
      speech?.tick?.()
      return
    }
    if (job.status === "submitting") {
      // This may be the receipt of our own submission. Keep its identity
      // until the caller returns, and block an outstanding preflight.
      if (completed)
        confirmCompleted(job)
      else
        job.stopAutomaticSubmit = true
      return
    }
    const stopped = inactiveJob(job)
    jobs.set(key, stopped)
    exams.delete(key)
    if (completed)
      confirmCompleted(stopped)
    else
      update(stopped, stopped.savedVerified ? "saved" : "cancelled", "作业在登录前已发布，已停止自动处理")
    speech?.tick?.()
  }
  function inspectDetail(owner, item, activity, data) {
    const evidence = {
      ...item,
      examId: (item.type === 5 && activity?.examId) || item.examId,
      publishedAt: earliest(item.publishedAt, timestamp(data?.publish_time), timestamp(data?.start_time)),
    }
    const previous = discovery.existing(owner, evidence)
    const progress = Math.max(reportedProgress(item), reportedProgress(data, item.type === 5))
    if (!previous && !progress)
      return
    const completed = progress >= 2
    discovery.consume(owner, evidence, { existing: previous || completed })
    for (const job of jobs.values()) {
      if (job.owner !== owner || job.referenceOnly || !sameHomework(job.item, evidence))
        continue
      if (!applyProgress(job, progress) && (previous || completed))
        retireAutomatic(job, completed)
    }
  }
  function confirmOfficialStart(job) {
    if (!job?.officialAction || jobs.get(keyOf(job)) !== job)
      return
    delete job.officialAction
    delete job.startRequestSent
    job.officialHandoff = true
    update(job, "external", "已在官方页面开始，请点击「托管答题」")
  }
  async function checkReceipt(job) {
    delete job.receiptCheckAt
    try {
      const current = coverStatus(await makeClient(getPlatform(), job.item).cover())
      if (!bound(job) || !job.officialAction)
        return
      if (current >= 2)
        confirmCompleted(job)
      else if (current === 1)
        confirmOfficialStart(job)
    }
    catch {} // Keep the original failure and manual instructions if still uncertain.
  }
  async function preview(item, { refresh = false } = {}) {
    const currentSession = syncSession()
    item = canonicalItem(item)
    const platform = getPlatform()
    const owner = platform.profile?.id
    const epoch = platform.epoch
    if (!owner || !item)
      throw new Error("请重新选择作业")
    const checkOwner = () => {
      if (
        closed
        || currentSession !== syncSession()
        || getPlatform() !== platform
        || platform.profile?.id !== owner
        || platform.epoch !== epoch
      ) {
        throw new Error("账号已切换，已停止读取题目")
      }
    }
    const blank = (status, message) => ({
      status,
      message,
      questionCount: item.questionCount,
      questions: [],
    })
    inspectDetail(owner, item)
    if (item.locked || item.canOpen === false || item.publishedAt > now())
      return blank("pending", "作业尚未开放")
    const key = `${owner}:${item.id}`
    const job = jobs.get(key)
    const sameAccount = job?.epoch === epoch && jobPlatforms.get(job) === platform
    const paper = sameAccount && papers.get(job)
    const previous = sameAccount && exams.get(key)
    const finished = item.completed || item.status === "submitted" || job?.status === "submitted"
    // Reuse only papers already opened on this account. No fresh exam login in a preview.
    const cached = paper?.questions || previous?.questions || (finished && !job?.paperChanged && job?.questions)
    const recheck = !finished && (!!job?.officialAction || refresh)
    if (!recheck && cached?.length && (finished || job.appStarted)) {
      return {
        ...previewQuestions(cached, finished ? "submitted" : "in-progress"),
        responses: responses(item.id),
        paperFingerprint: paper?.fingerprint,
        paperRevision: paper?.revision,
      }
    }
    if (finished)
      return blank("submitted", "作业已完成")
    if (item.expired || (item.deadline > 0 && item.deadline <= now()))
      return blank("pending", "作业已截止")
    const activity
      = !recheck && previous && !previous.authBlocked
        ? previous
        : makeClient(platform, item)
    if (activity !== previous) {
      activity.onStartEvidence = (data) => {
        checkOwner()
        inspectDetail(owner, item, activity, data)
      }
    }
    let cover
    try {
      cover = await activity.cover()
    }
    catch (error) {
      checkOwner()
      if (error.officialAction !== "only")
        throw error
      return {
        ...blank(item.status === "in-progress"
          ? "in-progress"
          : "pending", error.message),
        officialAction: "only",
      }
    }
    checkOwner()
    const current = coverStatus(cover)
    inspectDetail(owner, item, activity, current >= 2
      ? { completed: true }
      : cover)
    const status = current >= 2
      ? "submitted"
      : current === 1
        ? "in-progress"
        : "pending"
    const count = Number(cover.problem_count) || item.questionCount
    if (current >= 2) {
      // A user opening details can resolve an old receipt. Background polls cannot.
      if (!sameAccount || recheck)
        confirmCompleted(job)
      return {
        ...blank(status, "作业已交卷"),
        questionCount: count,
      }
    }
    if (cover.officialAction)
      currentSession.officialStarts.add(item.id)
    if (cover.officialAction || (current === 0 && currentSession.officialStarts.has(item.id))) {
      const gate = cover.officialAction
        ? cover
        : job?.officialAction === "start"
          ? job
          : officialExercise(false)
      if (
        job?.officialAction
        && job.officialAction !== gate.officialAction
        && jobs.get(key) === job
      ) {
        job.officialAction = gate.officialAction
        update(job, "error", gate.message)
      }
      return {
        ...blank(status, gate.message),
        officialAction: gate.officialAction,
        questionCount: count,
      }
    }
    if (current === 1)
      confirmOfficialStart(job)
    if (recheck && cached?.length && job?.appStarted && (current === 1 || item.type === 6)) {
      return {
        ...previewQuestions(cached, "in-progress"),
        responses: responses(item.id),
        paperFingerprint: paper?.fingerprint,
        paperRevision: paper?.revision,
      }
    }
    if (current === 0 && item.type !== 6) {
      return {
        ...blank(status, "开始作答后可查看题目"),
        questionCount: count,
      }
    }
    let available
    try {
      available = await activity.prepare({ readOnly: true })
    }
    catch (error) {
      checkOwner()
      if (error.officialAction !== "only")
        throw error
      return {
        ...blank(status, error.message),
        officialAction: "only",
        questionCount: count,
      }
    }
    checkOwner()
    if (available.submitted) {
      inspectDetail(owner, item, activity, { completed: true })
      if (!sameAccount || recheck)
        confirmCompleted(job)
      return blank("submitted", "作业已交卷")
    }
    if (available.unavailable) {
      return {
        ...blank(status, "请在已开始作答的设备查看题目"),
        questionCount: count,
      }
    }
    const preview = previewQuestions(available.questions, status)
    preview.paperFingerprint = paperFingerprint(available.questions, preview.questions)
    if (current === 1 && activity.savedAnswers) {
      const saved = await activity.savedAnswers()
      checkOwner()
      preview.responses = responseList(available.questions, saved)
    }
    return preview
  }
  function manualModel(owner, item) {
    const selected = resolvePolicy(
      { courseAIPolicies: getSettings()?.homeworkCoursePolicies || {} },
      owner,
      item.courseId,
    ).modelId
    const ai = getAI(selected)
    return {
      modelId: selected || ai?.config?.id || null,
      model: ai?.config?.model || "",
      configured: !!ai?.config,
    }
  }
  function finishStartClaim(owner, id, claim) {
    const job = jobs.get(`${owner}:${id}`)
    if (pendingStarts.get(job)?.claim === claim) {
      // The same discovery still owns a retry until the first start is sent.
      // Later scans and policy changes must be able to invalidate it.
      if (
        job.status === "error"
        && job.retryStage === "start"
        && !job.startRequestSent
        && !job.appStarted
        && Number.isFinite(job.retryAt)
      ) {
        return
      }
      pendingStarts.delete(job)
    }
    claim.finish()
  }
  function restoreBeforeStart(job, prior) {
    const key = keyOf(job)
    if (prior)
      jobs.set(key, prior)
    else jobs.delete(key)
    exams.delete(key)
    save()
  }
  function discardStart(job, prior) {
    restoreBeforeStart(job, prior)
    throw new Error("自动开始条件已变化，未开始答题")
  }
  async function startCover(job, activity) {
    // The list may omit the publication date or the underlying exam ID. Inspect
    // every subsequent read, including the last status check inside start().
    let inspected
    if (!job.automatic)
      manualStarts.add(job)
    activity.onStartEvidence = (data, source) => {
      if (!job.automatic && source === "detail" && bound(job))
        applyProgress(job, reportedProgress(data, job.item.type === 5))
      if (job.startRequestSent || job.appStarted) {
        if (job.automatic && bound(job)) {
          inspectDetail(job.owner, job.item, activity, data)
          check(job)
        }
        return
      }
      check(job)
      constrainTime(job, { cover: data })
      inspected = data
      const examId = job.item.type === 5 && activity.examId
      if (!job.automatic) {
        linkExam(job, activity)
        if (examId)
          discovery.consume(job.owner, { ...job.item, examId })
        return
      }
      const dates = [data?.publish_time, data?.start_time].map(timestamp).filter(date => date > 0)
      const pending = pendingStarts.get(job)
      if ((source === "detail" || Number(data?.result?.status) === 0) && reportedProgress(data)) {
        discovery.consume(job.owner, examId
          ? { ...job.item, examId }
          : job.item)
        discardStart(job, pending?.prior)
      }
      if (pending) {
        pending.claim.inspect({ examId, dates })
      }
      else {
        const item = {
          ...job.item,
          examId: examId || job.item.examId,
          publishedAt: dates.length
            ? Math.min(...dates)
            : job.item.publishedAt,
        }
        if (discovery.existing(job.owner, item) || dates.some(date => date > now()))
          discardStart(job)
      }
      checkStart(job)
      linkExam(job, activity)
    }
    const cover = await activity.cover()
    if (cover !== inspected)
      activity.onStartEvidence(cover)
    if (job.item.type === 6 && coverStatus(cover) < 2) {
      const gate = cover.officialAction
        ? cover
        : coverStatus(cover) === 0 && session.officialStarts.has(job.item.id)
          ? officialExercise(false)
          : null
      if (gate)
        throw Object.assign(new Error(gate.message), { officialAction: gate.officialAction })
    }
    return cover
  }
  function checkStart(job) {
    check(job)
    const current = job.automatic
      ? livePolicy(job)
      : policy(job)
    const pending = pendingStarts.get(job)
    if (pending && !job.startRequestSent && !job.appStarted) {
      const { claim, prior } = pending
      if (!claim.valid || !current.autoStart || !scannedList || pendingList(job) || !claim.due(current)) {
        // No start has been sent. Return to discovery without retaining a stale
        // job, scheduling a retry, or discarding a previous read-only reference.
        claim.deferred = claim.valid && current.autoStart
        discardStart(job, prior)
      }
      job.policySnapshot = snapshotPolicy(current)
    }
    const snapshot = policy(job)
    const modelRequired = job.automatic || (snapshot.generate && !cachedReference(job))
    if (modelRequired && !getAI?.(snapshot.modelId)?.config)
      throw new Error("请先配置 AI 连接，试卷尚未开始")
    if (job.automatic && (!current.autoStart || !snapshot.autoStart))
      throw new Error("自动开始已关闭，未开始答题")
    if (job.automatic && snapshot.generate && !current.generate)
      throw new Error("自动生成已关闭，未开始答题")
    if (job.automatic && !snapshot.generate)
      throw new Error("请先配置自动生成模型，未开始答题")
    if (job.item.locked || job.item.canOpen === false || job.item.publishedAt > now())
      throw new Error("作业未开放，未开始答题")
    if (
      job.item.expired
      || (job.item.deadline > 0 && job.item.deadline <= now())
      || (job.deadline > 0 && job.deadline <= now())
    ) {
      if (job.automatic && !job.startRequestSent && !job.appStarted) {
        discovery.consume(job.owner, job.item)
        discardStart(job, pending?.prior)
      }
      throw new Error("作业已截止，未开始答题")
    }
  }
  function selectManual(item) {
    syncSession()
    item = canonicalItem(item)
    const p = getPlatform()
    const owner = p.profile?.id
    if (!owner || closed || !item?.id)
      throw new Error("请重新选择作业")
    if (
      item.locked
      || item.canOpen === false
      || item.publishedAt > now()
      || item.expired
      || (item.deadline > 0 && item.deadline <= now())
      || item.completed
      || item.status === "submitted"
    ) {
      throw new Error("当前作业暂不可开始")
    }
    const job = jobs.get(`${owner}:${item.id}`)
    if (job?.officialAction) {
      delete job.receiptCheckAt
      discovery.consume(owner, item)
      return
    }
    if (job?.appStarted || (job?.startRequestSent && job.status !== "external"))
      throw new Error("已发送开始请求，请先核对作答状态")
    // Reserve the manual choice before looking up the official activity. A delayed
    // scan, a queued retry or a pending deployment must not race the page opening.
    discovery.consume(owner, item)
    if (
      job
      && !job.referenceOnly
      && [
        "checking",
        "starting",
        "queued",
        "error",
      ].includes(job.status)
    ) {
      delete job.startConsent
      delete job.retryAt
      delete job.retryStage
      update(job, "cancelled", "已选择手动答题")
      speech?.tick?.()
    }
  }
  // Interactive sessions are opt-in, account-bound, and never enroll in scheduled submission.
  async function readForEditing(job, exam) {
    const paper = await exam.prepare()
    check(job)
    if (paper.submitted) {
      update(job, "submitted", "平台显示已交卷")
      return
    }
    constrainTime(job, paper)
    writeGuard(job)
    if (typeof exam.savedAnswers !== "function")
      throw new TypeError("无法回读已填答案，请在雨课堂核对")
    const saved = await exam.savedAnswers()
    writeGuard(job)
    const adoptedAnswerCount
      = job.startKind === "adopted"
        ? paper.questions.filter(question => hasAnswer(saved.get(String(question.id)))).length
        : undefined
    bindPaper(job, paper.questions, saved, { adoptedAnswerCount })
    compare(job, saved)
    job.answered = saved.size
    job.appStarted = true
    job.mode = "interactive"
    exams.set(keyOf(job), exam)
    update(job, "active", "手动作答中")
  }
  function paperOperation(item) {
    syncSession()
    const { processing, reviewing, closingJobs } = session
    const platform = getPlatform()
    const owner = platform.profile?.id
    if (!owner || closed || !item?.id || ![5, 6, 9].includes(item.type))
      throw new Error("请重新选择作业")
    const key = `${owner}:${item.id}`
    const job = jobs.get(key)
    if (
      item.completed
      || item.locked
      || item.expired
      || item.canOpen === false
      || item.publishedAt > now()
      || (item.deadline > 0 && item.deadline <= now())
      || item.status === "submitted"
      || job?.status === "submitted"
    ) {
      throw new Error("作业未开放或已结束")
    }
    if (
      processing.has(key)
      || reviewing.has(key)
      || closingJobs.has(key)
      || [
        "checking",
        "starting",
        "preparing",
        "answering",
        "saving",
        "submitting",
        "queued",
      ].includes(
        job?.status,
      )
    ) {
      throw new Error("这份作业正在处理")
    }
    if (job?.submissionIssue === "uncertain")
      throw new Error("交卷结果待核对，请勿重复交卷")
    if (job && (String(job.item.courseId) !== String(item.courseId) || job.item.type !== item.type
      || !sameHomework(job.item, item))) {
      throw new Error("作业信息已变化，请重新打开")
    }
    return { platform, owner, key, job }
  }
  const jobInfo = id => status().find(x => x.id === id)
  async function adopt(item, { overwrite = false, revision } = {}) {
    item = canonicalItem(item)
    const { platform, owner, key, job: old } = paperOperation(item)
    const paper = old?.interactive && allowed(old) && papers.get(old)
    if (overwrite === true) {
      if (
        !paper
        || revision !== paper.revision
        || !paper.adoptedAnswerCount
        || old.savedVerified
        || !["active", "ready", "error"].includes(old.status)
      ) {
        throw new Error("试卷已变化，请重新接管并确认覆盖")
      }
      writeGuard(old)
      if (!paper.overwriteAnswers) {
        paper.overwriteAnswers = true
        paper.revision = require("node:crypto").randomUUID()
      }
      return jobInfo(item.id)
    }
    if (paper)
      return jobInfo(item.id)
    if (old?.status === "waiting" || (old?.appStarted && allowed(old) && papers.has(old)))
      throw new Error("本机已在处理这份作业")
    const job = {
      ...referenceState(old),
      owner,
      epoch: platform.epoch,
      item,
      manual: true,
      interactive: true,
      officialHandoff: old?.officialHandoff || !!old?.officialAction,
      policySnapshot: { autoStart: false, generate: false, submit: false },
      stopAutomaticSubmit: true,
      status: "checking",
      updatedAt: now(),
      appStarted: false,
    }
    discovery.consume(owner, item)
    jobs.set(key, job)
    jobPlatforms.set(job, platform)
    update(job, "checking", "正在核对作答状态")
    try {
      const exam = makeClient(platform, item)
      exam.onStartEvidence = (data, source) => {
        if (source === "detail" && bound(job))
          applyProgress(job, reportedProgress(data, job.item.type === 5))
      }
      const cover = await exam.cover()
      check(job)
      linkExam(job, exam)
      discovery.consume(owner, job.item)
      const current = coverStatus(cover)
      if (current >= 2) {
        update(job, "submitted", "平台显示已交卷")
        return jobInfo(item.id)
      }
      if (cover.officialAction)
        throw new Error(cover.message)
      if (current !== 1)
        throw new Error("平台尚未开始作答，无法接管")
      constrainTime(job, { cover })
      writeGuard(job)
      job.listening = isListening(item) || isListeningCover(cover)
      job.startKind = "adopted"
      await readForEditing(job, exam)
      return jobInfo(item.id)
    }
    catch (error) {
      if (bound(job) && job.status === "submitted")
        return jobInfo(item.id)
      // A failed resume must never become a retryable start.
      if (!closed && jobs.get(key) === job && job.status === "checking") {
        if (old)
          jobs.set(key, old)
        else jobs.delete(key)
        save()
      }
      throw error
    }
  }
  async function generate(item, { revision } = {}) {
    item = canonicalItem(item)
    const { job, owner } = paperOperation(item)
    if (
      revision !== undefined
      && (!revision || !job?.interactive || !allowed(job) || papers.get(job)?.revision !== revision)
    ) {
      throw new Error("作业已变化，请重新核对并托管")
    }
    if (
      !job
      || job.referenceOnly
      || (!job.appStarted && ["cancelled", "error"].includes(job.status))
    ) {
      if (item.status === "in-progress")
        throw new Error("请先接管答题")
      return requestStart(item, { useAI: true, interactive: true })
    }
    if (
      !job.interactive
      || !allowed(job)
      || !papers.has(job)
      || !["active", "ready", "error"].includes(job.status)
    ) {
      throw new Error("请先接管答题")
    }
    if (job.savedVerified || job.submissionIssue)
      throw new Error("请先核对已保存的答案")
    if (job.status === "ready" && job.results?.length)
      return jobInfo(item.id)
    if (job.status === "error")
      checkRetryTime(job, now())
    const selected = manualModel(owner, item)
    if (!selected.configured && !cachedReference(job))
      throw new Error("请先配置 API 连接")
    writeGuard(job)
    job.policySnapshot = {
      ...job.policySnapshot,
      modelId: selected.modelId,
      generate: true,
      submit: false,
      autoStart: false,
    }
    delete job.retryAt
    delete job.retryStage
    update(job, "queued", "准备生成答案")
    return jobInfo(item.id)
  }
  async function turnIn(item, entries, revision) {
    item = canonicalItem(item)
    const { key, job } = paperOperation(item)
    const { closingJobs } = session
    if (![5, 9].includes(item.type))
      throw new Error("这份练习需要在雨课堂提交")
    const paper = job && papers.get(job)
    const exam = exams.get(key)
    if (!paper || !exam || !allowed(job) || !job.appStarted || revision !== paper.revision)
      throw new Error("试卷已变化，请重新打开详情")
    const manual = job.interactive && ["active", "ready", "error"].includes(job.status)
    const verified = job.savedVerified && ["saved", "waiting"].includes(job.status)
    if (!manual && !verified)
      throw new Error("当前试卷暂不可提交")
    writeGuard(job)
    const locked = verified
      ? new Map(job.results.map(r => [
          String(r.problem_id),
          r.result,
        ]))
      : paper.saved
    const selected = buildResults(paper.questions, entries, locked, now(), {
      overwrite: !verified && paper.overwriteAnswers,
    })
    const results = verified ? job.results : selected
    closingJobs.add(key)
    job.stopAutomaticSubmit = true
    delete job.submitAt
    delete job.retryAt
    delete job.retryStage
    let sending = false
    try {
      const guard = (evidence) => {
        writeGuard(job, evidence)
        if (!closingJobs.has(key) || papers.get(job) !== paper)
          throw new Error("答题状态已变化")
      }
      exam.beforeWrite = guard
      exam.beforeSubmit = guard
      const markSent = () => {
        sending = true
      }
      if (verified) {
        prepareSubmission(job, exam, markSent)
      }
      else {
        // Reopening the editor during this read must not allow another edit
        // to the revision whose answers are about to be saved.
        update(job, "saving", "正在核对试卷并保存答案")
      }
      if (!verified) {
        await writeAnswers(job, exam, results)
        guard()
        const verifiedAnswers = new Map(results.map(r => [
          String(r.problem_id),
          r.result,
        ]))
        if (job.modified?.length) {
          const draft = new Map(job.results?.map(r => [
            String(r.problem_id),
            r.result,
          ]))
          job.modified = job.modified.filter(
            id => draft.has(id) && sameAnswer(draft.get(id), verifiedAnswers.get(id)),
          )
          if (!job.modified.length)
            delete job.appliedRate
        }
        job.results = results
        job.savedVerified = true
        // A closed editor still holds the revision that supplied the answers.
        paper.savedDraftRevision = revision
        paper.revision = require("node:crypto").randomUUID()
        job.savedAt = now()
        job.answered = results.length
        if (paper.adoptedAnswerCount === undefined)
          paper.saved = verifiedAnswers
        compare(job, verifiedAnswers)
        prepareSubmission(job, exam, markSent)
      }
      guard()
      const receipt = await afterPendingList(job, async () => {
        guard()
        const checkPaper = await paperCheckForWrite(job, exam)
        storage.requireSaved()
        return exam.submitSaved(results, { checkPaper })
      })
      check(job)
      if (receipt?.confirmed !== true)
        throw new Error("未确认交卷")
      update(job, "submitted", "已交卷")
      return jobInfo(item.id)
    }
    catch (error) {
      if (bound(job) && job.status === "submitted")
        return jobInfo(item.id)
      if (error.paperReplaced)
        throw error
      if (jobs.get(key) !== job && jobs.get(key)?.paperChanged)
        throw new Error(jobs.get(key).message)
      if (sending || job.status === "submitting") {
        failSubmission(job, error, sending)
        throw new Error(job.message || error.message)
      }
      else if (!closed && jobs.get(key) === job && job.status === "saving") {
        job.failureStage = "manual"
        update(
          job,
          "error",
          allowed(job)
            ? error.message || "保存失败，未交卷"
            : "登录状态已变化，请重新接管并核对已保存答案",
        )
      }
      throw new Error(error.message)
    }
    finally {
      closingJobs.delete(key)
    }
  }
  async function requestStart(
    item,
    { automatic = false, policySnapshot, useAI, interactive = false, claim } = {},
  ) {
    syncSession()
    const p = getPlatform()
    const owner = p.profile?.id
    if (!owner)
      throw new Error("请先登录")
    if (![5, 6, 9].includes(item.type))
      throw new Error("暂不支持该作业类型")
    if (item.locked || item.expired)
      throw new Error("试卷未开放或已截止")
    item = canonicalItem(item)
    const key = `${owner}:${item.id}`
    let old = jobs.get(key)
    if (automatic && discovery.existing(owner, item))
      return jobInfo(item.id)
    if (session.reviewing.has(key))
      throw new Error("这份作业正在生成解析")
    const manual = interactive && useAI === false
    if (manual && old?.automatic && !old.startRequestSent && !old.appStarted && pendingStarts.has(old)) {
      // A manual click won the race with a pending cover read or model download.
      // Retire its claim before creating the interactive job under the same ID.
      discovery.consume(owner, item)
      retireAutomatic(old, false)
      old = jobs.get(key)
    }
    if (old?.officialAction || (manual && old?.appStarted)) {
      if (manual && old.receiptCheckAt && bound(old))
        await checkReceipt(old)
      return jobInfo(item.id)
    }
    if (old?.status === "error" && !old.retryStage && old.startRequestSent && !old.appStarted)
      return jobInfo(item.id)
    const manualChange
      = manual && old?.interactive && old.retryStage === "start" && !old.startRequestSent
    if (old?.status === "error" && old.retryStage && !manualChange) {
      if (interactive && !old.interactive)
        throw new Error("请先核对上次任务状态")
      if (
        !old.appStarted
        && (item.status === "in-progress" || item.completed || item.status === "submitted")
      ) {
        delete old.retryAt
        delete old.retryStage
        const finished = item.completed || item.status === "submitted"
        update(
          old,
          finished ? "submitted" : "external",
          finished ? "平台显示已交卷" : "已开始手动作答",
        )
        return status().find(x => x.id === item.id)
      }
      await retry(item.id)
      return jobInfo(item.id)
    }
    if (old && !old.referenceOnly && !["cancelled", "error", "external"].includes(old.status))
      return status().find(x => x.id === item.id)
    let snapshot = policySnapshot || policy({ owner, item })
    if (!automatic && useAI === false) {
      snapshot = {
        ...snapshot,
        generate: false,
        submit: false,
        modelId: null,
      }
    }
    if (useAI && !automatic) {
      const selected = manualModel(owner, item)
      if (!selected.configured && !cachedReference(old || { owner, item }))
        throw new Error("请先配置 AI 连接，试卷尚未开始")
      // Choosing a one-off model must not activate a percentage from a disabled policy.
      snapshot = {
        ...snapshot,
        modelId: selected.modelId,
        generate: true,
        targetRate: snapshot.generate ? snapshot.targetRate : 100,
      }
    }
    if (interactive && !automatic) {
      snapshot = {
        ...snapshot,
        autoStart: false,
        submit: false,
        submitMode: "off",
      }
    }
    if (!automatic)
      discovery.consume(owner, item)
    const job = {
      ...referenceState(old),
      owner,
      epoch: p.epoch,
      item,
      manual: !automatic,
      automatic,
      interactive: interactive && !automatic,
      policySnapshot: snapshotPolicy(snapshot),
      status: "checking",
      message: "正在检查考试状态",
      updatedAt: now(),
      appStarted: false,
    }
    jobs.set(key, job)
    jobPlatforms.set(job, p)
    save()
    if (claim)
      pendingStarts.set(job, { claim, prior: old })
    let activity
    try {
      if (item.completed || item.status === "submitted") {
        update(job, "submitted", "平台显示已交卷")
      }
      else if (item.status === "in-progress" || old?.status === "external") {
        update(job, "external", "已开始手动作答")
      }
      else {
        if (automatic)
          checkStart(job)
        const exam = (activity = makeClient(p, item))
        const cover = await startCover(job, exam)
        check(job)
        const current = coverStatus(cover)
        if (current >= 2) {
          update(job, "submitted", "平台显示已交卷")
        }
        else if (current === 1) {
          update(job, "external", "已在手机或网页开始")
        }
        else {
          job.listening = isListening(item) || isListeningCover(cover)
          if (Number(cover.problem_count) > 0)
            job.total = Number(cover.problem_count)
          exams.set(key, exam)
          await startJob(job)
        }
      }
    }
    catch (error) {
      job.startRequestSent = !!activity?.startRequested
      fail(
        job,
        error.officialAction
          ? error
          : Object.assign(
              new Error(
                (activity?.startRequested ? "已发送开始请求，结果待核对；" : "尚未发送开始请求；")
                + (activity?.phase
                  ? `${activity.phase}：`
                  : "")
                + error.message,
              ),
              { code: error.code, retryAt: error.retryAt },
            ),
        "start",
      )
    }
    if (getPlatform() !== p || p.profile?.id !== owner || p.epoch !== job.epoch)
      return
    return status().find(x => x.id === item.id)
  }
  async function startJob(job) {
    checkStart(job)
    job.manual = true
    job.startConsent = true
    update(job, "starting", job.item.type === 6
      ? "正在读取作业题目"
      : "正在打开试卷")
    const exam = exams.get(keyOf(job))
    let opening = false
    try {
      if (
        policy(job).generate
        && !cachedReference(job)
        && (job.listening ?? isListening(job.item))
      ) {
        job.activityStage = "deploy"
        await speech.prepare(
          (message, progress) => {
            checkStart(job)
            job.progress = progress
            update(job, "starting", message)
          },
          () => checkStart(job),
        )
        checkStart(job)
        delete job.activityStage
        delete job.progress
        update(job, "starting", "正在复核作答状态")
        // A deployment can outlast the scan that discovered this assignment.
        const latest = coverStatus(await startCover(job, exam))
        checkStart(job)
        if (latest !== 0) {
          delete job.startConsent
          update(
            job,
            latest === 1
              ? "external"
              : "submitted",
            latest === 1
              ? "已在其他端开始"
              : "平台显示已交卷",
          )
          return status()
        }
      }
      exam.beforeStart = () => {
        checkStart(job)
        if (!job.startConsent || job.status !== "starting")
          throw new Error("开始确认已取消")
        if (!job.automatic && pendingList(job))
          throw refreshPending
      }
      exam.onStartRequested = () => {
        job.startRequestSent = true
        save()
        try {
          storage.requireSaved({ discovery: job.automatic })
          // A synchronous storage retry can outlast the assignment. This
          // callback is still before the transport's startRequested marker.
          exam.beforeStart()
        }
        catch (error) {
          delete job.startRequestSent
          throw error
        }
      }
      storage.requireSaved({ discovery: job.automatic })
      opening = true
      const result = job.automatic
        ? await exam.start()
        : await afterPendingList(job, () => {
            checkStart(job)
            return exam.start()
          })
      check(job)
      delete job.startConsent
      if (result.external) {
        update(job, "external", "已在其他设备或网页开始")
        return status()
      }
      if (result.submitted) {
        update(job, "submitted", "平台显示已交卷")
        return status()
      }
      if (!result.started)
        throw new Error("未确认开始成功")
      opening = false
      job.appStarted = true
      job.startKind = result.localOnly ? "local" : "platform"
      job.mode = job.interactive
        ? "interactive"
        : result.localOnly
          ? "exercise-local"
          : "exam-owned-v2"
      let timing
      try {
        timing = exam.timing
          ? await exam.timing()
          : await exam.transport(`/exam_room/refresh_time?exam_id=${exam.examId}`, { json: true })
      }
      catch {} // prepare() reads the timer again if the initial request was unavailable.
      check(job)
      constrainTime(job, { timing, cover: exam.coverInfo })
      writeGuard(job)
      if (job.interactive && !policy(job).generate) {
        await readForEditing(job, exam)
        return status()
      }
      update(
        job,
        "active",
        result.localOnly
          ? policy(job).generate
            ? "正在准备生成答案"
            : "试卷已打开，请自行作答"
          : policy(job).generate
            ? "正在准备生成答案"
            : "已开始答题，请自行作答",
      )
    }
    catch (error) {
      delete job.startConsent
      job.startRequestSent = !!exam.startRequested || !!job.startRequestSent
      if (error.speechDeclined || error.speechDeployment || error.officialAction) {
        fail(job, error, "start")
      }
      else {
        const startRefused
          = opening
            && !error.storageError
            && ![401, 429, 10011].includes(Number(error.code))
            && !/连接失败|网络|超时|登录|账号|已截止|已结束|未开放|任务已停止|已取消|条件已变化|访问限制|监考|认证|会话已失效|ECONN|timeout/i.test(
              error.message,
            )
        fail(
          job,
          Object.assign(
            new Error(
              (job.appStarted
                ? "作答任务已启动；"
                : job.startRequestSent
                  ? "已发送开始请求，结果待核对；"
                  : "尚未发送开始请求；")
                + (exam.phase
                  ? `${exam.phase}：`
                  : "")
                + error.message,
            ),
            { code: error.code, retryAt: error.retryAt, startRefused },
          ),
          "start",
        )
      }
    }
    return status()
  }
  async function retry(id, { automatic = false, revision } = {}) {
    syncSession()
    const p = getPlatform()
    const job = jobs.get(`${p.profile?.id}:${id}`)
    if (job?.status === "error" && !bound(job))
      throw new Error("登录状态已变化，当前任务不可重试")
    if (!job || job.status !== "error" || !job.retryStage)
      throw new Error("当前任务不可重试")
    const at = now()
    // The timer may fire late after sleep or while other jobs are running.
    // Keep the original error and skip the paper reload if no retry can fit.
    if (automatic && !retryFits(job, at)) {
      delete job.retryAt
      save()
      return status()
    }
    checkRetryTime(job, at)
    if (session.reviewing.has(keyOf(job)))
      throw new Error("这份作业正在生成解析")
    if (
      !automatic
      && (job.retryStage === "save"
        ? !revision || revision !== papers.get(job)?.revision
        : revision !== undefined)
    ) {
      throw new Error("试卷已变化，请重新打开详情")
    }
    if (automatic) {
      job.autoRetries++
    }
    else {
      job.autoRetries = 0
      if (exams.get(keyOf(job))?.authBlocked)
        exams.delete(keyOf(job))
    }
    delete job.retryAt
    job.manual = true
    if (job.retryStage === "save" && job.results?.length)
      return saveRetained(id)
    if (job.appStarted) {
      update(job, "queued", "正在重试")
      return status()
    }
    const pending = pendingStarts.get(job)
    update(job, "checking", "正在核对开始状态")
    try {
      if (pending)
        checkStart(job)
      const exam = exams.get(keyOf(job)) || makeClient(p, job.item)
      exams.set(keyOf(job), exam)
      const cover = await startCover(job, exam)
      check(job)
      const current = coverStatus(cover)
      if (current >= 2) {
        update(job, "submitted", "平台显示已交卷")
      }
      else if (current === 1) {
        update(job, "external", "作答已开始，未自动接管")
      }
      else if (current === 0 && job.startRequestSent) {
        fail(job, new Error("上次开始请求尚未确认"), "start")
      }
      else if (current === 0) {
        job.listening = isListening(job.item) || isListeningCover(cover)
        await startJob(job)
      }
      else {
        throw new Error("无法确认考试状态")
      }
    }
    catch (error) {
      fail(job, error, "start")
    }
    finally {
      if (pending)
        finishStartClaim(job.owner, id, pending.claim)
    }
    return status()
  }
  function compare(job, saved) {
    const comparison = [...saved]
    if (JSON.stringify(job.comparison) === JSON.stringify(comparison))
      return
    job.comparison = comparison
    job.comparisonRevision = (job.comparisonRevision || 0) + 1
  }
  async function generateReference(job, questions, options) {
    const { referenceRequests } = session
    const key = referenceKey(job)
    const fingerprint = options.review
      ? paperFingerprint(questions)
      : papers.get(job).fingerprint
    let cached = cachedReference(job)
    if (!cached && referenceRequests.has(key)) {
      options.say("等待同一份作业的解析")
      cached = await referenceRequests.get(key).promise
    }
    if (cached && cached.referenceFingerprint !== fingerprint) {
      if (cached === job && !job.referenceOnly)
        throw new Error("试卷内容已变化，请重新接管并核对题目")
      cached = undefined
    }
    if (cached) {
      options.guard()
      const byId = new Map(
        referenceAnswers(cached).map(entry => [
          String(entry.problem_id),
          entry,
        ]),
      )
      if (byId.size !== questions.length || questions.some(q => !byId.has(q.id)))
        throw new Error("题目已变化，请到雨课堂核对")
      if (cached !== job) {
        job.originalResults = referenceAnswers(cached)
        job.referenceFingerprint = fingerprint
        job.generatedAt = cached.generatedAt
        job.questions = questions.map(({ id, type, body, options }) => ({
          id,
          type,
          body,
          options,
        }))
        save()
      }
      return questions.map(q => byId.get(q.id))
    }
    const controller = job.interactive && !options.review
      ? new AbortController()
      : null
    const signal = controller
      ? AbortSignal.any([controller.signal, session.controller.signal])
      : session.controller.signal
    const pending = {
      job,
      controller,
      promise: runReference(job, questions, { ...options, signal, fingerprint }),
    }
    referenceRequests.set(key, pending)
    try {
      return referenceAnswers(await pending.promise)
    }
    finally {
      if (referenceRequests.get(key) === pending)
        referenceRequests.delete(key)
    }
  }
  async function runReference(job, questions, options) {
    const current = session
    if (current.runningReferences >= concurrency) {
      options.say("等待解析处理名额")
      await new Promise(resolve => current.referenceWaiters.push(resolve))
    }
    else {
      current.runningReferences++
    }
    try {
      options.guard()
      return await generateNewReference(job, questions, options)
    }
    finally {
      const next = current.referenceWaiters.shift()
      if (next)
        next()
      else current.runningReferences--
    }
  }
  async function generateNewReference(job, questions, { guard, say, review = false, signal, fingerprint }) {
    if (!review && pendingList(job)) {
      await waitForList(job)
      guard()
    }
    const ai = getAI(review
      ? manualModel(job.owner, job.item).modelId
      : policy(job).modelId)
    if (!ai?.config)
      throw new Error("请先配置模型连接")
    modelNames.set(job, ai.config.model || "")
    const urls = audioSources(questions)
    const transcripts = []
    job.listening = job.listening || isListening(job.item, questions)
    if (job.listening && !urls.length)
      throw new Error("听力加载失败，请到雨课堂查看")
    if (urls.length) {
      if (!review)
        job.activityStage = "deploy"
      await speech.prepare(say, guard)
      guard()
      if (!review)
        job.activityStage = "transcribe"
    }
    for (let i = 0; i < urls.length; i++) {
      const clip = `（${i + 1} / ${urls.length} 段）`
      say(`准备听力音频${clip}`)
      const text = await speech.transcribe(
        urls[i],
        (message, progress) => say(message + clip, progress),
        { signal },
      )
      transcripts.push({
        audioIndex: i + 1,
        questionIds: questions.filter(q => audioSources([q]).includes(urls[i])).map(q => q.id),
        text,
      })
      guard()
    }
    if (!review) {
      if (pendingList(job)) {
        await waitForList(job)
        guard()
      }
      job.activityStage = "generate"
    }
    job.total = questions.length
    const modelStage = `等待模型解析 ${questions.length} 道题`
    say(modelStage)
    const results = await ai.answerAssignment(questions, transcripts, {
      remainingMs: !review && Number.isFinite(job.deadline)
        ? job.deadline - now()
        : undefined,
      forceExplanation: true,
      webSearch: !!search,
      search,
      onProgress: phase =>
        say(
          phase === "searching"
            ? "正在联网检索参考资料"
            : phase === "validating"
              ? "正在校验模型返回的答案"
              : modelStage,
        ),
      onOutput: guard,
      signal,
    })
    if (!review && pendingList(job))
      await waitForList(job)
    guard()
    job.generatedAt = now()
    job.originalResults = results
    job.referenceFingerprint = fingerprint
    job.questions = questions.map(({ id, type, body, options }) => ({ id, type, body, options }))
    save()
    return job
  }
  function requestExplanation(item) {
    syncSession()
    item = canonicalItem(item)
    const { processing, reviewing } = session
    const platform = getPlatform()
    const owner = platform.profile?.id
    const epoch = platform.epoch
    if (!owner)
      throw new Error("请先登录")
    if (![5, 6, 9].includes(item.type) || item.locked)
      throw new Error("这份作业暂不可生成解析")
    const key = `${owner}:${item.id}`
    let job = jobs.get(key)
    if (job?.paperChanged)
      throw new Error(job.message)
    if (reviewing.has(key))
      return status().find(j => j.id === item.id)
    if (
      processing.has(key)
      || [
        "starting",
        "checking",
        "queued",
        "preparing",
        "answering",
        "saving",
        "submitting",
      ].includes(
        job?.status,
      )
    ) {
      job.compareRequested = true
      return status().find(j => j.id === item.id)
    }
    if (!job) {
      job = {
        owner,
        epoch,
        item,
        manual: true,
        referenceOnly: true,
        status: "ready",
        updatedAt: now(),
      }
      jobs.set(key, job)
    }
    const guard = () => {
      if (
        closed
        || getPlatform() !== platform
        || platform.profile?.id !== owner
        || platform.epoch !== epoch
        || jobs.get(key) !== job
      ) {
        throw new Error("作业已切换")
      }
    }
    const say = (message, progress) => {
      guard()
      const previous = reviewing.get(key)
      reviewing.set(key, {
        message,
        progress,
        stageStartedAt: previous?.message === message
          ? previous.stageStartedAt
          : now(),
      })
    }
    say("正在从雨课堂读取题目")
    job.reviewPending = true
    delete job.reviewError
    save()
    setTimeout(async () => {
      try {
        guard()
        const previous = exams.get(key)
        const activity
          = previous && !previous.authBlocked && previous.epoch === epoch
            ? previous
            : makeClient(platform, item)
        const { readHomeworkStep } = require("./homework-read.cjs")
        const paper = await readHomeworkStep(
          activity.prepare({ readOnly: true }),
          90000,
          "雨课堂读取题目超时，可重试",
        )
        guard()
        if (paper.unavailable)
          throw new Error("请在已开始作答的设备查看题目")
        if (paper.submitted) {
          const cached = cachedReference(job)
          if (!cached)
            throw new Error("雨课堂未开放这份已交卷作业的题目")
          if (cached !== job)
            Object.assign(job, referenceState(cached))
        }
        else {
          // A read-only explanation can finish while the editor is open.
          // Never attach its answers to a different version of the questions.
          if (papers.has(job)) {
            if (["submitting", "submitted"].includes(job.status) || job.submissionIssue === "uncertain")
              return
            if (!confirmPaperUnchanged(job, paper.questions))
              return
          }
          if (activity.savedAnswers) {
            say("正在读取已作答内容")
            const saved = await readHomeworkStep(
              activity.savedAnswers(),
              60000,
              "雨课堂读取已作答内容超时，可重试",
            )
            guard()
            compare(job, saved)
          }
          await generateReference(job, paper.questions, { guard, say, review: true })
        }
      }
      catch (error) {
        if (jobs.get(key) === job)
          job.reviewError = `「${reviewing.get(key)?.message}」失败：${error.message}`
      }
      finally {
        reviewing.delete(key)
        if (jobs.get(key) === job) {
          delete job.reviewPending
          save()
          if (getPlatform().profile?.id === job.owner)
            onJobState(job)
        }
      }
    }, 0)
    return status().find(j => j.id === item.id)
  }
  async function writeAnswers(job, exam, results, options) {
    const paper = job.interactive
      ? papers.get(job)
      : undefined
    return afterPendingList(job, async () => {
      writeGuard(job)
      const checkPaper = await paperCheckForWrite(job, exam, options)
      if (job.compareRequested && exam.savedAnswers) {
        const answers = await exam.savedAnswers()
        writeGuard(job)
        compare(job, answers)
      }
      storage.requireSaved()
      const saved = await exam.saveAnswers(results, paper?.saved, {
        overwrite: paper?.overwriteAnswers === true,
        checkPaper,
      })
      if (saved?.saved !== true || saved.verifiedAnswers !== results.length)
        throw new Error("平台未确认完整保存答案")
    })
  }
  async function prepare(job) {
    check(job)
    const platform = getPlatform()
    delete job.progress
    update(job, "preparing", "正在读取题目")
    const previous = job.interactive && papers.get(job)
    const say = (message, progress) => {
      check(job)
      if (message === job.message && !progress && !job.progress)
        return
      job.progress = progress
      update(job, job.status, message)
    }
    let questions, exam, activity
    if ([5, 9].includes(job.item.type)) {
      exam = exams.get(keyOf(job)) || makeClient(platform, job.item)
      if (!job.appStarted) {
        update(job, "external", "试卷从其他入口开始")
        return
      }
      const paper = await exam.prepare()
      check(job)
      if (paper.submitted) {
        update(job, "submitted", "平台显示已交卷")
        return
      }
      questions = paper.questions
      constrainTime(job, paper)
      exams.set(keyOf(job), exam)
    }
    else {
      activity = exams.get(keyOf(job)) || makeClient(platform, job.item)
      const paper = await activity.prepare()
      check(job)
      if (paper.submitted) {
        update(job, "submitted", "平台显示已交卷")
        return
      }
      questions = paper.questions
      constrainTime(job, paper)
    }
    if (job.deadline && job.deadline <= now())
      throw new Error("作业已结束")
    if (previous && !confirmPaperUnchanged(job, questions))
      return
    const client = exam || activity
    let saved
    if (job.interactive && client?.savedAnswers) {
      // Keep the platform snapshot that the user saw when they explicitly took over.
      saved
        = previous?.adoptedAnswerCount !== undefined
          ? previous.saved
          : await client.savedAnswers()
      writeGuard(job)
      compare(job, saved)
    }
    // Keep the current revision while generation is pending. A changed platform
    // snapshot or a successful generation still invalidates old confirmations.
    const paper
      = previous && isDeepStrictEqual(previous.saved, saved)
        ? previous
        : bindPaper(job, questions, saved, previous || {})
    job.total = questions.length
    if (
      exam
      && policy(job).submitMode === "on"
      && Number.isFinite(job.deadline)
      && !Number.isFinite(job.plannedSubmitAt)
    ) {
      job.plannedSubmitAt = deadlineSubmission(job.deadline)
    }
    update(job, "answering", "正在准备题目")
    if (
      !saved
      && ((!exam && activity?.savedAnswers) || (job.compareRequested && exam?.savedAnswers))
    ) {
      const saved = await (exam || activity).savedAnswers()
      check(job)
      compare(job, saved)
    }
    const reference = await generateReference(job, questions, {
      guard: () => writeGuard(job),
      say,
    })
    writeGuard(job)
    const selected = policy(job)
    const rate = selected.targetRate
    const adjust
      = exam
        && selected.generate
        && !job.interactive
        && selected.autoStart
        && Number.isInteger(rate)
        && rate >= 0
        && rate < 100
        && rate % 5 === 0
    job.targetCorrect = adjust
      ? Math.round((questions.length * rate) / 100)
      : null
    const { results, modified } = applyTarget(questions, reference, job.targetCorrect, random)
    job.modified = modified
    if (modified.length)
      job.appliedRate = rate
    else delete job.appliedRate
    job.results = results
    job.progress = { done: questions.length, total: questions.length }
    job.answered = results.length
    // A preview may have loaded before the model returned. Invalidate that
    // window's old response snapshot even when the question IDs are unchanged.
    paper.revision = require("node:crypto").randomUUID()
    if (job.interactive) {
      job.stopAutomaticSubmit = true
      update(
        job,
        "ready",
        job.item.type === 6
          ? "参考答案已生成，请在官方页面填写并提交"
          : "答案已生成，等待确认提交",
      )
      return
    }
    save()
    if (exam) {
      exam.beforeWrite = evidence => writeGuard(job, evidence)
      job.savedVerified = false
      update(job, "saving", "正在保存并核对答案")
      await writeAnswers(job, exam, results)
      check(job)
      job.mode = "exam-owned-v2"
      job.savedVerified = true
      job.savedAt = now()
      paper.revision = require("node:crypto").randomUUID()
      update(job, "saved", "答案已保存并核对")
      if (policy(job).submit)
        await flushScheduled(job)
      else notify(job.message)
      return
    }
    update(job, "ready", "答案已生成，请到雨课堂提交")
  }
  function deadlineSubmission(end) {
    const lead = 120000 + Math.max(0, Math.min(1, Number(random()) || 0)) * 60000
    return Math.max(now(), end - lead)
  }
  // The course cutoff and the student's exam duration are independent limits.
  // Later responses can shorten a running attempt, never extend it or redraw its lead.
  function constrainTime(job, { cover, timing, item } = {}) {
    const time = assignmentTime(job.item, cover, timing)
    const deadline = earliest(time.deadline, item?.deadline)
    const expired = time.expired || !!item?.expired
    if (deadline !== (job.item.deadline ?? null) || expired !== !!job.item.expired)
      job.item = { ...job.item, deadline, expired }
    const current = now()
    const left = timeLeftMs(timing)
    const limit = left === null
      ? null
      : current + left
    job.end = earliest(job.end, limit)
    const previous = job.deadline
    const end = earliest(previous, deadline, job.end, expired ? current : null)
    if (!end || previous === end)
      return
    job.deadline = end
    if (Number.isFinite(job.plannedSubmitAt) && Number.isFinite(previous)) {
      job.plannedSubmitAt -= previous - end
      if (job.status === "waiting")
        job.submitAt = Math.max(current, job.plannedSubmitAt)
    }
    if (job.status !== "waiting")
      return
    if (end <= current)
      stopSubmission(job, "platform", "答题已超时，请到雨课堂确认是否交卷", "deadline")
    else if (job.submitAt >= end)
      insufficientTime(job)
    else save()
  }
  function writeGuard(job, evidence) {
    check(job)
    if (evidence)
      constrainTime(job, evidence)
    if (job.item.expired || (job.deadline && job.deadline <= now())) {
      throw submissionError("deadline", job.savedVerified
        ? "答题时间已结束，答案已保存，未交卷"
        : "答题时间已结束，未发送答案或交卷")
    }
    if (evidence?.sending && pendingList(job))
      throw refreshPending
  }
  const submissionChecks = new WeakMap()
  const sessionRejected = error => [401, 403, 10011].includes(Number(error?.code))
  function stopSubmission(job, status, message, issue) {
    job.stopAutomaticSubmit = true
    delete job.submitAt
    delete job.retryAt
    delete job.retryStage
    job.submissionIssue = issue
    job.failureStage = "submit"
    update(job, status, message)
    if (status === "platform")
      notify(message)
  }
  function submissionError(issue, message) {
    return Object.assign(new Error(message), { submissionIssue: issue })
  }
  function insufficientTime(job) {
    stopSubmission(job, "saved", "距截止不足 2 分钟，答案已保存，请手动交卷", "deadline")
    notify(job.message)
  }
  function submissionGuard(job) {
    if (!allowed(job))
      throw submissionError("session", "当前答题会话已变化，请到雨课堂核对")
    const blocked = submissionBlock(job)
    if (blocked)
      throw submissionError("authorization", blocked)
    if (!Number.isFinite(job.deadline) || job.deadline <= now())
      throw submissionError("deadline", "答题期限已过或无法核实，请到雨课堂核对")
    if (!job.savedVerified || !Number.isFinite(job.submitAt) || now() < job.submitAt)
      throw submissionError("preflight", "尚未满足交卷条件，请到雨课堂核对")
  }
  function prepareSubmission(job, exam, markSent) {
    delete job.submissionIssue
    job.submitPreflight = true
    update(job, "submitting", "正在核对交卷条件")
    exam.onSubmitRequested = () => {
      delete job.submitPreflight
      update(job, "submitting", "正在提交试卷")
      storage.requireSaved()
      // A synchronous vault write or its retry can consume the last of the
      // student's time. Recheck locally before handing the POST to transport.
      exam.beforeSubmit()
      markSent()
    }
  }
  function failSubmission(job, error, mayHaveSubmitted = false) {
    if (closed || jobs.get(keyOf(job)) !== job || !["waiting", "submitting"].includes(job.status))
      return
    const issue = error?.submissionIssue
    const message = error?.message || ""
    if (mayHaveSubmitted) {
      // A later read can time out or reject the session. Neither establishes
      // that the platform rejected the write already handed to transport.
      stopSubmission(job, "platform", "交卷结果尚未确认，请到雨课堂核对", "uncertain")
    }
    else if (error?.storageError) {
      stopSubmission(job, "saved", "本机作业记录未保存，尚未交卷，请稍后手动交卷", "storage")
      notify(job.message)
    }
    else if (issue === "authorization") {
      stopSubmission(job, "saved", error.message, "authorization")
    }
    else if (issue === "deadline") {
      stopSubmission(job, "platform", error.message, "deadline")
    }
    else if (
      /^(?:官方未完整保存答案，已阻止交卷|小测答案保存未完整确认，未交卷|答案不完整，未交卷|小测答案不完整，未写入)$/.test(
        message,
      )
    ) {
      job.savedVerified = false
      stopSubmission(job, "error", "平台回读的答案不完整或已变化，请到雨课堂核对", "answers")
    }
    else if (issue === "session" || sessionRejected(error) || !allowed(job)) {
      stopSubmission(job, "error", "答题会话失效，请到雨课堂确认是否交卷", "session")
    }
    else if (job.savedVerified) {
      stopSubmission(job, "saved", "答案已保存，交卷前核对失败，未交卷，请手动重试", "preflight")
    }
    else {
      stopSubmission(job, "error", message || "交卷前核对失败，请到雨课堂查看", "preflight")
    }
  }
  async function checkSubmissionSession(job) {
    const exam = exams.get(keyOf(job))
    const due = job.submitAt
    const remaining = due - now()
    if (!exam?.timing || remaining <= 0 || remaining > 300000)
      return
    const phase = remaining <= 60000
      ? 2
      : 1
    const previous = submissionChecks.get(job)
    if (previous && (previous.inFlight || previous.phase >= phase))
      return
    const probe = { phase, inFlight: true }
    submissionChecks.set(job, probe)
    try {
      const timing = await exam.timing()
      if (allowed(job) && job.submitAt === due && job.status === "waiting")
        constrainTime(job, { timing })
    }
    catch (error) {
      if (
        allowed(job)
        && job.submitAt === due
        && job.status === "waiting"
        && (sessionRejected(error) || error.submissionIssue === "deadline")
      ) {
        failSubmission(job, error)
      }
    }
    finally {
      probe.inFlight = false
    }
  }
  function pendingList(job) {
    return bound(job) && (session.listRead || homework?.pendingScan?.(session.platform))
  }
  async function waitForList(job) {
    const current = session
    for (let pending = pendingList(job); pending; pending = pendingList(job)) {
      const list = await pending.catch(() => null)
      if (list && list !== scannedList)
        observe(list, current)
      check(job)
    }
  }
  const refreshPending = new Error("正在核对作业状态")
  async function afterPendingList(job, operation) {
    for (;;) {
      if (pendingList(job))
        await waitForList(job)
      try {
        return await operation()
      }
      catch (error) {
        if (error.paperReplaced)
          stopReplacedPaper(job)
        // Only a synchronous pre-send check can defer a write. Release its
        // request queue before waiting for a list that uses that same queue.
        if (error !== refreshPending)
          throw error
        check(job)
      }
    }
  }
  async function closeExam(job) {
    const { closingJobs } = session
    const id = keyOf(job)
    if (closingJobs.has(id))
      return
    closingJobs.add(id)
    let mayHaveSubmitted = false
    try {
      submissionGuard(job)
      const exam = exams.get(id)
      if (!exam)
        throw submissionError("session", "答题会话已结束，请手动核对")
      // A rejected send is known not to have reached the platform, even if the
      // login changes before the promise rejection is processed.
      exam.beforeWrite = exam.beforeSubmit = (evidence) => {
        try {
          if (evidence)
            constrainTime(job, evidence)
          submissionGuard(job)
        }
        catch (error) {
          failSubmission(job, error)
          throw error
        }
        // A manual refresh can begin during the final cover/readback. Only
        // defer at a pre-send guard, never retry a request with a lost receipt.
        if (pendingList(job))
          throw refreshPending
      }
      prepareSubmission(job, exam, () => {
        mayHaveSubmitted = true
      })
      const checkPaper = await paperCheckForWrite(job, exam)
      storage.requireSaved()
      const receipt = await exam.submitSaved(job.results, { checkPaper })
      if (receipt?.confirmed !== true)
        throw new Error("未取得交卷确认")
      check(job)
      delete job.submitAt
      update(job, "submitted", "已交卷，可到雨课堂查看")
      notify(job.message)
    }
    catch (error) {
      if (bound(job) && job.status === "submitted") {
        notify(job.message)
        return
      }
      if (error === refreshPending && bound(job) && job.status === "submitting") {
        update(job, "waiting", "答案已保存，等待提交")
        return
      }
      if (error.paperReplaced && !mayHaveSubmitted)
        stopReplacedPaper(job)
      failSubmission(job, error, mayHaveSubmitted)
    }
    finally {
      closingJobs.delete(id)
    }
  }
  async function flushScheduled(onlyJob) {
    if (closed)
      return
    const pending = []
    for (const job of onlyJob
      ? [onlyJob]
      : jobs.values()) {
      if (
        !bound(job)
        || job.mode !== "exam-owned-v2"
        || !job.appStarted
        || !job.savedVerified
        || job.stopAutomaticSubmit
        || job.scheduleExpired
        || !["saved", "waiting"].includes(job.status)
        || getPlatform().profile?.id !== job.owner
      ) {
        continue
      }
      if (!policy(job).submit && job.status !== "waiting")
        continue
      if (!allowed(job)) {
        stopSubmission(job, "error", "答题会话已变化，请到雨课堂核对", "session")
        continue
      }
      const blocked = submissionBlock(job)
      if (blocked) {
        stopSubmission(job, "saved", blocked, "authorization")
        continue
      }
      if (
        job.modified?.length
        && (!Number.isInteger(job.appliedRate) || job.appliedRate !== policy(job).targetRate)
      ) {
        stopSubmission(job, "platform", "旧版本调整过答案，请到雨课堂核对", "legacy")
        continue
      }
      if (!Number.isFinite(job.deadline) || job.deadline <= 0) {
        stopSubmission(job, "saved", "答案已保存，未确认截止时间，请到雨课堂交卷", "deadline")
        continue
      }
      if (job.deadline <= now()) {
        stopSubmission(job, "platform", "答题已超时，请到雨课堂确认是否交卷", "deadline")
        continue
      }
      if (job.status === "saved") {
        const mode = policy(job).submitMode
        if (mode === "immediate") {
          job.submitAt = now()
        }
        else if (mode === "2min") {
          if (!Number.isFinite(job.savedAt) || job.savedAt + 120000 >= job.deadline) {
            insufficientTime(job)
            continue
          }
          job.submitAt = job.savedAt + 120000
        }
        else if (mode === "on") {
          job.plannedSubmitAt ??= deadlineSubmission(job.deadline)
          job.submitAt = Math.max(now(), job.plannedSubmitAt)
        }
        else {
          stopSubmission(job, "saved", "交卷方式无效，答案已保存，请重新选择交卷方式", "authorization")
          continue
        }
        update(
          job,
          "waiting",
          job.submitAt <= now()
            ? "答案已保存，正在交卷"
            : "答案已保存，等待提交",
        )
      }
      if (!Number.isFinite(job.submitAt))
        continue
      if (now() >= job.submitAt) {
        if (!pendingList(job))
          pending.push(closeExam(job))
      }
      else {
        pending.push(checkSubmissionSession(job))
      }
    }
    await Promise.all(pending)
  }
  function stopReplacedPaper(job) {
    // Do not interfere with the receipt of a POST already in flight. Its
    // own cover (not the replacement's progress) must settle that request.
    if (!bound(job) || job.submissionIssue === "uncertain"
      || (job.status === "submitting" && !job.submitPreflight)) {
      return
    }
    const stopped = inactiveJob(job)
    stopped.appStarted = false
    stopped.paperChanged = true
    jobs.set(keyOf(job), stopped)
    exams.delete(keyOf(job))
    update(stopped, "cancelled", "关联试卷已变化，原任务已停止，请重新打开作业核对")
    speech?.tick?.()
  }
  function observe(list, expected) {
    const current = syncSession()
    if (!current?.owner || (expected && expected !== current) || !Array.isArray(list?.items))
      return []
    const coverage = homework?.coverage?.(list)
    if (coverage?.current && !coverage.current(current.platform))
      return []
    storage.flush()
    if (coverage && current.observedLists.has(list)) {
      // A preview may have established an earlier date since this cache hit.
      scannedList = current.latestList
      return list.items.filter(item => discovery.existing(current.owner, item)).map(item => item.id)
    }
    const existing = discovery.observe(current.owner, list.items, {
      coverage,
      partial: !!(
        list.failedCourses
        || list.detailFailures
        || (Number.isFinite(list.totalCourses) && list.scanned < list.totalCourses)
      ),
    })
    const latest = current.latestList
    const latestCoverage = latest && homework?.coverage?.(latest)
    if (coverage?.sequence < latestCoverage?.sequence) {
      // Retain late dates, completion and aliases, but only the newest list
      // may say which assignments are still available for automatic starts.
      discovery.observe(current.owner, latest.items, { coverage: latestCoverage })
    }
    else {
      current.latestList = list
    }
    if (coverage)
      current.observedLists.add(list)
    // A refresh may shorten a timer even while the model or the save request is in flight.
    const byActivity = new Map()
    for (const item of [
      ...list.items,
      ...(coverage?.completed || []),
    ]) {
      byActivity.set(item.id, item)
      if (item.type === 5 && (item.examId || item.resourceId)) {
        const exam = referenceKey({ owner: current.owner, item })
        byActivity.set(exam, item)
        for (const id of coverage?.aliases?.get(`${item.courseId}:exam:${item.examId || item.resourceId}`) || [])
          byActivity.set(id, item)
      }
    }
    for (const job of jobs.values()) {
      if (
        job.owner !== current.owner
        || job.referenceOnly
        || ["submitted", "cancelled", "external"].includes(job.status)
      ) {
        continue
      }
      const leaf = job.item.type === 5 && job.item.source !== "classroom-exam" && job.item.leafId
        ? byActivity.get(`${job.item.courseId}:${job.item.leafId}`)
        : undefined
      const item = leaf || byActivity.get(job.item.id) || byActivity.get(referenceKey(job))
      if (item && !sameHomework(job.item, item)) {
        if (current.latestList === list && examNumber(job.item) && examNumber(item))
          stopReplacedPaper(job)
        continue
      }
      const progress = reportedProgress(item, job.item.type === 5)
      if (applyProgress(job, progress))
        continue
      if (!bound(job))
        continue
      if (job.automatic) {
        const completed = progress >= 2
        if (completed || discovery.existing(current.owner, job.item)) {
          retireAutomatic(job, completed)
          continue
        }
      }
      if (item)
        constrainTime(job, { item })
    }
    scannedList = current.latestList
    return existing
  }
  const scanDue = current => now() - current.lastScan >= 60000
  async function scanAndStart() {
    const current = syncSession()
    if (!current?.owner || current.scanning)
      return
    const { platform, owner, processing, reviewing } = current
    current.scanning = true
    try {
      discovery.update(owner)
      const courses = getSettings()?.homeworkCoursePolicies?.[owner] || {}
      const scanOn
        = Object.keys(courses).some(
          courseId =>
            livePolicy({
              owner,
              item: { courseId },
            }).autoStart,
        ) || discovery.hasPending(owner)
      if (!scanOn) {
        if (current.lastScan === -Infinity)
          current.lastScan = now()
        return
      }
      const pending = homework?.pendingScan?.(platform)
      if (pending || scanDue(current)) {
        if (scanDue(current))
          current.lastScan = now()
        scannedList = null
        try {
          current.listRead = Promise.resolve(pending || homework.scan(platform))
          const list = await current.listRead
          if (current !== syncSession())
            return
          observe(list, current)
        }
        catch {
          return
        }
        finally {
          current.listRead = null
        }
      }
      if (!scannedList || current !== syncSession())
        return
      const reserved = [
        ...jobs.values(),
      ].filter(
        j =>
          bound(j)
          && !processing.has(keyOf(j))
          && (["checking", "starting", "queued"].includes(j.status)
            || (j.status === "active" && policy(j).generate)),
      ).length
      const slots = Math.max(0, concurrency - processing.size - reserved - reviewing.size)
      const next = discovery
        .candidates(owner, scannedList.items)
        .filter(({ item }) => {
          const key = `${owner}:${canonicalItem(item).id}`
          const job = jobs.get(key)
          return !job || (job.referenceOnly && !reviewing.has(key))
        })
        .sort(
          (a, b) =>
            (a.item.deadline ?? Infinity) - (b.item.deadline ?? Infinity)
            || a.record.detectedAt - b.record.detectedAt,
        )
        .slice(0, slots)
      // Claim synchronously. An unrelated discovery need not wait on a listening download.
      const starts = []
      for (const { item, record } of next) {
        if (current !== syncSession())
          continue
        const claim = discovery.claim(owner, item.id)
        if (!claim)
          continue
        starts.push(
          requestStart(item, {
            automatic: true,
            policySnapshot: record.policy,
            claim,
          }).finally(() => finishStartClaim(owner, item.id, claim)),
        )
      }
      return Promise.all(starts)
    }
    finally {
      current.scanning = false
    }
  }
  async function processJob(job, retryDue) {
    if (retryDue)
      await retry(job.item.id, { automatic: true })
    if (job.status === "active" && job.appStarted && policy(job).generate) {
      job.generatedByPolicy = true
      update(job, "queued", "等待自动生成答案")
    }
    if (!allowed(job) || job.status !== "queued")
      return
    try {
      await prepare(job)
    }
    catch (error) {
      if (allowed(job)) {
        fail(job, error, job.results?.length ? "save" : "prepare")
      }
      else if (job.status !== "cancelled" && jobs.get(keyOf(job)) === job) {
        job.status = "cancelled"
        job.message = "答案生成已停止"
        job.updatedAt = now()
        save()
      }
    }
  }
  function dispatch() {
    const { processing, reviewing } = session
    const started = []
    for (const job of jobs.values()) {
      if (processing.size >= concurrency)
        break
      const key = keyOf(job)
      if (processing.has(key) || reviewing.has(key) || !allowed(job))
        continue
      if (job.receiptCheckAt && now() >= job.receiptCheckAt) {
        processing.set(key, job)
        started.push(
          checkReceipt(job).finally(() => {
            if (processing.get(key) === job)
              processing.delete(key)
          }),
        )
        continue
      }
      const retryDue
        = job.status === "error" && Number.isFinite(job.retryAt) && now() >= job.retryAt
      // Only automatic work needs the login baseline before the first read.
      // Explicit requests still wait before generation and every write.
      if (job.automatic && pendingList(job))
        continue
      if (
        retryDue
        && pendingStarts.get(job)?.claim.valid
        && (scanDue(session) || !scannedList)
      ) {
        continue
      }
      if (
        !retryDue
        && job.status !== "queued"
        && !(job.status === "active" && job.appStarted && policy(job).generate)
      ) {
        continue
      }
      processing.set(key, job)
      started.push(
        processJob(job, retryDue).finally(() => {
          if (processing.get(key) === job)
            processing.delete(key)
        }),
      )
    }
    return Promise.all(started)
  }
  async function pump() {
    syncSession()
    if (!closed)
      storage.flush()
    if (closed || !getPlatform().profile)
      return
    // Let a due scan reserve the tick before any automatic write can begin.
    const scan = scanAndStart()
    await Promise.all([
      flushScheduled(),
      dispatch(),
      scan.then(dispatch),
    ])
    await flushScheduled()
  }
  function resumeEditor(job) {
    if (
      !job.interactive
      || job.automatic
      || !job.appStarted
      || ![5, 9].includes(job.item.type)
      || !bound(job)
      || !papers.has(job)
      || ended(job)
      || job.savedVerified
      || job.submissionIssue
      || ![
        "queued",
        "preparing",
        "answering",
        "error",
      ].includes(job.status)
    ) {
      return false
    }
    // Replace the worker, retaining the exact paper the user is editing. Every
    // outstanding model callback checks job identity before accepting its result.
    const key = keyOf(job)
    const reference = referenceKey(job)
    const editor = {
      ...job,
      stopAutomaticSubmit: true,
      policySnapshot: {
        autoStart: false,
        generate: false,
        submit: false,
        submitMode: "off",
      },
    }
    for (const field of [
      "submitAt",
      "plannedSubmitAt",
      "retryAt",
      "retryStage",
      "autoRetries",
      "generatedByPolicy",
      "progress",
    ])
      delete editor[field]
    jobs.set(key, editor)
    jobPlatforms.set(editor, jobPlatforms.get(job))
    papers.set(editor, papers.get(job))
    resumedEditors.add(editor)
    session.processing.delete(key)
    const pending = session.referenceRequests.get(reference)
    if (pending?.job === job) {
      session.referenceRequests.delete(reference)
      pending.controller?.abort()
    }
    update(editor, "active", "已停止生成，可继续手动作答")
    speech?.tick?.()
    return true
  }
  function cancel(id, { retryAt } = {}) {
    const current = syncSession()
    const job = jobs.get(`${current?.owner}:${id}`)
    if (retryAt !== undefined) {
      if (
        job?.status !== "error"
        || !Number.isFinite(retryAt)
        || job.retryAt !== retryAt
        || !bound(job)
      ) {
        throw new Error("重试计划已变化，请刷新作业")
      }
      delete job.retryAt
      save()
      onProgress(job.owner)
      return status()
    }
    if (
      !job
      || job.status === "submitting"
      || (terminal.has(job.status) && !(job.status === "error" && Number.isFinite(job.retryAt)))
    ) {
      return status()
    }
    if (job.status === "active" && resumedEditors.has(job) && !ended(job))
      return status()
    if (!resumeEditor(job)) {
      delete job.submitAt
      delete job.retryAt
      update(
        job,
        "cancelled",
        job.savedVerified ? "定时交卷已取消，已保存答案保留" : "答案生成已取消",
      )
    }
    return status()
  }
  function examSession(courseId, activity) {
    const owner = getPlatform().profile?.id
    for (const job of jobs.values()) {
      if (
        job.owner !== owner
        || !allowed(job)
        || job.submissionIssue === "session"
        || job.status === "submitted"
        || !job.appStarted
        || String(job.item.courseId) !== String(courseId)
      ) {
        continue
      }
      const exam = exams.get(keyOf(job))
      if (!exam?.origin || exam.authBlocked || !exam.cookies?.size)
        continue
      const matches
        = activity.kind === "classroom-exam"
          ? String(activity.examId) === String(exam.examId)
          : activity.kind === "exam" && String(activity.leafId) === String(job.item.leafId)
      if (matches) {
        return {
          origin: exam.origin,
          examId: String(exam.examId),
          cookies: [...exam.cookies],
        }
      }
    }
    return null
  }
  async function saveRetained(id) {
    const platform = getPlatform()
    const job = jobs.get(`${platform.profile?.id}:${id}`)
    if (job?.status === "submitted")
      throw new Error("已交卷，无法重新保存")
    if (!job?.appStarted || !job.results?.length)
      throw new Error("无法重新保存答案")
    if (job.status !== "error" || job.retryStage !== "save")
      throw new Error("当前任务不能重新保存答案")
    if (
      job.modified?.length
      && (!Number.isInteger(job.appliedRate) || job.appliedRate !== policy(job).targetRate)
    ) {
      throw new Error("旧版本调整过答案，请到雨课堂核对")
    }
    if (!bound(job))
      throw new Error("登录状态已变化，请到雨课堂核对")
    jobPlatforms.set(job, platform)
    job.manual = true
    job.savedVerified = false
    update(job, "saving", "正在重连并核对答案")
    try {
      const cached = exams.get(keyOf(job))
      const exam = cached && !cached.authBlocked
        ? cached
        : makeClient(platform, job.item)
      exam.beforeWrite = evidence => writeGuard(job, evidence)
      await writeAnswers(job, exam, job.results, { reconnect: true })
      check(job)
      job.savedVerified = true
      job.savedAt = now()
      exams.set(keyOf(job), exam)
      papers.get(job).revision = require("node:crypto").randomUUID()
      update(job, "saved", "答案已保存并回读核对")
      if (policy(job).submit)
        await flushScheduled(job)
    }
    catch (error) {
      fail(job, error, "save")
    }
    return status()
  }
  async function syncCompleted() {
    const current = syncSession()
    if (!current?.owner)
      return
    if (current.completionPending)
      return current.completionPending
    current.completionPending = (async () => {
      const candidates = [
        ...jobs.values(),
      ].filter(
        job =>
          bound(job)
          && !job.referenceOnly
          && !pendingStarts.has(job)
          && [5, 9].includes(job.item.type)
          && ![
            "submitted",
            "checking",
            "starting",
            "queued",
            "preparing",
            "answering",
            "saving",
            "submitting",
          ].includes(job.status)
          && now() - (completionChecks.get(keyOf(job)) ?? -Infinity) >= 30000,
      )
      let index = 0
      await Promise.all(
        Array.from(
          {
            length: Math.min(2, candidates.length),
          },
          async () => {
            while (index < candidates.length && current === syncSession()) {
              const job = candidates[index++]
              const before = job.status
              if (!bound(job))
                continue
              completionChecks.set(keyOf(job), now())
              try {
                const exam = makeClient(current.platform, job.item)
                if (typeof exam.cover !== "function")
                  continue
                const cover = await exam.cover()
                if (current !== syncSession())
                  return
                if (bound(job) && job.status === before) {
                  if (Number(cover.result?.status) >= 2)
                    confirmCompleted(job)
                  else constrainTime(job, { cover })
                }
              }
              catch {} // A read failure does not prove completion.
            }
          },
        ),
      )
    })()
    try {
      await current.completionPending
    }
    finally {
      current.completionPending = null
    }
  }
  syncSession()
  const unsubscribe = homework?.onPendingList?.((platform, list) => {
    if (platform === getPlatform())
      observe(list)
  })
  const timer = setInterval(() => pump().catch(() => {}), 1000)
  timer.unref?.()
  function hasScheduledStart() {
    return discovery.hasScheduledStart(syncSession()?.owner)
  }
  return {
    syncSession,
    examSession,
    requestStart,
    adopt,
    generate,
    turnIn,
    responses,
    selectManual,
    requestExplanation,
    retry,
    status,
    answers,
    preview,
    observe,
    cancel,
    pump,
    syncCompleted,
    hasScheduledStart,
    hasUnsavedProgress: storage.pending,
    flushProgress() {
      storage.flush(true)
      return !storage.pending()
    },
    close() {
      closed = true
      unsubscribe?.()
      clearInterval(timer)
      stopWork(session)
      save()
      discovery.close()
      storage.flush(true)
    },
  }
}
module.exports = { createHomeworkRunner, answerText }
