;(function (root) {
  "use strict"
  const unavailable = "暂不可用，请前往官方小程序发送弹幕"
  function create({ $, tabs, getState, api, toast }) {
    const danmuTab = $("#classroom-danmu-tab")
    const answers = $("#classroom-answers-tab")
    const input = $("#danmu-text")
    const send = $("#danmu-send")
    const contribution = $("#contribution-text")
    let identity
    let revision = 0
    let selected = answers
    const pending = new Map()
    const failures = new Set()
    function report(kind, active) {
      const previous = failures.size > 0
      if (active)
        failures.add(kind)
      else failures.delete(kind)
      const current = failures.size > 0
      if (previous !== current)
        root.pojingDesktop?.reportError?.("contribution", active)
    }
    const presentation = lesson => lesson?.teacherPresentationId || lesson?.presentationId
    function canSend(state) {
      return (
        !!state.profile?.id
        && !!state.lesson?.id
        && !state.lesson.ended
        && state.connection === "connected"
      )
    }
    function canDanmu(state) {
      return canSend(state) && state.lesson.danmuEnabled === true && !!presentation(state.lesson)
    }
    function select(tab) {
      if (tab === danmuTab && !canDanmu(getState())) {
        toast(danmuTab.getAttribute("aria-description") || unavailable)
        selected.focus({ preventScroll: true })
        return
      }
      selected = tab
      for (const button of tabs) {
        const active = button === tab
        button.setAttribute("aria-selected", String(active))
        button.tabIndex = active
          ? 0
          : -1
        $(`#${button.getAttribute("aria-controls")}`).classList.toggle("hidden", !active)
      }
      $("#problem-count").setAttribute("aria-hidden", String(selected !== answers))
      $("#room-interaction-scroll").scrollTop = 0
    }
    function refresh() {
      const state = getState()
      const available = canDanmu(state)
      const key = JSON.stringify([state.profile?.id, state.lesson?.id])
      if (identity !== key) {
        identity = key
        revision++
        pending.clear()
        if (failures.size) {
          failures.clear()
          root.pojingDesktop?.reportError?.("contribution", false)
        }
        input.value = contribution.value = ""
        select(answers)
      }
      const reason = state.lesson?.danmuEnabled === false
        ? "老师尚未开启弹幕"
        : unavailable
      danmuTab.setAttribute("aria-disabled", String(!available))
      danmuTab.setAttribute("aria-description", available ? "" : reason)
      if (!available && selected === danmuTab) {
        const wasFocused
          = typeof document !== "undefined"
            && [danmuTab, input, send].includes(document.activeElement)
        select(answers)
        if (wasFocused)
          answers.focus({ preventScroll: true })
      }
      input.disabled = !available
      send.disabled
        = !available || pending.has("danmu") || !input.value.trim() || input.value.length > 50
      send.textContent = pending.has("danmu")
        ? "发送中…"
        : "发送弹幕"
      $("#danmu-count").textContent = `${input.value.length}/50`
      $("#contribution-send").disabled = !canSend(state) || pending.has("contribution")
    }

    for (const button of tabs) button.onclick = () => select(button)
    $(".classroom-tabs").onkeydown = (event) => {
      const available = tabs.filter(tab => tab.getAttribute("aria-disabled") !== "true")
      const index = available.indexOf(event.target)
      const length = available.length
      const next = {
        ArrowLeft: (index + length - 1) % length,
        ArrowRight: (index + 1) % length,
        Home: 0,
        End: length - 1,
      }[event.key]
      if (index < 0 || next === undefined)
        return
      event.preventDefault()
      select(available[next])
      available[next].focus()
    }
    input.oninput = refresh
    for (const kind of ["danmu", "contribution"]) {
      const isDanmu = kind === "danmu"
      const field = isDanmu ? input : contribution
      const uncertain = `未确认${isDanmu ? "弹幕" : "投稿"}是否提交，请先在官方小程序核对`
      $(`#${kind}-form`).onsubmit = async (event) => {
        event.preventDefault()
        const state = getState()
        if (pending.has(kind) || !canSend(state))
          return
        if (isDanmu && !canDanmu(state)) {
          refresh()
          toast(danmuTab.getAttribute("aria-description"))
          return
        }
        const draft = field.value
        const content = draft.trim()
        if (!content) {
          field.focus()
          toast(isDanmu ? "请输入弹幕内容" : "请输入投稿内容")
          return
        }
        if (isDanmu && draft.length > 50) {
          field.focus()
          toast("弹幕最多 50 个字")
          return
        }
        const owner = state.profile.id
        const lessonId = state.lesson.id
        const epoch = revision
        const current = () =>
          epoch === revision
          && owner === getState().profile?.id
          && lessonId === getState().lesson?.id
        const args = { content, lessonId, owner }
        if (isDanmu)
          args.presentationId = presentation(state.lesson)
        pending.set(kind, epoch)
        refresh()
        try {
          const result = await api(`/classroom/${kind}`, args)
          if (!current())
            return
          report(kind, result?.accepted !== true)
          if (result?.accepted !== true) {
            toast(uncertain)
            return
          }
          if (field.value === draft)
            field.value = ""
          toast(isDanmu ? "弹幕已提交" : "投稿已发送")
        }
        catch (error) {
          if (current() && error?.name !== "AbortError" && error?.code !== "aborted") {
            report(kind, true)
            toast(!error?.code && !error?.unconfirmed
              ? uncertain
              : error.message)
          }
        }
        finally {
          if (pending.get(kind) === epoch)
            pending.delete(kind)
          if (epoch === revision)
            refresh()
        }
      }
    }
    refresh()
    return { refresh }
  }
  const api = { create }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingClassroomMessages = api
})(globalThis)
