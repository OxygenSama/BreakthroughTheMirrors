"use strict"

const assert = require("node:assert/strict")
const { createHash } = require("node:crypto")
const test = require("node:test")
const { downloadUpdate, updateAssetName, MAX_UPDATE_BYTES } = require("../lib/release-asset.cjs")
const { RELEASES_URL } = require("../lib/release-check.cjs")

const version = "0.2.230"
const tag = `v${version}`
const source = { version, url: `${RELEASES_URL}/tag/${tag}` }
const api = "https://api.github.com/repos/OxygenSama/BreakthroughTheMirrors/releases"
const body = Buffer.from([0, 255, 1, 2, 33])
const asset = {
  id: 42,
  name: "BreakthroughTheMirrors-0.2.230-win-x64.pjupdate",
  state: "uploaded",
  size: body.length,
  digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
  url: "https://untrusted.invalid/download",
  browser_download_url: "https://untrusted.invalid/asset",
}
function detail(change = {}) {
  return Response.json({
    draft: false,
    prerelease: false,
    tag_name: tag,
    assets: [asset],
    ...change,
  })
}
function redirect(location) {
  return new Response(null, {
    status: 302,
    headers: { location },
  })
}
const cdn = "https://release-assets.githubusercontent.com/asset?sig=private-fixture"
const mirrorUrl = `https://ghproxy.net/${RELEASES_URL}/download/${tag}/${asset.name}`
const mirrorTag = `https://gh-proxy.com/${api}/tags/${tag}`
const latest = `https://ghproxy.net/${RELEASES_URL}/latest/download/${asset.name}`
const publishedAt = "2026-12-27T15:31:00Z"
const mirrorDetail = () => detail({ published_at: publishedAt })
const token = "fixture-private-value"
const turn = () => new Promise(resolve => setImmediate(resolve))

function fixture(...responses) {
  const calls = []
  const fetcher = async (url, options) => {
    calls.push({ url, ...options })
    assert(responses.length, "unexpected request")
    return responses.shift()
  }
  return {
    calls,
    fetcher,
    run: options =>
      downloadUpdate({
        ...source,
        fetcher,
        ...options,
      }),
  }
}

test("tag and version must be canonical and tied to the fixed project before any request", async () => {
  assert.equal(updateAssetName(version), asset.name)
  assert.equal(MAX_UPDATE_BYTES, 96 * 1024 * 1024)
  const f = fixture()
  for (const value of [
    tag,
    "0.2.0230",
    "0.2.230-preview",
    "1.2.3\n",
    null,
    undefined,
  ]) {
    assert.throws(() => updateAssetName(value), { code: "invalid-version" })
    await assert.rejects(f.run({ version: value }), { code: "invalid-version" })
  }
  for (const url of [
    `${source.url}/file`,
    `${source.url}?k=1`,
    `${source.url}#x`,
    `${RELEASES_URL}/tag/v0.2.231`,
    `https://untrusted.invalid/${tag}`,
    null,
  ]) {
    await assert.rejects(f.run({ url }), { code: "response" })
  }
  assert.equal(f.calls.length, 0)
})

test("assets use only anonymous derived API endpoints and verify streamed bytes before reporting completion", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(body.subarray(0, 2))
      controller.enqueue(body.subarray(2))
      controller.close()
    },
  })
  const f = fixture(
    detail(),
    new Response(stream, {
      headers: {
        "Content-Length": String(body.length),
      },
    }),
  )
  const progress = []
  const data = await f.run({
    token,
    onProgress: value => progress.push(value),
  })
  assert(Buffer.isBuffer(data))
  assert.deepEqual(data, body)
  assert.deepEqual(progress, [
    { done: 2, total: 5 },
    { done: 5, total: 5 },
  ])
  assert.deepEqual(
    f.calls.map(call => call.url),
    [`${api}/tags/${tag}`, `${api}/assets/42`],
  )
  assert.deepEqual(
    f.calls.map(call => call.headers.Accept),
    ["application/vnd.github+json", "application/octet-stream"],
  )
  assert(
    f.calls.every(call => call.credentials === "omit" && !JSON.stringify(call).includes(token)),
  )
})

test("installation never reads legacy credentials or passes them to the download service", async () => {
  const { createInstaller } = require("../lib/update-installer.cjs")
  const f = fixture(detail(), redirect(cdn), new Response(body))
  let staged = ""
  const installer = createInstaller({
    store: {
      failed: () => "",
      ready: () => staged,
      install(release, bytes, progress) {
        assert.deepEqual(bytes, body)
        progress()
        staged = release
      },
    },
    get readToken() {
      throw new Error("legacy credential reader accessed")
    },
    onChange() {},
    download(options) {
      assert(!Object.hasOwn(options, "token"))
      return downloadUpdate({
        ...options,
        fetcher: f.fetcher,
        get token() {
          throw new Error("legacy credential accessed")
        },
      })
    },
  })
  await installer.prepare({
    available: source,
    signal: new AbortController().signal,
    enabled: true,
  })
  assert.deepEqual(
    f.calls.map(call => call.url),
    [`${api}/tags/${tag}`, `${api}/assets/42`, cdn],
  )
  for (const call of f.calls) {
    assert.equal(call.credentials, "omit")
    assert(!Object.keys(call.headers).some(key => /authorization|cookie/i.test(key)))
  }
  assert.equal(installer.state().phase, "ready")
  assert.equal(installer.canRestart(), true)
})

test("public bare tags work and other installers or versions never become update candidates", async () => {
  const f = fixture(detail({ tag_name: version }), new Response(body))
  assert.deepEqual(await f.run({ url: `${RELEASES_URL}/tag/${version}` }), body)
  assert.equal(f.calls[0].url, `${api}/tags/${version}`)
  assert(f.calls.every(call => !("Authorization" in call.headers)))
  const ignored = fixture(
    detail({
      assets: [
        { name: "installer.exe" },
        {
          ...asset,
          name: asset.name.toLowerCase(),
        },
        {
          ...asset,
          name: updateAssetName("0.2.231"),
        },
        { ...asset, name: `${asset.name}.exe` },
      ],
    }),
  )
  assert.equal(await ignored.run(), null)
  assert.equal(ignored.calls.length, 1)
})

test("each allowed asset redirect gets fresh anonymous headers", async () => {
  const mirror = "https://objects.githubusercontent.com/blob"
  const f = fixture(detail(), redirect(cdn), redirect(mirror), new Response(body))
  assert.deepEqual(await f.run({ token }), body)
  assert.deepEqual(
    f.calls.map(call => call.url),
    [
      `${api}/tags/${tag}`,
      `${api}/assets/42`,
      cdn,
      mirror,
    ],
  )
  for (const [index, call] of f.calls.entries()) {
    assert.equal(call.method, "GET")
    assert.equal(call.redirect, "manual")
    assert.equal(call.credentials, "omit")
    assert.equal(call.referrerPolicy, "no-referrer")
    assert.equal(call.cache, "no-store")
    const allowed = ["Accept", "Accept-Encoding", "User-Agent"]
    if (index < 2)
      allowed.push("X-GitHub-Api-Version")
    assert.deepEqual(Object.keys(call.headers).sort(), allowed)
    assert(!JSON.stringify(call).includes(token))
  }
})

test("an interrupted CDN stream restarts once using the public package path and GitHub digest", async () => {
  let sent = false
  const stream = new ReadableStream({
    pull(controller) {
      if (sent)
        return controller.error(new Error(cdn))
      sent = true
      controller.enqueue(body.subarray(0, 2))
    },
  })
  const f = fixture(detail(), redirect(cdn), new Response(stream), new Response(body))
  const progress = []
  assert.deepEqual(
    await f.run({
      token,
      onProgress: value => progress.push(value.done),
    }),
    body,
  )
  assert.deepEqual(progress, [2, 0, 5])
  assert.deepEqual(
    f.calls.map(call => call.url),
    [
      `${api}/tags/${tag}`,
      `${api}/assets/42`,
      cdn,
      mirrorUrl,
    ],
  )
  const last = f.calls.at(-1)
  assert.equal(last.redirect, "manual")
  assert.equal(last.credentials, "omit")
  assert.equal(last.referrerPolicy, "no-referrer")
  assert.equal(last.cache, "no-store")
  assert.deepEqual(Object.keys(last.headers).sort(), ["Accept", "Accept-Encoding", "User-Agent"])
  assert(!JSON.stringify(last).includes(token) && !JSON.stringify(last).includes("private-fixture"))
})

test("an asset connection failure can recover without trusting server-provided URLs or adding a v to a bare tag", async () => {
  const calls = []
  const fetcher = async (url) => {
    calls.push(url)
    if (calls.length === 1)
      return detail({ tag_name: version })
    if (calls.length === 2)
      throw new TypeError("connection closed")
    return new Response(body)
  }
  assert.deepEqual(
    await downloadUpdate({ version, url: `${RELEASES_URL}/tag/${version}`, fetcher }),
    body,
  )
  assert.deepEqual(calls, [
    `${api}/tags/${version}`,
    `${api}/assets/42`,
    mirrorUrl.replace(`/${tag}/`, `/${version}/`),
  ])
})

test("no mirror after access denial, rate limit, retry delay or invalid content", async () => {
  const failure = (status, headers) => new Response(null, { status, headers })
  for (const [code, ...responses] of [
    [
      "access",
      failure(404),
    ],
    [
      "access",
      detail(),
      failure(401),
    ],
    [
      "access",
      detail(),
      failure(403),
    ],
    [
      "access",
      detail(),
      failure(404),
    ],
    [
      "rate-limit",
      detail(),
      failure(429),
    ],
    [
      "network",
      detail(),
      failure(502, { "Retry-After": "15" }),
    ],
    [
      "network",
      detail(),
      redirect(cdn),
      failure(503, { "Retry-After": "30" }),
    ],
    [
      "integrity",
      detail(),
      new Response(Buffer.alloc(body.length)),
    ],
  ]) {
    const f = fixture(...responses, new Response(body))
    await assert.rejects(f.run(), { code })
    assert.equal(f.calls.length, responses.length)
  }
})

test("a mirror cannot redirect, change the payload or trigger a second fallback", async () => {
  for (const [code, response] of [
    [
      "redirect",
      redirect(cdn),
    ],
    [
      "redirect",
      redirect("https://untrusted.invalid/"),
    ],
    [
      "integrity",
      new Response("<html>"),
    ],
    [
      "integrity",
      new Response(body.subarray(1)),
    ],
    [
      "integrity",
      new Response(Buffer.alloc(body.length)),
    ],
    [
      "integrity",
      new Response(body, {
        headers: { "Content-Encoding": "gzip" },
      }),
    ],
    [
      "network",
      new Response(null, { status: 503 }),
    ],
  ]) {
    const f = fixture(detail(), new Response(null, { status: 502 }), response)
    await assert.rejects(f.run(), { code })
    assert.deepEqual(
      f.calls.map(call => call.url),
      [`${api}/tags/${tag}`, `${api}/assets/42`, mirrorUrl],
    )
  }
})

test("metadata redirects, slipped fetches, untrusted asset locations and redirect loops fail closed", async () => {
  const slipped = new Response(body)
  Object.defineProperty(slipped, "redirected", { value: true })
  const moved = detail()
  Object.defineProperty(moved, "url", { value: "https://untrusted.invalid/" })
  const authenticated = new URL(cdn)
  authenticated.username = "fixture"
  for (const responses of [
    [
      redirect(cdn),
    ],
    [moved],
    [
      detail(),
      slipped,
    ],
    [
      detail(),
      redirect(cdn),
      redirect(cdn),
      redirect(cdn),
    ],
    [
      detail(),
      new Response(null, { status: 302 }),
    ],
    [
      detail(),
      new Response(null, {
        status: 307,
        headers: { location: cdn },
      }),
    ],
    ...[
      "http://release-assets.githubusercontent.com/",
      "https://objects.githubusercontent.com.invalid/",
      "https://objects.githubusercontent.com:8443/a",
      authenticated.href,
      "https://api.github.com/repos/another/repo",
      "/redirect",
      "file:///a",
    ].map(url => [
      detail(),
      redirect(url),
    ]),
  ]) {
    const f = fixture(...responses)
    await assert.rejects(f.run({ token }), { code: "redirect" })
    assert.equal(f.calls.length, responses.length)
  }
})

test("invalid or changed release and oversized metadata cannot trigger a download", async () => {
  for (const response of [
    ...[
      { draft: true },
      { prerelease: true },
      { draft: undefined },
      { prerelease: null },
      { tag_name: version },
      { assets: null },
    ].map(detail),
    new Response("{"),
    new Response(new Uint8Array([255])),
    new Response("{}", {
      headers: { "Content-Length": "1048577" },
    }),
    new Response(new Uint8Array(1048577)),
  ]) {
    const f = fixture(response)
    await assert.rejects(f.run(), { code: "response" })
    assert.equal(f.calls.length, 1)
  }
})

test("duplicate assets, invalid identifiers, unuploaded files, unsafe sizes and missing digests are rejected", async () => {
  await assert.rejects(
    fixture(
      detail({
        assets: [asset, asset],
      }),
    ).run(),
    { code: "asset" },
  )
  for (const change of [
    { id: 0 },
    { id: -1 },
    { id: "42" },
    { id: 2 ** 53 },
    { state: "starter" },
    { size: 0 },
    { size: 2.5 },
    { size: MAX_UPDATE_BYTES + 1 },
    { digest: null },
    { digest: "sha256:bad" },
  ]) {
    const f = fixture(
      detail({
        assets: [
          {
            ...asset,
            ...change,
          },
        ],
      }),
    )
    await assert.rejects(f.run(), {
      code: "digest" in change
        ? "integrity"
        : "asset",
    })
    assert.equal(f.calls.length, 1)
  }
})

test("bad length, incomplete, overflowing, encoded or corrupt data never reaches 100% progress", async () => {
  let cancelled = false
  const overflow = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(3))
    },
    cancel() {
      cancelled = true
    },
  })
  for (const response of [
    new Response(body, {
      headers: { "Content-Length": "6" },
    }),
    new Response(body, {
      headers: { "Content-Length": "4" },
    }),
    new Response(body, {
      headers: { "Content-Encoding": "gzip" },
    }),
    new Response(null),
    new Response(body.subarray(1)),
    new Response(overflow),
    new Response(Buffer.alloc(body.length)),
  ]) {
    const progress = []
    await assert.rejects(
      fixture(detail(), response).run({
        onProgress: item => progress.push(item),
      }),
      { code: "integrity" },
    )
    assert(progress.every(item => item.done < item.total))
  }
  assert(cancelled)
})

test("an unavailable update download respects the server delay despite a different local date", async () => {
  const server = Date.UTC(2026, 0, 1)
  const attempt = fixture(
    detail(),
    new Response(null, {
      status: 503,
      headers: {
        "Date": new Date(server).toUTCString(),
        "Retry-After": new Date(server + 3600000).toUTCString(),
      },
    }),
  )
  const before = Date.now()
  await assert.rejects(
    attempt.run(),
    error =>
      error.code === "network"
      && error.retryAt >= before + 3600000
      && error.retryAt <= Date.now() + 3600000,
  )
})

test("GitHub rate limits carry retry time and errors never echo private data", async () => {
  const reset = Math.floor(Date.now() / 1000) + 120
  const limited = fixture(
    detail(),
    new Response(token, {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(reset),
      },
    }),
  )
  await assert.rejects(limited.run(), { code: "rate-limit", retryAt: reset * 1000 })
  const before = Date.now()
  await assert.rejects(
    fixture(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "30" },
      }),
    ).run(),
    error => error.code === "rate-limit" && error.retryAt >= before + 30000,
  )
  for (const [status, code] of [
    [401, "access"],
    [404, "access"],
    [503, "network"],
  ]) {
    await assert.rejects(fixture(new Response(token, { status })).run({ token }), { code })
  }
  await assert.rejects(
    downloadUpdate({
      ...source,
      token,
      fetcher: () => {
        throw new Error(token + cdn)
      },
    }),
    error =>
      error.code === "network"
      && !String(error).includes(token)
      && !String(error).includes(cdn)
      && !error.cause,
  )
})

test("cancellation stops the body and prevents subsequent requests", async () => {
  const controller = new AbortController()
  let cancelled = false
  const stream = new ReadableStream({
    pull() {},
    cancel() {
      cancelled = true
    },
  })
  const f = fixture(detail(), new Response(stream))
  const pending = f.run({ signal: controller.signal })
  await turn()
  controller.abort(new Error(token))
  await assert.rejects(pending, { code: "aborted" })
  assert(cancelled)
  await assert.rejects(f.run({ signal: controller.signal }), { code: "aborted" })
  assert.equal(f.calls.length, 2)
  assert(f.calls.every(call => call.signal.aborted))
})

test("an idle tag request gets a fresh mirror timeout, even when fetch never settles", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  const f = fixture(new Promise(() => {}), new Promise(() => {}))
  const rejected = assert.rejects(f.run(), { code: "timeout" })
  await turn()
  t.mock.timers.tick(8000)
  await turn()
  assert.deepEqual(
    f.calls.map(call => call.url),
    [`${api}/tags/${tag}`, mirrorTag],
  )
  assert(f.calls[0].signal.aborted && !f.calls[1].signal.aborted)
  t.mock.timers.tick(8000)
  await rejected
  assert(f.calls[1].signal.aborted)
})

test("a tag outage switches to anonymous metadata and independently confirms the public latest release", async () => {
  for (const location of [mirrorUrl, new URL(mirrorUrl).pathname]) {
    const f = fixture(
      new Response(null, { status: 502 }),
      mirrorDetail(),
      redirect(location),
      new Response(body),
    )
    assert.deepEqual(await f.run({ publishedAt, token }), body)
    assert.deepEqual(
      f.calls.map(call => call.url),
      [
        `${api}/tags/${tag}`,
        mirrorTag,
        latest,
        mirrorUrl,
      ],
    )
    assert.deepEqual(
      f.calls.map(call => call.method),
      ["GET", "GET", "HEAD", "GET"],
    )
    for (const call of f.calls.slice(1)) {
      assert.equal(call.credentials, "omit")
      assert.equal(call.redirect, "manual")
      assert.equal(call.referrerPolicy, "no-referrer")
      assert.deepEqual(Object.keys(call.headers).sort(), [
        "Accept",
        "Accept-Encoding",
        "User-Agent",
      ])
      assert(!JSON.stringify(call).includes(token))
    }
  }
})

test("mirrored discovery skips the broken API and refuses missing or inconsistent publication details", async () => {
  const f = fixture(mirrorDetail(), redirect(mirrorUrl), new Response(body))
  assert.deepEqual(await f.run({ viaMirror: true, publishedAt }), body)
  assert.deepEqual(
    f.calls.map(call => call.url),
    [mirrorTag, latest, mirrorUrl],
  )
  for (const change of [
    { published_at: undefined },
    { published_at: "2026-12-27T18:00:00Z" },
    { draft: true },
    { prerelease: true },
    { tag_name: "v2.0.0" },
  ]) {
    const invalid = fixture(detail({ published_at: publishedAt, ...change }))
    await assert.rejects(invalid.run({ viaMirror: true, publishedAt }), { code: "response" })
    assert.deepEqual(
      invalid.calls.map(call => call.url),
      [mirrorTag],
    )
  }
})

test("the file mirror must confirm the exact same version without redirecting any request elsewhere", async () => {
  for (const response of [
    redirect(cdn),
    redirect(`${mirrorUrl}?extra`),
    redirect(`${mirrorUrl}#x`),
    redirect(mirrorUrl.replace(tag, "v1.1.0")),
    redirect(`https://untrusted.invalid${new URL(mirrorUrl).pathname}`),
    redirect(`//untrusted.invalid${new URL(mirrorUrl).pathname}`),
    new Response(null, { status: 200 }),
  ]) {
    const f = fixture(mirrorDetail(), response)
    await assert.rejects(f.run({ viaMirror: true }), { code: "response" })
    assert.deepEqual(
      f.calls.map(call => call.url),
      [mirrorTag, latest],
    )
  }
  const corrupt = fixture(
    mirrorDetail(),
    redirect(mirrorUrl),
    new Response(Buffer.alloc(body.length)),
  )
  await assert.rejects(corrupt.run({ viaMirror: true }), { code: "integrity" })
  assert.equal(corrupt.calls.length, 3)
  const limited = fixture(
    mirrorDetail(),
    new Response(null, {
      status: 503,
      headers: { "Retry-After": "999999" },
    }),
  )
  await assert.rejects(
    limited.run({ viaMirror: true }),
    e => e.code === "network" && e.retryAt === undefined,
  )
})

test("a stalled download gets one independent mirror attempt, discarding late direct responses", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  const late = Promise.withResolvers()
  const f = fixture(detail(), late.promise, new Response(body))
  const progress = []
  const pending = f.run({
    onProgress: item => progress.push(item.done),
  })
  await turn()
  t.mock.timers.tick(30000)
  assert.deepEqual(await pending, body)
  assert.equal(f.calls.length, 3)
  assert(f.calls[1].signal.aborted)
  assert.equal(f.calls[2].url, mirrorUrl)
  assert(!f.calls[2].signal.aborted)
  let discarded = false
  late.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          discarded = true
        },
      }),
    ),
  )
  await turn()
  assert(discarded)
  assert.deepEqual(progress, [0, 5])
})

test("the mirror also times out if fetch ignores abort and cannot start another attempt", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  const f = fixture(detail(), new Promise(() => {}), new Promise(() => {}))
  const rejected = assert.rejects(f.run(), { code: "timeout" })
  await turn()
  t.mock.timers.tick(30000)
  await turn()
  t.mock.timers.tick(30000)
  await rejected
  assert.equal(f.calls.length, 3)
  assert(f.calls.slice(1).every(call => call.signal.aborted))
})

test("cancelling a mirror transfer immediately stops its body and suppresses completion", async () => {
  const controller = new AbortController()
  let cancelled = false
  const stream = new ReadableStream({
    cancel() {
      cancelled = true
    },
  })
  const f = fixture(detail(), new Response(null, { status: 503 }), new Response(stream))
  const progress = []
  const pending = f.run({
    signal: controller.signal,
    onProgress: item => progress.push(item.done),
  })
  await turn()
  controller.abort()
  await assert.rejects(pending, { code: "aborted" })
  assert(cancelled)
  assert.equal(f.calls.length, 3)
  assert.deepEqual(progress, [0])
})

test("a mirror retry shares the original five-minute deadline", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  let writer
  const stream = new ReadableStream({
    start(controller) {
      writer = controller
    },
  })
  const f = fixture(
    detail({
      assets: [
        { ...asset, size: 10000 },
      ],
    }),
    new Response(stream),
    new Promise(() => {}),
  )
  const rejected = assert.rejects(f.run(), { code: "timeout" })
  await turn()
  for (let i = 0; i < 14; i++) {
    t.mock.timers.tick(20000)
    writer.enqueue(new Uint8Array(1))
    await turn()
  }
  writer.error(new TypeError("interrupted"))
  await turn()
  assert.equal(f.calls.at(-1).url, mirrorUrl)
  t.mock.timers.tick(20000)
  await rejected
  assert(f.calls.at(-1).signal.aborted)
  assert.equal(f.calls.length, 3)
})

test("continuous tiny chunks cannot indefinitely postpone the overall timeout", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  let writer
  let cancelled = false
  const stream = new ReadableStream({
    start(controller) {
      writer = controller
    },
    cancel() {
      cancelled = true
    },
  })
  const f = fixture(
    detail({
      assets: [
        { ...asset, size: 10000 },
      ],
    }),
    new Response(stream),
  )
  const progress = []
  const rejected = assert.rejects(
    f.run({
      onProgress: item => progress.push(item),
    }),
    { code: "timeout" },
  )
  await turn()
  for (let i = 0; i < 14; i++) {
    t.mock.timers.tick(20000)
    writer.enqueue(new Uint8Array(1))
    await turn()
  }
  assert.equal(cancelled, false)
  assert.equal(progress.length, 1)
  t.mock.timers.tick(20000)
  await rejected
  assert(cancelled)
})
