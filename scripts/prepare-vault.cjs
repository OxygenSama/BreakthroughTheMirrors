const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")

const root = path.resolve(__dirname, "..")
const source = path.join(root, "native", "Vault.cs")
const defaultOutput = path.join(root, "electron", "vault.exe")

function prepareVault({ force = false, output = defaultOutput } = {}) {
  if (process.platform !== "win32")
    throw new Error("请在 Windows 上编译本地凭据助手")

  const sourceTime = fs.statSync(source).mtimeMs
  output = path.resolve(output)
  const isCurrent = () => {
    const existing = fs.statSync(output, { throwIfNoEntry: false })
    return existing?.isFile() && existing.size > 0 && existing.mtimeMs >= sourceTime
  }
  if (!force && isCurrent())
    return output

  const windowsDirectory = process.env.WINDIR || process.env.SystemRoot
  if (!windowsDirectory)
    throw new Error("找不到 Windows 系统目录")
  const compiler = path.join(
    windowsDirectory,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe",
  )
  const staging = fs.mkdtempSync(path.join(path.dirname(output), ".vault-"))
  const stagedVault = path.join(staging, "vault.exe")
  try {
    const args = [
      "/nologo",
      "/target:exe",
      "/r:System.Security.dll",
      `/out:${stagedVault}`,
      source,
    ]
    const result = spawnSync(compiler, args, { cwd: root, stdio: "inherit", windowsHide: true })
    if (result.error)
      throw new Error("无法运行 Windows .NET Framework C# 编译器", { cause: result.error })
    if (result.status !== 0)
      throw new Error("本地凭据助手编译失败")

    // A concurrent process may have completed the build while csc was running.
    if (force || !isCurrent())
      fs.renameSync(stagedVault, output)
    return output
  }
  finally {
    fs.rmSync(stagedVault, { force: true })
    fs.rmdirSync(staging)
  }
}

if (require.main === module)
  prepareVault()
module.exports = { prepareVault }
