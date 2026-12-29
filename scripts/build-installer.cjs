"use strict"

const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { audit } = require("./audit-source.cjs")
const { prepareDistribution, product } = require("./build-portable.cjs")

const root = path.resolve(__dirname, "..")
const template = "scripts/windows-installer.nsi"

function compilerPath(env = process.env) {
  const file
    = env.NSIS_MAKENSIS
      || path.join(env["ProgramFiles(x86)"] || env.ProgramFiles || "", "NSIS", "makensis.exe")
  if (!path.isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("请安装 NSIS 3，或将 NSIS_MAKENSIS 指向 makensis.exe 的绝对路径")
  }
  return file
}

// Emit the same explicit file list for extraction and removal. Uninstalling
// must never recurse over files placed in the installation directory later.
function payloadScript(folder) {
  const files = []
  const dirs = [""]
  let bytes = 0
  for (const dir of dirs) {
    const current = path.join(folder, dir)
    for (const entry of fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      if (!/^[@\w.-]+$/.test(entry.name) || entry.name.endsWith(".") || entry.isSymbolicLink()) {
        throw new Error("安装文件路径无效")
      }
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        dirs.push(file)
      }
      else if (entry.isFile()) {
        files.push(file)
        bytes += fs.statSync(path.join(folder, file)).size
      }
      else {
        throw new Error("安装文件类型无效")
      }
    }
  }
  const paths = files.map(file => file.replaceAll("/", "\\"))
  if (
    paths.some(file => file.toLowerCase() === "resources\\portable")
    || ![
      `${product}.exe`,
      "LICENSE-pojing.txt",
      "resources\\app.asar",
      "resources\\app.asar.unpacked\\electron\\vault.exe",
      "resources\\app.asar.unpacked\\electron\\app.ico",
    ].every(file => paths.includes(file))
  ) {
    throw new Error("安装版文件不完整或包含免安装标记")
  }
  const subdirs = dirs.map(dir => (dir
    ? `\\${dir.replaceAll("/", "\\")}`
    : ""))
  const lines = [
    `!define EstimatedSizeKiB ${Math.ceil(bytes / 1024)}`,
    `!define MaxFileLength ${Math.max(...paths.map(file => file.length))}`,
    "!macro ExtractApplication ROOT",
  ]
  let previous
  for (const file of paths) {
    const dir = file.slice(0, file.lastIndexOf("\\") + 1)
    if (dir !== previous) {
      lines.push(`  SetOutPath "\${ROOT}${dir
        ? `\\${dir.slice(0, -1)}`
        : ""}"`)
      previous = dir
    }
    lines.push(`  File "${product}\\${file}"`)
  }
  lines.push("!macroend", "!macro CheckApplication ROOT FAIL")
  for (const dir of subdirs) lines.push(`  !insertmacro CheckFolder "\${ROOT}${dir}" "\${FAIL}"`)
  lines.push("!macroend", "!macro RemoveApplication ROOT")
  for (const file of paths) lines.push(`  Delete "\${ROOT}\\${file}"`)
  for (const dir of subdirs.reverse()) lines.push(`  RMDir "\${ROOT}${dir}"`)
  lines.push("!macroend", "!macro VerifyRemoval ROOT FAIL")
  for (const file of paths) lines.push(`  IfFileExists "\${ROOT}\\${file}" \${FAIL}`)
  lines.push("!macroend", "")
  return lines.join("\r\n")
}

async function buildInstaller(output) {
  const compiler = compilerPath()
  const contents = audit()
  const { version } = JSON.parse(contents.get("package.json"))
  const name = `${product}-${version}-win-x64-Setup.exe`
  const target = path.join(output, name)
  if (fs.existsSync(target))
    throw new Error("同版本安装包已存在，请先核对文件")
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pj-installer-"))
  try {
    const { folder, runtime } = await prepareDistribution(tmp, contents)
    const source = path.basename(template)
    fs.writeFileSync(path.join(tmp, source), contents.get(template), { flag: "wx" })
    fs.writeFileSync(
      path.join(tmp, "license-ui.txt"),
      `\uFEFF${contents.get("LICENSE").toString("utf8")}`,
      { encoding: "utf16le", flag: "wx" },
    )
    fs.writeFileSync(path.join(tmp, "payload.nsh"), payloadScript(folder), { flag: "wx" })
    execFileSync(
      compiler,
      [
        "/WX",
        "/V3",
        "/INPUTCHARSET",
        "UTF8",
        `/DProductVersion=${version}`,
        `/DOutputName=${name}`,
        source,
      ],
      { cwd: tmp, windowsHide: true, stdio: "inherit" },
    )
    fs.mkdirSync(output, { recursive: true })
    fs.copyFileSync(path.join(tmp, name), target, fs.constants.COPYFILE_EXCL)
    console.log("安装包已生成", name, "runtimeId", runtime)
    return target
  }
  finally {
    if (
      path.dirname(tmp) === path.resolve(os.tmpdir())
      && /^pj-installer-[a-z0-9]{6}$/i.test(path.basename(tmp))
    ) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

if (require.main === module) {
  const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    windowsHide: true,
    encoding: "utf8",
  })
  if (dirty)
    throw new Error("请先检查并提交源码变更")
  buildInstaller(path.join(root, "dist")).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
module.exports = { buildInstaller, payloadScript, compilerPath }
