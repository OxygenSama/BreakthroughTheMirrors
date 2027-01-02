"use strict"

const { execFileSync } = require("node:child_process")
const { sign } = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { updateAssetName } = require("../lib/release-asset.cjs")
const {
  runtimeId,
  manifest,
  headerFor,
  verifyPackage,
  splitPackage,
} = require("../lib/update-package.cjs")
const { audit } = require("./audit-source.cjs")
const { signingKey } = require("./publisher.cjs")

const root = path.resolve(__dirname, "..")

function appFiles(contents) {
  const files = new Map()
  for (const [name, bytes] of contents) {
    if (
      !/^(?:LICENSE|package\.json|server\.cjs|public\/.+|(?:lib|electron)\/[\w.-]+\.cjs|electron\/app\.ico)$/.test(
        name,
      )
    ) {
      continue
    }
    if (/^electron\/(?:launch|prepare-runtime|dev-notification-link)\.cjs$/.test(name))
      continue
    files.set(name, bytes)
  }
  for (const name of [
    "LICENSE",
    "package.json",
    "server.cjs",
    "electron/main.cjs",
    "electron/preload.cjs",
    "public/index.html",
    "public/app.js",
    "lib/update-key.cjs",
    "lib/homework-persistence.cjs",
    "lib/homework-store.cjs",
    "lib/speech-cache.cjs",
  ]) {
    if (!files.has(name))
      throw new Error("更新资源不完整")
  }
  return files
}

async function archive(contents) {
  const { createPackage } = await import("@electron/asar")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pj-publish-"))
  try {
    const source = path.join(dir, "app")
    const target = path.join(dir, "app.asar")
    for (const [name, bytes] of appFiles(contents)) {
      const file = path.join(source, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, bytes, { flag: "wx" })
    }
    await createPackage(source, target)
    return fs.readFileSync(target)
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function bundle(bytes, { version, runtime, key, publicKey }) {
  const data = manifest({ version, runtime, bytes })
  const file = Buffer.concat([
    headerFor(data, sign(null, data, key)),
    bytes,
  ])
  verifyPackage(splitPackage(file), { version, runtime, publicKey })
  return file
}

async function build() {
  const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    windowsHide: true,
    encoding: "utf8",
  })
  if (dirty)
    throw new Error("请先检查并提交源码变更")
  // Package the exact audited Git objects, never the working directory.
  const contents = audit()
  const { version } = JSON.parse(contents.get("package.json"))
  const lock = JSON.parse(contents.get("package-lock.json"))
  const runtime = runtimeId(
    lock,
    contents.get("native/Vault.cs"),
    lock.packages["node_modules/electron"].version,
  )
  const key = signingKey()
  const bytes = await archive(contents)
  const data = bundle(bytes, {
    version,
    runtime,
    key,
    publicKey: require("../lib/update-key.cjs"),
  })
  const name = updateAssetName(version)
  const dir = path.join(root, "dist")
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, name)
  if (fs.existsSync(target)) {
    if (!fs.readFileSync(target).equals(data))
      throw new Error("同版本已有不同更新包，请先核对版本号")
  }
  else {
    fs.writeFileSync(target, data, { flag: "wx" })
  }
  console.log(`更新包已签名并通过校验  dist/${name}`)
}

if (require.main === module) {
  build().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
module.exports = { appFiles, archive, bundle }
