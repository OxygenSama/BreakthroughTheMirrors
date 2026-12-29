const assert = require("node:assert/strict")
const { spawn } = require("node:child_process")
const { once } = require("node:events")
const test = require("node:test")
const { localPort } = require("../lib/local-service.cjs")
const { createServer } = require("../server.cjs")

test("browser service scripts only use a numeric local port", () => {
  assert.equal(localPort(""), 18961)
  assert.equal(localPort("29861"), 29861)
  for (const value of [
    "0",
    "-1",
    "1.5",
    "1e4",
    "4/path",
    "654321",
    "123@example.test",
  ])
    assert.throws(() => localPort(value), /PORT/)
})

test("browser stop cannot shut down an embedded desktop service", async (t) => {
  const server = createServer({ port: 0 })
  const origin = await server.start()
  t.after(() => {
    server.server.close()
    server.server.closeAllConnections()
  })
  const info = await fetch(`${origin}/api/bootstrap`).then(r => r.json())
  assert.equal(info.standalone, false)
  assert.equal(info.origin, origin)
  assert.match(info.token, /^[a-f0-9]{64}$/)
  const response = await fetch(`${origin}/api/shutdown`, {
    method: "POST",
    headers: { "X-Local-Token": info.token },
    body: "{}",
  })
  assert.equal(response.status, 404)
  assert.equal((await fetch(`${origin}/api/bootstrap`)).status, 200)
})

test(
  "the standalone server starts and stops on the configured port",
  { timeout: 12000 },
  async (t) => {
    const socket = require("node:net").createServer()
    socket.listen(0, "127.0.0.1")
    await once(socket, "listening")
    const port = socket.address().port
    await new Promise(resolve => socket.close(resolve))
    const options = {
      cwd: require("node:path").join(__dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
      },
      windowsHide: true,
    }
    const server = spawn(process.execPath, ["server.cjs"], options)
    t.after(() => {
      if (server.exitCode === null)
        server.kill()
    })
    const ended = once(server, "exit")
    await Promise.race([
      once(server.stdout, "data"),
      ended.then(() => {
        throw new Error("standalone startup failed")
      }),
    ])
    const origin = `http://127.0.0.1:${port}`
    const boot = await fetch(`${origin}/api/bootstrap`, { redirect: "error" })
    assert.equal(boot.status, 200)
    const info = await boot.json()
    assert.equal(info.app, "pojing-rain-classroom")
    assert.equal(info.origin, origin)
    assert.equal(info.standalone, true)
    assert.match(info.token, /^[a-f0-9]{64}$/)
    const shutdown = token =>
      fetch(`${origin}/api/shutdown`, {
        method: "POST",
        headers: { "X-Local-Token": token, "Content-Type": "application/json" },
        body: "{}",
      })
    assert.equal((await shutdown("incorrect")).status, 403)
    const response = await shutdown(info.token)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { stopped: true })
    assert.equal((await ended)[0], 0)
  },
)
