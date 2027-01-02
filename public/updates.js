;(function (root) {
  "use strict"

  const dateFormat = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
  const time = value => dateFormat.format(value)
  const errors = {
    "access": "暂时无法读取发布信息",
    "rate-limit": "更新请求过于频繁",
    "network": "暂时无法连接更新服务",
    "timeout": "连接更新服务超时",
    "redirect": "发布地址发生变化",
    "invalid-version": "当前版本号无法识别",
    "response": "发布数据格式异常",
    "incomplete": "未能核对全部版本",
    "aborted": "更新检查已中断",
    "storage": "无法保存更新设置",
    "update-settings": "无法读取更新设置",
    "update-record": "无法读取更新记录",
    "file-busy": "更新文件暂时无法读取，请稍后重试",
    "busy": "检查中，请稍后再试",
    "asset": "发布的更新包无效",
    "integrity": "更新包校验失败",
    "signature": "无法验证更新包签名",
    "runtime": "当前运行环境不支持此更新包，请查看发布页",
  }
  const errorText = code => (Object.hasOwn(errors, code)
    ? errors[code]
    : "检查失败，请稍后再试")
  const readBlocked = error => error === "update-record" || error === "update-settings"
  const cancelled = error => error?.name === "AbortError" || error?.code === "aborted"
  const installing = phase => ["downloading", "verifying", "installing"].includes(phase)
  function percent({ done, total }) {
    if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0)
      return null
    return Math.min(100, Math.max(0, Math.floor((100 * done) / total)))
  }
  function describe(state) {
    const {
      enabled,
      checking,
      lastCheckedAt,
      nextCheckAt,
      available,
      retryAt,
      error,
      installation,
    } = state
    const phase = installation?.phase
    const version = installation?.version || available?.version
    const label = version
      ? ` ${version}`
      : ""
    const reason = error || installation?.error
    if (readBlocked(error)) {
      return {
        status: errorText(error),
        detail: error === "update-record"
          ? "自动更新已暂停，请重启破镜"
          : "自动检查已暂停，点击检查更新重试",
      }
    }
    if (phase === "downloading") {
      const progress = percent(installation)
      return {
        status: `正在下载${label}${progress === null
          ? "…"
          : ` · ${progress}%`}`,
        detail: "",
      }
    }
    if (phase === "verifying")
      return { status: `正在验证更新包${label}…`, detail: "" }
    if (phase === "installing")
      return { status: `正在安装${label}…`, detail: "" }
    const retry = enabled && nextCheckAt
      ? `将在 ${time(nextCheckAt)} 重试`
      : retryAt
        ? `请在 ${time(retryAt)} 后重试`
        : ""
    if (phase === "ready") {
      const detail = ["重启破镜后生效"]
      if (checking)
        detail.push("正在检查更新…")
      else if (reason)
        detail.push(errorText(reason), error ? retry : "")
      else if (state.pendingOffer && available && available.version !== version)
        detail.push(`另有新版 ${available.version}`)
      return {
        status: `已安装${label}`,
        detail: detail.filter(Boolean).join(" · "),
      }
    }
    if (phase === "rollback" && !checking && !error)
      return { status: "已恢复到上一版本", detail: `新版本${label} 未能正常启动` }
    if (phase === "failed" && !checking) {
      const detail
        = reason === "storage"
          ? "无法保存更新文件，请检查磁盘空间和写入权限"
          : reason === "access"
            ? "暂时无法下载更新包"
            : Object.hasOwn(errors, reason)
              ? errors[reason]
              : "请稍后重试"
      const retry = retryAt
        ? `，请在 ${time(retryAt)} 后重试`
        : ""
      return {
        status: version
          ? `安装${label} 失败`
          : "安装失败",
        detail: detail + retry,
      }
    }
    if (phase === "manual" && !checking && !error) {
      return {
        status: `发现新版${label}`,
        detail: reason === "runtime"
          ? errors.runtime
          : "此版本需要手动安装",
      }
    }
    let status = lastCheckedAt ? "暂无新的正式版" : "尚未检查更新"
    let detail = lastCheckedAt
      ? `上次检查 ${time(lastCheckedAt)}`
      : ""
    if (available) {
      status = `发现新版 ${available.version}`
      detail = ""
    }
    if (error) {
      if (!available)
        status = errorText(error)
      detail = [
        available
          ? errorText(error)
          : "",
        retry,
      ].filter(Boolean).join(" · ")
    }
    if (checking) {
      status = "正在检查更新…"
      detail = lastCheckedAt
        ? `上次检查 ${time(lastCheckedAt)}`
        : "正在连接更新服务"
    }
    return { status, detail }
  }

  function bind({
    desktop,
    toast,
    showAnimated,
    dismissAnimated,
    canPromptUpdate = () => true,
    hasUnsavedConnection = () => false,
  }) {
    const $ = id => document.getElementById(id)
    const toggle = $("automatic-updates")
    const check = $("check-updates")
    const release = $("view-release")
    const automatic = $("auto-install-updates")
    const autoRow = $("auto-install-row")
    const action = $("update-action")
    const progress = $("update-progress")
    const ready = $("update-ready-dialog")
    const offer = $("update-offer-dialog")
    const later = $("update-later")
    const restart = $("update-restart")
    const offerLater = $("update-offer-later")
    const install = $("update-offer-install")
    const prompts = [ready, offer]
    const part = (dialog, name) => $(dialog.id.replace(/dialog$/, name))
    let state
    let manual = false
    let generation = 0
    let saving = false
    let queuedDismiss
    let restarting = false
    let promptTimer
    let rollbackShown = false
    let warned = false
    let offered = ""
    let announced = ""
    let deferred = ""
    let notifyAfterClose = null
    const failures = new Set()
    function report(code, active = true) {
      if (failures.has(code) === active)
        return
      if (active)
        failures.add(code)
      else failures.delete(code)
      root.pojingDesktop?.reportError?.(code, active)
    }
    function reportChanges(next) {
      const { installation, checking, error } = next
      const phase = installation?.phase
      if (readBlocked(error)) {
        report("update-check")
        return
      }
      // A saved failure can appear in the first snapshot and again on every refresh.
      if (phase === "failed" || phase === "rollback") {
        if (
          state
          && (phase !== state.installation?.phase
            || installation.version !== state.installation?.version)
        ) {
          report("update-install")
        }
      }
      else if (phase === "ready" || (phase === "idle" && !checking)) {
        report("update-install", false)
      }
      if (checking || (state?.checking && state.enabled && !next.enabled && !manual))
        return
      // The update manager also copies a download failure into its top-level error.
      if (!error || (phase === "failed" && (!installation.error || error === installation.error))) {
        report("update-check", false)
      }
      else if (
        state
        && error !== "aborted"
        && error !== "busy"
        && (state.checking || error !== state.error || next.lastAttemptAt !== state.lastAttemptAt)
      ) {
        report("update-check")
      }
    }
    const supported = () =>
      !!state.installation
      && typeof desktop.installUpdate === "function"
      && typeof desktop.restartForUpdate === "function"
    const readyVersion = () =>
      supported() && state.installation.phase === "ready"
        ? state.installation.version
        : ""
    const isInstallable = () => supported() && state.installation.phase === "idle"
    // Disabling a focused switch or button sends Chromium's focus to the body.
    // Restore it only while the user remains in the original view.
    function rememberFocus(control, dialog) {
      if (document.activeElement !== control)
        return
      const owner = dialog || $("settings")
      return () => {
        if (
          document.activeElement === document.body
          && !document.hidden
          && document.hasFocus()
          && owner.contains(control)
          && !owner.matches(".hidden, .closing, dialog:not([open])")
          && !control.matches(":disabled, [inert] *")
          && control.checkVisibility({ visibilityProperty: true })
          && !document.querySelector(`dialog[open]:not(#${owner.id})`)
        ) {
          control.focus({ preventScroll: true })
        }
      }
    }
    function describeRestart() {
      warned = hasUnsavedConnection()
      $("update-ready-body").textContent = warned
        ? "API 设置尚未保存，重启后将丢失这些更改。"
        : "现在重启即可使用新版本，也可以等下次打开时生效。"
      restart.textContent = warned ? "仍然重启" : "立即重启"
    }
    function dismiss(dialog) {
      if (restarting || !dialog.open)
        return
      if (saving) {
        queuedDismiss = dialog
        return
      }
      const version = part(dialog, "version").textContent
      if (dialog === ready)
        deferred = version
      else if (offered === version)
        offered = ""
      clearTimeout(promptTimer)
      promptTimer = null
      return dismissAnimated(`#${dialog.id}`)
    }
    for (const dialog of prompts) {
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault()
        dismiss(dialog)
      })
      dialog.addEventListener("close", () => {
        if (notifyAfterClose !== dialog)
          return
        notifyAfterClose = null
        if (!state.enabled)
          toast("已关闭自动检查更新，可在设置里手动更新")
      })
      root.pojingMotion.attachOutsideDismiss(dialog, () => dismiss(dialog))
      part(dialog, "check").onchange = () => savePreference(part(dialog, "check"), dialog)
    }
    later.onclick = () => dismiss(ready)
    offerLater.onclick = () => dismiss(offer)
    install.onclick = () => run(true, offer)

    function acknowledge(version) {
      if (announced === version)
        return
      announced = version
      desktop.confirmUpdateOffer?.(version).catch((error) => {
        if (!cancelled(error))
          toast("无法保存更新提醒状态")
      })
    }

    // Only a fresh announcement or a user-initiated search should open an offer.
    // A staged version gets a separate restart prompt, even after a manual install.
    function pendingDialog() {
      const version = readyVersion()
      if (version) {
        return version === deferred
          ? null
          : ready
      }
      return offered
        && offered === state.available?.version
        && (!supported() || isInstallable())
        && !state.error
        && (!state.checking || offer.open)
        ? offer
        : null
    }
    function checkPrompt() {
      promptTimer = null
      const dialog = pendingDialog()
      if (restarting || !dialog)
        return
      const version = dialog === ready
        ? readyVersion()
        : offered
      const busy = !canPromptUpdate() || document.querySelector(`dialog[open]:not(#${dialog.id})`)
      if (dialog.open) {
        if (busy && notifyAfterClose === dialog) {
          dismiss(dialog)
          return
        }
        if (!saving && (busy || part(dialog, "version").textContent !== version))
          dismissAnimated(`#${dialog.id}`)
        else if (dialog === ready && warned !== hasUnsavedConnection())
          describeRestart()
      }
      else if (
        !busy
        && !manual
        && !saving
        && !document.hidden
        && document.hasFocus()
        && !document.querySelector("[popover]:popover-open:not(#toast-stack)")
        && !document.activeElement?.matches(
          "textarea,input:not([type=checkbox]),select,[contenteditable=true]",
        )
      ) {
        if (!supported()) {
          toast(`发现新版 ${version}，可在「关于破镜」查看`)
          offered = ""
          acknowledge(version)
          return
        }
        part(dialog, "version").textContent = version
        if (dialog === ready)
          describeRestart()
        showAnimated(`#${dialog.id}`)
        if (dialog === offer && dialog.open)
          acknowledge(version)
      }
      promptTimer = setTimeout(checkPrompt, 1500)
    }
    function syncPrompt() {
      const dialog = pendingDialog()
      for (const other of prompts) {
        if (other.open && other !== dialog)
          dismissAnimated(`#${other.id}`)
      }
      if (dialog) {
        if (!promptTimer && !restarting)
          promptTimer = setTimeout(checkPrompt, 500)
      }
      else {
        clearTimeout(promptTimer)
        promptTimer = null
      }
    }
    function syncPreferences() {
      toggle.checked = state.enabled
      toggle.disabled = saving || restarting || readBlocked(state.error)
      autoRow.hidden = !supported()
      automatic.checked = state.enabled && state.autoInstall !== false
      automatic.disabled = !supported() || !state.enabled || toggle.disabled
      for (const dialog of prompts) {
        const input = part(dialog, "check")
        input.checked = state.enabled
        input.disabled = toggle.disabled
      }
    }
    function syncControls() {
      const phase = state.installation?.phase
      const working = installing(phase)
      const busy = state.checking || working || manual || restarting || saving
      check.disabled = action.disabled = busy || state.error === "update-record"
      check.textContent = state.checking && !working
        ? "检查中…"
        : "检查更新"
      let label = ""
      if (supported() && !readBlocked(state.error)) {
        if (phase === "ready")
          label = "立即重启"
        else if (phase === "failed" || phase === "rollback")
          label = "重试安装"
        else if (phase === "idle" && state.available)
          label = "安装更新"
      }
      action.hidden = !label
      action.textContent = label
      release.hidden
        = !!label
          || working
          || state.checking
          || (!state.available && !state.error && phase !== "manual")
      release.textContent = state.available || phase === "manual"
        ? "查看新版"
        : "查看发布页"
      release.className = state.available || phase === "manual"
        ? "primary"
        : "secondary"
      restart.disabled = offerLater.disabled = later.disabled = restarting || saving
      install.disabled = busy
      syncPreferences()
    }

    function render(next, notify = false) {
      reportChanges(next)
      state = next
      const { status, detail } = describe(state)
      const phase = state.installation?.phase
      $("updates").hidden = false
      const canOffer = !supported() || isInstallable()
      if (
        !canOffer
        || offered !== state.available?.version
        || (!state.enabled && !offer.open)
      ) {
        offered = ""
      }
      // A switch change or a rollback can interrupt a queued prompt. Recover it
      // from any later snapshot, without reopening one already shown here.
      if (
        (notify || state.pendingOffer)
        && !manual && state.enabled && canOffer
        && state.available && announced !== state.available.version
      ) {
        offered = state.available.version
      }
      $("update-status").textContent = status
      $("update-time").textContent = detail
      $("update-time").hidden = !detail
      progress.hidden = !installing(phase)
      const value = phase === "downloading"
        ? percent(state.installation)
        : null
      if (value === null)
        progress.removeAttribute("value")
      else progress.value = value
      syncControls()
      syncPrompt()
      if (phase === "rollback" && !rollbackShown && !state.installation.announced && !readBlocked(state.error)) {
        rollbackShown = true
        toast("新版本未能正常启动，已恢复到上一版本，可在「关于破镜」重试安装")
      }
      else if (notify && state.available && !manual && phase === "manual") {
        toast(`发现新版 ${state.available.version}，可在「关于破镜」查看`)
      }
    }
    desktop.onUpdateChange((next, notify) => {
      generation++
      render(next, notify)
    })
    async function refresh() {
      const initial = generation
      try {
        const next = await desktop.updateStatus()
        if (generation === initial)
          render(next)
      }
      catch (error) {
        if (generation === initial && !cancelled(error)) {
          report("update-check")
          toast("无法读取更新设置")
        }
      }
    }
    refresh()
    async function savePreference(input, dialog) {
      if (saving || restarting || !state)
        return
      const value = input.checked
      const initial = generation
      const auto = input === automatic
      if (auto && !state.enabled) {
        syncPreferences()
        return
      }
      const restoreFocus = rememberFocus(input, dialog)
      saving = true
      toggle.disabled = automatic.disabled = check.disabled = action.disabled = true
      for (const prompt of prompts) part(prompt, "check").disabled = true
      install.disabled = restart.disabled = true
      try {
        const next = await (auto
          ? desktop.enableAutoInstall(value)
          : desktop.enableUpdates(value))
        if (initial === generation)
          render(next)
        if (dialog && state.enabled === value)
          notifyAfterClose = value ? null : dialog
      }
      catch (error) {
        if (!cancelled(error)) {
          report("update-check")
          toast("无法保存更新设置")
        }
      }
      finally {
        saving = false
        syncControls()
        if (queuedDismiss) {
          const target = queuedDismiss
          queuedDismiss = null
          dismiss(target)
        }
        else {
          restoreFocus?.()
        }
      }
    }
    toggle.onchange = () => savePreference(toggle)
    automatic.onchange = () => savePreference(automatic)
    async function run(install, dialog) {
      if (saving || manual || state.checking || installing(state.installation?.phase) || restarting)
        return
      const initial = generation
      const retrying = ["rollback", "failed"].includes(state.installation?.phase)
      const selected = retrying ? state.installation.version : state.available?.version
      if (dialog) {
        if (
          !dialog.open
          || !offered
          || offered !== selected
          || part(dialog, "version").textContent !== selected
          || !isInstallable()
        ) {
          return
        }
        if (!canPromptUpdate()) {
          dismiss(dialog)
          toast("当前任务尚未结束，可稍后在设置里手动更新")
          return
        }
      }
      if (install && state.retryAt > Date.now()) {
        if (dialog)
          dismiss(dialog)
        toast(`请在 ${time(state.retryAt)} 后重试安装`)
        return
      }
      const restoreFocus = !install
        ? rememberFocus(check)
        : null
      manual = true
      syncControls()
      try {
        if (install) {
          // Keep the fading dialog modal while the request starts. A single
          // notification covers both this install and any change to future checks.
          const optedOut = dialog && notifyAfterClose === dialog && !state.enabled
          if (optedOut)
            notifyAfterClose = null
          if (dialog)
            dismiss(dialog)
          toast(
            optedOut
              ? "将开始自动安装。已关闭自动检查更新，今后可在设置里手动更新"
              : retrying
                ? `正在核对 ${selected}，版本一致后重试安装`
                : "将开始自动安装",
            null,
            "update-install",
          )
        }
        const result = await (install
          ? desktop.installUpdate(selected)
          : desktop.checkUpdates())
        if (initial === generation)
          render(result)
        const phase = state.installation?.phase
        if (!install && !state.error && !state.available && (!phase || phase === "idle"))
          return
        if (
          !state.error
          && isInstallable()
          && state.available
          && (!install || selected !== state.available.version)
        ) {
          offered = state.available.version
          if (install)
            toast(`新版已变更为 ${offered}，请重新确认`, null, "update-install")
          syncPrompt()
        }
        else if (phase === "failed" || (install && phase === "manual" && !state.error)) {
          toast(describe(state).detail)
        }
        else if ((phase !== "ready" || state.error) && !installing(phase)) {
          const notice = !state.error && !supported() && state.available
          if (notice && (document.hidden || !document.hasFocus())) {
            offered = notice.version
            syncPrompt()
            return
          }
          toast(state.error
            ? errorText(state.error)
            : describe(state).status)
          if (notice) {
            offered = ""
            acknowledge(notice.version)
          }
        }
      }
      catch (error) {
        if (
          cancelled(error)
          || (generation !== initial && !state.checking && !installing(state.installation?.phase))
        ) {
          return
        }
        report(install ? "update-install" : "update-check")
        toast(install ? "暂时无法安装更新" : "暂时无法检查更新")
      }
      finally {
        manual = false
        syncControls()
        restoreFocus?.()
      }
    }
    async function restartNow() {
      if (saving || restarting || !readyVersion())
        return
      if (canPromptUpdate() && hasUnsavedConnection() && (!ready.open || !warned)) {
        deferred = ""
        $("update-ready-version").textContent = readyVersion()
        describeRestart()
        if (!ready.open)
          showAnimated("#update-ready-dialog")
        syncPrompt()
        return
      }
      const closing = ready.open && notifyAfterClose === ready
        ? dismiss(ready)
        : null
      restarting = true
      syncControls()
      if (closing)
        await closing
      let reason
      try {
        reason = canPromptUpdate()
          ? (await desktop.restartForUpdate()).error
          : "busy"
        if (reason === "") {
          report("update-install", false)
          return
        }
      }
      catch (error) {
        reason = cancelled(error)
          ? "aborted"
          : "failed"
      }
      restarting = false
      syncControls()
      if (reason === "aborted")
        return
      if (ready.open)
        dismiss(ready)
      if (reason === "unavailable" || reason === "file-busy")
        refresh()
      if (reason !== "busy" && reason !== "unavailable")
        report("update-install")
      toast(
        reason === "busy"
          ? "当前任务尚未结束，请稍后重启"
          : reason === "file-busy"
            ? errors["file-busy"]
            : reason === "unavailable"
              ? "更新尚未就绪，请重新检查"
              : "无法重启，请稍后重试",
      )
    }
    restart.onclick = restartNow
    check.onclick = () => run(false)
    action.onclick = () => (readyVersion()
      ? restartNow()
      : run(true))
    release.onclick = async () => {
      try {
        await desktop.openRelease()
        if (!state?.error)
          report("update-check", false)
      }
      catch (error) {
        if (!cancelled(error)) {
          report("update-check")
          toast("无法打开 GitHub 发布页")
        }
      }
    }
  }
  const api = { bind, describe }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingUpdates = api
})(globalThis)
