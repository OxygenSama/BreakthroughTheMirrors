const assert = require("node:assert/strict")
const fs = require("node:fs")
const test = require("node:test")
const vm = require("node:vm")

const source = fs.readFileSync(require.resolve("../public/acrylic.js"), "utf8")
function bounds(left, top, width, height) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  }
}

class Element {
  constructor(tag, id = "", box = bounds(0, 0, 0, 0)) {
    this.tag = tag
    this.id = id
    this.box = box
    this.children = []
    this.attributes = new Map()
    this.classes = new Set()
    this.animations = []
    this.listeners = new Map()
    this.computed = {}
    this.classList = {
      add: name => this.classes.add(name),
      remove: name => this.classes.delete(name),
      contains: name => this.classes.has(name),
    }
    this.style = {
      getPropertyValue(name) {
        return this[name] || ""
      },
      setProperty(name, value) {
        this[name] = value
      },
      removeProperty(name) {
        delete this[name]
      },
    }
  }

  set className(value) {
    this.classes = new Set(value.split(" "))
  }

  set src(value) {
    this.setAttribute("src", value)
  }

  get src() {
    return this.getAttribute("src")
  }

  get firstElementChild() {
    return this.children[0] || null
  }

  get nextElementSibling() {
    const siblings = this.parentElement?.children || []
    return siblings[siblings.indexOf(this) + 1] || null
  }

  getBoundingClientRect() {
    return this.box
  }

  getAnimations() {
    return this.animations
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value))
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null
  }

  matches(selector) {
    return selector.split(",").some((part) => {
      if (part === "dialog:not(:modal)")
        return this.tag === "dialog" && !this.modal
      const selectorWithoutPopover = part.replace("[popover]", "")
      if (part !== selectorWithoutPopover && !this.attributes.has("popover"))
        return false
      if (!selectorWithoutPopover)
        return true
      if (selectorWithoutPopover.startsWith("#"))
        return this.id === selectorWithoutPopover.slice(1)
      if (selectorWithoutPopover.startsWith("."))
        return this.classes.has(selectorWithoutPopover.slice(1))
      return this.tag === selectorWithoutPopover
    })
  }

  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector))
        return child
      const nested = child.querySelector(selector)
      if (nested)
        return nested
    }
    return null
  }

  closest(selector) {
    return this.matches(selector)
      ? this
      : this.parentElement?.closest(selector)
  }

  addEventListener(name, listener) {
    this.listeners.set(name, listener)
  }

  append(node) {
    this.insertBefore(node, null)
  }

  insertBefore(node, next) {
    node.remove()
    node.parentElement = this
    const index = next
      ? this.children.indexOf(next)
      : this.children.length
    this.children.splice(index, 0, node)
  }

  remove() {
    const parent = this.parentElement
    if (!parent)
      return
    parent.children.splice(parent.children.indexOf(this), 1)
    this.parentElement = null
  }
}

function setup() {
  const root = new Element("html")
  root.classList.add("glass-enabled")
  root.style.setProperty("--glass-mix", "100%")
  const shell = new Element("div", "app-shell", bounds(0, 0, 900, 640))
  const stage = new Element("div", "slide-stage", bounds(70, 60, 620, 420))
  const defs = new Element("defs")
  const body = new Element("body")
  const main = new Element("main")
  const events = new Map()
  const observers = new Map()
  const scheduled = []
  const surfaces = []
  const document = {
    documentElement: root,
    body,
    getElementById: () => stage,
    querySelector: selector =>
      ({ "#app-shell": shell, ".brand-symbols defs": defs, main })[selector],
    querySelectorAll: selector => surfaces.filter(node => node.matches(selector)),
    createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
    addEventListener: (name, callback) => events.set(name, callback),
  }
  vm.runInNewContext(source, {
    document,
    Element,
    window: {
      addEventListener: (name, callback) => events.set(name, callback),
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback
      }

      observe(node) {
        observers.set(node, this.callback)
      }
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame(callback) {
      return scheduled.push(callback)
    },
    getComputedStyle: node => ({
      width: `${node.box.width}px`,
      height: `${node.box.height}px`,
      visibility: "visible",
      opacity: "1",
      mixBlendMode: "normal",
      borderLeftWidth: "0.8px",
      borderTopLeftRadius: "16px",
      ...node.computed,
      getPropertyValue: name => node.style.getPropertyValue(name),
    }),
  })
  function surface(tag, id, box, open = true) {
    const node = new Element(tag, id, box)
    node.modal = tag === "dialog"
    surfaces.push(node)
    if (open)
      events.get("beforetoggle")({ target: node, newState: "open" })
    return node
  }
  function slideFrame(url, box, opacity = "1", blend = "normal") {
    const frame = new Element("div")
    const image = new Element("img", "", box)
    image.src = url
    image.naturalWidth = 800
    frame.computed = { opacity, mixBlendMode: blend }
    frame.append(image)
    stage.append(frame)
    return { frame, image }
  }
  function cutouts(owner) {
    const id = owner.style.getPropertyValue("--acrylic-mask").slice(5, -1)
    return defs.children.find(node => node.getAttribute("id") === id)?.children.slice(1) || []
  }
  function tick() {
    scheduled.shift()()
  }
  return {
    root,
    shell,
    stage,
    defs,
    body,
    events,
    observers,
    scheduled,
    surface,
    slideFrame,
    cutouts,
    tick,
  }
}

test("windowed frost follows both moving slide frames and settles to the incoming frame", () => {
  const f = setup()
  const panel = f.surface("aside", "room-interaction", bounds(300, 100, 200, 230))
  const outgoing = f.slideFrame("outgoing.png", bounds(70, 60, 620, 420), ".65")
  const incoming = f.slideFrame("incoming.png", bounds(86, 60, 620, 420), ".35", "plus-lighter")
  incoming.frame.animations = [
    { playState: "running" },
  ]
  f.tick()
  const layer = panel.querySelector(".slide-frost")
  assert.equal(layer.style.getPropertyValue("--overlay-border-width"), "0.8px")
  assert.deepEqual(
    layer.children.map(image => [
      image.src,
      image.style.left,
      image.style.opacity,
      image.style.mixBlendMode,
    ]),
    [
      [
        "outgoing.png",
        "-230.8px",
        ".65",
        "normal",
      ],
      [
        "incoming.png",
        "-214.8px",
        ".35",
        "plus-lighter",
      ],
    ],
  )
  assert.equal(f.scheduled.length, 1)

  const retained = layer.children[1]
  outgoing.frame.remove()
  incoming.image.box = bounds(70, 60, 620, 420)
  incoming.frame.computed = { opacity: "1", mixBlendMode: "normal" }
  incoming.frame.animations = []
  f.tick()
  assert.deepEqual(layer.children, [retained])
  assert.equal(retained.style.left, "-230.8px")
  assert.equal(retained.style.opacity, "1")
  assert.equal(f.scheduled.length, 0)

  incoming.image.box = bounds(75, 60, 620, 420)
  f.observers.get(f.body)([
    { type: "attributes", target: incoming.frame },
  ])
  f.tick()
  assert.equal(retained.style.left, "-225.8px")
})

test("hidden and fullscreen surfaces release their scene mirrors and native cutouts", () => {
  const f = setup()
  const panel = f.surface("aside", "room-interaction", bounds(300, 100, 200, 230))
  f.slideFrame("slide.png", f.stage.box)
  f.tick()
  assert.equal(f.cutouts(f.shell).length, 1)
  assert(panel.classList.contains("has-slide-frost"))

  panel.computed.visibility = "hidden"
  f.observers.get(f.body)([
    { type: "attributes", target: panel },
  ])
  f.tick()
  assert.equal(f.defs.children.length, 0)
  assert.equal(panel.querySelector(".slide-frost"), null)
  assert.equal(panel.classList.contains("has-slide-frost"), false)

  panel.computed.visibility = "visible"
  f.observers.get(f.body)([
    { type: "attributes", target: panel },
  ])
  f.tick()
  assert(panel.classList.contains("has-slide-frost"))
  for (const mode of ["classroom-fullscreen", "glass-local"]) {
    f.root.classList.add(mode)
    f.observers.get(f.root)()
    f.tick()
    assert.equal(f.cutouts(f.shell).length, 0)
    assert.equal(panel.querySelector(".slide-frost"), null)
    assert.equal(panel.classList.contains("acrylic-masked"), false)
    f.root.classList.remove(mode)
    f.observers.get(f.root)()
    f.tick()
    assert(panel.classList.contains("has-slide-frost"))
  }
})

test("popover toggles update overlapping cutouts and keep the interaction button out of the shell mask", () => {
  const f = setup()
  f.surface("button", "interaction-toggle", bounds(590, 140, 25, 70))
  const dialog = f.surface("dialog", "test-dialog", bounds(160, 80, 320, 300))
  f.tick()
  assert.equal(f.cutouts(f.shell).length, 1)
  assert.equal(f.cutouts(dialog).length, 0)

  const menu = f.surface("div", "", bounds(190, 150, 180, 80), false)
  menu.classList.add("select-menu")
  menu.setAttribute("popover", "manual")
  menu.computed.opacity = ".5"
  menu.animations = [
    { playState: "running" },
  ]
  f.root.style.setProperty("--glass-mix", "80%")
  f.events.get("beforetoggle")({ target: menu, newState: "open" })
  f.tick()
  assert.equal(f.cutouts(f.shell).length, 2)
  assert.equal(f.cutouts(dialog)[0].getAttribute("x"), "30")
  assert.equal(f.cutouts(dialog)[0].getAttribute("opacity"), "0.4")
  assert.equal(f.cutouts(menu).length, 0)
  assert.equal(f.scheduled.length, 1)

  menu.animations = []
  menu.computed.visibility = "hidden"
  f.events.get("beforetoggle")({ target: menu, newState: "closed" })
  f.tick()
  assert.equal(f.cutouts(f.shell).length, 1)
  assert.equal(f.cutouts(dialog).length, 0)
  assert.equal(f.scheduled.length, 0)
})
