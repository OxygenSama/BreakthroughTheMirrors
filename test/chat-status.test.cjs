const assert = require("node:assert/strict")
const fs = require("node:fs")
const test = require("node:test")
const vm = require("node:vm")
const progress = require("../public/chat-progress.js")
const view = require("../public/chat-view.js")

test("waiting advances but thinking freezes at the first visible output", () => {
  const m = {
    role: "assistant",
    createdAt: 1000,
    pending: true,
    content: "",
  }
  progress.event(
    m,
    {
      progress: { phase: "thinking", at: 2000 },
    },
    2000,
  )
  assert(progress.markup(m, 6000).includes("思考中，4 秒"))
  progress.output(m, 7000)
  m.content = "你好"
  assert.equal(m.thinkingMs, 5000)
  assert(progress.markup(m, 16000).includes("已思考 5 秒"))
  assert(progress.markup(m, 16000).includes("输出中，2 字"))
  progress.output(m, 19000)
  assert.equal(m.thinkingMs, 5000)
  progress.event(m, { done: true, completedAt: 20000 }, 21000)
  assert.equal(m.completedAt, 20000)
  assert.equal(m.pending, false)
  assert(!progress.markup(m, 30000).includes("输出中"))
})
test("streamed code stays literal and image caching only changes the surrounding reply", () => {
  const url = "https://example.org/diagram.png"
  const image = `![示例](${url})`
  const code = `const name = \`abc\`\necho \${HOME} $USER\n${image}\n\n来源：\n- [来源](https://example.org)`
  const open = `\`\`\`markdown\n${code}`
  for (const content of [open, `${open}\n\`\`\``]) {
    const html = view.assistant({ content })
    assert(html.includes(code))
    assert.doesNotMatch(html, /<img|<aside|<math/)
    assert.deepEqual(view.imageUrls(content), [])
  }
  const sample = `\`${image}\`\r\n${open}\n\`\`\`\n`
  const reply = sample + image
  assert.deepEqual(view.imageUrls(reply), [url])
  assert.equal(view.removeImage(reply, url), sample)
})
test("rendering and caching agree on balanced and escaped parentheses in URLs", () => {
  const url = "https://example.org/x(a(b)c)/figure(1).png"
  for (const destination of [
    url,
    url.replaceAll("(", "\\(").replaceAll(")", "\\)"),
  ]) {
    const link = `[资料](${destination})`
    const image = `![图片](${destination})`
    const text = `${link}、${image}。\`${image}\``
    const html = view.markdown(text)
    assert.ok(html.includes(`href="${url}"`))
    assert.ok(html.includes(`src="${url}"`))
    assert.deepEqual(view.imageUrls(text), [url])
    assert.equal(view.removeImage(text, url), `${link}、。\`${image}\``)
  }
  assert.deepEqual(view.imageUrls(`![半段](${url}`), [])
  const source = view.sourcesMarkdown([
    { title: "资料", url: "https://example.org/x)y(z" },
  ])
  assert.ok(view.markdown(source).includes("https://example.org/x%29y%28z"))
})
test("sources metadata renders small separately and legacy appended sources are retained", () => {
  const old = "正文\n\n来源：\n- [1. 样例](https://example.org)"
  assert(view.assistant({ content: old }).includes("class=\"chat-sources\""))
  const html = view.assistant({
    content: "正文",
    sources: [
      { title: "来源", url: "https://example.org" },
    ],
  })
  assert(html.includes("<aside"))
  assert(html.includes("<a href=\"https://example.org\""))
  assert(
    !view
      .assistant({
        content: "正文",
        sources: [
          { title: "bad", url: "javascript:alert(1)" },
        ],
      })
      .includes("<aside"),
  )
})
test("only three source links are expanded by default and site badges count distinct hosts", () => {
  const sources = [
    "www.example.com/a",
    "example.com/b",
    "example.org/a",
    "example.net/a",
    "example.edu/a",
    "example.edu/a",
  ].map((part, i) => ({ title: `来源 ${i}`, url: `https://${part}` }))
  const message = { content: "正文", sources }
  const [visible, folded] = view.assistant(message).split("<details class=\"chat-source-more\">")
  assert.equal((visible.match(/<li>/g) || []).length, 3)
  assert.equal((folded.match(/<li>/g) || []).length, 2)
  assert.equal((folded.match(/class="chat-source-icon"/g) || []).length, 3)
  assert.match(folded, /4 个网站/)
  assert.match(
    view.assistant(message, { sourcesExpanded: true }),
    /<details class="chat-source-more" open>/,
  )
  assert.match(
    view.assistant({
      content: "正文",
      sources: [
        { title: "<strong>原文</strong>", url: "https://example.org" },
      ],
    }),
    /&lt;strong&gt;原文&lt;\/strong&gt;/,
  )
})
test("stopped history has no duplicate waiting status or increasing elapsed time", () => {
  const message = {
    role: "assistant",
    createdAt: 1000,
    error: "已停止生成",
    pending: false,
  }
  assert.equal(progress.markup(message, 5000000), "")
})
test("failed requests leave the failure message to the answer instead of the progress label", () => {
  const message = {
    role: "assistant",
    createdAt: 1000,
    error: "网络连接失败",
    pending: false,
  }
  assert.equal(progress.markup(message, 5000000), "")
  assert.match(
    progress.markup({ ...message, firstOutputAt: 2300, thinkingMs: 1300 }, 5000000),
    /已思考 1 秒/,
  )
  assert.doesNotMatch(
    progress.markup({ ...message, firstOutputAt: 2300, thinkingMs: 1300 }, 5000000),
    /失败/,
  )
})
test("stream events distinguish progress, structured sources and response completion", async () => {
  const events = []
  const deltas = []
  const sources = [
    { title: "source", url: "https://example.org" },
  ]
  const wire = [
    {
      progress: { phase: "thinking", at: 1000 },
    },
    { delta: "回答" },
    { sources },
    { done: true, completedAt: 4000 },
  ]
    .map(x => JSON.stringify(x))
    .join("\n")
  await view.readStream(
    new Response(wire),
    d => deltas.push(d),
    () => {},
    e => events.push(e),
  )
  assert.deepEqual(deltas, ["回答"])
  assert.equal(events[0].progress.phase, "thinking")
  assert.equal(events[1].sources[0].url, "https://example.org")
  assert.equal(events[2].completedAt, 4000)
})
test("assistant timestamps are hidden until completion and use the completed time", () => {
  const s = fs.readFileSync("public/app.js", "utf8")
  const a = s.indexOf("function chatTimeMarkup")
  const b = s.indexOf("\nfunction syncChatModels", a)
  const ctx = vm.createContext({
    esc: x => x,
  })
  vm.runInContext(s.slice(a, b), ctx)
  ctx.message = { role: "assistant", createdAt: 1000, pending: true }
  assert.equal(vm.runInContext("chatTimeMarkup(message)", ctx), "")
  ctx.message = { role: "assistant", createdAt: 1000 }
  assert.equal(vm.runInContext("chatTimeMarkup(message)", ctx), "")
  ctx.message.completedAt = 2000
  assert(vm.runInContext("chatTimeMarkup(message)", ctx).includes("1970-01-01T00:00:02.000Z"))
  ctx.message.error = "cancelled"
  assert.equal(vm.runInContext("chatTimeMarkup(message)", ctx), "")
})
test("the progress module is served before app initialization", async (t) => {
  const { createServer } = require("../server.cjs")
  const app = createServer({ port: 0 })
  const origin = await app.start()
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const response = await fetch(`${origin}/chat-progress.js`)
  assert.equal(response.status, 200)
  assert((await response.text()).includes("pojingChatProgress"))
  const html = await (await fetch(origin)).text()
  assert(html.indexOf("/chat-progress.js") < html.indexOf("/app.js"))
})
