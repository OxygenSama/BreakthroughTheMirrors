const assert = require("node:assert/strict")
const test = require("node:test")
const { RELEASES_URL, checkRelease, parseVersion } = require("../lib/release-check.cjs")

const repo = "https://github.com/OxygenSama/BreakthroughTheMirrors"
const api
  = "https://api.github.com/repos/OxygenSama/BreakthroughTheMirrors/releases?per_page=30&page="
const mirror = `https://gh-proxy.com/${api}`
const published = "2026-12-27T15:30:00Z"
const now = Date.parse(published)

function release(tag_name, overrides = {}) {
  return {
    tag_name,
    draft: false,
    prerelease: tag_name.endsWith("-preview"),
    published_at: published,
    ...overrides,
  }
}

function page(rows, headers) {
  return new Response(JSON.stringify(rows), {
    headers: { "Content-Type": "application/json", ...headers },
  })
}

function sequence(...pages) {
  const calls = []
  return {
    calls,
    fetcher: async (url, options) => {
      calls.push({ url, options })
      assert(pages.length, "Unexpected request")
      return pages.shift()
    },
  }
}

test("version parsing permits only canonical numeric tags with an optional v", () => {
  assert.deepEqual(parseVersion("v0.2.228"), {
    version: "0.2.228",
    major: 0,
    minor: 2,
    patch: 228,
  })
  assert.deepEqual(parseVersion("1.10.0"), {
    version: "1.10.0",
    major: 1,
    minor: 10,
    patch: 0,
  })
  for (const value of [
    undefined,
    228,
    "0.2",
    "0.02.228",
    "v0.2.228\n",
    " 0.2.228",
    "V0.2.228",
    "0.2.-7",
    "0.2.228-preview",
    "0.2.228-beta",
    "0.2.228+meta",
    "v1.2.3/other",
    "0.2.9007199254740993",
  ]) {
    assert.equal(parseVersion(value), null, String(value))
  }
})

test("only fully published stable versions qualify, ordered by numeric components", async () => {
  const f = sequence(
    page([
      release("v0.2.900", { draft: true }),
      release("v0.2.901", { prerelease: true }),
      release("v0.2.902", { published_at: "unknown" }),
      release("v0.2.903-rc"),
      release("v0.2.904", { prerelease: undefined }),
      release("0.2.99"),
      release("v0.2.100-preview"),
      release("v0.2.100", {
        html_url: "https://untrusted.invalid/unverified.exe",
        published_at: "2026-12-27T23:30:00+08:00",
      }),
    ]),
  )
  assert.equal(RELEASES_URL, `${repo}/releases`)
  const result = await checkRelease({ currentVersion: "0.2.99", fetcher: f.fetcher })
  assert.deepEqual(result, {
    version: "0.2.100",
    url: `${RELEASES_URL}/tag/v0.2.100`,
    publishedAt: new Date(now).toISOString(),
  })
  assert.deepEqual(
    f.calls.map(call => call.url),
    [`${api}1`],
  )
  assert.equal(f.calls[0].options.method, "GET")
  assert.equal(f.calls[0].options.redirect, "manual")
  assert.equal(f.calls[0].options.credentials, "omit")
  assert(!Object.hasOwn(f.calls[0].options.headers, "Authorization"))
})

test("ignore prerelease suffixes even if incorrectly flagged as stable", async () => {
  const rows = [
    release("v0.2.230-preview", { prerelease: false }),
    release("v0.2.228"),
    release("v0.2.226"),
  ]
  const stable = await checkRelease({
    currentVersion: "0.2.228",
    fetcher: sequence(page(rows)).fetcher,
  })
  assert.equal(stable, null)
  const stableNewer = await checkRelease({
    currentVersion: "0.2.227",
    fetcher: sequence(page(rows)).fetcher,
  })
  assert.equal(stableNewer.version, "0.2.228")
})

test("a test build ignores newer prereleases until a higher stable version appears, without reading old credentials", async () => {
  const preview = release("v0.2.253", { prerelease: true })
  const sameVersion = release("v0.2.251")
  const next = release("v0.2.252")
  const f = sequence(page([preview]), page([sameVersion, preview]), page([preview, next]))
  const options = {
    currentVersion: "0.2.251",
    fetcher: f.fetcher,
    get token() {
      throw new Error("legacy credentials must not be read")
    },
  }
  assert.equal(await checkRelease(options), null)
  assert.equal(await checkRelease(options), null)
  assert.equal((await checkRelease(options)).version, "0.2.252")
  assert.equal(f.calls.length, 3)
})

test("pagination derives every URL from the fixed API and selection is independent of row order", async () => {
  const token = "fixture-only-token"
  const link = {
    Link: "<https://untrusted.invalid/steal-token>; rel=\"next\", <https://untrusted.invalid/last>; rel=\"last\"",
  }
  const releaseA = release("v0.2.228")
  const releaseB = release("0.2.228", { published_at: "2026-12-27T15:31:00Z" })
  const query = async (first, second) => {
    const f = sequence(page(first, link), page(second))
    const selected = await checkRelease({ currentVersion: "0.2.227", fetcher: f.fetcher, token })
    assert.deepEqual(
      f.calls.map(call => call.url),
      [`${api}1`, `${api}2`],
    )
    assert.notEqual(f.calls[0].options.headers, f.calls[1].options.headers)
    for (const { options } of f.calls) {
      assert.equal(options.credentials, "omit")
      assert.equal(options.referrerPolicy, "no-referrer")
      assert.equal(options.cache, "no-store")
      assert.deepEqual(Object.keys(options.headers).sort(), [
        "Accept",
        "User-Agent",
        "X-GitHub-Api-Version",
      ])
      assert(!JSON.stringify(options).includes(token))
    }
    return selected
  }
  const forward = await query([releaseA], [releaseB])
  const backward = await query([releaseB], [releaseA])
  assert.deepEqual(forward, backward)
  assert.deepEqual(forward, {
    version: "0.2.228",
    url: `${RELEASES_URL}/tag/0.2.228`,
    publishedAt: "2026-12-27T15:31:00.000Z",
  })
})

test("pagination is bounded and does not report no update for a truncated search", async () => {
  const next = { Link: "<https://untrusted.invalid/unbounded>; rel=\"next\"" }
  const f = sequence(page([], next), page([], next), page([], next))
  await assert.rejects(checkRelease({ currentVersion: "0.2.228", fetcher: f.fetcher }), {
    code: "incomplete",
  })
  assert.deepEqual(
    f.calls.map(call => call.url),
    [`${api}1`, `${api}2`, `${api}3`],
  )
})

test("redirects and slipped redirects are rejected without following the location", async () => {
  const moved = new Response("fixture", {
    status: 302,
    headers: { Location: "https://untrusted.invalid/target" },
  })
  const slipped = page([
    release("0.2.229"),
  ])
  Object.defineProperty(slipped, "redirected", { value: true })
  for (const response of [moved, slipped]) {
    const f = sequence(response)
    await assert.rejects(
      checkRelease({ currentVersion: "0.2.228", fetcher: f.fetcher, token: "test-token" }),
      { code: "redirect" },
    )
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].options.redirect, "manual")
  }
})

test("access and transient transport errors do not surface credentials or response bodies", async () => {
  const token = "not-a-real-credential"
  for (const [status, code] of [
    [401, "access"],
    [403, "access"],
    [404, "access"],
    [500, "network"],
  ]) {
    const f = sequence(new Response(`private fixture body ${token}`, { status }))
    await assert.rejects(
      checkRelease({ currentVersion: "0.2.228", fetcher: f.fetcher, token }),
      (error) => {
        assert.equal(error.code, code)
        assert.doesNotMatch(error.message, /credential|fixture body/)
        assert.equal(error.cause, undefined)
        return true
      },
    )
  }
  await assert.rejects(
    checkRelease({
      currentVersion: "0.2.228",
      fetcher: async () => {
        throw new Error(token)
      },
    }),
    (error) => {
      assert.equal(error.code, "network")
      assert(!String(error).includes(token))
      return true
    },
  )
  const never = sequence()
  await assert.rejects(checkRelease({ currentVersion: "0.2.228-beta", fetcher: never.fetcher }), {
    code: "invalid-version",
  })
  assert.equal(never.calls.length, 0)
})

test("rate limits derive an absolute retry time from delay, date or reset headers", async () => {
  for (const [status, headers, delay] of [
    [
      429,
      { "Retry-After": "17" },
      17000,
    ],
    [
      403,
      {
        "Retry-After": new Date(now + 25000).toUTCString(),
      },
      25000,
    ],
    [
      403,
      {
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(now / 1000 + 120),
      },
      120000,
    ],
    [
      429,
      { "Retry-After": "unrecognized" },
      60000,
    ],
  ]) {
    const f = sequence(new Response("ignored", { status, headers }))
    await assert.rejects(checkRelease({ currentVersion: "0.2.228", fetcher: f.fetcher, now }), {
      code: "rate-limit",
      retryAt: now + delay,
    })
  }
})

test("retry delays begin when the response arrives and absolute dates use the server clock", async () => {
  const serverTime = now - 24 * 60 * 60000
  for (const [status, extra, delay] of [
    [
      429,
      { "Retry-After": "30" },
      30000,
    ],
    [
      503,
      { "Retry-After": "2400" },
      2400000,
    ],
    [
      429,
      {
        "Retry-After": new Date(serverTime + 120000).toUTCString(),
      },
      120000,
    ],
    [
      429,
      {
        "X-RateLimit-Reset": String(serverTime / 1000 + 7200),
      },
      7200000,
    ],
    [
      429,
      { "Retry-After": "8900000000000" },
      60000,
    ],
  ]) {
    let at = now
    const fetcher = async () => {
      at += 7000
      return new Response(null, {
        status,
        headers: {
          Date: new Date(serverTime).toUTCString(),
          ...extra,
        },
      })
    }
    await assert.rejects(
      checkRelease({
        currentVersion: "0.2.228",
        fetcher,
        now,
        clock: () => at,
      }),
      {
        code: status === 503
          ? "network"
          : "rate-limit",
        retryAt: now + 7000 + delay,
      },
    )
  }
})

test("invalid or oversized JSON is rejected, including streamed data without a length header", async () => {
  let cancelled = false
  let pulled = 0
  const overflow = new ReadableStream({
    pull(controller) {
      pulled++
      controller.enqueue(new Uint8Array(300000))
    },
    cancel() {
      cancelled = true
    },
  })
  for (const response of [
    new Response("{"),
    page({ releases: [] }),
    page(new Array(31).fill(null)),
    new Response("[]", {
      headers: { "Content-Length": "1048577" },
    }),
    new Response(overflow),
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(0))
        },
      }),
    ),
  ]) {
    await assert.rejects(
      checkRelease({ currentVersion: "0.2.228", fetcher: sequence(response).fetcher }),
      { code: "response" },
    )
  }
  assert.equal(cancelled, true)
  assert(pulled <= 5)
})

test("external cancellation aborts an in-progress body and a pre-cancelled signal makes no request", async () => {
  const controller = new AbortController()
  let cancelled = false
  const body = new ReadableStream({
    pull() {},
    cancel() {
      cancelled = true
    },
  })
  const f = sequence(new Response(body))
  const pending = checkRelease({
    currentVersion: "0.2.228",
    fetcher: f.fetcher,
    signal: controller.signal,
  })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort(new Error("private caller reason"))
  await assert.rejects(pending, { code: "aborted" })
  assert.equal(cancelled, true)
  assert.equal(f.calls[0].options.signal.aborted, true)
  await assert.rejects(
    checkRelease({ currentVersion: "0.2.228", fetcher: f.fetcher, signal: controller.signal }),
    {
      code: "aborted",
    },
  )
  assert.equal(f.calls.length, 1)
})

test("each source has one deadline for all pages and ignores a late response", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout"],
  })
  const calls = []
  const fetcher = (url, { signal }) => {
    calls.push({ url, signal })
    if (calls.length === 1)
      return page([], { Link: "<https://untrusted.invalid>; rel=\"next\"" })
    return new Promise(() => {})
  }
  const pending = checkRelease({ currentVersion: "0.2.228", fetcher })
  const rejected = assert.rejects(pending, { code: "timeout" })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(
    calls.map(call => call.url),
    [`${api}1`, `${api}2`],
  )
  t.mock.timers.tick(8000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(
    calls.map(call => call.url),
    [`${api}1`, `${api}2`, `${mirror}1`],
  )
  assert(calls[0].signal.aborted && !calls[2].signal.aborted)
  t.mock.timers.tick(8000)
  await rejected
  assert(calls.every(call => call.signal.aborted))
})

test("a network failure restarts the release search on the fixed mirror and preserves official links", async () => {
  const next = { Link: "<https://untrusted.invalid/next>; rel=\"next\"" }
  const f = sequence(
    page([
      release("v9.0.0"),
    ], next),
    new Response(null, { status: 502 }),
    page([
      release("v1.2.0-preview"),
      release("v1.3.0", { draft: true }),
    ], next),
    page([
      release("v1.1.0", { html_url: "https://untrusted.invalid/" }),
    ]),
  )
  const available = await checkRelease({ currentVersion: "1.0.0", fetcher: f.fetcher })
  assert.deepEqual(available, {
    version: "1.1.0",
    url: `${repo}/releases/tag/v1.1.0`,
    publishedAt: new Date(now).toISOString(),
    viaMirror: true,
  })
  assert.deepEqual(
    f.calls.map(call => call.url),
    [
      `${api}1`,
      `${api}2`,
      `${mirror}1`,
      `${mirror}2`,
    ],
  )
  for (const { options } of f.calls.slice(2)) {
    assert.equal(options.credentials, "omit")
    assert.equal(options.redirect, "manual")
    assert.equal(options.referrerPolicy, "no-referrer")
    assert.deepEqual(Object.keys(options.headers).sort(), [
      "Accept",
      "User-Agent",
      "X-GitHub-Api-Version",
    ])
  }
})

test("transport failures while reading the feed recover, but malformed or denied feeds never switch sources", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.error(new TypeError("connection lost"))
    },
  })
  const f = sequence(new Response(stream), page([
    release("v1.0.0"),
  ]))
  assert.equal(await checkRelease({ currentVersion: "1.0.0", fetcher: f.fetcher }), null)
  assert.equal(f.calls[1].url, `${mirror}1`)
  for (const first of [
    new Response("{"),
    new Response("denied", { status: 403 }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 429 }),
    new Response(null, {
      status: 502,
      headers: { "Retry-After": "30" },
    }),
  ]) {
    const denied = sequence(first, page([
      release("v1.1.0"),
    ]))
    await assert.rejects(checkRelease({ currentVersion: "1.0.0", fetcher: denied.fetcher }))
    assert.equal(denied.calls.length, 1)
  }
})

test("a stale mirror cannot hide or replace a known newer release or impose a long lockout", async () => {
  const offline = () => new Response(null, { status: 503 })
  for (const rows of [
    [],
    [null],
    [
      { message: "unavailable" },
    ],
  ]) {
    const f = sequence(offline(), page(rows))
    await assert.rejects(checkRelease({ currentVersion: "1.0.0", fetcher: f.fetcher }), {
      code: "incomplete",
    })
  }
  for (const rows of [
    [],
    [
      release("1.0.0"),
    ],
    [
      release("v1.1.0"),
    ],
  ]) {
    const f = sequence(offline(), page(rows))
    await assert.rejects(
      checkRelease({ currentVersion: "1.0.0", knownVersion: "1.2.0", fetcher: f.fetcher }),
      { code: "incomplete" },
    )
  }
  const f = sequence(
    offline(),
    new Response(null, {
      status: 429,
      headers: { "Retry-After": "8640000" },
    }),
  )
  await assert.rejects(
    checkRelease({ currentVersion: "1.0.0", fetcher: f.fetcher }),
    e => e.code === "rate-limit" && e.retryAt === undefined,
  )
  const direct = sequence(page([
    release("v1.0.0"),
  ]))
  assert.equal(
    await checkRelease({ currentVersion: "1.0.0", knownVersion: "1.2.0", fetcher: direct.fetcher }),
    null,
  )
  assert.equal(direct.calls.length, 1)
})

test("cancellation shuts down an in-flight mirror check without reporting a result", async () => {
  const control = new AbortController()
  let cancelled = false
  const f = sequence(
    new Response(null, { status: 500 }),
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true
        },
      }),
    ),
  )
  const pending = checkRelease({
    currentVersion: "1.0.0",
    fetcher: f.fetcher,
    signal: control.signal,
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls[1].url, `${mirror}1`)
  control.abort()
  await assert.rejects(pending, { code: "aborted" })
  assert(cancelled)
  assert.equal(f.calls.length, 2)
})
