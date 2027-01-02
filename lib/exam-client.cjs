const { isDeepStrictEqual } = require("node:util")
const { inspectReceipt } = require("./api-receipt.cjs")
const { timeLeftMs } = require("./homework-time.cjs")
const { homeworkHeaders, homeworkData } = require("./homework.cjs")
const { cleanText, responseCookies } = require("./platform.cjs")
const { createRequestGate } = require("./request-gate.cjs")

const examHosts = new Set([
  "examination.xuetangx.com",
  "examination.yuketang.cn",
  "changjiang-exam.yuketang.cn",
])
function hasAnswer(value) {
  return (
    value != null
    && (typeof value === "string"
      ? !!value.trim()
      : Array.isArray(value)
        ? value.some(hasAnswer)
        : typeof value === "object"
          ? Object.values(value).some(hasAnswer)
          : true)
  )
}
// A partial answer on the platform counts as work in progress. A new write
// must be complete, including each individual blank.
function filled(value) {
  return (
    value != null
    && (typeof value === "string"
      ? !!value.trim()
      : typeof value === "object"
        ? Object.keys(value).length > 0 && Object.values(value).every(filled)
        : true)
  )
}
function completeAnswers(questions, results) {
  if (!questions?.length || !Array.isArray(results) || results.length !== questions.length)
    return false
  const expected = new Map(questions.map(q => [
    String(q.id),
    q,
  ]))
  for (const r of results) {
    const question = expected.get(String(r?.problem_id))
    if (r?.problem_id == null || !question)
      return false
    expected.delete(String(r.problem_id))
    // A text answer carries empty picture and attachment lists by design.
    if (question.type === 5 && r.result && Object.hasOwn(r.result, "content")) {
      if (typeof r.result.content !== "string" || !r.result.content.trim())
        return false
    }
    else if (!filled(r.result)) {
      return false
    }
  }
  return true
}
function canonicalAnswer(value) {
  return Array.isArray(value)
    ? value.map(canonicalAnswer).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(k => [
              k,
              canonicalAnswer(value[k]),
            ]),
        )
      : value
}
function sameAnswer(a, b) {
  return JSON.stringify(canonicalAnswer(a)) === JSON.stringify(canonicalAnswer(b))
}
function missingAnswers(
  results,
  saved,
  conflict,
  encode = value => value,
  previous,
  { overwrite = false } = {},
) {
  if (overwrite && !previous)
    throw new Error("请重新接管并确认覆盖")
  // Editing or consenting to overwrite never accepts changes made on another device.
  if (
    previous
    && (saved.size !== previous.size
      || [...previous].some(
        ([id, value]) => !saved.has(id) || !isDeepStrictEqual(value, saved.get(id)),
      ))
  ) {
    throw new Error("平台已保存的作答发生变化，未覆盖，请重新核对")
  }
  const expected = new Map(results.map(r => [
    String(r.problem_id),
    encode(r.result),
  ]))
  for (const [id, value] of saved) {
    if (!expected.has(id) || (!overwrite && !sameAnswer(value, expected.get(id))))
      throw new Error(conflict)
  }
  return results.filter((r) => {
    const id = String(r.problem_id)
    return !saved.has(id) || (overwrite && !sameAnswer(saved.get(id), expected.get(id)))
  })
}
function coverStatus(cover) {
  const value = cover?.result?.status
  if (
    !["string", "number"].includes(typeof value)
    || !/^\d+$/.test(String(value))
    || !Number.isSafeInteger(Number(value))
  ) {
    throw new Error("无法确认考试状态，未开始")
  }
  if ([0, false, "0"].includes(cover.show_perm) || [1, true, "1"].includes(cover.is_locked))
    throw new Error("作业未开放，未开始答题")
  return Number(value)
}
function officialOnly(message) {
  return Object.assign(new Error(message), { officialAction: "only" })
}
function checkCover(cover) {
  if (
    cover.identity_auth
    || cover.capture_screen
    || cover.app_capture_screen
    || cover.online_proctor
    || cover.web_random_take_face_photo
    || cover.open_screen_cuts
    || cover.page_switch_detection
    || cover.face_auth_status?.online_proctor
  ) {
    throw officialOnly("该试卷启用了身份验证或监考，请在官方页面作答")
  }
  if (cover.is_offline || cover.open_access_restriction || cover.open_access_restriction_for_graph)
    throw officialOnly("该试卷有访问限制，请在官方页面确认")
  return cover
}
function normalizePaper(data) {
  const groups = data.has_problem_dict
    ? data.problems || []
    : [
        { problems: data.problems || [] },
      ]
  const questions = []
  for (const group of groups) {
    for (const raw of group.problems || []) {
      const id = String(raw.problem_id ?? raw.id ?? "")
      const content = raw.content || raw
      const type = Number(
        raw.ProblemType
        ?? content.ProblemType
        ?? {
          SingleChoice: 1,
          MultipleChoice: 2,
          FillBlank: 4,
          ShortAnswer: 5,
          Judgement: 6,
        }[content.Type],
      )
      if (!/^\d+$/.test(id))
        throw new Error("题目编号异常")
      if (![1, 2, 4, 5, 6].includes(type))
        throw new Error("暂不支持该作业中的题型")
      const options = (content.Options || []).map((o, i) => ({
        label: String.fromCharCode(65 + i),
        key: o.key ?? String.fromCharCode(65 + i),
        content: cleanText(o.value ?? o.content ?? ""),
      }))
      questions.push({
        id,
        type,
        body: cleanText(content.Body ?? raw.Body ?? ""),
        html: String(content.Body ?? raw.Body ?? ""),
        groupHtml: String(group.Body || ""),
        options,
        ...(group.order !== undefined
          ? { parentOrder: group.order }
          : {}),
        raw,
      })
    }
  }
  if (!questions.length)
    throw new Error("官方未返回题目")
  return questions
}
class ExamClient {
  constructor(platform, item, { fetcher = fetch, readSession } = {}) {
    this.platform = platform
    this.item = item
    this.requestGate = platform.requestGate || createRequestGate()
    this.requestScope = require("node:crypto").randomUUID()
    this.fetcher = fetcher
    this.readSession = readSession
    this.cookies = new Map()
    this.owner = platform.profile?.id
    this.epoch = platform.epoch
  }

  check() {
    if (this.platform.profile?.id !== this.owner || this.platform.epoch !== this.epoch)
      throw new Error("账号已切换，作业任务已暂停")
  }

  async leaf() {
    this.phase = "读取作业详情"
    this.check()
    const i = this.item
    if (i.source === "classroom-exam") {
      if (!/^\d{1,30}$/.test(String(i.examId)) || !/^\d{1,30}$/.test(String(i.courseId)))
        throw new Error("课堂试卷编号无效")
      this.examId = String(i.examId)
      return {
        content_info: { leaf_type_id: this.examId },
      }
    }
    const data = homeworkData(
      await this.platform.request(
        `/mooc-api/v1/lms/learn/leaf_info/${i.courseId}/${i.leafId}/?classroom_id=${i.courseId}&sku_id=${i.skuId}`,
        {
          headers: homeworkHeaders(i),
        },
      ),
    )
    this.check()
    if (data.is_locked || data.is_deleted)
      throw new Error("作业未开放")
    const examId = String(data.content_info?.leaf_type_id || i.resourceId || "")
    if (!/^\d+$/.test(examId))
      throw new Error("未取得作业编号")
    const expected = this.examId || i.examId || i.resourceId
    if (expected && String(expected) !== examId)
      throw Object.assign(new Error("试卷编号已变化，请刷新作业并重新核对"), { paperReplaced: true })
    this.leafInfo = data
    this.examId = examId
    this.onStartEvidence?.(data, "detail")
    return data
  }

  async cover() {
    this.phase = "读取试卷状态"
    this.check()
    if (!this.examId)
      await this.leaf()
    this.phase = "读取试卷状态"
    const response = await this.platform.request(
      `/v/exam/cover?exam_id=${this.examId}&classroom_id=${this.item.courseId}`,
      {
        headers: homeworkHeaders(this.item),
      },
    )
    this.check()
    this.coverInfo = checkCover(homeworkData(response))
    this.onStartEvidence?.(this.coverInfo)
    return this.coverInfo
  }

  async login({ starting = false } = {}) {
    const cover = await this.cover()
    if (starting) {
      if (coverStatus(cover) !== 0)
        return cover
      this.beforeStart?.()
    }
    this.phase = "获取考试授权"
    const headers = {
      ...homeworkHeaders(this.item),
      "x-csrftoken": this.platform.cookies.get("csrftoken") || "",
    }
    const data = homeworkData(
      await this.platform.request("/v/exam/gen_token", {
        method: "POST",
        headers,
        beforeSend: () => {
          this.check()
          if (starting)
            this.beforeStart?.()
        },
        data: { exam_id: this.examId, classroom_id: this.item.courseId },
      }),
    )
    this.check()
    const origin = new URL(data.exam_host || "https://examination.xuetangx.com")
    if (origin.protocol !== "https:" || !examHosts.has(origin.hostname))
      throw new Error("官方考试登录地址异常")
    this.origin = origin.origin
    const u = new URL("/login", this.origin)
    u.search = new URLSearchParams({
      exam_id: this.examId,
      user_id: String(data.user_id),
      crypt: data.token,
      next: `${this.origin}/exam/${this.examId}?isFrom=2`,
      language: "zh",
    }).toString()
    this.phase = "连接官方考试页面"
    await this.transport(u.pathname + u.search)
    this.check()
    return this.coverInfo
  }

  async transport(route, { method = "GET", data, json = false } = {}) {
    this.check()
    let url = new URL(route, this.origin)
    for (let redirects = 0; redirects < 6; redirects++) {
      if (url.origin !== this.origin)
        throw new Error("考试页面跳转异常")
      const key
        = method === "GET"
          ? require("node:crypto")
              .createHash("sha256")
              .update(JSON.stringify([
                this.requestScope,
                url.href,
                json,
                [...this.cookies],
              ]))
              .digest("hex")
          : null
      const output = await this.requestGate.run(
        {
          scope: this.requestScope,
          key,
          priority: method !== "GET",
          validate: () => {
            this.check()
            if (method !== "GET") {
              if (url.pathname.endsWith("/start_paper"))
                this.beforeStart?.()
              if (/answer_problem|submit_paper/.test(url.pathname))
                this.beforeWrite?.({ sending: true })
              if (url.pathname.endsWith("/submit_paper"))
                this.beforeSubmit?.()
            }
          },
        },
        async () => {
          const headers = {
            "Accept": json ? "application/json" : "text/html",
            "Referer": `${this.origin}/exam/${this.examId}`,
            "X-Requested-With": "XMLHttpRequest",
          }
          if (this.cookies.size)
            headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ")
          if (this.cookies.has("csrftoken"))
            headers["X-CSRFToken"] = this.cookies.get("csrftoken")
          if (data !== undefined)
            headers["Content-Type"] = "application/json"
          let response
          if (method === "POST" && url.pathname.endsWith("/start_paper")) {
            this.onStartRequested?.()
            this.startRequested = true
          }
          const requestBody = data === undefined
            ? undefined
            : JSON.stringify(data)
          if (method === "POST" && url.pathname.endsWith("/submit_paper"))
            this.onSubmitRequested?.()
          try {
            response = await this.fetcher(url, {
              method,
              headers,
              body: requestBody,
              redirect: "manual",
              signal: AbortSignal.timeout(20000),
            })
          }
          catch {
            throw new Error("连接官方考试服务失败")
          }
          this.check()
          if (response.status === 429)
            throw this.requestGate.rateLimited(response.headers.get("retry-after"))
          const rejectAuth = (code, message) => {
            this.authBlocked = true
            this.requestGate.pauseAuth(this.requestScope, { code, message })
            throw Object.assign(new Error(message), { code })
          }
          if ([401, 403].includes(response.status))
            rejectAuth(response.status, "考试认证已失效或访问被拒绝，已暂停请求，请手动重连")
          for (const h of responseCookies(response.headers)) {
            const p = h.split(";")[0]
            const at = p.indexOf("=")
            if (at > 0) {
              const name = p.slice(0, at).trim()
              const value = p.slice(at + 1).trim()
              if (!value || /max-age=0(?:;|$)/i.test(h))
                this.cookies.delete(name)
              else this.cookies.set(name, value)
            }
          }
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            // Only reads follow redirects. A write may already have reached
            // the server and must never be repeated at the redirect destination.
            if (method !== "GET") {
              throw Object.assign(new Error("写入请求发生跳转，未重复发送，请核对官方记录"), {
                code: response.status,
              })
            }
            const location = response.headers.get("location")
            if (!location)
              throw new Error("考试登录跳转失败")
            return { redirect: location }
          }
          if (!response.ok) {
            throw Object.assign(new Error(`官方考试服务返回 HTTP ${response.status}`), {
              code: response.status,
            })
          }
          if (!json) {
            await response.arrayBuffer()
            this.requestGate.success()
            return { data: undefined }
          }
          let body
          try {
            body = await response.json()
          }
          catch {
            rejectAuth(401, "考试响应无法核对，已暂停请求，请手动重连")
          }
          const { consistent, failure } = inspectReceipt(body)
          if (failure === 10011) {
            rejectAuth(
              failure,
              "考试会话已失效，可能被其他页面或设备登录替换。已停止写入，请核对官方记录并手动重连",
            )
          }
          if ([401, 403].includes(failure))
            rejectAuth(failure, "考试会话已失效，请核对官方记录并手动重连")
          if (!consistent || body.errcode === undefined) {
            throw Object.assign(
              new Error(`官方考试服务未确认操作${failure
                ? `（${failure}）`
                : ""}`),
              { code: failure ?? -1 },
            )
          }
          this.requestGate.success()
          return { data: body.data }
        },
      )
      if (output.redirect) {
        url = new URL(output.redirect, url)
        continue
      }
      return structuredClone(output.data)
    }
    throw new Error("考试登录跳转过多")
  }

  async start() {
    this.startRequested = false
    const outcome = (cover) => {
      const status = coverStatus(cover)
      return status >= 2
        ? { submitted: true }
        : status === 1
          ? { external: true }
          : null
    }
    const initial = outcome(await this.cover())
    if (initial)
      return initial
    const loginCover = await this.login({ starting: true })
    const changed = loginCover && outcome(loginCover)
    if (changed)
      return changed
    const latest = outcome(await this.cover())
    if (latest)
      return latest
    this.phase = "读取考试入口"
    await this.transport(`/exam_room/entry_info?exam_id=${this.examId}`, { json: true })
    this.check()
    const before = outcome(await this.cover())
    if (before)
      return before
    this.beforeStart?.()
    this.phase = "发送开始请求"
    await this.transport("/exam_room/start_paper", {
      method: "POST",
      data: { exam_id: this.examId },
      json: true,
    })
    const confirmed = await this.cover()
    if (Number(confirmed.result?.status) !== 1)
      throw new Error("开始请求结果尚未确认，请查看官方页面，勿重复开始")
    return { started: true }
  }

  async prepare({ readOnly = false } = {}) {
    await this.cover()
    if (Number(this.coverInfo.result?.status) >= 2)
      return { submitted: true }
    if (Number(this.coverInfo.result?.status) !== 1)
      throw new Error("请先在官方页面开始试卷，再生成并保存答案")
    if (!this.origin || !this.cookies.size) {
      const session = await this.readSession?.(this.item.courseId, this.examId)
      this.check()
      const host = session?.origin
        ? new URL(session.origin).hostname
        : null
      if (session?.cookies?.length && examHosts.has(host) && session.origin === `https://${host}`) {
        this.origin = session.origin
        this.cookies = new Map(session.cookies)
      }
      else if (readOnly) {
        return { unavailable: true }
      }
      else {
        await this.login()
      }
    }
    if (Number(this.coverInfo.result?.status) >= 2)
      return { submitted: true }
    const timing = await this.timing()
    timeLeftMs(timing)
    const questions = await this.readQuestions()
    if (!readOnly)
      this.questions = questions
    return { questions, timing, cover: this.coverInfo }
  }

  async readQuestions() {
    const paper = await this.transport(`/exam_room/show_paper?exam_id=${this.examId}`, {
      json: true,
    })
    this.check()
    if (paper.font)
      throw officialOnly("试卷使用特殊字体，请在官方页面作答")
    return normalizePaper(paper)
  }

  async timing() {
    return this.transport(`/exam_room/refresh_time?exam_id=${this.examId}`, { json: true })
  }

  validateAnswers(results) {
    this.check()
    if (!completeAnswers(this.questions, results))
      throw new Error("答案不完整，未交卷")
  }

  async guardWrite(checkPaper) {
    this.check()
    this.beforeWrite?.()
    // The old exam can still be open after a course leaf points elsewhere.
    // Check the association itself before relying on that exam's cover.
    if (checkPaper && this.item.source !== "classroom-exam" && this.item.leafId)
      await this.leaf()
    const cover = await this.cover()
    if (checkPaper)
      await checkPaper(cover)
    if (Number(cover.result?.status) !== 1)
      throw new Error("试卷不在作答状态，未交卷")
    const timing = await this.timing()
    timeLeftMs(timing)
    this.check()
    this.beforeWrite?.({ cover, timing })
  }

  async savedAnswers() {
    const cached = await this.transport(`/exam_room/cache_results?exam_id=${this.examId}`, {
      json: true,
    })
    if (!Array.isArray(cached?.results))
      throw new TypeError("未能读取已填答案")
    return new Map(
      cached.results
        .filter(entry => hasAnswer(entry.result))
        .map(entry => [
          String(entry.problem_id),
          entry.result,
        ]),
    )
  }

  async verifySavedAnswers(results) {
    this.validateAnswers(results)
    const saved = await this.savedAnswers()
    if (
      saved.size !== results.length
      || results.some(entry => !sameAnswer(saved.get(String(entry.problem_id)), entry.result))
    ) {
      throw new Error("官方未完整保存答案，已阻止交卷")
    }
    this.check()
    this.beforeWrite?.()
    return { verifiedAnswers: results.length }
  }

  async saveAnswers(results, previous, { overwrite = false, checkPaper } = {}) {
    this.validateAnswers(results)
    await this.guardWrite(checkPaper)
    const writes = missingAnswers(
      results,
      await this.savedAnswers(),
      "官方已保存不同作答，软件未覆盖；请核对官方页面",
      undefined,
      previous,
      { overwrite },
    )
    this.check()
    this.beforeWrite?.()
    if (writes.length) {
      await this.transport("/exam_room/answer_problem", {
        method: "POST",
        data: { exam_id: this.examId, results: writes, record: [] },
        json: true,
      })
    }
    return {
      saved: true,
      ...(await this.verifySavedAnswers(results)),
    }
  }

  async submitSaved(results, { checkPaper } = {}) {
    this.validateAnswers(results)
    this.beforeSubmit?.()
    await this.guardWrite(checkPaper)
    await this.verifySavedAnswers(results)
    // The first readback can outlive a paper edit. Recheck the paper, then
    // the answers, even when retrying a verified save or running a timer.
    await this.guardWrite(checkPaper)
    await this.verifySavedAnswers(results)
    this.beforeSubmit?.()
    await this.transport("/exam_room/submit_paper", {
      method: "POST",
      data: { exam_id: this.examId, results },
      json: true,
    })
    const cover = await this.cover()
    if (Number(cover.result?.status) < 2 || !Number.isFinite(Number(cover.result?.status)))
      throw new Error("未确认交卷成功，请在官方页面核对，勿重复交卷")
    return { confirmed: true }
  }

  async submit(results) {
    await this.saveAnswers(results)
    return this.submitSaved(results)
  }
}
module.exports = {
  ExamClient,
  normalizePaper,
  checkCover,
  coverStatus,
  hasAnswer,
  sameAnswer,
  completeAnswers,
  missingAnswers,
}
