"use strict"

const assert = require("node:assert/strict")
const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

function temporaryProfile(t) {
  const root = fs.realpathSync(os.tmpdir())
  const profile = fs.mkdtempSync(path.join(root, "pojing-test-"))
  t.after(() => {
    if (
      path.dirname(fs.realpathSync(profile)) === root
      && path.basename(profile).startsWith("pojing-test-")
    ) {
      fs.rmSync(profile, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 150,
      })
    }
  })
  return profile
}

function runDesktop(profile, script, { args = [], environment = {} } = {}) {
  const env = {
    ...process.env,
    ...environment,
  }
  delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(
    require("electron"),
    [
      path.join(__dirname, script),
      `--user-data-dir=${profile}`,
      ...args,
    ],
    {
      env,
      timeout: 30000,
      windowsHide: true,
      encoding: "utf8",
    },
  )
  if (run.error)
    throw run.error
  assert.equal(run.status, 0, run.stderr || run.stdout)
}

module.exports = { temporaryProfile, runDesktop }
