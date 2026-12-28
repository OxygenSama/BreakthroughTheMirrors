"use strict"

const { createHash, createPublicKey, verify } = require("node:crypto")
const { MAX_UPDATE_BYTES } = require("./release-asset.cjs")
const { parseVersion } = require("./release-check.cjs")

// Fixed signature, bounded manifest, then an ASAR. Only the publisher signs.
// The signature covers the product, exact target and SHA-256 of the entire ASAR.
const MAGIC = Buffer.from("PJUPD01\n")
const OFFSET = MAGIC.length + 4 + 64
const MAX_HEADER = OFFSET + 2048
const digest = bytes => createHash("sha256").update(bytes).digest("hex")
function versionOf(value) {
  return parseVersion(value)?.version === value && typeof value === "string"
    ? value
    : ""
}
const issue = code => Object.assign(new Error("无法应用此更新"), { code })

// The side-by-side application reuses the base runtime and native credential
// helper. Dependency changes require a matching base installation.
function runtimeId(lock, nativeSource, electron) {
  const modules = Object.entries(lock.packages)
    .filter(([name, p]) => name && !p.dev)
    .map(([name, p]) => [name, p.version, p.integrity])
    .sort(([a], [b]) => (a < b
      ? -1
      : a > b
        ? 1
        : 0))
  return digest(
    JSON.stringify({
      abi: 1,
      electron,
      modules,
      vault: digest(nativeSource),
    }),
  )
}

function manifest({ version, runtime, bytes }) {
  if (
    !versionOf(version)
    || !/^[0-9a-f]{64}$/.test(runtime)
    || !Buffer.isBuffer(bytes)
    || !bytes.length
    || bytes.length > MAX_UPDATE_BYTES - MAX_HEADER
  ) {
    throw issue("asset")
  }
  return Buffer.from(
    JSON.stringify({
      product: "site.pojing.desktop",
      format: 1,
      platform: "win32",
      arch: "x64",
      version,
      runtime,
      size: bytes.length,
      sha256: digest(bytes),
    }),
  )
}

function headerFor(data, signature) {
  if (signature.length !== 64 || !data.length || data.length > MAX_HEADER - OFFSET)
    throw issue("asset")
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([MAGIC, length, signature, data])
}

function splitPackage(file) {
  if (
    !Buffer.isBuffer(file)
    || file.length <= OFFSET
    || file.length > MAX_UPDATE_BYTES
    || !file.subarray(0, MAGIC.length).equals(MAGIC)
  ) {
    throw issue("asset")
  }
  const n = OFFSET + file.readUInt32BE(MAGIC.length)
  if (n <= OFFSET || n > MAX_HEADER || n >= file.length)
    throw issue("asset")
  return {
    header: file.subarray(0, n),
    bytes: file.subarray(n),
  }
}

function verifyPackage({ header, bytes }, { version, runtime, publicKey }) {
  if (
    !Buffer.isBuffer(header)
    || header.length <= OFFSET
    || header.length > MAX_HEADER
    || !header.subarray(0, MAGIC.length).equals(MAGIC)
    || header.readUInt32BE(MAGIC.length) !== header.length - OFFSET
  ) {
    throw issue("asset")
  }
  const data = header.subarray(OFFSET)
  let ok = false
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      type: "spki",
      format: "der",
    })
    ok
      = key.asymmetricKeyType === "ed25519"
        && verify(null, data, key, header.subarray(OFFSET - 64, OFFSET))
  }
  catch {}
  if (!ok)
    throw issue("signature")
  let info
  try {
    info = JSON.parse(data.toString("utf8"))
  }
  catch {
    throw issue("asset")
  }
  if (info?.version !== version || !versionOf(version))
    throw issue("integrity")
  if (info.runtime !== runtime)
    throw issue("runtime")
  if (!manifest({ version, runtime, bytes }).equals(data))
    throw issue("integrity")
  return info
}

module.exports = {
  manifest,
  headerFor,
  splitPackage,
  verifyPackage,
  versionOf,
  issue,
  runtimeId,
  MAX_HEADER,
}
