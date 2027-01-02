const { EventEmitter } = require("node:events")
const WebSocket = require("./runtime.cjs").fromBase("ws")
const crypto = require("node:crypto")
const { inspectReceipt, httpBody } = require("./api-receipt.cjs")
const { classroomFrame, presentationId: eventPresentation } = require("./classroom-timeline.cjs")
const { noticeText, noticeDescription } = require("./notice-text.cjs")
const { DEFAULT_ORIGIN: BASE, rainOrigin, scopedAccountId } = require("./rain-node.cjs")
const { createRequestGate } = require("./request-gate.cjs")
// Send protocol compatibility fields only. Device details are not needed here.
const APP_HEADERS = {
  "user-agent": "Android",
  "buildnumber": "1610",
  "xtua": "client=app&tag=1.3.3&platform=Android",
  "xtbz": "ykt",
  "x-client": "app",
}
class PlatformError extends Error {
  constructor(message, code = -1) {
    super(message)
    this.code = code
  }
}
const ANSWER_SYNC_INTERVAL = 5000
const ANSWER_SYNC_AFTER_CLOSE = 30000
function cleanText(value) {
  return String(value ?? "")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => {
      const v = n[0].toLowerCase() === "x"
        ? Number.parseInt(n.slice(1), 16)
        : Number(n)
      return Number.isInteger(v) && v >= 0 && v <= 0x10FFFF
        ? String.fromCodePoint(v)
        : ""
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&apos;/gi, "'")
    .replace(/<(audio|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u200B\uFEFF]/g, "")
    .trim()
}
function submittedAnswer(type, result, options = []) {
  const value = result?.result ?? result?.answer ?? result
  if ([1, 2, 3].includes(type)) {
    const hasLabel = label => options.some(option => option.label === label)
    let values = Array.isArray(value)
      ? value
      : [value]
    if (typeof value === "string") {
      const answer = value.trim()
      if (!hasLabel(value) && !hasLabel(answer)) {
        if (answer.includes(",")) {
          values = answer.split(",")
        }
        else if (
          type !== 1
          && /^[A-Z]+$/i.test(answer)
          && (!options.length || [...answer].every(hasLabel))
        ) {
          values = [...answer]
        }
      }
    }
    const choices = values
      .filter(answer => typeof answer === "string" && answer.trim())
      .map(answer => (hasLabel(answer)
        ? answer
        : answer.trim()))
    return choices.length ? choices : undefined
  }
  if (type === 4) {
    if (Array.isArray(value))
      return value.map(item => String(item ?? ""))
    if (value && typeof value === "object") {
      return Object.keys(value)
        .filter(key => /^\d+$/.test(key))
        .sort((a, b) => Number(a) - Number(b))
        .map(key => String(value[key] ?? ""))
    }
    return typeof value === "string"
      ? [value]
      : undefined
  }
  if (type === 5) {
    return typeof value === "string"
      ? value
      : typeof value?.content === "string"
        ? value.content
        : undefined
  }
}
function normalizeProblem(raw = {}) {
  const nested = raw.Problem ?? raw.problem ?? raw
  const p = {
    ...raw,
    ...nested,
    ...nested.content,
    ...nested.Content,
  }
  const types = {
    singlechoice: 1,
    single: 1,
    multiplechoice: 2,
    multiple: 2,
    polling: 3,
    anonymouspolling: 3,
    fillblank: 4,
    shortanswer: 5,
  }
  const type
    = [
      p.problemType,
      p.problem_type,
      p.ProblemType,
      p.Type,
      p.type,
    ]
      .map(v => types[String(v).replace(/[ _-]/g, "").toLowerCase()] ?? Number(v))
      .find(v => [1, 2, 3, 4, 5].includes(v)) || 0
  const dt = Number(p.dt ?? p.time) || Date.now()
  const rawOptions = p.bullets ?? p.Bullets ?? p.options ?? p.Options ?? []
  const bullets = Array.isArray(rawOptions)
    ? rawOptions
    : Number.isInteger(Number(rawOptions)) && Number(rawOptions) > 0 && Number(rawOptions) <= 26
      ? Array.from(
          {
            length: Number(rawOptions),
          },
          () => ({}),
        )
      : []
  const options = bullets.map((x, i) =>
    typeof x === "string"
      ? {
          label: String.fromCharCode(65 + i),
          content: cleanText(x),
        }
      : {
          label: String(x?.key ?? x?.label ?? String.fromCharCode(65 + i)),
          content: cleanText(x?.value ?? x?.content ?? ""),
        },
  )
  const blanks = Number(p.blankCount ?? p.BlankCount ?? p.Bullets ?? p.bullets)
  const result = p.Result ?? p.user_answer ?? p.my_answer ?? p.result ?? p.submittedAnswer
  const submitted
    = !!p.isSubmitted
      || !!p.submitted
      || p.isCompleted === true
      || (Array.isArray(result)
        ? result.length > 0
        : result && typeof result === "object"
          ? Object.keys(result).length > 0
          : result !== null && result !== undefined && result !== "" && result !== false)
  return {
    id: String(p.prob ?? p.problemid ?? p.problemId ?? p.ProblemID ?? p.problem_id ?? p.id ?? ""),
    type,
    title: cleanText(p.title ?? p.Title ?? "随堂题目"),
    body: cleanText(
      p.body ?? p.Body ?? (typeof p.content === "string"
        ? p.content
        : undefined) ?? p.stem ?? "",
    ),
    options,
    dt: dt < 1e10
      ? dt * 1000
      : dt,
    limit: Number(p.limit ?? p.timelimit ?? 0),
    closed: !!(p.isClosed ?? p.closed),
    submitted: !!submitted,
    submittedAnswer: submitted
      ? submittedAnswer(type, result, options)
      : undefined,
    ...(type === 4 && Number.isInteger(blanks) && blanks > 0 && blanks <= 50
      ? { blankCount: blanks }
      : {}),
    ...(p.slideId
      ? {
          slideId: String(p.slideId),
        }
      : {}),
    score: p.score ?? null,
    ...(Number.isInteger(p.pageIndex)
      ? { pageIndex: p.pageIndex }
      : {}),
    ...(p.presentationId
      ? {
          presentationId: String(p.presentationId),
        }
      : {}),
    ...(p.cover
      ? { cover: p.cover }
      : {}),
  }
}
function slideProblem(raw, pageIndex, presentationId, cover) {
  const problem = raw.problem ?? raw.Problem
  return problem
    ? normalizeProblem({
        ...problem,
        Result: raw.Result ?? problem.Result,
        user_answer: raw.user_answer ?? problem.user_answer,
        my_answer: raw.my_answer ?? problem.my_answer,
        pageIndex,
        presentationId,
        cover,
      })
    : null
}
// Only an unanswered image-only question relies on its picture for identity.
// The CDN host and temporary signature may rotate on every deck read.
function questionImagePath(problem) {
  if (
    !problem.cover
    || problem.submitted
    || problem.body
    || problem.options?.some(option => option.content)
  ) {
    return ""
  }
  try {
    return new URL(problem.cover, "https://qn-scd1.yuketang.cn/").pathname
  }
  catch {
    return ""
  }
}
// A preview often starts with only a choice count. A timestamp or the arrival
// of a missing field cannot identify a new question.
function differentQuestion(a, b) {
  const changed = (x, y) => !!x && !!y && x !== y
  const changedText = (x, y) => changed(x, y) && x.replace(/\s+/g, " ") !== y.replace(/\s+/g, " ")
  if (
    changed(a.questionRevision, b.questionRevision)
    || changed(a.presentationId, b.presentationId)
    || changed(a.type, b.type)
    || changed(a.blankCount, b.blankCount)
    || changedText(a.body, b.body)
  ) {
    return true
  }
  if (changed(a.cover, b.cover) && changed(questionImagePath(a), questionImagePath(b)))
    return true
  if (!a.options?.length || !b.options?.length)
    return false
  return (
    a.options.length !== b.options.length
    || a.options.some((option) => {
      const other = b.options.find(item => item.label === option.label)
      return !other || changedText(option.content, other.content)
    })
  )
}
function completeQuestion(problem, detail) {
  problem.questionRevision ??= detail.questionRevision
  problem.type ||= detail.type
  if (!problem.options?.length) {
    problem.options = detail.options || []
  }
  else if (detail.options?.length) {
    problem.options = problem.options.map(option =>
      option.content
        ? option
        : {
            ...option,
            content: detail.options.find(item => item.label === option.label)?.content || "",
          },
    )
  }
  problem.body ||= detail.body
  problem.blankCount ??= detail.blankCount
  problem.cover ||= detail.cover
  if (detail.submitted) {
    problem.submitted = true
    problem.submittedAnswer ??= detail.submittedAnswer
  }
}
function hydrateSlideProblem(problem, lesson, excludedRevision) {
  const deck = problem.presentationId || lesson.presentationId
  const visible = deck === lesson.presentationId
  const matching = visible && lesson.slides.find(slide => slide.problem?.id === problem.id)
  const detail
    = matching?.problem || lesson.questionPreviews?.get(deck)?.find(item => item.id === problem.id)
  if (
    detail
    && ((excludedRevision && detail.questionRevision === excludedRevision)
      || differentQuestion(problem, detail))
  ) {
    return problem
  }
  if (detail) {
    completeQuestion(problem, detail)
    problem.pageIndex = detail.pageIndex ?? problem.pageIndex
    problem.cover = detail.cover || problem.cover
  }
  if (!visible)
    return problem
  const slideAtId = problem.slideId
    ? lesson.slides.findIndex(slide => slide.id === problem.slideId)
    : -1
  if (!matching && slideAtId >= 0)
    problem.pageIndex = slideAtId
  problem.cover ||= matching?.cover || lesson.slides[problem.pageIndex]?.cover || ""
  return problem
}
function responseCookies(headers) {
  const separate = headers.getSetCookie?.()
  if (separate?.length)
    return separate
  const combined = headers.get("set-cookie")
  return combined
    ? combined.split(/,(?=\s*[^=;,\s]+\s*=)/)
    : []
}
function classroomReceipt(body) {
  const { consistent, failure, refused } = inspectReceipt(body)
  const reason = [
    body?.msg,
    body?.message,
    body?.errmsg,
    body?.detail,
    body?.error,
    body?.data?.message,
  ]
    .filter(value => typeof value === "string")
    .map(value => cleanText(value).trim().slice(0, 180))
    .find(
      value =>
        value
        && !/^(?:ok|success(?:ful(?:ly)?)?|(?:操作|请求|签到|作答|回答|提交|发送|投稿)?成功)[.!。！]*$/i.test(
          value,
        ),
    )
  return {
    failure,
    reason,
    refused,
    accepted: consistent && body?.code !== undefined,
    danmu: consistent && body?.success === true,
  }
}
function validId(value) {
  return typeof value === "string"
    ? value.trim().length > 0
    : Number.isSafeInteger(value) && value > 0
}
const PROFILE_PATH = "/v/course_meta/user_info"
class Platform extends EventEmitter {
  constructor({
    origin = BASE,
    fetcher = fetch,
    requestGate = createRequestGate(),
    socketFactory = (url, opts) => new WebSocket(url, opts),
  } = {}) {
    super()
    this.requestGate = requestGate
    this.requestClientId = crypto.randomUUID()
    this.origin = rainOrigin(origin)
    this.fetcher = fetcher
    this.socketFactory = socketFactory
    this.cookies = new Map()
    this.lessonContexts = new Map()
    this.profile = null
    this.lesson = null
    this.connection = "offline"
    this.epoch = 0
    this.closed = false
    this.attempts = 0
  }

  cookie() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ")
  }

  requestScope() {
    return `${this.requestClientId}:${this.origin}:${this.epoch}`
  }

  #applyCookies(headers) {
    let changed = false
    for (const item of responseCookies(headers)) {
      const pair = item.split(";")[0]
      const index = pair.indexOf("=")
      if (index <= 0)
        continue
      const key = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (!value || /max-age\s*=\s*0(?:;|$)/i.test(item)) {
        if (this.cookies.delete(key))
          changed = true
      }
      else if (this.cookies.get(key) !== value) {
        this.cookies.set(key, value)
        changed = true
      }
      if (key === "sessionid") {
        this.sessionRevision = (this.sessionRevision || 0) + 1
        const age = item.match(/max-age\s*=\s*(-?\d+)/i)
        const expires = item.match(/expires\s*=\s*([^;]+)/i)
        this.sessionExpiresAt = age
          ? Date.now() + Number(age[1]) * 1000
          : expires
            ? Date.parse(expires[1])
            : null
      }
    }
    return changed
  }

  async request(
    path,
    { method = "GET", data, headers = {}, timeout = 15000, auth = true, signal, beforeSend } = {},
  ) {
    if (!path.startsWith("/") || path.startsWith("//"))
      throw new PlatformError("无效的接口路径")
    method = method.toUpperCase()
    const generation = this.epoch
    const origin = this.origin
    const scope = this.requestScope()
    const bypassAuth = !auth || path === PROFILE_PATH || path === "/api/v3/user/login"
    const key
      = method === "GET" && !signal
        ? crypto
            .createHash("sha256")
            .update(
              JSON.stringify([
                scope,
                path,
                this.sessionRevision || 0,
                this.cookie(),
                Object.entries(headers).sort(),
              ]),
            )
            .digest("hex")
        : null
    const result = await this.requestGate.run(
      {
        scope,
        key,
        bypassAuth,
        signal,
        priority: method !== "GET" || path === PROFILE_PATH,
        validate: () => {
          if (generation !== this.epoch || origin !== this.origin)
            throw new PlatformError("会话已切换，此次请求已取消")
          beforeSend?.(headers)
        },
      },
      async () => {
        const h = { Accept: "application/json", Referer: `${origin}/`, ...headers }
        if (auth && this.cookie())
          h.Cookie = this.cookie()
        if (data !== undefined)
          h["Content-Type"] = "application/json"
        const signals = [
          AbortSignal.timeout(timeout),
        ]
        if (signal)
          signals.push(signal)
        let response
        try {
          response = await this.fetcher(origin + path, {
            method,
            headers: h,
            body: data === undefined
              ? undefined
              : JSON.stringify(data),
            signal: AbortSignal.any(signals),
            redirect: "error",
          })
        }
        catch (error) {
          throw new PlatformError(
            error.name === "TimeoutError"
              ? "雨课堂请求超时，请重试"
              : error.name === "AbortError"
                ? "请求已取消"
                : "连接雨课堂失败，请检查节点和网络",
          )
        }
        if (generation !== this.epoch || origin !== this.origin)
          throw new PlatformError("会话已切换，此次响应已丢弃")
        if (response.status === 429)
          throw this.requestGate.rateLimited(response.headers.get("retry-after"))
        if (path === PROFILE_PATH && response.status >= 500)
          throw new PlatformError("暂时无法核对登录状态，请稍后重试", response.status)
        let body
        if (response.status !== 401) {
          try {
            body = await response.json()
          }
          catch {
            throw new PlatformError(
              "服务器返回了非 JSON 内容，可能需要在官方网页完成认证",
              response.status,
            )
          }
        }
        // Reading a streamed body can outlive a logout or a switch to another node.
        if (generation !== this.epoch || origin !== this.origin)
          throw new PlatformError("会话已切换，此次响应已丢弃", 409)
        if (Number(body?.code) === 429 || Number(body?.errcode) === 429)
          throw this.requestGate.rateLimited(response.headers.get("retry-after"))
        const unauthorized
          = response.status === 401
            || Number(body?.code) === 401
            || Number(body?.errcode) === 401
            || /^unauth(?:orized|enticated|entiated)[.!。]?$/i.test(
              String(body?.msg ?? body?.message ?? "").trim(),
            )
        if (unauthorized && auth)
          this.requestGate.pauseAuth(scope)
        if (
          !unauthorized
          && response.status >= 200
          && response.status < 300
          && path !== PROFILE_PATH
          && inspectReceipt(body).consistent
          && this.#applyCookies(response.headers)
          && this.cookies.get("sessionid")
        ) {
          this.emit("session")
        }
        if (!unauthorized && response.ok)
          this.requestGate.success()
        return {
          body,
          status: response.status,
          headers: response.headers,
          unauthorized,
        }
      },
    )
    if (generation !== this.epoch || origin !== this.origin)
      throw new PlatformError("会话已切换，此次响应已丢弃")
    if (result.unauthorized)
      return this.rejectUnauthorized(path, auth)
    return {
      body: structuredClone(result.body),
      status: result.status,
      headers: result.headers,
    }
  }

  async rejectUnauthorized(path, auth) {
    if (auth && path !== PROFILE_PATH && this.profile) {
      const result = await this.checkSession()
      if (result.recoveredFromOfficial)
        throw new PlatformError("登录已恢复，请核对上次操作的结果", 409)
      throw new PlatformError("当前课堂或接口拒绝访问，账号登录仍有效，请刷新课堂重试", 403)
    }
    if (auth && path === PROFILE_PATH)
      this.invalidateSession()
    throw new PlatformError("登录已失效，请重新扫码", 401)
  }

  invalidateSession() {
    this.requestGate.pauseAuth(this.requestScope())
    if (
      this.profile
      && this.recoverSession
      && this.sessionCheck?.epoch === this.epoch
      && this.sessionCheck.owner === this.profile.id
    ) {
      this.sessionCheck.recovering = true
    }
    this.profile = null
    this.disconnect({ emit: false })
    this.lesson = null
    this.checkins?.clear()
    this.pendingCheckins?.clear()
    this.lessonContexts.clear()
    this.emit("state")
  }

  // App endpoints always return a code. Some web endpoints omit it and
  // validate their own payload shape after checking for explicit errors.
  readAppData(reply) {
    const body = httpBody(reply)
    const { accepted, reason, failure } = classroomReceipt(body)
    if (!accepted)
      throw new PlatformError(reason || "雨课堂未返回有效结果", failure)
    return body.data
  }

  cancelLogin() {
    if (this.loginAbort && !this.profile)
      this.logout()
  }

  async qr() {
    if (this.profile)
      throw new PlatformError("请先退出当前账号再重新扫码", 409)
    // A fresh QR challenge must never inherit an expired account's session.
    if (this.cookies.size || this.loginAbort || this.qrToken || this.sessionCheck)
      this.logout()
    this.loginAbort = new AbortController()
    const info = this.readAppData(
      await this.request("/api/v3/user/login/pre-info", {
        auth: false,
        signal: this.loginAbort.signal,
      }),
    )
    if (!info?.token)
      throw new PlatformError("登录接口未返回二维码 token")
    this.qrToken = info.token
    return { image: info.qrImage || "", url: info.qrContent || "" }
  }

  async poll() {
    if (!this.qrToken)
      throw new PlatformError("请先生成二维码")
    if (this.polling)
      throw new PlatformError("正在等待扫码")
    const epoch = this.epoch
    const signal = this.loginAbort?.signal
    this.polling = true
    try {
      const body = httpBody(
        await this.request("/api/v3/user/login", {
          method: "POST",
          data: { token: this.qrToken },
          headers: APP_HEADERS,
          timeout: 40000,
          signal,
        }),
      )
      const { accepted, failure, reason } = classroomReceipt(body)
      if (accepted) {
        const uid = body.data?.user_id
        const expected = uid
          ? scopedAccountId(this.origin, uid)
          : undefined
        await this.loadProfile(body.data, expected, signal)
        if (epoch !== this.epoch)
          throw new PlatformError("登录已取消", 409)
        this.qrToken = null
        this.loginAbort = null
        return { status: "logged-in", profile: this.profile }
      }
      if (failure === 50400)
        return { status: "expired" }
      if ([50001, 50002, 50000, -1].includes(failure))
        return { status: "waiting" }
      throw new PlatformError(reason || "扫码未完成", failure)
    }
    finally {
      this.polling = false
    }
  }

  async loadProfile(fallback = {}, owner = this.profile?.id, signal) {
    const epoch = this.epoch
    const { body, status, headers } = await this.request(PROFILE_PATH, { signal })
    if (epoch !== this.epoch)
      throw new PlatformError("会话已切换，此次响应已丢弃", 409)
    if (status < 200 || status >= 300)
      throw new PlatformError("暂时无法核对登录状态，请稍后重试", status)
    const { consistent, failure } = inspectReceipt(body)
    if (!consistent)
      throw new PlatformError("暂时无法核对登录状态，请稍后重试", failure)
    const d = body?.data ?? {}
    const p = d.user_profile ?? d.user ?? {}
    const id = p.user_id ?? p.id
    // A QR response can supply a missing display name, never proof that
    // the identity endpoint verified the same account.
    if (body.op !== "redirect" && !validId(id))
      throw new PlatformError("暂时无法核对登录状态，请稍后重试")
    const account = scopedAccountId(this.origin, id)
    if (body.op === "redirect" || (owner && account !== owner)) {
      this.invalidateSession()
      throw new PlatformError("登录已失效或账号不一致，请重新扫码登录", 401)
    }
    // A rotated cookie from the identity endpoint belongs to the verified
    // account only. Do not persist it under the previous profile.
    this.#applyCookies(headers)
    if (!this.cookies.get("sessionid")) {
      this.invalidateSession()
      throw new PlatformError("登录已失效或未取得完整会话，请重新扫码登录", 401)
    }
    this.profile = {
      id: account,
      userId: String(id),
      name: String(p.name ?? p.nickname ?? fallback?.name ?? "同学"),
      avatar: String(p.avatar || p.avatar_96 || fallback?.avatar || "").replace(/^http:/, "https:"),
      school: String(
        p.school?.name
        ?? p.school_name
        ?? d.school_name
        ?? (typeof p.school === "string"
          ? p.school
          : undefined)
        ?? "未返回学校名称",
      ),
    }
    this.requestGate.resumeAuth(this.requestScope())
    this.emit("session")
    return this.profile
  }

  async checkSession(owner = this.profile?.id) {
    if (this.profile && owner !== this.profile.id)
      throw new PlatformError("账号已切换，请刷新登录状态", 409)
    if (this.sessionCheck?.epoch === this.epoch) {
      if (owner && this.sessionCheck.owner !== owner)
        throw new PlatformError("账号已切换，请刷新登录状态", 409)
      return this.sessionCheck.promise
    }
    const before = this.sessionRevision || 0
    const epoch = this.epoch
    const promise = (async () => {
      try {
        const profile = await this.loadProfile({}, owner)
        return {
          profile,
          checked: true,
          credentialsUpdated: (this.sessionRevision || 0) > before,
          expiresAt: Number.isFinite(this.sessionExpiresAt)
            ? this.sessionExpiresAt
            : null,
        }
      }
      catch (error) {
        if (
          error.code !== 401
          || !owner
          || epoch !== this.epoch
          || !(await this.recoverSession?.(owner, epoch))
        ) {
          throw error
        }
        return {
          profile: this.profile,
          checked: true,
          credentialsUpdated: true,
          recoveredFromOfficial: true,
        }
      }
    })()
    this.sessionCheck = { epoch, owner, promise }
    try {
      return await promise
    }
    finally {
      if (this.sessionCheck?.promise === promise) {
        const { recovering } = this.sessionCheck
        this.sessionCheck = null
        if (recovering && epoch === this.epoch && !this.profile)
          this.emit("state")
      }
    }
  }

  async importCookie(cookie) {
    if (typeof cookie !== "string" || cookie.length > 16000 || /[\r\n]/.test(cookie))
      throw new PlatformError("Cookie 格式不正确")
    this.logout()
    for (const s of cookie.split(";")) {
      const i = s.indexOf("=")
      if (i > 0)
        this.cookies.set(s.slice(0, i).trim(), s.slice(i + 1).trim())
    }
    try {
      return await this.loadProfile()
    }
    catch (e) {
      this.logout()
      throw e
    }
  }

  requireLogin() {
    if (!this.profile)
      throw new PlatformError("请先登录雨课堂", 401)
  }

  async lessons({ discover = false } = {}) {
    this.requireLogin()
    const owner = this.profile.id
    const epoch = this.epoch
    let d
    const read = async (path) => {
      const data = this.readAppData(await this.request(path))
      if (
        !Array.isArray(data?.onLessonClassrooms)
        || data.onLessonClassrooms.some(row => !validId(row?.lessonId ?? row?.id ?? row?.lesson_id))
      ) {
        throw new PlatformError("雨课堂暂未返回课堂列表")
      }
      return data
    }
    try {
      d = await read(
        discover ? "/api/v3/classroom/on-lesson-upcoming-exam" : "/api/v3/classroom/on-lesson",
      )
    }
    catch (error) {
      if (
        !discover
        || this.epoch !== epoch
        || this.profile?.id !== owner
        || [401, 429].includes(error.code)
      ) {
        throw error
      }
      d = await read("/api/v3/classroom/on-lesson")
    }
    const time = (value) => {
      if (!value)
        return null
      const n = Number(value)
      const t = Number.isFinite(n)
        ? (n < 1e12
            ? n * 1000
            : n)
        : Date.parse(value)
      return Number.isFinite(t) && t > 0
        ? t
        : null
    }
    const isJoined = value => [true, 1, "true", "1"].includes(value)
    const list = (d?.onLessonClassrooms ?? [])
      .filter(row => !discover || ![1, 2].includes(Number(row.role)))
      .map((x) => {
        const id = String(x.lessonId ?? x.id ?? x.lesson_id ?? "")
        const previous = this.lessonContexts.get(id)
        const serverJoined = isJoined(x.joined) || isJoined(x.isJoined)
        return {
          id,
          classroomId: String(x.classroomId ?? x.classroom_id ?? x.classroom?.id ?? ""),
          name: cleanText(x.name ?? x.courseName ?? x.classroomName ?? "正在上课"),
          teacher: cleanText(x.teacherName ?? x.teacher?.name ?? ""),
          signedCount: (() => {
            const value = x.checkinCount ?? x.checkin_count ?? x.checkedInCount
            return value !== null && value !== undefined && /^\d+$/.test(String(value))
              ? Number(value)
              : null
          })(),
          serverJoined,
          rawJoined: serverJoined || this.checkins?.has(id) === true || this.lesson?.id === id,
          startedAt:
            time(
              x.startTime
              ?? x.start_time
              ?? x.lessonStartTime
              ?? x.lesson_start_time
              ?? x.startAt
              ?? x.start_at,
            )
            || previous?.startedAt
            || null,
          firstSeenAt: previous?.firstSeenAt || Date.now(),
        }
      })
      .filter(x => x.id)
    if (discover) {
      const fallback = await this.scanCourseLogs(list).catch(() => [])
      if (this.profile?.id !== owner || this.epoch !== epoch)
        throw new PlatformError("账号已切换，本次课堂扫描已取消")
      for (const lesson of fallback) {
        if (!list.some(item => item.id === lesson.id))
          list.push(lesson)
      }
    }
    for (const lesson of list) this.lessonContexts.set(lesson.id, lesson)
    return require("../public/checkin-schedule.js").sortLessons(list)
  }

  async scanCourseLogs(live) {
    const owner = this.profile.id
    const epoch = this.epoch
    const now = Date.now()
    let scan = this.courseLogScan
    if (!scan || scan.owner !== owner || scan.epoch !== epoch) {
      scan = this.courseLogScan = {
        owner,
        epoch,
        at: 0,
        cursor: 0,
        courses: [],
        results: new Map(),
      }
    }
    if (now - scan.at >= 300000) {
      scan.courses = await require("./courses.cjs").loadCourses(this)
      const owned = new Set(scan.courses.map(course => course.id))
      for (const id of scan.results.keys()) {
        if (!owned.has(id))
          scan.results.delete(id)
      }
      scan.at = now
    }
    const excluded = new Set(live.map(lesson => lesson.classroomId))
    const courses = scan.courses.filter(course => !excluded.has(course.id))
    const group = Array.from(
      {
        length: Math.min(3, courses.length),
      },
      (_, i) => courses[(scan.cursor + i) % courses.length],
    )
    scan.cursor += group.length
    for (const course of group) {
      if (this.profile?.id !== owner || this.epoch !== epoch)
        break
      try {
        const body = httpBody(
          await this.request(
            `/v2/api/web/logs/learn/${course.id}?actype=-1&page=0&offset=20&sort=-1`,
          ),
        )
        if (
          !inspectReceipt(body).consistent
          || (body.errcode ?? body.code) === undefined
          || !Array.isArray(body.data?.activities)
        ) {
          throw new PlatformError("雨课堂暂未返回课程动态")
        }
        const lessons = []
        const notices = []
        for (const activity of body.data.activities) {
          const id = String(activity.courseware_id ?? "")
          if (!/^\d+$/.test(id))
            continue
          const type = Number(activity.type)
          const isNotice = [6, 9].includes(type)
          const published = isNotice
            ? (activity.publish_time ?? activity.create_time ?? activity.created_at)
            : undefined
          const rawTime
            = published
              ?? activity.start_time
              ?? activity.start_at
              ?? activity.publish_time
              ?? activity.create_time
              ?? activity.time
              ?? activity.created_at
          const millis = Number(rawTime)
          const startedAt
            = rawTime
              && (Number.isFinite(millis)
                ? millis < 1e12
                  ? millis * 1000
                  : millis
                : Date.parse(rawTime))
          const title
            = isNotice && noticeText(activity.title ?? activity.name ?? activity.content?.title)
          if (isNotice && title) {
            const preview = noticeDescription(activity.description || activity.content)
            notices.push({
              id: `announcement:${course.id}:${id}`,
              course: course.name,
              noticeType: type,
              title,
              ...preview,
              description: preview.description.slice(0, 6000),
              at: startedAt || null,
              kind: "课程公告",
            })
          }
          if (type !== 14 || ![false, 0, "0"].includes(activity.is_finished))
            continue
          const previous = this.lessonContexts.get(id)
          const serverJoined = [true, 1, "1", "true"].includes(activity.attend_status)
          lessons.push({
            id,
            source: "course-log",
            classroomId: course.id,
            name: cleanText(
              activity.title ?? activity.name ?? activity.content?.title ?? course.name,
            ),
            teacher: course.teacher,
            serverJoined,
            rawJoined: serverJoined || this.checkins?.has(id) === true,
            startedAt: startedAt || previous?.startedAt || null,
            firstSeenAt: previous?.firstSeenAt || now,
          })
        }
        scan.results.set(course.id, { lessons, notices, at: now })
      }
      catch (error) {
        // A stale live entry could initiate a check-in. Retain only notices
        // until a successful refresh confirms the classroom is still live.
        const previous = scan.results.get(course.id)
        if (previous)
          previous.lessons = []
        if ([401, 429].includes(error.code))
          break
      }
    }
    const maxAge = Math.max(90000, Math.ceil(courses.length / 3) * 30000 + 30000)
    return [...scan.results]
      .filter(([id, result]) => !excluded.has(id) && now - result.at <= maxAge)
      .flatMap(([, result]) => result.lessons)
  }

  publicCourseNotices() {
    const scan = this.courseLogScan
    if (!scan || scan.owner !== this.profile?.id || scan.epoch !== this.epoch)
      return []
    return [
      ...scan.results.values(),
    ].flatMap(result => result.notices).slice(-100)
  }

  async courseNoticeDetail(id, titleHint = "") {
    this.requireLogin()
    const match = /^announcement:(\d{1,30}):(\d{1,30})$/.exec(id)
    if (!match)
      throw new PlatformError("公告编号无效", 404)
    const [, courseId, noticeId] = match
    const saved = this.publicCourseNotices().find(notice => notice.id === id)
    if (!saved) {
      const owner = this.profile.id
      const epoch = this.epoch
      const scan = this.courseLogScan
      const courses
        = scan?.owner === owner && scan.epoch === epoch && Date.now() - scan.at < 300000
          ? scan.courses
          : await require("./courses.cjs").loadCourses(this)
      if (this.profile?.id !== owner || this.epoch !== epoch)
        throw new PlatformError("账号已切换，未读取公告")
      if (!courses.some(course => course.id === courseId))
        throw new PlatformError("该公告不在当前账号的课程中", 404)
    }
    let detailDenied = false
    const read = async (type) => {
      if (type === 6) {
        const body = httpBody(
          await this.request(
            `/v2/api/web/link/notice?classroom_id=${courseId}&notice_id=${noticeId}&is_teacher=0`,
          ),
        )
        if (
          inspectReceipt(body).consistent
          && (body.errcode ?? body.code) !== undefined
          && body.data
        ) {
          return body.data.content
        }
      }
      else {
        const body = httpBody(
          await this.request(`/v/discussion/v2/topic/${noticeId}/?classroom_id=${courseId}`),
        )
        if (!inspectReceipt(body).consistent) {
          detailDenied = body?.msg === "无权限"
          return null
        }
        const data = body.data ?? body
        const topic = data.data?.topic ?? data.topic
        if (topic)
          return topic.content ?? topic.description
      }
      return null
    }
    let content
    if (saved?.noticeType) {
      content = await read(saved.noticeType)
    }
    else {
      try {
        content = await read(6)
      }
      catch (error) {
        if (error.code !== 404)
          throw error
      }
      content ??= await read(9)
    }
    const detail = noticeDescription(content)
    if (detail.description)
      return detail
    // The official course list can include the full announcement when the detail endpoint declines it.
    if (saved?.noticeType !== 6) {
      const title = (saved?.title || titleHint).trim().slice(0, 200)
      const lookup = async (query, offset) => {
        const params = new URLSearchParams({
          content: query,
          cid: courseId,
          limit: "20",
          offset: String(offset),
          type: "9",
        })
        const body = httpBody(await this.request(`/v/discussion/v2/announcements/?${params}`))
        return inspectReceipt(body).consistent
          && body.success === true
          && Array.isArray(body.data?.results)
          ? body.data.results
          : []
      }
      const match = items => items.find(item => String(item.id) === noticeId)
      if (title) {
        const item = match(await lookup(title, 0))
        if (item)
          return noticeDescription(item.content ?? item.description)
      }
      for (let offset = 0; offset < 60; offset += 20) {
        const items = await lookup("", offset)
        const item = match(items)
        if (item)
          return noticeDescription(item.content ?? item.description)
        if (items.length < 20)
          break
      }
    }
    if (detailDenied)
      throw new PlatformError("雨课堂未开放这条公告的正文", 403)
    if (content == null)
      throw new PlatformError("雨课堂未返回公告正文", 404)
    return detail
  }

  async checkin(id, { eligible } = {}) {
    this.requireLogin()
    const key = String(id)
    const cached = this.checkins?.get(key)
    if (cached && cached.owner === this.profile.id && Date.now() - cached.at < 4 * 60 * 60 * 1000)
      return cached
    if (!this.pendingCheckins)
      this.pendingCheckins = new Map()
    const pending = this.pendingCheckins.get(key)
    if (pending && pending.owner === this.profile.id && pending.epoch === this.epoch) {
      // Manual entry can use the queued check-in even if automation was turned off.
      if (!eligible)
        pending.eligible = null
      return pending.task
    }
    const entry = { owner: this.profile.id, epoch: this.epoch, eligible }
    entry.task = this.performCheckin(key, entry)
    this.pendingCheckins.set(key, entry)
    try {
      return await entry.task
    }
    finally {
      if (this.pendingCheckins.get(key) === entry)
        this.pendingCheckins.delete(key)
    }
  }

  async performCheckin(id, entry) {
    this.requireLogin()
    const { owner, epoch } = entry
    if (!/^\d{1,30}$/.test(id))
      throw new PlatformError("课堂 ID 格式错误")
    let sent = false
    let reply
    try {
      reply = await this.request("/api/v3/lesson/checkin", {
        method: "POST",
        headers: { ...APP_HEADERS },
        data: { source: 91, lessonId: id, joinIfNotIn: true },
        beforeSend: (headers) => {
          this.requireLogin()
          if (this.profile.id !== owner || this.epoch !== epoch)
            throw new PlatformError("账号已切换，签到已取消", 409)
          if (entry.eligible && !entry.eligible()) {
            throw Object.assign(new PlatformError("已取消本次自动签到", 409), {
              checkinCancelled: true,
            })
          }
          headers["x-uid"] = this.profile.userId ?? owner
          if (this.cookies.has("csrftoken"))
            headers["x-csrftoken"] = this.cookies.get("csrftoken")
          if (this.cookies.has("sessionid"))
            headers.sessionid = this.cookies.get("sessionid")
          sent = true
        },
      })
    }
    catch (error) {
      // A local busy response can be retried. Once dispatched, a timeout or
      // restored session does not tell us whether attendance was recorded.
      if (sent && ![401, 403, 429].includes(error.code))
        error.unconfirmed = true
      throw error
    }
    if (this.profile?.id !== owner || epoch !== this.epoch) {
      throw Object.assign(new PlatformError("账号已切换，已忽略此前的签到结果", 409), {
        unconfirmed: true,
      })
    }
    const { body, headers, status } = reply
    const receipt = classroomReceipt(body)
    if (receipt.failure === 50070)
      throw new PlatformError("请用手机扫描老师投屏的动态二维码。", 50070)
    if (status >= 400) {
      const error = new PlatformError(`签到未获确认（HTTP ${status}）`, status)
      if (status >= 500 || status === 408 || status === 409)
        error.unconfirmed = true
      throw error
    }
    if (receipt.refused) {
      throw new PlatformError(
        receipt.reason || "雨课堂未接受签到，请核对课堂签到状态",
        receipt.failure,
      )
    }
    if (!receipt.accepted || status < 200 || status >= 300) {
      throw Object.assign(new PlatformError("缺少签到成功回执，请核对课堂签到状态"), {
        unconfirmed: true,
      })
    }
    const d = body.data
    const result = {
      owner,
      id,
      classroomId: String(
        d?.classroomId ?? d?.classroom_id ?? this.lessonContexts.get(id)?.classroomId ?? "",
      ),
      token: d?.lessonToken ?? "",
      bearer: headers.get("set-auth") ?? "",
      at: Date.now(),
    }
    if (!this.checkins)
      this.checkins = new Map()
    this.checkins.set(id, result)
    this.emit("session")
    return result
  }

  async enter(id, { followTeacher } = {}) {
    this.requireLogin()
    id = String(id)
    if (this.lesson?.id === id && ["connected", "connecting"].includes(this.connection)) {
      if (this.entering?.id !== id)
        this.entering = null
      if (typeof followTeacher === "boolean")
        this.lesson.followTeacher = followTeacher
      return this.publicLesson()
    }
    if (this.entering?.id === id)
      return this.entering.promise
    const entry = {
      id,
      owner: this.profile.id,
      epoch: this.epoch,
      followTeacher,
    }
    this.entering = entry
    entry.promise = this.performEnter(id, entry)
    try {
      return await entry.promise
    }
    finally {
      if (this.entering === entry)
        this.entering = null
    }
  }

  async checkinForEntry(id) {
    try {
      return await this.checkin(id)
    }
    catch (error) {
      error.checkinFailed = true
      throw error
    }
  }

  async performEnter(id, entry) {
    const { owner, epoch } = entry
    const check = () => {
      if (this.entering !== entry || this.profile?.id !== owner || this.epoch !== epoch)
        throw new PlatformError("账号或课堂已切换，已取消进入课堂", 409)
    }
    const credentials = await this.checkinForEntry(id)
    check()
    if (credentials.owner !== owner || String(credentials.id) !== id)
      throw new PlatformError("课堂签到信息与当前账号或课堂不符", 409)
    this.disconnect({ emit: false, nextEntry: entry })
    this.closed = false
    this.attempts = 0
    const lesson = {
      ...credentials,
      id,
      ...(typeof entry.followTeacher === "boolean" && { followTeacher: entry.followTeacher }),
      name: this.lessonContexts.get(id)?.name || "",
      slides: [],
      presentations: [],
      presentationId: "",
      problems: [],
      events: [],
      teacherPage: 0,
      danmuEnabled: null,
      confirmed: true,
    }
    this.lesson = lesson
    if (!/^\d+$/.test(lesson.classroomId || "")) {
      try {
        const info = this.readAppData(
          await this.request(
            `/api/v3/classroom-report/lesson/basic-info?lesson_id=${encodeURIComponent(id)}`,
          ),
        )
        if (/^\d+$/.test(String(info?.classroomId ?? "")))
          lesson.classroomId = String(info.classroomId)
      }
      catch {}
      check()
    }
    try {
      await this.refreshPresentations()
    }
    catch (error) {
      check()
      this.note(`课件暂未加载：${error.message}`)
    }
    check()
    this.connect()
    return this.publicLesson()
  }

  async retryClassroom() {
    const lesson = this.lesson
    if (
      !this.profile?.id
      || !lesson?.id
      || lesson.owner !== this.profile.id
      || !lesson.token
      || lesson.ended
      || this.closed
      || this.entering
      || this.ws
      || this.connection !== "reconnect-exhausted"
    ) {
      throw new PlatformError("课堂状态已变化，暂不可重连", 409)
    }
    this.reconnectClassroom()
  }

  reconnectClassroom() {
    if (this.lesson?.ended)
      return
    this.disconnect({ emit: false })
    this.closed = false
    this.attempts = 0
    this.connect()
  }

  async refreshPresentations() {
    this.requireLogin()
    const lesson = this.lesson
    if (!lesson)
      throw new PlatformError("请先进入课堂")
    const reply = await this.request(
      `/v/lesson/lesson_info_v2?lesson_id=${encodeURIComponent(lesson.id)}`,
    )
    if (this.lesson !== lesson)
      return
    const body = httpBody(reply)
    const list = body?.data?.presentationList
    if (
      !inspectReceipt(body).consistent
      || !Array.isArray(list)
      || list.some(item => !validId(item?.id ?? item?.presentationID))
    ) {
      throw new PlatformError("雨课堂暂未返回课件列表")
    }
    lesson.presentations = list.map(item => ({
      id: String(item.id ?? item.presentationID),
      title: cleanText(item.Title ?? item.title ?? "课堂课件"),
    }))
    const selected
      = lesson.presentations.find(item => item.id === lesson.presentationId)
        || lesson.presentations[0]
    if (selected)
      await this.presentation(selected.id)
    else this.emit("state")
  }

  async fetchPresentation(lesson, id, options = {}) {
    const data = this.readAppData(
      await this.request(
        `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(id)}`,
        {
          headers: lesson.bearer
            ? { Authorization: `Bearer ${lesson.bearer}` }
            : {},
          ...options,
        },
      ),
    )
    const source = data?.presentationData ?? data
    const slides = source?.slides ?? source?.Slides
    if (
      !Array.isArray(slides)
      || slides.some(row => !row || typeof row !== "object" || Array.isArray(row))
    ) {
      throw new PlatformError("雨课堂暂未返回有效课件")
    }
    return source
  }

  async presentation(id, { following = false } = {}) {
    this.requireLogin()
    const active = this.lesson
    if (!active)
      throw new PlatformError("请先进入课堂")
    if (following) {
      // The teacher may have navigated since the renderer enabled follow.
      id = active.teacherPresentationId
      if (!id || (this.followTeacher?.() ?? active.followTeacher) === false
        || (id === active.presentationId && active.slides.length)) {
        return active.slides
      }
    }
    return this.#requestPresentation(active, String(id), { manual: !following }).promise
  }

  #requestPresentation(active, id, { manual = false, updated = false } = {}) {
    // The request gate cannot coalesce abortable GETs. A manual selection and
    // a teacher navigation share one download and one application of the slides.
    const loads = (active.presentationLoads ??= new Map())
    let load = loads.get(id)
    if (!load || updated) {
      load = {
        id,
        controller: new AbortController(),
      }
      loads.set(id, load)
      load.promise = this.#loadPresentation(active, load).finally(() => {
        if (loads.get(id) === load)
          loads.delete(id)
        if (active.presentationRequest === load)
          delete active.presentationRequest
      })
    }
    if (manual)
      load.manual = true
    active.presentationRequest = load
    return load
  }

  async #loadPresentation(active, load) {
    const {
      id,
      controller: { signal },
    } = load
    const published = new Set(active.problems)
    const source = await this.fetchPresentation(active, id, { signal })
    if (signal.aborted || this.lesson !== active || active.presentationRequest !== load)
      return
    // A teacher download can outlive the follow setting. A shared download
    // explicitly selected by the student must still be allowed to finish.
    if (!load.manual && (active.teacherPresentationId !== id || !this.#canShowTeacherDeck(active, id)))
      return
    const slides = (source.slides ?? source.Slides).map((raw, i) => {
      const cover = raw.cover ?? raw.Cover ?? ""
      const url = cover
        ? String(cover).startsWith("http")
          ? String(cover)
          : `https://qn-scd1.yuketang.cn/${cover}`
        : ""
      return {
        id: String(raw.id ?? raw.sid ?? raw.lessonSlideID ?? i),
        cover: url,
        problem: slideProblem(raw, i, id, url),
        title: cleanText(raw.title ?? ""),
      }
    })
    active.presentationId = id
    active.slides = slides
    this.#resolveTeacherSlide(active)
    const previews = (active.questionPreviews ??= new Map())
    const previous = new Map(previews.get(id)?.map(problem => [problem.id, problem]))
    const questions = active.slides.flatMap(slide => (slide.problem
      ? [slide.problem]
      : []))
    for (const detail of questions) {
      const prior = previous.get(detail.id)
      const index = active.problems?.findIndex(item => item.id === detail.id) ?? -1
      const live = active.problems?.[index]
      const shared
        = live && prior?.questionRevision && live.questionRevision === prior.questionRevision
      if (live && !differentQuestion(live, detail))
        completeQuestion(detail, live)
      if (prior && (!shared || detail.questionRevision) && !differentQuestion(prior, detail))
        completeQuestion(detail, prior)
      detail.questionRevision ??= crypto.randomUUID()
      // Refresh a definition supplied by the previous deck read, but never
      // overwrite a newer, independent publication with a late deck response.
      if (shared && published.has(live) && detail.questionRevision !== live.questionRevision) {
        active.problems[index] = {
          ...detail,
          dt: live.dt,
          limit: live.limit,
          closed: live.closed || detail.closed,
        }
      }
    }
    previews.set(id, questions)
    for (const problem of active.problems ?? []) hydrateSlideProblem(problem, active)
    const title = cleanText(source.Title ?? source.title ?? "当前课件")
    if (!active.presentations.some(x => x.id === String(id))) {
      active.presentations.push({
        id: String(id),
        title,
      })
    }
    this.emit("state")
    return active.slides
  }

  lessonAnswersToSync(lesson, includeClosed) {
    const decks = new Map()
    for (const problem of lesson.problems) {
      if (problem.submitted && problem.submittedAnswer !== undefined)
        continue
      if (
        problem.closed
        && !includeClosed
        && (lesson.answerSyncUntil?.get(problem) || 0) <= Date.now()
      ) {
        continue
      }
      const deck = problem.presentationId || lesson.teacherPresentationId || lesson.presentationId
      if (!deck)
        continue
      if (!decks.has(deck))
        decks.set(deck, new Map())
      decks.get(deck).set(problem.id, problem)
    }
    return decks
  }

  scheduleLessonAnswerSync({ includeClosed = false } = {}) {
    const lesson = this.lesson
    if (this.closed || this.connection !== "connected" || !lesson || !this.profile)
      return
    const sync = (this.lessonAnswerSync ??= {
      includeClosed: false,
      controller: new AbortController(),
    })
    sync.includeClosed ||= includeClosed
    if (sync.timer || sync.running || !this.lessonAnswersToSync(lesson, sync.includeClosed).size)
      return
    sync.timer = setTimeout(async () => {
      sync.timer = null
      sync.running = true
      const includeClosed = sync.includeClosed
      sync.includeClosed = false
      try {
        await this.syncLessonAnswers(lesson, sync, includeClosed)
      }
      finally {
        sync.running = false
        if (this.lessonAnswerSync === sync)
          this.scheduleLessonAnswerSync()
      }
    }, ANSWER_SYNC_INTERVAL)
    sync.timer.unref?.()
  }

  async syncLessonAnswers(lesson, sync, includeClosed) {
    const isCurrent = () => this.lesson === lesson && this.lessonAnswerSync === sync
    for (const [deck, problems] of this.lessonAnswersToSync(lesson, includeClosed)) {
      let source
      try {
        source = await this.fetchPresentation(lesson, deck, {
          timeout: 5000,
          signal: sync.controller.signal,
        })
      }
      catch (error) {
        if (!isCurrent() || error.code === 429 || error.code === 401)
          break
        continue
      }
      if (!isCurrent())
        break
      let changed = false
      const slides = source.slides ?? source.Slides
      if (!Array.isArray(slides))
        continue
      for (const raw of slides) {
        if (!raw)
          continue
        const record = slideProblem(raw, undefined, deck)
        const problem = record?.submitted && problems.get(record.id)
        if (!problem || !lesson.problems.includes(problem) || differentQuestion(problem, record))
          continue
        if (
          !problem.submitted
          || (problem.submittedAnswer === undefined && record.submittedAnswer !== undefined)
        ) {
          problem.submitted = true
          problem.submittedAnswer ??= record.submittedAnswer
          changed = true
        }
      }
      if (changed)
        this.emit("state")
    }
  }

  stopLessonAnswerSync() {
    clearTimeout(this.lessonAnswerSync?.timer)
    this.lessonAnswerSync?.controller.abort()
    this.lessonAnswerSync = null
  }

  #record(message) {
    if (!this.lesson)
      return
    const text = cleanText(message).slice(0, 1000)
    const { events } = this.lesson
    if (
      /非 JSON|加载|请求失败|服务器返回/.test(text)
      && events.some(x => x.message === text && Date.now() - x.time < 30000)
    ) {
      return
    }
    events.unshift({
      time: Date.now(),
      message: text,
    })
    if (events.length > 100)
      events.length = 100
  }

  note(message) {
    this.#record(message)
    this.emit("state")
  }

  #stopChannel(lesson) {
    clearTimeout(this.helloTimer)
    clearInterval(this.heartbeat)
    clearTimeout(this.reconnect)
    this.reconnect = null
    this.stopLessonAnswerSync()
    this.#cancelPresentation(lesson)
    if (lesson)
      lesson.danmuEnabled = null
    this.ws = null
    this.connection = "offline"
  }

  connect() {
    const active = this.lesson
    if (active?.ended || this.ws)
      return
    if (!active?.token) {
      this.connection = "missing-token"
      this.note("未取得实时通道令牌，暂不能同步课堂消息")
      return
    }
    const owner = this.profile?.id
    const epoch = this.epoch
    const current = () =>
      !this.closed
      && !active.ended
      && this.lesson === active
      && this.epoch === epoch
      && !!owner
      && this.profile?.id === owner
    if (!current())
      return
    this.connection = "connecting"
    this.emit("state")
    if (!current() || this.ws)
      return
    const ws = this.socketFactory(`${this.origin.replace(/^https:/, "wss:")}/wsapp/`, {
      headers: {
        "Cookie": this.cookie(),
        "Origin": this.origin,
        "Referer": `${this.origin}/lesson/fullscreen/v3/`,
        "User-Agent": "Mozilla/5.0",
      },
      handshakeTimeout: 12000,
      maxPayload: 8 * 1024 * 1024,
    })
    this.ws = ws
    let unanswered = 0
    ws.on("pong", () => {
      if (this.ws === ws)
        unanswered = 0
    })
    ws.on("open", () => {
      if (this.ws !== ws)
        return
      // WebSocket's handshake timeout ends on open. The classroom still has
      // to acknowledge the student's hello before any control is usable.
      this.helloTimer = setTimeout(() => {
        if (this.ws !== ws || this.connection !== "connecting")
          return
        this.note("课堂连接未收到确认")
        ws.terminate()
      }, 12000)
      ws.send(
        JSON.stringify({
          op: "hello",
          userid: this.profile.userId ?? this.profile.id,
          avatar: "",
          role: "student",
          auth: active.token,
          lessonid: active.id,
          ver: 1,
        }),
      )
      if (this.ws !== ws || ws.readyState !== 1)
        return
      this.heartbeat = setInterval(() => {
        if (this.ws !== ws || ws.readyState !== 1)
          return
        // A successful send only means the local socket accepted the bytes.
        // Probe the transport even when the teacher is silent, allowing one
        // delayed interval before treating two unanswered probes as a loss.
        if (unanswered >= 2) {
          this.#record("课堂连接长时间未响应，将尝试重新连接")
          ws.terminate()
          return
        }
        ws.send(JSON.stringify({ op: "heartbeat", lessonid: active.id }))
        if (this.connection === "connected" && typeof ws.ping === "function") {
          unanswered++
          ws.ping()
        }
      }, 20000)
    })
    ws.on("message", (raw) => {
      if (this.ws !== ws || ws.readyState !== 1)
        return
      unanswered = 0
      try {
        this.handle(JSON.parse(raw.toString()))
      }
      catch {
        this.note("收到无法解析的课堂消息")
      }
    })
    ws.on("error", () => {
      if (this.ws === ws)
        this.note("实时连接出错，将尝试重新连接")
    })
    ws.on("close", () => {
      if (this.ws !== ws)
        return
      this.#stopChannel(active)
      if (current()) {
        if (this.attempts < 5) {
          this.attempts++
          const retry = setTimeout(
            () => {
              if (this.reconnect !== retry || this.ws || !current())
                return
              this.reconnect = null
              this.connect()
            },
            Math.min(1500 * 2 ** this.attempts, 30000),
          )
          this.reconnect = retry
        }
        else {
          this.connection = "reconnect-exhausted"
          this.#record("课堂自动重连未成功，请手动重连")
        }
      }
      this.emit("state")
    })
  }

  #cancelPresentation(lesson, { keepManual = false } = {}) {
    if (!lesson)
      return
    delete lesson.pendingPresentation
    for (const [id, load] of lesson.presentationLoads ?? []) {
      if (keepManual && load.manual)
        continue
      lesson.presentationLoads.delete(id)
      load.controller.abort()
    }
  }

  #resolveTeacherSlide(lesson) {
    if (
      lesson.teacherSlideId === undefined
      || lesson.presentationId !== lesson.teacherPresentationId
    ) {
      return
    }
    const index = lesson.slides.findIndex(slide => slide.id === lesson.teacherSlideId)
    if (index >= 0)
      lesson.teacherPage = index
  }

  #canShowTeacherDeck(lesson, deck) {
    if ((this.followTeacher?.() ?? lesson.followTeacher) !== false)
      return true
    const selected = lesson.presentationRequest?.manual
      ? lesson.presentationRequest.id
      : lesson.presentationId
    return !selected || selected === deck
  }

  #followPresentation(lesson, frame, updated) {
    const deck = frame.deck || lesson.teacherPresentationId || lesson.presentationId
    if (!deck)
      return
    if (lesson.teacherPresentationId !== deck) {
      if (lesson.teacherPresentationId)
        lesson.teacherPage = 0
      lesson.teacherPresentationId = deck
      delete lesson.teacherSlideId
    }
    if (frame.index !== undefined) {
      lesson.teacherPage = frame.index
      delete lesson.teacherSlideId
    }
    else if (frame.slideId !== undefined) {
      lesson.teacherSlideId = frame.slideId
      this.#resolveTeacherSlide(lesson)
    }
    // Cancel a superseded download even when the teacher switched back to
    // the already visible deck. No new fetch would otherwise invalidate it.
    if (lesson.pendingPresentation && (lesson.pendingPresentation.id !== deck || updated))
      this.#cancelPresentation(lesson, { keepManual: true })
    if (!this.#canShowTeacherDeck(lesson, deck))
      return
    if (!this.profile || lesson.pendingPresentation || (!updated && deck === lesson.presentationId))
      return
    if (Date.now() - (lesson.presentationFailedAt?.get(deck) || 0) <= 10000)
      return
    const pending = {
      id: deck,
      load: this.#requestPresentation(lesson, deck, { updated }),
    }
    lesson.pendingPresentation = pending
    pending.load.promise
      .catch((error) => {
        if (this.lesson !== lesson || lesson.pendingPresentation !== pending) {
          return
        }
        const failedAt = (lesson.presentationFailedAt ??= new Map())
        failedAt.set(deck, Date.now())
        this.note(error.message)
      })
      .finally(() => {
        if (lesson.pendingPresentation === pending)
          delete lesson.pendingPresentation
      })
  }

  #applyProblem(l, event, replayed, baseline) {
    const op = event.op
    const eventDeck = eventPresentation(event, event.problem ?? event)
    const matches = (problem, id) =>
      id
        ? problem.id === id
        && (!eventDeck || !problem.presentationId || eventDeck === problem.presentationId)
        : !event.isFetch || !event.presentationId || problem.presentationId === event.presentationId
    if (["unlockproblem", "problemon", "problem"].includes(op)) {
      const raw = event.problem ?? event
      const page = Number(raw.si ?? event.si)
      const deck = String(eventDeck || l.teacherPresentationId || l.presentationId || "")
      const slideId = raw.sid ?? raw.slideId ?? event.sid
      const pageIndex = Number.isInteger(page) && page > 0
        ? page - 1
        : undefined
      const slide
        = deck === l.presentationId
          ? (l.slides.find(entry => String(entry.id) === String(slideId ?? ""))
            ?? l.slides[pageIndex])
          : null
      const problem = normalizeProblem({
        ...event,
        ...raw,
        id: raw.id ?? event.prob ?? slide?.problem?.id,
        pageIndex,
        presentationId: deck,
        slideId,
      })
      if (problem.id) {
        const index = l.problems.findIndex(entry => entry.id === problem.id)
        const previous = l.problems[index]
        const original = baseline?.get(problem.id)
        // A partial repeat can arrive after navigation. The visible deck alone
        // is not evidence that this question belongs to a new presentation.
        if (
          !eventDeck
          && previous?.presentationId
          && previous.presentationId !== deck
          && !differentQuestion(previous, { ...problem, presentationId: previous.presentationId })
        ) {
          problem.presentationId = previous.presentationId
        }
        const old
          = previous && !differentQuestion(previous, problem)
            ? previous
            : original && !differentQuestion(original, problem)
              ? original
              : null
        const hasTime = (raw.dt ?? raw.time ?? event.dt ?? event.time) != null
        if (event.isFetch && previous && !old && hasTime && problem.dt < previous.dt)
          return
        if (old && !hasTime)
          problem.dt = old.dt
        if (old)
          completeQuestion(problem, old)
        hydrateSlideProblem(problem, l, old ? undefined : previous?.questionRevision)
        problem.questionRevision ??= crypto.randomUUID()
        if (event.isFetch) {
          // A timeline may contain only part of the earlier exchange. A
          // repeated unlock must not reopen a closed question or restart it.
          const timed
            = (raw.limit ?? raw.timelimit ?? event.limit ?? event.timelimit) != null
              && Number.isFinite(problem.limit)
          if (old) {
            problem.closed ||= old.closed
            if (!timed)
              problem.limit = old.limit
          }
          const target = old || problem
          if (timed && replayed && !replayed.has(target)) {
            replayed.set(target, old?.dt === problem.dt
              ? old.limit
              : 0)
          }
        }
        if (old) {
          Object.assign(old, problem)
          l.problems[index] = old
        }
        else if (previous) {
          l.problems[index] = problem
        }
        else {
          l.problems.unshift(problem)
        }
        if (!event.isFetch)
          this.#record(`收到题目：${problem.title}`)
      }
    }
    if (["problemfinished", "closeproblem", "problemoff"].includes(op)) {
      const id = String(event.prob ?? event.problemid ?? event.id ?? "")
      for (const p of l.problems) {
        if (matches(p, id)) {
          p.closed = true
          ;(l.answerSyncUntil ??= new WeakMap()).set(p, Date.now() + ANSWER_SYNC_AFTER_CLOSE)
        }
      }
      if (!event.isFetch)
        this.#record("老师已收题")
    }
    if (op === "extendtime") {
      const id = String(event.prob ?? event.problemid ?? event.problem?.id ?? "")
      const delta = Number(event.extend ?? event.problem?.extend)
      if (!Number.isFinite(delta) || delta <= 0)
        return
      for (const p of l.problems) {
        if (!matches(p, id))
          continue
        // Only add a historical extension to a base limit from this frame.
        if (event.isFetch && !replayed?.has(p))
          continue
        p.limit += delta
        if (!event.isFetch)
          p.closed = false
      }
    }
  }

  #endLesson() {
    // A server event for the old room must not cancel entry to another room.
    const nextEntry = this.entering?.id === this.lesson.id
      ? null
      : this.entering
    this.disconnect({ emit: false, nextEntry })
  }

  handle(event) {
    const l = this.lesson
    if (!l)
      return
    const op = event.op
    if (op === "hello") {
      clearTimeout(this.helloTimer)
      if (
        event.status === false
        || event.message === "authorize failed"
        || [401, 50000].includes(Number(event.code))
      ) {
        this.#endLesson()
        if (this.checkins?.delete(String(l.id)))
          this.emit("session")
        this.note("课堂实时通道授权失败，请退出课堂后重新进入")
        return
      }
      this.connection = "connected"
      this.attempts = 0
    }
    const frame = classroomFrame(event)
    if (frame) {
      this.#followPresentation(l, frame, op === "presentationupdated")
      if (frame.questions.length) {
        // A single timeline may replay an older definition before the current
        // one. Keep the latter's answer and revision throughout the frame.
        const replayed = new Map()
        const baseline = new Map(l.problems.map(problem => [problem.id, problem]))
        for (const item of frame.questions) this.#applyProblem(l, item, replayed, baseline)
        // Compare only after applying this frame's extensions to the base.
        for (const [problem, known] of replayed) {
          if (known > problem.limit)
            problem.limit = known
        }
      }
    }
    else {
      this.#applyProblem(l, event)
    }
    if ([
      "callpaused",
      "callroll",
      "callrollstop",
      "callrollpause",
      "randompick",
    ].includes(op)) {
      const name = event.name ?? event.user_name ?? event.username ?? event.student_name ?? ""
      const self
        = String(event.userid ?? event.user_id ?? "")
          === (this.profile?.userId ?? this.profile?.id)
          || (name && name === this.profile?.name)
      this.#record((self ? "老师点到了你：" : "课堂点名：") + name)
      this.emit("notice", {
        title: self ? "老师点到了你" : "课堂点名",
        message: cleanText(name),
      })
    }
    if (op === "notification") {
      for (const n of event.notifications ?? [])
        this.#record(n.text ?? n.title ?? n.msg ?? "课堂通知")
    }
    // Replayed messages and other students' broadcasts cannot open the composer.
    if (!event.isFetch && op !== "newdanmu" && op !== "danmu") {
      if (typeof event.danmu === "boolean" || [0, 1].includes(event.danmu))
        l.danmuEnabled = !!event.danmu
      if (op === "turnondanmu")
        l.danmuEnabled = true
      if (op === "turnoffdanmu")
        l.danmuEnabled = false
    }
    if ((op === "newdanmu" || op === "danmu") && !event.isFetch) {
      const message = [event.danmu, event.text, event.content].find(
        value => typeof value === "string" && value.trim(),
      )
      if (message)
        this.#record(`弹幕：${message.trim()}`)
    }
    if (["lessonfinished", "lessonoff", "lessonstop"].includes(op)) {
      l.ended = true
      this.#endLesson()
      this.#record("课堂已结束")
    }
    this.scheduleLessonAnswerSync({ includeClosed: op === "hello" })
    if (op === "hello")
      this.#record("实时通道握手成功")
    this.emit("state")
  }

  canAutoAnswer(socket) {
    return (
      !this.closed
      && !this.lesson?.ended
      && this.connection === "connected"
      && this.ws === socket
      && (socket?.readyState === 1 || (socket === undefined && !this.lesson?.token))
    )
  }

  async answer({ problemId, result, retry = false }, { automatic = false, eligible } = {}) {
    this.requireLogin()
    const lesson = this.lesson
    const owner = this.profile.id
    const epoch = this.epoch
    const ws = this.ws
    const problem = lesson?.problems.find(x => x.id === String(problemId))
    if (!problem)
      throw new PlatformError("当前课堂尚未发布该题")
    const { type, id, dt, questionRevision } = problem
    const { bearer } = lesson
    if (automatic && !this.canAutoAnswer(ws))
      throw new PlatformError("课堂连接尚未确认，未自动提交", 409)
    if (!type || ([1, 2, 3].includes(type) && !problem.options.length))
      throw new PlatformError("题目信息不完整，未提交")
    if (problem.submitted)
      throw new PlatformError("该题已提交，请勿重复作答")
    if (!bearer)
      throw new PlatformError("缺少课堂作答凭据，请重新进入课堂")
    if (problem.closed && !retry)
      throw new PlatformError("老师已收题；若需要尝试补交，请开启补交开关")
    let normalized
    if ([1, 2, 3].includes(type)) {
      const values = Array.isArray(result)
        ? result
        : [result]
      const allowed = new Set(problem.options.map(x => x.label))
      if (!values.length || values.some(v => typeof v !== "string" || !v || !allowed.has(v)))
        throw new PlatformError("请选择有效选项")
      if (type === 1 && values.length !== 1)
        throw new PlatformError("单选题只能选择一个选项")
      if (new Set(values).size !== values.length)
        throw new PlatformError("选项重复，请重新选择")
      normalized = values.slice()
    }
    else if (type === 4) {
      if (
        !Array.isArray(result)
        || !result.length
        || result.some(x => typeof x !== "string" || !x.trim())
        || (problem.blankCount && result.length !== problem.blankCount)
      ) {
        throw new PlatformError("请填写所有空")
      }
      normalized = result.slice()
    }
    else {
      if (typeof result !== "string" || !result.trim())
        throw new PlatformError("请填写答案")
      normalized = {
        content: result,
        pics: [
          { pic: "", thumb: "" },
        ],
        videos: [],
      }
    }
    const pending = (this.pendingClassroomAnswers ??= new WeakMap())
    const previous = pending.get(problem)
    // A manual submission can supersede an automatic answer only while it
    // is queued. Once dispatched, both paths wait for the original receipt.
    if (previous && (previous.sent || !previous.automatic || automatic))
      throw new PlatformError("正在提交该题，请勿重复作答", 409)
    const ticket = { sent: false, automatic }
    const sameProblem = () =>
      this.lesson === lesson
      && this.epoch === epoch
      && this.profile?.id === owner
      && (!lesson.owner || lesson.owner === owner)
      && lesson.problems.includes(problem)
      && problem.id === id
      && problem.type === type
      && problem.dt === dt
      && problem.questionRevision === questionRevision
    const item = {
      problemId: id,
      dt: Math.floor(dt / 1000),
      problemType: type,
      result: normalized,
    }
    const beforeSend = () => {
      this.requireLogin()
      if (
        !sameProblem()
        || lesson.ended
        || this.closed
        || lesson.bearer !== bearer
        || this.ws !== ws
        || (ws && ws.readyState !== 1)
      ) {
        throw new PlatformError("账号、课堂或题目已切换，未发送答案", 409)
      }
      if (pending.get(problem) !== ticket)
        throw new PlatformError("已改为手动作答，未发送自动答案", 409)
      if (problem.submitted)
        throw new PlatformError("该题已提交，未重复作答")
      if (problem.closed && !retry)
        throw new PlatformError("老师已收题，未发送答案")
      if (automatic && this.manualClassroomAnswers?.has(problem))
        throw new PlatformError("已手动作答，未发送自动答案", 409)
      if ((automatic && !this.canAutoAnswer(ws)) || (eligible && !eligible()))
        throw new PlatformError("答题设置或题目已变化，未自动提交", 409)
      if (!automatic)
        (this.manualClassroomAnswers ??= new WeakSet()).add(problem)
      ticket.sent = true
    }
    pending.set(problem, ticket)
    try {
      const { body, status } = await this.request(
        `/api/v3/lesson/problem/${retry ? "retry" : "answer"}`,
        {
          method: "POST",
          beforeSend,
          headers: { Authorization: `Bearer ${bearer}` },
          data: retry
            ? {
                problems: [
                  { ...item, retry_times: null },
                ],
              }
            : item,
        },
      )
      if (!sameProblem())
        throw new PlatformError("课堂或题目已切换，请核对提交结果", 409)
      const { failure, accepted, refused, reason: message } = classroomReceipt(body)
      if (status < 500 && (failure === 50028 || failure === 50026)) {
        if (failure === 50028)
          problem.submitted = true
        else problem.closed = true
        ;(lesson.answerSyncUntil ??= new WeakMap()).set(
          problem,
          Date.now() + ANSWER_SYNC_AFTER_CLOSE,
        )
        this.scheduleLessonAnswerSync()
        this.emit("state")
        throw new PlatformError(
          failure === 50028
            ? "服务器表示该题已作答，未重复提交"
            : "老师已收题，雨课堂未接收此次作答",
          failure,
        )
      }
      if (!accepted || status < 200 || status >= 300) {
        const http = status < 200 || status >= 300
        const reason = http
          ? `HTTP ${status}`
          : failure
            ? `错误码 ${failure}`
            : refused
              ? "请求被拒绝"
              : "缺少提交成功回执"
        throw new PlatformError(
          message || `雨课堂未确认提交（${reason}），请核对课堂作答状态`,
          http
            ? status
            : (failure ?? -1),
        )
      }
      problem.submitted = true
      problem.submittedAnswer = submittedAnswer(type, normalized, problem.options)
      this.note(`${retry ? "补交" : "作答"}接口返回成功；最终记录以官方课堂为准`)
      return { accepted: true, submittedAnswer: problem.submittedAnswer }
    }
    finally {
      if (pending.get(problem) === ticket)
        pending.delete(problem)
    }
  }

  sendDanmu(content) {
    return this.#sendClassroomText("danmu", content)
  }

  contribute(content) {
    return this.#sendClassroomText("contribution", content)
  }

  async #sendClassroomText(kind, content) {
    this.requireLogin()
    const danmu = kind === "danmu"
    const name = danmu ? "弹幕" : "投稿"
    const lesson = this.lesson
    const owner = this.profile.id
    const ws = this.ws
    const epoch = this.epoch
    if (
      !owner
      || !lesson?.id
      || lesson.ended
      || this.connection !== "connected"
      || (!danmu && !lesson.bearer)
    ) {
      throw new PlatformError("请先连接课堂")
    }
    const pending = (this.pendingClassroomText ??= new Map())
    if (pending.get(kind) === lesson)
      throw new PlatformError(`正在提交${name}，请勿重复发送`, 409)
    const { id: lessonId, bearer } = lesson
    const presentationId = lesson.teacherPresentationId || lesson.presentationId
    const sameRoom = () =>
      this.lesson === lesson
      && lesson.id === lessonId
      && this.epoch === epoch
      && this.profile?.id === owner
      && (!lesson.owner || lesson.owner === owner)
    const validate = () => {
      if (
        !sameRoom()
        || lesson.ended
        || this.connection !== "connected"
        || this.ws !== ws
        || (ws && ws.readyState !== 1)
        || lesson.bearer !== bearer
      ) {
        throw new PlatformError(`账号或课堂已切换或断开，未发送${name}`, 409)
      }
      if (!danmu)
        return
      if (lesson.danmuEnabled !== true) {
        throw new PlatformError(
          lesson.danmuEnabled === false
            ? "老师尚未开启弹幕"
            : "尚未同步弹幕状态，请刷新课堂",
        )
      }
      if (!presentationId)
        throw new PlatformError("课件尚未同步，请刷新课堂后再发送弹幕")
      if ((lesson.teacherPresentationId || lesson.presentationId) !== presentationId)
        throw new PlatformError("老师已切换课件，未发送弹幕", 409)
    }
    validate()
    const draft = typeof content === "string"
      ? content.trim()
      : ""
    const text = danmu
      ? draft.replace(/[\r\n]+/g, " ")
      : draft
    if (!text || text.length > (danmu ? 50 : 5000))
      throw new PlatformError(danmu ? "弹幕须为 1 至 50 字" : "文字投稿须为 1 至 5000 字")
    // A missing response after dispatch cannot rule out an accepted write.
    const unconfirmed = code =>
      Object.assign(
        new PlatformError(`未确认${name}是否提交，请先在官方小程序核对，避免重复发送`, code),
        { unconfirmed: true },
      )
    let dispatched = false
    pending.set(kind, lesson)
    try {
      const route = danmu ? "/v/api/danmu/send_danmu" : "/api/v3/lesson/tougao/add"
      const { body, status } = await this.request(route, {
        method: "POST",
        beforeSend: () => {
          validate()
          dispatched = true
        },
        headers: bearer
          ? { Authorization: `Bearer ${bearer}` }
          : {},
        data: danmu
          ? { lessonID: lessonId, presentationID: presentationId, message: text }
          : { content: text, picture: "" },
      }).catch((error) => {
        if (!dispatched || [401, 403, 429].includes(error.code))
          throw error
        throw unconfirmed(error.code >= 400
          ? error.code
          : -1)
      })
      if (!sameRoom())
        throw unconfirmed(409)
      const receipt = classroomReceipt(body)
      const message = receipt.reason
      if (status >= 500)
        throw unconfirmed(status)
      if (receipt.failure === 50400 || message === "BAD_REQUEST")
        throw new PlatformError(`雨课堂拒绝了${name}请求，请同步课堂状态后重试`, 50400)
      if (status >= 400 || receipt.refused) {
        throw new PlatformError(
          message || `雨课堂拒绝了${name}请求，请在官方小程序查看`,
          receipt.failure ?? (status >= 400
            ? status
            : -1),
        )
      }
      if (status < 200 || status >= 300 || !(danmu ? receipt.danmu : receipt.accepted))
        throw unconfirmed()
      this.note(danmu ? "弹幕已提交" : "文字投稿已发送")
      return { accepted: true }
    }
    finally {
      if (pending.get(kind) === lesson)
        pending.delete(kind)
    }
  }

  publicLesson() {
    if (!this.lesson)
      return null
    const {
      id,
      classroomId,
      slides,
      presentations,
      presentationId,
      teacherPresentationId,
      problems,
      events,
      teacherPage,
      danmuEnabled = null,
      confirmed,
    } = this.lesson
    return {
      id,
      classroomId,
      name: this.lesson.name,
      slides,
      presentations,
      presentationId,
      teacherPresentationId,
      problems,
      events,
      teacherPage,
      danmuEnabled,
      confirmed,
      questionPreviews: [
        ...(this.lesson.questionPreviews?.values() || []),
      ].flat(),
    }
  }

  disconnect({ emit = true, nextEntry = null } = {}) {
    this.entering = nextEntry
    this.closed = true
    const ws = this.ws
    this.#stopChannel(this.lesson)
    if (ws?.readyState === 1) {
      ws.send(JSON.stringify({ op: "leavelesson", lessonid: this.lesson?.id }))
      ws.close()
    }
    else {
      ws?.terminate()
    }
    if (emit)
      this.emit("state")
  }

  logout() {
    this.loginAbort?.abort()
    this.loginAbort = null
    const scope = this.requestScope()
    this.epoch++
    this.requestGate.resumeAuth(scope)
    this.profile = null
    this.disconnect({ emit: false })
    this.cookies.clear()
    this.sessionExpiresAt = null
    this.checkins?.clear()
    this.pendingCheckins?.clear()
    this.lessonContexts.clear()
    this.lesson = null
    this.qrToken = null
    this.emit("state")
  }
}
module.exports = {
  Platform,
  PlatformError,
  normalizeProblem,
  cleanText,
  responseCookies,
  BASE,
}
