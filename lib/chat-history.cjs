const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { cleanSavedReply } = require("./chat-tool-markup.cjs")
const { httpMessage } = require("./model-response.cjs")

const LIMIT = 100 * 1024 * 1024
function cleanMessage(message) {
  const reply = cleanSavedReply(message)
  if (reply.role !== "assistant" || typeof reply.error !== "string")
    return reply
  // Older chat records may contain an echoed request or a JSON parser excerpt.
  const http = /^模型接口返回 HTTP (\d{3})[：:]/.exec(reply.error)
  if (http) {
    return {
      ...reply,
      error: httpMessage(Number(http[1])),
    }
  }
  if (reply.error === "terminated")
    return { ...reply, error: "模型回复中断，未收到完整内容" }
  if (reply.error === "fetch failed")
    return { ...reply, error: "模型连接失败" }
  if (reply.error === "The operation was aborted due to timeout")
    return { ...reply, error: "模型响应超时" }
  if (/^Unexpected (?:token|number|string|end of JSON)|is not valid JSON$/.test(reply.error))
    return { ...reply, error: "模型接口未返回 JSON" }
  return reply
}
function cleanThreads(threads) {
  return threads.map(thread => ({
    ...thread,
    messages: thread.messages.map(cleanMessage),
  }))
}
function validate(threads) {
  if (!Array.isArray(threads) || threads.length > 200)
    throw new Error("最多保存 200 个会话")
  const ids = new Set()
  for (const t of threads) {
    if (
      !t
      || typeof t.id !== "string"
      || t.id.length > 100
      || ids.has(t.id)
      || typeof t.title !== "string"
      || t.title.length > 200
      || !Array.isArray(t.messages)
      || t.messages.length > 500
    ) {
      throw new Error("会话格式无效")
    }
    ids.add(t.id)
    for (const m of t.messages) {
      if (
        !m
        || !["user", "assistant"].includes(m.role)
        || typeof m.content !== "string"
        || m.content.length > 200000
      ) {
        throw new Error("消息格式无效")
      }
    }
  }
  if (Buffer.byteLength(JSON.stringify(threads)) > LIMIT)
    throw new Error("历史会话空间已满，请删除不需要的会话")
  return threads
}
function createChatHistory({ directory, vault }) {
  fs.mkdirSync(directory, { recursive: true })
  const keyFile = path.join(directory, "key.enc")
  let key
  function getKey() {
    if (key)
      return key
    if (fs.existsSync(keyFile)) {
      const stored = vault.load(keyFile)
      const decoded = Buffer.from(stored.key, "base64")
      if (decoded.length !== 32)
        throw new Error("会话密钥无效")
      key = decoded
    }
    else {
      if (fs.readdirSync(directory).some(name => /\.chat(?:\.bak)?$/.test(name)))
        throw new Error("会话密钥缺失，已有记录已保留")
      const fresh = crypto.randomBytes(32)
      vault.save(keyFile, {
        key: fresh.toString("base64"),
      })
      key = fresh
    }
    return key
  }
  const file = (owner) => {
    if (!owner)
      throw new Error("请先登录")
    return path.join(
      directory,
      `${crypto.createHash("sha256").update(String(owner)).digest("hex")}.chat`,
    )
  }
  function decode(buffer, owner) {
    const cipher = crypto.createDecipheriv("aes-256-gcm", getKey(), buffer.subarray(0, 12))
    cipher.setAAD(Buffer.from(String(owner)))
    cipher.setAuthTag(buffer.subarray(12, 28))
    return validate(
      JSON.parse(Buffer.concat([
        cipher.update(buffer.subarray(28)),
        cipher.final(),
      ]).toString()),
    )
  }
  function readSnapshot(target, owner) {
    let bytes
    try {
      bytes = fs.readFileSync(target)
    }
    catch (error) {
      if (error.code === "ENOENT")
        return {}
      throw error
    }
    try {
      return {
        bytes,
        threads: decode(bytes, owner),
      }
    }
    catch {
      return { invalid: true }
    }
  }
  return {
    load(owner) {
      const target = file(owner)
      const current = readSnapshot(target, owner)
      if (current.threads)
        return cleanThreads(current.threads)
      const backup = readSnapshot(`${target}.bak`, owner)
      if (backup.threads)
        return cleanThreads(backup.threads)
      if (current.invalid || backup.invalid)
        throw new Error("历史会话读取失败，原始记录已保留，请勿覆盖")
      return []
    },
    save(owner, threads) {
      validate(threads)
      const target = file(owner)
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv)
      cipher.setAAD(Buffer.from(String(owner)))
      const body = Buffer.concat([
        cipher.update(JSON.stringify(threads), "utf8"),
        cipher.final(),
      ])
      const current = readSnapshot(target, owner)
      if (!current.bytes) {
        const backup = readSnapshot(`${target}.bak`, owner)
        if (backup.invalid || (current.invalid && !backup.threads))
          throw new Error("历史会话读取失败，原始记录已保留，请勿覆盖")
      }
      if (current.bytes) {
        fs.writeFileSync(`${target}.bak.tmp`, current.bytes)
        fs.renameSync(`${target}.bak.tmp`, `${target}.bak`)
      }
      fs.writeFileSync(`${target}.tmp`, Buffer.concat([
        iv,
        cipher.getAuthTag(),
        body,
      ]))
      fs.renameSync(`${target}.tmp`, target)
      return { saved: true }
    },
  }
}
function memoryChatHistory() {
  const data = new Map()
  return {
    load: owner => cleanThreads(structuredClone(data.get(String(owner)) || [])),
    save(owner, threads) {
      validate(threads)
      data.set(String(owner), structuredClone(threads))
      return { saved: true }
    },
  }
}
module.exports = { createChatHistory, memoryChatHistory, validate }
