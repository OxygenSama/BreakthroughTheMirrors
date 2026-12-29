"use strict"

const assert = require("node:assert/strict")
const { generateKeyPairSync } = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createUpdateStore } = require("../lib/update-store.cjs")
const { inspect } = require("../scripts/audit-source.cjs")
const { archive, bundle } = require("../scripts/build-update.cjs")
const { temporaryProfile, runDesktop } = require("./fixtures/desktop.cjs")

test(
  "a signed application starts from ASAR in a separate Windows Electron process",
  { skip: process.platform !== "win32" },
  async (t) => {
    const profile = temporaryProfile(t)
    const root = path.resolve(__dirname, "..")
    const contents = new Map()
    function include(name) {
      const data = fs.readFileSync(path.join(root, name))
      if (!inspect(name, data).length)
        contents.set(name, data)
    }
    for (const name of [
      "LICENSE",
      "package.json",
      "server.cjs",
      "electron/app.ico",
    ]) include(name)
    for (const folder of [
      "lib",
      "electron",
      "public",
      "public/assets/fonts",
    ]) {
      const files = fs.readdirSync(path.join(root, folder), { withFileTypes: true })
      for (const file of files) {
        if (file.isFile() && /\.(?:cjs|css|js|html|woff2|txt|md)$/.test(file.name))
          include(`${folder}/${file.name}`)
      }
    }
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const options = {
      root: path.join(profile, "updates"),
      baseVersion: "0.0.0",
      runtime: "a".repeat(64),
      publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    }
    const version = require("../package.json").version
    const store = createUpdateStore(options)
    store.start()
    store.install(
      version,
      bundle(await archive(contents), { ...options, key: privateKey, version }),
    )
    runDesktop(profile, "check-update.cjs", {
      environment: {
        PROJECT_UPDATE_OPTIONS: JSON.stringify(options),
      },
    })
    const boot = createUpdateStore(options).start()
    assert.equal(boot.version, version)
    assert.equal(boot.trial, false)
    assert(boot.archive.endsWith(".asar"))
  },
)
