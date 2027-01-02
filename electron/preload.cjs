const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("pojingDesktop", {
  copyChatText: text => ipcRenderer.invoke("chat-copy-text", text),
  readClassroomImage: () => ipcRenderer.invoke("classroom-paste-image"),
  copyChatImage: data => ipcRenderer.invoke("chat-copy-image", data),
  exportSlides: selection => ipcRenderer.invoke("export-slides", selection),
  slideDownloadFolder: choose => ipcRenderer.invoke("slide-download-folder", choose),
  runtimeInfo: ipcRenderer.sendSync("runtime-info"),
  updateStatus: () => ipcRenderer.invoke("updates-status"),
  enableUpdates: enabled => ipcRenderer.invoke("updates-enable", enabled),
  enableAutoInstall: enabled => ipcRenderer.invoke("updates-auto-install", enabled),
  checkUpdates: () => ipcRenderer.invoke("updates-check"),
  installUpdate: version => ipcRenderer.invoke("updates-install", version),
  confirmUpdateOffer: version => ipcRenderer.invoke("updates-offered", version),
  restartForUpdate: () => ipcRenderer.invoke("updates-restart"),
  openRelease: () => ipcRenderer.invoke("updates-open"),
  onUpdateChange: (callback) => {
    const listener = (_event, state, notify) => callback(state, notify)
    ipcRenderer.on("updates-changed", listener)
    return () => ipcRenderer.removeListener("updates-changed", listener)
  },
  initialSettings: ipcRenderer.sendSync("initial-user-settings"),
  reportError: (code, failed = true, ref) => {
    try {
      ipcRenderer.send("desktop-error-state", code, failed, ref)
    }
    catch {}
  },
  onSettingsError: callback => ipcRenderer.on("settings-save-error", callback),
  saveUserSettings: value => ipcRenderer.invoke("save-user-settings", value),
  openCourse: value => ipcRenderer.invoke("official-open", value),
  courseBounds: value => ipcRenderer.invoke("official-bounds", value),
  showCourse: value => ipcRenderer.invoke("official-show", value),
  hideCourse: () => ipcRenderer.invoke("official-hide"),
  onSystemTheme: callback => ipcRenderer.on("system-theme", (_event, dark) => callback(dark)),
  onCloseRequested: (callback) => {
    ipcRenderer.on("close-requested", callback)
    return () => ipcRenderer.removeListener("close-requested", callback)
  },
  acceptNotice: (noticeVersion, licenseVersion) =>
    ipcRenderer.invoke("notice-accept", noticeVersion, licenseVersion),
  openTerms: kind => ipcRenderer.invoke("open-terms", kind),
  confirmClose: action => ipcRenderer.invoke("confirm-window-close", action),
  appearance: value => ipcRenderer.invoke("window-appearance", value),
  control: action => ipcRenderer.invoke("window-control", action),
  setClassroomFullscreen: enabled => ipcRenderer.invoke("classroom-fullscreen", enabled),
  onClassroomFullscreen: callback =>
    ipcRenderer.on("classroom-fullscreen", (_event, enabled) => callback(enabled)),
  preferences: () => ipcRenderer.invoke("desktop-preferences"),
  savePreferences: value => ipcRenderer.invoke("save-desktop-preferences", value),
})
