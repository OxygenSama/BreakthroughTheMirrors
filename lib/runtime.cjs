"use strict"

const { createRequire } = require("node:module")
// Updated code lives in a signed ASAR outside the base directory. Resolve
// libraries from the matching base, never from profile directories.
const path = require("node:path")

const root = path.resolve(__dirname, "..")
const base
  = process.type === "browser" && path.basename(root) === "application.asar"
    ? require("electron").app.getAppPath()
    : root

const fromBase = createRequire(path.join(base, "package.json"))

// Renaming electron.exe can make isPackaged true even when running a checkout.
function desktopMode(app) {
  const packaged = app.isPackaged && app.getAppPath().endsWith(".asar")
  return {
    packaged,
    appId: packaged ? "site.pojing.desktop" : "site.pojing.desktop.dev",
    directoryName: packaged ? "破镜" : "破镜-开发版",
    port: packaged ? 18963 : 18964,
    speechFolder: packaged ? "PojingSpeech" : "PojingSpeechDev",
  }
}
module.exports = { base, fromBase, desktopMode }
