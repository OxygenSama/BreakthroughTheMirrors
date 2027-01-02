const fs = require("node:fs")
const path = require("node:path")
const { NtExecutable, NtExecutableResource } = require("pe-library")
const { Data, Resource } = require("resedit")
const { prepareVault } = require("../scripts/prepare-vault.cjs")

prepareVault()
const runtime = require("electron")

const target = path.join(path.dirname(runtime), "BreakthroughTheMirrors.exe")
const iconPath = path.join(__dirname, "app.ico")
const inputs = [
  runtime,
  iconPath,
  __filename,
  require.resolve("../package.json"),
]
const existing = fs.statSync(target, { throwIfNoEntry: false })
const distribution = process.argv.includes("--distribution")

function lockedForDevRestart() {
  if (
    distribution || process.platform !== "win32" || !process.argv.includes("--restart-dev")
    || !existing?.isFile() || !existing.size
  ) {
    return false
  }

  // A Windows rename reports EPERM for both locks and denied access. A non-truncating
  // open reports EBUSY for a mapped image, which can still forward a restart request.
  let fd
  try {
    fd = fs.openSync(target, "r+")
  }
  catch (error) {
    if (error.code === "EBUSY")
      return true
    throw error
  }
  fs.closeSync(fd)
  return false
}

const refresh = distribution || !existing || inputs.some(file => fs.statSync(file).mtimeMs > existing.mtimeMs)
if (refresh && !lockedForDevRestart()) {
  const executable = NtExecutable.from(fs.readFileSync(runtime), { ignoreCert: true })
  const resources = NtExecutableResource.from(executable)
  const icon = Data.IconFile.from(fs.readFileSync(iconPath))
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    1,
    1033,
    icon.icons.map(item => item.data),
  )

  const [version] = Resource.VersionInfo.fromEntries(resources.entries)
  const language = { lang: 1033, codepage: 1200 }
  const release = require("../package.json").version
  version.setFileVersion(release, language.lang)
  version.setProductVersion(release, language.lang)
  version.setStringValues(language, {
    ...version.getStringValues(language),
    ...(distribution
      ? { CompanyName: "破镜" }
      : {}),
    FileDescription: distribution ? "破镜" : "破镜 开发版",
    ProductName: distribution ? "破镜" : "破镜 开发版",
    InternalName: "BreakthroughTheMirrors",
    OriginalFilename: path.basename(target),
  })
  version.outputToResourceEntries(resources.entries)
  resources.outputResource(executable)

  const staged = `${target}.${process.pid}.tmp`
  try {
    const content = Buffer.from(executable.generate())
    const unchanged = existing && fs.readFileSync(target).equals(content)
    if (!unchanged) {
      fs.writeFileSync(staged, content)
      fs.renameSync(staged, target)
    }
  }
  finally {
    fs.rmSync(staged, { force: true })
  }
}
module.exports = target
