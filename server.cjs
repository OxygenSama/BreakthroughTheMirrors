const crypto = require("node:crypto")
const fs = require("node:fs")
const http = require("node:http")
const path = require("node:path")
const { Platform, PlatformError } = require("./lib/platform.cjs")

const ROOT = __dirname
const FONT_FILES = new Set([
  "/assets/fonts/SanGrotesque.woff2",
  "/assets/fonts/InterVariable.woff2",
  "/assets/fonts/InterVariable-Italic.woff2",
  "/assets/fonts/SourceHanSansCN-VF.otf.woff2",
])
const { DEFAULT_PORT, localPort } = require("./lib/local-service.cjs")

const standalone = require.main === module
const { AccountConnections } = require("./lib/account-connections.cjs")
const { DEFAULT_ORIGIN, rainOrigin, savedAccountId } = require("./lib/rain-node.cjs")
const { resolvePolicy } = require("./public/ai-policy.js")
const { classroomQuestions, supportsAI } = require("./public/classroom-questions.js")
const { examNumber } = require("./public/homework-paper.js")

function createServer({
  port = DEFAULT_PORT,
  deferActivation = false,
  platform = new Platform(),
  aiConfig = null,
  aiReadOnly = false,
  aiOwnerId,
  onAIConfig = () => {},
  savedSession = null,
  temporarySession = false,
  onSession = () => {},
  onSessionBlocked = () => {},
  clearOfficialSession = () => {},
  getOfficialCookie = null,
  getOfficialExamSession,
  log = null,
  getAutomationSettings = () => null,
  speech = null,
  homeworkJobs = [],
  homeworkReadOnly = false,
  onHomeworkJobs = () => {},
  onHomeworkActivity,
  desktopAlerts = null,
  homeworkDiscovery = [],
  onHomeworkDiscovery = () => {},
  observedExams = [],
  onObservedExams = () => {},
  webSearch = require("./lib/web-search.cjs").search,
  classroomSearch = webSearch,
  publicSourceFetch = fetch,
  slideFetch = fetch,
  chatHistory = require("./lib/chat-history.cjs").memoryChatHistory(),
  accountAvatar = require("./lib/account-avatar.cjs").createAccountAvatar(),
} = {}) {
  const connections = new AccountConnections(
    aiConfig,
    aiOwnerId === undefined
      ? savedAccountId(savedSession)
      : aiOwnerId,
  )
  let stopping = false
  let activated = false
  const homework = require("./lib/homework.cjs").createHomeworkService({
    onScanState: ({ owner, historical, failed }) => {
      if (!stopping && active.profile?.id === owner)
        desktopAlerts?.report(historical ? "homework-history" : "homework-list", failed)
    },
    classroomExams: require("./lib/classroom-exams.cjs").createClassroomExams({
      initial: observedExams,
      persist: onObservedExams,
    }),
  })
  const syncAccount = (savingSession = false) => {
    const changed = connections.activate(active.profile)
    if (!active.profile?.id || (!changed && !savingSession))
      return true
    try {
      connections.persistMigration(onAIConfig)
      return true
    }
    catch {
      // Never let the next login look like the owner of an unbound archive.
      log?.error(new Error("旧版 API 设置迁移未写入，暂不保存新登录状态"), { source: "server" })
      return false
    }
  }
  const syncSession = (savingSession = false) => {
    if (stopping)
      return
    desktopAlerts?.setOwner(active.profile?.id)
    homeworkRunner.syncSession()
    if (active.profile?.id)
      lastVerifiedOwner = active.profile.id
    return syncAccount(savingSession)
  }
  let clearingSession = false
  let sessionSaveFailed = false
  function sessionSaveStatus(failed) {
    if (sessionSaveFailed === failed)
      return
    sessionSaveFailed = failed
    if (failed)
      log?.error(new Error("本机登录信息未保存"), { source: "server" })
    desktopAlerts?.report("session-save", failed)
    if (activated && !stopping && peers.size)
      emit("state", state())
  }
  const persistSession = () => {
    if (stopping || clearingSession)
      return
    const ready = syncSession(true)
    if (!active.profile)
      return
    if (!ready) {
      try {
        onSessionBlocked(active.profile)
      }
      catch {
        log?.error(new Error("无法暂停恢复上一次登录"), { source: "server" })
      }
      return sessionSaveStatus(true)
    }
    const cookie = active.cookie()
    if (cookie) {
      // A disk error cannot invalidate an already confirmed remote action.
      try {
        onSession({
          cookie,
          origin: active.origin,
          profile: active.profile,
          checkins: [
            ...(active.checkins?.values() || []),
          ],
        })
      }
      catch {
        return sessionSaveStatus(true)
      }
      sessionSaveStatus(false)
    }
  }
  let lastVerifiedOwner = savedSession?.profile?.id || platform.profile?.id || null
  const active = platform
  const token = crypto.randomBytes(32).toString("hex")
  let mutation = false
  let pinQueue = Promise.resolve()
  const homeworkWrites = new Set()
  async function attachClassroomSlide(source, { lessonId, presentationId, index }) {
    source.requireLogin()
    const lesson = source.lesson
    const deck = String(lesson?.presentationId ?? "")
    const slide = lesson?.slides?.[index]
    if (
      !lesson
      || lesson.id !== lessonId
      || deck !== presentationId
      || !Number.isSafeInteger(index)
      || index < 0
    ) {
      throw new PlatformError("课件已切换，请重新添加")
    }
    if (!slide?.cover)
      throw new PlatformError("当前课件页尚未加载")
    const data = await require("./lib/slide-image.cjs").loadSlideImage(slide.cover, slideFetch)
    if (source.lesson !== lesson || String(lesson.presentationId ?? "") !== deck)
      throw new PlatformError("课件已切换，请重新添加")
    return { data }
  }
  const peers = new Set()
  let origin = ""
  let restoreTimer
  let restoring = false
  const sessionRestore = { pending: !!savedSession?.cookie }
  function configureSession() {
    if (getOfficialCookie) {
      active.recoverSession = (owner, epoch) =>
        require("./lib/session-recovery.cjs").recoverFromOfficial({
          platform: active,
          owner,
          epoch,
          getCookie: getOfficialCookie,
          isCurrent: () => !stopping && !clearingSession && lastVerifiedOwner === owner,
        })
    }
    if (!savedSession?.cookie)
      return
    active.origin = rainOrigin(savedSession.origin || DEFAULT_ORIGIN)
    if (Array.isArray(savedSession.checkins)) {
      active.checkins = new Map(
        savedSession.checkins
          .filter(
            x =>
              x?.owner === savedSession.profile?.id
              && /^\d{1,30}$/.test(String(x?.id))
              && Date.now() - Number(x.at) < 4 * 60 * 60 * 1000,
          )
          .map(x => [
            String(x.id),
            x,
          ]),
      )
    }
    for (const item of savedSession.cookie.split(";")) {
      const i = item.indexOf("=")
      if (i > 0)
        active.cookies.set(item.slice(0, i).trim(), item.slice(i + 1).trim())
    }
  }
  const verifySession = () => active.checkSession(active.profile?.id || lastVerifiedOwner)
  async function restoreSession() {
    if (stopping || restoring || !sessionRestore.pending)
      return
    restoring = true
    try {
      await verifySession()
      if (stopping || !sessionRestore.pending)
        return
      sessionRestore.pending = false
      emit("state", state())
    }
    catch (error) {
      if (stopping || !sessionRestore.pending)
        return
      if (error.code === 401) {
        sessionRestore.pending = false
        active.profile = null
      }
      else {
        clearTimeout(restoreTimer)
        const delay
          = error.code === 429
            ? (Number(error.retryAt) || Date.now()) - Date.now()
            : 10000
        restoreTimer = setTimeout(
          () => restoreSession().catch(() => {}),
          Math.min(2147483647, Math.max(10000, delay)),
        )
        restoreTimer.unref?.()
      }
      emit("state", state())
    }
    finally {
      restoring = false
    }
  }
  function cancelRestore() {
    if (sessionRestore.pending && restoring)
      active.epoch++
    sessionRestore.pending = false
    clearTimeout(restoreTimer)
  }
  async function clearLogin() {
    clearingSession = true
    let warning
    try {
      // Keep the account and its retry button until the saved login is gone.
      try {
        await onSession(null)
      }
      catch {
        throw new PlatformError("本机登录信息未能清除，请检查文件占用后重新退出")
      }
      cancelRestore()
      lastVerifiedOwner = null
      sessionSaveFailed = false
      active.logout()
      homeworkRunner.syncSession()
      desktopAlerts?.setOwner(null)
    }
    finally {
      try {
        await clearOfficialSession()
      }
      catch {
        warning = "内置官方页面的数据未能清除，请重启后重试"
        log?.error(new Error(warning), { source: "server" })
      }
      clearingSession = false
    }
    return warning
      ? { warning }
      : {}
  }

  function selectLoginOrigin(value) {
    if (value === undefined)
      return
    const next = rainOrigin(value)
    if (next === active.origin)
      return
    if (active.profile)
      throw new PlatformError("退出登录后可切换雨课堂节点")
    lastVerifiedOwner = null
    active.logout()
    active.origin = next
  }

  const lessonAI = new WeakMap()
  const classroomSubmitTimers = new Map()
  let streaming = 0
  function flushPendingSaves() {
    if (!activated || stopping)
      return true
    if (active.profile && sessionSaveFailed)
      persistSession()
    return homeworkRunner.flushProgress() && !clearingSession && !(active.profile && sessionSaveFailed)
  }
  const canRestart = () =>
    activated
    && !mutation
    && !active.sessionCheck
    && !active.pendingCheckins?.size
    && !(active.profile && sessionSaveFailed)
    && !homeworkRunner.hasUnsavedProgress()
    && !homeworkWrites.size
    && require("./lib/restart-guard.cjs").canRestart({
      lesson: active.lesson,
      streaming,
      pendingAnswers: classroomSubmitTimers.size,
      jobs: homeworkRunner.status(),
      scheduledStart: homeworkRunner.hasScheduledStart(),
      speech: speechDeployment.status(),
    })
  function lessonAnswers(source, id) {
    const owner = source.profile?.id
    const epoch = source.epoch
    let cache = lessonAI.get(source)
    if (!cache || cache.owner !== owner || cache.epoch !== epoch) {
      cache = {
        owner,
        epoch,
        rooms: new Map(),
      }
      lessonAI.set(source, cache)
    }
    if (!cache.rooms.has(id))
      cache.rooms.set(id, new Map())
    return cache.rooms.get(id)
  }
  function publicLesson() {
    const lesson = active.publicLesson()
    if (!lesson)
      return lesson
    const answers = lessonAnswers(active, lesson.id)
    const aiAnswers = []
    if (answers.size) {
      for (const { id, questionRevision } of classroomQuestions(lesson)) {
        const entry = answers.get(JSON.stringify([id, questionRevision]))
        if (entry) {
          aiAnswers.push({
            problemId: id,
            questionRevision,
            pending: entry.pending,
            ...(entry.result
              ? { result: entry.result }
              : {}),
            ...(entry.pending
              ? { searchStatus: entry.searchStatus }
              : {}),
          })
        }
      }
    }
    return { ...lesson, aiAnswers }
  }
  // HTTP snapshots and the event stream can reach a window in either order.
  let stateSequence = 0
  const state = () => {
    if (!activated) {
      return {
        stateSequence: ++stateSequence,
        sessionRestore: { pending: false },
        profile: null,
        rainOrigin: DEFAULT_ORIGIN,
        connection: "offline",
        lesson: null,
        ai: connections.status(),
      }
    }
    syncAccount()
    const restore = { ...sessionRestore }
    if (temporarySession)
      restore.temporary = true
    if (active.profile && sessionSaveFailed)
      restore.saveFailed = true
    const checking = active.sessionCheck
    if (
      !active.profile
      && checking?.recovering
      && checking.epoch === active.epoch
      && checking.owner === lastVerifiedOwner
    ) {
      restore.checkingOwner = checking.owner
    }
    return {
      stateSequence: ++stateSequence,
      sessionRestore: restore,
      ...(homeworkReadOnly && { homeworkReadOnly: true }),
      profile: active.profile,
      rainOrigin: active.origin || DEFAULT_ORIGIN,
      connection: active.connection,
      lesson: publicLesson(),
      ai: aiReadOnly
        ? {
            ...connections.status(),
            readOnly: true,
          }
        : connections.status(),
    }
  }
  const eventFrame = (kind, data) => `event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`
  const emit = (kind, data) => {
    const payload = eventFrame(kind, data)
    for (const p of peers) p.write(payload)
  }
  let speechDeployment, homeworkRunner
  function initializeAccount() {
    configureSession()
    // Standalone browsers pass their preference with the lesson instead.
    active.followTeacher = () => getAutomationSettings()?.followTeacher
    desktopAlerts?.setOwner(active.profile?.id)
    speechDeployment = require("./lib/speech-deployment.cjs").createSpeechDeployment({
      engine: speech,
      emit: status => emit("speech-deployment", status),
    })
    homeworkRunner = require("./lib/homework-runner.cjs").createHomeworkRunner({
      getPlatform: () => active,
      getAI: (id) => {
        syncAccount()
        return connections.current().forModel(id)
      },
      getSettings: homeworkReadOnly || aiReadOnly
        ? () => null
        : getAutomationSettings,
      makeExam: (p, item) =>
        new (require("./lib/exam-client.cjs").ExamClient)(p, item, {
          readSession: getOfficialExamSession,
        }),
      homework,
      search: webSearch,
      speech: speechDeployment,
      initial: homeworkJobs,
      initialDiscovery: homeworkDiscovery,
      persistDiscovery: onHomeworkDiscovery,
      persist: onHomeworkJobs,
      onJobsChanged: onHomeworkActivity,
      onStorageError: failed => desktopAlerts?.report("homework-storage", failed),
      onJobState: (job) => {
        if (!stopping)
          desktopAlerts?.observeJob(job)
      },
      onProgress: (owner) => {
        if (active.profile?.id === owner)
          emit("homework-progress", { owner })
      },
      notify: message => emit("homework", { message }),
    })
    active.on("session", persistSession)
    active.on("state", onState)
    active.on("notice", onNotice)
    activated = true
  }
  // Classroom frames change the view, not the saved credentials. Platform
  // publishes a session event for verified profiles, cookies and check-ins.
  function clearObsoleteSubmissions() {
    for (const [timer, valid] of classroomSubmitTimers) {
      if (!valid()) {
        clearTimeout(timer)
        classroomSubmitTimers.delete(timer)
      }
    }
  }
  const onState = () => {
    clearObsoleteSubmissions()
    syncSession()
    emit("state", state())
  }
  const onNotice = n => emit("notice", n)
  async function solveClassroom(input, problem) {
    const source = active
    const lesson = source.lesson
    const owner = source.profile?.id
    const epoch = source.epoch
    if (!owner)
      throw new PlatformError("请先登录雨课堂", 401)
    if (!lesson)
      throw new PlatformError("当前题目不可生成答案")
    let supplement
    if (input.supplement !== undefined) {
      const { image, note = "" } = input.supplement || {}
      if (typeof note !== "string" || note.length > 2000)
        throw new PlatformError("补充说明最多 2000 字")
      supplement = {
        image: require("./lib/chat-attachments.cjs").imageData(image).data,
        note: note.trim(),
      }
    }
    const id = String(input.problemId)
    const answers = lessonAnswers(source, lesson.id)
    const key = JSON.stringify([id, problem.questionRevision])
    const cached = answers.get(key)
    const preferences = getAutomationSettings()
    const policy = resolvePolicy(preferences || {}, owner, lesson.classroomId)
    const automatic = input.automatic === true
    if (automatic && (!preferences?.automation || !policy.generate))
      throw new PlatformError("当前课程未开启自动生成答案")
    if (cached && !supplement)
      return cached.operation
    if (
      !supportsAI(problem.type)
      || (!supplement && (problem.submitted || (problem.published && problem.closed)))
    ) {
      throw new PlatformError("当前题目不可生成答案")
    }
    if (automatic && !problem.published)
      throw new PlatformError("当前题目尚未发布")
    syncAccount()
    const bank = connections.current()
    const modelId = policy.modelId || bank.activeId
    const model = policy.modelId
      ? bank.forModel(policy.modelId)
      : bank
    if (!model)
      throw new PlatformError("模型已删除，请重新选择")
    if (!problem.cover && !supplement)
      throw new PlatformError("找不到题目对应的课件")
    const current = () =>
      source.lesson === lesson && source.profile?.id === owner && source.epoch === epoch
    const controller = new AbortController()
    const entry = { pending: true, result: cached?.result, controller }
    const isLatest = () => answers.get(key) === entry
    const socket = source.ws
    const publication = lesson.problems?.find(item => item.id === id)
    const channelReady = () =>
      source.canAutoAnswer
        ? source.canAutoAnswer(socket)
        : !source.closed
    const startedConnected = channelReady()
    const validPublication = () => {
      if (
        stopping
        || !startedConnected
        || !current()
        || !channelReady()
        || !isLatest()
        || controller.signal.aborted
      ) {
        return false
      }
      return (
        !!publication
        && lesson.problems.includes(publication)
        && !publication.closed
        && !publication.submitted
        && publication.dt === problem.dt
        && publication.type === problem.type
        && publication.questionRevision === problem.questionRevision
      )
    }
    cached?.controller.abort()
    entry.operation = Promise.resolve()
      .then(async () => {
        const result = await model.solve(problem, {
          supplement,
          signal: controller.signal,
          webSearch: true,
          search: classroomSearch,
          loadImage: url =>
            require("./lib/slide-image.cjs").loadSlideImage(url, slideFetch, controller.signal),
          readSources: (sources, options) =>
            require("./lib/classroom-sources.cjs").readClassroomSources(sources, {
              ...options,
              fetcher: publicSourceFetch,
            }),
          onSearch: (status) => {
            entry.searchStatus = status
            if (current() && isLatest())
              emit("state", state())
          },
        })
        if (!isLatest())
          throw new PlatformError("已切换到新图片", 409)
        if (!current())
          throw new PlatformError("课堂已切换，结果不再显示")
        if (entry.searchStatus)
          result.searchStatus = entry.searchStatus
        const eligible = () => {
          if (
            !validPublication()
            || supplement
            || input.submit !== true
            || !problem.published
            || (automatic && ![1, 2].includes(problem.type))
          ) {
            return null
          }
          const latest = getAutomationSettings()
          const selected = resolvePolicy(latest || {}, owner, lesson.classroomId)
          // A deleted model can leave the course preference untouched, or
          // silently change the default connection while a timer is pending.
          const currentBank = connections.current()
          if (modelId && ((selected.modelId || currentBank.activeId) !== modelId
            || !currentBank.items.has(modelId))) {
            return null
          }
          return selected.submit
            && (!automatic
              || (latest?.automation && selected.generate && selected.modelId === policy.modelId))
            ? selected
            : null
        }
        const submit = async () => {
          try {
            await source.answer(
              {
                problemId: id,
                result: problem.type === 5
                  ? result.answers.join("\n")
                  : result.answers,
              },
              {
                automatic: true,
                eligible: () => {
                  const latest = eligible()
                  return !!latest && latest.submitDelayMs === selected.submitDelayMs
                },
              },
            )
            result.submitted = true
          }
          catch (error) {
            result.submissionError = error.message || "AI 答案提交失败"
          }
        }
        const selected = eligible()
        if (selected?.submitDelayMs) {
          const timer = setTimeout(async () => {
            classroomSubmitTimers.delete(timer)
            if (source.closed || eligible()?.submitDelayMs !== selected.submitDelayMs)
              return
            await submit()
            if (current() && isLatest()) {
              // A delayed submission finishes after the original HTTP response.
              desktopAlerts?.report("answer-submit", !!result.submissionError, String(id))
              emit("state", state())
            }
          }, selected.submitDelayMs)
          classroomSubmitTimers.set(timer, validPublication)
          timer.unref?.()
        }
        else if (selected) {
          await submit()
        }
        entry.result = result
        return result
      })
      .catch((error) => {
        if (!isLatest())
          throw new PlatformError("已切换到新图片", 409)
        if (cached?.result) {
          answers.set(key, {
            ...cached,
            pending: false,
            operation: Promise.resolve(cached.result),
          })
        }
        else {
          answers.delete(key)
        }
        if (entry.searchStatus)
          error.searchStatus = entry.searchStatus
        throw error
      })
      .finally(() => {
        entry.pending = false
        if (current())
          emit("state", state())
      })
    answers.set(key, entry)
    emit("state", state())
    return entry.operation
  }
  // The desktop can show the local agreement before loading a session or starting background work.
  if (!deferActivation)
    initializeAccount()
  function activate() {
    if (activated || stopping || !server.listening)
      return
    initializeAccount()
    if (savedSession?.cookie)
      restoreSession().catch(error => log?.error(error, { source: "server" }))
  }
  function json(res, status, body) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    })
    res.end(JSON.stringify(body))
  }
  const requestLimit = route =>
    (route.startsWith("/api/ai/chat")
      ? 110
      : route === "/api/ai/solve"
        ? 17
        : 2) * 1024 * 1024
  async function body(req, limit) {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit)
        throw new PlatformError("请求数据过大")
      chunks.push(chunk)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString() || "{}")
    }
    catch {
      throw new PlatformError("JSON 格式不正确")
    }
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    if (
      req.headers.host !== new URL(origin).host
      || (req.headers.origin && req.headers.origin !== origin)
      || req.headers["sec-fetch-site"] === "cross-site"
    ) {
      return json(res, 403, { error: "仅允许本机页面访问" })
    }
    let url
    try {
      url = new URL(req.url, origin)
    }
    catch {
      return json(res, 400, { error: "请求地址无效" })
    }
    if (!activated && url.pathname.startsWith("/api/"))
      return json(res, 403, { error: "请先同意使用须知与软件许可协议", code: 403 })
    const started = Date.now()
    let failureCode, lessonCounts, searchStatus
    if (url.pathname.startsWith("/api/")) {
      res.once("finish", () =>
        log?.write("api.complete", {
          route: url.pathname,
          method: req.method,
          status: res.statusCode,
          duration_ms: Date.now() - started,
          code: failureCode,
          search_status: searchStatus,
          ...lessonCounts,
        }))
    }
    try {
      if (url.pathname === "/api/bootstrap" && req.method === "GET") {
        return json(res, 200, {
          app: "pojing-rain-classroom",
          token,
          origin,
          standalone,
          ...state(),
        })
      }
      if (url.pathname === "/api/events" && req.method === "GET") {
        if (url.searchParams.get("key") !== token)
          return json(res, 403, { error: "请刷新页面" })
        // Snapshot every connection, including reconnects. Teacher controls can
        // change after bootstrap or while the renderer is temporarily disconnected.
        const initial = eventFrame("state", state())
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          "Connection": "keep-alive",
        })
        res.write(initial)
        peers.add(res)
        const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 25000)
        res.once("close", () => {
          clearInterval(heartbeat)
          peers.delete(res)
        })
        return
      }
      if (url.pathname.startsWith("/api/")) {
        if (req.headers["x-local-token"] !== token)
          return json(res, 403, { error: "本地会话已失效，请刷新页面" })
        if (url.pathname === "/api/speech-deployment") {
          if (req.method === "GET" && url.searchParams.get("verify") === "1")
            return json(res, 200, await speechDeployment.inspect())
          if (req.method === "GET")
            return json(res, 200, speechDeployment.status())
          if (req.method !== "POST")
            return json(res, 405, { error: "不支持的请求方法" })
          const { action, revision } = await body(req, 4096)
          const state = speechDeployment.status()
          if (revision !== undefined && revision !== state.revision)
            return json(res, 200, state)
          if (action === "deploy")
            return json(res, 200, speechDeployment.deploy())
          if (action === "skip")
            return json(res, 200, speechDeployment.skip())
          return json(res, 400, { error: "未知的部署操作" })
        }
        const requestOwner = active.profile?.id
        const requestEpoch = active.epoch
        const requestLesson = active.lesson
        const requestSocket = active.ws
        if (req.method === "GET" && url.pathname === "/api/account/avatar") {
          if (!active.profile)
            return json(res, 200, { data: null })
          const source = active
          const epoch = source.epoch
          const { id, avatar } = source.profile
          const current = () =>
            source.epoch === epoch && source.profile?.id === id && source.profile.avatar === avatar
          const data
            = url.searchParams.get("refresh") === "1"
              ? await accountAvatar.refresh({ id, avatar }, current)
              : accountAvatar.cached(id)
          return json(res, 200, {
            data: current()
              ? data
              : null,
          })
        }
        if (req.method === "GET" && url.pathname === "/api/ai/chats") {
          active.requireLogin()
          const owner = active.profile.id
          const epoch = active.epoch
          const threads = await chatHistory.load(owner)
          if (active.epoch !== epoch || active.profile?.id !== owner)
            return json(res, 409, { error: "账号已切换，请重新加载会话" })
          return json(res, 200, { threads })
        }
        if (req.method === "GET" && url.pathname === "/api/ai/source-icon") {
          active.requireLogin()
          return json(res, 200, {
            data: await require("./lib/chat-images.cjs").resolveFavicon(
              url.searchParams.get("site"),
            ),
          })
        }
        if (req.method === "GET" && url.pathname === "/api/state")
          return json(res, 200, state())
        if (req.method === "GET" && url.pathname === "/api/courses")
          return json(res, 200, { courses: await require("./lib/courses.cjs").loadCourses(active) })
        if (req.method === "GET" && url.pathname === "/api/homework") {
          const session = homeworkRunner.syncSession()
          const list = await homework.scan(active, {
            force: url.searchParams.get("refresh") === "1",
          })
          if (
            active.profile?.id !== requestOwner
            || active.epoch !== requestEpoch
            || session !== homeworkRunner.syncSession()
          ) {
            throw new PlatformError("账号已切换", 409)
          }
          return json(res, 200, {
            ...list,
            existingIds: homeworkRunner.observe(list, session),
          })
        }
        if (req.method === "GET" && url.pathname === "/api/homework/history") {
          return json(
            res,
            200,
            await homework.history(active, { force: url.searchParams.get("refresh") === "1" }),
          )
        }
        if (req.method === "GET" && url.pathname === "/api/homework/preview") {
          const item = await homework.findItem(active, String(url.searchParams.get("id") || ""), {
            historical: url.searchParams.get("history") === "1",
          })
          if (active.profile?.id !== requestOwner || active.epoch !== requestEpoch)
            throw new PlatformError("账号已切换", 409)
          if (!item)
            throw new PlatformError("未找到这份作业，请刷新", 404)
          const result = await require("./lib/homework-read.cjs").readHomeworkStep(
            homeworkRunner.preview(item, { refresh: url.searchParams.get("refresh") === "1" }),
            45000,
            "读取题目超时，请稍后重试",
          )
          if (examNumber(item))
            result.examId = examNumber(item)
          if (!res.destroyed)
            return json(res, 200, result)
          return
        }
        if (req.method === "GET" && url.pathname === "/api/homework/target") {
          return json(
            res,
            200,
            await homework.target(active, String(url.searchParams.get("id") || ""), {
              historical: url.searchParams.get("history") === "1",
            }),
          )
        }
        if (req.method === "GET" && url.pathname === "/api/homework/answers")
          return json(res, 200, homeworkRunner.answers(String(url.searchParams.get("id") || "")))
        if (req.method === "GET" && url.pathname === "/api/homework/jobs") {
          const source = active
          const owner = source.profile?.id
          const epoch = source.epoch
          const background = url.searchParams.get("background") === "1"
          if (url.searchParams.get("local") !== "1") {
            if (background)
              homeworkRunner.syncCompleted().catch(() => {})
            else await homeworkRunner.syncCompleted()
          }
          if (source.profile?.id !== owner || source.epoch !== epoch)
            return json(res, 409, { error: "账号已切换" })
          return json(res, 200, {
            jobs: homeworkRunner.status(),
            scheduledStart: homeworkRunner.hasScheduledStart(),
          })
        }
        if (req.method === "GET" && url.pathname === "/api/notifications/detail") {
          return json(
            res,
            200,
            await active.courseNoticeDetail(
              url.searchParams.get("id") || "",
              url.searchParams.get("title") || "",
            ),
          )
        }
        if (req.method === "GET" && url.pathname === "/api/lessons") {
          const lessons = await active.lessons({ discover: true })
          lessonCounts = {
            live_count: lessons.length,
            joined_count: lessons.filter(lesson => lesson.rawJoined).length,
            course_log_count: lessons.filter(lesson => lesson.source === "course-log").length,
          }
          return json(res, 200, {
            lessons,
            notices: active.publicCourseNotices(),
          })
        }
        if (req.method !== "POST")
          return json(res, 405, { error: "不支持的请求方法" })
        const input = await body(req, requestLimit(url.pathname))
        let result = {}
        if (
          /^\/api\/ai\/(?:config|select|delete|test|chat|chat-title|chat-stream)$/.test(
            url.pathname,
          )
          && (active.profile?.id !== requestOwner
            || active.epoch !== requestEpoch
            || (input.owner !== undefined && String(input.owner) !== String(requestOwner))
            || (url.pathname === "/api/ai/delete" && input.owner === undefined))
        ) {
          return json(res, 409, { error: "账号已切换，请重新选择连接", code: 409 })
        }
        if (aiReadOnly && /^\/api\/ai\/(?:config|select|delete|test|chat|chat-title|chat-stream|solve)$/.test(url.pathname))
          return json(res, 503, { error: "无法读取本机 API 设置，请检查文件占用后重启破镜" })
        const sameRequestAccount = () =>
          !clearingSession
          && !!requestOwner
          && input?.owner === requestOwner
          && active.profile?.id === requestOwner
          && active.epoch === requestEpoch
        const sameLesson = () =>
          sameRequestAccount()
          && !!requestLesson
          && active.lesson === requestLesson
          && input.lessonId === requestLesson.id
        const currentRoom = () => sameLesson() && active.ws === requestSocket
        const currentQuestion = () =>
          requestLesson?.problems?.find(item => item.id === String(input?.problemId))
        if (
          url.pathname.startsWith("/api/homework/")
          && (active.profile?.id !== requestOwner
            || active.epoch !== requestEpoch
            || (input.owner !== undefined && String(input.owner) !== String(requestOwner)))
        ) {
          return json(res, 409, { error: "账号已切换，请重新选择作业" })
        }
        if (homeworkReadOnly && url.pathname.startsWith("/api/homework/"))
          return json(res, 503, { error: "本机作业记录读取失败，请在官方页面作答或重启破镜" })
        if (standalone && url.pathname === "/api/shutdown") {
          json(res, 200, { stopped: true })
          setTimeout(() => {
            persistSession()
            stopping = true
            active.logout()
            for (const peer of peers) peer.end()
            server.close()
            server.closeAllConnections()
          }, 100)
          return
        }
        if (url.pathname === "/api/login/cancel") {
          active.cancelLogin()
          return json(res, 200, {})
        }
        if (url.pathname === "/api/checkin") {
          // Platform serializes and coalesces check-ins. Keep manual entry and
          // logout available while an automatic request is waiting for its turn.
          if (!sameRequestAccount())
            return json(res, 409, { error: "当前账号已切换", code: 409 })
          try {
            await active.checkin(String(input.id ?? ""), {
              eligible() {
                const latest = getAutomationSettings()
                return !stopping && !clearingSession && (!latest || (
                  latest.automation !== false
                  && latest.checkin === "immediate"
                  && !!latest.delayedCheckin === !!input.delayed
                ))
              },
            })
            return json(res, 200, { accepted: true })
          }
          catch (error) {
            if (!error.checkinCancelled)
              throw error
            return json(res, 200, { accepted: false, cancelled: true })
          }
        }
        if (url.pathname === "/api/session/check") {
          // Verification is coalesced by Platform. Do not hold the mutation lock:
          // an explicit logout must be able to invalidate an in-flight recovery.
          const owner = active.profile?.id || lastVerifiedOwner
          if (!sessionRestore.pending && !owner)
            active.requireLogin()
          if (requestEpoch !== active.epoch || (input.owner !== undefined && input.owner !== owner))
            return json(res, 409, { error: "账号已切换，请刷新登录状态" })
          result = await verifySession()
          if (
            stopping
            || !active.profile
            || result.profile !== active.profile
            || (owner && active.profile.id !== owner)
          ) {
            return json(res, 409, { error: "账号已切换，请刷新登录状态" })
          }
          sessionRestore.pending = false
          clearTimeout(restoreTimer)
          emit("state", state())
          return json(res, 200, result)
        }
        if (active.profile && ["/api/login/qr", "/api/login/poll"].includes(url.pathname)) {
          return json(res, 409, { error: "请先退出当前账号再重新扫码", code: 409 })
        }
        if (url.pathname === "/api/login/poll") {
          const result = await active.poll()
          homeworkRunner.syncSession()
          return json(res, 200, result)
        }
        if (url.pathname === "/api/courses/pin") {
          const source = active
          const owner = source.profile?.id
          const epoch = source.epoch
          const operation = pinQueue.then(() => {
            if (active.profile?.id !== owner || active.epoch !== epoch)
              throw new PlatformError("账号已切换，未置顶")
            return require("./lib/courses.cjs").setCoursePinned(source, input.id, input.pinned)
          })
          pinQueue = operation.catch(() => {})
          return json(res, 200, await operation)
        }
        if (url.pathname === "/api/ai/chats/save") {
          active.requireLogin()
          if (!sameRequestAccount())
            return json(res, 409, { error: "登录状态已变化，未保存对话" })
          const result = await chatHistory.save(requestOwner, input.threads)
          // A successful write for the previous login cannot authorize a
          // pending send or exit in the new one, even for the same account.
          if (!sameRequestAccount())
            return json(res, 409, { error: "登录状态已变化，请重新核对对话" })
          return json(res, 200, result)
        }
        if (url.pathname === "/api/ai/chat-attachment") {
          active.requireLogin()
          return json(
            res,
            200,
            await require("./lib/chat-attachments.cjs").prepareAttachment(input),
          )
        }
        if (url.pathname === "/api/ai/chat-slide")
          return json(res, 200, await attachClassroomSlide(active, input))
        if (url.pathname === "/api/ai/chat-image") {
          active.requireLogin()
          if (!sameRequestAccount())
            return json(res, 409, { error: "账号已切换，图片未保存" })
          const controller = new AbortController()
          const checkAccount = () => {
            if (!sameRequestAccount())
              controller.abort()
          }
          active.on("state", checkAccount)
          res.once("close", () => controller.abort())
          try {
            const data = await require("./lib/chat-images.cjs").resolveImage(input.url, {
              signal: controller.signal,
            })
            if (!sameRequestAccount())
              return json(res, 409, { error: "账号已切换，图片未保存" })
            return json(res, 200, { data })
          }
          catch (error) {
            if (res.destroyed)
              return
            if (controller.signal.aborted)
              return json(res, 409, { error: "账号已切换，图片未保存" })
            throw error
          }
          finally {
            active.off("state", checkAccount)
          }
        }
        if (url.pathname === "/api/ai/chat-title" || url.pathname === "/api/ai/chat-stream") {
          active.requireLogin()
          syncAccount()
          const source = active
          const owner = source.profile.id
          const epoch = source.epoch
          const sameAccount = () => source.profile?.id === owner && source.epoch === epoch
          const titleRequest = url.pathname === "/api/ai/chat-title"
          const current = connections.current()
          const expected = input.expectedConnection
          const useDefault = !titleRequest && !input.connectionId && expected === undefined
          const selected = useDefault
            ? current.config
            : current.items.get(String(input.connectionId))
          // A connection edit can keep the ID but point at a different
          // provider. Use only the saved configuration to contact the model.
          if (expected !== undefined && (!selected || expected?.url !== selected.url || expected?.model !== selected.model)) {
            return json(res, 409, { connectionChanged: true, error: "模型连接已变化，未发送问题，请核对后重试" })
          }
          if (!selected)
            throw new Error("请选择模型")
          const client = new (require("./lib/ai.cjs").AI)(current.fetcher)
          client.configure(selected)
          if (titleRequest) {
            const title = await client.complete([
              {
                role: "system",
                content:
                  "将用户问题概括为简短的会话标题，最多12个汉字或6个英文单词，只返回标题，不回答问题，不加引号。",
              },
              {
                role: "user",
                content: String(input.question || "").slice(0, 1500),
              },
            ])
            if (!sameAccount())
              throw new Error("账号已切换")
            return json(res, 200, {
              title: title
                .replace(/[\r\n]/g, " ")
                .replace(/^["“]|["”]$/g, "")
                .slice(0, 60),
            })
          }
          const controller = new AbortController()
          const accountChanged = () => {
            if (!sameAccount())
              controller.abort()
          }
          source.on("state", accountChanged)
          res.on("close", () => {
            if (!res.writableEnded)
              controller.abort()
          })
          res.writeHead(200, {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
          })
          const send = (value) => {
            if (!sameAccount()) {
              controller.abort()
              return
            }
            if (!res.destroyed)
              res.write(`${JSON.stringify(value)}\n`)
          }
          streaming++
          try {
            const result = await client.chatStream(input.messages, {
              latestRequest: input.latestRequest,
              webSearch: input.webSearch === true,
              search: webSearch,
              signal: controller.signal,
              onProgress: progress => send({ progress }),
              onDelta: delta => send({ delta }),
              onImages: images => send({ images }),
            })
            if (result.searches?.length) {
              const sources = require("./lib/chat-tools.cjs").sourcesForReply(
                result.searches,
                result.finalReply,
              )
              if (sources.length) {
                send({
                  sources: sources.map(({ title, url }) => ({ title, url })),
                })
              }
            }
            send({
              done: true,
              completedAt: Date.now(),
            })
          }
          catch (error) {
            if (!controller.signal.aborted) {
              send({
                error: error.message || "生成失败",
                ...(error.modelStatus === 413
                  ? { requestTooLarge: true }
                  : {}),
              })
            }
          }
          finally {
            streaming--
            source.off("state", accountChanged)
            res.end()
          }
          return
        }
        if (url.pathname === "/api/ai/solve") {
          const problem
            = currentRoom()
              && classroomQuestions(active.publicLesson()).find(
                item => item.id === String(input.problemId),
              )
          if (
            !problem
            || currentQuestion()?.dt !== input.dt
            || problem.questionRevision !== input.questionRevision
          ) {
            return json(res, 409, { error: "账号、课堂或题目已切换，请重新选择题目" })
          }
          const result = await solveClassroom(input, problem)
          searchStatus = result.searchStatus
          return json(res, 200, result)
        }
        if (url.pathname === "/api/ai/test") {
          syncAccount()
          const source = active
          const owner = active.profile?.id
          const epoch = source.epoch
          const connection = connections.current()
          const controller = new AbortController()
          const { signal } = controller
          const stale = () => active.profile?.id !== owner || source.epoch !== epoch
          const stopIfStale = () => {
            if (stale())
              controller.abort()
          }
          const stop = () => controller.abort()
          source.on("state", stopIfStale)
          res.on("close", stop)
          let result
          try {
            const draft = Object.keys(input).some(key => key !== "owner")
              ? input
              : null
            result
              = draft || connection.group(connection.activeId).length > 1
                ? await connection.testConnection(draft, { signal })
                : await connection.test({ signal })
          }
          catch (error) {
            if (res.destroyed)
              return
            if (!stale())
              throw error
          }
          finally {
            source.off("state", stopIfStale)
            res.off("close", stop)
          }
          if (stale())
            return json(res, 409, { error: "账号已切换，请重新选择连接", code: 409 })
          return json(res, 200, result)
        }
        if (url.pathname === "/api/homework/explanation") {
          const source = active
          const owner = source.profile?.id
          const epoch = source.epoch
          const item = await homework.findItem(source, input.id, {
            historical: input.historical === true,
          })
          if (source.profile?.id !== owner || source.epoch !== epoch)
            throw new PlatformError("账号已切换")
          if (!item)
            throw new PlatformError("未找到这份作业")
          if (!res.destroyed) {
            return json(res, 200, {
              job: homeworkRunner.requestExplanation(item),
            })
          }
          return
        }
        if (url.pathname === "/api/homework/cancel") {
          if (input.retryAt !== undefined && (!requestOwner || input.owner === undefined))
            return json(res, 409, { error: "请重新选择作业" })
          return json(res, 200, {
            jobs: homeworkRunner.cancel(String(input.id), { retryAt: input.retryAt }),
          })
        }
        if (url.pathname === "/api/homework/manual") {
          if (!requestOwner || String(input.owner) !== String(requestOwner))
            throw new PlatformError("请重新选择作业", 409)
          const item = await homework.findItem(active, String(input.id))
          if (active.profile?.id !== requestOwner || active.epoch !== requestEpoch)
            throw new PlatformError("账号已切换", 409)
          if (!item)
            throw new PlatformError("未找到这份作业，请刷新", 404)
          homeworkRunner.selectManual(item)
          const target = await homework.target(active, item.id)
          if (active.profile?.id !== requestOwner || active.epoch !== requestEpoch)
            throw new PlatformError("账号已切换", 409)
          return json(res, 200, target)
        }
        if (url.pathname === "/api/homework/takeover")
          return json(res, 410, { error: "手动作答的作业不会被接管", code: 410 })
        const homeworkWrite = /^\/api\/homework\/(?:start|retry|begin|adopt|generate|submit)$/.test(
          url.pathname,
        )
        const homeworkKey = homeworkWrite
          ? `${String(active.profile?.id)}:${String(input.id)}`
          : null
        if (homeworkWrite) {
          if (homeworkWrites.has(homeworkKey))
            return json(res, 409, { error: "这份作业正在处理，请查看进度详情" })
          homeworkWrites.add(homeworkKey)
        }
        else {
          if (mutation)
            return json(res, 409, { error: "操作进行中，请稍候" })
          mutation = true
        }
        try {
          switch (url.pathname) {
            case "/api/homework/begin":
            case "/api/homework/adopt":
            case "/api/homework/generate":
            case "/api/homework/submit": {
              if (!requestOwner || input.owner !== requestOwner)
                throw new PlatformError("请重新选择作业", 409)
              const action = url.pathname.split("/").at(-1)
              if (
                action === "submit"
                && (input.confirmed !== true || typeof input.revision !== "string" || !input.revision)
              ) {
                throw new PlatformError("请重新打开详情并确认交卷", 409)
              }
              if (
                action === "adopt"
                && ((input.overwrite !== undefined && typeof input.overwrite !== "boolean")
                  || (input.overwrite === true
                    && (typeof input.revision !== "string" || !input.revision)))
              ) {
                throw new PlatformError("请重新接管并确认覆盖", 409)
              }
              const item = await homework.findItem(active, String(input.id))
              const check = () => {
                if (active.profile?.id !== requestOwner || active.epoch !== requestEpoch)
                  throw new PlatformError("账号已切换，请重新选择作业", 409)
              }
              check()
              if (!item)
                throw new PlatformError("未找到这份作业，请刷新", 404)
              if (input.examId && input.examId !== examNumber(item))
                throw new PlatformError("关联试卷已变化，请刷新作业并重新核对", 409)
              if (res.destroyed)
                return
              const job
                = action === "submit"
                  ? await homeworkRunner.turnIn(item, input.entries, input.revision)
                  : action === "adopt"
                    ? await homeworkRunner.adopt(item, {
                        overwrite: input.overwrite,
                        revision: input.revision,
                      })
                    : action === "generate"
                      ? await homeworkRunner.generate(item, { revision: input.revision })
                      : await homeworkRunner.requestStart(item, { useAI: false, interactive: true })
              check()
              result = { job }
              break
            }
            case "/api/homework/start": {
              const source = active
              const owner = source.profile?.id
              const epoch = source.epoch
              const list = await homework.scan(source)
              if (source.profile?.id !== owner || source.epoch !== epoch)
                throw new PlatformError("账号已切换，请重新选择作业", 409)
              const item = list.items.find(i => i.id === String(input.id))
              if (!item)
                throw new PlatformError("未找到这份待完成作业")
              result = {
                job: await homeworkRunner.requestStart(item, {
                  useAI: input.ai === true,
                  interactive: true,
                }),
              }
              break
            }
            case "/api/homework/confirm-start":
            case "/api/homework/defer-start":
            case "/api/homework/review-shown":
            case "/api/homework/review":
            case "/api/homework/save-retained":
              return json(res, 410, { error: "操作已更新，请刷新作业详情", code: 410 })
            case "/api/homework/retry":
              result = {
                jobs: await homeworkRunner.retry(String(input.id), { revision: input.revision }),
              }
              break
            case "/api/ai/config":
              syncAccount()
              result = connections.commit(bank => bank.save(input), onAIConfig)
              break
            case "/api/ai/chat": {
              syncAccount()
              const owner = active.profile?.id
              if (!owner)
                throw new PlatformError("请先登录")
              result = await connections.current().chat(input.messages)
              if (active.profile?.id !== owner)
                throw new PlatformError("账号已切换，结果不再显示")
              break
            }
            case "/api/ai/delete":
              syncAccount()
              result = connections.commit(bank => bank.remove(String(input.id)), onAIConfig)
              break
            case "/api/ai/select":
              syncAccount()
              result = connections.commit(bank => bank.select(input.id), onAIConfig)
              break
            case "/api/login/qr":
              cancelRestore()
              lastVerifiedOwner = null
              selectLoginOrigin(input.rainOrigin)
              result = await active.qr()
              break
            case "/api/logout":
              if (
                input.owner !== undefined
                && (input.owner !== (active.profile?.id || lastVerifiedOwner)
                  || active.epoch !== requestEpoch)
              ) {
                return json(res, 409, { error: "账号已切换，请重新确认退出登录" })
              }
              result = await clearLogin()
              break
            case "/api/enter":
              if (!sameRequestAccount())
                throw new PlatformError("当前账号已切换", 409)
              await active.enter(String(input.id ?? ""), { followTeacher: input.followTeacher })
              result = state()
              break
            case "/api/room/refresh": {
              const source = active
              const lesson = source.lesson
              if (
                !requestOwner
                || input.owner !== requestOwner
                || source.profile?.id !== requestOwner
                || source.epoch !== requestEpoch
                || !lesson
                || lesson.id !== String(input.id)
              ) {
                throw new PlatformError("当前账号或课堂已切换", 409)
              }
              await source.retryClassroom()
              if (
                source.lesson !== lesson
                || source.profile?.id !== requestOwner
                || source.epoch !== requestEpoch
              ) {
                throw new PlatformError("当前账号或课堂已切换", 409)
              }
              result = state()
              break
            }
            case "/api/room/follow":
              if (!sameLesson())
                return json(res, 409, { error: "当前账号或课堂已切换，未更改跟随设置" })
              if (typeof input.followTeacher !== "boolean")
                return json(res, 400, { error: "跟随设置无效" })
              active.lesson.followTeacher = input.followTeacher
              result = { saved: true }
              break
            case "/api/presentation":
              if (!sameLesson())
                return json(res, 409, { error: "当前账号或课堂已切换，未切换课件" })
              result = { slides: await active.presentation(String(input.id ?? ""), { following: input.following === true }) }
              break
            case "/api/leave":
              if (!sameLesson())
                return json(res, 409, { error: "当前账号或课堂已切换，未退出课堂" })
              active.disconnect({ emit: false })
              active.lesson = null
              clearObsoleteSubmissions()
              result = state()
              break
            case "/api/classroom/danmu":
            case "/api/classroom/contribution": {
              const danmu = url.pathname === "/api/classroom/danmu"
              if (!currentRoom()) {
                return json(res, 409, {
                  error: `账号或课堂已切换，未发送${danmu ? "弹幕" : "投稿"}`,
                })
              }
              if (
                danmu
                && (!input.presentationId
                  || input.presentationId
                  !== (requestLesson.teacherPresentationId || requestLesson.presentationId))
              ) {
                return json(res, 409, { error: "课件已切换或尚未同步，未发送弹幕" })
              }
              result = await (danmu
                ? active.sendDanmu(input.content)
                : active.contribute(input.content))
              break
            }
            case "/api/answer": {
              const question = currentQuestion()
              if (
                !currentRoom()
                || !question
                || question.dt !== input.dt
                || question.questionRevision !== input.questionRevision
              ) {
                return json(res, 409, { error: "账号、课堂或题目已切换，未发送答案" })
              }
              result = await active.answer({ ...input, retry: input.retry === true })
              break
            }
            default:
              return json(res, 404, { error: "接口不存在" })
          }
          if (homeworkWrite && (active.profile?.id !== requestOwner || active.epoch !== requestEpoch))
            throw new PlatformError("账号已切换，请重新选择作业", 409)
          emit("state", state())
          return json(res, 200, result)
        }
        finally {
          if (homeworkWrite)
            homeworkWrites.delete(homeworkKey)
          else mutation = false
        }
      }
      if (req.method !== "GET")
        return json(res, 405, { error: "不支持的请求方法" })
      if (FONT_FILES.has(url.pathname)) {
        const data = await fs.promises.readFile(path.join(ROOT, "public", url.pathname))
        res.writeHead(200, {
          "Content-Type": "font/woff2",
          "Content-Length": data.length,
          "Cross-Origin-Resource-Policy": "same-origin",
          "Cache-Control": "private, max-age=3600",
        })
        return res.end(data)
      }
      const files = {
        "/katex.min.js": "../node_modules/katex/dist/katex.min.js",
        "/purify.min.js": "../node_modules/dompurify/dist/purify.min.js",
        "/": "index.html",
        "/app.js": "app.js",
        "/chat-view.js": "chat-view.js",
        "/chat-progress.js": "chat-progress.js",
        "/chat-files.js": "chat-files.js",
        "/settings.js": "settings.js",
        "/updates.js": "updates.js",
        "/speech-deployment.js": "speech-deployment.js",
        "/ai-policy.js": "ai-policy.js",
        "/form-validation.js": "form-validation.js",
        "/notice.js": "notice.js",
        "/ui-motion.js": "ui-motion.js",
        "/homework-paper.js": "homework-paper.js",
        "/acrylic.js": "acrylic.js",
        "/course-pins.js": "course-pins.js",
        "/checkin-schedule.js": "checkin-schedule.js",
        "/classroom-questions.js": "classroom-questions.js",
        "/classroom-messages.js": "classroom-messages.js",
        "/selects.js": "selects.js",
        "/style.css": "style.css",
        "/study.css": "study.css",
        "/conversation.css": "conversation.css",
      }
      const license = url.pathname === "/license.txt"
      const file = license ? "../LICENSE" : files[url.pathname]
      if (!file)
        return json(res, 404, { error: "文件不存在" })
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      )
      const type = license
        ? "text/plain"
        : { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" }[
            path.extname(file)
          ]
      const assetsRoot = file.startsWith("../node_modules/")
        ? require("./lib/runtime.cjs").base
        : ROOT
      const bytes = await fs.promises
        .readFile(path.join(assetsRoot, "public", file))
        .catch((error) => {
          if (error.code === "ENOENT")
            throw new PlatformError("程序资源缺失，请重新安装破镜", 404)
          throw error
        })
      res.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" })
      res.end(bytes)
    }
    catch (e) {
      failureCode = e.code
      if (url.pathname === "/api/ai/solve")
        searchStatus = e.searchStatus
      log?.error(e, { source: "server" })
      if (e.code === 429 && Number.isFinite(e.retryAt)) {
        res.setHeader(
          "Retry-After",
          String(Math.max(1, Math.ceil((e.retryAt - Date.now()) / 1000))),
        )
      }
      json(res, [401, 403, 404, 429].includes(e.code)
        ? e.code
        : 400, {
        error: e.message || "操作失败",
        code: e.code ?? -1,
        ...(Number.isFinite(e.retryAt)
          ? { retryAt: e.retryAt }
          : {}),
        ...(e.checkinFailed
          ? { checkinFailed: true }
          : {}),
        ...(e.unconfirmed
          ? { unconfirmed: true }
          : {}),
        ...(searchStatus
          ? { searchStatus }
          : {}),
      })
    }
  })
  server.on("close", () => {
    if (!activated) {
      stopping = true
      return
    }
    clearTimeout(restoreTimer)
    for (const timer of classroomSubmitTimers.keys()) clearTimeout(timer)
    classroomSubmitTimers.clear()
    homeworkRunner.close()
    speechDeployment.close()
    persistSession()
    stopping = true
    active.logout()
    for (const peer of peers) peer.end()
  })
  async function observeExamUrl(url) {
    if (!activated || stopping)
      return
    const added = await homework.observeExam(active, url)
    if (added)
      emit("homework-update", {})
  }
  async function start() {
    if (!deferActivation && savedSession?.cookie)
      await restoreSession()
    return new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, "127.0.0.1", () => {
        origin = `http://127.0.0.1:${server.address().port}`
        resolve(origin)
      })
    })
  }
  return {
    server,
    canRestart,
    flushPendingSaves,
    observeExamUrl,
    examSession: (id, activity) => homeworkRunner?.examSession(id, activity),
    start,
    activate,
    state,
  }
}
if (standalone) {
  Promise.resolve()
    .then(() =>
      createServer({
        port: localPort(),
      }).start(),
    )
    .then((origin) => {
      console.log(`破镜 ${origin}`)
      console.log("凭据仅保存在内存中，按 Ctrl+C 停止服务。")
      if (process.argv.includes("--open")) {
        require("node:child_process").spawn(
          "rundll32.exe",
          ["url.dll,FileProtocolHandler", origin],
          { windowsHide: true, stdio: "ignore" },
        )
      }
    })
    .catch((error) => {
      console.error(`启动失败：${error.message}`)
      process.exitCode = 1
    })
}
module.exports = { createServer }
