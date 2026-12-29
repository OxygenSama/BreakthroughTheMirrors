const { spawnSync } = require("node:child_process")
const path = require("node:path")

const runKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"

// Electron only enumerates items targeting this executable. Before claiming a
// new name, check that another installation isn't already using it.
function nameInUse(name) {
  const reg = path.win32.join(process.env.SystemRoot, "System32", "reg.exe")
  const result = spawnSync(reg, ["query", runKey, "/v", name], {
    windowsHide: true,
    stdio: "ignore",
    timeout: 3000,
  })
  return result.status !== 1
}

function createStartup({ app, installed, execPath, developmentRoot, isOccupied = nameInUse }) {
  const development = developmentRoot != null
  const validRoot
    = typeof developmentRoot === "string"
      && path.win32.isAbsolute(developmentRoot)
      && path.win32.parse(developmentRoot).root.length > 1
      && !/["\x00-\x1F]/.test(developmentRoot)
  // Only an unambiguous installed build or an explicit checkout may edit Run.
  if ((installed && development) || (!installed && !validRoot)) {
    return {
      read: () => null,
      set: () => null,
    }
  }
  const name = development ? "BreakthroughTheMirrorsDev" : "BreakthroughTheMirrors"
  // Electron 45 quotes each Windows argument. Literal quotes would reach the app.
  const positional = development
    ? [developmentRoot]
    : []
  const command = {
    path: execPath,
    args: [...positional, "--autostart"],
  }
  function lookup() {
    // openAtLogin only checks the AppUserModelID, which differs from our Run value.
    const { launchItems } = app.getLoginItemSettings(command)
    const item = launchItems.find(
      entry => entry.scope === "user" && entry.name.toLowerCase() === name.toLowerCase(),
    )
    if (!item)
      return undefined
    // Chromium may omit switches, but the checkout path must always match.
    const args = item.args.at(-1) === "--autostart"
      ? item.args.slice(0, -1)
      : item.args
    if (
      item.path.toLowerCase() !== execPath.toLowerCase()
      || args.length !== positional.length
      || args.some((arg, i) => arg.toLowerCase() !== positional[i].toLowerCase())
    ) {
      throw new Error("启动项已被占用")
    }
    return item.enabled
  }
  function read() {
    try {
      return lookup() === true
    }
    catch {
      return null
    }
  }
  function set(enabled) {
    if (typeof enabled !== "boolean")
      return null
    const current = lookup()
    if ((current === true) === enabled)
      return enabled
    if (current === undefined && isOccupied(name))
      throw new Error("启动项已被占用")
    app.setLoginItemSettings({
      ...command,
      name,
      openAtLogin: enabled,
      enabled: true,
    })
    if (read() !== enabled)
      throw new Error("未能修改开机启动")
    return enabled
  }
  return { read, set }
}
module.exports = { createStartup }
