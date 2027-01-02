"use strict"

// Only these local strings may reach the Windows notification center. Titles,
// course names, account IDs, prompts, paths and error bodies stay in the app.
const messages = {
  "homework-list": ["作业列表加载失败", "请在作业页查看失败的课程并重新加载。"],
  "homework-history": ["历史作业加载失败", "部分作业可能未显示，请在历史作业中重新加载。"],
  "homework-read": ["作业读取失败", "请重新打开作业详情，核对平台上的作答状态。"],
  "homework-start": ["开始答题失败", "请在官方页面手动开始，再返回破镜点击「托管答题」。"],
  "homework-receipt": [
    "未确认是否开始答题",
    "请到官方页面核对。若未开始，请手动开始后返回托管答题。",
  ],
  "homework-restricted": ["暂时无法托管作业", "当前题目无法在破镜中读取，请在官方页面继续作答。"],
  "homework-generate": ["作业答案生成失败", "请在作业详情查看进度和重试方式。"],
  "homework-save": ["作业答案保存失败", "请在作业详情核对答案和保存状态。"],
  "homework-storage": ["本机作业记录未保存", "请检查磁盘空间和文件占用，并在作业页核对进度。"],
  "homework-locked": ["本机作业记录读取失败", "已暂停作答和交卷。请在官方页面处理，检查文件占用后重启破镜。"],
  "homework-archive": ["部分作业详情读取失败", "已保留本机记录，请在官方页面核对答案。"],
  "homework-submit": ["作业交卷失败", "请在官方页面核对提交状态，避免重复交卷。"],
  "homework-uncertain": ["交卷结果待确认", "请到官方页面核对结果，勿重复交卷。"],
  "homework-review": ["作业解析生成失败", "请在作业详情查看原因并重试。"],
  "classroom-list": ["课堂列表加载失败", "请检查网络，稍后刷新课堂列表。"],
  "courses": ["课程加载失败", "请检查网络和登录状态，再重新加载课程。"],
  "checkin": ["签到失败", "请到雨课堂核对签到记录。"],
  "checkin-receipt": ["签到结果待确认", "请打开雨课堂核对签到状态。"],
  "checkin-scan": ["签到需要扫码", "请用手机扫描老师投屏的动态二维码。"],
  "classroom": ["课堂连接失败", "请在我的课堂中检查连接状态。"],
  "slides": ["课件加载或保存失败", "请在课堂中查看详情并重试。"],
  "answer": ["课堂作答失败", "请在课堂中核对题目和提交状态。"],
  "answer-submit": ["课堂答案提交失败", "请到雨课堂核对提交结果。"],
  "contribution": ["课堂消息未确认发送", "请在课堂中核对发送结果。"],
  "search": ["联网搜索失败", "回答可能缺少联网资料，请在应用中核对。"],
  "chat": ["AI 回复失败", "请在 AI 问答中查看原因并重试。"],
  "chat-history": ["对话读取或保存失败", "请检查本机存储，确认草稿已保存后再退出。"],
  "connection": ["API 连接失败", "请在设置中检查连接信息。"],
  "login": ["登录失败", "请返回破镜重新登录。"],
  "session-read": ["本机登录信息无法读取", "原文件已保留。本次登录不会保存，请检查文件占用后重启破镜。"],
  "connection-read": ["本机 API 设置无法读取", "已保留原文件并暂停自动答题，请检查文件占用后重启破镜。"],
  "session": ["登录已过期", "请返回破镜重新登录。"],
  "session-save": ["登录信息未保存", "请检查磁盘空间和文件占用，下次启动请核对账号。"],
  "official": ["官方页面打开失败", "请检查网络和登录状态后重试。"],
  "speech": ["听力模型部署失败", "请在设置中检查部署状态并重试。"],
  "speech-cache": ["听力缓存暂时不可用", "仍可转写音频，下次打开时可能需要重新转写。"],
  "update-check": ["检查更新失败", "请在设置中查看更新状态，稍后再试。"],
  "update-install": ["安装更新失败", "请在设置中查看当前版本和更新状态。"],
  "settings": ["设置读取或保存失败", "请检查本机设置，确认更改是否已保存。"],
  "startup": ["开机自启动设置失败", "请检查 Windows 启动应用中的对应版本。"],
  "notice": ["使用须知或许可加载失败", "请重新打开破镜后再试。"],
  "notices": ["公告加载失败", "请检查网络后重新加载公告。"],
  "application": ["破镜运行异常", "请返回应用查看提示。"],
  "operation": ["操作失败", "请返回破镜查看详情。"],
}

function homeworkFailure(job) {
  if (job.reviewError)
    return "homework-review"
  if (job.status !== "error" && job.status !== "platform")
    return null
  if (job.submissionIssue === "uncertain")
    return "homework-uncertain"
  if (job.submissionIssue || job.failureStage === "submit")
    return "homework-submit"
  if (job.deploymentFailed)
    return "speech"
  if (job.officialAction === "only")
    return "homework-restricted"
  if (job.startRequestSent && !job.appStarted)
    return "homework-receipt"
  if (job.officialAction === "start")
    return "homework-start"
  if (job.failureStage === "save")
    return "homework-save"
  if (job.failureStage === "prepare")
    return "homework-generate"
  return "homework-read"
}

function createDesktopAlerts({ transport, development = false }) {
  const active = new Map()
  let generation = 0
  let account = ""
  let serial = 0
  function clear() {
    generation++
    active.clear()
    transport.clear()
  }
  function setOwner(owner) {
    const next = String(owner ?? "")
    if (account !== next) {
      if (account)
        clear()
      account = next
    }
  }
  function report(code, failed = true, ref = "") {
    if (
      typeof code !== "string"
      || !Object.hasOwn(messages, code)
      || ![true, false, "once"].includes(failed)
      || typeof ref !== "string"
      || ref.length > 180
    ) {
      return false
    }
    const key = `${code}/${ref}`
    if (failed === false) {
      active.delete(key)
      return false
    }
    if (active.has(key))
      return false
    const [title, body] = messages[code]
    // Stateful notifications are sent on the edge only. One-off operations
    // instead use the transport's short cooldown for the same error.
    const id = failed === "once"
      ? key
      : String(++serial)
    const sent = transport.show({
      id,
      kind: code,
      owner: generation,
      title: (development ? "破镜开发版 · " : "破镜 · ") + title,
      body,
    })
    if (sent && failed === true) {
      if (active.size >= 512)
        active.delete(active.keys().next().value)
      active.set(key, true)
    }
    return sent
  }
  function observeJob(job) {
    if (!account || String(job.owner) !== account || !job.item?.id)
      return
    const ref = String(job.item.id)
    const code = homeworkFailure(job)
    if (code) {
      report(code, true, code === "speech"
        ? ""
        : ref)
    }
    // Do not re-arm during automatic retries. A different stage is a new error.
    if (
      [
        "active",
        "ready",
        "saved",
        "waiting",
        "submitted",
        "external",
        "cancelled",
      ].includes(
        job.status,
      )
      && !job.reviewError
    ) {
      for (const key of active.keys()) {
        if (key.startsWith("homework-") && key.endsWith(`/${ref}`))
          active.delete(key)
      }
    }
  }
  function bind(ipcMain, window, origin) {
    ipcMain.on("desktop-error-state", (event, code, failed, ref, ...extra) => {
      try {
        const frame = event.senderFrame
        if (
          extra.length
          || window.isDestroyed()
          || event.sender !== window.webContents
          || !frame
          || frame !== window.webContents.mainFrame
          || frame.parent
          || new URL(frame.url).origin !== origin
        ) {
          return
        }
        if (ref !== undefined && (typeof ref !== "string" || !/^[-:\w]{0,160}$/.test(ref)))
          return
        report(code, failed, ref)
      }
      catch {} // A destroyed frame or disabled desktop integration must not interrupt the app.
    })
  }
  return {
    bind,
    setOwner,
    report,
    observeJob,
    clear,
  }
}

module.exports = { createDesktopAlerts, homeworkFailure }
