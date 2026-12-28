const fs = require("node:fs")
const path = require("node:path")

const files = new Set([
  "main.cjs",
  "preload.cjs",
  "official.cjs",
  "glass.cjs",
  "logger.cjs",
  "server.cjs",
  "platform.cjs",
  "connections.cjs",
  "account-connections.cjs",
  "courses.cjs",
  "homework.cjs",
  "homework-runner.cjs",
  "exam-client.cjs",
  "speech.cjs",
  "ai-policy.js",
  "form-validation.js",
  "ai.cjs",
  "app.js",
  "ui-motion.js",
  "acrylic.js",
  "chat-view.js",
  "chat-progress.js",
  "homework-paper.js",
  "paper-answers.cjs",
  "speech-deployment.js",
  "speech-deployment.cjs",
  "activity-client.cjs",
  "local-service.cjs",
  "selects.js",
  "notice.js",
  "window-layout.cjs",
  "settings.js",
  "settings-store.cjs",
  "credential-migration.cjs",
  "credential-store.cjs",
])
function number(value) {
  return Number.isFinite(value)
    ? value
    : null
}
function choice(values) {
  return value => (values.includes(value)
    ? value
    : "unknown")
}
function route(value) {
  return typeof value === "string"
    && /^\/api\/(?:bootstrap|state|events|account\/avatar|classroom\/(?:danmu|contribution)|courses(?:\/pin)?|homework(?:\/(?:jobs|start|begin|adopt|generate|submit|preview|manual|answers|history|explanation|retry|target|cancel))?|speech-deployment|lessons|notifications\/detail|shutdown|logout|enter|checkin|presentation|leave|answer|room\/refresh|login\/(?:cancel|poll|qr)|session\/check|ai\/(?:config|test|delete|select|solve|source-icon|chats(?:\/save)?|chat(?:-(?:attachment|stream|image|slide|title))?))$/.test(
      value,
    )
    ? value
    : "unknown"
}
function frame(value) {
  const match
    = /^\s*at\s.*?[\\/](?<file>[\w.-]+\.(?:cjs|js)):(?<line>\d{1,6}):(?<column>\d{1,6})\)?$/.exec(
      value,
    )?.groups
  return match && files.has(match.file)
    ? `${match.file}:${match.line}:${match.column}`
    : null
}
function httpCode(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : null
}
const systemCodes = new Set([
  "EACCES",
  "EPERM",
  "ENOENT",
  "EADDRINUSE",
  "ECONNRESET",
  "ETIMEDOUT",
])
function errorCode(value) {
  return value === -1 || systemCodes.has(value)
    ? value
    : httpCode(value)
}
const schema = {
  "app.start": {
    mode: choice([
      "installed",
      "portable",
      "source",
      "server",
    ]),
  },
  "app.ready": {},
  "app.quit": {},
  "notice.accept": { notice_version: number },
  "window.control": {
    action: choice([
      "quit",
      "minimize",
      "maximize",
      "close",
    ]),
  },
  "api.complete": {
    route,
    method: choice(["GET", "POST"]),
    status: httpCode,
    duration_ms: number,
    code: errorCode,
    live_count: number,
    joined_count: number,
    course_log_count: number,
    search_status: choice([
      "no-query",
      "searching",
      "reading",
      "found",
      "unverified",
      "empty",
      "failed",
    ]),
  },
  "course.open": {
    status: choice(["success", "failure"]),
    duration_ms: number,
  },
  "renderer.error": {
    file: value => (files.has(value)
      ? value
      : "unknown"),
    line: number,
  },
  "runtime.error": {
    source: choice([
      "startup",
      "main",
      "server",
      "renderer",
      "uncaught",
    ]),
    name: choice([
      "Error",
      "TypeError",
      "RangeError",
      "ReferenceError",
      "SyntaxError",
      "URIError",
      "PlatformError",
    ]),
    code: errorCode,
    frames: value => (Array.isArray(value)
      ? value
      : []).map(frame).filter(Boolean).slice(0, 8),
  },
}
function createLogger({ rootDir, version, now = () => new Date() } = {}) {
  const directory = path.join(rootDir, "log")
  fs.mkdirSync(directory, { recursive: true })
  const appVersion
    = typeof version === "string" && /^\d+\.\d+\.\d+(?:-preview)?$/.test(version)
      ? version
      : "unknown"
  function write(event, data = {}) {
    if (typeof event !== "string" || !Object.hasOwn(schema, event))
      return false
    const time = now().toISOString()
    const record = {
      time,
      version: appVersion,
      level: event.endsWith(".error")
        ? "error"
        : event === "api.complete" && data.status >= 400
          ? "warn"
          : "info",
      event,
    }
    for (const [key, clean] of Object.entries(schema[event])) {
      if (data[key] !== undefined)
        record[key] = clean(data[key])
    }
    try {
      fs.appendFileSync(
        path.join(directory, `${time.slice(0, 10)}.jsonl`),
        `${JSON.stringify(record)}\n`,
        "utf8",
      )
      return true
    }
    catch {
      console.error("破镜日志写入失败")
      return false
    }
  }
  function error(error, { source = "main" } = {}) {
    return write("runtime.error", {
      source,
      name: error?.name,
      code: error?.code,
      frames: String(error?.stack || "")
        .split("\n")
        .slice(1),
    })
  }
  return { directory, write, error }
}
module.exports = { createLogger }
