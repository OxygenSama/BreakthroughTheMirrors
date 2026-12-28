const { WebContentsView, session } = require("electron")
const { DEFAULT_ORIGIN, rainOrigin } = require("../lib/rain-node.cjs")
const { courseOffset } = require("../public/ui-motion.js")
// The native viewer and session recovery share this persistent partition.
// Serialize only storage access. A slow page or exam lookup must not block logout.
let storageQueue = Promise.resolve()
let needsClear = false
let storageGeneration = 0
function withStorage(operation) {
  const result = storageQueue.then(operation)
  storageQueue = result.catch(() => {})
  return result
}
function officialCourses(
  window,
  getCookie,
  onActivityUrl = () => {},
  getExamSession = () => null,
  getOrigin = () => DEFAULT_ORIGIN,
) {
  let view
  let attached = false
  let loadedCookie = ""
  let targetBounds
  let activeCourse = ""
  let ready = false
  let wantsVisible = false
  let revision = 0
  let timer
  const storage = session.fromPartition("persist:pojing-official")
  let currentOrigin = DEFAULT_ORIGIN
  const allowed = url =>
    require("./official-navigation.cjs").allowedOfficialNavigation(url, currentOrigin)
  function detach() {
    clearTimeout(timer)
    if (view && attached) {
      window.contentView.removeChildView(view)
      attached = false
    }
  }
  function attach() {
    if (view && ready && wantsVisible && !attached) {
      window.contentView.addChildView(view)
      attached = true
    }
  }
  function resize(b) {
    if (!view || !b)
      return
    const [width, height] = window.getContentSize()
    const x = Math.min(Math.max(64, Math.round(Number(b.x) || 80)), width - 1)
    const y = Math.min(Math.max(42, Math.round(Number(b.y) || 130)), height - 1)
    targetBounds = {
      x,
      y,
      width: Math.max(1, Math.min(Math.round(Number(b.width) || 1), width - x)),
      height: Math.max(1, Math.min(Math.round(Number(b.height) || 1), height - y)),
    }
    view.setBounds(targetBounds)
  }
  function reveal(motion, request) {
    attach()
    if (!attached || !targetBounds)
      return
    const start = Number(motion?.start) || Date.now()
    const duration = Math.max(0, Math.min(500, Number(motion?.duration) || 0))
    const distance = Math.max(0, Math.min(24, Number(motion?.distance) || 0))
    const frame = () => {
      if (request !== revision || !attached || !view)
        return
      const elapsed = Date.now() - start
      const offset = Math.round(courseOffset(elapsed, duration, distance))
      view.setBounds({
        ...targetBounds,
        y: targetBounds.y + offset,
        height: Math.max(1, targetBounds.height - offset),
      })
      if (elapsed < duration)
        timer = setTimeout(frame, 16)
    }
    frame()
  }
  async function open({
    id,
    bounds,
    reveal: revealNow = true,
    unfinished = false,
    activity = null,
  }) {
    if (id && !/^\d+$/.test(id))
      throw new Error("课程编号无效")
    const cookie = getCookie()
    if (!cookie)
      throw new Error("请先登录雨课堂")
    ready = false
    detach()
    const origin = rainOrigin(getOrigin())
    if (origin !== currentOrigin) {
      const clearing = clear()
      const switchRevision = revision
      await clearing
      if (
        switchRevision !== revision
        || rainOrigin(getOrigin()) !== origin
        || getCookie() !== cookie
      ) {
        return { opened: false }
      }
      currentOrigin = origin
    }
    const request = ++revision
    const current = () =>
      request === revision && cookie === getCookie() && origin === rainOrigin(getOrigin())
    activeCourse = String(id || "")
    wantsVisible = revealNow
    const exam = activity
      ? await getExamSession(id, activity)
      : null
    if (!current())
      return { opened: false }
    if (exam && (!allowed(`${exam.origin}/exam/${exam.examId}`) || !/^\d+$/.test(exam.examId)))
      throw new Error("考试会话地址无效")
    await withStorage(async () => {
      if (!current() || (cookie === loadedCookie && !exam))
        return
      const previous = loadedCookie
      // An interrupted write cannot be reused as a complete login by the next open.
      loadedCookie = ""
      if (cookie !== previous) {
        if (!previous) {
          await storage.clearStorageData(
            needsClear
              ? undefined
              : {
                  storages: ["cookies"],
                },
          )
          needsClear = false
        }
        else {
          const names = new Set(cookie.split(";").map(part => part.split("=")[0].trim()))
          for (const part of previous.split(";")) {
            if (!current())
              return
            const name = part.split("=")[0].trim()
            if (name && !names.has(name))
              await storage.cookies.remove(origin, name)
          }
        }
        for (const part of cookie.split(";")) {
          if (!current())
            return
          const i = part.indexOf("=")
          if (i > 0) {
            await storage.cookies.set({
              url: origin,
              name: part.slice(0, i).trim(),
              value: part.slice(i + 1).trim(),
              path: "/",
              secure: true,
            })
          }
        }
      }
      if (exam) {
        for (const [name, value] of exam.cookies) {
          if (!current())
            return
          await storage.cookies.set({
            url: exam.origin,
            name,
            value,
            path: "/",
            secure: true,
            httpOnly: name !== "csrftoken",
          })
        }
      }
      if (current())
        loadedCookie = cookie
    })
    if (!current())
      return { opened: false }
    if (!view) {
      view = new WebContentsView({
        webPreferences: {
          session: storage,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      })
      view.setBorderRadius(12)
      require("./text-menu.cjs").attachTextMenu(view.webContents, window)
      view.webContents.on("will-navigate", (event, url) => {
        if (!allowed(url))
          event.preventDefault()
      })
      view.webContents.on("will-redirect", (event, url, _inPlace, isMainFrame) => {
        if (isMainFrame && !allowed(url))
          event.preventDefault()
      })
      const contents = view.webContents
      const observe = (_event, url) => {
        if (view?.webContents === contents)
          onActivityUrl(url)
      }
      contents.setWindowOpenHandler(({ url }) => {
        if (view?.webContents === contents && allowed(url))
          contents.loadURL(url)
        return { action: "deny" }
      })
      contents.on("did-frame-navigate", observe)
      contents.on("did-navigate-in-page", observe)
      contents.on("did-finish-load", () => {
        if (view?.webContents !== contents)
          return
        contents
          .insertCSS(
            "html,body,body *{-webkit-user-select:none!important;user-select:none!important}input,textarea,[contenteditable=true],[contenteditable=true] *{-webkit-user-select:text!important;user-select:text!important}",
          )
          .catch(() => {})
      })
    }
    resize(bounds)
    const contents = view.webContents
    const url = exam
      ? `${exam.origin}/exam/${exam.examId}?isFrom=2`
      : activity
        ? origin + require("./course-route.cjs").activityPath(id, activity)
        : id
          ? `${origin}/v2/web/studentLog/${id}${unfinished ? "?tab=unfinished" : ""}`
          : `${origin}/v2/web/index`
    const loading = contents.loadURL(url)
    try {
      await (activity
        ? require("../lib/homework-read.cjs").readHomeworkStep(
            loading,
            35000,
            "雨课堂试卷页面加载超时，可返回后重试",
          )
        : loading)
    }
    catch (error) {
      if (!current())
        return { opened: false }
      if (activity)
        contents.stop?.()
      throw error
    }
    if (!current())
      return { opened: false }
    contents.setAudioMuted?.(false)
    ready = true
    if (revealNow)
      reveal(null, request)
    return { opened: true }
  }
  function show(value) {
    view?.webContents.setAudioMuted?.(false)
    wantsVisible = true
    clearTimeout(timer)
    reveal(value?.motion, revision)
  }
  function hide() {
    wantsVisible = false
    if (view) {
      view.webContents.setAudioMuted?.(true)
      const pause = "document.querySelectorAll('audio,video').forEach(media=>media.pause())"
      const frames = view.webContents.mainFrame?.framesInSubtree
      if (frames?.length) {
        for (const frame of frames) {
          try {
            frame.executeJavaScript(pause).catch(() => {})
          }
          catch {}
        }
      }
      else {
        view.webContents.executeJavaScript?.(pause).catch(() => {})
      }
    }
    detach()
  }
  function suspend() {
    ++revision
    ready = false
    hide()
    const old = view
    view = null
    old?.webContents.close()
  }
  function clear() {
    storageGeneration++
    suspend()
    loadedCookie = ""
    return withStorage(async () => {
      needsClear = true
      await storage.clearStorageData()
      needsClear = false
    })
  }
  async function activeExamSession(course, examId) {
    if (
      !ready
      || activeCourse !== String(course)
      || loadedCookie !== getCookie()
      || !/^\d+$/.test(String(examId))
    ) {
      return null
    }
    const request = revision
    const urls = view?.webContents.mainFrame?.framesInSubtree || []
    for (const frame of urls) {
      if (!allowed(frame.url))
        continue
      const url = new URL(frame.url)
      if (
        url.origin === currentOrigin
        || url.pathname.split("/").filter(Boolean).slice(0, 2).join("/") !== `exam/${examId}`
      ) {
        continue
      }
      const cookies = await storage.cookies.get({ url: url.href })
      if (request !== revision || loadedCookie !== getCookie() || !cookies.length)
        return null
      return {
        origin: url.origin,
        cookies: cookies.map(({ name, value }) => [name, value]),
      }
    }
    return null
  }
  return {
    open,
    resize,
    hide,
    show,
    clear,
    suspend,
    activeExamSession,
  }
}
async function readOfficialCookie(origin) {
  const node = rainOrigin(origin)
  const generation = storageGeneration
  return withStorage(async () => {
    if (needsClear || generation !== storageGeneration)
      return ""
    const cookies = await session
      .fromPartition("persist:pojing-official")
      .cookies
      .get({ url: `${node}/` })
    if (generation !== storageGeneration)
      return ""
    return cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; ")
  })
}
module.exports = { officialCourses, readOfficialCookie }
