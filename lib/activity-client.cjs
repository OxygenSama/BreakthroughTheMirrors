const { inspectReceipt, httpBody } = require("./api-receipt.cjs")
const {
  normalizePaper,
  checkCover,
  hasAnswer,
  sameAnswer,
  completeAnswers,
  missingAnswers,
} = require("./exam-client.cjs")
const { reportedProgress } = require("./homework-history.cjs")
const { timeLeftMs } = require("./homework-time.cjs")
const { homeworkHeaders, dataOf } = require("./homework.cjs")

const numeric = value => /^\d{1,30}$/.test(String(value || ""))
const flagged = value => !!value && value !== "0" && value !== "false"

function exerciseProblems(data) {
  const problems = Array.isArray(data?.problems)
    ? data.problems
    : []
  return flagged(data?.has_problem_dict)
    ? problems.flatMap(group => (Array.isArray(group?.problems)
        ? group.problems
        : []))
    : problems
}

function officialExercise(started, reason) {
  return started
    ? { officialAction: "only", message: `${reason}，请在官方页面继续作答。` }
    : {
        officialAction: "start",
        message: "请先在官方页面手动点击「开始答题」，再返回破镜点击「托管答题」。",
      }
}

class ActivityClient {
  constructor(platform, item) {
    this.platform = platform
    this.item = item
    this.owner = platform.profile?.id
    this.epoch = platform.epoch
  }

  check() {
    if (this.authBlocked)
      throw Object.assign(new Error("小测认证已暂停，请手动重连"), { code: 401 })
    if (this.platform.profile?.id !== this.owner || this.platform.epoch !== this.epoch)
      throw new Error("账号已切换，作业任务已暂停")
  }

  async request(route, options = {}) {
    this.check()
    const csrf = this.platform.cookies?.get("csrftoken")
    const response = await this.platform.request(route, {
      ...options,
      beforeSend: () => {
        this.check()
        options.beforeSend?.()
        if (options.method !== "POST")
          return
        if (/start_quiz/.test(route)) {
          this.beforeStart?.()
          this.onStartRequested?.()
          this.startRequested = true
        }
        else {
          this.beforeWrite?.({ sending: true })
          if (/entire_quiz_submit/.test(route)) {
            this.beforeSubmit?.()
            this.onSubmitRequested?.()
          }
        }
      },
      headers: {
        ...homeworkHeaders(this.item),
        "X-Requested-With": "XMLHttpRequest",
        ...(csrf
          ? { "X-CSRFToken": csrf }
          : {}),
        ...options.headers,
      },
    })
    this.check()
    if ([401, 403].includes(response.status))
      this.authBlocked = true
    return httpBody(response)
  }

  async leaf() {
    const i = this.item
    if (!numeric(i.courseId) || !numeric(i.leafId) || !numeric(i.skuId))
      throw new Error("作业编号不完整")
    const data = dataOf(
      await this.request(
        `/mooc-api/v1/lms/learn/leaf_info/${i.courseId}/${i.leafId}/?classroom_id=${i.courseId}&sku_id=${i.skuId}`,
      ),
    )
    this.onStartEvidence?.(data, "detail")
    if (flagged(data.is_locked) || flagged(data.is_deleted))
      throw new Error("该作业尚未开放或已移除")
    return data
  }
}

// Ordinary exercises have no start-paper transaction. Opening their published
// questions starts a local task; it does not claim to start a platform timer.
class ExerciseClient extends ActivityClient {
  async read() {
    this.phase = "读取作业题目"
    this.paper = undefined
    const leaf = await this.leaf()
    let data
    if (!flagged(leaf.is_group_type)) {
      this.exerciseId = String(leaf.content_info?.leaf_type_id || this.item.resourceId || "")
      if (!numeric(this.exerciseId))
        throw new Error("未取得作业编号")
      data = dataOf(
        await this.request(
          `/mooc-api/v1/lms/exercise/get_exercise_list/${this.exerciseId}/${this.item.skuId}/`,
        ),
      )
      this.onStartEvidence?.(data, "detail")
    }
    // Starting on the official site can precede the first saved answer.
    const problems = exerciseProblems(data)
    const answered = problems.some(
      p => Number(p?.user?.my_count) > 0 || hasAnswer(p?.user?.answer),
    )
    const status = Math.max(
      reportedProgress(leaf, false),
      reportedProgress(data, false),
      Number(answered),
    )
    const cover = {
      title: this.item.title,
      result: { status },
      localOnly: true,
    }
    const reason
      = flagged(leaf.is_group_type) || flagged(data?.is_group_type)
        ? "这是小组作业"
        : flagged(data?.font)
          ? "题目使用特殊字体"
          : !problems.length
              ? "雨课堂暂未提供题目"
              : ""
    if (reason)
      Object.assign(cover, officialExercise(status !== 0, reason))
    else this.paper = data
    return cover
  }

  async cover() {
    return this.read()
  }

  async start() {
    this.startPaper = undefined
    const cover = await this.cover()
    if (cover.result.status >= 2)
      return { submitted: true }
    if (cover.officialAction)
      throw Object.assign(new Error(cover.message), { officialAction: cover.officialAction })
    if (cover.result.status === 1)
      return { external: true }
    this.beforeStart?.()
    this.check()
    this.startPaper = this.paper
    return { started: true, localOnly: true }
  }

  async prepare({ readOnly = false } = {}) {
    this.check()
    // Reuse the final start check once. Retries and later reviews need fresh answers.
    const cached = readOnly ? this.paper : this.startPaper
    this.startPaper = undefined
    if (!cached) {
      const cover = await this.read()
      if (cover.result.status >= 2 && !readOnly)
        return { submitted: true }
      if (cover.officialAction)
        throw Object.assign(new Error(cover.message), { officialAction: cover.officialAction })
    }
    const data = cached ?? this.paper
    return {
      questions: normalizePaper({
        ...data,
        has_problem_dict: flagged(data.has_problem_dict),
        problems: (data.problems || []).map(p => ({
          ...p,
          ...p.content,
        })),
      }),
      timing: {},
      cover: {},
    }
  }

  async savedAnswers() {
    if (!this.paper)
      await this.read()
    if (!this.paper)
      throw new Error("请在官方页面核对已填答案")
    return new Map(
      exerciseProblems(this.paper)
        .filter(p => hasAnswer(p.user?.answer))
        .map(p => [
          String(p.problem_id ?? p.id ?? p.content?.id),
          p.user.answer,
        ]),
    )
  }

  async timing() {
    return {}
  }
}

class QuizClient extends ActivityClient {
  async identify() {
    if (this.quizId)
      return
    const data = dataOf(
      await this.request(
        `/edu_admin/leaf_level_info/?leaf_level_id=${encodeURIComponent(this.item.leafId)}`,
      ),
    )
    if (String(data.classroom_id) !== String(this.item.courseId) || !numeric(data.courseware_id))
      throw new Error("未取得当前课程的小测编号")
    this.quizId = String(data.courseware_id)
    this.onStartEvidence?.(data, "detail")
  }

  async api(action, data) {
    await this.identify()
    const payload = {
      classroom_id: String(this.item.courseId),
      quiz_id: this.quizId,
    }
    const body = await this.request(
      `/v2/api/web/quiz/${action}${data === undefined
        ? `?${new URLSearchParams(payload)}`
        : ""}`,
      data === undefined
        ? {}
        : {
            method: "POST",
            data: {
              ...payload,
              ...data,
            },
          },
    )
    const { consistent, failure } = inspectReceipt(body)
    if (!consistent || body.errcode === undefined) {
      if ([401, 403, 10011].includes(failure))
        this.authBlocked = true
      const message = this.authBlocked
        ? "小测会话已失效，已暂停请求，请手动重连"
        : `小测接口未确认操作${failure
          ? `（${failure}）`
          : ""}`
      throw Object.assign(new Error(message), { code: failure ?? -1 })
    }
    return body.data
  }

  async cover() {
    const status = await this.api("user_quiz_status")
    const code = status?.status
    if (!["number", "string"].includes(typeof code) || !/^[0-3]$/.test(String(code)))
      throw new Error("小测状态暂不可确认，请查看官方页面")
    this.onStartEvidence?.(status, "detail")
    const info = checkCover(await this.api("quiz_info"))
    this.onStartEvidence?.(info, "detail")
    return {
      ...info,
      title: info.name || info.title || this.item.title,
      result: {
        status: code >= 2
          ? 2
          : Number(code),
      },
    }
  }

  async start() {
    this.startRequested = false
    const before = await this.cover()
    if (before.result.status >= 2)
      return { submitted: true }
    if (before.result.status === 1)
      return { external: true }
    this.beforeStart?.()
    this.check()
    this.phase = "发送小测开始请求"
    await this.api("start_quiz", {})
    const after = await this.cover()
    if (after.result.status !== 1)
      throw new Error("小测开始结果尚未确认，请核对官方页面，勿重复开始")
    return { started: true }
  }

  async timing() {
    return this.api("refresh_left_time")
  }

  async prepare({ readOnly = false } = {}) {
    const cover = await this.cover()
    if (cover.result.status >= 2)
      return { submitted: true }
    if (cover.result.status !== 1)
      throw new Error("小测尚未开始")
    const timing = await this.timing()
    const questions = await this.readQuestions()
    if (!readOnly && questions.some(q => !q.body || q.options.some(o => !o.content)))
      throw new Error("小测已开始，但题干或选项仅包含图片，当前自动解题不支持，请在官方页面作答")
    if (!readOnly)
      this.questions = questions
    return { questions, timing, cover }
  }

  async readQuestions() {
    const data = await this.api("shapes")
    const slides = data?.content?.Slides
    if (!Array.isArray(slides))
      throw new TypeError("小测题目格式暂不支持")
    const problems = slides
      .filter(s => s.Problem)
      .map((slide) => {
        const p = slide.Problem
        const types = {
          SingleChoice: 1,
          MultipleChoice: 1,
          MultipleChoiceMA: 2,
          FillBlank: 4,
          ShortAnswer: 5,
          Judgement: 6,
        }
        return {
          ...p,
          rawSlide: slide,
          id: p.ProblemID,
          ProblemType: types[p.Type],
          Body: p.Body || p.body || p.Title || "",
          Options: (p.Bullets || []).map(o => ({
            key: o.Label,
            value: o.Content || o.content || o.value || "",
          })),
          ...(!p.Bullets
            ? { Options: p.Options || [] }
            : {}),
        }
      })
    return normalizePaper({ problems })
  }

  validate(results) {
    if (!completeAnswers(this.questions, results))
      throw new Error("小测答案不完整，未写入")
  }

  answer(result) {
    return Array.isArray(result)
      ? result.join("")
      : result
  }

  async savedAnswers() {
    const cached = await this.api("get_result_cache")
    if (!cached || typeof cached !== "object")
      throw new Error("未能读取小测答案")
    return new Map(Object.entries(cached).filter(([, value]) => hasAnswer(value)))
  }

  async verify(results) {
    const cached = await this.savedAnswers()
    if (
      cached.size !== results.length
      || results.some(r => !sameAnswer(cached.get(String(r.problem_id)), this.answer(r.result)))
    ) {
      throw new Error("小测答案保存未完整确认，未交卷")
    }
    return { verifiedAnswers: results.length }
  }

  async guard(checkPaper) {
    this.check()
    this.beforeWrite?.()
    const cover = await this.cover()
    if (checkPaper)
      await checkPaper(cover)
    if (cover.result.status !== 1)
      throw new Error("小测不在作答状态")
    const timing = await this.timing()
    timeLeftMs(timing)
    this.check()
    this.beforeWrite?.({ cover, timing })
  }

  async saveAnswers(results, previous, { overwrite = false, checkPaper } = {}) {
    this.validate(results)
    await this.guard(checkPaper)
    const writes = missingAnswers(
      results,
      await this.savedAnswers(),
      "小测已有不同作答，软件未覆盖",
      value => this.answer(value),
      previous,
      { overwrite },
    )
    this.check()
    this.beforeWrite?.()
    if (writes.length) {
      await this.api("cache_each_result", {
        results: writes.map(r => ({
          problemID: String(r.problem_id),
          result: this.answer(r.result),
          time: Math.floor(Date.now() / 1000),
        })),
      })
    }
    return {
      saved: true,
      ...(await this.verify(results)),
    }
  }

  async submitSaved(results, { checkPaper } = {}) {
    this.validate(results)
    this.beforeSubmit?.()
    await this.guard(checkPaper)
    await this.verify(results)
    // A changed quiz can reuse every problem ID and answer key. Before the
    // single POST, confirm the current status, questions and cached values.
    if (checkPaper) {
      await this.guard(checkPaper)
      await this.verify(results)
    }
    this.beforeSubmit?.()
    await this.api("entire_quiz_submit", {
      user_id: this.platform.profile.userId || this.platform.profile.id,
      results: results.map(r => ({
        problemID: String(r.problem_id),
        result: this.answer(r.result),
        time: Math.floor(Date.now() / 1000),
      })),
    })
    if ((await this.cover()).result.status < 2)
      throw new Error("小测交卷结果尚未确认，请核对官方页面")
    return { confirmed: true }
  }
}
module.exports = { ExerciseClient, QuizClient, officialExercise }
