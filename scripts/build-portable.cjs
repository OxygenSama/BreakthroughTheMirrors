"use strict"

const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { runtimeId } = require("../lib/update-package.cjs")
const { audit } = require("./audit-source.cjs")
const { appFiles } = require("./build-update.cjs")

const root = path.resolve(__dirname, "..")
const product = "BreakthroughTheMirrors"
const executable = `${product}.exe`
const lockName = "package-lock.json"
const native = "native/Vault.cs"

function write(dir, name, data) {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data, { flag: "wx" })
}

// Install into an empty directory. Never copy the developer's node_modules,
// Electron profile, existing vault binary or unpacked runtime into distribution files.
function prepareTools(tools, contents, electron) {
  for (const name of [
    "package.json",
    lockName,
    native,
    "scripts/prepare-vault.cjs",
    "electron/app.ico",
    "electron/prepare-runtime.cjs",
  ])
    write(tools, name, contents.get(name))
  const npm
    = process.env.npm_execpath
      || path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
  if (!path.isAbsolute(npm) || !fs.existsSync(npm))
    throw new Error("请通过 npm.cmd run build:portable 或 build:installer 运行")
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(?:npm_config_)?electron_(?:override_dist_path|use_remote_checksums|install_arch|install_platform)$/i.test(
        key,
      )
    ) {
      delete env[key]
    }
  }
  const options = {
    cwd: tools,
    env,
    windowsHide: true,
    stdio: "inherit",
  }
  execFileSync(
    process.execPath,
    [
      npm,
      "ci",
      "--include=dev",
      "--include=optional",
      "--ignore-scripts",
      "--no-bin-links",
      "--no-audit",
      "--no-fund",
      "--prefer-offline",
    ],
    options,
  )
  // Electron verifies the runtime ZIP against the checksums from its locked npm package.
  execFileSync(process.execPath, ["electron/prepare-runtime.cjs", "--distribution"], options)
  const runtime = path.join(tools, "node_modules/electron/dist")
  const version = fs.readFileSync(path.join(runtime, "version"), "utf8").trim().replace(/^v/, "")
  if (version !== electron)
    throw new Error("Electron 运行环境与锁文件不一致")
  return runtime
}

function copyDependencies(tools, app, lock) {
  // Resolve nested packages individually. Copying an entire dependency tree
  // could include a development-only child or npm's generated lock file.
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (!name || pkg.dev)
      continue
    if (
      name.split("/").some(part => part === ".." || part === ".")
      || !/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(
        name,
      )
    ) {
      throw new Error("依赖路径无效")
    }
    const source = path.join(tools, name)
    if (
      !fs.existsSync(source)
      && pkg.optional
      && ((pkg.os && !pkg.os.includes(process.platform))
        || (pkg.cpu && !pkg.cpu.includes(process.arch)))
    ) {
      continue
    }
    const metadata = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8"))
    if (metadata.version !== pkg.version)
      throw new Error(`依赖版本不一致 ${name}`)
    fs.cpSync(source, path.join(app, name), {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter(file) {
        if (fs.lstatSync(file).isSymbolicLink())
          throw new Error("不支持依赖中的符号链接")
        return !/^(?:node_modules|\.git|\.github|\.npmrc|tests?|examples?)$|\.(?:map|d\.ts)$/i.test(
          path.basename(file),
        )
      },
    })
  }
}

async function prepareDistribution(tmp, contents, { portable = false } = {}) {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("请使用 Windows x64 环境打包")
  const lock = JSON.parse(contents.get(lockName))
  const electron = lock.packages["node_modules/electron"].version
  const tools = path.join(tmp, "tools")
  const app = path.join(tmp, "app")
  const folder = path.join(tmp, product)
  const runtime = prepareTools(tools, contents, electron)
  fs.cpSync(runtime, folder, {
    recursive: true,
    filter: file => !["electron.exe", "resources"].includes(path.basename(file)),
  })
  for (const file of [executable, "LICENSE", "LICENSES.chromium.html"]) {
    if (!fs.statSync(path.join(folder, file)).isFile())
      throw new Error("运行环境不完整")
  }
  // The runtime's LICENSE belongs to Electron. Keep both notices available.
  write(folder, "LICENSE-pojing.txt", contents.get("LICENSE"))
  const files = appFiles(contents)
  for (const file of [lockName, native]) files.set(file, contents.get(file))
  for (const [file, data] of files) write(app, file, data)
  fs.copyFileSync(path.join(tools, "electron/vault.exe"), path.join(app, "electron/vault.exe"))
  copyDependencies(tools, app, lock)

  const asar = await import("@electron/asar")
  const archive = path.join(folder, "resources/app.asar")
  // The portable flag belongs to the launcher, not to an update payload.
  fs.mkdirSync(path.dirname(archive), { recursive: true })
  if (portable)
    write(folder, "resources/portable", "1")
  await asar.createPackageWithOptions(app, archive, { unpack: "{*.node,app.ico,vault.exe}" })
  for (const [file, data] of files) {
    if (!asar.extractFile(archive, path.normalize(file)).equals(data))
      throw new Error(`打包后文件不一致 ${file}`)
  }
  for (const file of ["electron/app.ico", "electron/vault.exe"]) {
    if (
      !fs
        .readFileSync(path.join(`${archive}.unpacked`, file))
        .equals(fs.readFileSync(path.join(app, file)))
    ) {
      throw new Error(`解包资源不匹配 ${file}`)
    }
  }
  return {
    folder,
    runtime: runtimeId(lock, contents.get(native), electron),
  }
}

async function buildPortable(output) {
  const contents = audit()
  const { version } = JSON.parse(contents.get("package.json"))
  const name = `${product}-${version}-win-x64.zip`
  const target = path.join(output, name)
  if (fs.existsSync(target))
    throw new Error("同版本 ZIP 已存在，请先核对文件")
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pj-portable-"))
  try {
    const { runtime } = await prepareDistribution(tmp, contents, { portable: true })
    const tar = path.join(process.env.SystemRoot, "System32/tar.exe")
    execFileSync(tar, ["-a", "-cf", name, product], {
      cwd: tmp,
      windowsHide: true,
      stdio: "inherit",
    })
    const marker = execFileSync(tar, ["-xOf", name, `${product}/resources/portable`], {
      cwd: tmp,
      windowsHide: true,
      encoding: "utf8",
    })
    if (marker !== "1")
      throw new Error("免安装包标记检查失败")
    fs.mkdirSync(output, { recursive: true })
    fs.copyFileSync(path.join(tmp, name), target, fs.constants.COPYFILE_EXCL)
    console.log("免安装包已生成", name, "runtimeId", runtime)
    return target
  }
  finally {
    if (
      path.dirname(tmp) === path.resolve(os.tmpdir())
      && /^pj-portable-[a-z0-9]{6}$/i.test(path.basename(tmp))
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
  buildPortable(path.join(root, "dist")).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
module.exports = { buildPortable, prepareDistribution, product }
