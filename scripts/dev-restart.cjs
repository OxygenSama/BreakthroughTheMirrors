"use strict"

const { randomBytes } = require("node:crypto")
const net = require("node:net")
const os = require("node:os")
const path = require("node:path")

// Electron delivers the request to the existing instance. Only the CLI listens,
// on a one-use local pipe, for a status from that instance or its replacement.
const command = /^--pojing-dev-(restart|launch)=(homework|default)-([a-f0-9]{32})$/
function pipe(id) {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\pojing-dev-${id}`
    : path.join(os.tmpdir(), `pojing-${id}.sock`)
}

function notify(id, status) {
  const socket = net.createConnection(pipe(id))
  socket.on("error", () => {}) // The caller may have already closed its terminal.
  socket.end(status)
}

function createDevRestart({ project, args, canRestart, restart, reply = notify }) {
  const startup = command.exec(args.find(arg => command.test(arg)) || "")
  const openHomework = startup?.[2] === "homework"
  return {
    openHomework,
    // The command is never inherited by a later tray or update restart.
    args: args.filter(arg => !command.test(arg)),
    handle(data) {
      const request = typeof data?.command === "string" && command.exec(data.command)
      if (!request || request[1] !== "restart")
        return false
      const [, , page, id] = request
      if (data.project !== project) {
        reply(id, "project")
      }
      else if (!canRestart()) {
        reply(id, "busy")
      }
      else {
        restart({ devLaunch: `--pojing-dev-launch=${page}-${id}`, validate: canRestart }).then(
          ({ error }) => {
            if (error)
              reply(id, error)
          },
          () => reply(id, "failed"),
        )
      }
      return true
    },
    async ready(contents, activated) {
      if (!startup)
        return
      const id = startup[3]
      if (!activated)
        return reply(id, "consent")
      try {
        const page = await contents.executeJavaScript(
          "Promise.resolve(window.pojingApplicationReady).then(ok => ok === true && document.querySelector('.page:not(.hidden)')?.id)",
        )
        reply(
          id,
          !page || (openHomework && page !== "homework-page")
            ? "failed"
            : openHomework
              ? "homework"
              : "ready",
        )
      }
      catch {
        reply(id, "failed")
      }
    },
  }
}

function requestRestart(launch, homework, timeoutMs = 35000) {
  const id = randomBytes(16).toString("hex")
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      let result = ""
      socket.setEncoding("utf8").setTimeout(2000, () => socket.destroy())
      socket.on("error", () => {})
      socket.on("data", (chunk) => {
        result += chunk
        if (result.length > 32)
          socket.destroy()
      })
      socket.on("end", () => finish(result))
    })
    const timer = setTimeout(finish, timeoutMs, "timeout")
    function finish(status) {
      clearTimeout(timer)
      server.close()
      if (status === "ready" || status === "homework") {
        resolve(status === "homework"
          ? "开发版已启动，已打开作业页。"
          : "开发版已启动。")
        return
      }
      const errors = {
        busy: "仍有任务、编辑内容或未保存的设置，已保留当前窗口。",
        project: "运行中的开发版来自其他目录，已保留当前窗口。",
        consent: "开发版已启动，请先阅读并确认首次使用协议。",
        timeout: "未收到开发版启动确认，请检查当前版本是否支持命令重启。",
      }
      reject(new Error(errors[status] || "开发版未能确认启动完成，请检查运行状态。"))
    }
    server.on("error", () => finish("failed"))
    server.listen(pipe(id), () => {
      try {
        launch([`--pojing-dev-restart=${homework ? "homework" : "default"}-${id}`]).once(
          "error",
          () => finish("failed"),
        )
      }
      catch {
        finish("failed")
      }
    })
  })
}

module.exports = { createDevRestart, requestRestart }
