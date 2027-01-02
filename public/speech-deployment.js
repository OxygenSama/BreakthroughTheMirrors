;(function (root) {
  function create({ api, toast, showAnimated, dismissAnimated }) {
    const $ = s => document.querySelector(s)
    const dialog = $("#speech-dialog")
    const confirm = $("#speech-deploy")
    const later = $("#speech-later")
    const count = $("#speech-countdown")
    const setting = $("#speech-setting-deploy")
    let live = null
    let source = null
    let busy = false
    let timer = 0
    let hiddenUntilChange = false
    let reported = false
    function report(active) {
      if (reported === active)
        return
      reported = active
      root.pojingDesktop?.reportError?.("speech", active)
    }
    function progress(scope, status) {
      const container = $(`#speech-${scope}-progress`)
      const bar = container.querySelector("progress")
      const data = status.progress
      const deploying = status.phase === "deploying"
      container.hidden = !deploying && status.phase !== "error"
      bar.hidden = !deploying
      const label = $(`#speech-${scope}-message`)
      if (label.textContent !== status.message)
        label.textContent = status.message
      const percent = $(`#speech-${scope}-percent`)
      if (data?.total > 0) {
        const amount = Math.min(100, Math.floor((100 * data.done) / data.total))
        bar.value = amount
        percent.textContent = `${amount}%`
      }
      else {
        bar.removeAttribute("value")
        percent.textContent = data?.done
          ? `${Math.floor(data.done / 1048576)} MB`
          : ""
      }
    }
    function updateCount() {
      const status = live
      if (status?.phase !== "prompt" || !status.autoAt) {
        count.hidden = true
        return
      }
      const seconds = Math.max(0, Math.ceil((status.autoAt - Date.now()) / 1000))
      count.hidden = false
      count.textContent = `${seconds} 秒后自动部署`
    }
    function hide() {
      clearInterval(timer)
      timer = 0
      source = null
      return dismissAnimated("#speech-dialog", () => {
        if (source)
          paint()
      })
    }
    function paint() {
      if (live) {
        $("#speech-setting").hidden = !live.available
        $("#speech-setting-suffix").hidden = live.ready || live.phase === "deploying"
        setting.disabled = busy || live.ready || live.phase === "deploying"
        setting.textContent = live.ready
          ? "已部署"
          : live.phase === "deploying"
            ? "部署中"
            : live.phase === "error"
              ? "重新部署"
              : "部署"
        progress("setting", live)
      }
      const status = live
      if (!source)
        return
      if (!status || status.ready || (source === "homework" && status.phase === "idle")) {
        hide()
        return
      }
      const deploying = status.phase === "deploying"
      const failed = status.phase === "error"
      const note = "英文模型约 488 MB，录音将在本机转写。"
      $("#speech-title").textContent = failed
        ? "听力模型部署失败"
        : deploying
          ? "正在部署听力模型"
          : "部署听力模型"
      const intro = deploying
        ? ""
        : source === "course"
          ? "是否先下载听力模型？"
          : source === "settings"
            ? ""
            : "检测到听力作业，部署后将继续作答。"
      $("#speech-description").textContent = intro + note
      progress("detail", status)
      later.textContent = deploying
        ? "转到后台"
        : failed ? "关闭" : "暂不部署"
      later.disabled = busy
      confirm.disabled = busy
      confirm.hidden = deploying
      confirm.textContent = failed ? "重试" : "部署"
      clearInterval(timer)
      timer = 0
      updateCount()
      if (!count.hidden)
        timer = setInterval(updateCount, 250)
      if (!dialog.classList.contains("closing") && !dialog.open)
        showAnimated("#speech-dialog")
    }
    function sync(status) {
      if (!status || (live && live.revision > status.revision))
        return
      if (status.phase === "error") {
        if (live && live.phase !== "error")
          report(true)
      }
      else if (status.ready || status.phase === "idle") {
        report(false)
      }
      if (live?.phase !== status.phase)
        hiddenUntilChange = false
      live = status
      if (status.required && !hiddenUntilChange)
        source = "homework"
      if (source === "course" && status.phase === "prompt")
        source = "homework"
      paint()
    }
    async function refresh({ verify = false } = {}) {
      const previous = live
      try {
        sync(await api(verify ? "/speech-deployment?verify=1" : "/speech-deployment"))
      }
      catch (error) {
        if (previous === live && error?.name !== "AbortError" && error?.code !== "aborted")
          report(true)
        throw error
      }
    }
    async function offer(valid) {
      await refresh({ verify: true })
      if (!valid() || !live?.available || live.ready || live.phase === "deploying" || source)
        return false
      source = "course"
      paint()
      return true
    }
    async function action(type) {
      if (busy)
        return
      const status = live
      if (type === "skip" && (!status?.required || status.phase === "deploying")) {
        hiddenUntilChange = true
        await hide()
        return
      }
      busy = true
      paint()
      try {
        sync(await api("/speech-deployment", { action: type, revision: status.revision }))
      }
      catch (error) {
        if (error?.name === "AbortError" || error?.code === "aborted")
          return
        if (type === "deploy" && status === live)
          report(true)
        toast(error.message)
      }
      finally {
        busy = false
        paint()
      }
    }
    setting.onclick = () => {
      if (live?.ready || busy)
        return
      source = "settings"
      hiddenUntilChange = false
      action("deploy")
    }
    confirm.onclick = () => action("deploy")
    later.onclick = () => action("skip")
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault()
      action("skip")
    })
    return {
      sync,
      refresh,
      offer,
      isBusy: () => busy || !!live?.required || live?.phase === "deploying",
    }
  }
  root.pojingSpeechUI = { create }
})(globalThis)
