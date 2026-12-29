"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createServer } = require("../server.cjs")

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8")

test("GET /license.txt serves the active application license, independent of the base installation", async (t) => {
  const service = createServer({ port: 0 })
  const origin = await service.start()
  t.after(
    () =>
      new Promise((resolve) => {
        service.server.close(resolve)
        service.server.closeAllConnections()
      }),
  )
  const runtime = require("../lib/runtime.cjs")
  const base = runtime.base
  runtime.base = __dirname
  t.after(() => {
    runtime.base = base
  })
  const url = `${origin}/license.txt`
  const response = await fetch(url, {
    headers: { Origin: origin },
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8")
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin")
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.equal(await response.text(), read("LICENSE"))
  assert.equal(
    (
      await fetch(url, {
        headers: { Origin: "https://example.invalid" },
      })
    ).status,
    403,
  )
  assert.equal((await fetch(url, { method: "POST" })).status, 405)
  assert.equal((await fetch(`${origin}/LICENSE`)).status, 404)
})
