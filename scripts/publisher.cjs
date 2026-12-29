"use strict"

const { createPrivateKey, createPublicKey, generateKeyPairSync } = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { createCredentialStore } = require("../lib/credential-store.cjs")
const { prepareVault } = require("./prepare-vault.cjs")

const publicPath = path.resolve(__dirname, "../lib/update-key.cjs")
function credentials() {
  if (process.platform !== "win32" || !path.isAbsolute(process.env.LOCALAPPDATA || "")) {
    throw new Error("请在 Windows 的发布账户下操作")
  }
  const directory = path.join(process.env.LOCALAPPDATA, "BreakthroughTheMirrors", "Publishing")
  const file = path.join(directory, "publisher-v1.enc")
  return {
    directory,
    file,
    vault: createCredentialStore({
      helper: prepareVault(),
    }),
  }
}
function exportPublic(key) {
  return key.export({ format: "der", type: "spki" }).toString("base64")
}
function signingKey() {
  const { vault, file } = credentials()
  const value = vault.load(file)
  if (!value?.key)
    throw new Error("当前 Windows 账户没有发布密钥")
  const key = createPrivateKey({
    format: "der",
    type: "pkcs8",
    key: Buffer.from(value.key, "base64"),
  })
  if (
    key.asymmetricKeyType !== "ed25519"
    || exportPublic(createPublicKey(key)) !== require(publicPath)
  ) {
    throw new Error("发布密钥与客户端信任的公钥不匹配")
  }
  return key
}

// Explicit one-time setup. A clone must never silently replace the trust anchor.
function initialize() {
  const { directory, file, vault } = credentials()
  if (fs.existsSync(publicPath) || fs.existsSync(file))
    throw new Error("已有签名配置，未覆盖")
  fs.mkdirSync(directory, { recursive: true })
  const lock = `${file}.lock`
  const fd = fs.openSync(lock, "wx")
  try {
    if (fs.existsSync(file))
      throw new Error("已有发布密钥，未覆盖")
    const pair = generateKeyPairSync("ed25519")
    vault.save(file, {
      key: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    })
    fs.writeFileSync(
      publicPath,
      `'use strict';\n\n// Publisher verification key (Ed25519 SPKI).\nmodule.exports = '${exportPublic(
        pair.publicKey,
      )}';\n`,
      { flag: "wx" },
    )
    signingKey()
  }
  finally {
    fs.closeSync(fd)
    fs.unlinkSync(lock)
  }
}

if (require.main === module) {
  try {
    if (process.argv[2] === "--initialize")
      initialize()
    else signingKey()
    console.log("更新签名配置验证通过。")
  }
  catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
module.exports = { signingKey }
