const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { prepareVault } = require("../scripts/prepare-vault.cjs")

test(
  "Windows prepares a missing or stale vault and can force a fresh build",
  { skip: process.platform !== "win32" },
  (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pojing vault "))
    const output = path.join(directory, "vault.exe")
    t.after(() => {
      fs.rmSync(output, { force: true })
      fs.rmdirSync(directory)
    })

    assert.equal(prepareVault({ output }), output)
    const firstBuild = fs.statSync(output)
    const runVault = (operation, input) =>
      execFileSync(output, [operation], { input, encoding: "utf8", windowsHide: true })
    const input = Buffer.from("synthetic vault build test").toString("base64")
    assert.equal(runVault("unprotect", runVault("protect", input)), input)

    const source = path.resolve(__dirname, "../native/Vault.cs")
    const sourceTime = fs.statSync(source).mtimeMs
    const currentTime = new Date(Math.max(sourceTime, firstBuild.mtimeMs) + 60_000)
    fs.utimesSync(output, currentTime, currentTime)
    const current = fs.statSync(output).mtimeMs
    assert.equal(prepareVault({ output }), output)
    assert.equal(fs.statSync(output).mtimeMs, current)

    const staleTime = new Date(sourceTime - 60_000)
    fs.utimesSync(output, staleTime, staleTime)
    assert.equal(prepareVault({ output }), output)
    assert.ok(fs.statSync(output).mtimeMs >= sourceTime)

    fs.utimesSync(output, currentTime, currentTime)
    assert.equal(prepareVault({ force: true, output }), output)
    assert.ok(fs.statSync(output).mtimeMs < current)
    assert.deepEqual(fs.readdirSync(directory), ["vault.exe"])
  },
)
