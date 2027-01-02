"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createServer } = require("../server.cjs")

const root = path.join(__dirname, "..", "public")
const sheet = fs.readFileSync(path.join(root, "style.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
const assetDir = path.join(root, "assets", "fonts")
const assets = fs
  .readdirSync(assetDir)
  .filter(name => name.endsWith(".woff2"))
  .sort()

test("the UI uses native Apple selection first and bundles licensed variable text, display and Chinese faces", () => {
  assert.deepEqual(assets, [
    "InterVariable-Italic.woff2",
    "InterVariable.woff2",
    "SanGrotesque.woff2",
    "SourceHanSansCN-VF.otf.woff2",
  ])
  assert.doesNotMatch(sheet, /PingFang|San Francisco Display|SF Pro|local-fonts|@import/)
  assert.match(
    sheet,
    /--font-ui:\s*-apple-system,\s*BlinkMacSystemFont,[^;]*"San Grotesque"[^;]*var\(--font-zh\)[^;]*system-ui/,
  )
  assert.match(sheet, /--font-display:[^;]*"Inter Variable",\s*var\(--font-zh\)/)
  assert.match(sheet, /font-synthesis:\s*style;/)
  assert.match(sheet, /font-optical-sizing:\s*auto/)
  assert.match(sheet, /font-family:\s*"Inter Variable";[^}]*font-style:\s*italic/)
  const rules = [
    ...sheet.matchAll(/@font-face\s*\{([^{}]+)\}/g),
  ].map(m => m[1])
  assert.equal(rules.length, 9)
  const weights = new Map()
  const cssFiles = rules.map((rule) => {
    if (rule.includes("Source Han Sans CN")) {
      const chat = rule.includes("\"Source Han Sans CN Chat\"")
      const range = rule.match(/font-weight:\s*(\d+ \d+);/)[1]
      const axis = Number(rule.match(/font-variation-settings:\s*"wght" (\d+);/)[1])
      weights.set(`${chat ? "chat" : "ui"} ${range}`, axis)
      assert.match(rule, /size-adjust:\s*98%;/)
      assert.match(rule, /SourceHanSansCN-VF\.otf\.woff2/)
    }
    else {
      assert.match(rule, /font-weight:\s*100 900;/)
      assert.doesNotMatch(rule, /size-adjust:|font-variation-settings:/)
    }
    assert.match(rule, /font-display:\s*swap;/)
    const [, file] = rule.match(
      /src:\s*url\("\/assets\/fonts\/([\w.-]+\.woff2)"\)\s*format\("woff2"\);/,
    )
    return file
  })
  assert.deepEqual([
    ...new Set(cssFiles),
  ].sort(), assets)
  for (const kind of ["ui", "chat"]) {
    assert.equal(weights.get(`${kind} 100 499`), kind === "chat"
      ? 550
      : 530)
    assert.equal(weights.get(`${kind} 500 599`), 580)
    assert.equal(weights.get(`${kind} 600 900`), 670)
  }
  assert.match(sheet, /--weight-text:\s*430;/)
  assert.match(sheet, /--weight-medium:\s*530;/)
  assert.match(sheet, /--weight-emphasis:\s*630;/)
  for (const name of ["SanGrotesque", "Inter", "SourceHanSansCN"]) {
    const license = fs.readFileSync(path.join(assetDir, `${name}-OFL.txt`), "utf8")
    assert.match(license, /Copyright/i)
    assert.match(license, /SIL Open Font License,\s+Version 1\.1/i)
  }
})

test("the local service exposes only the shipped WOFF2 files, without any personal font route", async (t) => {
  const app = createServer({ port: 0 })
  const origin = await app.start()
  t.after(
    () =>
      new Promise((resolve) => {
        app.server.close(resolve)
        app.server.closeAllConnections()
      }),
  )
  for (const file of assets) {
    const response = await fetch(`${origin}/assets/fonts/${file}`)
    assert.equal(response.status, 200, file)
    assert.equal(response.headers.get("content-type"), "font/woff2")
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin")
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.toString("ascii", 0, 4), "wOF2", file)
    assert.equal(bytes.readUInt32BE(8), bytes.length, file)
    assert.ok(bytes.equals(fs.readFileSync(path.join(assetDir, file))))
  }
  for (const route of [
    "/interface-fonts.css",
    "/interface-fonts/sf-display-regular.ttf",
    "/local-fonts/pingfang-sc-medium.otf",
    "/assets/fonts/unknown.woff2",
    "/assets/fonts/Inter-OFL.txt",
  ]) {
    const response = await fetch(origin + route)
    await response.arrayBuffer()
    assert.equal(response.status, 404, route)
  }
})
