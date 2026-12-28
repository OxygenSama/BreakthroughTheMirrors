"use strict"

// Only these public module names can determine a request path. A member is
// never sent in a query string or used to construct a host or a file name.
const modules = new Set(
  (
    "itertools collections collections.abc pathlib math cmath re typing json functools datetime "
    + "statistics random decimal fractions numbers time calendar zoneinfo heapq bisect operator copy dataclasses "
    + "contextlib enum inspect types string textwrap csv io os os.path sys shutil tempfile glob fnmatch "
    + "concurrent.futures threading queue unittest unittest.mock argparse logging warnings pprint urllib.parse"
  ).split(" "),
)
const asyncioPages = new Map()
for (const [part, names] of Object.entries({
  runner: "run Runner",
  task: "create_task eager_task_factory create_eager_task_factory Task TaskGroup gather sleep shield timeout timeout_at Timeout wait_for wait as_completed to_thread run_coroutine_threadsafe current_task all_tasks iscoroutine iscoroutinefunction",
  stream:
    "open_connection start_server open_unix_connection start_unix_server StreamReader StreamWriter",
  sync: "Lock Event Condition Semaphore BoundedSemaphore Barrier",
  queue: "Queue PriorityQueue LifoQueue QueueEmpty QueueFull QueueShutDown",
  eventloop:
    "get_running_loop get_event_loop set_event_loop new_event_loop EventLoop AbstractEventLoop Handle TimerHandle Server",
  future: "Future isfuture ensure_future wrap_future",
  subprocess: "create_subprocess_exec create_subprocess_shell",
  exceptions:
    "CancelledError InvalidStateError IncompleteReadError LimitOverrunError SendfileNotAvailableError TimeoutError",
})) {
  for (const name of names.split(" ")) asyncioPages.set(name, `asyncio-${part}`)
}

const extensions
  = /^(?:[cm]?js|jsx|tsx?|py[ciw]?|css|html?|md|txt|docx?|xlsx?|pptx?|csv|json|xml|ya?ml|pdf|zip|gz|rar|jpe?g|png|svg|mp[34]|exe|dll|log|sql|com|org|net|cn|io|dev|edu|gov|site|app|ai|xyz|info|example|test|invalid|localhost)$/i
const lowerClasses = new Set([
  "collections.deque",
  "collections.defaultdict",
  "datetime.date",
  "datetime.datetime",
  "datetime.time",
  "datetime.timedelta",
  "datetime.timezone",
  "datetime.tzinfo",
  "threading.local",
])
function pageFor(member) {
  if (
    typeof member !== "string"
    || member.length > 160
    || !/^[a-z][a-z0-9_]*(?:\.[a-zA-Z]\w{0,63}){1,3}$/.test(member)
  ) {
    return
  }
  const parts = member.split(".")
  const module
    = parts.length >= 3 && modules.has(`${parts[0]}.${parts[1]}`)
      ? parts.splice(0, 2).join(".")
      : parts.shift()
  if (parts.length > 2 || ["prototype", "constructor"].includes(parts.at(-1)))
    return
  if (extensions.test(parts.at(-1)) && !/^(?:c?math|logging(?:\.Logger)?)\.log$/.test(member))
    return
  if (parts.length === 2 && !/^[A-Z]/.test(parts[0]) && !lowerClasses.has(`${module}.${parts[0]}`))
    return
  if (module === "asyncio")
    return asyncioPages.get(parts[0])
  if (!modules.has(module) || modules.has(member))
    return
  // These JavaScript spellings often arrive lowercased in search terms.
  if (/^(?:json\.(?:parse|stringify)|math\.(?:random|max|min|round|pow10|PI|E))$/.test(member))
    return
  return module
}

function pythonMember(value) {
  if (typeof value !== "string" || value.length > 16384)
    return
  const query = value.replace(/\b(?:https?:\/\/|www\.|site:\s*)[^\s，。；、]+/gi, " ")
  const qualified
    = /(?<![\w$@./#%=&+\\-])[a-z]\w*(?:\.[a-z]\w*){1,3}(?![\w$@/#%=&+\\-]|\.\w|\?\w+=)/gi
  const comparing = /\b(?:vs|versus|compar\w*|difference\w*)\b|比较|对比|区别|差异/i.test(query)
  let member
  const attached = char =>
    char && /[\p{L}\p{N}\p{M}]/u.test(char) && !/\p{Script=Han}/u.test(char)
  for (const match of query.matchAll(qualified)) {
    const candidate = match[0]
    if (attached(query[match.index - 1]) || attached(query[match.index + candidate.length]))
      continue
    if (!pageFor(candidate)) {
      if (comparing && !/^(?:docs\.)?python\.org$/i.test(candidate))
        return
      continue
    }
    if (member && member !== candidate)
      return
    member = candidate
  }
  return member
}

// Consume whole quoted attributes so that data-id or a quoted example of an
// id cannot stand in for a definition's actual id.
function attributes(raw) {
  const attrs = Object.create(null)
  let end = 0
  for (const match of raw.matchAll(
    /\s+([^\s="'<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gy,
  )) {
    const [, name, double, single, plain] = match
    const key = name.toLowerCase()
    if (key in attrs)
      return
    attrs[key] = double ?? single ?? plain ?? ""
    end = match.index + match[0].length
  }
  if (/^\s*\/?$/.test(raw.slice(end)))
    return attrs
}
const ignored = new Set(
  "head nav aside header footer template noscript svg form iframe pre".split(" "),
)
const blocks = new Set("p br li div tr h1 h2 h3 h4 h5 h6".split(" "))
function definition(html, member, language, text) {
  // Walk Sphinx's dt/dd pairs once. Scripts contain arbitrary '<' characters
  // and must be skipped as raw text before interpreting any other markup.
  const tag = /<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/iy
  let cursor = 0
  let skip
  let phase = ""
  let signature = ""
  let body = ""
  let found
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor)
    if (start < 0)
      break
    if (!skip && phase) {
      const chunk = html.slice(cursor, start)
      if (phase === "signature")
        signature += chunk
      if (phase === "body")
        body += chunk
      if (phase === "next" && chunk.trim())
        return
    }
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4)
      if (end < 0)
        return
      cursor = end + 3
      continue
    }
    if (html.startsWith("<!", start)) {
      const end = html.indexOf(">", start + 2)
      if (end < 0)
        return
      cursor = end + 1
      continue
    }
    tag.lastIndex = start
    const match = tag.exec(html)
    if (!match)
      return
    cursor = tag.lastIndex
    const closing = !!match[1]
    const name = match[2].toLowerCase()
    const raw = match[3]
    if (!closing && ["script", "style", "textarea", "title"].includes(name)) {
      const end = new RegExp(`</${name}\\s*>`, "gi")
      end.lastIndex = cursor
      if (!end.test(html))
        return
      cursor = end.lastIndex
      continue
    }
    if (skip) {
      if (name === skip.name) {
        skip.depth += closing
          ? -1
          : 1
        if (!skip.depth)
          skip = null
      }
      continue
    }
    if (!closing) {
      const attrs = attributes(raw)
      if (!attrs)
        return
      if (
        name === "html"
        && attrs.lang
        && !(language === "zh"
          ? /^zh(?:-cn|-hans)?$/i
          : /^en(?:-[a-z]+)?$/i).test(attrs.lang)
      ) {
        return
      }
      const classes = (attrs.class || "").split(/\s+/)
      if (
        ignored.has(name)
        || attrs.role?.toLowerCase() === "navigation"
        || classes.some(c =>
          [
            "headerlink",
            "sidebar",
            "sphinxsidebar",
            "toctree-wrapper",
          ].includes(c),
        )
        || "hidden" in attrs
        || attrs["aria-hidden"] === "true"
        || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style || "")
        || (phase === "body" && name === "dl")
      ) {
        if (
          !/^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/.test(name)
          && !raw.endsWith("/")
        ) {
          skip = { name, depth: 1 }
        }
        continue
      }
      if (name === "dt" && attrs.id === member) {
        if (found || phase || !["sig-object", "py"].every(c => classes.includes(c)))
          return
        phase = "signature"
        continue
      }
    }
    if (phase === "next") {
      if (closing || name !== "dd")
        return
      phase = "body"
    }
    else if (phase === "signature" && name === "dt" && closing) {
      phase = "next"
    }
    else if (phase === "body" && name === "dd" && closing) {
      const heading = text(signature.replace(/&nbsp;/gi, " "))
        .replace(/¶$/, "")
        .trim()
      const visible = heading.match(/(?:^|\s)([a-z][\w.]*)\s*(?=[([:=]|$)/i)?.[1]
      if (!visible || !(member === visible || member.endsWith(`.${visible}`)))
        return
      const description = text(body.replace(/&nbsp;/gi, " "))
      if (!description || /\p{Script=Han}/u.test(description) !== (language === "zh"))
        return
      found = { heading, description }
      phase = ""
    }
    else if (phase && ["dt", "dd"].includes(name)) {
      return
    }
    else if (phase === "body" && blocks.has(name)) {
      body += " "
    }
  }
  return found
}

const maxBytes = 1024 * 1024
async function readPythonMember(member, { fetcher, signal, text, readText, language } = {}) {
  const page = pageFor(member)
  if (!page || !["zh", "en"].includes(language) || !fetcher || !text || !readText)
    return []
  const address = `https://docs.python.org/${
    language === "zh"
      ? "zh-cn/"
      : ""
  }3/library/${page}.html`
  signal ??= AbortSignal.timeout(5000)
  try {
    signal.throwIfAborted()
    const response = await fetcher(address, {
      signal,
      headers: { Accept: "text/html" },
      credentials: "omit",
      redirect: "error",
    })
    if (
      response.status !== 200
      || response.redirected
      || (response.url && response.url !== address)
      || !/^text\/html\s*(?:;|$)/i.test(response.headers.get("content-type") || "")
      || Number(response.headers.get("content-length")) > maxBytes
    ) {
      await response.body?.cancel()
      return []
    }
    const html = await readText(response, signal, maxBytes)
    signal.throwIfAborted()
    if (typeof html !== "string" || Buffer.byteLength(html) > maxBytes)
      return []
    const entry = definition(html, member, language, text)
    if (!entry)
      return []
    const title
      = member + (language === "zh"
        ? " · Python 3 标准库"
        : " · Python 3 standard library")
    return [
      {
        url: `${address}#${member}`,
        title,
        snippet: entry.description.slice(0, 600),
        excerpt: `${entry.heading.slice(0, 320)}\n${entry.description.slice(0, 1500)}`,
      },
    ]
  }
  catch {
    signal.throwIfAborted()
    return []
  }
}
module.exports = { pythonMember, readPythonMember }
