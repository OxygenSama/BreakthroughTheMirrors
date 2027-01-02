const $ = s => document.querySelector(s)
function $$(s) {
  return [
    ...document.querySelectorAll(s),
  ]
}
let state = {}
let key = ""
let page = 0
let problemVersion = ""
let slideVersion = ""
let pollGeneration = 0
let liveRequest = null
let connectionSignature = ""
const drafts = new Map()
const autoAttempted = new Set()
const manuallyLeftLessons = new Set()
let leavingLesson = false
let enteringRoom = null
let officialHomework = null
const chatState = {
  threads: [],
  active: null,
  busy: false,
  controller: null,
  connectionId: null,
}
const classroomSupplements = new Map()
const sortLiveLessons = window.pojingCheckinSchedule.sortLessons
const delayedCheckins = window.pojingCheckinSchedule.createDelaySchedule()
let activeLessons = []
let manualExitAt = 0
const classroomScanRequired = new Map()
const classroomEntryErrors = new Set()
const checkinResults = new Map()
const checkinNotices = new Map()
function draftKey(lessonId, problemId, revision) {
  return `pojing-draft:${JSON.stringify([
    state.profile?.id,
    lessonId,
    problemId,
    revision,
  ])}`
}
function readAttachmentData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error("附件读取失败"))
    reader.readAsDataURL(file)
  })
}
function readDraft(lessonId, problemId, revision) {
  const key = draftKey(lessonId, problemId, revision)
  if (drafts.has(key))
    return drafts.get(key)
  try {
    return JSON.parse(sessionStorage.getItem(key) || "{}")
  }
  catch {
    return {}
  }
}
function saveDraft(lessonId, problemId, value, revision) {
  const key = draftKey(lessonId, problemId, revision)
  drafts.set(key, value)
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
  }
  catch {}
}
function clearDraft(lessonId, problemId, revision) {
  const key = draftKey(lessonId, problemId, revision)
  drafts.delete(key)
  try {
    sessionStorage.removeItem(key)
  }
  catch {}
}
function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    c =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#39;",
      })[c],
  )
}
function safeImage(s) {
  try {
    const u = new URL(s, location.origin)
    return u.protocol === "https:"
      || u.origin === location.origin
      || /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(s)
      ? s
      : ""
  }
  catch {
    return ""
  }
}
const toastQueue = window.pojingMotion.createToasts($("#toast-stack"), {
  reducedMotion: () => matchMedia("(prefers-reduced-motion: reduce)").matches,
})
function toast(message, errorCode, group) {
  toastQueue.push(message, group)
  if (errorCode)
    globalThis.pojingDesktop?.reportError?.(errorCode, "once")
}
async function api(path, data, { signal } = {}) {
  const response = await fetch(`/api${path}`, {
    method: data === undefined
      ? "GET"
      : "POST",
    headers: { "X-Local-Token": key, "Content-Type": "application/json" },
    body: data === undefined
      ? undefined
      : JSON.stringify(data),
    signal,
  })
  const result = await response.json()
  if (!response.ok) {
    const error = new Error(result.error || "请求失败")
    error.status = response.status
    error.code = result.code ?? response.status
    error.retryAt = result.retryAt
    error.unconfirmed = result.unconfirmed === true
    error.checkinFailed = result.checkinFailed === true
    error.searchStatus = result.searchStatus
    if (error.code === 401 && !path.startsWith("/login") && path !== "/session/check")
      queueMicrotask(() => expiredSession().catch(() => {}))
    throw error
  }
  return result
}
function refreshDelay(minimumMs, jitterMs = minimumMs / 5) {
  return minimumMs + Math.floor(Math.random() * jitterMs)
}
function scheduleAutoRefresh(intervalMs, refresh, onError) {
  function schedule(notBefore = 0) {
    const delay = refreshDelay(Math.max(intervalMs, notBefore - Date.now()), intervalMs / 5)
    setTimeout(
      async () => {
        if (Date.now() < notBefore) {
          schedule(notBefore)
          return
        }
        let retryAt = 0
        try {
          await refresh()
        }
        catch (error) {
          if (error?.code === 429 && Number.isFinite(Number(error.retryAt)))
            retryAt = Number(error.retryAt)
          onError?.(error)
        }
        finally {
          schedule(retryAt)
        }
      },
      Math.min(delay, 2147483647),
    )
  }
  schedule()
}
let navigationPending = new WeakSet()
function setRefreshBusy(button, busy) {
  button.setAttribute("aria-busy", String(busy))
}
function loadingMarkup(label = "加载中") {
  return `<span class="loading-state" role="status"><span class="loading-spinner" aria-hidden="true"></span>${esc(label)}</span>`
}
function task(fn) {
  return async (event) => {
    const target = event?.submitter || event?.currentTarget
    const button = target?.tagName === "BUTTON"
      ? target
      : null
    const navigation = !!button?.matches(
      ".course-tile,[data-navigation],[data-enter],#leave,#chat-capture-slide",
    )
    const pending = navigationPending
    const old = button?.innerHTML
    if (navigation) {
      if (pending.has(button))
        return
      pending.add(button)
    }
    const feedback = button && !navigation && !button.classList.contains?.("refresh-button")
    if (feedback) {
      button.disabled = true
      button.classList.add("is-loading")
      button.textContent = button.id === "ai-test"
        ? "连接测试中…"
        : "处理中…"
    }
    try {
      await fn(event)
    }
    catch (error) {
      if (error.name !== "AbortError" && (!navigation || pending === navigationPending)) {
        toast(error.message, error.desktopReported
          ? null
          : error.desktopCode || "operation")
      }
    }
    finally {
      if (navigation)
        pending.delete(button)
      if (feedback) {
        button.disabled = false
        button.classList.remove("is-loading")
        button.innerHTML = old
      }
    }
  }
}
function tab(name) {
  const previous = $(".page:not(.hidden)")
  const changed = previous?.id !== name
  const fromOfficial = changed && previous?.id === "official-page" && officialHomework
  const returning
    = fromOfficial && name === "homework-page" && fromOfficial.owner === state.profile?.id
  if (fromOfficial) {
    officialHomework = null
    courseOpening++
  }
  if (changed && previous?.id === "homework-page" && name !== "official-page") {
    homeworkOpening?.controller.abort()
    homeworkOpening = null
  }
  if (changed && previous?.id === "classroom")
    setRoomInteraction(false)
  if (changed && previous?.id === "ai-chat-page")
    resetChatMenu()
  if (changed)
    previous?.getAnimations().forEach(animation => animation.cancel())
  if (typeof courseTransition !== "undefined") {
    courseTransition?.cancel()
    courseTransition = null
  }
  window.closeSelects?.()
  const main = $("main")
  main.scrollTop = 0
  // Measure the sidebar before revealing the next page, while its layout is still hidden.
  updateSidebar(name)
  main.classList.toggle("official-active", name === "official-page")
  main.classList.toggle("chat-active", name === "ai-chat-page")
  if (name !== "official-page") {
    if (previous?.id === "official-page")
      $$("dialog.course-side-dialog[open]").forEach(dialog => dialogTransitions.closeNow(dialog))
    window.pojingDesktop?.hideCourse()
  }
  $$(".page").forEach(page => page.classList.toggle("hidden", page.id !== name))
  if (changed && name === "settings")
    speechUI.refresh({ verify: true }).catch(() => {})
  acknowledgeHomeworkView()
  if (changed && (name === "ai-chat-page" || previous?.id === "ai-chat-page"))
    restartChatWelcome()
  if (changed && name !== "official-page" && name !== "ai-chat-page" && !reducedMotion()) {
    document.getElementById(name)?.animate(
      [
        { opacity: 0.4, transform: "translateY(5px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 460, easing: "cubic-bezier(.22,.65,.3,1)" },
    )
  }
  if (name === "classroom" && state.profile) {
    loadAllCourses({ quiet: true })
    loadHomework({ quiet: true })
  }
  if (name === "homework-page" && state.profile) {
    if (returning)
      restoreOfficialHomework(fromOfficial)
    loadHomework({ quiet: true, force: !!returning })
  }
}
const navigationItems = $$("#primary-navigation .nav")
let selectedNavigationIndex = 0
function updateSidebar(pageName) {
  const activeTab
    = pageName === "official-page"
      ? (officialHomework ? "homework-page" : "classroom")
      : pageName
  const index = navigationItems.findIndex(item => item.dataset.tab === activeTab)
  if (index < 0)
    return
  for (const [position, item] of navigationItems.entries()) {
    item.classList.toggle("active", position === index)
    if (position === index)
      item.setAttribute("aria-current", "page")
    else item.removeAttribute("aria-current")
  }
  const indicator = $("#sidebar-indicator")
  const current = indicator.getBoundingClientRect()
  const target = navigationItems[index].getBoundingClientRect()
  const nav = $("#primary-navigation").getBoundingClientRect()
  const height = Number.parseFloat(
    getComputedStyle(indicator).getPropertyValue("--indicator-height"),
  )
  const targetTop = target.top - nav.top + (target.height - height) / 2
  indicator.style.setProperty("--nav-index", index)
  if (index !== selectedNavigationIndex) {
    indicator.getAnimations().forEach(animation => animation.cancel())
    if (!reducedMotion() && current.height) {
      const start = {
        top: `${current.top - nav.top}px`,
        bottom: `${nav.bottom - current.bottom}px`,
      }
      const end = { top: `${targetTop}px`, bottom: `${nav.height - targetTop - height}px` }
      const movingDown = targetTop + height / 2 >= current.top - nav.top + current.height / 2
      const [leading, trailing] = movingDown
        ? ["bottom", "top"]
        : ["top", "bottom"]
      // Move the ends separately so the rounded bar briefly spans both selections.
      indicator.animate(
        [
          { ...start, offset: 0, easing: "cubic-bezier(.215,.61,.355,1)" },
          { [leading]: end[leading], offset: 0.46 },
          { [trailing]: start[trailing], offset: 0.56, easing: "cubic-bezier(.645,.045,.355,1)" },
          { ...end, offset: 1 },
        ],
        { duration: 300 },
      )
    }
  }
  selectedNavigationIndex = index
}
for (const item of navigationItems) item.onclick = () => tab(item.dataset.tab)
const sidebarToggle = $("#sidebar-toggle")
const sidebarGreeting = $("#sidebar-greeting")
const sidebarGreetings = [
  [5, "夜深了"],
  [8, "早上好"],
  [12, "上午好"],
  [13, "中午好"],
  [19, "下午好"],
  [23, "晚上好"],
  [24, "夜深了"],
]
function updateSidebarGreeting() {
  const hour = new Date().getHours()
  const [, greeting] = sidebarGreetings.find(([endHour]) => hour < endHour)
  if (sidebarGreeting.textContent !== greeting)
    sidebarGreeting.textContent = greeting
}
updateSidebarGreeting()
window.addEventListener("focus", updateSidebarGreeting)
setInterval(updateSidebarGreeting, 60000)
function setSidebarCollapsed(collapsed) {
  document.documentElement.classList.toggle("rail-collapsed", collapsed)
  sidebarToggle.setAttribute("aria-expanded", String(!collapsed))
  sidebarToggle.title = collapsed ? "展开侧栏" : "折叠侧栏"
  sidebarToggle.setAttribute("aria-label", sidebarToggle.title)
}
try {
  setSidebarCollapsed(localStorage.getItem("pojing-rail-collapsed") === "1")
}
catch {}
sidebarToggle.onclick = () => {
  const collapsed = sidebarToggle.getAttribute("aria-expanded") === "true"
  setSidebarCollapsed(collapsed)
  try {
    localStorage.setItem("pojing-rail-collapsed", collapsed ? "1" : "0")
  }
  catch {}
}
let confirmPaper = null
let confirmStart = null
const speechUI = window.pojingSpeechUI.create({
  api,
  toast,
  showAnimated,
  dismissAnimated,
})
function offerSpeechDeployment(owner) {
  if (!owner)
    return
  const marker = `pojing-speech-offered:${owner}`
  try {
    if (localStorage.getItem(marker))
      return
  }
  catch {}
  speechUI
    .offer(() => state.profile?.id === owner)
    .then((offered) => {
      if (offered) {
        try {
          localStorage.setItem(marker, "1")
        }
        catch {}
      }
    })
    .catch(error => toast(error.message))
}
function readTargetRate(input) {
  const value = input.value === "" && !input.validity.badInput
    ? 100
    : input.valueAsNumber
  if (!Number.isInteger(value) || value < 0 || value > 100 || value % 5 !== 0) {
    input.value = input.dataset.lastRate
    toast("请输入 0% 到 100% 之间的值，步进为 5%")
    return null
  }
  input.value = input.dataset.lastRate = String(value)
  return value
}

const accountButton = $("#account")
const sidebarAccountName = $("#sidebar-account-name")
let accountAvatar = $("#account-avatar")
const accountAvatarFallback = $("#account-avatar-fallback")
let avatarOwner
let avatarUrl = ""
let avatarData = ""
let avatarRevision = 0
let lastProfileRead = 0
let profileRetryAt = 0
let profileRequest = null
const profilePollInterval = 5 * 60 * 1000
const profileReturnInterval = 60 * 1000

function updateAccountAvatarVisibility() {
  const loggedIn = accountButton.classList.contains("is-authenticated")
  const visible
    = loggedIn
      && accountAvatar.hasAttribute("src")
      && accountAvatar.complete
      && accountAvatar.naturalWidth > 0
  accountAvatar.classList.toggle("hidden", !visible)
  accountAvatarFallback.classList.toggle("hidden", !loggedIn || visible)
}

async function showAccountAvatar(data, revision) {
  if (!data || data === avatarData || revision !== avatarRevision)
    return
  const candidate = new Image()
  candidate.src = data
  await candidate.decode()
  if (revision !== avatarRevision)
    return
  candidate.id = accountAvatar.id
  candidate.alt = accountAvatar.alt
  candidate.draggable = false
  accountAvatar.replaceWith(candidate)
  accountAvatar = candidate
  avatarData = data
  updateAccountAvatarVisibility()
}

function renderAccountAvatar(profile, reload = false) {
  const owner = profile?.id
  const url = profile?.avatar || ""
  accountAvatarFallback.textContent = Array.from(profile?.name?.trim() || "")[0] || "账号"
  const ownerChanged = owner !== avatarOwner
  const urlChanged = url !== avatarUrl
  if (ownerChanged) {
    accountAvatar.removeAttribute("src")
    avatarOwner = owner
    avatarData = ""
  }
  if (ownerChanged || urlChanged || (reload && url)) {
    avatarUrl = url
    const revision = ++avatarRevision
    if (owner) {
      const read = path =>
        api(path)
          .then(({ data }) => showAccountAvatar(data, revision))
          .catch(() => {})
      const ready = avatarData
        ? Promise.resolve()
        : read("/account/avatar")
      if (url) {
        ready.then(() => {
          if (revision === avatarRevision)
            return read("/account/avatar?refresh=1")
        })
      }
    }
  }
  updateAccountAvatarVisibility()
}

async function refreshAccountProfile(interval = profilePollInterval) {
  const owner = state.profile?.id
  const now = Date.now()
  if (
    !owner
    || document.hidden
    || profileRequest
    || now < profileRetryAt
    || now - lastProfileRead < interval
  ) {
    return
  }
  const request = {}
  profileRequest = request
  lastProfileRead = now
  try {
    const { profile } = await api("/session/check", { owner })
    if (profileRequest === request && state.profile?.id === owner && profile?.id === owner) {
      render({ ...state, profile }, { reloadAvatar: true })
    }
  }
  catch (error) {
    if (profileRequest === request && error.code === 429)
      profileRetryAt = Number(error.retryAt) || now + profilePollInterval
  }
  finally {
    if (profileRequest === request)
      profileRequest = null
  }
}

function refreshProfileOnReturn() {
  void refreshAccountProfile(profileReturnInterval)
}
window.addEventListener("focus", refreshProfileOnReturn)
window.addEventListener("online", refreshProfileOnReturn)
document.addEventListener("visibilitychange", refreshProfileOnReturn)
scheduleAutoRefresh(profileReturnInterval, refreshAccountProfile)

function render(next, { reloadAvatar = false } = {}) {
  // A delayed HTTP response must not replace a newer classroom event.
  if (next.stateSequence < state.stateSequence)
    return
  // Keep the open editor during same-account verification. The server has
  // already stopped the old lesson and blocks writes until identity is known.
  if (!next.profile && state.profile && next.sessionRestore?.checkingOwner === state.profile.id) {
    next = { ...next, profile: state.profile, ai: state.ai }
  }
  const verifying = state.sessionRestore?.checkingOwner
  if (
    verifying
    && !next.sessionRestore?.checkingOwner
    && next.profile?.id === verifying
    && chatSession?.owner === verifying
    && chatSession.saved !== chatSession.revision
  ) {
    scheduleChatSave()
  }
  const previousUser = state.profile?.id
  if (next.sessionRestore?.saveFailed && !state.sessionRestore?.saveFailed)
    toast("登录信息未保存，下次启动请核对账号")
  if (next.sessionRestore?.temporary && next.profile && previousUser !== next.profile.id)
    toast("本机记录暂时无法读取，本次登录变更不会保存")
  const previousDeck = state.lesson?.presentationId
  const classroomChanged = previousUser !== next.profile?.id || state.lesson?.id !== next.lesson?.id
  const previousEvents = classroomChanged ? null : state.lesson?.events
  if (classroomChanged || state.lesson?.classroomId !== next.lesson?.classroomId)
    window.closeSelects?.($("#room-tools-dialog"))
  if (classroomChanged) {
    switchingSlides = null
    pendingFollow = null
    $("#follow").disabled = false
    resetClassroomRequests()
    classroomSupplements.clear()
    stemStates.clear()
    knownPublications.clear()
    drafts.clear()
    classroomProblemId = null
    page = 0
    problemVersion = ""
    slideVersion = ""
    for (const selector of [
      "#problems",
      "#slide-stage",
      "#timeline",
      "#presentations",
      "#thumbnails",
    ])
      $(selector).replaceChildren()
    delete $("#presentations").dataset.version
    delete $("#thumbnails").dataset.signature
    $("#room-name").textContent = "课堂"
  }
  state = next
  if (previousUser !== state.profile?.id) {
    slideDownloading = false
    slideDownload.textContent = "下载 PDF"
    homeworkEpoch++
    navigationPending = new WeakSet()
    enteringRoom = null
    leavingLesson = false
    $("#leave").disabled = false
    $("#leave").removeAttribute("aria-busy")
    if (officialHomework || homeworkOpening) {
      ++courseOpening
      homeworkOpening?.controller.abort()
      homeworkOpening = null
      homeworkPreviewRequest?.abort()
      homeworkPreviewRequest = null
      window.pojingDesktop?.hideCourse()
    }
    connectionWrite = null
    cancelConnectionTest()
    connectionDelete = null
    $("#connection-delete-name").textContent = ""
    for (const selector of ["#connection-delete-dialog", "#connection-draft-dialog", "#logout-draft-dialog"]) {
      if ($(selector).open)
        dismissAnimated(selector)
    }
    if (!state.profile) {
      $("#profile-details").replaceChildren()
      if ($("#profile-dialog").open)
        dismissAnimated("#profile-dialog")
    }
    checkinResults.clear()
    checkinNotices.clear()
    profileRequest = null
    profileRetryAt = 0
    lastProfileRead = Date.now()
    homeworkJobsApplied = ++homeworkJobsRequest
    homeworkScheduledStart = false
    window.closeSelects?.()
    coursePins.reset()
    activeLessons = []
    autoAttempted.clear()
    classroomScanRequired.clear()
    classroomEntryErrors.clear()
    manuallyLeftLessons.clear()
    restoreManualExits()
    loadLocalNotices()
    resetCourseLoading()
    homeworkCache = []
    homeworkScan = null
    homeworkLoading = false
    homeworkPreviewRequest?.abort()
    homeworkPreviewRequest = null
    homeworkHistory = []
    homeworkHistoryScan = null
    historyRequest = null
    homeworkMode = "pending"
    homeworkHistoryPage = 1
    homeworkRefreshPending = false
    lastHomeworkRead = 0
    homeworkJobs = []
    homeworkPolicyNotices.clear()
    homeworkAnswers.clear()
    paperView.clear()
    confirmPaper = null
    officialHomework = null
    renderOfficialAI()
    resetChat()
    planItem = null
    planRevision++
    if ($("#homework-plan-dialog").open)
      dismissAnimated("#homework-plan-dialog")
    renderHomework()
    if (!state.profile)
      window.pojingDesktop?.hideCourse()
    renderCourseList()
    syncAccountCourses()
  }
  const profile = state.profile
  const accountName = profile
    ? profile.name?.trim() || "雨课堂账号"
    : "登录"
  sidebarAccountName.textContent = accountButton.title = accountName
  accountButton.setAttribute("aria-label", accountName)
  accountButton.classList.toggle("is-authenticated", !!profile)
  $("#account-login").classList.toggle("hidden", !!profile)
  renderAccountAvatar(profile, reloadAvatar)
  if (profile && $("#profile-dialog").open)
    renderAccountDetails(profile)
  $("#logout").classList.toggle("hidden", !profile)
  if (connectionSignature !== JSON.stringify([profile?.id, state.ai || {}]))
    showConnections(state.ai || {})
  $("#profile-school").textContent = displaySchoolName(profile?.school) || "未连接"
  $("#profile-node").textContent = new URL(
    state.rainOrigin || "https://changjiang.yuketang.cn",
  ).hostname
  $("#profile-info").textContent = state.sessionRestore?.checkingOwner
    ? "正在核验登录"
    : profile
      ? (profile.name || "已登录") + (state.sessionRestore?.temporary ? "（临时登录）" : "")
      : state.sessionRestore?.pending
        ? "正在恢复登录"
        : "未连接"
  const loginHint = $("#login-storage-hint")
  loginHint.hidden = !state.sessionRestore?.temporary
  loginHint.textContent = loginHint.hidden
    ? ""
    : `本机${state.ai?.readOnly ? " API 设置" : "登录记录"}无法读取，已保留原文件。本次为临时登录，不会保存登录信息。`
  classroomMessages.refresh()
  const room = state.lesson
  const landing = $("#landing")
  const roomPanel = $("#room")
  const changed = roomPanel.classList.contains("hidden") === !!room
  landing.classList.toggle("hidden", !!room)
  roomPanel.classList.toggle("hidden", !room)
  if (changed) {
    if (!room) {
      setRoomInteraction(false)
      if ($("#room-tools-dialog").open)
        dismissAnimated("#room-tools-dialog")
      if (classroomFullscreen)
        setClassroomFullscreen(false).catch(error => toast(error.message))
    }
    animateClassroomPanel(room ? roomPanel : landing)
  }
  syncEnterButtons()
  if (room) {
    renderRoomConnection(liveEventsReady ? state.connection : "reconnecting")
    $("#room-name").textContent
      = room.name || activeLessons.find(lesson => lesson.id === room.id)?.name || "课堂"
    const pkey = JSON.stringify([room.presentations, room.presentationId])
    if ($("#presentations").dataset.version !== pkey) {
      $("#presentations").innerHTML = (
        room.presentations.length
          ? room.presentations
          : [
              { id: "", title: "等待老师课件" },
            ]
      )
        .map(x => `<option value="${esc(x.id)}">${esc(x.title)}</option>`)
        .join("")
      $("#presentations").dataset.version = pkey
    }
    syncSlidePicker()
    if (
      settings.followTeacher && pendingFollow?.enabled !== false
      && (!room.teacherPresentationId || room.teacherPresentationId === room.presentationId)
    ) {
      page = room.teacherPage || 0
    }
    else if (previousDeck !== room.presentationId) {
      page = 0
    }
    $("#follow").checked = pendingFollow?.enabled ?? !!settings.followTeacher
    renderSlides()
    renderProblems()
    renderClassroomAI()
    queueAI()
    renderTimeline(room.events, previousEvents)
  }
}
function renderTimeline(events, previous) {
  const host = $("#timeline")
  if (!events.length) {
    if (!previous || previous.length)
      host.innerHTML = "<p class=\"muted\">等待课堂事件…</p>"
    return
  }
  // The platform prepends events and trims the oldest ones. Only reuse rows
  // if the full overlapping sequence still matches, including repeated times.
  const same = (a, b) => !!b && a.time === b.time && a.message === b.message
  const count = previous?.length
    ? events.findIndex(event => same(event, previous[0]))
    : -1
  const incremental
    = count >= 0 && events.every((event, i) => i < count || same(event, previous[i - count]))
  if (incremental && !count && events.length === previous.length)
    return
  const added = incremental
    ? events.slice(0, count)
    : events
  const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" })
  const html = added
    .map((event) => {
      const time = new Date(event.time)
      return `<div><time>${
        Number.isFinite(time.getTime())
          ? clock.format(time)
          : "--:--"
      }</time><span>${esc(event.message)}</span></div>`
    })
    .join("")
  if (!incremental) {
    host.innerHTML = html
    return
  }
  if (html)
    host.insertAdjacentHTML("afterbegin", html)
  while (host.childElementCount > events.length) host.lastElementChild.remove()
}
let slideDownloading = false
let switchingSlides = null
let pendingFollow = null
const slideDownload = $("#slide-download")
function syncSlidePicker() {
  const room = state.lesson
  if (!room)
    return
  const picker = $("#presentations")
  picker.value = switchingSlides?.id ?? room.presentationId
  picker.disabled = !!switchingSlides || !room.presentations.length
  $("#follow").disabled = !!switchingSlides
  window.syncSelects?.()
}
async function switchPresentation(id, following = false) {
  const lessonId = state.lesson?.id
  const owner = state.profile?.id
  if (!lessonId || !owner || switchingSlides)
    return false
  const request = { id }
  switchingSlides = request
  syncSlidePicker()
  slideDownload.disabled = true
  try {
    if (!following && (await stopFollowing()) === false)
      return false
    if (switchingSlides !== request)
      return false
    await api("/presentation", { id, lessonId, owner, following })
    if (switchingSlides !== request)
      return false
    const next = await api("/state")
    if (switchingSlides !== request)
      return false
    render(next)
    return switchingSlides === request && state.lesson?.presentationId === id
  }
  catch (error) {
    if (switchingSlides === request)
      throw error
    return false
  }
  finally {
    if (switchingSlides === request) {
      switchingSlides = null
      syncSlidePicker()
      renderSlides()
    }
  }
}
slideDownload.onclick = async () => {
  const lesson = state.lesson
  const owner = state.profile?.id
  if (slideDownloading || switchingSlides || !owner || !lesson || !window.pojingDesktop)
    return
  const login = navigationPending
  slideDownloading = true
  slideDownload.disabled = true
  slideDownload.textContent = "正在导出…"
  try {
    const result = await window.pojingDesktop.exportSlides({
      owner,
      lessonId: lesson.id,
      presentationId: lesson.presentationId,
    })
    if (login !== navigationPending)
      return
    toast(
      `已保存 ${result.file.split(/[\\/]/).at(-1)}${
        result.missing
          ? `，${result.missing} 页无图片`
          : ""
      }`,
    )
  }
  catch (error) {
    if (login === navigationPending && error.name !== "AbortError")
      toast(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ""), "slides")
  }
  finally {
    if (login === navigationPending) {
      slideDownloading = false
      slideDownload.textContent = "下载 PDF"
      renderSlides()
    }
  }
}
function renderRoomConnection(connection) {
  if (["connected", "reconnect-exhausted", "missing-token"].includes(connection))
    globalThis.pojingDesktop?.reportError?.("classroom", connection !== "connected")
  const label
    = {
      "reconnect-exhausted": "实时连接已中断，可重新连接",
      "connected": "实时连接正常",
      "connecting": "正在连接课堂",
      "missing-token": "课堂连接失败",
      "reconnecting": "课堂连接中断，正在重连",
    }[connection] || "实时连接已断开"
  $("#room-reconnect").hidden = connection !== "reconnect-exhausted"
  const marker = $("#room-status")
  marker.dataset.connected = String(connection === "connected")
  marker.title = label
  marker.setAttribute("aria-label", label)
}
function slideImageKey(url) {
  const source = new URL(url, location.href)
  if (/(?:^|\.)(?:yuketang\.cn|xuetangx\.com)$/i.test(source.hostname)) {
    for (const key of [
      ...source.searchParams.keys(),
    ]) {
      if (
        /^(?:token|sign|signature|expires?|auth_key|OSSAccessKeyId|x-oss-(?:signature|expires|credential|date|security-token))$/i.test(
          key,
        )
      ) {
        source.searchParams.delete(key)
      }
    }
  }
  return source.href
}
async function showSlide(url, title, lessonId, deckId, index, version) {
  const stage = $("#slide-stage")
  const current = stage.lastElementChild
  const displayed = current?.querySelector("img")
  if (
    url
    && displayed
    && current.dataset.lessonId === lessonId
    && current.dataset.deckId === deckId
    && Number(current.dataset.index) === index
    && slideImageKey(url) === slideImageKey(displayed.src)
  ) {
    return
  }
  const frame = document.createElement("div")
  frame.className = "slide-frame"
  Object.assign(frame.dataset, { lessonId, deckId, index })
  if (url) {
    const image = new Image()
    image.src = url
    image.draggable = false
    image.alt = `课件第 ${index + 1} 页`
    try {
      await image.decode()
      frame.append(image)
    }
    catch {}
  }
  if (version !== slideVersion || state.lesson?.id !== lessonId)
    return
  if (url)
    globalThis.pojingDesktop?.reportError?.("slides", !frame.firstChild)
  if (!frame.firstChild) {
    const message = document.createElement("div")
    message.className = "empty"
    message.textContent = url ? "本页图片加载失败" : title
    frame.append(message)
  }
  const previous = stage.lastElementChild
  if (previous?.dataset.lessonId !== lessonId || reducedMotion()) {
    stage.replaceChildren(frame)
    return
  }
  const previousIndex = Number(previous.dataset.index)
  const direction
    = previous.dataset.deckId === deckId && Number.isInteger(previousIndex)
      ? Math.sign(index - previousIndex)
      : 0
  const transition = direction
    ? { duration: 200, easing: "cubic-bezier(.22,.65,.3,1)", fill: "both" }
    : { duration: 210, easing: "ease-in-out", fill: "both" }
  previous.getAnimations().forEach(animation => animation.cancel())
  const dragOffset = Number.parseFloat(previous.dataset.dragOffset) || 0
  delete previous.dataset.dragOffset
  previous.style.transform = ""
  previous.classList.remove("slide-dissolving")
  if (!direction)
    frame.classList.add("slide-dissolving")
  stage.replaceChildren(previous, frame)
  const shift = (amount, opacity) => ({ transform: `translateX(${amount}px)`, opacity })
  const outgoing = previous.animate(
    direction
      ? [
          shift(dragOffset, 1),
          shift(dragOffset - direction * 12, 0),
        ]
      : [
          { opacity: 1 },
          { opacity: 0 },
        ],
    transition,
  )
  const incoming = frame.animate(
    direction
      ? [
          shift(direction * 18, 0),
          shift(0, 1),
        ]
      : [
          { opacity: 0 },
          { opacity: 1 },
        ],
    transition,
  )
  incoming.finished.then(
    () => {
      previous.remove()
      outgoing.cancel()
      incoming.cancel()
      frame.classList.remove("slide-dissolving")
    },
    () => {},
  )
}
function renderSlides() {
  const room = state.lesson
  const slides = room?.slides ?? []
  slideDownload.disabled
    = slideDownloading || !!switchingSlides || !window.pojingDesktop || !slides.some(slide => slide.cover)
  page = Math.max(0, Math.min(page, slides.length - 1))
  if (room) {
    const deck = String(room.presentationId ?? "")
    const current = slides[page]
    const url = safeImage(current?.cover || "")
    const title = url
      ? ""
      : current
        ? current.title || "本页暂无图片"
        : "暂无课件"
    const version = JSON.stringify([
      state.profile?.id,
      room.id,
      deck,
      page,
      url,
      title,
    ])
    if (version !== slideVersion) {
      slideVersion = version
      void showSlide(url, title, room.id, deck, page, version)
    }
  }
  $("#page-count").textContent = `${slides.length
    ? page + 1
    : 0} / ${slides.length}`
  $("#prev-slide").disabled = page <= 0
  $("#next-slide").disabled = page >= slides.length - 1
  const thumbs = $("#thumbnails")
  const signature = JSON.stringify([room?.id, room?.presentationId, slides.length])
  if (thumbs.dataset.signature !== signature) {
    thumbs.dataset.signature = signature
    thumbs.innerHTML = slides
      .map((_, i) => `<button type="button" data-page="${i}">${i + 1}</button>`)
      .join("")
  }
  const selected = thumbs.children[page]
  if (selected && selected.getAttribute("aria-current") !== "page") {
    thumbs.querySelector("[aria-current=page]")?.classList.remove("selected")
    thumbs.querySelector("[aria-current=page]")?.removeAttribute("aria-current")
    selected.setAttribute("aria-current", "page")
    selected.classList.add("selected")
    if (slides.length > 5)
      revealSlideNumber(thumbs, selected)
  }
}
function revealSlideNumber(strip, button) {
  if (strip.dataset.dragging === "true")
    return
  const visible = strip.getBoundingClientRect()
  const number = button.getBoundingClientRect()
  if (!visible.width)
    return
  const left = strip.scrollLeft + number.left - visible.left + (number.width - visible.width) / 2
  strip.scrollTo({
    left,
    behavior: reducedMotion()
      ? "instant"
      : "smooth",
  })
}
function setFollowing(enabled) {
  if (pendingFollow?.enabled === enabled)
    return pendingFollow.promise
  // Manual paging takes effect immediately. Incoming classroom events must
  // not reset the page while the preference is still being saved.
  const request = { enabled }
  pendingFollow = request
  $("#follow").checked = enabled
  request.promise = saveSettings({ followTeacher: enabled }).then((saved) => {
    if (pendingFollow !== request)
      return false
    pendingFollow = null
    if (!saved)
      render(state)
    return saved
  })
  return request.promise
}
function stopFollowing() {
  if (!pendingFollow && !settings.followTeacher)
    return
  return setFollowing(false)
}
function goToSlide(index) {
  const count = state.lesson?.slides?.length || 0
  if (!Number.isInteger(index) || index < 0 || index >= count || index === page)
    return false
  stopFollowing()
  page = index
  renderSlides()
  return true
}
let classroomProblemId = null
let knownPublications = new Set()
const stemStates = new Map()
function goToProblem(offset) {
  const questions = window.pojingClassroomQuestions.classroomQuestions(state.lesson)
  const index = questions.findIndex(question => question.id === classroomProblemId)
  if (questions[index + offset]) {
    classroomProblemId = questions[index + offset].id
    renderProblems()
  }
}
function problemStatus(problem) {
  if (problem.submitted)
    return "submitted"
  if (!problem.published)
    return "unpublished"
  return problem.closed ? "closed" : "open"
}
function renderProblemBody(problem) {
  const intro
    = problem.type === 4
      ? window.pojingClassroomQuestions.fillQuestion(problem)
      : { intro: problem.body, parts: [], blanks: 0 }
  const parts = intro.parts
    .map(
      part =>
        `<li><b>第 ${part.number} 空</b>${
          part.choices
            ? `<ol type="A">${part.choices.map(choice => `<li>${esc(choice)}</li>`).join("")}</ol>`
            : part.content
              ? `<p>${esc(part.content)}</p>`
              : ""
        }</li>`,
    )
    .join("")
  return {
    html:
      (intro.intro
        ? `<p>${esc(intro.intro)}</p>`
        : "")
      + (parts
        ? `<ol class="problem-parts">${parts}</ol>`
        : ""),
    blanks: intro.blanks,
  }
}
function problemFields(problem, draft, disabled, blanks) {
  const locked = disabled ? " disabled" : ""
  if ([1, 2, 3].includes(problem.type)) {
    const selected = problem.submitted
      ? new Set(problem.submittedAnswer || [])
      : new Set(Object.keys(draft).filter(name => draft[name] === true))
    if (!problem.options?.length)
      return ""
    return `<div class="problem-options">${problem.options
      .map((option) => {
        const label = String(option.label ?? "").trim()
        const content = String(option.content ?? "").trim()
        const letterOnly = !content && /^[A-Z]$/i.test(label)
        return `<label class="option${letterOnly ? " option-letter" : ""}"><input type="${
          problem.type === 1
            ? "radio"
            : "checkbox"
        }" name="choice" value="${esc(option.label)}"${
          selected.has(option.label)
            ? " checked"
            : ""
        }${locked}>${
          letterOnly
            ? `<span class="option-label">${esc(label)}</span>`
            : `<span class="option-label">${esc(option.label)}</span>${
              content
                ? `<span class="option-text">${esc(option.content)}</span>`
                : ""
            }`
        }</label>`
      })
      .join("")}</div>`
  }
  if (problem.type === 4 && blanks) {
    const values = problem.submitted
      ? problem.submittedAnswer
      : draft.blanks || draft.text?.split("\n")
    return `<div class="problem-blanks">${Array.from({ length: blanks }, (_, index) => `<label><span>第 ${index + 1} 空</span><input name="blank" type="text" value="${esc(values?.[index] || "")}"${locked}></label>`).join("")}</div>`
  }
  if ([4, 5].includes(problem.type)) {
    const value = problem.submitted
      ? [problem.submittedAnswer].flat().filter(Boolean).join("\n")
      : draft.text
    return `<textarea name="text" aria-label="答案" placeholder="${
      problem.type === 4
        ? "每个空填写一行"
        : "输入你的回答"
    }" rows="3"${locked}>${esc(value || "")}</textarea>`
  }
  return ""
}
function classroomSupplementMarkup(draft) {
  return (
    `<div class="problem-ai-attachment"><img src="${esc(draft.image)}" alt=""><span title="${esc(draft.name)}">${esc(draft.name)}</span>`
    + `<button type="button" class="secondary problem-ai-remove" aria-label="移除图片">×</button></div>`
  )
}
function bindClassroomSupplement(form, id, request) {
  const picker = form.querySelector(".problem-ai-file")
  if (!picker)
    return
  const upload = form.querySelector(".problem-ai-upload")
  const acceptImage = async (file) => {
    if (!file || aiRequestKey(id) !== request || classroomSupplements.get(request)?.reading)
      return
    if (!/^image\/(?:png|jpeg|webp|gif)$/.test(file.type))
      throw new Error("请选择 PNG、JPEG、WebP 或 GIF 图片")
    if (file.size > 12 * 1024 * 1024)
      throw new Error("单张图片不能超过 12 MB")
    const previous = classroomSupplements.get(request)
    const draft = { ...previous, reading: true }
    classroomSupplements.set(request, draft)
    renderProblems()
    try {
      const image = await readAttachmentData(file)
      const preview = new Image()
      preview.src = image
      try {
        await preview.decode()
      }
      catch {
        throw new Error("图片打不开，请换一张图片")
      }
      if (classroomSupplements.get(request) !== draft || aiRequestKey(id) !== request)
        return
      Object.assign(draft, { name: file.name, image, reading: false })
      void solveAI(id, { supplement: draft })
    }
    finally {
      // The teacher can replace this question while the image is decoding.
      // Restoring the old preview must not leave the picker stuck on "reading".
      if (draft.reading && classroomSupplements.get(request) === draft) {
        if (previous)
          classroomSupplements.set(request, previous)
        else classroomSupplements.delete(request)
        if (aiRequestKey(id) === request)
          renderProblems()
      }
    }
  }
  upload.onclick = () => picker.click()
  picker.onchange = task(async () => {
    const [file] = picker.files
    picker.value = ""
    await acceptImage(file)
  })
  upload.oncontextmenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    showChatMenu(event, [
      {
        label: "粘贴图片",
        run: async () => {
          if (window.pojingDesktop?.readClassroomImage) {
            const bytes = await window.pojingDesktop.readClassroomImage()
            await acceptImage(new File([bytes], "剪贴板图片.png", { type: "image/png" }))
            return
          }
          const item = (await navigator.clipboard.read()).find(entry =>
            entry.types.includes("image/png"),
          )
          if (!item)
            throw new Error("剪贴板里没有图片")
          const blob = await item.getType("image/png")
          await acceptImage(new File([blob], "剪贴板图片.png", { type: blob.type }))
        },
      },
    ])
  }
  upload.ondragover = (event) => {
    if (!event.dataTransfer.types.includes("Files"))
      return
    event.preventDefault()
    upload.classList.add("drag-over")
  }
  upload.ondragleave = () => upload.classList.remove("drag-over")
  upload.ondrop = task(async (event) => {
    event.preventDefault()
    upload.classList.remove("drag-over")
    await acceptImage(event.dataTransfer.files[0])
  })
  const remove = form.querySelector(".problem-ai-remove")
  if (remove) {
    remove.onclick = () => {
      classroomSupplements.delete(request)
      renderProblems()
    }
  }
}
function renderProblems() {
  const { classroomQuestions, supportsAI } = window.pojingClassroomQuestions
  const room = state.lesson
  const owner = state.profile?.id
  const questions = classroomQuestions(room)
  const newProblem = room?.problems?.find(
    problem =>
      !knownPublications.has(aiRequestKey(problem.id, problem.questionRevision))
      && !problem.submitted
      && !problem.closed,
  )
  for (const problem of room?.problems || [])
    knownPublications.add(aiRequestKey(problem.id, problem.questionRevision))
  if (newProblem)
    classroomProblemId = newProblem.id
  const index = Math.max(
    0,
    questions.findIndex(problem => problem.id === classroomProblemId),
  )
  const problem = questions[index]
  classroomProblemId = problem?.id ?? null
  const total = questions.length
  const count = $("#problem-count")
  const countText = `${total} 题`
  if (count.textContent !== countText)
    count.innerHTML = `<span>${countText}</span>`
  $("#problem-pagination").classList.toggle("hidden", total === 0)
  $("#problem-page-count").textContent = total
    ? `${index + 1} / ${total}`
    : ""
  for (const id of ["#prev-problem", "#next-problem"]) $(id).classList.toggle("hidden", total < 2)
  $("#prev-problem").disabled = index === 0
  $("#next-problem").disabled = index >= total - 1
  const status = problem
    ? problemStatus(problem)
    : ""
  const labels = {
    open: "待作答",
    unpublished: "未发布",
    submitted: "已作答",
    closed: "已截止",
  }
  const statusBadge = $("#problem-status")
  statusBadge.textContent = labels[status] || ""
  statusBadge.dataset.status = status
  $("#problem-kind").classList.toggle("hidden", problem?.type !== 3)
  const revision = problem?.questionRevision
  const answer = room?.aiAnswers?.find(
    entry => entry.problemId === problem?.id && entry.questionRevision === revision,
  )
  const request = aiRequestKey(problem?.id, revision)
  const supplement = classroomSupplements.get(request)
  const attempt = aiAttempted.get(request)
  const pending = aiRequests.has(request) || (answer?.pending && !attempt)
  const failure = !pending
    ? attempt
    : ""
  const result
    = supplement && (supplement.reading || supplement.sending || failure)
      ? undefined
      : answer?.result
  const searchStatus = pending
    ? answer?.searchStatus
    : (failure?.searchStatus ?? result?.searchStatus)
  const waitingForCover
    = status === "open"
      && supportsAI(problem?.type)
      && !problem.cover
      && !result
      && !pending
      && !failure
      && classroomAIAvailable(activeAIPolicy())
  const canRetry = $("#allow-retry").checked
  const version = JSON.stringify([
    owner,
    room?.id,
    problem,
    result,
    pending,
    failure,
    searchStatus,
    waitingForCover,
    canRetry,
    supplement?.name,
    supplement?.reading,
    supplement?.sending,
  ])
  if (version === problemVersion)
    return
  problemVersion = version
  const host = $("#problems")
  const previousId = host.firstElementChild?.dataset.id
  const questionChanged
    = previousId !== problem?.id || host.firstElementChild?.dataset.questionKey !== request
  const previous = questions.find(question => question.id === previousId)
  const oldJump = !questionChanged && host.querySelector(".problem-page-jump")
  const oldAI = !questionChanged && host.querySelector(pending ? ".problem-ai" : ".problem-ai-fill")
  const wasGenerating = !questionChanged && !!host.querySelector(".ai-explanation-pending")
  const oldJumpWidth = oldAI && oldJump
    ? oldJump.offsetWidth
    : 0
  const oldAIWidth = oldAI ? oldAI.offsetWidth : 0
  const animateQuestion
    = questionChanged && !!previousId && !$("#room-interaction").inert && !reducedMotion()
  const dissolve
    = animateQuestion
      && classroomFullscreen
      && Number.isInteger(problem?.pageIndex)
      && previous?.pageIndex === problem.pageIndex
      && previous.presentationId === problem.presentationId
  const outgoing = dissolve
    ? host.firstElementChild.cloneNode(true)
    : null
  const explanationState
    = !questionChanged && result
      ? window.pojingMotion.captureDisclosure(host.querySelector(".ai-explanation"))
      : null
  const previousStem = host.querySelector(".problem-stem")
  if (previousStem) {
    const key = previousStem.dataset.stemKey
    const expanded = previousStem.querySelector("summary")?.getAttribute("aria-expanded")
    const open = expanded != null
      ? expanded !== "false"
      : previousStem.open
    const scrollTop
      = open && previousStem.open
        ? previousStem.querySelector(".problem-stem-view").scrollTop
        : (stemStates.get(key)?.scrollTop ?? 0)
    stemStates.set(key, { open, scrollTop })
  }
  if (questionChanged)
    $("#room-interaction-scroll").scrollTop = 0
  if (!problem) {
    host.innerHTML = "<div class=\"empty compact\">暂无随堂题</div>"
    return
  }
  const canSubmit = status === "open" || (status === "closed" && canRetry)
  const disabled = !canSubmit && status !== "unpublished"
  const body = renderProblemBody(problem)
  const draft = readDraft(room.id, problem.id, revision)
  const fields = problemFields(problem, draft, disabled, body.blanks)
  const hasPage = Number.isInteger(problem.pageIndex)
  const modelAvailable = supportsAI(problem.type) && (status === "open" || status === "unpublished")
  const canFill
    = !pending
      && result?.answers.length > 0
      && !draft.aiFilled
      && !disabled
      && fields
      && ([1, 2].includes(problem.type)
        ? result.answers.every(answer => problem.options.some(option => option.label === answer))
        : problem.type === 4
          ? !body.blanks || body.blanks === result.answers.length
          : problem.type === 5)
  const searchLabel = classroomSearchLabels[searchStatus]
  const searchNotice = searchLabel
    ? `<p class="problem-ai-search">${esc(searchLabel)}</p>`
    : ""
  const generationLabel = supplement?.sending
    ? "正在识别图片…"
    : waitingForCover
      ? "等待题目课件…"
      : {
          searching: "正在联网搜索…",
          reading: "正在核对原文…",
          found: "正在整理检索资料…",
          unverified: "未核实原文，正在检查现有资料…",
        }[searchStatus] || "模型生成中…"
  const uploadDisabled = !!supplement?.reading
  const results = supportsAI(problem.type)
    ? `<div class="problem-ai-answer"><div class="problem-ai-heading"><b>AI 答案</b>`
    + `<input type="file" class="problem-ai-file" accept=".png,.jpg,.jpeg,.webp,.gif" hidden>`
    + `<button type="button" class="secondary problem-ai-upload" title="可右键粘贴或拖入图片"${uploadDisabled ? " disabled" : ""}>${supplement?.reading ? "读取图片中…" : "上传图片"}</button></div>${
      supplement?.image
        ? classroomSupplementMarkup(supplement)
        : ""
    }${
      result
        ? `<details class="ai-explanation"><summary><strong>${esc(
          result.answers.join(problem.type === 4
            ? " / "
            : "、"),
        )}</strong><span class="ai-explanation-label">解析</span></summary><div class="ai-explanation-scroll" tabindex="0" role="region" aria-label="AI 解析"><p>${esc(result.explanation || "暂无解析")}</p></div></details>${
          result.submissionError
            ? `<p class="problem-ai-error" role="status">提交失败，${esc(result.submissionError)}</p>`
            : ""
        }`
        : ""
    }${
      pending || waitingForCover
        ? `<div class="ai-explanation-pending" role="status"><span class="ai-breathing">${generationLabel}</span></div>`
        : searchNotice
    }${
      failure
        ? `<div class="ai-explanation-failed" role="status"><div class="ai-explanation-scroll" tabindex="0" role="region" aria-label="AI 解题结果"><p class="problem-ai-error">${esc(failure.message)}</p></div></div>`
        : ""
    }</div>`
    : ""
  const interactive = canSubmit && !!fields
  const stemKey = request
  const stemState = stemStates.get(stemKey)
  const title
    = problem.title && problem.title !== "随堂题目" && problem.title !== problem.body
      ? problem.title
      : ""
  const stem = body.html
    ? `<details class="problem-stem" data-stem-key="${esc(stemKey)}"${
      stemState?.open === false
        ? ""
        : " open"
    }>`
    + `<summary><span>${esc(title || "题干")}</span></summary><div class="problem-stem-view" tabindex="0" role="region" aria-label="题干">${body.html}</div></details>`
    : title
      ? `<h3 class="problem-title">${esc(title)}</h3>`
      : ""
  const tools
    = (hasPage
      ? `<button type="button" class="secondary problem-page-jump">跳转第 ${problem.pageIndex + 1} 页</button>`
      : "")
    + (canFill
      ? "<button type=\"button\" class=\"secondary problem-ai-fill\">一键填入</button>"
      : modelAvailable && !result && !pending
        ? `<button type="button" class="secondary problem-ai">${failure ? "重试解题" : "AI 解题"}</button>`
        : "")
  const submit
    = fields && status !== "submitted"
      ? `<button type="submit" class="${interactive ? "primary" : "secondary"} problem-submit"${interactive ? "" : " disabled"}>${
        status === "unpublished"
          ? "发布后可提交"
          : status === "closed" && canRetry
            ? "补交答案"
            : "提交答案"
      }</button>`
      : ""
  host.innerHTML = `<form class="problem" data-id="${esc(problem.id)}" data-status="${status}">${
    stem
  }${fields}${results}${
    tools || submit
      ? `<div class="problem-actions">${
        tools
          ? `<div class="problem-tools">${tools}</div>`
          : ""
      }${submit}</div>`
      : ""
  }</form>`
  const form = host.firstElementChild
  form.dataset.questionKey = request
  const stemPanel = form.querySelector(".problem-stem")
  if (stemPanel) {
    const stemSummary = stemPanel.querySelector("summary")
    const viewport = stemPanel.querySelector(".problem-stem-view")
    window.pojingMotion.attachDisclosure(stemPanel, { reducedMotion, duration: 220 })
    const entry = stemStates.get(stemKey) || {
      open: stemState?.open !== false,
      scrollTop: stemState?.scrollTop ?? 0,
    }
    stemStates.set(stemKey, entry)
    if (entry.open && entry.scrollTop)
      viewport.scrollTop = entry.scrollTop
    viewport.addEventListener(
      "scroll",
      () => {
        if (stemPanel.open && stemSummary.getAttribute("aria-expanded") !== "false")
          entry.scrollTop = viewport.scrollTop
      },
      { passive: true },
    )
    stemSummary.addEventListener("click", () => {
      const expanded = stemSummary.getAttribute("aria-expanded") !== "false"
      entry.open = expanded
      if (expanded)
        viewport.scrollTop = entry.scrollTop
    })
    stemPanel.addEventListener("toggle", () => {
      if (stemSummary.getAttribute("aria-expanded") === "false" && stemPanel.open)
        return
      entry.open = stemPanel.open
      if (stemPanel.open)
        viewport.scrollTop = entry.scrollTop
    })
  }
  if (result) {
    window.pojingMotion.attachDisclosure(form.querySelector(".ai-explanation"), {
      reducedMotion,
      previous: explanationState,
    })
  }
  if (outgoing) {
    outgoing.inert = true
    outgoing.setAttribute("aria-hidden", "true")
    outgoing.classList.add("problem-outgoing")
    host.append(outgoing)
    const timing = { duration: 220, easing: "ease-in-out" }
    form.animate([
      { opacity: 0 },
      { opacity: 1 },
    ], timing)
    outgoing.animate([
      { opacity: 1 },
      { opacity: 0 },
    ], timing).finished.then(
      () => outgoing.remove(),
      () => outgoing.remove(),
    )
  }
  else if (animateQuestion) {
    const previousIndex = questions.findIndex(question => question.id === previousId)
    const offset = previousIndex > index
      ? -12
      : 12
    form.animate(
      [
        { opacity: 0.25, transform: `translateX(${offset}px)` },
        { opacity: 1, transform: "translateX(0)" },
      ],
      { duration: 220, easing: "cubic-bezier(.22,.65,.3,1)" },
    )
  }
  const jump = form.querySelector(".problem-page-jump")
  if (oldAI && !reducedMotion()) {
    const timing = { duration: 230, easing: "cubic-bezier(.22,.65,.3,1)" }
    const width = jump?.offsetWidth
    if (oldJumpWidth && width > oldJumpWidth) {
      // Animate the layout separately so a press always scales around the button's center.
      jump.animate([
        { width: `${oldJumpWidth}px` },
        { width: `${width}px` },
      ], timing)
      const ghost = oldAI.cloneNode(true)
      ghost.disabled = true
      ghost.inert = true
      ghost.setAttribute("aria-hidden", "true")
      ghost.classList.add("problem-ai-exit")
      ghost.style.width = `${oldAIWidth}px`
      jump.parentElement.append(ghost)
      ghost.animate([
        { opacity: 0.8 },
        { opacity: 0 },
      ], { duration: 130 }).finished.then(
        () => ghost.remove(),
        () => ghost.remove(),
      )
    }
    form.querySelector(".ai-explanation-pending")?.animate(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      timing,
    )
  }
  if (wasGenerating && result && !reducedMotion()) {
    form.querySelector(".problem-ai-answer").animate(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 200, easing: "ease-out" },
    )
  }
  if (jump) {
    jump.onclick = task(async () => {
      if (state.profile?.id !== owner || state.lesson?.id !== room.id)
        return
      if (problem.presentationId && problem.presentationId !== state.lesson.presentationId) {
        if (!(await switchPresentation(problem.presentationId)))
          return
      }
      if (state.profile?.id === owner && state.lesson?.id === room.id)
        goToSlide(problem.pageIndex)
    })
  }
  const ai = form.querySelector(".problem-ai")
  if (ai) {
    ai.onclick = () => {
      if (aiRequestKey(problem.id) === request) {
        void solveAI(problem.id, {
          supplement: failure && supplement?.image
            ? supplement
            : undefined,
        })
      }
    }
  }
  bindClassroomSupplement(form, problem.id, request)
  if (disabled || !fields)
    return
  const readFields = () =>
    [1, 2, 3].includes(problem.type)
      ? [
          ...form.querySelectorAll("input:checked"),
        ].map(input => input.value)
      : body.blanks
        ? [
            ...form.querySelectorAll("[name=blank]"),
          ].map(input => input.value.trim())
        : form.elements.text.value.trim()
  const currentQuestion = () =>
    !!owner
    && state.profile?.id === owner
    && state.lesson?.id === room.id
    && state.lesson.problems.some(
      item =>
        item.id === problem.id && item.dt === problem.dt && item.questionRevision === revision,
    )
  const saveFields = (aiFilled = draft.aiFilled) => {
    if (aiRequestKey(problem.id) !== request)
      return
    const value = readFields()
    const data = [1, 2, 3].includes(problem.type)
      ? Object.fromEntries(value.map(label => [label, true]))
      : body.blanks
        ? { blanks: value }
        : { text: value }
    saveDraft(room.id, problem.id, aiFilled
      ? { ...data, aiFilled: true }
      : data, revision)
  }
  form.oninput = () => saveFields()
  const fill = form.querySelector(".problem-ai-fill")
  if (fill) {
    fill.onclick = () => {
      if ([1, 2].includes(problem.type)) {
        const selected = new Set(result.answers)
        for (const input of form.querySelectorAll("[name=choice]"))
          input.checked = selected.has(input.value)
      }
      else if (body.blanks) {
        form.querySelectorAll("[name=blank]").forEach((input, index) => {
          input.value = result.answers[index]
        })
      }
      else {
        form.elements.text.value = result.answers.join("\n")
      }
      saveFields(true)
      problemVersion = ""
      renderProblems()
    }
  }
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (!interactive)
      return
    const button = form.querySelector("[type=submit]")
    if (button.disabled || !currentQuestion())
      return
    let result = readFields()
    if (problem.type === 4 && !body.blanks)
      result = result.split("\n").map(line => line.trim())
    button.disabled = true
    try {
      const { submittedAnswer } = await api("/answer", {
        owner,
        lessonId: room.id,
        problemId: problem.id,
        questionRevision: revision,
        dt: problem.dt,
        result,
        retry: status === "closed",
      })
      if (!currentQuestion())
        return
      clearDraft(room.id, problem.id, revision)
      const live = state.lesson.problems.find(item => item.id === problem.id)
      if (live) {
        live.submitted = true
        live.submittedAnswer ??= submittedAnswer
        renderProblems()
      }
      globalThis.pojingDesktop?.reportError?.("answer-submit", false, String(problem.id))
      toast("答案已提交")
    }
    catch (error) {
      if (currentQuestion()) {
        globalThis.pojingDesktop?.reportError?.("answer-submit", true, String(problem.id))
        toast(error.message)
      }
    }
    finally {
      if (button.isConnected)
        button.disabled = false
    }
  }
}
function refreshCheckins() {
  if (savingCheckin || !state.profile || settings.checkin !== "immediate")
    return
  if (liveRequest)
    liveRequest.refreshCheckins = true
  else
    refresh().catch(error => toast(error.message))
}
async function refresh({ checkin = true } = {}) {
  if (!state.profile) {
    toast("请先登录雨课堂")
    return
  }
  if (liveRequest)
    return
  const owner = state.profile.id
  const request = {}
  liveRequest = request
  setRefreshBusy($("#refresh"), true)
  syncEnterButtons()
  let nextCheckin = Infinity
  const delayed = checkin && settings.checkin === "immediate" && settings.delayedCheckin
  if (delayed)
    delayedCheckins.cancel()
  try {
    const result = await api("/lessons")
    if (liveRequest !== request || owner !== state.profile?.id)
      return
    if (result.notices?.length)
      recordCourseNotices(result.notices)
    const lessons = sortLiveLessons(result.lessons)
    activeLessons = lessons
    globalThis.pojingDesktop?.reportError?.("classroom-list", false)
    const grid = $("#lessons")
    const lessonSignature = JSON.stringify(
      lessons.map(({ id, name, teacher }) => [id, name, teacher]),
    )
    $("#lesson-count").textContent = lessons.length
    if (grid.dataset.signature !== lessonSignature) {
      grid.dataset.signature = lessonSignature
      grid.innerHTML = lessons.length
        ? lessons
            .map(
              x => `
    <article class="lesson-card">
     <div class="live-lesson-copy"><h3>${esc(x.name)}</h3>${
        x.teacher
          ? `<p>${esc(x.teacher)}</p>`
          : ""
      }<p class="lesson-verification" role="status" hidden></p></div>
     <div class="lesson-card-actions">
      <button class="secondary" data-sync-scan="${esc(x.id)}" data-navigation hidden>同步签到状态</button>
      <button class="primary" data-enter="${esc(x.id)}">进入课堂</button>
     </div>
    </article>`,
            )
            .join("")
        : "<div class=\"empty\">暂无上课中的课堂</div>"
      grid
        .querySelectorAll("[data-enter]")
        .forEach(
          button =>
            (button.onclick = () =>
              enter(button.dataset.enter).catch(error =>
                showEnterError(button.dataset.enter, error),
              )),
        )
      grid.querySelectorAll("[data-sync-scan]").forEach(
        button =>
          (button.onclick = task(async () => {
            const id = button.dataset?.syncScan
            const account = state.profile?.id
            await refresh({ checkin: false })
            if (account === state.profile?.id && checkinPending(id))
              toast("雨课堂暂未确认签到，请在官方小程序核对")
          })),
      )
      if (lessons.length && grid.getClientRects().length)
        animateClassroomPanel(grid)
    }
    for (const lesson of lessons) {
      const id = String(lesson.id)
      if (lesson.serverJoined === true && checkinPending(id)) {
        classroomEntryErrors.delete(id)
        reportCheckin(id, null, { name: lesson.name })
      }
    }
    syncEnterButtons()
    if (checkin && !savingCheckin && settings.checkin === "immediate" && delayed === settings.delayedCheckin) {
      request.refreshCheckins = false
      const detectedAt = Date.now()
      const deadlines = delayed
        ? delayedCheckins.sync(
            owner,
            lessons.map(lesson => String(lesson.id)),
            detectedAt,
          )
        : null
      for (const lesson of lessons) {
        if (
          savingCheckin
          || settings.checkin !== "immediate"
          || delayed !== settings.delayedCheckin
          || owner !== state.profile?.id
          || liveRequest !== request
        ) {
          break
        }
        const id = String(lesson.id)
        if (
          lesson.rawJoined
          || classroomScanRequired.has(id)
          || state.lesson?.id === id
          || enteringRoom?.id === id
          || manuallyLeftLessons.has(id)
          || autoAttempted.has(id)
        ) {
          continue
        }
        const dueAt = deadlines?.get(id)
        if (dueAt > Date.now()) {
          nextCheckin = Math.min(nextCheckin, dueAt)
          continue
        }
        autoAttempted.add(id)
        try {
          const receipt = await api("/checkin", { id, owner, delayed })
          if (owner !== state.profile?.id || liveRequest !== request)
            break
          if (receipt.cancelled) {
            autoAttempted.delete(id)
            break
          }
          classroomScanRequired.delete(id)
          classroomEntryErrors.delete(id)
          reportCheckin(id, null, { name: lesson.name })
        }
        catch (error) {
          if (owner !== state.profile?.id || liveRequest !== request)
            break
          if (error.code === 50070)
            rememberClassroomScan(id)
          if (error.code === undefined || [502, 503, 504].includes(error.code))
            error.unconfirmed = true
          reportCheckin(id, error, { name: lesson.name })
          if (
            !error.unconfirmed
            && (error.code === 429 || (error.code === 409 && error.status === 409))
          ) {
            autoAttempted.delete(id)
            syncEnterButtons()
            break
          }
          if (error.code !== 50070)
            classroomEntryErrors.add(id)
        }
        syncEnterButtons()
      }
    }
  }
  catch (error) {
    if (liveRequest === request && owner === state.profile?.id && error.code !== 401) {
      globalThis.pojingDesktop?.reportError?.("classroom-list", true)
      error.desktopReported = true
    }
    throw error
  }
  finally {
    if (liveRequest === request) {
      liveRequest = null
      setRefreshBusy($("#refresh"), false)
      syncEnterButtons()
      if (request.refreshCheckins && owner === state.profile?.id) {
        refreshCheckins()
      }
      else if (
        delayed
        && settings.delayedCheckin
        && settings.checkin === "immediate"
        && owner === state.profile?.id
      ) {
        delayedCheckins.wakeAt(nextCheckin, () => {
          if (owner === state.profile?.id && settings.delayedCheckin)
            refreshCheckins()
        })
      }
    }
  }
}
function animateClassroomPanel(panel) {
  if (reducedMotion() || $("#classroom").classList.contains("hidden"))
    return
  panel.getAnimations().forEach(animation => animation.cancel())
  panel.animate(
    [
      { opacity: 0.5, transform: "translateY(7px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 260, easing: "cubic-bezier(.22,.65,.3,1)" },
  )
}
function rememberClassroomScan(id) {
  const lesson = activeLessons.find(item => String(item.id) === id)
  // A join already reported when entry was rejected cannot confirm a later scan.
  classroomScanRequired.set(id, lesson?.serverJoined === true)
  syncEnterButtons()
}
function checkinPending(id) {
  const reported = checkinNotices.get(id)
  return (
    !!reported?.has("unconfirmed") && !reported.has("success") && !classroomScanRequired.has(id)
  )
}
function reportCheckin(id, error, { name } = {}) {
  const requiresScan = error?.code === 50070
  const message = requiresScan
    ? "请用手机扫描老师投屏的动态二维码。"
    : error?.unconfirmed
      ? "签到结果待确认，请先同步签到状态"
      : error
        ? `签到失败：${error.message}`
        : "签到成功"
  checkinResults.set(id, message)
  const outcome = requiresScan
    ? "scan"
    : error?.unconfirmed
      ? "unconfirmed"
      : error
        ? "failure"
        : "success"
  const reported = checkinNotices.get(id) ?? new Set()
  if (reported.has(outcome))
    return
  if (error) {
    globalThis.pojingDesktop?.reportError?.(
      requiresScan
        ? "checkin-scan"
        : error.unconfirmed ? "checkin-receipt" : "checkin",
      "once",
      String(id),
    )
  }
  reported.add(outcome)
  checkinNotices.set(id, reported)
  const lessonName = name || activeLessons.find(lesson => String(lesson.id) === id)?.name
  toast(lessonName
    ? `「${lessonName}」${message}`
    : message)
}
function showEnterError(id, error) {
  if (error.code !== 50070)
    classroomEntryErrors.add(String(id))
  if (error.checkinFailed || error.code === 50070)
    reportCheckin(String(id), error)
  else toast(error.message, "classroom")
  syncEnterButtons()
}
function syncEnterButtons() {
  for (const button of $$("[data-enter]")) {
    const id = button.dataset.enter
    const entering = String(enteringRoom?.id) === id
    const joinedBeforeScan = classroomScanRequired.get(id)
    const requiresScan = joinedBeforeScan !== undefined
    const newlyJoined
      = joinedBeforeScan === false
        && activeLessons.some(lesson => String(lesson.id) === id && lesson.serverJoined === true)
    const pending = checkinPending(id)
    button.disabled = !!enteringRoom || (pending && !!liveRequest)
    button.removeAttribute("title")
    button.removeAttribute("aria-description")
    if (pending) {
      const warning = "手动进入会再次请求签到，建议先同步签到状态"
      button.setAttribute("aria-description", warning)
      button.setAttribute("title", warning)
    }
    button.classList?.toggle("primary", !pending)
    button.classList?.toggle("secondary", pending)
    button.textContent = entering
      ? "进班中…"
      : requiresScan && !newlyJoined
        ? "扫码后进入"
        : pending
          ? "手动进班"
          : classroomEntryErrors.has(id)
            ? "重试"
            : "进入课堂"
    button.setAttribute("aria-busy", String(entering))
    const card = button.closest(".lesson-card")
    const syncButton = card?.querySelector("[data-sync-scan]")
    if (syncButton) {
      syncButton.hidden = !pending && (!requiresScan || newlyJoined)
      syncButton.classList?.toggle("primary", pending)
      syncButton.classList?.toggle("secondary", !pending)
      syncButton.disabled = !!liveRequest || entering
      syncButton.setAttribute("aria-busy", String(!!liveRequest))
      syncButton.textContent = liveRequest ? "同步中…" : "同步签到状态"
    }
    const status = card?.querySelector(".lesson-verification")
    if (status) {
      const message = requiresScan
        ? newlyJoined
          ? "雨课堂已同步入班。"
          : "请用手机扫描老师投屏的动态二维码。"
        : checkinResults.get(id) || ""
      if (status.textContent !== message)
        status.textContent = message
      status.hidden = !message
    }
  }
}
async function enter(id, { automatic = false } = {}) {
  if (enteringRoom)
    return enteringRoom.promise
  if (state.lesson?.id === String(id) && ["connected", "connecting"].includes(state.connection))
    return
  if (automatic && (leavingLesson || manuallyLeftLessons.has(String(id))))
    return
  const owner = state.profile?.id
  const work = (async () => {
    const result = await api("/enter", { id, owner, followTeacher: settings.followTeacher })
    if (
      enteringRoom?.promise !== work
      || owner !== state.profile?.id
      || (result.stateSequence < state.stateSequence && state.lesson?.id !== String(id))
    ) {
      return
    }
    classroomScanRequired.delete(String(id))
    classroomEntryErrors.delete(String(id))
    if (result.lesson?.confirmed)
      reportCheckin(String(id), null, { name: result.lesson.name })
    if (!automatic) {
      manuallyLeftLessons.delete(String(id))
      persistManualExits()
    }
    render({
      ...state,
      ...result,
    })
    if ($("#classroom").classList?.contains("hidden"))
      tab("classroom")
  })()
  enteringRoom = { id, promise: work }
  syncEnterButtons()
  try {
    return await work
  }
  catch (error) {
    if (enteringRoom?.promise !== work || owner !== state.profile?.id)
      return
    if (error.code === 50070)
      rememberClassroomScan(String(id))
    throw error
  }
  finally {
    if (enteringRoom?.promise === work)
      enteringRoom = null
    syncEnterButtons()
  }
}

function animateDialogClose() {
  dismissAnimated("#login-dialog")
}
function showLogin() {
  if (state.profile) {
    tab("settings")
    return
  }
  const dialog = $("#login-dialog")
  if (dialog.open) {
    if (dialog.classList?.contains("closing"))
      showAnimated("#login-dialog")
    return
  }
  syncLoginNode()
  showAnimated("#login-dialog")
  generateQr()
}
$("#account").addEventListener("dragstart", event => event.preventDefault())
$("#refresh").onclick = task(refresh)
let savingCheckin = 0
async function applyCheckinPreference(change) {
  savingCheckin++
  const saved = await saveSettings(change)
  if (saved) {
    delayedCheckins.reset()
    if (state.profile && settings.checkin === "immediate" && settings.delayedCheckin) {
      delayedCheckins.sync(state.profile.id, activeLessons.map(lesson => String(lesson.id)), Date.now())
    }
  }
  savingCheckin--
  refreshCheckins()
}
$("#auto-checkin").onchange = event =>
  applyCheckinPreference({
    checkin: event.currentTarget.checked ? "immediate" : "off",
  })
$("#delayed-checkin").onchange = event =>
  applyCheckinPreference({ delayedCheckin: event.currentTarget.checked })
let qrGenerating = false
function qrExpired(message) {
  if ($("#qr-image").classList.contains("hidden"))
    $("#qr-placeholder").textContent = "二维码不可用"
  $("#qr-box").classList.add("qr-expired")
  $("#qr-refresh").classList.remove("hidden")
  $("#login-status").textContent = message
}
const rainNode = () => $("#rain-node").value
function syncLoginNode() {
  const host = new URL(state.rainOrigin || "https://changjiang.yuketang.cn").hostname
  const select = $("#rain-node")
  select.value = [...select.options].some(option => option.value === host)
    ? host
    : "changjiang.yuketang.cn"
  window.syncSelects?.()
}
function loginNodeChanged() {
  pollGeneration++
  qrGenerating = false
  $("#qr-image").classList.add("hidden")
  $("#qr-placeholder").classList.remove("hidden")
  if ($("#login-dialog").open)
    generateQr()
}
async function generateQr() {
  if (qrGenerating)
    return
  qrGenerating = true
  const generation = ++pollGeneration
  const box = $("#qr-box")
  box.classList.remove("qr-expired")
  $("#qr-refresh").classList.add("hidden")
  $("#qr-placeholder").textContent = "正在获取二维码…"
  $("#login-status").textContent = "正在获取二维码…"
  try {
    await api("/login/cancel", {})
    const qr = await api("/login/qr", {
      rainOrigin: rainNode(),
    })
    if (generation !== pollGeneration || !$("#login-dialog").open)
      return
    const image = safeImage(qr.image)
    if (!image)
      throw new Error("二维码加载失败，请刷新")
    $("#qr-image").src = image
    $("#qr-image").classList.remove("hidden")
    $("#qr-placeholder").classList.add("hidden")
    qrGenerating = false
    $("#login-status").textContent = "请用绑定学校的微信扫码"
    while (generation === pollGeneration && $("#login-dialog").open) {
      const result = await api("/login/poll", {})
      if (generation !== pollGeneration)
        return
      if (result.status === "logged-in") {
        await afterLogin()
        return
      }
      if (result.status === "expired") {
        qrExpired("二维码已过期")
        return
      }
      await new Promise(resolve => setTimeout(resolve, 1700))
    }
  }
  catch (error) {
    if (generation === pollGeneration && $("#login-dialog").open) {
      globalThis.pojingDesktop?.reportError?.("login", "once")
      qrExpired(error.message)
    }
  }
  finally {
    if (generation === pollGeneration)
      qrGenerating = false
  }
}
$("#rain-node").onchange = loginNodeChanged

$("#qr-refresh").onclick = () => generateQr()
$("#login-dialog").addEventListener("close", () => {
  if ($("#login-dialog").open)
    return
  pollGeneration++
  qrGenerating = false
  api("/login/cancel", {}).catch(() => {})
})
async function afterLogin() {
  sessionPrompted = false
  pollGeneration++
  animateDialogClose()
  const next = await api("/state")
  render(next)
  if (next.profile && next.profile.id === state.profile?.id)
    toast("账号已连接")
}
let loggingOut = false
let leavingChat = null
async function logoutAccount() {
  const owner = state.profile?.id
  const session = chatSession
  if (loggingOut || !owner)
    return
  loggingOut = true
  try {
    const saved = await window.pojingFlushChatDrafts({ currentOnly: true })
    if (session !== chatSession || owner !== state.profile?.id)
      return
    const answers = paperView.hasUnsaved()
    if (!saved || answers) {
      $("#logout-draft-title").textContent = answers
        ? saved ? "手填答案尚未保存" : "手填答案和对话尚未保存"
        : "对话尚未保存"
      $("#logout-draft-note").textContent = [
        answers && "退出登录会丢失未保存的手填答案，不会自动交卷。",
        !saved && "现在退出登录，可能会丢失最近输入的文字、附件或正在生成的回复。",
      ].filter(Boolean).join("")
      if (!(await confirmDiscard("#logout-draft")))
        return
    }
    if (hasUnsavedConnection() && !(await confirmConnectionDiscard()))
      return
    if (session !== chatSession || owner !== state.profile?.id)
      return
    leavingChat = session
    const result = await api("/logout", { owner })
    if (result.warning)
      toast(result.warning, "settings")
    render(await api("/state"))
    autoAttempted.clear()
    drafts.clear()
    aiAttempted.clear()
    $("#lessons").innerHTML = "<div class=\"empty\">登录后查看课堂</div>"
    $("#lesson-count").textContent = "0"
    await dismissAnimated("#profile-dialog")
    tab("classroom")
    showLogin()
  }
  finally {
    leavingChat = null
    loggingOut = false
  }
}
function confirmDiscard(prefix) {
  const selector = `${prefix}-dialog`
  const dialog = $(selector)
  if (dialog.open)
    return Promise.resolve(false)
  return new Promise((resolve) => {
    let discard = false
    dialog.addEventListener("close", () => resolve(discard), { once: true })
    $(`${prefix}-confirm`).onclick = () => {
      if (dialog.classList.contains("closing"))
        return
      discard = true
      dismissAnimated(selector)
    }
    showAnimated(selector)
  })
}
for (const prefix of ["#logout-draft", "#connection-draft"]) {
  const selector = `${prefix}-dialog`
  $(`${prefix}-back`).onclick = () => dismissAnimated(selector)
  $(selector).addEventListener("cancel", (event) => {
    event.preventDefault()
    dismissAnimated(selector)
  })
}
$("#logout").onclick = task(logoutAccount)
$("#profile-logout").onclick = task(logoutAccount)
function manualExitKey() {
  return `pojing-manually-left:${state.profile?.id}`
}
function restoreManualExits() {
  manualExitAt = 0
  if (!state.profile)
    return
  try {
    const saved = JSON.parse(localStorage.getItem(manualExitKey()) || "null")
    if (!saved || Date.now() - saved.at >= 24 * 60 * 60 * 1000 || !Array.isArray(saved.ids))
      return
    manualExitAt = saved.at
    for (const id of saved.ids) manuallyLeftLessons.add(String(id))
  }
  catch {}
}
function persistManualExits() {
  if (!state.profile)
    return
  try {
    localStorage.setItem(
      manualExitKey(),
      JSON.stringify({
        at: manualExitAt,
        ids: [...manuallyLeftLessons],
      }),
    )
  }
  catch {}
}
async function leaveClassroom() {
  const id = state.lesson?.id
  const owner = state.profile?.id
  if (id === undefined || id === null || !owner || leavingLesson)
    return
  const previousIds = new Set(manuallyLeftLessons)
  const previousExit = manualExitAt
  manuallyLeftLessons.add(String(id))
  for (const lesson of activeLessons) manuallyLeftLessons.add(String(lesson.id))
  manualExitAt = Date.now()
  const request = Symbol("leave")
  leavingLesson = request
  try {
    for (const problem of window.pojingClassroomQuestions.classroomQuestions(state.lesson))
      clearDraft(id, problem.id, problem.questionRevision)
    let next
    try {
      next = await api("/leave", { lessonId: id, owner })
    }
    catch (error) {
      if (leavingLesson !== request)
        return
      manuallyLeftLessons.clear()
      for (const key of previousIds) manuallyLeftLessons.add(key)
      manualExitAt = previousExit
      throw error
    }
    if (leavingLesson !== request)
      return
    persistManualExits()
    render(next && Object.hasOwn(next, "lesson")
      ? next
      : await api("/state"))
    await refresh()
  }
  finally {
    if (leavingLesson === request)
      leavingLesson = false
  }
}
$("#room-reconnect").onclick = async () => {
  const button = $("#room-reconnect")
  const id = state.lesson?.id
  const owner = state.profile?.id
  if (
    button.disabled
    || !id
    || !owner
    || leavingLesson
    || enteringRoom
    || !liveEventsReady
    || state.connection !== "reconnect-exhausted"
  ) {
    return
  }
  button.disabled = true
  try {
    const next = await api("/room/refresh", { id, owner })
    if (state.profile?.id === owner && state.lesson?.id === id)
      render(next)
  }
  catch (error) {
    if (state.profile?.id === owner && state.lesson?.id === id)
      toast(error.message, "classroom")
  }
  finally {
    button.disabled = false
  }
}
$("#leave").onclick = task(async () => {
  const button = $("#leave")
  button.disabled = true
  button.setAttribute("aria-busy", "true")
  try {
    await leaveClassroom()
  }
  finally {
    if (!leavingLesson) {
      button.disabled = false
      button.removeAttribute("aria-busy")
    }
  }
})
$("#prev-problem").onclick = () => goToProblem(-1)
$("#next-problem").onclick = () => goToProblem(1)
$("#presentations").onchange = task(e => switchPresentation(e.target.value))
$("#prev-slide").onclick = () => goToSlide(page - 1)
$("#next-slide").onclick = () => goToSlide(page + 1)
$("#thumbnails").onclick = (event) => {
  const button = event.target.closest("[data-page]")
  if (button)
    goToSlide(Number(button.dataset.page))
}
$("#follow").onchange = task(async () => {
  if (classroomFullscreen)
    document.documentElement.classList.add("fullscreen-awaiting-pointer")
  const room = state.lesson?.id
  const owner = state.profile?.id
  if (!(await setFollowing($("#follow").checked)) || !room || owner !== state.profile?.id || room !== state.lesson?.id)
    return
  const target = state.lesson?.teacherPresentationId
  if (settings.followTeacher && target && target !== state.lesson.presentationId) {
    await switchPresentation(target, true)
  }
  else {
    render(state)
  }
})
$("#allow-retry").onchange = async () => {
  await saveSettings({ overtime: $("#allow-retry").checked })
  renderProblems()
}

scheduleAutoRefresh(
  30000,
  () => state.profile && refresh(),
  error => toast(error.message),
)
async function start() {
  const response = await fetch("/api/bootstrap")
  if (!response.ok)
    throw new Error("无法连接本地服务，请重新启动破镜。")
  const boot = await response.json()
  if (!boot?.token)
    throw new Error("无法初始化本地服务，请重新启动破镜。")
  key = boot.token
  // Confirm imported preferences before rendering the first signed-in
  // state, which can immediately start a classroom refresh.
  await saveSettings({}, true)
  render(boot)
  const events = new EventSource(`/api/events?key=${encodeURIComponent(key)}`)
  events.addEventListener("speech-deployment", e => speechUI.sync(JSON.parse(e.data)))
  let progressTimer
  events.addEventListener("homework-progress", (e) => {
    const { owner } = JSON.parse(e.data)
    if (!owner || owner !== state.profile?.id)
      return
    clearTimeout(progressTimer)
    progressTimer = setTimeout(() => {
      if (owner === state.profile?.id)
        loadHomeworkJobs({ local: true }).catch(() => {})
    }, 60)
  })
  events.addEventListener("homework-update", () =>
    loadHomework({ force: true, quiet: true }).catch(() => {}))
  events.addEventListener("homework", (e) => {
    const n = JSON.parse(e.data)
    toast(n.message)
    loadHomeworkJobs().catch(() => {})
  })
  events.addEventListener("state", (e) => {
    const next = JSON.parse(e.data)
    const returning = !liveEventsReady
    liveEventsReady = true
    render(returning && next.stateSequence < state.stateSequence
      ? state
      : next)
  })
  events.addEventListener("notice", (e) => {
    const n = JSON.parse(e.data)
    toast(`${n.title} ${n.message}`)
  })
  events.onopen = () => {
    speechUI.refresh().catch(() => {})
  }
  events.onerror = () => {
    liveEventsReady = false
    classroomMessages.refresh()
    renderRoomConnection("reconnecting")
  }
  updateCanPrompt = true
  if (runtimeInfo?.development && runtimeInfo.openHomework)
    tab("homework-page")
  if (runtimeInfo?.updates) {
    window.pojingUpdates.bind({
      desktop: window.pojingDesktop,
      toast,
      showAnimated,
      dismissAnimated,
      canPromptUpdate,
      hasUnsavedConnection,
    })
  }
}
let legacySettings = {}
try {
  legacySettings = JSON.parse(localStorage.getItem("pojing-settings") || "{}")
}
catch {}
function initialSettings(legacy) {
  const value = window.pojingSettings.mergeSettings(legacy, window.pojingDesktop?.initialSettings)
  if (!value.automation) {
    value.checkin = "off"
    value.automation = true
  }
  return value
}
let settings = initialSettings(legacySettings)
window.pojingDesktop?.onSettingsError?.(() => toast("保存设置失败，请检查文件占用。", "settings"))

function renderSettings() {
  applyAppearance()
  $("#follow").checked = pendingFollow?.enabled ?? !!settings.followTeacher
  $("#auto-checkin").checked = settings.checkin !== "off"
  $("#delayed-checkin").checked = settings.delayedCheckin
  $("#allow-retry").checked = !!settings.overtime
  $("#course-ai-controls").disabled = !state.profile
  window.syncSelects?.()
}
let settingsWrite
function saveSettings(update = {}, initializing = false) {
  const lessonId = state.lesson?.id
  const owner = state.profile?.id
  // Resolve each patch against the last acknowledged values. A later theme
  // edit must not carry a rejected automation preference into the next write.
  const write = async () => {
    try {
      const change = typeof update === "function"
        ? update()
        : update
      if (!change)
        return false
      if (key || window.pojingDesktop?.saveUserSettings) {
        const next = {
          ...settings,
          ...change,
        }
        if (window.pojingDesktop?.saveUserSettings) {
          await window.pojingDesktop.saveUserSettings(next)
        }
        else {
          const syncFollow = lessonId && typeof change.followTeacher === "boolean"
          const previous = syncFollow && localStorage.getItem("pojing-settings")
          localStorage.setItem("pojing-settings", JSON.stringify(next))
          if (syncFollow) {
            try {
              await api("/room/follow", { lessonId, owner, followTeacher: change.followTeacher })
            }
            catch {
              if (previous === null)
                localStorage.removeItem("pojing-settings")
              else
                localStorage.setItem("pojing-settings", previous)
              toast("未能同步跟随设置，请确认当前课堂后重试。")
              return false
            }
          }
        }
      }
      Object.assign(settings, change)
      return true
    }
    catch {
      if (initializing && window.pojingDesktop?.saveUserSettings)
        settings = initialSettings()
      toast("设置未保存，请检查磁盘空间和写入权限。", "settings")
      return false
    }
  }
  const pending = (settingsWrite || Promise.resolve()).then(write)
  settingsWrite = pending
  return pending.then((saved) => {
    if (settingsWrite === pending) {
      settingsWrite = null
      renderSettings()
    }
    return saved
  })
}
const appearanceMedia = matchMedia("(prefers-color-scheme: dark)")
// Controls inherit interpolated colors. Starting their hover transition again
// on every palette frame makes the field lag behind the label.
let paletteRevision = 0
function changingPalette(root) {
  const revision = ++paletteRevision
  root.classList.add("theme-color-changing")
  queueMicrotask(async () => {
    if (revision !== paletteRevision)
      return
    const fades = root
      .getAnimations()
      .filter(a => ["--surface", "--accent", "--glass-mix"].includes(a.transitionProperty))
    await Promise.allSettled(fades.map(a => a.finished))
    await nextPaint()
    if (revision === paletteRevision)
      root.classList.remove("theme-color-changing")
  })
}
let systemDark = null
let appearanceRevision = 0
let requestedAppearance = null
let appearanceTimer
function nextPaint() {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}
async function syncGlass(value, revision) {
  const root = document.documentElement
  if (
    !value.glass
    && (root.classList.contains("glass-enabled") || root.classList.contains("glass-cover"))
  ) {
    changingPalette(root)
    root.classList.add("glass-cover")
    root.classList.remove("glass-enabled")
    // Commit the solid backdrop before removing the Windows material underneath it.
    getComputedStyle(root).getPropertyValue("--glass-mix")
    const fade = root
      .getAnimations()
      .find(animation => animation.transitionProperty === "--glass-mix")
    const fadeDuration = fade?.effect.getComputedTiming().endTime ?? 0
    const frame = (fade?.finished.catch(() => {}) ?? Promise.resolve()).then(nextPaint)
    // A minimized window may stop producing frames.
    await Promise.race([
      frame,
      new Promise(resolve => setTimeout(resolve, fadeDuration + 64)),
    ])
    if (revision !== appearanceRevision)
      return
  }
  let native = false
  try {
    native = (await window.pojingDesktop?.appearance?.(value))?.glass === true
  }
  catch (error) {
    if (revision !== appearanceRevision)
      return
    requestedAppearance = null
    toast(error.message, "settings")
  }
  if (revision !== appearanceRevision)
    return
  if (root.classList.contains("glass-enabled") !== value.glass)
    changingPalette(root)
  root.classList.toggle("glass-local", value.glass && !native)
  root.classList.toggle("glass-enabled", value.glass)
  root.classList.remove("glass-cover")
}
function applyAppearance() {
  const root = document.documentElement
  const mode = ["system", "light", "dark"].includes(settings.appearance)
    ? settings.appearance
    : "system"
  const dark = mode === "dark" || (mode === "system" && (systemDark ?? appearanceMedia.matches))
  const colorMode = dark ? "dark" : "light"
  const swatches = $$(".theme-swatches [data-theme-color]")
  if (root.dataset.mode !== colorMode || root.dataset.themeColor !== settings.themeColor) {
    changingPalette(root)
    const swatch = swatches.find(button => button.dataset.themeColor === settings.themeColor)
    if (swatch) {
      root.style.setProperty(
        "--accent",
        getComputedStyle(swatch).getPropertyValue(`--accent-${colorMode}`).trim(),
      )
    }
    root.dataset.mode = colorMode
    root.dataset.themeColor = settings.themeColor
  }
  $("#appearance-mode").value = mode
  $("#glass-setting").checked = !!settings.glass
  swatches.forEach(button =>
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.themeColor === (settings.themeColor || "blue")),
    ),
  )
  const value = { glass: !!settings.glass, dark, mode }
  const toggled = requestedAppearance?.glass !== value.glass
  if (!toggled && requestedAppearance.dark === dark && requestedAppearance.mode === mode)
    return
  requestedAppearance = value
  const revision = ++appearanceRevision
  clearTimeout(appearanceTimer)
  if (toggled)
    syncGlass(value, revision)
  else appearanceTimer = setTimeout(syncGlass, 35, value, revision)
}
appearanceMedia.addEventListener("change", () => applyAppearance())
$("#appearance-mode").onchange = e => saveSettings({ appearance: e.target.value })
$("#glass-setting").onchange = e => saveSettings({ glass: e.target.checked })
const themeSwatches = $$(".theme-swatches button")
for (const button of themeSwatches) {
  button.onclick = () => {
    if (!settingsWrite && button.dataset.themeColor === settings.themeColor)
      return
    return saveSettings({ themeColor: button.dataset.themeColor })
  }
}
renderSettings()
$("#advanced").onclick = () => tab("settings")
// Start after desktop preferences are applied.

let aiReady = false
let automaticAI = null
const aiAttempted = new Map()
const aiRequests = new Map()
function resetClassroomRequests() {
  automaticAI = null
  aiRequests.clear()
  aiAttempted.clear()
}
const classroomSearchLabels = {
  "no-query": "未提取到可用搜索词",
  "found": "联网搜索已返回结果",
  "unverified": "联网搜索未核实听力原文",
  "empty": "联网搜索无匹配结果",
  "failed": "联网搜索失败",
}
function aiRequestKey(
  id,
  revision = window.pojingClassroomQuestions.currentQuestion(state.lesson, id)?.questionRevision,
) {
  return JSON.stringify([
    state.profile?.id,
    state.lesson?.id,
    id,
    revision,
  ])
}
function activeAIPolicy() {
  return window.pojingAIPolicy.resolvePolicy(settings, state.profile?.id, state.lesson?.classroomId)
}
function classroomAIAvailable(policy) {
  return (
    settings.automation
    && policy.generate
    && (policy.modelId
      ? connectionData.connections?.some(model => model.id === policy.modelId)
      : aiReady)
  )
}
async function solveAI(id, { automatic = false, submit = false, supplement } = {}) {
  const room = state.lesson
  const question = window.pojingClassroomQuestions.currentQuestion(room, id)
  const questionRevision = question?.questionRevision
  const request = aiRequestKey(id, questionRevision)
  if (!room || (!supplement && aiRequests.has(request)))
    return
  const matches = entry => entry.problemId === id && entry.questionRevision === questionRevision
  const existing = room.aiAnswers?.find(matches)
  if (!supplement && (existing?.result || (existing?.pending && !aiAttempted.get(request))))
    return
  if (supplement)
    supplement.sending = true
  const operation = {}
  aiAttempted.set(request, "")
  aiRequests.set(request, operation)
  renderProblems()
  try {
    const result = await api("/ai/solve", {
      owner: state.profile?.id,
      lessonId: room.id,
      problemId: id,
      questionRevision,
      dt: room.problems?.find(item => item.id === id)?.dt,
      submit,
      automatic,
      ...(supplement
        ? {
            supplement: { image: supplement.image },
          }
        : {}),
    })
    if (aiRequestKey(id) !== request || aiRequests.get(request) !== operation)
      return
    const ref = String(id)
    globalThis.pojingDesktop?.reportError?.("answer", false, ref)
    globalThis.pojingDesktop?.reportError?.("answer-submit", !!result.submissionError, ref)
    globalThis.pojingDesktop?.reportError?.("search", result.searchStatus === "failed", ref)
    // The same result can arrive over the event stream before this HTTP response.
    if (supplement || !state.lesson.aiAnswers?.some(entry => matches(entry) && entry.result)) {
      state.lesson.aiAnswers = [
        ...(state.lesson.aiAnswers || []).filter(entry => entry.problemId !== id),
        { problemId: id, questionRevision, result },
      ]
    }
    if (supplement) {
      const { aiFilled, ...draft } = readDraft(room.id, id, questionRevision)
      if (aiFilled)
        saveDraft(room.id, id, draft, questionRevision)
    }
  }
  catch (error) {
    if (aiRequestKey(id) === request && aiRequests.get(request) === operation) {
      aiAttempted.set(request, {
        message: error.message || "AI 未能生成答案",
        searchStatus: error.searchStatus,
      })
      if (error.name !== "AbortError") {
        globalThis.pojingDesktop?.reportError?.(
          error.searchStatus === "failed"
            ? "search"
            : "answer",
          true,
          String(id),
        )
      }
    }
  }
  finally {
    if (supplement)
      supplement.sending = false
    if (aiRequests.get(request) === operation) {
      aiRequests.delete(request)
      if (aiRequestKey(id) === request)
        renderProblems()
    }
  }
}
let savingClassroomAI = 0
function queueAI() {
  const room = state.lesson
  const policy = activeAIPolicy()
  if (
    !room
    || !liveEventsReady
    || state.connection !== "connected"
    || automaticAI
    || savingClassroomAI
    || !classroomAIAvailable(policy)
  ) {
    return
  }
  const { classroomQuestions, supportsAI } = window.pojingClassroomQuestions
  const questions = new Map(classroomQuestions(room).map(question => [question.id, question]))
  const problem = room.problems
    .map(item => questions.get(item.id))
    .find((item) => {
      if (
        !item?.published
        || item.closed
        || item.submitted
        || !supportsAI(item.type)
        || !item.cover
      ) {
        return false
      }
      const request = aiRequestKey(item.id, item.questionRevision)
      return (
        !aiAttempted.has(request)
        && !aiRequests.has(request)
        && !room.aiAnswers?.some(
          entry =>
            entry.problemId === item.id && entry.questionRevision === item.questionRevision,
        )
      )
    })
  if (!problem)
    return
  // A late completion from the previous classroom cannot release this queue.
  const operation = {}
  automaticAI = operation
  solveAI(problem.id, {
    automatic: true,
    submit: [1, 2].includes(problem.type) && policy.submit,
  }).finally(() => {
    if (automaticAI === operation) {
      automaticAI = null
      queueAI()
    }
  })
}

function connectionGroups(data) {
  const groups = data.groups || (data.connections || []).map(c => ({
    ...c,
    models: [c.model],
  }))
  const names = groups.map(c => c.name || c.models[0])
  const labels = groups.map((c, i) => {
    const name = names[i]
    if (names.indexOf(name) === names.lastIndexOf(name))
      return name
    try {
      // Never include a path, query or credentials in a model label.
      return `${name} · ${new URL(c.url).host}`
    }
    catch {
      return name
    }
  })
  return groups.map((c, i) => {
    const label = labels[i]
    return {
      ...c,
      label: labels.indexOf(label) === labels.lastIndexOf(label)
        ? label
        : `${label} (${labels.slice(0, i + 1).filter(item => item === label).length})`,
    }
  })
}
function connectionModelLabel(model) {
  const group = connectionData.groups?.find(g => g.id === (model.groupId || model.id))
  const label = group?.label || model.name || model.model
  return group?.models.length > 1 && model.name !== model.model
    ? `${label} · ${model.model}`
    : label
}
function renderClassroomAI() {
  const select = $("#classroom-ai-model")
  const submit = $("#classroom-ai-submit")
  if (!select || !submit)
    return
  const policy = activeAIPolicy()
  const owner = state.profile?.id
  const course = state.lesson?.classroomId
  const ready = !!owner && /^\d+$/.test(String(course || ""))
  const models = connectionData.connections || []
  const signature = JSON.stringify(models.map(c => [
    c.id,
    connectionModelLabel(c),
  ]))
  if (select.dataset.signature !== signature) {
    select.dataset.signature = signature
    select.innerHTML = `<option value="" hidden>不可用</option><option value="off">不使用</option>${models.map(c => `<option value="${esc(c.id)}">${esc(connectionModelLabel(c))}</option>`).join("")}`
  }
  const selected = policy.modelId || connectionData.activeId
  const available = models.some(model => model.id === selected)
  select.disabled = !ready || !models.length
  select.value = !models.length || (policy.generate && !available)
    ? ""
    : policy.generate ? selected : "off"
  submit.disabled = !ready || !policy.generate || !available
  submit.value = !submit.disabled && policy.submit
    ? policy.submitMode === "on"
      ? "immediate"
      : policy.submitMode
    : "off"
  window.syncSelects?.()
}
async function changeClassroomAI(field, value) {
  const owner = state.profile?.id
  const course = state.lesson?.classroomId
  if (!owner || !course)
    return
  savingClassroomAI++
  const saved = await saveSettings(() => state.profile?.id === owner && {
    courseAIPolicies: window.pojingAIPolicy.updatePolicy(settings.courseAIPolicies, owner, course, field, value),
  })
  savingClassroomAI--
  if (owner !== state.profile?.id || course !== state.lesson?.classroomId)
    return
  renderClassroomAI()
  if (saved) {
    if (field === "generate")
      aiAttempted.clear()
    queueAI()
  }
}
$("#classroom-ai-model").onchange = () => changeClassroomAI("generate", $("#classroom-ai-model").value)
$("#classroom-ai-submit").onchange = () => changeClassroomAI("submit", $("#classroom-ai-submit").value)

function showFormErrors(errors = {}) {
  for (const field of ["url", "model", "key"]) {
    const input = $("#ai-form").elements[field]
    const message = $(`[data-error-for="${field}"]`)
    message.textContent = errors[field] || ""
    input.setAttribute("aria-invalid", String(!!errors[field]))
  }
}
let connectionModels = []
let savedConnection = null
let connectionWrite = null
let connectionTest = null
const connectionForm = $("#ai-form")
const modelInput = connectionForm.elements.model
const modelPlaceholder = modelInput.placeholder
let enteredKeyAddress = ""
function cancelConnectionTest() {
  connectionTest?.abort()
  connectionTest = null
}
function updateConnectionKeyHint(bindKey = false) {
  const { url, key } = connectionForm.elements
  const { modelEndpoint, sameModelEndpoint } = window.pojingForms
  key.placeholder = !savedConnection?.hasKey
    ? "输入 API Key"
    : sameModelEndpoint(savedConnection.url, url.value)
      ? "留空保留原密钥"
      : "地址已更改，留空不使用密钥"
  if (!key.value) {
    enteredKeyAddress = ""
    return true
  }
  if (enteredKeyAddress && !sameModelEndpoint(enteredKeyAddress, url.value)) {
    key.value = ""
    enteredKeyAddress = ""
    toast("接口地址已更改，已清空刚输入的密钥")
    return false
  }
  // A key can be entered before the URL. Bind only after completing the field.
  if (bindKey && !enteredKeyAddress) {
    try {
      enteredKeyAddress = modelEndpoint(url.value)
    }
    catch {
      /* incomplete URL */
    }
  }
  return true
}
function hasUnsavedConnection() {
  if (!state.profile)
    return false
  const { name, url, key } = connectionForm.elements
  return !!(
    key.value
    || modelInput.value
    || name.value !== (savedConnection?.name || "")
    || url.value !== (savedConnection?.url || "")
    || JSON.stringify(connectionModels) !== JSON.stringify(savedConnection?.models || [])
  )
}
connectionForm.addEventListener("input", (e) => {
  cancelConnectionTest()
  const message = $(`[data-error-for="${e.target.name}"]`)
  if (message) {
    message.textContent = ""
    e.target.removeAttribute("aria-invalid")
  }
  if (e.target.name === "url" || e.target.name === "key")
    updateConnectionKeyHint(e.target.name === "key")
})
connectionForm.elements.url.addEventListener("change", () => updateConnectionKeyHint(true))
function renderConnectionModels() {
  modelInput.placeholder = connectionModels.length ? "" : modelPlaceholder
  $("#api-model-tags").innerHTML = connectionModels
    .map(
      (name, index) =>
        `<span class="model-tag"><span>${esc(name)}</span><button type="button" data-remove-model="${index}" aria-label="移除 ${esc(name)}"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m3 3 6 6m0-6-6 6"/></svg></button></span>`,
    )
    .join("")
}
$("#api-model-tags").onclick = (event) => {
  const button = event.target.closest("[data-remove-model]")
  if (!button)
    return
  cancelConnectionTest()
  connectionModels.splice(Number(button.dataset.removeModel), 1)
  renderConnectionModels()
  showFormErrors()
  modelInput.focus({ preventScroll: true })
}
function addConnectionModel() {
  const model = modelInput.value.trim()
  if (!model)
    return true
  if (
    model.length > 150
    || /[\s,，;；]/.test(model)
    || (connectionModels.length >= 24 && !connectionModels.includes(model))
  ) {
    showFormErrors({ model: "每个标签填写一个模型 ID，最多 24 个" })
    modelInput.focus()
    return false
  }
  if (!connectionModels.includes(model)) {
    connectionModels.push(model)
    renderConnectionModels()
  }
  modelInput.value = ""
  showFormErrors()
  return true
}
modelInput.onkeydown = (event) => {
  if (event.key !== "Enter" || event.isComposing)
    return
  event.preventDefault()
  addConnectionModel()
}
function readConnectionForm() {
  if (connectionWrite || !state.profile)
    return
  if (!updateConnectionKeyHint(true) || !addConnectionModel())
    return
  const values = Object.fromEntries(new FormData(connectionForm))
  delete values.model
  values.models = [...connectionModels]
  values.owner = state.profile?.id
  const errors = window.pojingForms.validateConnection(values)
  const invalid = Object.keys(errors)[0]
  showFormErrors(errors)
  if (invalid) {
    connectionForm.elements[invalid].focus()
    return
  }
  return values
}
async function writeConnection(action, values) {
  const owner = state.profile?.id
  if (!owner || connectionWrite || values.owner !== owner)
    return false
  cancelConnectionTest()
  const operation = {}
  connectionWrite = operation
  $("#api-account-controls").disabled = true
  window.syncSelects?.()
  try {
    const data = await api(`/ai/${action}`, values)
    if (connectionWrite !== operation || state.profile?.id !== owner)
      return false
    state.ai = data
    showConnections(data)
    return true
  }
  catch (error) {
    if (connectionWrite !== operation || state.profile?.id !== owner)
      return false
    if (action === "select")
      $("#ai-connections").value = savedConnection?.id || ""
    error.desktopCode = "connection"
    throw error
  }
  finally {
    if (connectionWrite === operation) {
      connectionWrite = null
      $("#api-account-controls").disabled = !state.profile
      window.syncSelects?.()
    }
  }
}
connectionForm.onsubmit = task(async (e) => {
  e.preventDefault()
  const values = readConnectionForm()
  if (values && (await writeConnection("config", values)))
    toast("连接已保存")
})
$("#ai-test").onclick = task(async () => {
  const values = readConnectionForm()
  if (!values || connectionTest)
    return
  const operation = new AbortController()
  connectionTest = operation
  try {
    const result = await api("/ai/test", values, { signal: operation.signal })
    if (connectionTest !== operation || state.profile?.id !== values.owner)
      return
    if (result.connected) {
      toast(`全部 ${result.models.length} 个模型连接成功`)
      return
    }
    const failures = result.models.filter(model => !model.connected)
    const summary
      = failures.length === result.models.length
        ? "连接测试失败，所有模型均未通过"
        : "部分模型连接失败"
    toast(
      `${summary}：${failures.map(model => `${model.model}（${model.error}）`).join("、")}`,
      "connection",
    )
  }
  catch (error) {
    if (connectionTest === operation && state.profile?.id === values.owner) {
      error.desktopCode = "connection"
      throw error
    }
  }
  finally {
    if (connectionTest === operation)
      connectionTest = null
  }
})

const runtimeInfo = window.pojingDesktop?.runtimeInfo
if (runtimeInfo?.version)
  $("#about-version").textContent = runtimeInfo.version
if (runtimeInfo?.development) {
  document.title = runtimeInfo.windowTitle
  $("#window-name").textContent = runtimeInfo.windowTitle
  $("#startup-setting-label").textContent = "开发版开机自启动"
  $("#about-preview").textContent = "开发版"
}
$("#about-preview").hidden = !runtimeInfo?.development && runtimeInfo?.preview !== true

let connectionData = { connections: [] }
const connectionReadError = "本机 API 设置无法读取，已保留原文件。请检查文件占用后重启破镜。"
function missingConnection() {
  toast(connectionData.readOnly ? connectionReadError : "请先配置 API 连接")
}
function editConnection(connection) {
  cancelConnectionTest()
  savedConnection = connection || null
  connectionForm.reset()
  for (const name of ["id", "name", "url"])
    connectionForm.elements[name].value = connection?.[name] || ""
  updateConnectionKeyHint()
  connectionModels = [
    ...(connection?.models || []),
  ]
  renderConnectionModels()
  showFormErrors()
  const slot = $("#ai-delete-slot")
  slot.inert = !connection
  slot.classList.toggle("is-visible", !!connection)
}
function showConnections(data) {
  const groups = connectionGroups(data)
  connectionData = { ...data, groups }
  syncChatModels()
  renderCoursePolicies()
  renderClassroomAI()
  connectionSignature = JSON.stringify([state.profile?.id, data])
  $("#api-account-controls").disabled = !state.profile || !!connectionWrite || !!data.readOnly
  const hint = $("#api-account-hint")
  hint.textContent = data.readOnly ? connectionReadError : "登录后可添加连接"
  hint.classList.toggle("hidden", !!state.profile && !data.readOnly)
  aiReady = !!data.configured
  if (state.lesson) {
    renderProblems()
    queueAI()
  }
  const active = groups.find(c => c.id === (data.activeGroupId || data.activeId))
  const picker = $("#ai-connections")
  picker.disabled = !groups.length
  picker.innerHTML = groups
    .map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`)
    .join("")
  picker.value = active?.id || ""
  editConnection(active)
  window.syncSelects?.()
}
async function confirmConnectionDiscard() {
  const session = chatSession
  const editing = savedConnection
  return await confirmDiscard("#connection-draft")
    && session === chatSession && editing === savedConnection && !connectionWrite && !!state.profile
}
$("#ai-connections").onchange = task(async ({ target }) => {
  const id = target.value
  if (!id || connectionWrite || !state.profile || id === savedConnection?.id)
    return
  if (hasUnsavedConnection()) {
    target.value = savedConnection?.id || ""
    window.syncSelects?.()
    if (!(await confirmConnectionDiscard()))
      return
  }
  await writeConnection("select", { owner: state.profile.id, id })
})
$("#ai-new").onclick = async () => {
  if (connectionWrite || !state.profile)
    return
  if (hasUnsavedConnection() && !(await confirmConnectionDiscard()))
    return
  $("#ai-connections").value = ""
  editConnection()
  window.syncSelects?.()
  connectionForm.elements.name.focus()
}

$$("[data-window]").forEach(
  b => (b.onclick = () => window.pojingDesktop?.control(b.dataset.window)),
)
async function initDesktop() {
  if (!window.pojingDesktop) {
    $("#startup-setting").disabled = true
    $("#autologin-setting").disabled = true
    return
  }
  const p = await window.pojingDesktop.preferences()
  const folder = $("#slide-folder-path")
  const showFolder = async (choose) => {
    folder.textContent = await window.pojingDesktop.slideDownloadFolder(choose)
    folder.title = folder.textContent
  }
  try {
    await showFolder(false)
  }
  catch {
    folder.textContent = "暂时无法读取课件保存位置"
    globalThis.pojingDesktop?.reportError?.("settings", "once")
  }
  $("#slide-folder-setting").classList.remove("hidden")
  let choosingFolder = false
  $("#slide-folder-choose").onclick = async () => {
    if (choosingFolder)
      return
    choosingFolder = true
    try {
      await showFolder(true)
    }
    catch {
      toast("课件保存位置未更改，请检查目录和写入权限。", "settings")
    }
    finally {
      choosingFolder = false
    }
  }
  systemDark = p.systemDark
  window.pojingDesktop.onSystemTheme((dark) => {
    systemDark = dark
    if (settings.appearance === "system")
      applyAppearance()
  })
  applyAppearance()
  const startup = $("#startup-setting")
  const autoLogin = $("#autologin-setting")
  const closeAction = $("#close-action")
  startup.disabled = !p.canSetStartup
  startup.checked = p.canSetStartup && p.startup
  if (startup.disabled)
    startup.closest(".setting-row").classList.add("hidden")
  autoLogin.checked = p.autoLogin
  closeAction.value = p.closeAction || "minimize"
  window.syncSelects?.()
  for (const [control, name, property] of [
    [startup, "startup", "checked"],
    [autoLogin, "autoLogin", "checked"],
    [closeAction, "closeAction", "value"],
  ]) {
    let saved = control[property]
    control.onchange = async () => {
      if (control.disabled)
        return
      const next = control[property]
      control.disabled = true
      window.syncSelects?.()
      try {
        await window.pojingDesktop.savePreferences({ [name]: next })
        saved = next
      }
      catch {
        // The first-close dialog and Windows can also change these choices.
        const actual = await window.pojingDesktop.preferences().catch(() => null)
        saved = actual?.[name] ?? saved
        if (control === startup)
          toast("无法修改开机启动，请检查系统启动项。", "startup")
        else
          toast("设置未保存，请检查磁盘空间和写入权限。", "settings")
      }
      finally {
        control[property] = saved
        control.disabled = false
        window.syncSelects?.()
      }
    }
  }
  return p
}
let updateCanPrompt = false

$("#login-dialog").addEventListener("cancel", (e) => {
  e.preventDefault()
  animateDialogClose()
})
$("#login-dialog form[method=\"dialog\"]").onsubmit = (e) => {
  e.preventDefault()
  animateDialogClose()
}

for (const id of ["#login-dialog", "#profile-dialog", "#api-help-dialog"])
  window.pojingMotion.attachOutsideDismiss($(id), () => dismissAnimated(id))
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches
const dialogTransitions = window.pojingMotion.createDialogLifecycle({
  reducedMotion,
  beforeModal: () => window.pojingDesktop?.hideCourse(),
  afterClose: () => {
    if (
      !document.querySelector("dialog:modal")
      && !$("#official-page").classList.contains("hidden")
      && !expandDockedPaper()
    ) {
      window.pojingDesktop?.showCourse()
    }
  },
})
function showAnimated(id, options) {
  return dialogTransitions.show($(id), options)
}
function dismissAnimated(id, after) {
  return dialogTransitions.dismiss($(id), after)
}
$("#api-help").onclick = () => showAnimated("#api-help-dialog")
$("#api-help-close").onclick = () => dismissAnimated("#api-help-dialog")
$("#api-help-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  dismissAnimated("#api-help-dialog")
})
const closeForm = $("#close-form")
window.pojingDesktop?.onCloseRequested(() => {
  if ($("#close-dialog").open)
    return
  closeForm.elements.closeBehavior.value = $("#close-action").value || "minimize"
  showAnimated("#close-dialog")
})
const cancelClose = () => dismissAnimated("#close-dialog")
$("#close-cancel").onclick = cancelClose
$("#close-dismiss").onclick = cancelClose
closeForm.onsubmit = task(async (event) => {
  event.preventDefault()
  const action = closeForm.elements.closeBehavior.value
  if (!action)
    return
  try {
    await window.pojingDesktop?.confirmClose(action)
    $("#close-action").value = action
    window.syncSelects?.()
    await dismissAnimated("#close-dialog")
  }
  catch {
    toast("关闭方式未保存，请检查磁盘空间和写入权限后重试。", "settings")
  }
})
$("#close-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  cancelClose()
})
function displaySchoolName(value = "") {
  return String(value ?? "")
    .replaceAll("(", "（")
    .replaceAll(")", "）")
}
function renderAccountDetails(p) {
  $("#profile-details").innerHTML
    = `<dl><dt>姓名</dt><dd>${esc(p.name)}</dd><dt>学校</dt><dd>${esc(displaySchoolName(p.school))}</dd><dt>雨课堂账号 ID</dt><dd>${esc(p.userId ?? p.id)}</dd><dt>节点</dt><dd>${esc(new URL(state.rainOrigin || "https://changjiang.yuketang.cn").hostname)}</dd></dl>`
}
$("#account").onclick = () => {
  if (!state.profile) {
    showLogin()
    return
  }
  renderAccountDetails(state.profile)
  showAnimated("#profile-dialog")
  refreshProfileOnReturn()
}
$("#profile-close").onclick = () => dismissAnimated("#profile-dialog")
$("#profile-dialog").addEventListener("cancel", (e) => {
  e.preventDefault()
  dismissAnimated("#profile-dialog")
})

let sessionPrompted = false
async function expiredSession() {
  if (sessionPrompted)
    return
  sessionPrompted = true
  render(await api("/state"))
  if (!state.profile)
    toast("登录已过期，请重新登录", "session")
  else sessionPrompted = false
}

const terms = window.pojingNotice
const consentKey = "pojing-notice-accepted"
const consentVersion = `${terms.version}:${terms.licenseVersion}`
const noticeDialog = $("#notice-dialog")
const noticeAccept = $("#notice-accept")
const noticeExit = $("#notice-exit")
const noticeLicense = $("#notice-license-copy")
const noticeRetry = $("#notice-retry")
const noticeError = $("#notice-error")
let licenseReady = false
let readingLicense = false
let acceptingNotice = false
function renderLicense(node, text) {
  // Let a long project address wrap at a path boundary without changing the copied text.
  const path = text.match(/https:\/\/\S+\/(?=[^/\s]+(?:\s|$))/)
  if (!path) {
    node.textContent = text
    return
  }
  const split = path.index + path[0].length
  node.replaceChildren(text.slice(0, split), document.createElement("wbr"), text.slice(split))
}
async function loadLicense() {
  if (readingLicense || licenseReady)
    return
  readingLicense = true
  const copy = $("#license-copy")
  noticeRetry.hidden = true
  noticeLicense.setAttribute("aria-busy", "true")
  noticeLicense.textContent = "正在读取软件许可协议…"
  try {
    const response = await fetch("/license.txt", {
      mode: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok)
      throw new Error("许可协议读取失败")
    const text = await response.text()
    if (
      text.split("\n", 1)[0].trim() !== `破镜非商业软件许可协议 ${terms.licenseVersion}`
      || !text.trimEnd().endsWith("本协议不限制法律规定不得排除的权利或责任。")
    ) {
      throw new Error("许可协议内容与当前版本不符")
    }
    renderLicense(copy, text)
    renderLicense(noticeLicense, text)
    licenseReady = true
    noticeAccept.disabled = false
  }
  catch {
    globalThis.pojingDesktop?.reportError?.("notice", "once")
    copy.textContent = noticeLicense.textContent
      = "未能读取完整的软件许可协议，请重新读取或检查安装文件。"
    noticeRetry.hidden = false
  }
  finally {
    readingLicense = false
    noticeLicense.setAttribute("aria-busy", "false")
    copy.closest("details").hidden = false
  }
}
noticeRetry.onclick = async () => {
  await loadLicense()
  if (noticeDialog.open)
    (licenseReady ? noticeLicense : noticeRetry).focus({ preventScroll: true })
}
const noticeHtml = terms.html
$$(".notice-copy").forEach((node) => {
  node.innerHTML = noticeHtml
  node.querySelectorAll("[data-terms]").forEach(
    link =>
      (link.onclick = (event) => {
        if (window.pojingDesktop?.openTerms) {
          event.preventDefault()
          window.pojingDesktop.openTerms(link.dataset.terms).catch(error => toast(error.message))
        }
      }),
  )
})
const licenseLoaded = loadLicense()
async function onboard(preferences) {
  let accepted = preferences?.noticeAccepted === true
  if (!window.pojingDesktop) {
    try {
      accepted = localStorage.getItem(consentKey) === consentVersion
    }
    catch {
      accepted = false
    }
  }
  if (!accepted) {
    showAnimated("#notice-dialog")
    await licenseLoaded
    return licenseReady
  }
  await start()
  return true
}
$("#notice-dialog").addEventListener("cancel", e => e.preventDefault())
noticeDialog.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")
    event.preventDefault()
})
noticeExit.onclick = () =>
  window.pojingDesktop
    ? window.pojingDesktop.control("quit")
    : window.close()
noticeAccept.onclick = async () => {
  if (!noticeDialog.open || !licenseReady || acceptingNotice)
    return
  acceptingNotice = true
  noticeAccept.disabled = noticeExit.disabled = true
  noticeError.hidden = true
  try {
    if (window.pojingDesktop) {
      const result = await window.pojingDesktop.acceptNotice(terms.version, terms.licenseVersion)
      if (result?.accepted !== true)
        throw new Error("协议确认未生效")
    }
    else {
      localStorage.setItem(consentKey, consentVersion)
    }
  }
  catch {
    globalThis.pojingDesktop?.reportError?.("settings", "once")
    noticeError.textContent = "无法保存同意记录，请检查本机存储权限后重试。"
    noticeError.hidden = false
    acceptingNotice = false
    noticeAccept.disabled = noticeExit.disabled = false
    return
  }
  await dismissAnimated("#notice-dialog")
  try {
    await start()
    if (!state.profile && !state.sessionRestore?.pending)
      showLogin()
  }
  catch (error) {
    toast(`启动失败：${error.message}`, "application")
  }
}
window.pojingApplicationReady = initDesktop()
  .catch(() => {
    toast("暂时无法读取本机偏好设置", "settings")
    return { noticeAccepted: false }
  })
  .then(onboard)
  .catch((e) => {
    toast(`启动失败：${e.message}`, "application")
    return false
  })
let courseCache = []
let courseRequest = null
let courseStatus = "loading"
let lastCoursesRead = 0
let courseRetries = 0
let courseRetryTimer
let courseRetryAt = 0
function resetCourseLoading() {
  clearTimeout(courseRetryTimer)
  delayedCheckins.reset()
  courseCache = []
  courseRequest = null
  liveRequest = null
  courseStatus = "loading"
  lastCoursesRead = 0
  courseRetries = 0
  courseRetryAt = 0
}
function syncAccountCourses() {
  const owner = state.profile?.id
  setRefreshBusy($("#courses-refresh"), false)
  setRefreshBusy($("#homework-refresh"), false)
  $("#lesson-count").textContent = owner ? "" : "0"
  setRefreshBusy($("#refresh"), false)
  $("#refresh").disabled = !owner
  const lessons = $("#lessons")
  delete lessons.dataset.signature
  lessons.innerHTML = `<div class="empty">${owner
    ? loadingMarkup()
    : "登录后查看课堂"}</div>`
  if (!owner)
    return
  queueMicrotask(() => {
    if (state.profile?.id !== owner)
      return
    void loadAllCourses({ quiet: true })
    refresh().catch(() => {
      if (state.profile?.id === owner && !activeLessons.length)
        $("#lessons").innerHTML = "<div class=\"empty\">课堂加载失败</div>"
    })
    void loadHomework({ quiet: true })
  })
}
let homeworkEpoch = 0
let homeworkCache = []
const homeworkReadOnlyMessage = "本机作业记录读取失败，已暂停作答和交卷。请在官方页面处理，或检查文件占用后重启破镜。"
let homeworkScan = null
let homeworkHistory = []
let homeworkHistoryScan = null
let historyRequest = null
let homeworkMode = "pending"
let homeworkLoading = false
let homeworkRefreshPending = false
let lastHomeworkRead = 0
let planItem = null
let planRevision = 0
let planHistorical = false
let planBusy = false
let planCancelling = false
let homeworkJobs = []
let homeworkPreview = null
let homeworkPreviewRequest = null
const homeworkAnswers = new Map()
let homeworkHistoryPage = 1
let homeworkHistoryPageSize = 3
const paperView = window.pojingHomeworkPaper.create({
  $,
  esc,
  html: homeworkPreviewHtml,
  explanation: answersMarkup,
  reducedMotion,
  revealSlideNumber,
  onReadonly(locked) {
    if (locked)
      toast("平台已保存本题，未覆盖原答案")
    else if (planItem && canTakeOver(planItem, homeworkJobFor(planItem)))
      toast("请先接管答题")
    else if (planItem?.type === 6 && !planItem.completed)
      toast("此练习需在雨课堂填写并提交")
  },
})
function historyPageSize(box) {
  return 3 * (Number(getComputedStyle(box).getPropertyValue("--history-columns")) || 1)
}
function homeworkDate(value) {
  return new Date(value)
    .toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replaceAll("/", "-")
}

const activeHomeworkStates = new Set([
  "checking",
  "starting",
  "active",
  "queued",
  "preparing",
  "answering",
  "saving",
  "waiting",
  "submitting",
])
const cancellableHomeworkStates = new Set([
  "checking",
  "starting",
  "active",
  "queued",
  "preparing",
  "answering",
  "saving",
  "waiting",
])
const homeworkProgressStates = new Set([
  "checking",
  "starting",
  "queued",
  "preparing",
  "answering",
  "saving",
  "submitting",
])
let homeworkOpening = null
let planRequestAt = 0
let planRequestError = ""
const { examNumber, homeworkKey, sameHomework, jobPriority } = window.pojingHomeworkPaper
function homeworkJobFor(item, candidates = homeworkJobs) {
  let selected
  for (const job of candidates) {
    if (sameHomework(item, job) && (!selected || jobPriority(job) > jobPriority(selected)))
      selected = job
  }
  return selected
}
function homeworkCompleted(item, job, preview) {
  return !!item.completed || [item.status, job?.status, preview?.status].includes("submitted")
}
function homeworkDetailsButton(item) {
  return `<button class="secondary" type="button" data-homework-plan="${esc(item.id)}">作业详情</button>`
}
function canTakeOver(item, job, previewStatus) {
  if (
    state.homeworkReadOnly
    || item.completed
    || homeworkEnded(item, job)
    || item.canOpen === false
    || homeworkNotOpen(item)
    || item.status === "submitted"
    || previewStatus === "submitted"
    || job?.status === "submitted"
    || job?.submissionIssue === "uncertain"
    || job?.reviewPending
    || homeworkProgressStates.has(job?.status)
    || job?.status === "waiting"
    || ![5, 6, 9].includes(item.type)
  ) {
    return false
  }
  if (officialExerciseAction(item, job))
    return false
  if (job?.status === "external" || job?.canResume)
    return true
  return !job?.appStarted && [item.status, previewStatus].includes("in-progress")
}
function officialExerciseAction(item, job) {
  if (
    item.completed
    || item.status === "submitted"
    || job?.status === "submitted"
    || homeworkEnded(item, job)
    || homeworkNotOpen(item)
  ) {
    return null
  }
  if (job?.status === "external" && job.officialHandoff && item.officialAction === "start")
    return null
  const action = job?.officialAction || (!job?.appStarted && item.officialAction)
  return action && state.homeworkReadOnly
    ? "only"
    : action
}
function manageAfterStart(item, job) {
  return item.type === 6 || !!job?.officialHandoff
}
function officialHomeworkButton(item, job) {
  if (item.canOpen === false || homeworkNotOpen(item))
    return ""
  const busy
    = homeworkProgressStates.has(job?.status) || job?.status === "waiting" || job?.reviewPending
  return `<button class="secondary" type="button" data-homework-official="${esc(item.id)}"${
    busy ? " disabled title=\"处理结束或停止后可打开官方页面\"" : ""
  }>官方页面</button>`
}
function homeworkListActions(item, job) {
  const resume = canTakeOver(item, job)
    ? `<button class="primary" type="button" data-homework-adopt="${esc(item.id)}">${
      manageAfterStart(item, job)
        ? "托管答题"
        : "接管答题"
    }</button>`
    : ""
  return resume + officialHomeworkButton(item, job) + homeworkDetailsButton(item)
}
function homeworkStage(job) {
  if (job?.reviewPending)
    return { status: "preparing", message: "正在从雨课堂读取题目", ...job.reviewProgress }
  if (homeworkProgressStates.has(job?.status)) {
    const { status, message, progress, stageStartedAt, updatedAt } = job
    return {
      status,
      message,
      progress,
      stageStartedAt,
      updatedAt,
    }
  }
  return null
}
function homeworkStageTime(since) {
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000))
  return seconds >= 60
    ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
    : `${seconds} 秒`
}
function homeworkCardState(item, job) {
  if (homeworkCompleted(item, job))
    return ["success", "成功"]
  if (homeworkEnded(item, job))
    return ["not-started", "已截止"]
  if (job?.submissionIssue === "uncertain")
    return ["answering", "待核对"]
  if (job?.submissionIssue === "preflight")
    return ["error", "未交卷"]
  const gate = officialExerciseAction(item, job)
  if (gate)
    return ["error", "失败"]
  if (
    job?.status === "error"
    || job?.reviewError
    || job?.submissionIssue === "storage"
    || (job?.status === "platform" && (job.submissionIssue || job.startUnconfirmed))
  ) {
    return ["error", "失败"]
  }
  if (
    (job?.status === "saved" && job.savedVerified && job.submissionIssue !== "deadline")
    || homeworkReferenceReady(item, job)
  ) {
    return ["success", "成功"]
  }
  if (
    item.status === "in-progress"
    || job?.appStarted
    || ["waiting", "external", "active"].includes(job?.status)
  ) {
    return ["answering", "作答中"]
  }
  return homeworkNotOpen(item)
    ? ["not-started", "未开始"]
    : ["published", "进行中"]
}
function homeworkReferenceReady(item, job) {
  return job?.status === "ready" && job.hasAnswers && (job.referenceOnly || item.type === 6)
}
function homeworkQuestionCount(item, job) {
  return [item.questionCount, job?.total].find(count => Number.isInteger(count) && count >= 0)
}
function homeworkNotOpen(item) {
  return item.locked || (Number.isFinite(item.publishedAt) && item.publishedAt > Date.now())
}
function homeworkDeadline(item, job) {
  // Both dates and the personal timer are already in milliseconds.
  const times = [item.deadline, job?.deadline, job?.end].filter(
    value => Number.isFinite(value) && value > 0 && value <= 8.64e15,
  )
  return times.length
    ? Math.min(...times)
    : null
}
function homeworkEnded(item, job) {
  const end = homeworkDeadline(item, job)
  return !!item.expired || item.status === "expired" || (end !== null && end <= Date.now())
}
function homeworkSubmitDue(job) {
  return job?.status === "waiting" && Number.isFinite(job.submitAt) && job.submitAt <= Date.now()
}
function homeworkSaveSynced(job, preview) {
  return (
    typeof job?.paperRevision === "string"
    && !!job.paperRevision.trim()
    && !preview?.failed
    && !preview?.loading
    && job.paperRevision === preview?.paperRevision
  )
}
function homeworkCountdown(until) {
  const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000))
  if (seconds >= 86400)
    return `${Math.floor(seconds / 86400)} 天 ${Math.floor(seconds / 3600) % 24} 小时`
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds / 60) % 60} 分`
  return seconds >= 60
    ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
    : `${seconds} 秒`
}
function homeworkTimeMarkup(item, job, details = false) {
  const end = homeworkDeadline(item, job)
  if (!end)
    return ""
  const running
    = !item.completed
      && item.status !== "submitted"
      && job?.status !== "submitted"
      && !homeworkEnded(item, job)
  const remaining = running && (details || job?.appStarted || item.status === "in-progress")
  return (
    `<time class="homework-due" datetime="${new Date(end).toISOString()}"${
      running
        ? ` data-homework-deadline="${end}"`
        : ""
    }>`
    + `截止 ${homeworkDate(end)}${
      remaining
        ? ` · 剩余 <span data-homework-countdown="${end}">${homeworkCountdown(end)}</span>`
        : ""
    }</time>`
  )
}
function homeworkWaitingMarkup(item, job) {
  if (homeworkEnded(item, job))
    return "已截止，请核对交卷状态"
  if (homeworkSubmitDue(job))
    return "定时交卷时间已到，正在核对状态"
  if (!Number.isFinite(job.submitAt))
    return "等待提交中"
  const end = homeworkDeadline(item, job)
  if (end && job.submitAt >= end)
    return "定时交卷不早于截止时间，请及时手动交卷"
  return `等待提交中 <span data-homework-countdown="${job.submitAt}">${homeworkCountdown(job.submitAt)}</span>`
}
function homeworkStageMarkup(item, job) {
  if (homeworkCompleted(item, job) && !job?.reviewPending && !job?.reviewError) {
    const text = item.statusLabel === "待批阅"
      ? "已交卷，待批阅"
      : "已交卷"
    return `<span class="homework-current-stage">${text}</span>`
  }
  const gate = officialExerciseAction(item, job)
  if (gate) {
    return `<span class="homework-current-stage">${
      gate === "start"
        ? job?.startUnconfirmed
          ? "请到官方页面核对是否已开始"
          : "请在官方页面手动开始，再返回托管答题"
        : "请在官方页面继续作答"
    }</span>`
  }
  if (job?.status === "waiting" && !item.completed && item.status !== "submitted")
    return `<span class="homework-current-stage">${homeworkWaitingMarkup(item, job)}</span>`
  if (
    job?.status === "error"
    && !item.completed
    && item.status !== "submitted"
    && !homeworkEnded(item, job)
  ) {
    const due = job.retryAt || job.modelRetryAt
    if (Number.isFinite(due) && due > Date.now()) {
      const end = homeworkDeadline(item, job)
      const detail = esc(job.message || "处理失败")
      const reason = job.modelRetryAt
        ? "模型暂不可用"
        : job.startUnconfirmed
          ? "开卷待核对"
          : job.failureStage === "save"
            ? "保存失败"
            : job.failureStage === "start"
              ? "开始失败"
              : "生成失败"
      const note
        = end && due + (job.modelRetryAt ? 10000 : 0) >= end
          ? "请及时手动作答"
          : `<span data-homework-countdown="${due}">${homeworkCountdown(due)}</span>后${job.retryAt ? "自动重试" : "可重试"}`
      return `<span class="homework-current-stage" title="${detail}">${reason}，${note}</span>`
    }
  }
  if (
    homeworkEnded(item, job)
    && !item.completed
    && item.status !== "submitted"
    && !job?.reviewPending
    && ![
      "submitted",
      "submitting",
      "error",
      "platform",
      "cancelled",
    ].includes(job?.status)
  ) {
    return `<span class="homework-current-stage">${job?.savedVerified ? "答案已保存，请核对交卷状态" : "已截止"}</span>`
  }
  const activity = {
    deploy: "部署听力模型中",
    transcribe: "听力转写中",
    generate: "模型生成答案中",
  }
  const stage = {
    checking: "检查作业中",
    starting: "开始答题中",
    queued: "等待处理",
    preparing: "读取题目中",
    answering: "模型生成答案中",
    saving: job?.message || "保存核对中",
    submitting: job?.message || "提交中",
  }
  const working = job?.reviewPending
    ? "生成解析中"
    : homeworkProgressStates.has(job?.status)
      ? activity[job.activityStage] || stage[job.status]
      : ""
  if (working)
    return `<span class="homework-current-stage ai-breathing">${esc(working)}…</span>`
  const text = job?.startUnconfirmed
    ? "开卷待核对"
    : job?.submissionIssue === "uncertain"
      ? "交卷待核对"
      : job?.status === "error"
        || job?.reviewError
        || (job?.status === "platform" && job.submissionIssue)
        ? job.reviewError || job.message
        : job?.status === "saved" && job.submissionIssue
          ? job.message || "已保存，请手动交卷"
          : job?.status === "saved" && job.savedVerified
            ? "仅保存，已核对"
            : job?.status === "external"
              ? job.startRequestSent
                ? "等待接管"
                : "其他端作答"
              : job?.status === "cancelled"
                ? job.savedVerified
                  ? "定时交卷已取消，已保存答案保留"
                  : "已取消"
                : job?.interactive && job.hasAnswers
                  ? "答案已生成"
                  : job?.interactive && job.appStarted
                    ? "手动作答中"
                    : homeworkReferenceReady(item, job)
                      ? "参考答案已生成"
                      : homeworkNotOpen(item)
                        ? "尚未开放"
                        : item.status === "in-progress"
                          ? "手动作答中"
                          : ""
  return text
    ? `<span class="homework-current-stage" title="${esc(text)}">${esc(text)}</span>`
    : ""
}
function homeworkCardTitle(item, job) {
  const [tone, label] = homeworkCardState(item, job)
  return (
    `<div class="homework-card-heading"><h3 title="${esc(item.title)}">${esc(item.title)}</h3>`
    + `<span class="homework-phase" data-tone="${tone}">${label}</span></div>`
  )
}
function homeworkCardMeta(item, job) {
  return `<div class="homework-card-meta"><span>${esc(item.courseName)}</span>${homeworkTimeMarkup(item, job)}</div>`
}
function pendingHomeworkMarkup(item, job) {
  const total = homeworkQuestionCount(item, job)
  const count
    = total === undefined
      ? ""
      : `<span class="homework-question-count">${total} 题</span>`
  return `<article class="homework-item" data-homework-id="${esc(item.id)}"><div class="homework-item-copy">${homeworkCardTitle(item, job)}${homeworkCardMeta(
    item,
    job,
  )}</div><div class="homework-run-line">${count}${homeworkStageMarkup(item, job)}</div><div class="homework-actions">${homeworkListActions(item, job)}</div></article>`
}
function homeworkScanWarning(scan) {
  if (!scan)
    return ""
  if (scan.readFailed)
    return scan.readFailed
  const stage = {
    course: "课程信息",
    sku: "作业入口",
    todo: "待办列表",
    format: "作业列表格式",
    exam: "课堂试卷",
    chapter: "课程目录",
    schedule: "作答进度",
  }
  const cause = {
    access: "暂时无法访问",
    limit: "请求受限，请稍后再试",
    timeout: "读取超时",
    network: "连接失败",
    server: "服务暂不可用",
  }
  if (scan.issues?.length) {
    const first = scan.issues[0]
    const name = first.courseName || "未命名课程"
    const prefix = `《${name}》${scan.issues.length > 1
      ? `等 ${scan.issues.length} 门课程的`
      : ""}`
    return (
      prefix
      + (stage[first.stage] || "作业")
      + (first.stage === "format"
        ? "异常"
        : cause[first.cause] || "暂时无法读取")
    )
  }
  return scan.failedCourses
    ? `${scan.failedCourses} 门课程暂时无法读取`
    : scan.detailFailures
      ? "部分作业详情暂时无法读取"
      : ""
}
function renderHomework({ animate = false } = {}) {
  const historical = homeworkMode === "history"
  const scan = historical ? homeworkHistoryScan : homeworkScan
  const list = [
    ...(historical ? homeworkHistory : homeworkCache),
  ]
  const box = $("#homework-list")
  box.dataset.view = homeworkMode
  $("#homework-ai-slot").inert = historical
  if (historical && box.getClientRects().length) {
    const size = historyPageSize(box)
    homeworkHistoryPage
      = Math.floor(((homeworkHistoryPage - 1) * homeworkHistoryPageSize) / size) + 1
    homeworkHistoryPageSize = size
  }
  const pageCount = Math.ceil(list.length / homeworkHistoryPageSize)
  const pagination = $("#homework-history-pages")
  let visible = list
  const jobsById = new Map()
  const candidates = new Map()
  for (const job of homeworkJobs) {
    for (const key of new Set([
      job.id,
      homeworkKey(job),
    ])) {
      if (!candidates.has(key))
        candidates.set(key, [])
      candidates.get(key).push(job)
    }
  }
  const shown = new Set()
  for (const item of list) {
    const key = homeworkKey(item)
    const matches = candidates.get(item.id) || []
    const job = homeworkJobFor(item, key === item.id
      ? matches
      : matches.concat(candidates.get(key) || []))
    jobsById.set(item.id, job)
    if (job)
      shown.add(homeworkKey(job))
  }
  if (!historical) {
    for (const job of homeworkJobs) {
      const retryPending
        = job.status === "error" && job.retryAt > Date.now() && !homeworkEnded({}, job)
      if (
        !shown.has(homeworkKey(job))
        && (job.reviewPending
          || activeHomeworkStates.has(job.status)
          || retryPending
          || job.submissionIssue === "uncertain")
      ) {
        const id = jobsById.has(job.id)
          ? homeworkKey(job)
          : job.id
        jobsById.set(id, job)
        shown.add(homeworkKey(job))
        list.push({
          id,
          examId: examNumber(job),
          title: job.title,
          courseName: job.course,
          courseId: job.courseId,
          type: job.activityType,
          deadline: job.end,
          canOpen: false,
        })
      }
    }
  }
  const due = item => homeworkDeadline(item, jobsById.get(item.id))
  list.sort(
    settings.homeworkSort === "deadline"
      ? (a, b) => (due(a) ?? Infinity) - (due(b) ?? Infinity)
      : (a, b) => (b.publishedAt || due(b) || 0) - (a.publishedAt || due(a) || 0),
  )
  pagination.hidden = !historical || pageCount < 2
  if (historical) {
    homeworkHistoryPage = Math.max(1, Math.min(homeworkHistoryPage, pageCount))
    const start = (homeworkHistoryPage - 1) * homeworkHistoryPageSize
    visible = list.slice(start, start + homeworkHistoryPageSize)
    $("#homework-history-page-number").textContent = `第 ${homeworkHistoryPage} / ${pageCount} 页`
    pagination.querySelector("[data-history-step=\"-1\"]").disabled = homeworkHistoryPage === 1
    pagination.querySelector("[data-history-step=\"1\"]").disabled = homeworkHistoryPage >= pageCount
  }
  $("#homework-view-title").textContent = historical ? "历史作业" : "未完成作业"
  $("#homework-sort").value = settings.homeworkSort || "latest"
  $$("[data-homework-view]").forEach(button =>
    button.setAttribute("aria-selected", String(button.dataset.homeworkView === homeworkMode)),
  )
  const scanWarning = homeworkScanWarning(scan)
  const warning = [state.homeworkReadOnly && homeworkReadOnlyMessage, scanWarning].filter(Boolean).join(" ")
  $("#homework-count").textContent = state.profile
    ? warning && !list.length
      ? "—"
      : list.length
    : ""
  if (!state.profile) {
    box.innerHTML
      = "<div class=\"empty\"><p>未登录</p><button class=\"primary\" data-homework-login>登录雨课堂</button></div>"
    box.querySelector("button").onclick = showLogin
    window.syncSelects?.()
    return
  }
  const issue = warning
    ? `<div class="homework-scan-warning" role="status"><span>${esc(
      warning,
    )}</span>${scanWarning ? "<button type=\"button\" class=\"secondary\" data-homework-reload>重新加载</button>" : ""}</div>`
    : ""
  const focused = box.contains(document.activeElement)
    ? document.activeElement.dataset
    : null
  box.innerHTML = visible.length
    ? issue
    + visible
      .map((item) => {
        const job = jobsById.get(item.id)
        if (!historical)
          return pendingHomeworkMarkup(item, job)
        const total = homeworkQuestionCount(item, job)
        const score = Number.isFinite(item.score)
        return `<article class="homework-item" data-homework-id="${esc(item.id)}"><div class="homework-item-copy">${homeworkCardTitle(item, job)}${homeworkCardMeta(item, job)}</div><div class="homework-result">${
          score
            ? `<strong>${esc(item.score)}${
              Number.isFinite(item.totalScore) && item.totalScore > 0
                ? `<span> / ${esc(item.totalScore)}</span>`
                : ""
            }</strong><span>得分</span>`
            : ""
        }${total === undefined
          ? ""
          : `<span>${total} 题</span>`}${
          Number.isFinite(item.unanswered)
            ? `<span>未作答 ${esc(item.unanswered)} 题</span>`
            : ""
        }${item.detailsUnavailable ? "<span>详情暂不可用</span>" : ""}</div>${homeworkStageMarkup(item, job)}<div class="homework-actions">${officialHomeworkButton(item, job)}${homeworkDetailsButton(item)}</div></article>`
      })
      .join("")
    : `<div class="empty">${
      warning
        ? issue
        : scan
          ? (historical ? "暂无历史作业" : "暂无未完成作业")
          : loadingMarkup()
    }</div>`
  if (scanWarning) {
    const retry = box.querySelector("[data-homework-reload]")
    retry.onclick = async () => {
      if (retry.disabled)
        return
      retry.disabled = true
      retry.textContent = "正在加载…"
      try {
        await loadHomework({ force: true })
      }
      finally {
        retry.disabled = false
        retry.textContent = "重新加载"
      }
    }
  }
  box.querySelectorAll("[data-homework-official]").forEach((button) => {
    button.onclick = async () => {
      const item = visible.find(entry => entry.id === button.dataset.homeworkOfficial)
      if (!item || button.disabled || homeworkOpening)
        return
      button.disabled = true
      button.classList.add("is-loading")
      try {
        await openHomework(item, { historical, fromList: true })
      }
      catch (error) {
        toast(error.message, "official")
      }
      finally {
        button.disabled = false
        button.classList.remove("is-loading")
      }
    }
    if (button.dataset.homeworkOfficial === focused?.homeworkOfficial)
      button.focus({ preventScroll: true })
  })
  box.querySelectorAll("[data-homework-adopt]").forEach((button) => {
    button.onclick = () => {
      const item = visible.find(entry => entry.id === button.dataset.homeworkAdopt)
      if (!item || historical || !canTakeOver(item, homeworkJobFor(item)))
        return
      if (
        manageAfterStart(item, homeworkJobFor(item))
        && !homeworkJobFor(item)?.hasAnswers
        && !connectionData.connections?.length
      ) {
        missingConnection()
        return
      }
      showHomeworkDetails(item, { takeover: true })
    }
    if (button.dataset.homeworkAdopt === focused?.homeworkAdopt)
      button.focus({ preventScroll: true })
  })
  box.querySelectorAll("[data-homework-plan]").forEach((button) => {
    button.onclick = () => {
      const item = visible.find(entry => entry.id === button.dataset.homeworkPlan)
      if (item)
        showHomeworkDetails(item, { historical })
    }
    if (button.dataset.homeworkPlan === focused?.homeworkPlan)
      button.focus({ preventScroll: true })
  })
  if (animate && list.length && !reducedMotion()) {
    box.getAnimations().forEach(animation => animation.cancel())
    box.animate(
      [
        { opacity: 0.55, transform: "translateY(5px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 240, easing: "cubic-bezier(.2,.72,.25,1)" },
    )
  }
  window.syncSelects?.()
}
function viewingHomeworkHistory() {
  return homeworkMode === "history" && !$("#homework-page").classList.contains("hidden")
}
// An incomplete refresh must not replace the last usable list or disable
// the next render (including a later update to an unrelated job).
function checkHomeworkRows(rows) {
  if (!Array.isArray(rows) || rows.some(row => typeof row?.id !== "string" || !row.id))
    throw new TypeError("作业列表格式异常，请重试")
}
async function loadHomeworkHistory(force, quiet) {
  const owner = state.profile.id
  if (historyRequest?.owner === owner) {
    if (force && !historyRequest.force)
      historyRequest.refresh = true
    return
  }
  const request = { owner, force }
  historyRequest = request
  setRefreshBusy($("#homework-refresh"), true)

  try {
    const result = await api(`/homework/history${force ? "?refresh=1" : ""}`)
    if (historyRequest !== request || state.profile?.id !== owner)
      return
    checkHomeworkRows(result?.items)
    homeworkHistory = result.items
    homeworkHistoryScan = result
    if (viewingHomeworkHistory())
      renderHomework()
  }
  catch (error) {
    if (historyRequest === request && state.profile?.id === owner) {
      globalThis.pojingDesktop?.reportError?.("homework-history", true)
      homeworkHistoryScan = {
        readFailed: error.code === 429
          ? "请求受限，请稍后再试"
          : "历史作业加载失败，请重试",
      }
      if (viewingHomeworkHistory()) {
        renderHomework()
        if (!quiet)
          toast(error.message)
      }
    }
  }
  finally {
    if (historyRequest === request) {
      historyRequest = null

      if (homeworkMode === "history")
        setRefreshBusy($("#homework-refresh"), false)
      if (request.refresh && state.profile?.id === owner && viewingHomeworkHistory())
        loadHomeworkHistory(true, quiet)
    }
  }
}
async function loadHomework({ force = false, quiet = false, pendingOnly = false } = {}) {
  if (!state.profile) {
    renderHomework()
    return
  }
  if (!pendingOnly && viewingHomeworkHistory())
    return loadHomeworkHistory(force, quiet)
  if (homeworkLoading) {
    if (force && !homeworkLoading.force)
      homeworkRefreshPending = true
    return
  }
  homeworkRefreshPending = false
  const owner = state.profile.id
  const request = { force }
  homeworkLoading = request
  lastHomeworkRead = Date.now()
  if (homeworkMode === "pending")
    setRefreshBusy($("#homework-refresh"), true)
  try {
    const result = await api(`/homework${force ? "?refresh=1" : ""}`)
    if (homeworkLoading !== request || owner !== state.profile?.id)
      return
    checkHomeworkRows(result?.items)
    if (result.existingIds !== undefined && !Array.isArray(result.existingIds))
      throw new TypeError("作业通知数据异常，请重试")
    // A list result has no information about a restricted paper. Only a
    // fresh preview of this same assignment can release that restriction.
    const restrictions = new Map(
      homeworkCache
        .filter(item => item.officialAction)
        .map(item => [item.id, item.officialAction]),
    )
    homeworkCache = result.items
    for (const item of homeworkCache) {
      if (restrictions.has(item.id))
        item.officialAction = restrictions.get(item.id)
    }
    if ($("#homework-plan-dialog").open && !planHistorical && planItem) {
      // Preserve the object held by an in-flight preview while applying new dates and titles.
      const index = homeworkCache.findIndex(entry => sameHomework(entry, planItem))
      if (homeworkCache.some(entry => entry.id === planItem.id && !sameHomework(entry, planItem))) {
        closeHomeworkDetails()
        toast("关联试卷已变化，请重新打开作业核对")
      }
      else if (index >= 0) {
        const finished = homeworkCompleted(planItem, homeworkJobFor(planItem), homeworkPreview)
        homeworkCache[index] = Object.assign(planItem, homeworkCache[index])
        if (finished) {
          planItem.status = "submitted"
        }
        else if (
          !planItem.completed
          && !planItem.expired
          && planItem.status !== "submitted"
          && ["in-progress", "submitted"].includes(homeworkPreview?.status)
        ) {
          planItem.status = homeworkPreview.status
        }
        showHomeworkJob()
      }
    }
    recordHomeworkNotices(result.items, result.existingIds)
    homeworkScan = result
    if (!viewingHomeworkHistory())
      renderHomework()
    loadHomeworkJobs().catch(() => {})
  }
  catch (error) {
    if (homeworkLoading === request && owner === state.profile?.id) {
      globalThis.pojingDesktop?.reportError?.("homework-list", true)
      homeworkScan = {
        readFailed: error.code === 429
          ? "请求受限，请稍后再试"
          : "作业列表加载失败，请重试",
      }
      if (!viewingHomeworkHistory()) {
        renderHomework()
        if (!quiet)
          toast(error.message)
      }
    }
  }
  finally {
    if (homeworkLoading === request) {
      homeworkLoading = false
      if (homeworkMode === "pending")
        setRefreshBusy($("#homework-refresh"), false)
      if (homeworkRefreshPending && state.profile) {
        homeworkRefreshPending = false
        loadHomework({ force: true, quiet: true, pendingOnly: true })
      }
    }
  }
}
async function openHomework(item, { historical = false, fromList = false } = {}) {
  if (!$("#official-page").classList.contains("hidden") && officialHomework?.item.id === item.id) {
    await dismissAnimated("#homework-plan-dialog")
    return
  }
  if (!window.pojingDesktop?.openCourse)
    throw new Error("请从桌面版打开官方页面")
  const owner = state.profile?.id
  const job = homeworkJobFor(item)
  const revision = planRevision
  if (!owner || item.canOpen === false || homeworkNotOpen(item))
    throw new Error("当前作业暂不可查看")
  if (homeworkProgressStates.has(job?.status) || job?.reviewPending || job?.status === "waiting")
    throw new Error("请先等待处理结束或停止处理")
  if (fromList && $("#homework-plan-dialog").open)
    return
  const preview = !fromList && planItem === item
    ? homeworkPreview
    : null
  const manual
    = !historical
      && !item.completed
      && !homeworkEnded(item, job)
      && ![item.status, preview?.status, job?.status].includes("submitted")
      && !job?.appStarted
      && (!job?.startUnconfirmed || !!job.officialAction)
      && job?.submissionIssue !== "uncertain"
  homeworkOpening?.controller.abort()
  const controller = new AbortController()
  const request = { id: item.id, controller }
  const valid = () =>
    homeworkOpening === request
    && owner === state.profile?.id
    && revision === planRevision
    && !$("#homework-page").classList.contains("hidden")
    && historical === (homeworkMode === "history")
  homeworkOpening = request
  showHomeworkJob()
  try {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(50000),
    ])
    const target = manual && !state.homeworkReadOnly
      ? await api("/homework/manual", { id: item.id, owner }, { signal })
      : await api(
          `/homework/target?id=${encodeURIComponent(item.id)}${historical ? "&history=1" : ""}`,
          undefined,
          { signal },
        )
    if (!valid())
      return
    if (!fromList) {
      if (planItem !== item || !(await dismissAnimated("#homework-plan-dialog")) || !valid())
        return
      homeworkPreviewRequest?.abort()
      homeworkPreviewRequest = null
      planRevision++
    }
    officialHomework = {
      item,
      historical,
      owner,
      fromList,
      manual,
      scrollTop: $("main").scrollTop,
      needsStart: manual && officialExerciseAction(item, job) === "start",
    }
    await openOfficial(item.courseId, false, target.activity)
  }
  catch (error) {
    if (homeworkOpening !== request || controller.signal.aborted || state.profile?.id !== owner)
      return
    throw error.name === "TimeoutError"
      ? new Error("定位作业超时，请重试")
      : error
  }
  finally {
    if (homeworkOpening === request) {
      homeworkOpening = null
      showHomeworkJob()
    }
  }
}
function restoreOfficialHomework(visit) {
  if (visit.owner !== state.profile?.id)
    return
  const items = visit.historical ? homeworkHistory : homeworkCache
  const item = items.find(entry => entry.id === visit.item.id) || visit.item
  $("main").scrollTop = visit.scrollTop
  if (!visit.fromList || visit.manual) {
    // A visit is not a receipt. Only refresh the paper; adoption needs a separate click.
    showHomeworkDetails(item, { historical: visit.historical, refresh: true })
  }
  else {
    $$("#homework-list [data-homework-official]")
      .find(button => button.dataset.homeworkOfficial === item.id)
      ?.focus({ preventScroll: true })
  }
}
$$("[data-homework-view]").forEach(
  button =>
    (button.onclick = async () => {
      if (homeworkMode === button.dataset.homeworkView)
        return
      homeworkMode = button.dataset.homeworkView
      acknowledgeHomeworkView()
      setRefreshBusy(
        $("#homework-refresh"),
        homeworkMode === "history"
          ? !!historyRequest
          : !!homeworkLoading,
      )
      renderHomework({ animate: true })
      await loadHomework({ quiet: true })
    }),
)
$("#homework-sort").onchange = async (event) => {
  if (await saveSettings({ homeworkSort: event.target.value }))
    homeworkHistoryPage = 1
  renderHomework()
}
$("#homework-history-pages").onclick = (event) => {
  const button = event.target.closest("[data-history-step]")
  if (!button || button.disabled)
    return
  homeworkHistoryPage += Number(button.dataset.historyStep)
  renderHomework({ animate: true })
  $("#homework-list").scrollIntoView({ block: "start" })
  if (button.disabled)
    $("#homework-history-page-number").focus({ preventScroll: true })
}
$("#homework-refresh").onclick = task(() => loadHomework({ force: true }))
new ResizeObserver(() => {
  const box = $("#homework-list")
  if (
    viewingHomeworkHistory()
    && box.getClientRects().length
    && historyPageSize(box) !== homeworkHistoryPageSize
  ) {
    renderHomework()
  }
}).observe($("#homework-list"))
function closeHomeworkDetails() {
  const dialog = $("#homework-plan-dialog")
  if (!dialog.open)
    return
  if (dialog.classList.contains("closing")) {
    homeworkOpening?.controller.abort()
    homeworkOpening = null
    return
  }
  const id = planItem?.id
  confirmPaper = confirmStart = null
  planBusy = planGenerating = planCancelling = false
  planRequestAt = 0
  const revision = ++planRevision
  homeworkPreviewRequest?.abort()
  homeworkOpening?.controller.abort()
  homeworkOpening = null
  dismissAnimated("#homework-plan-dialog", () => {
    if (revision !== planRevision || document.querySelector("dialog:modal"))
      return
    const active = document.activeElement
    if (active && active !== document.body && !dialog.contains(active)) {
      return
    }
    const planTarget
      = $$("#homework-list [data-homework-plan]").find(
        button => button.dataset.homeworkPlan === id,
      ) || $("#official-homework-explanation")
    planTarget?.focus({ preventScroll: true })
  })
}
$("#homework-plan-close").onclick = closeHomeworkDetails
window.pojingMotion.attachOutsideDismiss($("#homework-plan-dialog"), closeHomeworkDetails)
$("#homework-plan-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  closeHomeworkDetails()
})

function homeworkPreviewHtml(value) {
  const text = String(value ?? "")
  if (!/<\/?[a-z][^>]*>/i.test(text) || !window.DOMPurify)
    return esc(text).replace(/\r?\n/g, "<br>")
  return window.DOMPurify.sanitize(text, {
    ALLOWED_TAGS: [
      "p",
      "div",
      "span",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "sub",
      "sup",
      "ul",
      "ol",
      "li",
      "table",
      "tbody",
      "thead",
      "tr",
      "td",
      "th",
      "pre",
      "code",
      "blockquote",
      "img",
    ],
    ALLOWED_ATTR: [
      "src",
      "alt",
      "title",
      "colspan",
      "rowspan",
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  })
}
async function loadHomeworkPreview(item, revision, { refresh = false } = {}) {
  if (homeworkNotOpen(item) || !state.profile) {
    showHomeworkJob()
    return
  }
  const initialJob = homeworkJobFor(item)
  const afterStart = !!initialJob?.appStarted
  const verified = !!initialJob?.savedVerified
  const owner = state.profile.id
  const controller = new AbortController()
  homeworkPreviewRequest?.abort()
  homeworkPreviewRequest = controller
  homeworkPreview = { ...homeworkPreview, loading: true }
  showHomeworkJob()
  try {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(50000),
    ])
    const preview = await api(
      `/homework/preview?id=${encodeURIComponent(item.id)}${planHistorical ? "&history=1" : ""}${refresh ? "&refresh=1" : ""}`,
      undefined,
      { signal },
    )
    if (
      !controller.signal.aborted
      && revision === planRevision
      && owner === state.profile?.id
      && item === planItem
    ) {
      const latest = homeworkJobFor(item)
      if (latest?.paperRevision && (latest.paperRevision !== initialJob?.paperRevision
        || !!latest.savedVerified !== verified)) {
        return loadHomeworkPreview(item, revision, { refresh })
      }
      if (preview.examId && examNumber(item) && preview.examId !== examNumber(item))
        throw new Error("关联试卷已变化，请刷新作业后重新打开")
      if (homeworkCompleted(item, latest, homeworkPreview)) {
        preview.status = "submitted"
        delete preview.officialAction
      }
      homeworkPreview = { ...preview, afterStart, verified }
      globalThis.pojingDesktop?.reportError?.("homework-read", false, item.id)
      if (Number.isInteger(preview.questionCount) && preview.questionCount > 0)
        item.questionCount = preview.questionCount
      if (!planHistorical) {
        if (preview.officialAction)
          item.officialAction = preview.officialAction
        else delete item.officialAction
        // The cover may resolve a failed start before the next list refresh.
        const currentJob = homeworkJobFor(item)
        const oldGate = currentJob?.officialAction
        if (
          !homeworkCompleted(item, currentJob, preview)
          && currentJob?.status === "external"
          && currentJob.officialHandoff
          && preview.officialAction === "start"
        ) {
          delete item.officialAction
          item.status = "in-progress"
          homeworkPreview = { status: "in-progress", questions: [], afterStart: false }
        }
        if (oldGate && oldGate !== preview.officialAction) {
          await loadHomeworkJobs({ local: true }).catch(() => {})
          if (
            controller.signal.aborted
            || revision !== planRevision
            || owner !== state.profile?.id
            || item !== planItem
          ) {
            return
          }
        }
        if (!oldGate && !currentJob?.officialHandoff) {
          globalThis.pojingDesktop?.reportError?.(
            "homework-start",
            preview.officialAction === "start",
            item.id,
          )
          globalThis.pojingDesktop?.reportError?.(
            "homework-restricted",
            preview.officialAction === "only",
            item.id,
          )
        }
      }
      if (!planHistorical) {
        if (homeworkCompleted(item, homeworkJobFor(item), preview))
          item.status = "submitted"
        else if (preview.status === "in-progress")
          item.status = "in-progress"
      }
      renderHomework()
    }
  }
  catch (error) {
    if (
      !controller.signal.aborted
      && revision === planRevision
      && owner === state.profile?.id
      && item === planItem
    ) {
      globalThis.pojingDesktop?.reportError?.("homework-read", true, item.id)
      homeworkPreview = {
        failed: true,
        message: error.name === "TimeoutError"
          ? "题目预览加载超时"
          : error.message,
      }
    }
  }
  finally {
    if (homeworkPreviewRequest === controller) {
      homeworkPreviewRequest = null
      if (revision === planRevision)
        showHomeworkJob()
    }
  }
}
function showHomeworkDetails(item, { historical = false, takeover = false, refresh = false } = {}) {
  if (homeworkOpening) {
    homeworkOpening.controller.abort()
    homeworkOpening = null
  }
  homeworkPreviewRequest?.abort()
  homeworkPreviewRequest = null
  homeworkPreview = null
  confirmPaper = confirmStart = null
  // A classroom entry and a course entry can point at the same exam.
  // Keep the editor under the job ID that will appear in the save receipt.
  paperView.open(`${state.profile?.id}:${homeworkJobFor(item)?.id || homeworkKey(item)}`)
  planItem = item
  planRevision++
  planHistorical = historical
  planBusy = planGenerating = false
  planCancelling = false
  planRequestAt = 0
  planRequestError = ""
  $("#homework-plan-name").textContent = item.title
  $("#homework-plan-name").title = item.title
  showPaperDialog()
  $("#homework-plan-scroll").scrollTop = 0
  if (takeover) {
    showHomeworkJob()
    runPaperAction("adopt")
  }
  else {
    return loadHomeworkPreview(item, planRevision, { refresh })
  }
}
async function requestHomeworkExplanation() {
  if (!planItem || planBusy || homeworkJobFor(planItem)?.reviewPending)
    return
  const item = planItem
  const revision = planRevision
  const owner = state.profile?.id
  if (!owner)
    return
  planBusy = true
  planRequestAt = Date.now()
  planRequestError = ""
  showHomeworkJob()
  pendingPlanRequests++
  try {
    await api(
      "/homework/explanation",
      { id: item.id, owner, historical: planHistorical },
      {
        signal: AbortSignal.timeout(50000),
      },
    )
    await loadHomeworkJobs()
  }
  catch (error) {
    if (planRevision === revision && owner === state.profile?.id) {
      planRequestError = error.name === "TimeoutError"
        ? "定位作业超时，可重试解析"
        : error.message
      globalThis.pojingDesktop?.reportError?.("homework-review", "once", item.id)
    }
  }
  finally {
    pendingPlanRequests--
    if (planRevision === revision) {
      planBusy = false
      planRequestAt = 0
      showHomeworkJob()
    }
  }
}

function homeworkPrimaryAction(item, job, { historical = false, previewStatus, preview } = {}) {
  if (
    historical
    || homeworkEnded(item, job)
    || item.completed
    || item.canOpen === false
    || homeworkNotOpen(item)
    || [item.status, job?.status, previewStatus].includes("submitted")
    || job?.reviewPending
    || job?.submissionIssue === "uncertain"
    || canTakeOver(item, job, previewStatus)
    || homeworkProgressStates.has(job?.status)
  ) {
    return null
  }
  if (officialExerciseAction(item, job) || preview?.officialAction)
    return { route: "refresh", label: "刷新状态" }
  if (job?.startUnconfirmed) {
    return job.canRetry
      ? { route: "retry", label: "刷新状态" }
      : null
  }
  if (
    job?.status === "error"
    && (job.modelRetryAt > Date.now() || (job.failureStage === "prepare" && job.canRetry === false))
  ) {
    return null
  }
  if (job?.failureStage === "save" && !homeworkSaveSynced(job, preview))
    return null
  if (job?.canRetry && job.failureStage !== "submit") {
    return {
      route: "retry",
      label: job.failureStage === "save"
        ? "重试保存"
        : "重试生成",
    }
  }
  if (
    job?.savedVerified
    || job?.status === "waiting"
    || job?.status === "platform"
    || (job?.appStarted && !job.interactive)
    || (!job?.referenceOnly && job?.status === "ready")
  ) {
    return null
  }
  return { route: "generate", label: "生成答案" }
}
function homeworkManualAction(item, job, { historical = false, previewStatus } = {}) {
  if (homeworkNotOpen(item) || item.canOpen === false)
    return null
  if (
    historical
    || item.completed
    || [item.status, job?.status, previewStatus].includes("submitted")
  ) {
    return "查看原作业"
  }
  if (job?.startUnconfirmed || job?.submissionIssue === "uncertain")
    return "在雨课堂核对"
  if (homeworkEnded(item, job) || homeworkSubmitDue(job))
    return null
  if (job?.appStarted)
    return "查看答题页面"
  return [item.status, previewStatus].includes("in-progress") || job?.status === "external"
    ? "继续手动答题"
    : "开始手动答题"
}
function currentHomeworkActions(preview = homeworkPreview) {
  return { historical: planHistorical, previewStatus: preview?.status, preview }
}
function paperActions(item, job, preview) {
  const options = currentHomeworkActions(preview)
  const completed = homeworkCompleted(item, job, preview)
  const finished = completed || planHistorical
  const unavailable
    = finished
      || state.homeworkReadOnly
      || homeworkNotOpen(item)
      || item.canOpen === false
      || homeworkEnded(item, job)
      || job?.submissionIssue === "uncertain"
      || homeworkSubmitDue(job)
  const gate = !unavailable && (preview?.officialAction || officialExerciseAction(item, job))
  const resume = !unavailable && !gate && canTakeOver(item, job, preview?.status)
  const busy = !!(
    planBusy
    || planCancelling
    || homeworkOpening
    || preview?.loading
    || homeworkProgressStates.has(job?.status)
    || job?.reviewPending
  )
  const direct
    = job?.interactive && job.paperRevision && ["active", "ready", "error"].includes(job.status)
  const verified
    = job?.savedVerified && job?.paperRevision && ["saved", "waiting"].includes(job.status)
  const synced = !preview?.failed && job?.paperRevision === preview?.paperRevision
    && !!job?.savedVerified === !!preview?.verified
  const own = !unavailable && !busy && !resume && !gate && synced && !!preview?.questions?.length
  const editable = !!(own && item.type !== 6 && direct && !job?.savedVerified && !confirmPaper)
  const submit = !!(own && item.type !== 6 && ((direct && job?.appStarted) || verified))
  return {
    completed,
    finished,
    resume,
    busy,
    editable,
    submit,
    unavailable,
    gate,
    manual: homeworkManualAction(item, job, options),
    primary: homeworkPrimaryAction(item, job, options),
  }
}
function updatePaperHeader(item, job) {
  const [tone, label] = homeworkCardState(item, job)
  const name = $("#homework-plan-name")
  if (name.textContent !== item.title)
    name.textContent = name.title = item.title
  const phase = $("#homework-plan-phase")
  if (phase.dataset.tone !== tone || phase.textContent !== label) {
    phase.dataset.tone = tone
    phase.textContent = label
    paperView.enter(phase)
  }
}
function updatePaperButtons(item, job, preview, actions) {
  const { finished, busy, resume, manual, primary, submit, unavailable, gate } = actions
  const generate = $("#homework-plan-generate")
  const send = $("#homework-plan-submit")
  const cancel = $("#homework-plan-cancel")
  const adopt = $("#homework-plan-takeover")
  const official = $("#homework-plan-manual")
  const explain = $("#homework-plan-explanation")
  const placeholder = $("#homework-placeholder")
  const opening = homeworkOpening?.id === item.id
  const confirming = !!confirmPaper
  const retryPending
    = job?.status === "error" && Number.isFinite(job.retryAt) && !homeworkEnded(item, job)
  const canStop
    = !finished
      && (retryPending || (cancellableHomeworkStates.has(job?.status) && job?.status !== "active"))
  const ended = homeworkEnded(item, job)
  const unsynced = job?.failureStage === "save" && job.canRetry && !homeworkSaveSynced(job, preview)
  const showOfficial = !!manual && job?.status !== "waiting" && !confirmStart
  const canBegin
    = !unavailable
      && !gate
      && !resume
      && !busy
      && !job?.appStarted
      && !job?.startUnconfirmed
      && !!manual
      && !preview?.questions?.length
      && !preview?.failed
  const retry = finished && preview?.failed && !preview.loading
  const enabled = canBegin || (retry && !busy)
  placeholder.setAttribute("aria-disabled", String(!enabled))
  placeholder.tabIndex = enabled
    ? 0
    : -1
  placeholder.title = canBegin ? "开始手动答题" : ""
  placeholder.textContent = preview?.loading
    ? "正在读取题目…"
    : finished
      ? "暂无可查看的题目"
      : ended
        ? "已截止"
        : gate === "only"
          ? "请在官方页面继续作答"
          : gate === "start"
            ? "未开始作答"
            : resume || job?.appStarted
              ? "暂不可预览"
              : job?.startUnconfirmed
                ? "未确认是否开卷"
                : confirmStart?.action === "begin"
                  ? "开始手动答题"
                  : "未开始作答"
  if (retry) {
    placeholder.title = "重新读取题目"
    placeholder.textContent = "预览失败，点击重试"
  }
  adopt.hidden = !resume || confirming
  adopt.disabled = busy
  adopt.textContent = manageAfterStart(item, job)
    ? "托管答题"
    : "接管答题"
  adopt.title
    = item.type === 6
      ? "读取已作答内容并生成参考答案，提交仍需在官方页面完成"
      : job?.officialHandoff
        ? "读取已有作答并生成答案，交卷需另行确认"
        : ""
  generate.hidden
    = finished
      || confirming
      || (!!job?.startUnconfirmed && !primary)
      || (manageAfterStart(item, job) && resume)
  generate.disabled = busy || !primary || unavailable || resume
  generate.textContent
    = confirmStart?.action === "generate"
      ? "开始并生成"
      : job?.status === "error" && job.canRetry && job.modelRetryAt > Date.now()
        ? "等待重试"
        : primary?.label || (unsynced ? "重试保存" : "生成答案")
  generate.title = unsynced
    ? "请重新打开作业详情，核对当前试卷"
    : generate.disabled
      ? ""
      : gate || job?.startUnconfirmed
        ? "只查询作答状态"
        : job?.failureStage === "save"
          ? "重新保存当前试卷的答案"
          : !job?.appStarted
              ? "开始作答并生成答案"
              : "仅补全未作答的题目"
  send.hidden = finished || item.type === 6 || !!gate || !!job?.startUnconfirmed
  send.disabled = !submit
  send.textContent = confirming ? "确认提交" : "提交试卷"
  $("#homework-plan-back").hidden = !confirming && !confirmStart
  cancel.hidden = !canStop
  cancel.textContent = retryPending
    ? "取消自动重试"
    : job?.status === "waiting"
      ? "取消定时交卷"
      : "停止处理"
  cancel.disabled
    = planCancelling
      || (retryPending && planBusy)
      || (job?.status === "waiting" && (planBusy || ended || homeworkSubmitDue(job)))
  official.hidden = !showOfficial || confirming
  official.disabled = busy
  official.classList.toggle("is-loading", opening)
  const highlight
    = !!gate || (item.type === 6 && !finished && job?.status === "ready" && !!job?.hasAnswers)
  official.classList.toggle("primary", highlight)
  official.classList.toggle("secondary", !highlight)
  official.textContent = opening
    ? "正在打开…"
    : gate
      ? "官方页面"
      : finished || job?.startUnconfirmed || job?.submissionIssue === "uncertain"
        ? manual
        : "官方页面"
  official.title = manual || ""
  explain.hidden = !finished || item.locked || !!job?.hasAnswers || item.type !== 6
  explain.disabled = busy || !!state.homeworkReadOnly
  explain.textContent = job?.reviewError || planRequestError
    ? "重试解析"
    : "生成解析"
}
function updatePaperMessage(item, job, preview, actions) {
  const result = $("#homework-plan-result")
  const stage = homeworkStage(job)
  const waiting = job?.status === "waiting" && !actions.finished
  let markup = ""
  if (state.homeworkReadOnly) {
    markup = homeworkReadOnlyMessage
  }
  else if (actions.completed && preview?.failed && !preview.loading) {
    markup = [
      esc(preview.message || "题目预览加载失败"),
      Number.isFinite(item.score) && `得分 ${esc(item.score)}`,
    ].filter(Boolean).join(" · ")
  }
  else if (actions.completed && item.type !== 6 && !job?.reviewPending && !job?.reviewError) {
    markup = !preview?.questions?.length && Number.isFinite(item.score)
      ? `得分 ${esc(item.score)}`
      : homeworkStageMarkup(item, job)
  }
  else if (confirmPaper) {
    markup = esc(confirmPaper.message)
  }
  else if (confirmStart) {
    markup = "开始后可能立即计时，请再次点击确认"
  }
  else if (planRequestError || job?.reviewError) {
    markup = esc(planRequestError || job.reviewError)
  }
  else if (!waiting && !actions.finished && homeworkEnded(item, job)) {
    markup = homeworkStageMarkup(item, job)
  }
  else if (stage?.progress && stage.progress.total > 0 && stage.status !== "submitting") {
    markup = progressMarkup(stage)
  }
  else if (stage) {
    markup = homeworkStageMarkup(item, job)
  }
  else if (planRequestAt) {
    markup = `<span class="ai-breathing">${esc(planActionLabel)}…</span>`
  }
  else if (job?.failureStage === "save" && job.canRetry && !homeworkSaveSynced(job, preview)) {
    markup = preview?.loading ? "正在同步试卷…" : "试卷尚未同步，请重新打开作业详情后再保存"
  }
  else if (preview?.failed) {
    markup = esc(preview.message)
  }
  else if (actions.gate) {
    markup = esc(preview?.message || job?.message)
  }
  else if (actions.resume && job?.officialHandoff && item.type !== 6) {
    markup = "已在官方页面开始。点击「托管答题」生成答案，提交试卷需另行确认。"
  }
  else if (actions.resume && item.type === 6) {
    markup = "已在官方页面开始。点击「托管答题」可生成参考答案，提交需在官方页面完成。"
  }
  else if (item.type === 6 && !actions.finished && job?.status === "ready" && job.hasAnswers) {
    markup = "参考答案已生成，请在官方页面填写并提交。"
  }
  else if (job?.startUnconfirmed) {
    markup = preview?.questions?.length ? "开卷待核对" : ""
  }
  else if (
    job?.status === "error"
    || job?.submissionIssue
    || (job?.status === "cancelled" && job.savedVerified)
  ) {
    markup = homeworkStageMarkup(item, job)
  }
  else if (actions.completed && !preview?.questions?.length && Number.isFinite(item.score)) {
    markup = `得分 ${esc(item.score)}`
  }
  if (waiting) {
    markup = [
      markup,
      homeworkStageMarkup(item, job),
    ].filter(Boolean).join("<br>")
  }
  if (!actions.finished) {
    markup = [
      markup,
      homeworkTimeMarkup(item, job, true),
    ].filter(Boolean).join("<br>")
  }
  // The one-second clock updates its own text. Polling should not restart the entrance animation.
  const value = markup.replace(/(<span data-homework-countdown="[^"]+">)[^<]*/g, "$1")
  if (result.dataset.value !== value) {
    result.dataset.value = value
    result.innerHTML = markup
    result.hidden = !markup
    if (markup)
      paperView.enter(result)
  }
}
function showHomeworkJob() {
  if (!planItem || !$("#homework-plan-dialog").open)
    return
  const item = planItem
  const job = homeworkJobFor(item)
  if (overwritePrompt && (overwritePrompt.view !== planRevision || !canEditAdopted(item, overwritePrompt.revision)))
    finishOverwrite()
  const owner = state.profile?.id
  const revision = planRevision
  const preview = homeworkPreview
  const before = paperView.beforeLayout()
  if (
    confirmPaper
    && (confirmPaper.itemId !== item.id
      || confirmPaper.revision !== job?.paperRevision
      || confirmPaper.verified !== !!job?.savedVerified
      || confirmPaper.issue !== job?.submissionIssue
      || job?.status === "submitted"
      || job?.submissionIssue === "uncertain"
      || item.completed)
  ) {
    confirmPaper = null
  }
  const actions = paperActions(item, job, preview)
  if (!actions.submit && confirmPaper)
    confirmPaper = null
  if (actions.busy || actions.unavailable || actions.resume || job?.appStarted)
    confirmStart = null
  updatePaperHeader(item, job)
  updatePaperButtons(item, job, preview, actions)
  updatePaperMessage(item, job, preview, actions)
  const key = JSON.stringify([
    owner,
    item.id,
    preview?.paperFingerprint,
    job?.generatedAt,
    job?.comparisonRevision,
    job?.modifiedCount,
  ])
  const data = job?.hasAnswers && homeworkAnswers.get(key)
  // A preview after sign-in can already show a newer paper than the saved
  // explanation. A completed local history entry may only have a summary.
  const matches = !preview?.paperFingerprint || preview.paperFingerprint === data?.paperFingerprint
  paperView.render({
    draftKey: job && `${owner}:${job.id}`,
    questions: preview?.questions,
    responses: preview?.responses,
    paperRevision: preview?.paperRevision,
    explanations: preview?.explanations || (matches ? data?.answers : undefined),
    generatedAt: preview?.paperRevision === job?.paperRevision
      ? job?.generatedAt
      : undefined,
    editable: actions.editable,
    completed: actions.completed,
    checking:
      !!job?.reviewPending
      || ["queued", "preparing", "answering"].includes(job?.status)
      || (planBusy && planGenerating && !job?.hasAnswers),
  })
  paperView.afterLayout(before)
  if (!job?.hasAnswers || data || !preview?.questions?.length)
    return
  const loading = {}
  homeworkAnswers.set(key, loading)
  api(`/homework/answers?id=${encodeURIComponent(job.id)}`)
    .then((value) => {
      if (owner !== state.profile?.id || homeworkAnswers.get(key) !== loading)
        return
      homeworkAnswers.set(key, value)
      if (revision === planRevision && planItem?.id === item.id)
        showHomeworkJob()
    })
    .catch((error) => {
      if (homeworkAnswers.get(key) === loading)
        homeworkAnswers.delete(key)
      if (revision === planRevision && owner === state.profile?.id)
        toast(error.message, "homework-read")
    })
}
const homeworkPolicyNotices = new Set()
let homeworkJobsRequest = 0
let homeworkJobsApplied = 0
let homeworkScheduledStart = false
async function loadHomeworkJobs({ local = false } = {}) {
  if (!state.profile)
    return
  const owner = state.profile.id
  const request = ++homeworkJobsRequest
  const result = await api(local ? "/homework/jobs?local=1" : "/homework/jobs?background=1")
  if (owner !== state.profile?.id || request < homeworkJobsApplied)
    return
  checkHomeworkRows(result?.jobs)
  homeworkJobsApplied = request
  homeworkScheduledStart = result.scheduledStart === true
  const changed = JSON.stringify(homeworkJobs) !== JSON.stringify(result.jobs)
  homeworkJobs = result.jobs
  for (const job of homeworkJobs) {
    if (job.savedVerified && job.savedDraftRevision)
      paperView.markSaved(`${owner}:${job.id}`, job.savedDraftRevision)
  }
  const processing = new Set(
    homeworkJobs
      .filter(job => activeHomeworkStates.has(job.status))
      .map(job => `${owner}:${job.courseId}`),
  )
  for (const key of homeworkPolicyNotices) {
    if (!processing.has(key))
      homeworkPolicyNotices.delete(key)
  }
  if (changed)
    renderHomework()
  if ($("#homework-plan-dialog").open) {
    showHomeworkJob()
    const job = planItem && homeworkJobFor(planItem)
    if (
      planItem
      && !homeworkCompleted(planItem, job, homeworkPreview)
      && job?.status === "external"
      && job.officialHandoff
      && homeworkPreview?.officialAction === "start"
    ) {
      // An earlier cover can still be in flight when the start receipt arrives.
      homeworkPreviewRequest?.abort()
      delete planItem.officialAction
      planItem.status = "in-progress"
      homeworkPreview = null
      loadHomeworkPreview(planItem, planRevision, { refresh: true })
    }
    else if (
      planItem
      && !homeworkPreviewRequest
      && !homeworkPreview?.failed
      && job?.appStarted
      && ((job.paperRevision && job.paperRevision !== homeworkPreview?.paperRevision)
        || (job.paperRevision && !!job.savedVerified !== !!homeworkPreview?.verified)
        || (job.status === "submitted"
          && homeworkPreview?.status !== "submitted"
          && homeworkPreview?.status !== "pending")
        || (!homeworkPreview?.afterStart
          && !homeworkPreview?.questions?.length
          && [
            "answering",
            "saving",
            "waiting",
            "saved",
            "ready",
            "error",
          ].includes(job.status)))
    ) {
      loadHomeworkPreview(planItem, planRevision)
    }
  }
}
async function notifyHomeworkPolicyChange(owner, courseId, submit) {
  const key = `${owner}:${courseId}`
  if (!submit && homeworkPolicyNotices.has(key))
    return
  await loadHomeworkJobs()
  if (owner !== state.profile?.id)
    return
  if (submit && submit !== "off") {
    const planned = homeworkJobs.filter(job => String(job.courseId) === String(courseId)
      && job.status === "waiting" && job.submitAt > Date.now())
    if (planned.length) {
      const times = planned.map(job => `${job.title} ${new Date(job.submitAt).toLocaleString("zh-CN", { hour12: false })}`)
      toast(`以下作业仍按原计划交卷：${times.join("、")}`)
      return
    }
  }
  if (
    owner !== state.profile?.id
    || homeworkPolicyNotices.has(key)
    || !homeworkJobs.some(
      job => String(job.courseId) === String(courseId) && activeHomeworkStates.has(job.status),
    )
  ) {
    return
  }
  homeworkPolicyNotices.add(key)
  toast("仅自动处理登录后新发现的作业，已关闭的操作会在发送前复核")
}
async function saveHomeworkCoursePolicy(owner, courseId, fields) {
  const saved = await saveSettings(() => {
    if (owner !== state.profile?.id)
      return
    let next = settings.homeworkCoursePolicies
    let patch = fields
    if (fields.autoStart && !["off", "inherit"].includes(fields.autoStart)) {
      const previous = next[owner]?.[courseId]?.generate
      const models = connectionData.connections || []
      if (!models.length)
        return
      // A model switch can still be saving when a second edit changes the delay.
      const generate = models.find(model => model.id === previous)?.id || models[0].id
      patch = { ...fields, generate }
    }
    for (const [field, value] of Object.entries(patch))
      next = window.pojingAIPolicy.updatePolicy(next, owner, courseId, field, value)
    return { homeworkCoursePolicies: next }
  })
  if (owner !== state.profile?.id)
    return false
  if (!saved) {
    delete $("#course-ai-rows").dataset.signature
    renderCoursePolicies()
    return false
  }
  notifyHomeworkPolicyChange(owner, courseId, fields.submit).catch(() => {})
  return true
}
$("#homework-plan-explanation").onclick = requestHomeworkExplanation
async function visitOfficialHomework() {
  const item = planItem
  const revision = planRevision
  if (!item || homeworkOpening || planBusy || planCancelling)
    return
  if (!homeworkManualAction(item, homeworkJobFor(item), currentHomeworkActions())) {
    showHomeworkJob()
    return
  }
  planRequestError = ""
  try {
    await openHomework(item, { historical: planHistorical })
  }
  catch (error) {
    if (revision !== planRevision)
      return
    globalThis.pojingDesktop?.reportError?.("official", "once")
    if (!$("#homework-plan-dialog").open) {
      toast(error.message)
      return
    }
    planRequestError = error.message
    showHomeworkJob()
  }
}
$("#homework-plan-manual").onclick = visitOfficialHomework
$("#homework-placeholder").onclick = () => {
  if ($("#homework-placeholder").getAttribute("aria-disabled") !== "false")
    return
  if (homeworkPreview?.failed)
    return loadHomeworkPreview(planItem, planRevision, { refresh: true })
  if ([5, 9].includes(planItem.type))
    runPaperAction("begin")
  else visitOfficialHomework()
}
// First read the platform copy. Only the affirmative choice can unlock this revision.
let overwritePrompt = null
function canEditAdopted(item, revision) {
  const job = homeworkJobFor(item)
  return item === planItem && !!revision && job?.paperRevision === revision
    && job.interactive && job.appStarted && ["active", "ready"].includes(job.status)
    && !job.savedVerified && !job.submissionIssue && !job.reviewPending
    && !homeworkCompleted(item, job, homeworkPreview)
    && !homeworkEnded(item, job) && !homeworkNotOpen(item) && item.canOpen !== false
}
function offerOverwrite(item, job) {
  if (
    !(job?.adoptedAnswerCount > 0)
    || job.overwriteAnswers
    || !canEditAdopted(item, job.paperRevision)
    || !$("#homework-plan-dialog").open
    || $("#homework-plan-dialog").classList.contains("closing")
  ) {
    return
  }
  overwritePrompt = {
    id: item.id,
    owner: state.profile?.id,
    view: planRevision,
    revision: job.paperRevision,
  }
  $("#homework-overwrite-message").textContent = `已作答 ${job.adoptedAnswerCount} 题。${
    item.type === 6
      ? "保留后只补全未答题。允许覆盖仅更改破镜中的答案，不会改动官方页面的作答。"
      : "保留后只补全未答题。允许覆盖后可修改或重新生成，确认交卷时才会保存。"
  }`
  showAnimated("#homework-overwrite-dialog")
}
async function finishOverwrite(allow = false, keep = false) {
  const prompt = overwritePrompt
  if (!prompt)
    return
  overwritePrompt = null
  const closed = await dismissAnimated("#homework-overwrite-dialog")
  if (
    !closed
    || (!allow && !keep)
    || prompt.view !== planRevision
    || prompt.id !== planItem?.id
    || state.profile?.id !== prompt.owner
    || !$("#homework-plan-dialog").open
  ) {
    return
  }
  if (!canEditAdopted(planItem, prompt.revision)) {
    toast("试卷有更新，已保留原答案")
    return
  }
  if (allow)
    await runPaperAction("adopt", undefined, { overwrite: true, revision: prompt.revision })
  else if (manageAfterStart(planItem, homeworkJobFor(planItem)))
    await runPaperAction("generate", undefined, { revision: prompt.revision })
}
$("#homework-overwrite-allow").onclick = () => finishOverwrite(true)
$("#homework-overwrite-keep").onclick = () => finishOverwrite(false, true)
$("#homework-overwrite-close").onclick = () => finishOverwrite()
$("#homework-overwrite-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  finishOverwrite()
})
window.pojingMotion.attachOutsideDismiss($("#homework-overwrite-dialog"), () => finishOverwrite())
$("#homework-plan-dialog").addEventListener("close", () => {
  if (!$("#homework-plan-dialog").open)
    finishOverwrite()
})
// Closing a paper drops its view flags. Requests can outlive that view and
// still block an update restart until the final response has been processed.
let planActionLabel = ""
let planGenerating = false
let pendingPlanRequests = 0
async function runPaperAction(action, entries, options = {}) {
  const item = planItem
  const owner = state.profile?.id
  const revision = planRevision
  if (!item || planBusy || planCancelling || homeworkOpening || planHistorical)
    return
  const job = homeworkJobFor(item)
  const retrySave = action === "retry" && job?.failureStage === "save" && !job.startUnconfirmed
  if (officialExerciseAction(item, job) && !options.overwrite)
    return
  if (
    homeworkEnded(item, job)
    || homeworkSubmitDue(job)
    || item.completed
    || item.canOpen === false
    || homeworkNotOpen(item)
    || [item.status, job?.status, homeworkPreview?.status].includes("submitted")
    || job?.submissionIssue === "uncertain"
    || (retrySave && !homeworkSaveSynced(job, homeworkPreview))
  ) {
    showHomeworkJob()
    return
  }
  if (job?.startUnconfirmed && ["begin", "generate", "submit"].includes(action))
    return
  const unlock = action === "adopt" && options.overwrite === true
  if (unlock) {
    if (
      !job?.adoptedAnswerCount
      || job.overwriteAnswers
      || !canEditAdopted(item, options.revision)
    ) {
      return
    }
  }
  else if (
    action === "adopt"
    && !canTakeOver(item, job, currentHomeworkActions().previewStatus)
  ) {
    return
  }
  const jobsAtStart = homeworkJobsApplied
  const login = homeworkEpoch
  let acquired
  if (!owner || state.homeworkReadOnly)
    return
  if (
    (action === "generate" || (action === "adopt" && manageAfterStart(item, job)))
    && !job?.hasAnswers
    && !connectionData.connections?.length
  ) {
    missingConnection()
    return
  }
  if ([5, 9].includes(item.type) && !job?.appStarted && ["begin", "generate"].includes(action)) {
    if (confirmStart?.action !== action) {
      confirmStart = {
        action,
        at: performance.now(),
      }
      showHomeworkJob()
      return
    }
    if (performance.now() - confirmStart.at < 320)
      return
  }
  confirmStart = null
  planBusy = true
  planRequestError = ""
  planRequestAt = Date.now()
  planGenerating = action === "generate"
  planActionLabel = {
    adopt: "正在接管答题",
    begin: "正在开始作答",
    generate: "模型生成答案中",
    retry: job?.startUnconfirmed ? "正在核对开卷状态" : "正在重试",
    submit: "正在核对交卷条件",
  }[action]
  showHomeworkJob()
  pendingPlanRequests++
  try {
    const input = {
      id: action === "retry" && job
        ? job.id
        : item.id,
      owner,
      ...(examNumber(item) && {
        examId: examNumber(item),
      }),
    }
    if (retrySave)
      input.revision = job.paperRevision
    if (action === "generate" && options.revision)
      input.revision = options.revision
    if (unlock)
      Object.assign(input, { overwrite: true, revision: options.revision })
    if (action === "submit")
      Object.assign(input, { entries, confirmed: true, revision: job?.paperRevision })
    const result = await api(`/homework/${action}`, input)
    if (owner !== state.profile?.id || login !== homeworkEpoch)
      return
    if (result.job && sameHomework(item, result.job)) {
      acquired = result.job
      if (action === "submit" && acquired.savedVerified)
        paperView.markSaved(`${owner}:${acquired.id}`, acquired.savedDraftRevision)
      // A poll can finish after the server handled this action but before
      // its HTTP reply arrives. Never overwrite that newer state on arrival.
      if (jobsAtStart === homeworkJobsApplied || result.job.status === "submitted") {
        homeworkJobsApplied = ++homeworkJobsRequest
        homeworkJobs = [
          ...homeworkJobs.filter(other => !sameHomework(other, result.job)),
          result.job,
        ]
        renderHomework()
      }
    }
    await loadHomeworkJobs({ local: true })
    if (
      revision === planRevision
      && !homeworkPreviewRequest
      && action !== "retry"
      && (action === "submit"
        || (!homeworkPreview?.questions?.length && !homeworkJobFor(item)?.paperRevision))
    ) {
      await loadHomeworkPreview(item, revision)
    }
    if (action === "submit" && login === homeworkEpoch)
      loadHomework({ force: true, quiet: true }).catch(() => {})
  }
  catch (error) {
    if (login !== homeworkEpoch)
      return
    if (revision === planRevision)
      planRequestError = error.message
    if (owner === state.profile?.id)
      await loadHomeworkJobs({ local: true }).catch(() => {})
    if (login === homeworkEpoch && owner === state.profile?.id && error.name !== "AbortError") {
      const code
        = action === "submit"
          ? "homework-submit"
          : retrySave
            ? "homework-save"
            : action === "generate"
              ? "homework-generate"
              : "homework-read"
      globalThis.pojingDesktop?.reportError?.(code, "once", item.id)
    }
    if (
      action === "adopt"
      && revision === planRevision
      && owner === state.profile?.id
      && !homeworkPreviewRequest
    ) {
      await loadHomeworkPreview(item, revision, { refresh: true })
    }
    acquired = null
  }
  finally {
    pendingPlanRequests--
    if (revision === planRevision) {
      planBusy = planGenerating = false
      planRequestAt = 0
      showHomeworkJob()
    }
  }
  if (
    action === "adopt"
    && acquired?.interactive
    && acquired.paperRevision
    && revision === planRevision
    && owner === state.profile?.id
    && $("#homework-plan-dialog").open
    && canEditAdopted(item, acquired.paperRevision)
  ) {
    const current = homeworkJobFor(item)
    if (!unlock && current.adoptedAnswerCount > 0 && !current.overwriteAnswers)
      offerOverwrite(item, current)
    else if (manageAfterStart(item, current))
      await runPaperAction("generate", undefined, { revision: acquired.paperRevision })
  }
}
$("#homework-plan-takeover").onclick = () => runPaperAction("adopt")
$("#homework-plan-generate").onclick = () => {
  if (!planItem || confirmPaper || $("#homework-plan-generate").disabled)
    return
  const action = homeworkPrimaryAction(planItem, homeworkJobFor(planItem), currentHomeworkActions())
  if (action?.route === "refresh") {
    planRequestError = ""
    return loadHomeworkPreview(planItem, planRevision, { refresh: true })
  }
  if (action)
    return runPaperAction(action.route)
  showHomeworkJob()
}
$("#homework-plan-submit").onclick = () => {
  const item = planItem
  if (!item || planBusy || planCancelling || $("#homework-plan-submit").disabled)
    return
  const job = homeworkJobFor(item)
  if (!paperActions(item, job, homeworkPreview).submit) {
    showHomeworkJob()
    return
  }
  const missing = paperView.missing()
  if (missing.length) {
    paperView.go(missing[0])
    toast(`还有 ${missing.length} 题未作答`)
    return
  }
  if (!confirmPaper) {
    confirmPaper = {
      itemId: item.id,
      revision: job?.paperRevision,
      verified: !!job?.savedVerified,
      issue: job?.submissionIssue,
      at: performance.now(),
      message: "已全部作答，确认提交试卷？",
    }
    planRequestError = ""
    showHomeworkJob()
    $("#homework-plan-scroll").scrollTop = 0
    return
  }
  if (performance.now() - confirmPaper.at < 320)
    return
  const current = confirmPaper
  confirmPaper = null
  if (
    current.itemId !== item.id
    || current.revision !== job?.paperRevision
    || current.verified !== !!job?.savedVerified
    || current.issue !== job?.submissionIssue
    || !job?.paperRevision
  ) {
    toast("作业状态已更新，请重新核对")
    showHomeworkJob()
    return
  }
  return runPaperAction("submit", paperView.entries())
}
$("#homework-plan-back").onclick = () => {
  confirmPaper = confirmStart = null
  showHomeworkJob()
}
$("#homework-plan-cancel").onclick = async () => {
  const item = planItem
  const owner = state.profile?.id
  if (!item || !owner || planCancelling || $("#homework-plan-cancel").hidden)
    return
  const job = homeworkJobFor(item)
  const retryPending = job?.status === "error" && Number.isFinite(job.retryAt)
  if (retryPending) {
    if (planBusy || homeworkEnded(item, job))
      return
  }
  else if (!cancellableHomeworkStates.has(job?.status) || job.status === "active") {
    return
  }
  if (
    job.status === "waiting"
    && (planBusy || homeworkEnded(item, job) || homeworkSubmitDue(job))
  ) {
    showHomeworkJob()
    return
  }
  const revision = planRevision
  confirmPaper = confirmStart = null
  planCancelling = true
  planRequestError = ""
  showHomeworkJob()
  pendingPlanRequests++
  try {
    await api("/homework/cancel", {
      id: job.id,
      owner,
      ...(retryPending
        ? { retryAt: job.retryAt }
        : {}),
    })
    await loadHomeworkJobs()
  }
  catch (error) {
    if (revision === planRevision) {
      planRequestError = error.message
      globalThis.pojingDesktop?.reportError?.("operation", "once")
    }
  }
  finally {
    pendingPlanRequests--
    if (revision === planRevision) {
      planCancelling = false
      showHomeworkJob()
    }
  }
}
let lastHomeworkJobsPoll = 0
let homeworkJobsPolling = false
function updateHomeworkClocks() {
  const now = Date.now()
  let changed = $$("#homework-list [data-homework-deadline]").some(
    node => Number(node.dataset.homeworkDeadline) <= now,
  )
  for (const clock of $$(
    "#homework-list [data-homework-countdown],#homework-plan-dialog[open] [data-homework-countdown]",
  )) {
    const until = Number(clock.dataset.homeworkCountdown)
    if (until <= now)
      changed = true
    else clock.textContent = homeworkCountdown(until)
  }
  if (changed) {
    renderHomework()
    showHomeworkJob()
  }
}
setInterval(() => {
  if (document.hidden)
    return
  updateHomeworkClocks()
  for (const clock of $$("[data-homework-stage-since]"))
    clock.textContent = homeworkStageTime(Number(clock.dataset.homeworkStageSince))
  if (!state.profile)
    return
  const interval = $("#homework-plan-dialog").open
    ? 2000
    : 5000
  if (!homeworkJobsPolling && Date.now() - lastHomeworkJobsPoll >= interval) {
    lastHomeworkJobsPoll = Date.now()
    homeworkJobsPolling = true
    loadHomeworkJobs()
      .catch(() => {})
      .finally(() => {
        homeworkJobsPolling = false
      })
  }
}, 1000)
function refreshPendingHomework() {
  if (state.profile && !document.hidden && Date.now() - lastHomeworkRead >= 60000)
    return loadHomework({ quiet: true, pendingOnly: true })
}
scheduleAutoRefresh(15000, refreshPendingHomework)
document.addEventListener("visibilitychange", () => {
  if (!document.hidden)
    updateHomeworkClocks()
  refreshPendingHomework()
})
const pinIcon
  = "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m9 3 6 0-1 6 4 4v2H6v-2l4-4-1-6Z\"/><path d=\"M12 15v6\"/></svg>"
const coursePins = window.pojingCoursePins.createCoursePins({
  getOwner: () => state.profile?.id,
  getCourses: () => courseCache,
  setCourses: (value) => {
    courseCache = value
  },
  save: (id, pinned) => api("/courses/pin", { id, pinned }),
  onChange: () => renderCourseList(),
  onResult: (result) => {
    lastCoursesRead = Date.now()
    toast(result.verified
      ? (result.pinned ? "课程已置顶" : "已取消置顶")
      : "正在同步置顶")
    if (!result.verified)
      setTimeout(loadAllCourses, 1000, { quiet: true })
  },
  onError: error => toast(error.message, "courses"),
})
function syncPinButtons() {
  for (const button of $$("#all-courses [data-pin-id]")) {
    button.disabled = false
    button.setAttribute("aria-busy", String(coursePins.isPending(button.dataset.pinId)))
  }
}
function renderCourseList({ animateNew = false } = {}) {
  renderCoursePolicies()
  const box = $("#all-courses")
  $("#course-count").textContent
    = state.profile && courseStatus === "ready"
      ? courseCache.length
      : ""
  if (!state.profile) {
    delete box.dataset.signature
    box.innerHTML
      = "<div class=\"empty\"><p>未登录</p><button class=\"primary\" data-course-login>登录雨课堂</button></div>"
    box.querySelector("button").onclick = showLogin
    return
  }
  const query = $("#course-search").value.trim().toLowerCase()
  const list = courseCache.filter(course =>
    `${course.name} ${course.teacher}`.toLowerCase().includes(query),
  )
  const signature = JSON.stringify([
    state.profile.id,
    query,
    list,
    courseStatus,
  ])
  if (box.dataset.signature === signature) {
    syncPinButtons()
    return
  }
  box.dataset.signature = signature
  const previous = new Map(
    [
      ...box.querySelectorAll("[data-course-item]"),
    ].map(item => [item.dataset.courseItem, item]),
  )
  const rendered = []
  for (const course of list) {
    let item = previous.get(course.id)
    if (!item) {
      item = document.createElement("div")
      item.dataset.courseItem = course.id
      item.className = "course-item"
      item.innerHTML = `<button class="course-tile" data-course-id="${esc(course.id)}"><span class="course-mark"></span><span class="course-copy"><strong></strong><small></small></span></button><button class="course-pin" data-pin-id="${esc(course.id)}">${pinIcon}</button>`
      item.querySelector("[data-course-id]").onclick = task(() => openOfficial(course.id))
      item.querySelector("[data-pin-id]").onclick = () => coursePins.toggle(course.id)
    }
    const pin = item.querySelector(".course-pin")
    pin.setAttribute("aria-pressed", String(course.pinned))
    pin.setAttribute("aria-label", `${course.pinned ? "取消置顶" : "置顶"} ${course.name}`)
    pin.title = course.pinned ? "取消置顶" : "置顶课程"
    item.querySelector(".course-mark").textContent = course.name.slice(0, 1)
    item.querySelector(".course-copy strong").textContent = course.name
    item.querySelector(".course-copy small").textContent = course.teacher || "雨课堂课程"
    rendered.push(item)
  }
  if (list.length) {
    const retained = new Set(rendered)
    for (const child of [...box.children]) {
      if (!retained.has(child))
        child.remove()
    }
    rendered.forEach((item, index) => {
      if (box.children[index] !== item)
        box.insertBefore(item, box.children[index] || null)
    })
    if (
      animateNew
      && rendered.some(item => !previous.has(item.dataset.courseItem))
      && box.getClientRects().length
    ) {
      animateClassroomPanel(box)
    }
  }
  else {
    box.innerHTML = `<div class="empty">${
      courseStatus === "loading"
        ? loadingMarkup()
        : courseStatus === "error"
          ? "课程加载失败"
          : query
            ? "没有找到课程"
            : "暂无课程"
    }</div>`
  }
  syncPinButtons()
}
async function loadAllCourses({ quiet = false } = {}) {
  if (!state.profile) {
    renderCourseList()
    return
  }
  if (courseRequest)
    return
  if (Date.now() < courseRetryAt) {
    if (!quiet)
      toast("刷新受限，请稍后再试")
    return
  }
  const owner = state.profile.id
  const request = Symbol("courses-request")
  const pinRevision = coursePins.revision()
  courseRequest = request
  setRefreshBusy($("#courses-refresh"), true)
  clearTimeout(courseRetryTimer)
  if (courseStatus === "error") {
    courseStatus = "loading"
    renderCourseList()
  }
  try {
    const result = await api("/courses")
    if (courseRequest !== request || state.profile?.id !== owner)
      return
    courseCache = coursePins.merge(result.courses, { revision: pinRevision })
    courseStatus = "ready"
    globalThis.pojingDesktop?.reportError?.("courses", false)
    lastCoursesRead = Date.now()
    courseRetries = 0
  }
  catch (error) {
    if (courseRequest !== request || state.profile?.id !== owner)
      return
    if (!courseCache.length)
      courseStatus = "error"
    if (error.code !== 401)
      globalThis.pojingDesktop?.reportError?.("courses", true)
    if (error.code !== 401) {
      const delay
        = error.code === 429
          ? Math.max(1000, (error.retryAt || Date.now() + 60000) - Date.now())
          : [2000, 5000][courseRetries++]
      if (delay) {
        if (error.code === 429)
          courseRetryAt = Date.now() + delay
        courseRetryTimer = setTimeout(
          () => {
            if (state.profile?.id === owner)
              loadAllCourses({ quiet: true })
          },
          refreshDelay(delay, Math.min(delay / 5, 6000)),
        )
      }
    }
    if (!quiet)
      toast(error.message)
  }
  finally {
    if (courseRequest === request) {
      courseRequest = null
      setRefreshBusy($("#courses-refresh"), false)
      renderCourseList({ animateNew: courseStatus === "ready" })
    }
  }
}
function syncCourseList() {
  if (state.profile && !document.hidden && Date.now() - lastCoursesRead >= 30000)
    return loadAllCourses({ quiet: true })
}
window.addEventListener("focus", syncCourseList)
window.addEventListener("online", syncCourseList)
document.addEventListener("visibilitychange", syncCourseList)
scheduleAutoRefresh(30000, syncCourseList)
function renderCoursePolicies({ animate = false } = {}) {
  const rows = $("#course-ai-rows")
  const owner = state.profile?.id
  const policies = settings.homeworkCoursePolicies?.[owner] || {}
  const models = connectionData.connections || []
  const paintList = (list, paint) =>
    animate && !reducedMotion()
      ? window.pojingMotion.animateListChange(list, paint)
      : paint()
  $("#course-ai-controls").disabled = !owner
  $("#course-ai-settings").disabled = !owner
  if (!owner) {
    delete rows.dataset.signature
    rows.innerHTML = "<p class=\"policy-empty\">登录后添加课程</p>"
    $("#home-policy-head").classList.add("hidden")
    delete $("#course-manager-list").dataset.signature
    if ($("#course-ai-dialog").open)
      $("#course-manager-list").innerHTML = "<p class=\"policy-empty\">请先登录雨课堂</p>"
    return
  }
  const available = courseCache.filter(c => !policies[c.id])
  const included = courseCache.filter(c => policies[c.id])
  const signature = JSON.stringify([
    owner,
    courseCache.map(c => [c.id, c.name]).sort((a, b) => a[0].localeCompare(b[0])),
    policies,
    connectionData.connections,
    connectionData.activeId,
  ])
  if ($("#course-ai-dialog").open) {
    const picker = $("#course-ai-add")
    const pickerSignature = JSON.stringify([owner, available])
    if (picker.dataset.signature !== pickerSignature) {
      picker.dataset.signature = pickerSignature
      picker.innerHTML = available.length
        ? `<option value="" hidden>选择课程</option>${available.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}`
        : "<option value=\"\">暂无可添加课程</option>"
      picker.disabled = !available.length
      $("#course-ai-add-button").disabled = !available.length
      window.syncSelects?.()
    }
    const manager = $("#course-manager-list")
    const managerSignature = JSON.stringify([
      owner,
      included.map(c => [c.id, c.name]),
    ])
    if (manager.dataset.signature !== managerSignature) {
      manager.dataset.signature = managerSignature
      paintList(manager, () => {
        manager.innerHTML = included.length
          ? included
              .map(
                course =>
                  `<div class="course-manager-row" role="listitem" data-course-row="${esc(course.id)}" data-managed-course="${esc(course.id)}"><strong title="${esc(course.name)}">${esc(course.name)}</strong><button type="button" class="secondary" data-policy-remove="${esc(course.id)}" aria-label="移除 ${esc(course.name)}">移除</button></div>`,
              )
              .join("")
          : "<p class=\"policy-empty\">尚未添加课程</p>"
        manager.querySelectorAll("[data-policy-remove]").forEach(
          button =>
            (button.onclick = async () => {
              if (owner !== state.profile?.id)
                return
              const removed = await saveHomeworkCoursePolicy(owner, button.dataset.policyRemove, {
                generate: "inherit",
                submit: "inherit",
                manualStart: "inherit",
                autoStart: "inherit",
                targetCorrect: "inherit",
                targetRate: "inherit",
              })
              if (removed)
                renderCoursePolicies({ animate: true })
            }),
        )
      })
    }
  }
  if (rows.dataset.signature === signature)
    return
  rows.dataset.signature = signature
  $("#home-policy-head").classList.toggle("hidden", !included.length)
  paintList(rows, () => {
    rows.innerHTML = included.length
      ? included
          .map((course) => {
            const id = esc(course.id)
            const name = esc(course.name)
            const row = `<div class="course-policy-row" data-course-row="${id}"><strong title="${name}">${name}</strong>`
            const policy = window.pojingAIPolicy.resolveHomeworkPolicy(
              { courseAIPolicies: settings.homeworkCoursePolicies },
              owner,
              course.id,
            )
            const enabled = policy.autoStart && policy.generate
            const selected = policy.modelId || (policy.generate ? connectionData.activeId : null)
            const model = models.find(c => c.id === selected)
            const cell = (kind, label, body) =>
              `<div class="policy-${kind}"><span class="policy-narrow-label">${label}</span>${body}</div>`
            const unavailable = (kind, label) =>
              cell(
                kind,
                label,
                `<button type="button" class="secondary policy-model-unavailable" aria-disabled="true" aria-label="${name} ${label}，不可用" ${models.length ? "disabled" : ""}>不可用</button>`,
              )
            const choice = (field, label, value, options) =>
              cell(
                field === "submit"
                  ? "submit"
                  : "choice",
                label,
                `<select ${
                  field === "submit"
                    ? `class="homework-submit-mode" data-policy-submit="${id}"`
                    : `data-policy-course="${id}" data-policy-field="${field}"`
                } aria-label="${name} ${label}">${options
                  .map(
                    ([key, text]) =>
                      `<option value="${esc(key)}" ${key === value
                        ? "selected"
                        : ""}${
                        key === ""
                          ? " hidden"
                          : ""
                      }>${esc(text)}</option>`,
                  )
                  .join("")}</select>`,
              )
            const start = models.length
              ? choice("autoStart", "自动开始", enabled ? policy.startMode : "off", [
                  ["off", "不自动开始"],
                  ["on", "立即开始"],
                  ["2", "2 分钟后"],
                  ["10", "10 分钟后"],
                  ["20", "20 分钟后"],
                ])
              : unavailable("choice", "自动开始")
            const generate
              = models.length && enabled
                ? choice("generate", "自动生成", model?.id || "", [
                    ...(model
                      ? []
                      : [
                          ["", "不可用"],
                        ]),
                    ...models.map(c => [
                      c.id,
                      connectionModelLabel(c),
                    ]),
                  ])
                : unavailable("choice", "自动生成")
            const submitMode = policy.invalidSubmitMode
              ? ""
              : policy.submit ? policy.submitMode : "off"
            const submit
              = enabled && model
                ? choice("submit", "交卷方式", submitMode, [
                    ...(policy.invalidSubmitMode
                      ? [
                          ["", "仅保存，请重选交卷方式"],
                        ]
                      : []),
                    ["off", "仅保存"],
                    ["immediate", "保存后交卷"],
                    ["2min", "保存后 2 分钟交卷"],
                    ["on", "截止前交卷"],
                  ])
                : unavailable("submit", "交卷方式")
            const rate
              = enabled && model
                ? cell(
                    "rate",
                    "预计正确率",
                    `<div class="rate-control"><input class="target-correct" type="number" min="0" max="100" step="5" data-last-rate="${policy.targetRate}" data-target-correct="${id}" aria-label="${name} 预计正确率" value="${policy.targetRate}"><span class="rate-unit" aria-hidden="true">%</span></div>`,
                  )
                : unavailable("rate", "预计正确率")
            return `${row + start + generate + submit + rate}</div>`
          })
          .join("")
      : "<p class=\"policy-empty\">尚未添加课程</p>"
    rows
      .querySelectorAll(".policy-model-unavailable:not(:disabled)")
      .forEach(button => (button.onclick = missingConnection))
    rows.querySelectorAll("[data-policy-submit]").forEach(
      select =>
        (select.onchange = async () => {
          if (owner !== state.profile?.id)
            return
          const submit = select.value
          if (!(await saveHomeworkCoursePolicy(owner, select.dataset.policySubmit, { submit })))
            return
          if (!select.isConnected || select.value !== submit)
            renderCoursePolicies()
          if (submit === "on")
            toast("截止前 2–3 分钟随机交卷，未完成则保存后即交")
          if (submit === "2min")
            toast("保存核对后等 2 分钟交卷")
        }),
    )
    rows.querySelectorAll("[data-target-correct]").forEach(
      input =>
        (input.onchange = async () => {
          if (owner !== state.profile?.id)
            return
          const value = readTargetRate(input)
          if (value === null || !(await saveHomeworkCoursePolicy(owner, input.dataset.targetCorrect, { targetRate: value })))
            return
          if (!input.isConnected || Number(input.value) !== value)
            renderCoursePolicies()
          toast(
            value === 100
              ? "100% 时不修改模型答案"
              : "将随机调整部分客观题答案，实际得分以批改为准",
          )
        }),
    )
    window.refreshSelects?.(rows)
    rows.querySelectorAll("[data-policy-field]").forEach(
      input =>
        (input.onchange = async () => {
          if (owner !== state.profile?.id)
            return
          const course = input.dataset.policyCourse
          const field = input.dataset.policyField
          const fields = { [field]: input.value }
          const starting = field === "autoStart" && input.value !== "off"
          if (!(await saveHomeworkCoursePolicy(owner, course, fields)))
            return
          if (starting && (settings.homeworkCoursePolicies[owner]?.[course]?.targetRate ?? 100) === 100)
            toast("预计正确率 100%，不修改模型答案")
          renderCoursePolicies()
          rows
            .querySelector(
              `[data-policy-course="${course}"][data-policy-field="${field}"] + .select-trigger`,
            )
            ?.focus({ preventScroll: true })
        }),
    )
  })
}
$("#course-ai-add-form").onsubmit = async (e) => {
  e.preventDefault()
  const course = $("#course-ai-add").value
  const owner = state.profile?.id
  if (!owner || !course)
    return
  const first = !Object.keys(settings.homeworkCoursePolicies[owner] || {}).length
  const added = await saveHomeworkCoursePolicy(owner, course, {
    generate: "off",
    submit: "off",
    manualStart: "on",
    autoStart: "off",
    targetRate: 100,
  })
  if (!added)
    return
  renderCoursePolicies({ animate: true })
  if (first)
    offerSpeechDeployment(owner)
}
$("#course-ai-settings").onclick = async () => {
  showAnimated("#course-ai-dialog")
  renderCoursePolicies()
  if (!courseCache.length)
    await loadAllCourses()
}
$("#course-ai-close").onclick = () => dismissAnimated("#course-ai-dialog")
$("#course-ai-dialog").addEventListener("cancel", (e) => {
  e.preventDefault()
  dismissAnimated("#course-ai-dialog")
})
window.pojingMotion.attachOutsideDismiss($("#course-ai-dialog"), () =>
  dismissAnimated("#course-ai-dialog"))
let courseTransition = null
let courseOpening = 0
let officialReturnTab = "classroom"
function officialBounds() {
  const r = $("#official-surface").getBoundingClientRect()
  return {
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
  }
}
async function animateCourseEntry() {
  if (reducedMotion())
    return
  const animation = $("main").animate(window.pojingMotion.courseFrames(), { duration: 320 })
  courseTransition = animation
  try {
    await animation.finished
  }
  catch {
  }
  finally {
    if (courseTransition === animation)
      courseTransition = null
  }
}
async function openOfficial(id, unfinished = false, activity = null) {
  if (!window.pojingDesktop?.openCourse) {
    toast("请从桌面版打开官方课程")
    return
  }
  if (!activity)
    officialHomework = null
  renderOfficialAI()
  if (!$("#homework-page").classList.contains("hidden"))
    officialReturnTab = "homework-page"
  else if (!$("#classroom").classList.contains("hidden"))
    officialReturnTab = "classroom"
  const back = $("#official-back")
  back.title = officialReturnTab === "homework-page"
    ? "返回作业"
    : "返回全部课程"
  back.setAttribute("aria-label", back.title)
  const request = ++courseOpening
  const visit = officialHomework
  const stillOpen = () =>
    request === courseOpening
    && !$("#official-page").classList.contains("hidden")
    && (!visit || (visit === officialHomework && visit.owner === state.profile?.id))
  const course = courseCache.find(item => item.id === id)
  const surface = $("#official-surface")
  surface.textContent = ""
  surface.setAttribute("aria-busy", "true")
  const title = $("#official-course-title")
  title.textContent = title.title = officialHomework?.item.title || course?.name || "雨课堂课程"
  tab("official-page")
  syncOfficialOverlays()
  const bounds = officialBounds()
  try {
    const transition = animateCourseEntry()
    const [result] = await Promise.all([
      window.pojingDesktop.openCourse({
        id,
        unfinished,
        activity,
        bounds,
        reveal: false,
      }),
      transition,
    ])
    if (!result.opened || !stillOpen())
      return
    await window.pojingDesktop.courseBounds(officialBounds())
    if (stillOpen() && !document.querySelector("dialog:modal"))
      await window.pojingDesktop.showCourse()
  }
  catch (error) {
    if (stillOpen()) {
      surface.textContent = error.message
      error.desktopCode = "official"
      throw error
    }
  }
  finally {
    if (request === courseOpening)
      surface.setAttribute("aria-busy", "false")
  }
}
$("#courses-login")?.addEventListener("click", showLogin)
$("#courses-refresh").onclick = task(loadAllCourses)
$("#course-search").oninput = renderCourseList
$("#official-back").onclick = () => tab(officialReturnTab)
function syncOfficialBounds() {
  if (!courseTransition && !$("#official-page").classList.contains("hidden"))
    window.pojingDesktop?.courseBounds(officialBounds())
}
new ResizeObserver(syncOfficialBounds).observe($("#official-surface"))
window.addEventListener("resize", syncOfficialBounds)
$("main").addEventListener("scroll", syncOfficialBounds, { passive: true })
function syncOfficialOverlays(noticeOpening = $("#notifications-panel").matches(":popover-open")) {
  const page = $("#official-page")
  const notice = $("#notification-detail-dialog")
  const analysis = $("#homework-plan-dialog")
  const left = noticeOpening || (notice.open && notice.classList.contains("course-side-dialog"))
  page.classList.toggle("notice-docked", left)
  page.classList.toggle(
    "analysis-docked",
    analysis.open && analysis.classList.contains("course-side-dialog"),
  )
  syncOfficialBounds()
}
const compactPaperWindow = matchMedia("(max-height: 28rem), (max-width: 42rem)")
function showPaperDialog() {
  const dialog = $("#homework-plan-dialog")
  const official = !$("#official-page").classList.contains("hidden")
  if (!dialog.open) {
    if (official) {
      const notice = $("#notification-detail-dialog.course-side-dialog")
      if (notice)
        dialogTransitions.closeNow(notice)
      if ($("#notifications-panel").matches(":popover-open"))
        $("#notifications-panel").hidePopover()
    }
    dialog.classList.toggle("course-side-dialog", official && !compactPaperWindow.matches)
  }
  showAnimated("#homework-plan-dialog", { modal: !dialog.classList.contains("course-side-dialog") })
  if (official)
    syncOfficialOverlays()
}
function expandDockedPaper() {
  const dialog = $("#homework-plan-dialog")
  if (
    !compactPaperWindow.matches
    || !dialog.open
    || !dialog.classList.contains("course-side-dialog")
    || dialog.classList.contains("closing")
    || document.querySelector("dialog:modal")
  ) {
    return false
  }
  // Reuse this paper and its draft. The native course view must stay hidden
  // under the modal until it closes, even if the window gets larger again.
  const focused = document.activeElement
  dialogTransitions.closeNow(dialog)
  showPaperDialog()
  if (dialog.contains(focused))
    focused.focus({ preventScroll: true })
  return true
}
compactPaperWindow.addEventListener("change", expandDockedPaper)
for (const dialog of [
  $("#notification-detail-dialog"),
  $("#homework-plan-dialog"),
]) {
  dialog.addEventListener("close", () => {
    if (!dialog.open && dialog.classList.contains("course-side-dialog")) {
      dialog.classList.remove("course-side-dialog")
      syncOfficialOverlays()
    }
  })
}

$$(".about-card details,.homework-ai,.room-activity").forEach(details =>
  window.pojingMotion.attachDisclosure(details, { reducedMotion }),
)

$("#home-ai-config").onclick = () => {
  tab("settings")
  $(".api-card").scrollIntoView({
    behavior: reducedMotion()
      ? "instant"
      : "smooth",
    block: "start",
  })
}

let liveEventsReady = false
const classroomMessages = window.pojingClassroomMessages.create({
  $,
  tabs: $$(".classroom-tabs button[aria-controls]"),
  getState: () => (liveEventsReady
    ? state
    : { ...state, connection: "reconnecting" }),
  api,
  toast,
})
function attachPagerDrag(strip) {
  let drag
  let coastFrame = 0
  let suppressClick = false
  strip.addEventListener("pointerdown", (event) => {
    if (
      !["mouse", "touch", "pen"].includes(event.pointerType)
      || !event.isPrimary
      || event.button !== 0
    ) {
      return
    }
    suppressClick = false
    if (strip.scrollWidth <= strip.clientWidth)
      return
    cancelAnimationFrame(coastFrame)
    coastFrame = 0
    strip.dataset.dragging = "true"
    drag = {
      id: event.pointerId,
      start: event.clientX,
      y: event.clientY,
      left: strip.scrollLeft,
      previous: event.clientX,
      time: event.timeStamp,
      velocity: 0,
      moved: false,
    }
    strip.scrollTo({ left: strip.scrollLeft, behavior: "instant" })
  })
  strip.addEventListener("pointermove", (event) => {
    if (
      !drag
      || drag.id !== event.pointerId
      || (event.pointerType === "mouse" && !(event.buttons & 1))
    ) {
      return
    }
    const distance = Math.abs(event.clientX - drag.start)
    if (
      !drag.moved
      && (distance < 5
        || (event.pointerType !== "mouse" && distance <= Math.abs(event.clientY - drag.y)))
    ) {
      return
    }
    if (!drag.moved) {
      drag.moved = true
      strip.setPointerCapture(event.pointerId)
    }
    drag.left = Math.max(
      0,
      Math.min(strip.scrollWidth - strip.clientWidth, drag.left + drag.previous - event.clientX),
    )
    strip.scrollLeft = drag.left
    const elapsed = Math.max(1, event.timeStamp - drag.time)
    drag.velocity = 0.55 * drag.velocity + (0.45 * (drag.previous - event.clientX)) / elapsed
    drag.previous = event.clientX
    drag.time = event.timeStamp
  })
  const finish = (event, coast) => {
    if (!drag || drag.id !== event.pointerId)
      return
    if (drag.moved) {
      suppressClick = true
      if (coast && !reducedMotion() && event.timeStamp - drag.time < 100) {
        let velocity = Math.max(-2, Math.min(2, drag.velocity))
        let last = performance.now()
        let left = drag.left
        const drift = (now) => {
          const elapsed = Math.min(32, now - last)
          last = now
          velocity *= Math.exp(-elapsed / 105)
          left += velocity * elapsed
          strip.scrollLeft = left
          if (
            Math.abs(velocity) > 0.035
            && left > 0
            && left < strip.scrollWidth - strip.clientWidth
          ) {
            coastFrame = requestAnimationFrame(drift)
          }
          else {
            coastFrame = 0
            delete strip.dataset.dragging
          }
        }
        coastFrame = requestAnimationFrame(drift)
      }
    }
    drag = null
    if (!coastFrame)
      delete strip.dataset.dragging
  }
  strip.addEventListener("pointerup", event => finish(event, true))
  strip.addEventListener("pointercancel", event => finish(event, false))
  strip.addEventListener("lostpointercapture", (event) => {
    // The pressed button loses implicit touch capture when the strip takes it over.
    if (event.target === strip)
      finish(event, false)
  })
  strip.addEventListener("pointerleave", (event) => {
    if (!drag?.moved)
      finish(event, false)
  })
  strip.addEventListener(
    "click",
    (event) => {
      if (suppressClick && event.detail > 0) {
        suppressClick = false
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    true,
  )
}
attachPagerDrag($("#thumbnails"))
attachPagerDrag($("#homework-question-strip"))

function progressMarkup(job) {
  const total = Number(job.progress?.total)
  const known = Number.isFinite(total) && total > 0
  const done = known
    ? Math.min(total, Math.max(0, Number(job.progress?.done) || 0))
    : 0
  const attributes = known
    ? ` max="${total}" value="${done}"`
    : ""
  const label = known
    ? `${Math.round((done / total) * 100)}%`
    : "进行中"
  const since = job.stageStartedAt || job.updatedAt
  const elapsed = since
    ? ` · <span aria-hidden="true" data-homework-stage-since="${esc(since)}">${homeworkStageTime(since)}</span>`
    : ""
  return (
    `<div class="task-progress"><div class="task-progress-heading"><span>${esc(job.message || "等待处理")}</span>`
    + `<span class="task-progress-state">${label}${elapsed}</span></div>`
    + `<progress class="task-progress-bar" aria-label="处理进度"${attributes}></progress></div>`
  )
}
function answersMarkup(a, completed) {
  const comparison
    = a.yourAnswer !== undefined
      ? `<div class="answer-value" data-match="${!!a.match}"><span class="answer-label">你的答案 ${a.match ? "一致" : "不同"}</span><p>${esc(a.yourAnswer)}</p></div>`
      : ""
  return (
    `<details class="paper-explanation"${completed ? " open" : ""}><summary>答案解析</summary>`
    + `<div class="homework-answer"><div class="answer-comparison">${
      comparison
    }<div class="answer-value"><span class="answer-label">参考答案</span><p>${esc(a.answer)}</p></div></div>${
      a.adjustedAnswer !== undefined
        ? `<p class="small">按正确率调整为 ${esc(a.adjustedAnswer)}</p>`
        : ""
    }${
      a.explanation
        ? `<p class="answer-explanation">${esc(a.explanation)}</p>`
        : ""
    }</div></details>`
  )
}
function renderOfficialAI() {
  const button = $("#official-homework-explanation")
  button.hidden = !officialHomework
  button.textContent = officialHomework?.manual ? "返回并核对" : "作业详情"
  const tip = $("#official-homework-hint")
  const readOnly = state.homeworkReadOnly && officialHomework?.manual
  tip.hidden = !readOnly && !officialHomework?.needsStart
  if (!tip.hidden)
    tip.textContent = readOnly ? "破镜已暂停作答，请在官方页面完成。" : "若未开始，请手动点击「开始答题」，再返回破镜托管答题。"
}
$("#official-homework-explanation").onclick = () => {
  if (!officialHomework)
    return
  if (officialHomework.manual) {
    tab("homework-page")
  }
  else {
    showHomeworkDetails(officialHomework.item, {
      historical: officialHomework.historical,
      refresh: true,
    })
  }
}

function createChatThread() {
  if (chatState.threads.length >= window.pojingChatFiles.maxThreads)
    return null
  const thread = {
    id: crypto.randomUUID(),
    title: "新对话",
    messages: [],
    connectionId: chatState.connectionId,
    draftText: "",
    draftAttachments: [],
  }
  chatState.threads.unshift(thread)
  return thread
}
function chatLimitHint() {
  toast(`已达到 ${window.pojingChatFiles.maxThreads} 个对话，请先删除不需要的对话`, null, "chat-limit")
}
function emptyChat(thread) {
  return !thread.messages.length && !thread.draftText && !thread.draftAttachments?.length
}
function newChat({ moveDraft = false } = {}) {
  if (!state.profile?.id) {
    $("#chat-input").focus()
    return
  }
  if (chatState.loading || chatState.loadError || chatComposing) {
    toast(
      chatComposing
        ? "请先确认输入法中的文字"
        : chatState.loadError
          ? "对话加载失败"
          : "正在加载对话",
    )
    return
  }
  const current = chatState.threads.find(thread => thread.id === chatState.active)
  const input = $("#chat-input")
  if (moveDraft && (!current || chatState.busy || chatAttaching || (!input.value.trim() && !chatDraft.length)))
    return
  if (current && emptyChat(current)) {
    input.focus()
    return
  }
  const empty = chatState.threads.find(emptyChat)
  if (!empty && chatState.busy) {
    toast("请先停止当前生成")
    return
  }
  const choices = chatGreetings.filter(greeting => greeting !== chatGreeting)
  chatGreeting = choices[Math.floor(Math.random() * choices.length)]
  const thread = empty || createChatThread()
  if (!thread) {
    chatLimitHint()
    return
  }
  if ((!chatState.active || moveDraft) && (input.value || chatDraft.length)) {
    thread.draftText = input.value
    thread.draftAttachments = chatDraft.slice()
    chatSession?.changedDrafts.add(thread.id)
  }
  if (moveDraft) {
    thread.connectionId = current.connectionId || chatState.connectionId
    current.draftText = ""
    current.draftAttachments = []
    delete current.draftTooLarge
    chatSession.changedDrafts.add(current.id)
    showChatDraft(current)
  }
  selectChat(thread.id, { created: !empty || moveDraft })
  input.focus()
}
let chatSaveQueue = Promise.resolve()
let chatSaveTimer
let chatComposing = false
let chatAttaching = null
let chatSession
const interruptedDrafts = new Map()
const unsentTurns = new WeakMap()
const chatDraft = []
function currentChatSession(session) {
  return !!session && session === chatSession && session.owner === state.profile?.id
}
function saveChats({ remove } = {}) {
  clearTimeout(chatSaveTimer)
  chatSaveTimer = null
  const session = chatSession
  if (!currentChatSession(session) || !session.owner || !chatState.loaded || chatState.loadError)
    return Promise.resolve(false)
  const revision = ++session.revision
  if (session.owner === state.sessionRestore?.checkingOwner)
    return Promise.resolve(false)
  const task = chatSaveQueue
    .catch(() => {})
    .then(async () => {
      if (!currentChatSession(session) || session.owner === state.sessionRestore?.checkingOwner)
        return false
      // A previous queued deletion may have just succeeded. Serialize only
      // when this write reaches the front, so it can't resurrect that thread.
      const threads = remove
        ? chatState.threads.filter(t => t !== remove)
        : chatState.threads
      const result = await api(
        "/ai/chats/save",
        { owner: session.owner, threads },
        {
          signal: AbortSignal.timeout(10000),
        },
      )
      if (!currentChatSession(session))
        return false
      if (result?.saved !== true)
        throw new Error("未收到保存确认")
      session.saved = revision
      if (session.saved === session.revision)
        session.changedDrafts.clear()
      globalThis.pojingDesktop?.reportError?.("chat-history", false)
      return true
    })
  chatSaveQueue = task
  session.pending = { revision, task }
  const settled = () => {
    if (session.pending?.task === task)
      session.pending = null
  }
  task.then(settled, (error) => {
    settled()
    if (currentChatSession(session)) {
      globalThis.pojingDesktop?.reportError?.("chat-history", true)
      toast(`会话未保存：${error.message}`)
    }
  })
  return task
}
function scheduleChatSave() {
  if (!currentChatSession(chatSession) || !chatState.loaded || chatState.loadError)
    return
  chatSession.revision++
  if (!chatSaveTimer)
    chatSaveTimer = setTimeout(saveChats, 1200)
}
// The composer can exist before the first thread. Give it an owner only when
// there is real content, and keep the attachment array separate from the UI.
function rememberChatDraft() {
  if (!currentChatSession(chatSession) || !chatState.loaded || chatState.loadError)
    return
  const text = $("#chat-input").value
  let thread = chatState.threads.find(t => t.id === chatState.active)
  if (!thread) {
    if (!chatDraft.length && (chatComposing || !text.trim()))
      return
    thread = chatState.threads.find(emptyChat) || createChatThread()
    if (!thread)
      return
    chatState.active = thread.id
    renderChatThreads()
  }
  // Typing can give the first draft an owner before its first file is ready.
  if (chatAttaching)
    chatAttaching.thread ??= thread
  const attachments = thread.draftAttachments || []
  const changed
    = chatDraft.length !== attachments.length || chatDraft.some((file, i) => file !== attachments[i])
  const changedText = !chatComposing && text !== (thread.draftText || "")
  if (changed)
    thread.draftAttachments = chatDraft.slice()
  if (changedText)
    thread.draftText = text
  if (changed || changedText) {
    if (thread.draftTooLarge && !thread.draftText.trim() && !chatDraft.length) {
      delete thread.draftTooLarge
      renderChatDraft()
    }
    chatSession.changedDrafts.add(thread.id)
    scheduleChatSave()
  }
  return thread
}
function showChatDraft(thread) {
  const input = $("#chat-input")
  input.value = thread?.draftText || ""
  input.style.height = "auto"
  if (input.value && input.scrollHeight)
    input.style.height = `${Math.min(220, input.scrollHeight)}px`
  chatDraft.length = 0
  chatDraft.push(...(thread?.draftAttachments || []))
  renderChatDraft()
}
function holdChatDrafts() {
  if (chatSession?.owner && chatSession !== leavingChat) {
    // An account can expire between edits in different threads. Keep only
    // changed draft fields in memory, including an intentional clear.
    const drafts = chatState.threads
      .filter(t => t.id !== chatSession.deleting && (chatSession.changedDrafts.has(t.id) || t.id === chatState.sendingDraft?.id))
      .map(t => ({
        id: t.id,
        connectionId: t.connectionId,
        draftText: t.draftText || "",
        draftTooLarge: !!t.draftTooLarge,
        unsent: unsentTurns.get(t),
        draftAttachments: t.draftAttachments || [],
        ...(t.id === chatState.sendingDraft?.id
          ? chatState.sendingDraft
          : {}),
      }))
    if (!chatState.loaded)
      drafts.push(...(interruptedDrafts.get(chatSession.owner)?.drafts || []))
    drafts.push(...chatSession.waiting)
    if (!chatState.active && ($("#chat-input").value.trim() || chatDraft.length)) {
      drafts.push({
        id: null,
        draftText: $("#chat-input").value,
        draftAttachments: chatDraft.slice(),
        connectionId: chatState.connectionId,
      })
    }
    if (drafts.length)
      interruptedDrafts.set(chatSession.owner, { drafts, active: chatState.active })
  }
}
function restoreChatDrafts(session, guestText) {
  let first = chatState.threads[0]
  const recovered = interruptedDrafts.get(session.owner)
  const drafts = recovered?.drafts || []
  if (guestText.trim())
    drafts.push({ id: null, draftText: guestText, draftAttachments: [] })
  // Restore existing destinations before assigning a blank thread to a
  // guest question. Never append it to an existing conversation.
  const byId = new Map(chatState.threads.map(t => [t.id, t]))
  const place = (target, draft) => {
    // A failed rollback can leave the provisional turn on disk. Only the
    // exact unsent request is reversible; never remove another saved reply.
    const last = target.messages.at(-1)
    if (draft.unsent && draft.unsent.id === last?.pendingId
      && last.role === "assistant" && !last.completedAt && !last.content && !last.images?.length
      && target.messages.at(-2)?.role === "user") {
      target.messages.splice(-2)
      if (!target.messages.length)
        target.title = draft.unsent.originalTitle
      unsentTurns.set(target, draft.unsent)
    }
    target.draftText = draft.draftText
    target.draftAttachments = draft.draftAttachments
    if (draft.draftTooLarge)
      target.draftTooLarge = true
    else
      delete target.draftTooLarge
    target.connectionId = draft.connectionId || target.connectionId
    session.changedDrafts.add(target.id)
    if (!draft.id || draft.id === recovered?.active)
      first = target
  }
  for (const draft of drafts) {
    if (byId.has(draft.id))
      place(byId.get(draft.id), draft)
  }
  for (const draft of drafts) {
    if (byId.has(draft.id) || (!draft.draftText && !draft.draftAttachments.length))
      continue
    const target = chatState.threads.find(emptyChat) || createChatThread()
    if (target)
      place(target, draft)
    else session.waiting.push({ ...draft, id: null })
  }
  interruptedDrafts.delete(session.owner)
  return session.waiting.pop() || first
}
async function resetChat() {
  const owner = state.profile?.id
  const guestText = owner && !chatSession?.owner
    ? $("#chat-input").value
    : ""
  holdChatDrafts()
  resetChatMenu()
  chatDeleteId = null
  setChatDeleteBusy(false)
  $("#chat-delete-name").textContent = ""
  $("#chat-image-full").removeAttribute("src")
  $("#chat-image-full").alt = ""
  for (const selector of ["#chat-image-dialog", "#chat-delete-dialog"]) {
    if ($(selector).open)
      dismissAnimated(selector)
  }
  chatState.controller?.abort()
  clearTimeout(chatSaveTimer)
  chatSaveTimer = null
  chatComposing = false
  chatAttaching = null
  const session = (chatSession = {
    owner,
    revision: 0,
    saved: 0,
    changedDrafts: new Set(),
    waiting: [],
  })
  Object.assign(chatState, {
    threads: [],
    active: null,
    busy: false,
    controller: null,
    cachingImages: false,
    sendingDraft: null,
    connectionId: null,
    loaded: false,
    loadError: false,
    loading: !!owner,
  })
  showChatDraft(guestText
    ? { draftText: guestText }
    : null)
  renderChat()
  if (!owner)
    return
  try {
    const data = await api("/ai/chats")
    if (!currentChatSession(session))
      return
    chatState.threads = data.threads.map(t => ({
      ...t,
      messages: t.messages.map((message) => {
        const interrupted
          = message.role === "assistant" && message.pending && !message.completedAt && !message.error
        return {
          ...message,
          pending: false,
          ...(interrupted
            ? { error: "回复中断，未收到完整内容" }
            : {}),
        }
      }),
    }))
    const first = restoreChatDrafts(session, guestText)
    chatState.active = first?.id || null
    chatState.connectionId = first?.connectionId || chatState.connectionId
    syncChatModels()
    chatState.loaded = true
    if (session.changedDrafts.size)
      scheduleChatSave()
    if (first && !first.id)
      chatLimitHint()
    globalThis.pojingDesktop?.reportError?.("chat-history", false)
    showChatDraft(first)
  }
  catch (error) {
    if (currentChatSession(session)) {
      chatState.loadError = true
      globalThis.pojingDesktop?.reportError?.("chat-history", true)
      toast(error.message)
    }
  }
  finally {
    if (currentChatSession(session)) {
      chatState.loading = false
      renderChat()
    }
  }
}
const chatGreetings = ["遇到什么问题了？", "有什么能帮你的？", "今天想聊点什么？"]
let chatGreeting = chatGreetings[0]
let chatWelcomeTimer
function stopChatWelcome() {
  clearTimeout(chatWelcomeTimer)
  chatWelcomeTimer = undefined
  $("#chat-welcome").classList.remove("is-typing")
}

function restartChatWelcome() {
  const welcome = $("#chat-welcome")
  if (
    welcome.classList.contains("hidden")
    || $("#ai-chat-page").classList.contains("hidden")
    || document.hidden
  ) {
    stopChatWelcome()
    return
  }

  const heading = welcome.querySelector("h2")
  const typed = heading.querySelector(".welcome-typed")
  if (
    heading.getAttribute("aria-label") === chatGreeting
    && (chatWelcomeTimer || typed.textContent === chatGreeting)
  ) {
    return
  }
  stopChatWelcome()
  heading.setAttribute("aria-label", chatGreeting)
  const letters = Array.from(chatGreeting)
  if (reducedMotion()) {
    typed.textContent = chatGreeting
    return
  }
  let index = 0
  typed.textContent = ""

  function typeLetter() {
    welcome.classList.add("is-typing")
    typed.textContent += letters[index++]
    if (index === letters.length) {
      stopChatWelcome()
      return
    }
    chatWelcomeTimer = setTimeout(typeLetter, 50)
  }
  typeLetter()
}

document.addEventListener("visibilitychange", restartChatWelcome)
function selectChat(id, { restartWelcome = true, created = false } = {}) {
  const thread = chatState.threads.find(t => t.id === id)
  if (!chatState.active && !created && thread && chatState.threads.length >= window.pojingChatFiles.maxThreads
    && ($("#chat-input").value.trim() || chatDraft.length || chatSession?.waiting.length)) {
    chatLimitHint()
    return
  }
  const leaving = chatState.active && chatState.active !== id
  if (chatState.active !== id) {
    if (chatComposing) {
      toast("请先确认输入法中的文字")
      return
    }
    if (chatState.active)
      rememberChatDraft()
    chatState.active = id
    showChatDraft(thread)
  }
  chatState.connectionId = thread?.connectionId || chatState.connectionId
  syncChatModels()
  renderChat({ restartWelcome })
  // The active id is local UI state. Only persist new threads and unsaved edits.
  if (created || (leaving && chatSaveTimer))
    saveChats()
}
function chatTimeMarkup(message) {
  if (message.role === "assistant" && (message.pending || message.error))
    return ""
  const value
    = message.role === "assistant"
      ? message.completedAt
      : message.completedAt || message.createdAt
  if (!Number.isFinite(value) || value <= 0)
    return ""
  const d = new Date(value)
  if (!Number.isFinite(d.getTime()))
    return ""
  return `<time class="chat-time" datetime="${d.toISOString()}">${esc(d.toLocaleString("zh-CN", { hour12: false }))}</time>`
}
function chatModelDisabled(data = connectionData) {
  return !!data.readOnly || chatState.busy || chatState.loading || chatState.loadError
}
function syncChatModels(data = connectionData) {
  const picker = $("#chat-model")
  if (!picker)
    return
  const list = data.readOnly
    ? []
    : data.connections || []
  const bound = chatState.threads.find(thread => thread.id === chatState.active)?.connectionId
  const previous = bound || chatState.connectionId || picker.value
  const selected = list.find(c => c.id === previous)
    || (!bound && (list.find(c => c.id === data.activeId) || list[0]))
  const missing = bound && !selected && list.length > 0
  picker.innerHTML = `${missing ? "<option value=\"\" hidden>请重新选择模型</option>" : ""}${list.map(c => `<option value="${esc(c.id)}">${esc(connectionModelLabel(c))}</option>`).join("")}<option value="__configure">配置新连接</option>`
  picker.value = missing
    ? ""
    : selected?.id || "__configure"
  chatState.connectionId = selected?.id || ""
  if (data.readOnly)
    picker.options[0].textContent = "连接暂不可用"
  picker.disabled = chatModelDisabled(data)
  window.refreshSelects?.(picker.parentElement)
}
function chatFigure(url, name = "AI 生成的图片") {
  return window.pojingChatView.figure(url, name)
}
function renderChatThreads() {
  const list = $("#chat-threads")
  const threads = [...chatState.threads].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  const signature = JSON.stringify(threads.map(({ id, title, pinned }) => [id, title, !!pinned]))
  if (list.dataset.renderedThreads !== signature) {
    list.innerHTML = threads
      .map(
        thread =>
          `<button type="button" class="chat-thread" data-thread="${esc(thread.id)}" title="${esc(thread.title)}"><span class="chat-thread-title">${esc(thread.title)}</span>${
            thread.pinned
              ? `<span class="chat-thread-pin" aria-label="已置顶">${pinIcon}</span>`
              : ""
          }</button>`,
      )
      .join("")
    list.dataset.renderedThreads = signature
    for (const button of list.children) button.onclick = () => selectChat(button.dataset.thread)
  }
  for (const button of list.children)
    button.classList.toggle("active", button.dataset.thread === chatState.active)
}
const chatSourceIcons = new Map()
const chatSourceObserver = new IntersectionObserver((entries) => {
  for (const { target: badge, isIntersecting } of entries) {
    if (!isIntersecting)
      continue
    chatSourceObserver.unobserve(badge)
    const site = badge.dataset.site
    if (!chatSourceIcons.has(site)) {
      if (chatSourceIcons.size >= 160)
        chatSourceIcons.delete(chatSourceIcons.keys().next().value)
      chatSourceIcons.set(
        site,
        api(`/ai/source-icon?site=${encodeURIComponent(site)}`)
          .then(result => result.data)
          .catch(() => null),
      )
    }
    chatSourceIcons.get(site).then((data) => {
      if (!data || !badge.isConnected)
        return
      const image = new Image()
      image.alt = ""
      image.draggable = false
      image.onload = () => badge.replaceChildren(image)
      image.src = data
    })
  }
})
function chatMessageMarkup(message, index, sourcesExpanded) {
  const content
    = message.role === "assistant"
      ? window.pojingChatView.assistant(message, { sourcesExpanded })
      : message.content
        ? `<p>${esc(message.content)}</p>`
        : ""
  const attachments = (message.attachments || [])
    .map(item =>
      item.kind === "image"
        ? chatFigure(item.data, item.name)
        : `<span class="chat-file">${esc(item.name)}</span>`,
    )
    .join("")
  const inlineImages = message.images?.length
    ? window.pojingChatView.imageUrls(message.content)
    : []
  const images = (message.images || [])
    .filter(url => !inlineImages.includes(url))
    .map(url => chatFigure(url))
    .join("")
  const warning = message.imageWarning
    ? `<p class="chat-error">${esc(message.imageWarning)}</p>`
    : ""
  const stopped = window.pojingChatProgress.stopped(message)
  const error = message.error
    ? `<p class="${stopped ? "chat-stopped" : "chat-error"}">${esc(message.error)}</p>`
    : ""
  return `<article data-chat-index="${index}" class="chat-message ${message.role}"><div class="chat-message-body">${window.pojingChatProgress.markup(
    message,
  )}${stopped ? "" : error}${content}${attachments}${images}${warning}${stopped ? error : ""}${chatTimeMarkup(message)}</div></article>`
}
const chatStage = $(".chat-stage")
const chatLatest = $("#chat-latest")
// Finished messages are append-only. Keep their nodes so later tokens do not
// reset text selections, disclosure state, loaded images or code scroll offsets.
const settledChatRows = new WeakMap()
function renderChatMessages(box, messages, sameThread) {
  const previousCount = box.childElementCount
  let first = 0
  if (sameThread) {
    for (const row of box.children) {
      if (first >= messages.length || settledChatRows.get(row) !== messages[first])
        break
      first++
    }
  }
  else {
    chatSourceObserver.disconnect()
    box.replaceChildren()
  }
  if (first === previousCount && first === messages.length)
    return
  const expanded = new Set()
  while (box.childElementCount > first) {
    const row = box.lastElementChild
    if (row.querySelector(".chat-source-more[open]"))
      expanded.add(Number(row.dataset.chatIndex))
    row
      .querySelectorAll(".chat-source-icon")
      .forEach(badge => chatSourceObserver.unobserve(badge))
    row.remove()
  }
  if (first === messages.length)
    return
  const html = []
  for (let i = first; i < messages.length; i++)
    html.push(chatMessageMarkup(messages[i], i, expanded.has(i)))
  box.insertAdjacentHTML("beforeend", html.join(""))
  const animate = sameThread && messages.length > previousCount && !reducedMotion()
  for (let i = first; i < messages.length; i++) {
    const row = box.children[i]
    const message = messages[i]
    // A stream can signal completion before image caching updates the last reply.
    if (
      !message.pending
      && !(chatState.busy && i === messages.length - 1 && message.role === "assistant")
    ) {
      settledChatRows.set(row, message)
    }
    row.querySelectorAll(".chat-source-icon").forEach(badge => chatSourceObserver.observe(badge))
    row
      .querySelectorAll(".chat-svg-source")
      .forEach(d => window.pojingMotion.attachDisclosure(d, { reducedMotion }))
    if (animate && i >= previousCount) {
      row.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" },
      )
    }
  }
}
let chatFollowLatest = true
let chatScrollTop = 0
let chatJumpFrame = 0
function chatAtBottom() {
  return chatStage.scrollHeight - chatStage.clientHeight - chatStage.scrollTop <= 4
}
function syncChatLatest() {
  if (!chatStage.clientHeight)
    return
  const visible = !chatAtBottom() || chatLatest.hasAttribute("data-outputting")
  chatLatest.classList.toggle("is-visible", visible)
  chatLatest.inert = !visible
}
function followChatLatest() {
  chatFollowLatest = true
  if (chatJumpFrame) {
    syncChatLatest()
    return
  }
  chatStage.scrollTop = chatStage.scrollHeight
  chatScrollTop = chatStage.scrollTop
  syncChatLatest()
}
function cancelChatJump() {
  cancelAnimationFrame(chatJumpFrame)
  chatJumpFrame = 0
}
chatLatest.onclick = () => {
  if (chatJumpFrame)
    return
  if (reducedMotion() || chatAtBottom()) {
    followChatLatest()
    return
  }
  chatFollowLatest = true
  const start = chatStage.scrollTop
  const at = performance.now()
  const step = (now) => {
    const progress = Math.min(1, Math.max(0, (now - at) / 320))
    if (progress === 1) {
      chatJumpFrame = 0
      followChatLatest()
      return
    }
    const end = chatStage.scrollHeight - chatStage.clientHeight
    chatStage.scrollTop = start + (end - start) * (1 - (1 - progress) ** 3)
    chatScrollTop = chatStage.scrollTop
    syncChatLatest()
    chatJumpFrame = requestAnimationFrame(step)
  }
  chatJumpFrame = requestAnimationFrame(step)
}
chatStage.addEventListener(
  "wheel",
  (event) => {
    if (event.deltaY < 0 && chatStage.scrollTop > 0) {
      cancelChatJump()
      chatFollowLatest = false
    }
  },
  { passive: true },
)
chatStage.addEventListener(
  "pointerdown",
  () => {
    if (chatJumpFrame) {
      cancelChatJump()
      chatFollowLatest = false
    }
  },
  { passive: true },
)
chatStage.addEventListener(
  "scroll",
  () => {
    if (!chatStage.clientHeight)
      return
    const top = chatStage.scrollTop
    if (top < chatScrollTop - 0.5)
      chatFollowLatest = false
    else if (chatAtBottom())
      chatFollowLatest = true
    chatScrollTop = top
    syncChatLatest()
  },
  { passive: true },
)
const chatResize = new ResizeObserver(() => {
  if (!chatStage.clientHeight)
    return
  if (chatFollowLatest)
    followChatLatest()
  else syncChatLatest()
})
chatResize.observe($("#chat-messages"))
chatResize.observe(chatStage)
function syncChatSend() {
  const send = $("#chat-send")
  send.type = chatState.busy ? "button" : "submit"
  send.disabled = chatState.loading || chatState.loadError || !!chatAttaching
  send.setAttribute("aria-label", chatAttaching
    ? "正在处理附件"
    : chatState.cachingImages
      ? "停止保存图片"
      : chatState.busy ? "停止生成" : "发送问题")
  $("#chat-input").placeholder = chatAttaching ? "正在处理附件…" : "输入问题"
}
function renderChat({ restartWelcome = false } = {}) {
  const thread = chatState.threads.find(t => t.id === chatState.active)
  const messages = thread?.messages || []
  const box = $("#chat-messages")
  const stage = chatStage
  const previousTop = stage.scrollTop
  const threadChanged = chatState.renderedThread !== thread
  if (threadChanged) {
    cancelChatJump()
    chatFollowLatest = true
  }
  else if (!chatJumpFrame && previousTop < chatScrollTop - 0.5 && stage.clientHeight) {
    chatFollowLatest = false
  }
  chatState.renderedThread = thread
  const welcome = $("#chat-welcome")
  const wasHidden = welcome.classList.contains("hidden")
  welcome.classList.toggle("hidden", messages.length > 0)
  if (messages.length)
    stopChatWelcome()
  else if (wasHidden || restartWelcome)
    restartChatWelcome()
  $("#chat-new").disabled = chatState.loading || chatState.loadError
  renderChatMessages(box, messages, !threadChanged)
  renderChatThreads()
  syncChatSend()
  $("#chat-input").readOnly = chatState.loading || chatState.loadError
    || (!!chatState.sendingDraft && chatState.sendingDraft.id === chatState.active)
  $("#chat-model").disabled = chatModelDisabled()
  $("#chat-attach").disabled
    = chatState.busy || !!chatAttaching || chatState.loading || chatState.loadError
  $("#chat-search").disabled = chatState.busy
  window.syncSelects?.()
  const reply = messages.at(-1)
  const outputting = reply?.role === "assistant" && reply.pending && reply.phase === "output"
  chatLatest.toggleAttribute("data-outputting", !!outputting)
  chatLatest.setAttribute("aria-label", outputting ? "输出中，跳到最新消息" : "跳到最新消息")
  if (chatFollowLatest) {
    followChatLatest()
  }
  else {
    stage.scrollTop = previousTop
    chatScrollTop = stage.scrollTop
    syncChatLatest()
  }
}
let chatMenu = null
let chatMenuExit = null
let chatMenuVersion = 0
let chatMenuContext = 0
function resetChatMenu() {
  chatMenuContext++
  return closeChatMenu(true)
}
function closeChatMenu(immediate = false) {
  const motion = window.pojingMotion
  if (immediate && chatMenuExit) {
    const { menu } = chatMenuExit
    chatMenuExit = null
    menu.getAnimations().forEach(animation => animation.cancel())
    motion.removeMenu(menu)
  }
  const menu = chatMenu
  if (!menu)
    return chatMenuExit?.finished || Promise.resolve()
  chatMenu = null
  menu.inert = true
  menu.style.pointerEvents = "none"
  if (immediate || reducedMotion()) {
    motion.removeMenu(menu)
    return Promise.resolve()
  }
  const exit = { menu }
  exit.finished = motion.animateMenu(menu, false, 180).then(() => {
    if (chatMenuExit !== exit)
      return
    chatMenuExit = null
    motion.removeMenu(menu)
  })
  chatMenuExit = exit
  return exit.finished
}
function showChatMenu(event, actions) {
  closeChatMenu(true)
  const context = chatMenuContext
  const version = ++chatMenuVersion
  const invoker = document.activeElement
  const menu = document.createElement("div")
  const items = document.createElement("div")
  menu.className = "select-menu chat-context"
  menu.setAttribute("popover", "manual")
  menu.setAttribute("role", "menu")
  items.className = "select-menu-items"
  for (const action of actions) {
    const button = document.createElement("button")
    button.className = "chat-context-option"
    button.setAttribute("role", "menuitem")
    button.textContent = action.label
    button.onclick = async () => {
      if (chatMenu !== menu)
        return
      await closeChatMenu()
      if (context !== chatMenuContext)
        return
      try {
        await action.run()
      }
      catch (error) {
        toast(error.message, "operation")
      }
    }
    items.append(button)
  }
  menu.append(items)
  ;(event.target.closest?.("dialog") || document.body).append(menu)
  menu.showPopover()
  const r = menu.getBoundingClientRect()
  Object.assign(menu.style, {
    left: `${Math.max(8, Math.min(event.clientX, innerWidth - r.width - 8))}px`,
    top: `${Math.max(8, Math.min(event.clientY, innerHeight - r.height - 8))}px`,
  })
  chatMenu = menu
  window.pojingMotion.animateMenu(menu, true, reducedMotion()
    ? 0
    : 200)
  items.firstChild?.focus({ preventScroll: true })
  menu.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      closeChatMenu().then(() => {
        if (
          context === chatMenuContext
          && version === chatMenuVersion
          && invoker?.isConnected
          && document.activeElement === document.body
        ) {
          invoker.focus({ preventScroll: true })
        }
      })
      return
    }
    const buttons = [...items.children]
    const index = buttons.indexOf(document.activeElement)
    if (buttons.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault()
      buttons[
        (index + (event.key === "ArrowDown"
          ? 1
          : -1) + buttons.length) % buttons.length
      ].focus()
    }
  }
}
$("#chat-threads").addEventListener("contextmenu", (event) => {
  const button = event.target.closest(".chat-thread[data-thread]")
  if (!button || !event.currentTarget.contains(button))
    return
  event.preventDefault()
  event.stopPropagation()
  openChatMenu(event, button.dataset.thread)
})
function openChatMenu(event, id) {
  const thread = chatState.threads.find(t => t.id === id)
  if (!thread)
    return
  showChatMenu(event, [
    {
      label: thread.pinned ? "取消置顶" : "置顶对话",
      run: async () => {
        thread.pinned = !thread.pinned
        renderChat()
        await saveChats()
      },
    },
    {
      label: "删除对话",
      run: () => {
        chatDeleteId = id
        $("#chat-delete-name").textContent = thread.title
        showAnimated("#chat-delete-dialog")
      },
    },
  ])
}
document.addEventListener("pointerdown", (e) => {
  if (chatMenu && !chatMenu.contains(e.target))
    closeChatMenu()
})
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape")
    closeChatMenu()
})
async function copyChatImage(url) {
  const session = chatSession
  let data
  if (/^data:image\/svg\+xml;base64,/.test(url)) {
    const image = new Image()
    image.src = url
    await image.decode()
    if (image.naturalWidth > 4096 || image.naturalHeight > 4096)
      throw new Error("图片尺寸过大")
    const canvas = document.createElement("canvas")
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext("2d").drawImage(image, 0, 0)
    data = canvas.toDataURL("image/png")
  }
  else {
    ;({ data } = await api("/ai/chat-image", { url, owner: session?.owner }))
  }
  if (!currentChatSession(session))
    return
  if (window.pojingDesktop?.copyChatImage) {
    await window.pojingDesktop.copyChatImage(data)
  }
  else {
    const blob = await (await fetch(data)).blob()
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement("canvas")
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext("2d").drawImage(bitmap, 0, 0)
    const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"))
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": png }),
    ])
    bitmap.close()
  }
  toast("图片已复制")
}
$("#chat-messages").addEventListener("contextmenu", (e) => {
  const body = e.target.closest(".chat-message-body")
  if (!body)
    return
  e.preventDefault()
  e.stopPropagation()
  const image = e.target.closest(".chat-image img")
  if (image) {
    showChatMenu(e, [
      {
        label: "复制图片",
        run: () => copyChatImage(image.getAttribute("src")),
      },
    ])
    return
  }
  const selection = window.getSelection()
  const index = Number(body.closest("[data-chat-index]")?.dataset.chatIndex)
  const message = chatState.threads.find(t => t.id === chatState.active)?.messages[index]
  // eslint-disable-next-line unicorn/prefer-dom-node-text-content -- innerText reflects rendered output, unlike textContent which includes hidden katex nodes
  const text = selection?.toString() || message?.content || body.innerText
  if (!text.trim())
    return
  showChatMenu(e, [
    {
      label: selection?.toString()
        ? "复制所选文字"
        : "复制文字",
      run: async () => {
        if (window.pojingDesktop?.copyChatText)
          await window.pojingDesktop.copyChatText(text)
        else await navigator.clipboard.writeText(text)
        toast("文字已复制")
      },
    },
  ])
})
function renderChatDraft() {
  const box = $("#chat-attachments")
  box.innerHTML = chatDraft
    .map(
      (a, i) =>
        `<div class="chat-draft" title="${esc(a.name)}">${
          a.kind === "image"
            ? `<img src="${esc(a.data)}" alt="${esc(a.name)}">`
            : "<span class=\"chat-file-symbol\">▤</span>"
        }<span class="chat-draft-name">${esc(a.name)}</span><button type="button" data-remove-attachment="${i}" aria-label="移除附件">×</button></div>`,
    )
    .join("")
  const current = chatState.threads.find(thread => thread.id === chatState.active)
  if (current?.draftTooLarge && current.messages.length) {
    const move = document.createElement("button")
    move.type = "button"
    move.className = "secondary"
    move.textContent = "移到新对话"
    move.title = "保留问题和附件，不带之前的对话"
    move.onclick = () => newChat({ moveDraft: true })
    box.prepend(move)
  }
  box.querySelectorAll("[data-remove-attachment]").forEach(
    button =>
      (button.onclick = () => {
        chatDraft.splice(Number(button.dataset.removeAttachment), 1)
        rememberChatDraft()
        renderChatDraft()
      }),
  )
}
async function addChatAttachments(read) {
  if (chatState.busy || chatAttaching)
    return
  if (!state.profile) {
    toast("请先登录")
    return
  }
  const session = chatSession
  if (!currentChatSession(session) || !chatState.loaded || chatState.loadError) {
    toast(chatState.loadError ? "对话加载失败" : "正在加载对话")
    return
  }
  // File parsing can finish after the user changes threads. Keep its original
  // destination, even if a different draft is now displayed.
  const batch = {
    thread: chatState.threads.find(t => t.id === chatState.active),
  }
  chatAttaching = batch
  syncChatSend()
  $("#chat-attach").disabled = true
  const active = () => chatAttaching === batch && currentChatSession(session)
    && (!batch.thread || (session.deleting !== batch.thread.id && chatState.threads.includes(batch.thread)))
  const destination = () =>
    !batch.thread || batch.thread.id === chatState.active
      ? chatDraft
      : (batch.thread.draftAttachments ??= [])
  const append = (attachment) => {
    if (!active())
      return
    const files = destination()
    if (files.length >= 6)
      throw new Error("每条消息最多 6 个附件")
    const size = a => a.data
      ? a.data.length - (a.data.indexOf(",") + 1)
      : a.text?.length || 0
    if (files.reduce((n, a) => n + size(a), size(attachment)) > 32 * 1024 * 1024)
      throw new Error("附件总大小超限")
    files.push(attachment)
    if (files === chatDraft) {
      if (!rememberChatDraft()) {
        files.pop()
        throw new Error("无法创建对话，附件未添加")
      }
      renderChatDraft()
    }
    else {
      session.changedDrafts.add(batch.thread.id)
      scheduleChatSave()
    }
  }
  try {
    await read(append, active, destination)
  }
  catch (error) {
    if (active())
      toast(error.message, "operation")
  }
  finally {
    if (chatAttaching === batch) {
      chatAttaching = null
      syncChatSend()
      $("#chat-attach").disabled = chatState.busy
    }
  }
}
function attachChatFiles(files) {
  return addChatAttachments(async (append, active, destination) => {
    for (const file of files) {
      if (!active())
        return
      if (!window.pojingChatFiles.supported(file.name)) {
        toast(`${file.name}：格式不支持`)
        continue
      }
      if (destination().length >= 6)
        throw new Error("每条消息最多 6 个附件")
      if (file.size > 12 * 1024 * 1024)
        throw new Error("单个附件不能超过 12 MB")
      const data = await readAttachmentData(file)
      if (/\.(?:png|jpe?g|webp|gif)$/i.test(file.name)) {
        const image = new Image()
        image.src = String(data)
        try {
          await image.decode()
        }
        catch {
          throw new Error(`${file.name}：图片打不开`)
        }
      }
      if (!active())
        return
      append(
        await api("/ai/chat-attachment", {
          name: file.name,
          mime: file.type || "application/octet-stream",
          data,
        }),
      )
    }
  })
}
$("#chat-new").onclick = newChat
$("#chat-model").onchange = (e) => {
  if (e.target.value === "__configure") {
    syncChatModels()
    tab("settings")
    if (hasUnsavedConnection())
      connectionForm.elements.name.focus({ preventScroll: true })
    else
      $("#ai-new").click()
    $("#ai-form").scrollIntoView({
      behavior: reducedMotion()
        ? "instant"
        : "smooth",
      block: "center",
    })
    return
  }
  chatState.connectionId = e.target.value
  const thread = chatState.threads.find(t => t.id === chatState.active)
  if (thread) {
    thread.connectionId = e.target.value
    chatSession?.changedDrafts.add(thread.id)
  }
  saveChats()
}
$("#chat-send").onclick = () => {
  if (chatState.busy)
    chatState.controller?.abort()
}
$("#chat-search").onclick = () => {
  const b = $("#chat-search")
  const enabled = b.getAttribute("aria-pressed") !== "true"
  b.setAttribute("aria-pressed", String(enabled))
}
$("#chat-attach").onclick = () => $("#chat-file-input").click()
$("#chat-file-input").onchange = (e) => {
  attachChatFiles([...e.target.files])
  e.target.value = ""
}
$("#chat-input").addEventListener("paste", (e) => {
  const files = [...e.clipboardData.items]
    .filter(i => i.kind === "file")
    .map(i => i.getAsFile())
    .filter(Boolean)
  if (files.length) {
    e.preventDefault()
    attachChatFiles(files)
  }
})
$("#chat-workspace").addEventListener("dragover", (e) => {
  if (e.dataTransfer.types.includes("Files")) {
    e.preventDefault()
    $("#chat-form").classList.add("drag-over")
  }
})
$("#chat-workspace").addEventListener("dragleave", () =>
  $("#chat-form").classList.remove("drag-over"))
$("#chat-workspace").addEventListener("drop", (e) => {
  e.preventDefault()
  $("#chat-form").classList.remove("drag-over")
  attachChatFiles([...e.dataTransfer.files])
})
$("#chat-input").addEventListener("compositionstart", () => {
  chatComposing = true
})
$("#chat-input").addEventListener("compositionend", () => {
  chatComposing = false
  rememberChatDraft()
})
$("#chat-input").addEventListener("input", (event) => {
  if (event.isComposing)
    chatComposing = true
  if (!chatComposing)
    rememberChatDraft()
  event.target.style.height = "auto"
  event.target.style.height = `${Math.min(220, event.target.scrollHeight)}px`
})
$("#chat-input").addEventListener("keydown", (event) => {
  if (
    event.key === "Enter"
    && !event.shiftKey
    && !event.isComposing
    && !chatComposing
    && event.keyCode !== 229
  ) {
    event.preventDefault()
    if (!chatState.busy)
      $("#chat-form").requestSubmit()
  }
})
$("#chat-form").onsubmit = async (e) => {
  e.preventDefault()
  if (chatAttaching) {
    toast("正在处理附件，请稍后发送", null, "chat-attachments")
    return
  }
  if (chatState.busy || chatComposing || chatState.loading || chatState.loadError)
    return
  const text = $("#chat-input").value.trim()
  const owner = state.profile?.id
  if (!text && !chatDraft.length)
    return
  if (state.sessionRestore?.pending || state.sessionRestore?.checkingOwner) {
    toast("正在确认登录状态，请稍候", null, "chat-setup")
    return
  }
  if (!owner) {
    toast("请先登录雨课堂", null, "chat-setup")
    return
  }
  const connectionId = chatState.connectionId
  const selected = connectionData.connections?.find(c => c.id === connectionId)
  if (!connectionId || !selected || connectionData.readOnly) {
    toast(
      connectionData.readOnly
        ? connectionReadError
        : connectionData.connections?.length
          ? "请先选择模型"
          : "请先在设置中添加 AI 连接",
      null,
      "chat-setup",
    )
    return
  }
  // Bind both the reply and its optional title to the destination shown at
  // send time. The history write below may outlive a connection edit.
  const expectedConnection = { url: selected.url, model: selected.model }
  if (!chatState.active)
    newChat()
  const thread = chatState.threads.find(t => t.id === chatState.active)
  if (!thread)
    return
  if (thread.messages.length + 2 > window.pojingChatFiles.maxMessages) {
    toast("这段对话已达到消息上限，请新建对话", null, "chat-limit")
    return
  }
  const question = {
    role: "user",
    createdAt: Date.now(),
    content: text,
    attachments: chatDraft.slice(),
  }
  let messages
  try {
    messages = window.pojingChatFiles.requestMessages(thread.messages, question)
  }
  catch (error) {
    toast(error.message, null, "chat-limit")
    return
  }
  thread.connectionId = connectionId
  const first = !thread.messages.length
  const draft = {
    id: thread.id,
    draftText: $("#chat-input").value,
    draftTooLarge: !!thread.draftTooLarge,
    draftAttachments: question.attachments,
    unsent: {
      id: crypto.randomUUID(),
      originalTitle: thread.title,
    },
  }
  delete thread.draftTooLarge
  chatState.sendingDraft = draft
  thread.messages.push(question)
  chatDraft.length = 0
  thread.draftText = ""
  thread.draftAttachments = []
  if (first)
    thread.title = window.pojingChatView.title(text || thread.messages[0].attachments[0].name)
  const reply = {
    role: "assistant",
    createdAt: Date.now(),
    pendingId: draft.unsent.id,
    content: "",
    images: [],
    pending: true,
  }
  thread.messages.push(reply)
  $("#chat-input").value = ""
  $("#chat-input").style.height = "auto"
  renderChatDraft()
  const session = chatSession
  const controller = new AbortController()
  chatState.busy = true
  chatState.controller = controller
  renderChat()
  const progressTimer = setInterval(() => {
    if (!currentChatSession(session) || chatState.active !== thread.id)
      return
    const node = $("#chat-messages").querySelector(
      `[data-chat-index="${thread.messages.indexOf(reply)}"] .chat-response-label`,
    )
    if (node)
      node.textContent = window.pojingChatProgress.label(reply)
  }, 500)
  let streamFrame = 0
  const renderStream = () => {
    if (streamFrame || chatState.active !== thread.id)
      return
    streamFrame = requestAnimationFrame(() => {
      streamFrame = 0
      if (currentChatSession(session) && chatState.active === thread.id)
        renderChat()
    })
  }
  let savedBeforeSend = false
  let restoreDraft = true
  try {
    savedBeforeSend = await saveChats()
    if (!currentChatSession(session) || controller.signal.aborted)
      return
    if (!savedBeforeSend) {
      toast("对话未保存，请重试")
      return
    }
    chatState.sendingDraft = null
    restoreDraft = false
    renderChat()
    const response = await fetch("/api/ai/chat-stream", {
      method: "POST",
      headers: { "X-Local-Token": key, "Content-Type": "application/json" },
      body: JSON.stringify({
        owner,
        messages,
        latestRequest: text,
        webSearch: $("#chat-search").getAttribute("aria-pressed") === "true",
        connectionId,
        expectedConnection,
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      const error = await response.json()
      throw Object.assign(new Error(error.error || "请求失败"), {
        requestTooLarge: response.status === 413,
        connectionChanged: response.status === 409 && error.connectionChanged === true,
      })
    }
    await window.pojingChatView.readStream(
      response,
      (delta) => {
        if (!currentChatSession(session)) {
          controller.abort()
          return
        }
        if (delta)
          window.pojingChatProgress.output(reply)
        reply.content += delta
        scheduleChatSave()
        renderStream()
      },
      (images) => {
        if (!currentChatSession(session))
          return
        if (images.length)
          window.pojingChatProgress.output(reply)
        reply.images.push(...images)
        scheduleChatSave()
        renderStream()
      },
      (event) => {
        if (!currentChatSession(session))
          return
        window.pojingChatProgress.event(reply, event)
        scheduleChatSave()
        renderStream()
      },
    )
    // Cache generated images locally so an expiring provider URL does not erase history.
    const urls = [
      ...new Set([
        ...reply.images,
        ...window.pojingChatView.imageUrls(reply.content),
      ]),
    ]
    if (urls.length && currentChatSession(session)) {
      chatState.cachingImages = true
      renderChat()
    }
    for (const url of urls) {
      if (controller.signal.aborted || !currentChatSession(session))
        break
      try {
        const { data } = await api("/ai/chat-image", { url, owner }, { signal: controller.signal })
        controller.signal.throwIfAborted()
        if (!data)
          throw new Error("图片还未加载")
        if (!currentChatSession(session))
          break
        reply.images = reply.images.filter(u => u !== url)
        if (!reply.images.includes(data))
          reply.images.push(data)
        reply.content = window.pojingChatView.removeImage(reply.content, url)
      }
      catch {
        reply.imageWarning = controller.signal.aborted ? "已停止保存图片，链接可能过期" : "图片链接可能过期"
      }
    }
  }
  catch (error) {
    if (savedBeforeSend && currentChatSession(session)) {
      reply.error = controller.signal.aborted ? "已停止生成" : error.message
      if ((error.requestTooLarge || error.connectionChanged) && !controller.signal.aborted && !reply.content && !reply.images.length
        && !thread.draftText && !thread.draftAttachments?.length
        && (chatState.active !== thread.id || !chatComposing)) {
        restoreDraft = true
        if (error.connectionChanged) {
          toast(error.message)
        }
        else {
          thread.draftTooLarge = messages.length > 1
          toast(thread.draftTooLarge
            ? "请求过长，已保留草稿。可减少附件或移到新对话"
            : "请求过长，已保留草稿。请缩短问题或减少附件")
        }
      }
      if (!controller.signal.aborted && error.name !== "AbortError")
        globalThis.pojingDesktop?.reportError?.("chat", "once")
    }
  }
  finally {
    cancelAnimationFrame(streamFrame)
    clearInterval(progressTimer)
    reply.pending = false
    delete reply.pendingId
    if (chatState.controller === controller) {
      chatState.busy = false
      chatState.controller = null
      chatState.cachingImages = false
      chatState.sendingDraft = null
    }
    if (currentChatSession(session)) {
      if (restoreDraft) {
        // Undo a cancelled or rejected turn only in its original conversation.
        if (chatState.threads.includes(thread) && thread.messages.at(-1) === reply) {
          thread.messages.splice(-2)
          if (first)
            thread.title = draft.unsent.originalTitle
          if (savedBeforeSend)
            unsentTurns.set(thread, draft.unsent)
          thread.draftText = draft.draftText
          thread.draftAttachments = draft.draftAttachments
          if (draft.draftTooLarge && thread.draftTooLarge === undefined)
            thread.draftTooLarge = true
          session.changedDrafts.add(thread.id)
          if (chatState.active === thread.id)
            showChatDraft(thread)
        }
      }
      renderChat()
      const saved = savedBeforeSend && await saveChats().catch(() => false)
      if (
        saved
        && !restoreDraft
        && currentChatSession(session)
        && first
        && !reply.error
        && reply.completedAt
        && !controller.signal.aborted
        && (reply.content || reply.images.length)
      ) {
        api("/ai/chat-title", {
          owner,
          question: text || `分析附件 ${thread.messages[0].attachments[0]?.name}`,
          connectionId,
          expectedConnection,
        })
          .then((data) => {
            if (currentChatSession(session) && chatState.threads.includes(thread)) {
              thread.title = data.title || thread.title
              renderChat()
              saveChats()
            }
          })
          .catch(() => {})
      }
    }
  }
}

$("#ai-chat-page").addEventListener("click", (event) => {
  const image = event.target.closest(".chat-image img,.chat-draft img")
  if (!image)
    return
  const viewer = $("#chat-image-full")
  viewer.src = image.currentSrc || image.src
  viewer.alt = image.alt || "放大的图片"
  showAnimated("#chat-image-dialog")
})
document.addEventListener(
  "pointerdown",
  (event) => {
    if (
      event.button !== 0
      || event.shiftKey
      || $("#ai-chat-page").classList.contains("hidden")
      || event.target.closest?.(".chat-context")
    ) {
      return
    }
    const selection = window.getSelection()
    if (
      selection?.rangeCount
      && !selection.isCollapsed
      && selection.getRangeAt(0).intersectsNode($("#chat-messages"))
    ) {
      selection.removeAllRanges()
    }
  },
  true,
)
function closeChatImage() {
  dismissAnimated("#chat-image-dialog", () => {
    $("#chat-image-full").removeAttribute("src")
  })
}
$("#chat-image-close").onclick = closeChatImage
$("#chat-image-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  closeChatImage()
})
$("#chat-image-dialog").addEventListener("click", (event) => {
  const dialog = event.currentTarget
  const r = dialog.getBoundingClientRect()
  if (
    event.target === dialog
    && (event.clientX < r.left
      || event.clientX > r.right
      || event.clientY < r.top
      || event.clientY > r.bottom)
  ) {
    closeChatImage()
  }
})
$("#chat-image-full").addEventListener("contextmenu", (event) => {
  event.preventDefault()
  event.stopPropagation()
  const image = event.currentTarget
  showChatMenu(event, [
    {
      label: "复制图片",
      run: () => copyChatImage(image.src),
    },
  ])
})

let chatDeleteId = null
function setChatDeleteBusy(busy) {
  const confirm = $("#chat-delete-confirm")
  confirm.disabled = $("#chat-delete-cancel").disabled = busy
  confirm.classList.toggle("is-loading", busy)
  confirm.textContent = busy ? "删除中…" : "删除"
}
function cancelChatDelete() {
  if (!chatSession?.deleting)
    dismissAnimated("#chat-delete-dialog")
}
$("#chat-delete-cancel").onclick = cancelChatDelete
$("#chat-delete-dialog").addEventListener("cancel", (e) => {
  e.preventDefault()
  cancelChatDelete()
})
window.pojingMotion.attachOutsideDismiss($("#chat-delete-dialog"), cancelChatDelete)
$("#chat-delete-confirm").onclick = async () => {
  const session = chatSession
  const id = chatDeleteId
  const thread = chatState.threads.find(t => t.id === id)
  if (!id || !thread || !currentChatSession(session) || session.deleting)
    return
  if (session.owner === state.sessionRestore?.checkingOwner) {
    toast("正在确认登录状态，请稍候")
    return
  }
  session.deleting = id
  setChatDeleteBusy(true)
  if (thread.messages.some(m => m.pending))
    chatState.controller?.abort()
  const saved = await saveChats({ remove: thread }).catch(() => false)
  if (!currentChatSession(session))
    return
  session.deleting = null
  setChatDeleteBusy(false)
  if (!saved)
    return
  chatState.threads = chatState.threads.filter(t => t !== thread)
  if (!chatState.active) {
    rememberChatDraft()
    if (session.waiting.length) {
      const next = session.waiting.pop()
      chatState.active = null
      chatState.connectionId = next.connectionId || null
      showChatDraft(next)
      rememberChatDraft()
      syncChatModels()
      if (!chatState.active)
        chatLimitHint()
    }
  }
  if (chatState.active === id) {
    chatState.active = null
    showChatDraft(null)
    selectChat(chatState.threads[0]?.id || null)
  }
  renderChat()
  if (id !== chatDeleteId)
    return
  await dismissAnimated("#chat-delete-dialog")
  if (currentChatSession(session) && id === chatDeleteId)
    chatDeleteId = null
}
$("#chat-capture-slide").onclick = task(() =>
  addChatAttachments(async (append) => {
    if (!state.lesson)
      throw new Error("进入课堂后可添加课件")
    const slideIndex = page
    const lessonId = state.lesson.id
    const slide = state.lesson.slides?.[slideIndex]
    if (!slide?.cover)
      throw new Error("课件页还未加载")
    const presentationId = String(state.lesson.presentationId ?? "")
    let image
    try {
      image = await api("/ai/chat-slide", { lessonId, presentationId, index: slideIndex })
    }
    catch (error) {
      throw new Error(`添加课件失败：${error.message}`)
    }
    if (!image.data)
      throw new Error("课件图片还未加载")
    if (
      state.lesson?.id !== lessonId
      || String(state.lesson?.presentationId ?? "") !== presentationId
    ) {
      return
    }
    append({ name: `课件第 ${slideIndex + 1} 页.png`, kind: "image", data: image.data })
  }),
)
function canPromptUpdate() {
  return (
    updateCanPrompt
    && !settingsWrite
    && !connectionWrite
    && !connectionTest
    && !loggingOut
    && !state.lesson
    && !enteringRoom
    && !leavingLesson
    && !slideDownloading
    && !speechUI.isBusy()
    && !chatState.busy
    && !chatState.loading
    && !chatAttaching
    && !chatComposing
    && !homeworkScheduledStart
    && !homeworkOpening
    && !pendingPlanRequests
    && $("#official-page").classList.contains("hidden")
    && !homeworkJobs.some(
      job =>
        activeHomeworkStates.has(job.status)
        || job.reviewPending
        || (job.status !== "submitted" && (job.interactive || job.retryAt || job.submitAt)),
    )
  )
}
window.pojingFlushChatDrafts = async ({ currentOnly = false } = {}) => {
  const session = chatSession
  const ready = () => !chatState.loading && !chatState.busy && !chatAttaching && !chatComposing
  if (!ready())
    return false
  if (!chatState.loaded || chatState.loadError || !session?.owner) {
    return (
      !interruptedDrafts.size && !$("#chat-input").value.trim() && !chatDraft.length && session?.saved === session?.revision
    )
  }
  if (!currentChatSession(session))
    return false
  try {
    rememberChatDraft()
    if (session.waiting.length || (!chatState.active && ($("#chat-input").value.trim() || chatDraft.length)))
      return false
    if (session.saved !== session.revision) {
      const saving
        = session.pending?.revision === session.revision
          ? session.pending.task
          : saveChats()
      if (!(await saving))
        return false
    }
    // A second edit, account change or import during the write invalidates this
    // acknowledgement. Keep the window open until the new state can be saved.
    return ready() && currentChatSession(session) && session.saved === session.revision
      && (currentOnly || !interruptedDrafts.size)
  }
  catch {
    return false
  }
}
window.pojingPrepareQuit = async () => {
  if (loggingOut)
    return false
  if (settingsWrite && !(await settingsWrite))
    return false
  return (await window.pojingFlushChatDrafts()) && !loggingOut && !settingsWrite && !connectionWrite && !hasUnsavedConnection() && !paperView.hasUnsaved()
}
window.pojingPrepareRestart = async (unattended = false) => {
  const ready = () =>
    canPromptUpdate()
    && !paperView.hasUnsaved()
    && (!unattended
      || (!hasUnsavedConnection()
        && !$("#homework-plan-dialog").open
        && !$("#homework-overwrite-dialog").open
        && !state.sessionRestore?.pending))
  return ready() && (await window.pojingFlushChatDrafts()) && ready()
}

let connectionDelete = null
$("#ai-delete").onclick = () => {
  const id = savedConnection?.id
  if (!id || connectionWrite)
    return
  connectionDelete = { id, owner: state.profile?.id }
  const saved = connectionGroups(connectionData).find(group => group.id === id) || savedConnection
  $("#connection-delete-name").textContent
    = saved.label || saved.name || saved.models[0]
  $("#connection-delete-draft").hidden = !hasUnsavedConnection()
  showAnimated("#connection-delete-dialog")
}
function cancelConnectionDelete() {
  connectionDelete = null
  return dismissAnimated("#connection-delete-dialog")
}
$("#connection-delete-cancel").onclick = cancelConnectionDelete
$("#connection-delete-dialog").addEventListener("cancel", (e) => {
  e.preventDefault()
  cancelConnectionDelete()
})
window.pojingMotion.attachOutsideDismiss($("#connection-delete-dialog"), cancelConnectionDelete)
$("#connection-delete-confirm").onclick = task(async () => {
  const pending = connectionDelete
  if (!pending || !$("#connection-delete-dialog").open)
    return
  if (pending.owner === state.profile?.id && pending.id === savedConnection?.id)
    await writeConnection("delete", pending)
  if (connectionDelete === pending) {
    connectionDelete = null
    await dismissAnimated("#connection-delete-dialog")
  }
})
$("#chat-file-input").accept = window.pojingChatFiles.accept

const notificationsPanel = $("#notifications-panel")
const notificationsButton = $("#notifications-toggle")
let localNotices = []
let pendingHomeworkDots = new Set()
let homeworkNavUnread = false
const noticeUnreadWindow = 24 * 60 * 60 * 1000
const notificationKey = () => `pojing-learning-notices:${state.profile?.id}`
const noticeDescriptionFormat = 2
let activeNotice = null
function cancelNoticeDetail() {
  activeNotice?.controller?.abort()
  activeNotice = null
}
function isRecentNotice(at, now) {
  return Number.isFinite(at) && at > 0 && at <= now && now - at <= noticeUnreadWindow
}
function loadLocalNotices() {
  cancelNoticeDetail()
  const dialog = $("#notification-detail-dialog")
  if (dialog.open) {
    dialogTransitions.closeNow(dialog)
    $("#notification-detail-title").textContent = ""
    $("#notification-detail-body").replaceChildren()
  }
  localNotices = []
  pendingHomeworkDots.clear()
  homeworkNavUnread = false
  if (state.profile) {
    try {
      const saved = JSON.parse(localStorage.getItem(notificationKey()) || "null")
      if (saved && Array.isArray(saved.entries)) {
        localNotices = saved.entries
        pendingHomeworkDots = new Set(saved.pending || [])
        homeworkNavUnread = saved.nav === true
        if (saved.unreadPolicy !== 1) {
          const now = Date.now()
          const recentIds = new Set()
          for (const entry of localNotices) {
            if (isRecentNotice(entry.at, now))
              recentIds.add(entry.id)
            else entry.read = true
          }
          pendingHomeworkDots = new Set([...pendingHomeworkDots].filter(id => recentIds.has(id)))
          homeworkNavUnread = homeworkNavUnread && pendingHomeworkDots.size > 0
          saveLocalNotices()
        }
      }
    }
    catch {}
  }
  renderNotices()
}
function cachedNotice(entry, limit) {
  if (
    entry.kind !== "课程公告"
    || (entry.description?.length || 0) + (entry.offlineDescription?.length || 0) <= limit
  ) {
    return entry
  }
  // Keep the full response in this window. Only the persisted copy has a size limit.
  const clipped = (text, room) =>
    !text || room <= 0
      ? ""
      : text.length <= room
        ? text
        : `${text.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "")}…`
  const description = clipped(entry.description, limit)
  const offlineDescription = clipped(entry.offlineDescription, limit - description.length)
  return { ...entry, description, offlineDescription: offlineDescription || undefined }
}
function saveLocalNotices() {
  if (!state.profile)
    return
  const flags = {
    pending: [...pendingHomeworkDots],
    nav: homeworkNavUnread,
    unreadPolicy: 1,
  }
  for (const limit of [12000, 1000, 0]) {
    try {
      const entries = localNotices.map(entry => cachedNotice(entry, limit))
      localStorage.setItem(notificationKey(), JSON.stringify({ entries, ...flags }))
      return
    }
    catch (error) {
      if (error.name !== "QuotaExceededError")
        return
    }
  }
}
function updateUnreadIndicators() {
  $("#notification-dot").classList.toggle("hidden", !localNotices.some(entry => !entry.read))
  $("#homework-nav-dot").classList.toggle("hidden", !homeworkNavUnread)
  $("#homework-pending-dot").classList.toggle("hidden", !pendingHomeworkDots.size)
}
function acknowledgeHomeworkView() {
  if ($("#homework-page").classList.contains("hidden"))
    return
  homeworkNavUnread = false
  if (homeworkMode === "pending")
    pendingHomeworkDots.clear()
  updateUnreadIndicators()
  saveLocalNotices()
}
function updateNoticeSummary(previous, entry) {
  if (!entry.description || entry.descriptionFormat !== noticeDescriptionFormat)
    return false
  if (previous.descriptionFormat === noticeDescriptionFormat) {
    if (
      previous.description === entry.description
      || (previous.description && previous.descriptionDetail)
    ) {
      return false
    }
  }
  else if (previous.description) {
    // Old entries did not distinguish a full offline copy from a list excerpt.
    previous.offlineDescription = previous.description
  }
  if (previous.offlineDescription) {
    const original = previous.offlineDescription.replace(/\s/g, "")
    const excerpt = entry.description.replace(/\s/g, "").replace(/(?:…+|\.{3})$/, "")
    if (!excerpt || original === excerpt || !original.startsWith(excerpt))
      delete previous.offlineDescription
  }
  previous.description = entry.description
  previous.descriptionFormat = noticeDescriptionFormat
  delete previous.descriptionDetail
  return true
}
function recordNotices(incoming, silentIds) {
  const known = new Map(localNotices.map(entry => [entry.id, entry]))
  const fresh = []
  const now = Date.now()
  let changed = false
  for (const entry of incoming) {
    const previous = known.get(entry.id)
    const silent = silentIds?.has(entry.id)
    if (!previous) {
      const added = { ...entry, read: silent || !isRecentNotice(entry.at, now) }
      known.set(added.id, added)
      fresh.push(added)
      changed = true
      continue
    }
    if (previous.kind && entry.kind && previous.kind !== entry.kind)
      continue
    if (Number.isFinite(entry.at) && entry.at > 0 && previous.at !== entry.at) {
      previous.at = entry.at
      if (entry.kind !== "学习任务" && !silent && !isRecentNotice(entry.at, now)) {
        previous.read = true
        if (pendingHomeworkDots.delete(entry.id) && !pendingHomeworkDots.size)
          homeworkNavUnread = false
      }
      changed = true
    }
    if (entry.kind === "学习任务") {
      for (const field of [
        "title",
        "course",
        "description",
        "examKey",
        "leafKey",
      ]) {
        const value = entry[field]
        if (typeof value === "string" && value.trim() && value !== previous[field]) {
          previous[field] = value
          changed = true
        }
      }
      const { deadline } = entry
      if ((deadline === null || (Number.isFinite(deadline) && deadline >= 0)) && deadline !== previous.deadline) {
        previous.deadline = deadline
        changed = true
      }
      continue
    }
    if (entry.kind === "课程公告") {
      const title = typeof entry.title === "string"
        ? entry.title.trim()
        : ""
      if (title && title !== previous.title) {
        previous.title = title
        if (activeNotice?.entry === previous)
          $("#notification-detail-title").textContent = title
        changed = true
      }
      if (updateNoticeSummary(previous, entry))
        changed = true
    }
    else if (entry.description && !previous.description) {
      previous.description = entry.description
      changed = true
    }
    if (entry.deadline && !previous.deadline) {
      previous.deadline = entry.deadline
      changed = true
    }
  }
  if (changed) {
    localNotices = [
      ...known.values(),
    ].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 150)
    if (activeNotice?.entry.kind === "学习任务" && $("#notification-detail-dialog").open)
      renderNoticeDetail(activeNotice.entry)
    renderNotices()
    saveLocalNotices()
  }
  return fresh
}
function recordCourseNotices(incoming) {
  if (!Array.isArray(incoming) || !incoming.length)
    return
  recordNotices(incoming)
}
function recordHomeworkNotices(items, existingIds = []) {
  const silentIds = new Set(existingIds.map(id => `homework:${id}`))
  // Keep the original notice ID (and its read state) when a course item
  // later appears in the classroom log, or only one source is available.
  const aliases = new Map()
  function remember(entry) {
    // Classroom entries used to store the exam number as a placeholder
    // leaf. Ignore that alias in notices already saved by those versions.
    const leaf = entry.leafKey !== entry.examKey?.replace(":exam:", ":") && entry.leafKey
    for (const key of [entry.id, entry.examKey, leaf]) {
      if (key)
        aliases.set(key, entry)
    }
  }
  for (const entry of localNotices) {
    if (entry.kind === "学习任务")
      remember(entry)
  }
  const incoming = items.map((item) => {
    const raw = `homework:${item.id}`
    const exam = item.type === 5 && item.courseId && /^\d{1,30}$/.test(item.examId || item.resourceId)
    const examKey = exam
      ? `homework:${homeworkKey(item)}`
      : undefined
    const leafKey = exam && item.leafId && item.source !== "classroom-exam" && item.id === `${item.courseId}:${item.leafId}`
      ? `homework:${item.courseId}:${item.leafId}`
      : undefined
    const previous = item.type === 5 && (aliases.get(examKey) || aliases.get(raw) || aliases.get(leafKey))
    const id = examKey && previous?.examKey && previous.examKey !== examKey
      ? examKey
      : previous?.id || raw
    if (silentIds.has(raw))
      silentIds.add(id)
    const entry = {
      id,
      examKey,
      leafKey,
      kind: "学习任务",
      title: item.title,
      course: item.courseName,
      at: item.publishedAt,
      deadline: item.deadline ?? (item.deadlineCleared ? null : undefined),
      description: item.description,
    }
    remember(entry)
    return entry
  })
  const fresh = recordNotices(incoming, silentIds)
  for (const entry of fresh) {
    if (!entry.read)
      pendingHomeworkDots.add(entry.id)
  }
  if (fresh.some(entry => !entry.read))
    homeworkNavUnread = true
  acknowledgeHomeworkView()
  updateUnreadIndicators()
  saveLocalNotices()
}
function markNoticesRead(id) {
  for (const entry of localNotices) {
    if (id == null || entry.id === id)
      entry.read = true
  }
  saveLocalNotices()
  updateUnreadIndicators()
  $("#notifications-read-all").disabled = !localNotices.some(entry => !entry.read)
}
function notificationDate(value) {
  return Number.isFinite(value)
    ? new Date(value).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "时间未知"
}
function renderNoticeDetail(entry) {
  $("#notification-detail-title").textContent = entry.title || entry.kind
  const content = $("#notification-detail-body")
  content.replaceChildren()
  const details = document.createElement("dl")
  for (const [label, value] of [
    ["类型", entry.kind],
    ["课程", entry.course],
    [
      "发布时间",
      notificationDate(entry.at),
    ],
    ["截止时间", entry.deadline && new Date(entry.deadline).toLocaleString("zh-CN")],
  ]) {
    if (!value)
      continue
    const term = document.createElement("dt")
    const description = document.createElement("dd")
    term.textContent = label
    description.textContent = value
    details.append(term, description)
  }
  content.append(details)
  const description = document.createElement("p")
  const announcement = entry.kind === "课程公告"
  description.textContent
    = announcement && (!entry.description || entry.descriptionFormat !== noticeDescriptionFormat)
      ? "正在加载公告…"
      : entry.description || ""
  if (entry.description || announcement)
    content.append(description)
  return description
}
function showNotificationDetail(entry) {
  if (!state.profile || !localNotices.includes(entry))
    return
  cancelNoticeDetail()
  markNoticesRead(entry.id)
  renderNotices()
  const announcement = entry.kind === "课程公告"
  activeNotice = { entry }
  const description = renderNoticeDetail(entry)
  if ($("#official-page").classList.contains("hidden")) {
    showAnimated("#notification-detail-dialog")
  }
  else {
    const dialog = $("#notification-detail-dialog")
    if (!dialog.open)
      dialog.classList.add("course-side-dialog")
    showAnimated("#notification-detail-dialog", { modal: false })
    syncOfficialOverlays(true)
  }
  notificationsPanel.hidePopover()
  if (announcement) {
    const owner = state.profile.id
    const controller = new AbortController()
    activeNotice = { entry, controller }
    const current = () => activeNotice?.controller === controller && owner === state.profile?.id
    const offline = () => entry.offlineDescription || entry.description
    const query = new URLSearchParams({ id: entry.id, title: entry.title || "" })
    api(`/notifications/detail?${query}`, undefined, { signal: controller.signal })
      .then((result) => {
        if (!current())
          return
        if (result.description && result.descriptionFormat === noticeDescriptionFormat) {
          entry.description = result.description
          entry.descriptionFormat = noticeDescriptionFormat
          entry.descriptionDetail = true
          delete entry.offlineDescription
          description.textContent = result.description
          if (localNotices.includes(entry))
            saveLocalNotices()
        }
        else {
          description.textContent = offline() || result.description || "暂无公告正文"
        }
      })
      .catch((error) => {
        if (!current())
          return
        const cached = offline()
        if (cached) {
          description.textContent = cached
        }
        else {
          description.textContent = [403, 404].includes(error.code)
            ? error.message
            : "公告加载失败"
          globalThis.pojingDesktop?.reportError?.("notices", "once")
        }
      })
  }
}
$("#notification-detail-dialog").addEventListener("close", (event) => {
  if (!event.currentTarget.open)
    cancelNoticeDetail()
})
$("#notification-detail-close").onclick = () => dismissAnimated("#notification-detail-dialog")
$("#notification-detail-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  dismissAnimated("#notification-detail-dialog")
})
window.pojingMotion.attachOutsideDismiss($("#notification-detail-dialog"), () =>
  dismissAnimated("#notification-detail-dialog"))
function renderNotices() {
  const list = $("#notifications-list")
  list.replaceChildren()
  if (!localNotices.length) {
    const empty = document.createElement(state.profile ? "p" : "button")
    empty.textContent = state.profile ? "暂无通知" : "微信扫码登录"
    if (!state.profile) {
      empty.className = "secondary"
      empty.onclick = () => {
        notificationsPanel.hidePopover()
        showLogin()
      }
    }
    list.append(empty)
  }
  for (const entry of localNotices) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "notification-row"
    const dot = document.createElement("span")
    dot.className = `unread-dot${entry.read ? " hidden" : ""}`
    const title = document.createElement("span")
    title.className = "notification-title"
    title.textContent = entry.title || entry.kind
    const time = document.createElement("time")
    time.textContent = notificationDate(entry.at)
    if (Number.isFinite(entry.at))
      time.dateTime = new Date(entry.at).toISOString()
    button.append(dot, title, time)
    button.onclick = () => showNotificationDetail(entry)
    list.append(button)
  }
  updateUnreadIndicators()
  $("#notifications-read-all").disabled = !localNotices.some(entry => !entry.read)
}
notificationsPanel.addEventListener("beforetoggle", (event) => {
  if (event.newState !== "open")
    return
  if (!$("#official-page").classList.contains("hidden")) {
    $$("dialog.course-side-dialog[open]").forEach(dialog => dialogTransitions.closeNow(dialog))
    syncOfficialOverlays(true)
  }
})
notificationsPanel.addEventListener("toggle", async (event) => {
  notificationsButton.setAttribute("aria-expanded", String(event.newState === "open"))
  if (event.newState === "closed" && !$("#official-page").classList.contains("hidden")) {
    const animations = notificationsPanel.getAnimations()
    await Promise.allSettled(animations.map(animation => animation.finished))
  }
  syncOfficialOverlays()
})
$("#notifications-read-all").onclick = () => {
  markNoticesRead(null)
  renderNotices()
}

const interactionToggle = $("#interaction-toggle")
const interactionPanel = $("#room-interaction")
let interactionPinned = false
let interactionClose
function setRoomInteraction(visible) {
  clearTimeout(interactionClose)
  // The interaction panel can cover the room header, and fullscreen hides it.
  // Keep one retry control in the visible header, including at high DPI.
  const retry = $("#room-reconnect")
  const header = visible
    ? interactionPanel.querySelector(".section-heading")
    : $(".room-top")
  if (retry.parentElement !== header)
    header.append(retry)
  interactionToggle.setAttribute("aria-expanded", String(visible))
  interactionPanel.inert = !visible
  interactionPanel.classList.toggle("is-open", visible)
  if (!visible)
    interactionPinned = false
}
function dismissRoomInteractionSoon() {
  if (!interactionPinned)
    interactionClose = setTimeout(setRoomInteraction, 180, false)
}
interactionToggle.onclick = () => {
  interactionPinned = !interactionPinned
  setRoomInteraction(interactionPinned)
}
interactionToggle.onpointerenter = (event) => {
  if (event.pointerType === "mouse")
    setRoomInteraction(true)
}
interactionToggle.onpointerleave = dismissRoomInteractionSoon
interactionPanel.onpointerenter = () => clearTimeout(interactionClose)
interactionPanel.onpointerleave = dismissRoomInteractionSoon
document.addEventListener("click", (event) => {
  if (interactionPanel.inert)
    return
  const path = event.composedPath()
  if (
    path.includes(interactionPanel)
    || path.some(node => node.matches?.(".select-menu[data-anchor^=\"classroom-\"]"))
  ) {
    interactionPinned = true
    clearTimeout(interactionClose)
    return
  }
  if (path.includes(interactionToggle))
    return
  setRoomInteraction(false)
})
document.addEventListener("keydown", (event) => {
  if (
    !event.defaultPrevented
    && event.key === "Escape"
    && interactionPanel.classList.contains("is-open")
    && !document.querySelector("dialog[open]")
  ) {
    event.preventDefault()
    setRoomInteraction(false)
    interactionToggle.focus()
  }
})

let classroomFullscreen = false
let fullscreenImmersiveTimer
const fullscreenGuide = $("#fullscreen-guide")
function dismissFullscreenGuide() {
  if (!fullscreenGuide.open || fullscreenGuide.classList.contains("closing"))
    return
  dismissAnimated("#fullscreen-guide")
}
fullscreenGuide.onclick = dismissFullscreenGuide
fullscreenGuide.addEventListener("cancel", (event) => {
  event.preventDefault()
  dismissFullscreenGuide()
})
function applyClassroomFullscreen(enabled) {
  if (classroomFullscreen === enabled)
    return
  classroomFullscreen = enabled
  document.documentElement.classList.toggle("classroom-fullscreen", enabled)
  document.documentElement.classList.toggle("fullscreen-awaiting-pointer", enabled)
  clearTimeout(fullscreenImmersiveTimer)
  document.documentElement.classList.remove("fullscreen-immersive")
  if (enabled) {
    fullscreenImmersiveTimer = setTimeout(() => {
      if (classroomFullscreen)
        document.documentElement.classList.add("fullscreen-immersive")
    }, 700)
  }
  const toggle = $("#fullscreen-toggle")
  toggle.title = enabled ? "退出全屏" : "全屏"
  toggle.setAttribute("aria-label", toggle.title)
  $("#follow-label").textContent = enabled ? "跟随" : "跟随老师"
  setRoomInteraction(false)
  if (enabled && state.lesson && !settings.fullscreenGuideSeen) {
    showAnimated("#fullscreen-guide")
    saveSettings({ fullscreenGuideSeen: true })
  }
  if (!enabled) {
    dismissFullscreenGuide()
    const currentPage = $("#thumbnails [aria-current=page]")
    if (currentPage)
      revealSlideNumber($("#thumbnails"), currentPage)
  }
}
document.addEventListener(
  "pointermove",
  (event) => {
    if (
      classroomFullscreen
      && event.pointerType !== "touch"
      && (event.movementX || event.movementY)
    ) {
      document.documentElement.classList.remove("fullscreen-awaiting-pointer")
    }
  },
  { passive: true },
)
async function setClassroomFullscreen(enabled) {
  if (window.pojingDesktop?.setClassroomFullscreen) {
    await window.pojingDesktop.setClassroomFullscreen(enabled)
  }
  else if (enabled) {
    await document.documentElement.requestFullscreen()
  }
  else if (document.fullscreenElement) {
    await document.exitFullscreen()
  }
}
window.pojingDesktop?.onClassroomFullscreen?.((enabled) => {
  applyClassroomFullscreen(enabled)
  if (enabled && !state.lesson)
    setClassroomFullscreen(false).catch(error => toast(error.message))
})
document.addEventListener("fullscreenchange", () =>
  applyClassroomFullscreen(document.fullscreenElement === document.documentElement))
document.addEventListener(
  "keydown",
  (event) => {
    if (!classroomFullscreen || event.key !== "Escape")
      return
    event.preventDefault()
    event.stopImmediatePropagation()
    setClassroomFullscreen(false).catch(error => toast(error.message))
  },
  { capture: true },
)
$("#room-tools").onclick = () => showAnimated("#room-tools-dialog")
$("#room-tools-close").onclick = () => dismissAnimated("#room-tools-dialog")
$("#room-tools-dialog").addEventListener("cancel", (event) => {
  event.preventDefault()
  dismissAnimated("#room-tools-dialog")
})
window.pojingMotion.attachOutsideDismiss($("#room-tools-dialog"), () =>
  dismissAnimated("#room-tools-dialog"))
function toggleClassroomFullscreen() {
  setClassroomFullscreen(!classroomFullscreen).catch(error => toast(error.message))
}
$("#fullscreen-toggle").onclick = toggleClassroomFullscreen
const slideStage = $("#slide-stage")
let touchStart = null
let ignoreSlideClickUntil = 0
let wheelDistance = 0
let wheelTurnedAt = 0
function slideHit(event) {
  const image = slideStage.lastElementChild?.querySelector("img")
  if (!image?.naturalWidth)
    return null
  const box = image.getBoundingClientRect()
  const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight)
  const width = image.naturalWidth * scale
  const height = image.naturalHeight * scale
  const x = box.left + (box.width - width) / 2
  const y = box.top + (box.height - height) / 2
  return event.clientX >= x
    && event.clientX <= x + width
    && event.clientY >= y
    && event.clientY <= y + height
    ? { x, width }
    : null
}
slideStage.addEventListener("pointerdown", (event) => {
  if (
    event.pointerType !== "touch"
    || !event.isPrimary
    || !interactionPanel.inert
    || !slideHit(event)
  ) {
    return
  }
  touchStart = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    frame: slideStage.lastElementChild,
    page,
    offset: 0,
  }
})
slideStage.addEventListener("pointermove", (event) => {
  if (
    !touchStart
    || event.pointerId !== touchStart.id
    || touchStart.frame !== slideStage.lastElementChild
    || touchStart.page !== page
    || !state.lesson
  ) {
    return
  }
  const x = event.clientX - touchStart.x
  const y = event.clientY - touchStart.y
  if (!touchStart.dragging) {
    if (Math.abs(x) < 8 || Math.abs(x) <= Math.abs(y) * 1.3)
      return
    touchStart.dragging = true
    slideStage.setPointerCapture(event.pointerId)
    touchStart.frame.getAnimations().forEach(animation => animation.cancel())
    touchStart.frame.classList.remove("slide-dissolving")
    if (slideStage.firstElementChild !== touchStart.frame)
      slideStage.firstElementChild.remove()
  }
  const atEdge = x > 0
    ? page === 0
    : page >= state.lesson.slides.length - 1
  touchStart.offset
    = Math.sign(x) * Math.min(Math.abs(x) * (atEdge ? 0.24 : 1), slideStage.clientWidth * 0.8)
  touchStart.frame.dataset.dragOffset = touchStart.offset
  touchStart.frame.style.transform = `translateX(${touchStart.offset}px)`
})
function finishSlideDrag(event, allowTurn) {
  if (!touchStart || event.pointerId !== touchStart.id)
    return
  const { frame, offset, dragging, page: from } = touchStart
  const distance = event.clientX - touchStart.x
  touchStart = null
  if (!dragging)
    return
  ignoreSlideClickUntil = Date.now() + 350
  if (
    allowTurn
    && frame === slideStage.lastElementChild
    && from === page
    && Math.abs(distance) >= 45
    && goToSlide(page - Math.sign(distance))
  ) {
    return
  }
  delete frame.dataset.dragOffset
  frame.style.transform = ""
  if (offset && frame.isConnected && !reducedMotion()) {
    frame.animate([
      { transform: `translateX(${offset}px)` },
      { transform: "translateX(0)" },
    ], {
      duration: 180,
      easing: "ease-out",
    })
  }
}
slideStage.addEventListener("pointerup", event => finishSlideDrag(event, true))
slideStage.addEventListener("pointercancel", event => finishSlideDrag(event, false))
slideStage.addEventListener("lostpointercapture", event => finishSlideDrag(event, false))
slideStage.addEventListener("click", (event) => {
  if (
    !interactionPanel.inert
    || Date.now() < ignoreSlideClickUntil
    || !state.lesson?.slides?.length
    || event.defaultPrevented
  ) {
    return
  }
  const area = slideHit(event)
  if (!area)
    return
  const step = event.clientX < area.x + area.width / 2
    ? -1
    : 1
  goToSlide(page + step)
})
slideStage.addEventListener(
  "wheel",
  (event) => {
    if (
      !classroomFullscreen
      || event.ctrlKey
      || !event.deltaY
      || Math.abs(event.deltaY) < Math.abs(event.deltaX)
      || !slideHit(event)
    ) {
      return
    }
    event.preventDefault()
    const now = Date.now()
    const step = Math.sign(event.deltaY)
    if (now - wheelTurnedAt < 260)
      return
    if (Math.sign(wheelDistance) !== step)
      wheelDistance = 0
    wheelDistance += event.deltaY * (event.deltaMode === 1
      ? 16
      : event.deltaMode === 2
        ? 80
        : 1)
    if (Math.abs(wheelDistance) >= 36) {
      wheelDistance = 0
      wheelTurnedAt = now
      goToSlide(page + step)
    }
  },
  { passive: false },
)
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || document.querySelector("dialog[open]:not(.closing)"))
    return
  if (
    $("#room").classList.contains("hidden")
    || $("#classroom").classList.contains("hidden")
    || event.target.closest?.(
      "input,textarea,select,[contenteditable],#room-interaction,[popover],.select-trigger",
    )
  ) {
    return
  }
  const step = event.key === "ArrowLeft"
    ? -1
    : event.key === "ArrowRight"
      ? 1
      : 0
  if (step && goToSlide(page + step))
    event.preventDefault()
})
