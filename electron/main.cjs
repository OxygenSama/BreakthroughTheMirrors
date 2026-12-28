const fs = require("node:fs")
const path = require("node:path")
const {
  app,
  BrowserWindow,
  safeStorage,
  dialog,
  ipcMain,
  clipboard,
  Tray,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  powerSaveBlocker,
  Notification,
} = require("electron")
const { createLogger } = require("../lib/logger.cjs")
const { createSettingsStore, desktopPreferences } = require("../lib/settings-store.cjs")
const notice = require("../public/notice.js")
const { createServer } = require("../server.cjs")
const { canvasColor, createGlassController } = require("./glass.cjs")
const { createStartup } = require("./startup.cjs")
const { initialWindowBounds, fitWindowBounds } = require("./window-layout.cjs")
const { packaged, port, speechFolder, appId } = require("../lib/runtime.cjs").desktopMode(app)
// The installer and a development checkout own different Windows login items.
const installed = packaged && !fs.existsSync(path.join(process.resourcesPath, "portable"))
module.exports = function startDesktop({
  settingsDirectory,
  updateStore,
  boot,
  rolledBack = false,
}) {
  let local
  let window
  let tray
  let updates
  let desktopAlerts
  let glassController
  let official
  let log
  let settingsStore
  let rememberWindowSize
  let officialCookie = ""
  let quitting = false
  let homeworkPowerBlocker = null
  function readSystemDark() {
    try {
      return /AppsUseLightTheme\s+REG_DWORD\s+0x0/.test(
        require("node:child_process").execFileSync(
          "reg.exe",
          [
            "query",
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
            "/v",
            "AppsUseLightTheme",
          ],
          { encoding: "utf8", windowsHide: true },
        ),
      )
    }
    catch {
      return nativeTheme.shouldUseDarkColors
    }
  }
  function restoreWindow() {
    window?.setSkipTaskbar(false)
    if (window?.isMinimized())
      window.restore()
    window?.show()
    window?.focus()
  }
  function sendToTray() {
    window?.setSkipTaskbar(true)
    window?.hide()
  }
  let desktopLoaded = false
  let activated = false
  let restart
  const dev
    = !packaged
      && require("../scripts/dev-restart.cjs").createDevRestart({
        project: app.getAppPath(),
        args: process.argv.slice(1),
        canRestart: () => desktopLoaded && activated && !quitting && window && !window.isDestroyed(),
        restart: options => restart(options),
      })
  const quitGuard = require("./quit-guard.cjs").createQuitGuard({
    getWindow: () => (desktopLoaded && activated
      ? window
      : null),
    quit: () => app.quit(),
    async confirmDiscard(target) {
      restoreWindow()
      const result = await dialog.showMessageBox(target, {
        type: "warning",
        title: "退出破镜",
        message: "对话草稿尚未保存",
        detail: "请先完成输入并检查保存状态。现在退出可能丢失最近输入的内容。",
        buttons: ["返回检查", "仍然退出"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return result.response === 1
    },
  })
  app.on("second-instance", (_event, args, _directory, data) => {
    if (dev && dev.handle(data))
      return
    if (!args.includes("--autostart"))
      restoreWindow()
  })
  app
    .whenReady()
    .then(async () => {
      log = createLogger({
        rootDir: settingsDirectory,
        version: require("../package.json").version,
      })
      log.write("app.start", {
        mode: installed
          ? "installed"
          : packaged ? "portable" : "source",
      })
      const storageRoots = [settingsDirectory]
      if (packaged)
        storageRoots.push(path.join(app.getPath("appData"), "pojing"))
      const legacyDesktopFiles = storageRoots.map(directory =>
        path.join(directory, "desktop-preferences.json"),
      )
      settingsStore = createSettingsStore({
        directory: settingsDirectory,
        onError: (error) => {
          log.error(error)
          window?.webContents.send("settings-save-error")
        },
        legacyDesktopFiles,
      })
      if (packaged) {
        require("../lib/credential-migration.cjs").migrateCredentials(
          settingsDirectory,
          storageRoots,
        )
      }
      let desktopPrefs = settingsStore.desktop
      activated = desktopPreferences(desktopPrefs, {}).noticeAccepted
      const { version, releaseChannel } = require("../package.json")
      const windowTitle = packaged
        ? "破镜"
        : `破镜 ${version} 开发版`
      const iconPath = packaged
        ? path.join(process.resourcesPath, "app.asar.unpacked", "electron", "app.ico")
        : path.join(__dirname, "app.ico")
      const appIcon = nativeImage.createFromPath(iconPath)
      if (process.platform === "win32") {
        const link = packaged
          ? "ready"
          : require("./dev-notification-link.cjs").ensureDevNotificationLink({
              app,
              shell: require("electron").shell,
              execPath: process.execPath,
              iconPath,
              appId,
              Notification,
            })
        const transport = require("./error-notifications.cjs").createErrorNotifications({
          Notification: ["ready", "created"].includes(link)
            ? Notification
            : null,
          appIcon,
          windowTitle,
          onClick: () => {
            if (!quitting && window && !window.isDestroyed())
              restoreWindow()
          },
          onFailure: (reason) => {
            if (quitting || !["failed", "unsupported"].includes(reason))
              return
            log.write("notification.unavailable", { status: reason })
            tray?.displayBalloon({
              title: windowTitle,
              content: "操作失败，请返回破镜查看详情。",
              iconType: "warning",
            })
          },
        })
        desktopAlerts = require("./error-alerts.cjs").createDesktopAlerts({
          transport,
          development: !packaged,
        })
      }
      ipcMain.on("runtime-info", (event) => {
        event.returnValue = {
          updates: true,
          version,
          preview: releaseChannel === "preview",
          development: !packaged,
          windowTitle,
          openHomework: dev && dev.openHomework,
        }
      })
      ipcMain.on("initial-user-settings", (event) => {
        event.returnValue = settingsStore.ui
      })
      ipcMain.handle("save-user-settings", (_event, value) => {
        if (value?.fullscreenGuideSeen === true && !settingsStore.ui.fullscreenGuideSeen) {
          settingsStore.setUI({ fullscreenGuideSeen: true })
          settingsStore.flush()
        }
        return settingsStore.setUI(value)
      })
      ipcMain.handle("notice-accept", (event, noticeVersion, licenseVersion) => {
        const frame = event.senderFrame
        if (
          !window
          || event.sender !== window.webContents
          || !frame
          || frame !== window.webContents.mainFrame
          || frame.parent
          || new URL(frame.url).origin !== origin
        ) {
          throw new Error("请在主窗口确认协议。")
        }
        desktopPrefs = settingsStore.acceptNotice(noticeVersion, licenseVersion)
        if (!activated) {
          local.activate()
          activated = true
          if (desktopLoaded)
            updates?.start()
        }
        log.write("notice.accept", { notice_version: notice.version })
        return { accepted: true }
      })
      const startup = createStartup({
        app,
        installed,
        execPath: process.execPath,
        developmentRoot:
          !installed && !packaged && process.platform === "win32"
            ? app.getAppPath()
            : undefined,
      })
      ipcMain.handle("desktop-preferences", () => {
        const enabled = startup.read()
        return desktopPreferences(
          { ...desktopPrefs, startup: enabled },
          {
            canSetStartup: enabled !== null,
            systemDark: readSystemDark(),
          },
        )
      })
      ipcMain.handle("save-desktop-preferences", (_event, value) => {
        // Older renderers echoed the entire preferences form for unrelated changes.
        if (typeof value.startup === "boolean" && Object.keys(value).length === 1) {
          const enabled = startup.set(value.startup)
          if (enabled === null)
            throw new Error("当前版本不支持开机自启动")
          desktopPrefs.startup = enabled
        }
        if (typeof value.autoLogin === "boolean")
          desktopPrefs.autoLogin = value.autoLogin
        if (value.closeAction) {
          desktopPrefs.closeAction = value.closeAction === "quit"
            ? "quit"
            : "minimize"
          desktopPrefs.closePromptSeen = true
        }
        settingsStore.setDesktop(desktopPrefs)
        settingsStore.flush()
      })
      ipcMain.handle("window-appearance", (_event, value) => glassController.update(value))
      ipcMain.handle("window-control", (_event, action) => {
        log.write("window.control", { action })
        if (action === "quit") {
          app.quit()
        }
        else if (action === "minimize") {
          window.setSkipTaskbar(false)
          window.minimize()
        }
        else if (action === "maximize") {
          if (window.isMaximized())
            window.unmaximize()
          else window.maximize()
        }
        else if (action === "close") {
          window.close()
        }
      })
      ipcMain.handle("classroom-fullscreen", (event, enabled) => {
        if (
          typeof enabled !== "boolean"
          || event.sender !== window?.webContents
          || (enabled && !local.state().lesson)
        ) {
          return
        }
        window.setFullScreen(enabled)
      })
      ipcMain.handle("confirm-window-close", (_event, action) => {
        if (!activated)
          return app.quit()
        desktopPrefs.closeAction = action === "quit"
          ? "quit"
          : "minimize"
        desktopPrefs.closePromptSeen = true
        settingsStore.setDesktop(desktopPrefs)
        settingsStore.flush()
        if (desktopPrefs.closeAction === "quit")
          app.quit()
        else sendToTray()
      })
      const vault = require("../lib/credential-store.cjs").createCredentialStore({
        helper: packaged
          ? path.join(process.resourcesPath, "app.asar.unpacked/electron/vault.exe")
          : path.join(require("../lib/runtime.cjs").base, "electron", "vault.exe"),
        legacyProfiles: storageRoots,
        legacyDecrypt: buffer => safeStorage.decryptString(buffer),
      })
      const chatClipboard = require("./chat-clipboard.cjs").createChatClipboard(require("electron"))
      ipcMain.handle("chat-copy-text", (_event, text) => chatClipboard.copyText(text))
      ipcMain.handle("chat-copy-image", (_event, data) => chatClipboard.copyImage(data))
      ipcMain.handle("classroom-paste-image", (event) => {
        if (event.sender !== window?.webContents || event.senderFrame?.parent)
          throw new Error("无法读取剪贴板")
        const image = clipboard.readImage()
        if (image.isEmpty())
          throw new Error("剪贴板里没有图片")
        const { width, height } = image.getSize()
        if (width * height > 32_000_000)
          throw new Error("图片尺寸过大")
        const png = image.toPNG()
        if (png.length > 12 * 1024 * 1024)
          throw new Error("单张图片不能超过 12 MB")
        return new Uint8Array(png)
      })
      const slideDirectory = () =>
        path.isAbsolute(desktopPrefs.slideDirectory || "")
          ? desktopPrefs.slideDirectory
          : app.getPath("desktop")
      ipcMain.handle("slide-download-folder", async (_event, choose) => {
        if (choose === true) {
          const result = await dialog.showOpenDialog(window, {
            title: "选择课件保存目录",
            defaultPath: slideDirectory(),
            properties: ["openDirectory", "createDirectory"],
          })
          if (!result.canceled && result.filePaths[0]) {
            const selected = path.resolve(result.filePaths[0])
            const desktop = path.resolve(app.getPath("desktop"))
            const isDesktop
              = process.platform === "win32"
                ? selected.toLowerCase() === desktop.toLowerCase()
                : selected === desktop
            desktopPrefs.slideDirectory = isDesktop ? "" : selected
            settingsStore.setDesktop({ slideDirectory: desktopPrefs.slideDirectory })
            settingsStore.flush()
          }
        }
        return slideDirectory()
      })
      ipcMain.handle("export-slides", async (_event, selection) => {
        const { lesson } = local.state()
        if (
          !lesson
          || lesson.id !== selection?.lessonId
          || lesson.presentationId !== selection?.presentationId
        ) {
          throw new Error("当前课件已切换，请重新下载")
        }
        const exporter = require("./slide-export.cjs")
        const decodeImage = buffer => nativeImage.createFromBuffer(buffer)
        return exporter.exportSlides({
          lesson,
          directory: slideDirectory(),
          decodeImage,
        })
      })
      const file = path.join(settingsDirectory, "model-config.enc")
      const config = vault.load(file)
      const sessionFile = path.join(settingsDirectory, "rain-session.enc")
      const savedSession = vault.load(sessionFile)
      const avatarFile = id =>
        path.join(
          settingsDirectory,
          `avatar-${require("node:crypto").createHash("sha256").update(id).digest("hex")}.enc`,
        )
      const accountAvatar = require("../lib/account-avatar.cjs").createAccountAvatar({
        load: id => vault.load(avatarFile(id)),
        save: (id, data) => vault.save(avatarFile(id), data),
        download: url =>
          require("../lib/chat-images.cjs").resolveAvatar(url, (...args) =>
            require("electron").net.fetch(...args)),
        prepare(data) {
          const image = nativeImage.createFromDataURL(data)
          if (image.isEmpty())
            return null
          const { width, height } = image.getSize()
          const picture
            = Math.max(width, height) <= 128
              ? image
              : image.resize(width >= height
                  ? { width: 128 }
                  : { height: 128 })
          return picture.toDataURL()
        },
      })
      const observedExamFile = path.join(settingsDirectory, "observed-classroom-exams.enc")
      const homeworkFile = path.join(settingsDirectory, "homework-jobs.enc")
      const discoveryFile = path.join(settingsDirectory, "homework-discovery.enc")
      const speechCacheFile = path.join(settingsDirectory, "speech-transcripts.enc")
      const speechCache = vault.load(speechCacheFile) || {}
      const speech = require("../lib/speech.cjs").createSpeech({
        speechFolder,
        decodeAudio: require("./audio-decoder.cjs").decodeAudio,
        directory: path.join(settingsDirectory, "speech-runtime"),
        cache: {
          scope: () => local?.state().profile?.id || "",
          get: key => speechCache[key],
          set: (key, text) => {
            speechCache[key] = text
            vault.save(speechCacheFile, speechCache)
          },
        },
      })
      const persistHomework = (jobs) => {
        vault.save(homeworkFile, jobs)
        const owner = local?.state().profile?.id
        const needed = jobs.some(
          j =>
            j.owner === owner
            && [
              "starting",
              "preparing",
              "answering",
              "saving",
              "waiting",
              "submitting",
            ].includes(
              j.status,
            ),
        )
        if (needed && homeworkPowerBlocker === null)
          homeworkPowerBlocker = powerSaveBlocker.start("prevent-app-suspension")
        if (!needed && homeworkPowerBlocker !== null) {
          powerSaveBlocker.stop(homeworkPowerBlocker)
          homeworkPowerBlocker = null
        }
      }
      const desktopFetch = (url, options) => require("electron").net.fetch(String(url), options)
      local = createServer({
        deferActivation: !activated,
        log,
        desktopAlerts,
        accountAvatar,
        slideFetch: desktopFetch,
        publicSourceFetch: desktopFetch,
        classroomSearch: (query, options) =>
          require("../lib/web-search.cjs").search(query, { ...options, fetcher: desktopFetch }),
        getOfficialExamSession: (course, exam) => official?.activeExamSession(course, exam),
        getOfficialCookie: origin => require("./official.cjs").readOfficialCookie(origin),
        chatHistory: require("../lib/chat-history.cjs").createChatHistory({
          directory: path.join(settingsDirectory, "chat-history"),
          vault,
        }),
        observedExams: vault.load(observedExamFile) || [],
        onObservedExams: value => vault.save(observedExamFile, value),
        getAutomationSettings: () => settingsStore.ui,
        speech,
        homeworkJobs: vault.load(homeworkFile) || [],
        onHomeworkJobs: persistHomework,
        homeworkDiscovery: vault.load(discoveryFile) || [],
        onHomeworkDiscovery: value => vault.save(discoveryFile, value),
        port,
        aiConfig: config,
        aiOwnerId: savedSession?.profile?.id,
        savedSession: desktopPrefs.autoLogin ? savedSession : null,
        onSession: (value) => {
          officialCookie = value?.cookie || ""
          if (!value) {
            vault.remove(sessionFile)
            return official?.clear()
          }
          vault.save(sessionFile, value)
        },
        onAIConfig: (value) => {
          if (!value) {
            vault.remove(file)
            return
          }
          vault.save(file, value)
        },
      })
      const origin = await local.start()
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const initialMode = settingsStore.ui.appearance || "system"
      const initialDark = initialMode === "dark" || (initialMode === "system" && readSystemDark())
      window = new BrowserWindow({
        icon: appIcon,
        show: !process.argv.includes("--autostart"),
        skipTaskbar: process.argv.includes("--autostart"),
        frame: false,
        backgroundColor: canvasColor(initialDark),
        ...initialWindowBounds(display.workArea, desktopPrefs.windowSize),
        title: windowTitle,
        webPreferences: {
          devTools: false,
          preload: path.join(__dirname, "preload.cjs"),
          backgroundThrottling: false,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      })
      window.setMenu(null)
      desktopAlerts?.bind(ipcMain, window, origin)
      {
        const { powerMonitor, shell } = require("electron")
        updates = require("./updates.cjs").bindUpdates({
          ipcMain,
          powerMonitor,
          shell,
          window,
          origin,
          directory: app.getPath("userData"),
          currentVersion: require("../package.json").version,
          fetcher: desktopFetch,
          canUpdate: () => activated,
          updateStore,
          restart: validate => restart({ validate, forUpdate: true }),
          onSaveError: () => window?.webContents.send("settings-save-error"),
        })
      }
      require("./text-menu.cjs").attachTextMenu(window.webContents, window)
      window.on("enter-full-screen", () => window.webContents.send("classroom-fullscreen", true))
      window.on("leave-full-screen", () => window.webContents.send("classroom-fullscreen", false))
      window.webContents.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || input.key !== "Escape" || !window.isFullScreen())
          return
        event.preventDefault()
        window.setFullScreen(false)
      })
      rememberWindowSize = () => {
        if (!activated || !window || window.isDestroyed())
          return
        const { width, height } = window.getNormalBounds()
        desktopPrefs.windowSize = { width, height }
        settingsStore.setDesktop({ windowSize: desktopPrefs.windowSize })
      }
      window.on("resized", rememberWindowSize)

      let windowDisplayId = display.id
      let lastWindowBounds = window.getBounds()
      let displayFitTimer
      function fitWindowToDisplay(keepPreviousSize = false) {
        if (!window || window.isDestroyed() || window.isMaximized() || window.isFullScreen())
          return
        const current = window.getBounds()
        const target = screen.getDisplayMatching(current)
        const requested = keepPreviousSize
          ? { ...lastWindowBounds, x: current.x, y: current.y }
          : current
        windowDisplayId = target.id
        const { minWidth, minHeight, ...bounds } = fitWindowBounds(requested, target.workArea)
        lastWindowBounds = bounds
        window.setMinimumSize(minWidth, minHeight)
        if (Object.keys(bounds).some(key => bounds[key] !== current[key]))
          window.setBounds(bounds)
      }
      function trackWindowDisplay() {
        if (!window || window.isDestroyed() || window.isMaximized() || window.isFullScreen())
          return
        const current = window.getBounds()
        if (!displayFitTimer && screen.getDisplayMatching(current).id === windowDisplayId) {
          lastWindowBounds = current
          return
        }
        // Windows can emit several move and resize events while changing monitor DPI.
        clearTimeout(displayFitTimer)
        displayFitTimer = setTimeout(() => {
          displayFitTimer = undefined
          fitWindowToDisplay(true)
        }, 100)
      }
      window.on("move", trackWindowDisplay)
      window.on("resize", trackWindowDisplay)
      window.on("unmaximize", () => fitWindowToDisplay())
      window.on("leave-full-screen", () => fitWindowToDisplay())
      screen.on("display-metrics-changed", () => fitWindowToDisplay())
      screen.on("display-removed", () => fitWindowToDisplay())
      official = require("./official.cjs").officialCourses(
        window,
        () => officialCookie,
        url => local.observeExamUrl(url).catch(error => log.error(error)),
        (id, activity) => local.examSession(id, activity),
        () => local.state().rainOrigin,
      )
      ipcMain.handle("official-open", async (_event, value) => {
        const started = Date.now()
        try {
          const result = await official.open(value)
          log.write("course.open", { status: "success", duration_ms: Date.now() - started })
          return result
        }
        catch (error) {
          log.write("course.open", { status: "failure", duration_ms: Date.now() - started })
          log.error(error)
          throw error
        }
      })
      ipcMain.handle("official-bounds", (_event, value) => official.resize(value))
      ipcMain.handle("official-hide", () => official.hide())
      ipcMain.handle("official-show", (_event, value) => {
        official.show(value)
      })
      nativeTheme.on("updated", () =>
        window?.webContents.send("system-theme", nativeTheme.shouldUseDarkColors))
      glassController = createGlassController(window, nativeTheme)
      tray = new Tray(appIcon)
      tray.setToolTip(windowTitle)
      tray.on("balloon-click", restoreWindow)
      if (rolledBack)
        desktopAlerts?.report("update-install")
      restart = require("./restart.cjs").createRestart({
        app,
        getWindow: () => window,
        canRestart: () => !quitGuard.busy() && local.canRestart(),
        flush: () => settingsStore?.flush(),
        args: dev
          ? dev.args
          : process.argv.slice(1),
        quit: quitGuard.finish,
        onError: (error) => {
          desktopAlerts?.report("application", "once")
          log?.error(error)
          dialog.showErrorBox("无法重新启动", "保存当前会话失败，请稍后重试")
        },
      })
      require("./tray-menu.cjs").bindTrayMenu({
        tray,
        screen,
        menu: Menu.buildFromTemplate([
          { label: "打开破镜", click: restoreWindow },
          {
            label: "重新启动",
            click: async () => {
              if ((await restart()).error === "busy")
                dialog.showMessageBox(window, { message: "当前仍有任务，请完成后再重启。" })
            },
          },
          { type: "separator" },
          {
            label: "退出破镜",
            click: () => app.quit(),
          },
        ]),
      })
      tray.on("double-click", restoreWindow)
      tray.on("click", restoreWindow)
      window.on("close", (event) => {
        if (quitting)
          return
        event.preventDefault()
        if (!activated)
          return app.quit()
        if (!desktopPrefs.closePromptSeen) {
          window.webContents.send("close-requested")
          return
        }
        if (desktopPrefs.closeAction === "minimize")
          sendToTray()
        else app.quit()
      })
      const terms = {
        agreement: "https://www.xuetangx.com/mobile-app/private-url?platform=ykt&key=user_protocol",
        privacy: "https://www.xuetangx.com/mobile-app/private-url?platform=ykt&key=secret_url",
      }
      ipcMain.handle("open-terms", (_event, kind) => {
        if (!terms[kind])
          throw new Error("链接无效")
        return require("electron").shell.openExternal(terms[kind])
      })
      window.webContents.setWindowOpenHandler(({ url }) => {
        try {
          const target = new URL(url)
          if (
            ["https:", "http:"].includes(target.protocol)
            && !target.username
            && !target.password
          ) {
            require("electron")
              .shell
              .openExternal(target.href)
              .catch(error => log.error(error))
          }
        }
        catch {}
        return { action: "deny" }
      })
      window.webContents.on("will-navigate", (event, url) => {
        if (new URL(url).origin !== origin)
          event.preventDefault()
      })
      window.webContents.on("console-message", (details) => {
        if (details.level === "error") {
          let file = "unknown"
          try {
            file = path.basename(new URL(details.sourceId).pathname)
          }
          catch {}
          log.write("renderer.error", { file, line: details.lineNumber })
        }
      })
      window.webContents.on("render-process-gone", (_event, _details) => {
        if (!quitting)
          desktopAlerts?.report("application", "once")
        log.error({ name: "Error" }, { source: "renderer" })
        dialog.showErrorBox("破镜页面异常", "页面进程已退出，请重新打开破镜。")
      })
      window.webContents.on("did-fail-load", () =>
        log.error({ name: "Error" }, { source: "renderer" }))
      await window.loadURL(origin)
      if (boot?.trial) {
        const loaded = await window.webContents.executeJavaScript(
          "Promise.resolve(window.pojingApplicationReady).then(value=>value===true)",
        )
        if (!loaded)
          throw new Error("更新页面未能启动，请重新打开破镜以恢复上一版本。")
        updateStore.healthy()
      }
      desktopLoaded = true
      if (dev)
        dev.ready(window.webContents, activated)
      if (activated)
        updates?.start()
      log.write("app.ready")
      if (!process.argv.includes("--autostart")) {
        window.show()
        window.focus()
      }
      window.on("closed", () => {
        window = null
        app.quit()
      })
    })
    .catch((error) => {
      log?.error(error, { source: "startup" })
      desktopAlerts?.report("application", "once")
      dialog.showErrorBox("破镜启动失败", error.message)
      app.quit()
    })
  process.on("uncaughtExceptionMonitor", error => log?.error(error, { source: "uncaught" }))
  app.on("before-quit", (event) => {
    if (!quitGuard.beforeQuit(event))
      return
    quitting = true
    updates?.stop()
    desktopAlerts?.clear()
    try {
      rememberWindowSize?.()
      settingsStore?.flush()
    }
    catch (error) {
      log?.error(error)
    }
    log?.write("app.quit")
    local?.server.closeAllConnections()
    local?.server.close()
  })
}
