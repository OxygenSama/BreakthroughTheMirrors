const { execFileSync } = require("node:child_process")
const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")

const magic = Buffer.from("POJING-DPAPI-1\n")
function createCredentialStore({ helper, legacyProfiles = [], legacyDecrypt } = {}) {
  const cache = new Map()
  let legacyKeys
  function transform(operation, value) {
    try {
      return Buffer.from(
        execFileSync(helper, [operation], {
          input: Buffer.from(value).toString("base64"),
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
          maxBuffer: 4 * 1024 * 1024,
          stdio: ["pipe", "pipe", "pipe"],
        }).trim(),
        "base64",
      )
    }
    catch {
      throw new Error("Windows 本地加密存储暂时不可用，原始凭据已保留")
    }
  }
  function keys() {
    if (legacyKeys)
      return legacyKeys
    legacyKeys = []
    for (const directory of new Set(legacyProfiles)) {
      try {
        const state = JSON.parse(fs.readFileSync(path.join(directory, "Local State"), "utf8"))
        const wrapped = Buffer.from(state.os_crypt.encrypted_key, "base64")
        if (wrapped.subarray(0, 5).toString() === "DPAPI") {
          const key = transform("unprotect", wrapped.subarray(5))
          if (key.length === 32)
            legacyKeys.push(key)
        }
      }
      catch {}
    }
    return legacyKeys
  }
  function decodeLegacy(buffer) {
    if (buffer.subarray(0, 3).toString() === "v10") {
      for (const key of keys()) {
        try {
          const cipher = crypto.createDecipheriv("aes-256-gcm", key, buffer.subarray(3, 15))
          cipher.setAuthTag(buffer.subarray(-16))
          return Buffer.concat([
            cipher.update(buffer.subarray(15, -16)),
            cipher.final(),
          ]).toString(
            "utf8",
          )
        }
        catch {}
      }
    }
    if (legacyDecrypt)
      return legacyDecrypt(buffer)
    throw new Error("已有凭据无法解密，原始文件已保留")
  }
  function save(file, value) {
    const text = JSON.stringify(value)
    if (cache.get(file) === text && fs.existsSync(file))
      return
    const encrypted = Buffer.concat([
      magic,
      transform("protect", Buffer.from(text)),
    ])
    const temporary = `${file}.tmp`
    fs.writeFileSync(temporary, encrypted)
    fs.renameSync(temporary, file)
    cache.set(file, text)
  }
  function load(file) {
    if (!fs.existsSync(file))
      return null
    const buffer = fs.readFileSync(file)
    const current = buffer.subarray(0, magic.length).equals(magic)
    const text = current
      ? transform("unprotect", buffer.subarray(magic.length)).toString("utf8")
      : decodeLegacy(buffer)
    const value = JSON.parse(text)
    if (!current) {
      const backup = `${file}.legacy`
      if (!fs.existsSync(backup))
        fs.copyFileSync(file, backup)
      save(file, value)
    }
    else {
      cache.set(file, JSON.stringify(value))
    }
    return value
  }
  function remove(file) {
    cache.delete(file)
    for (const name of [file, `${file}.legacy`]) {
      if (fs.existsSync(name))
        fs.unlinkSync(name)
    }
  }
  return { load, save, remove }
}
module.exports = { createCredentialStore }
