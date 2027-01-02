"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { inspect } = require("../scripts/audit-source.cjs")
const { payloadScript, compilerPath } = require("../scripts/build-installer.cjs")
const { appFiles } = require("../scripts/build-update.cjs")

const files = [
  "BreakthroughTheMirrors.exe",
  "LICENSE-pojing.txt",
  "locales/zh-CN.pak",
  "resources/app.asar",
  "resources/app.asar.unpacked/electron/vault.exe",
  "resources/app.asar.unpacked/electron/app.ico",
  "resources/app.asar.unpacked/node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node",
]
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pj-setup-test-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const file of files) {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, file.repeat(30))
  }
  return root
}

test("the installer extracts and removes the same files under the exact target directory", (t) => {
  const root = fixture(t)
  const script = payloadScript(root)
  const extracted = []
  const removed = []
  let folder
  for (const line of script.split("\r\n")) {
    const [, action, file] = line.match(/^ {2}(SetOutPath|File|Delete) "([^"]+)"$/) || []
    if (action === "SetOutPath")
      folder = file
    if (action === "File")
      extracted.push(`${folder}\\${path.win32.basename(file)}`)
    if (action === "Delete")
      removed.push(file)
  }
  const expected = files.map(file => `\${ROOT}\\${file.replaceAll("/", "\\")}`).sort()
  assert.deepEqual(extracted.sort(), expected)
  assert.deepEqual(removed.sort(), expected)
  assert.doesNotMatch(script, /RMDir\s+\/r|Delete [^\r\n]*\*/i)
  assert.ok(
    // eslint-disable-next-line no-template-curly-in-string -- NSIS 脚本里的字面量占位符
    script.indexOf("RMDir \"${ROOT}\\resources\\app.asar.unpacked\"")
    // eslint-disable-next-line no-template-curly-in-string -- NSIS 脚本里的字面量占位符
    < script.indexOf("RMDir \"${ROOT}\\resources\""),
  )
  const bytes = files.reduce((total, file) => total + fs.statSync(path.join(root, file)).size, 0)
  assert.ok(script.startsWith(`!define EstimatedSizeKiB ${Math.ceil(bytes / 1024)}\r\n`))
  assert.equal(script, payloadScript(root))
})

test("the installer rejects an incomplete app, a portable marker or NSIS variable names", (t) => {
  for (const file of ["resources/portable", "resources/PORTABLE", "untrusted-$0.dll"]) {
    const root = fixture(t)
    fs.writeFileSync(path.join(root, file), "1")
    assert.throws(() => payloadScript(root), /安装/)
  }
  const root = fixture(t)
  fs.unlinkSync(path.join(root, "resources/app.asar"))
  assert.throws(() => payloadScript(root), /不完整/)
})

test("only the audited NSIS template is allowed in source and no builder enters the update", () => {
  const template = "scripts/windows-installer.nsi"
  const bytes = fs.readFileSync(path.join(__dirname, "..", template))
  assert.deepEqual(inspect(template, bytes), [])
  assert.deepEqual(inspect("scripts/other.nsi", bytes), ["非发布文件"])
  assert.doesNotMatch(
    bytes.toString(),
    /RMDir\s+\/r|Delete [^\r\n]*\*|RequestExecutionLevel admin/i,
  )
  const names = [
    template,
    "scripts/build-installer.cjs",
    "LICENSE",
    "package.json",
    "server.cjs",
    "electron/main.cjs",
    "electron/preload.cjs",
    "public/index.html",
    "public/app.js",
    "lib/update-key.cjs",
    "lib/homework-store.cjs",
    "lib/homework-persistence.cjs",
    "lib/speech-cache.cjs",
    "electron/startup.cjs",
  ]
  const app = appFiles(new Map(names.map(name => [name, bytes])))
  assert.deepEqual([
    ...app.keys(),
  ], names.slice(2))
})

test("the installer requires an existing absolute compiler and never searches the working directory", (t) => {
  assert.throws(() => compilerPath({ NSIS_MAKENSIS: "makensis.exe" }), /NSIS/)
  assert.throws(
    () =>
      compilerPath({
        NSIS_MAKENSIS: fixture(t),
      }),
    /NSIS/,
  )
  const file = path.join(fixture(t), "BreakthroughTheMirrors.exe")
  assert.equal(compilerPath({ NSIS_MAKENSIS: file }), file)
})
