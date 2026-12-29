const assert = require("node:assert/strict")
const test = require("node:test")
const {
  courseOffset,
  courseFrames,
  captureDisclosure,
  attachDisclosure,
  createToasts,
} = require("../public/ui-motion.js")

test("the complete course page and native view share the same movement curve and end exactly at rest", () => {
  const frames = courseFrames(16)
  assert.equal(frames[0].transform, "translateY(16px)")
  assert.equal(frames.at(-1).transform, "translateY(0px)")
  for (const frame of frames) {
    const native = courseOffset(frame.offset * 320, 320, 16)
    assert.equal(frame.transform, `translateY(${native}px)`)
  }
  assert.equal(courseOffset(100, 0, 16), 0)
  assert.equal(courseOffset(-30, 320, 16), 16)
})

function disclosure() {
  const animations = []
  const summary = {
    nextSibling: {},
    setAttribute() {},
  }
  const body = {
    style: {},
    append() {
      summary.nextSibling = null
    },
    getBoundingClientRect() {
      return {
        height:
          this.visualHeight
          ?? (this.style.height && this.style.height !== "auto"
            ? Number.parseFloat(this.style.height)
            : 72),
      }
    },
    scrollHeight: 62,
    animate(frames, options) {
      let resolve, reject
      const result = {
        frames,
        options,
        finished: new Promise((a, b) => {
          resolve = a
          reject = b
        }),
        finish: () => resolve(),
        cancel: () => reject(new Error("canceled")),
      }
      animations.push(result)
      return result
    },
  }
  const details = {
    open: false,
    ownerDocument: {
      createElement: () => body,
    },
    querySelector: () => summary,
    append() {},
  }
  return { details, summary, body, animations }
}
function explanation(text = "Long answer") {
  const f = disclosure()
  const area = { scrollTop: 0 }
  const document = f.details.ownerDocument
  f.details.textContent = text
  f.details.querySelector = selector => (selector === "summary"
    ? f.summary
    : area)
  f.summary.setAttribute = (name, value) => {
    f.summary[name] = value
  }
  f.summary.getAttribute = name => f.summary[name] ?? null
  for (const node of [f.summary, area]) {
    node.focus = (options) => {
      assert.deepEqual(options, { preventScroll: true })
      document.activeElement = node
    }
  }
  return { ...f, area, document }
}

test("a live update during collapse keeps the intended closed state and summary focus", async (t) => {
  t.after(() => {
    delete globalThis.getComputedStyle
  })
  globalThis.getComputedStyle = () => ({ opacity: "1" })
  const old = explanation()
  old.details.open = true
  attachDisclosure(old.details)
  old.document.activeElement = old.summary
  const closing = old.summary.onclick({
    preventDefault() {},
  })
  assert.equal(old.details.open, true)
  const fresh = explanation()
  attachDisclosure(fresh.details, {
    previous: captureDisclosure(old.details),
  })
  assert.equal(fresh.details.open, false)
  assert.equal(fresh.summary.getAttribute("aria-expanded"), "false")
  assert.equal(fresh.document.activeElement, fresh.summary)
  old.animations[0].finish()
  await closing
  assert.equal(fresh.details.open, false)
})

test("a live update preserves the position and focus only for matching explanation text", () => {
  const old = explanation()
  old.details.open = true
  attachDisclosure(old.details)
  old.document.activeElement = old.area
  old.area.scrollTop = 220
  const previous = captureDisclosure(old.details)
  const fresh = explanation()
  attachDisclosure(fresh.details, { previous })
  assert.equal(fresh.details.open, true)
  assert.equal(fresh.area.scrollTop, 220)
  assert.equal(fresh.document.activeElement, fresh.area)
  const other = explanation("Replacement")
  attachDisclosure(other.details, { previous })
  assert.equal(other.details.open, false)
  assert.equal(other.area.scrollTop, 0)
  assert.equal(other.document.activeElement, undefined)
  assert.equal(captureDisclosure(null), null)
})

test("a live update during expansion does not take focus from another control", async () => {
  const old = explanation()
  attachDisclosure(old.details)
  old.document.activeElement = {}
  const opening = old.summary.onclick({
    preventDefault() {},
  })
  const fresh = explanation()
  attachDisclosure(fresh.details, {
    previous: captureDisclosure(old.details),
  })
  assert.equal(fresh.details.open, true)
  assert.equal(fresh.document.activeElement, undefined)
  old.animations[0].finish()
  await opening
})

test("disclosures measure the natural border box and do not change height when the animation releases", async () => {
  const fixture = disclosure()
  globalThis.getComputedStyle = () => ({ opacity: "1" })
  attachDisclosure(fixture.details)
  const result = fixture.summary.onclick({
    preventDefault() {},
  })
  const animation = fixture.animations[0]
  assert.equal(animation.frames.at(-1).height, "72px")
  assert.equal(fixture.body.style.height, "72px")
  animation.finish()
  await result
  assert.equal(fixture.details.open, true)
  assert.equal(fixture.body.getBoundingClientRect().height, 72)
  assert.equal(fixture.body.style.height, "")
})
test("a disclosure can reverse midway without jumping to the full content height", async () => {
  const fixture = disclosure()
  globalThis.getComputedStyle = () => ({ opacity: ".5" })
  attachDisclosure(fixture.details)
  const opening = fixture.summary.onclick({
    preventDefault() {},
  })
  fixture.body.visualHeight = 30
  const closing = fixture.summary.onclick({
    preventDefault() {},
  })
  const animation = fixture.animations[1]
  assert.equal(animation.frames[0].height, "30px")
  assert.equal(animation.frames[0].opacity, 0.5)
  assert.equal(animation.frames.at(-1).height, "0px")
  animation.finish()
  await Promise.all([opening, closing])
  assert.equal(fixture.details.open, false)
})

function toastHost() {
  const animations = []
  const timers = []
  let host
  const document = {
    defaultView: {
      getComputedStyle: () => ({ opacity: ".7", transform: "matrix(1,0,0,1,0,4)" }),
    },
    createElement: () => ({
      children: [],
      ownerDocument: document,
      className: "",
      setAttribute() {},
      append(...items) {
        for (const item of items) {
          item.parent = this
          this.children.push(item)
        }
      },
      remove() {
        const children = this.parent.children
        children.splice(children.indexOf(this), 1)
      },
      getBoundingClientRect() {
        return { top: 300 - (host.children.length - host.children.indexOf(this)) * 50 }
      },
      animate(frames, options) {
        const item = {
          node: this,
          frames,
          options,
          finished: Promise.resolve(),
          cancel() {},
        }
        animations.push(item)
        return item
      },
    }),
  }
  host = document.createElement("div")
  return {
    host,
    animations,
    timers,
    options: {
      setTimer: (callback, ms) => {
        timers.push({ callback, ms })
        return timers.length
      },
      clearTimer(id) {
        timers[id - 1].cancelled = true
      },
    },
  }
}
test("repeated setup hints refresh the same card, including while it fades out", async () => {
  const f = toastHost()
  const toasts = createToasts(f.host, f.options)
  const setup = message => toasts.push(message, "chat-setup")
  setup("登录")
  setup("登录")
  setup("登录")
  assert.equal(f.host.children.length, 1)
  assert.equal(f.animations.length, 1)
  assert.ok(f.timers[0].cancelled && f.timers[1].cancelled)
  const first = f.host.children[0]
  const closing = f.timers.at(-1).callback()
  setup("添加连接")
  await closing
  assert.equal(f.host.children.length, 1)
  assert.equal(f.host.children[0], first)
  assert.equal(first.children[0].children[0].textContent, "添加连接")
  toasts.push("完成")
  toasts.push("完成")
  setup("添加连接")
  assert.equal(f.host.children.length, 3)
  assert.equal(f.host.children[0], first)
  await f.timers.at(-1).callback()
  assert.equal(f.host.children.length, 2)
})
test("new notifications lift older ones, and dismissal animates out before removing the slot", async () => {
  const fixture = toastHost()
  const toasts = createToasts(fixture.host, fixture.options)
  toasts.push("第一条")
  const first = fixture.host.children[0]
  toasts.push("第二条")
  assert.equal(fixture.host.children.length, 2)
  const lift = fixture.animations.find(item => item.node === first)
  assert.equal(lift.frames[0].transform, "translateY(50px)")
  assert.equal(lift.frames.at(-1).transform, "translateY(0)")
  assert(fixture.timers.every(timer => timer.ms === 3000))
  assert.equal(fixture.host.children[1].children[0].children.length, 1)
  const dismissed = fixture.timers[1].callback()
  assert.equal(fixture.host.children.length, 2)
  const exit = fixture.animations.at(-1)
  assert.equal(exit.frames[0].opacity, ".7")
  assert.equal(exit.frames.at(-1).opacity, 0)
  assert.equal(exit.options.fill, "forwards")
  await dismissed
  assert.equal(fixture.host.children.length, 1)
  assert.equal(fixture.host.children[0], first)
})
test("reduced motion removes entrance, exit, and stack reposition durations", async () => {
  const fixture = toastHost()
  const toasts = createToasts(fixture.host, {
    ...fixture.options,
    reducedMotion: () => true,
  })
  toasts.push("第一条")
  toasts.push("第二条")
  await fixture.timers[1].callback()
  assert(fixture.animations.every(item => item.options.duration === 0))
})
test("only a complete click outside the account or login dialog dismisses it", () => {
  const handlers = {}
  const dialog = {
    getBoundingClientRect: () => ({
      left: 100,
      top: 100,
      right: 300,
      bottom: 250,
    }),
    addEventListener: (type, handler) => {
      handlers[type] = handler
    },
  }
  let count = 0
  require("../public/ui-motion.js").attachOutsideDismiss(dialog, () => count++)
  const outside = { target: dialog, clientX: 50, clientY: 50 }
  const inside = { target: dialog, clientX: 150, clientY: 150 }
  handlers.pointerdown(inside)
  handlers.click(outside)
  assert.equal(count, 0)
  handlers.pointerdown(outside)
  handlers.click(inside)
  assert.equal(count, 0)
  handlers.pointerdown(outside)
  handlers.click(outside)
  assert.equal(count, 1)
  handlers.pointerdown(outside)
  handlers.close()
  handlers.click(outside)
  assert.equal(count, 1)
})

test("course pin reordering moves the whole tile and settles without a fade", () => {
  const animations = []
  const node = {
    dataset: { courseItem: "42" },
    getBoundingClientRect: () => ({ left: 10, top: 100 }),
    animate: (frames, options) => animations.push({ frames, options }),
  }
  const before = new Map([
    [
      "42",
      { left: 310, top: 200 },
    ],
  ])
  require("../public/ui-motion.js").animateReorder([node], before)
  assert.equal(animations[0].frames[0].transform, "translate(300px,100px)")
  assert.equal(animations[0].frames[1].transform, "translate(0,0)")
  assert.equal(animations[0].frames[0].opacity, undefined)
  require("../public/ui-motion.js").animateReorder([node], before, { reducedMotion: true })
  assert.equal(animations.length, 1)
})

test("notifications retain at most three slots even during rapid pushes", () => {
  const f = toastHost()
  const toasts = createToasts(f.host, f.options)
  for (let i = 0; i < 8; i++) toasts.push(String(i))
  assert.equal(f.host.children.length, 3)
  assert.deepEqual(
    f.host.children.map(s => s.children[0].children[0].textContent),
    ["5", "6", "7"],
  )
})
