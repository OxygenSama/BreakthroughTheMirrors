;(() => {
  const root = document.documentElement
  const shell = document.querySelector("#app-shell")
  const defs = document.querySelector(".brand-symbols defs")
  const stage = document.getElementById("slide-stage")
  const slideSurface = "dialog,#notifications-panel,#room-interaction"
  const mirrors = new Map()
  const slideGeometry = new WeakMap()
  const opened = new WeakMap()
  let order = 0
  function layerOrder(owner) {
    if (owner.id === "interaction-toggle")
      return -2
    if (owner.id === "room-interaction")
      return -1
    if (owner.matches("dialog:not(:modal)"))
      return 0
    return (
      opened.get(owner.classList.contains("toast-card")
        ? owner.closest("#toast-stack")
        : owner)
      || 0
    )
  }
  const selector
    = "dialog,#notifications-panel,#interaction-toggle,#room-interaction,.select-menu[popover],.toast-card"
  // Include the shared floating shadow outside the rounded surface in the mask.
  const shadowPadding = 80
  const boundsObserver = new ResizeObserver(schedule)
  const surfaces = new Set()
  const masks = new Map()
  let frame = 0
  let serial = 0
  let watchingStage = false
  const svg = (tag, attributes = {}) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag)
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
    return node
  }
  function schedule() {
    if (!frame)
      frame = requestAnimationFrame(sync)
  }
  const isMoving = element =>
    element
      .getAnimations()
      .some(animation => animation.playState === "running" || animation.pending)
  function setAttribute(node, name, value) {
    const text = String(value)
    if (node.getAttribute(name) !== text)
      node.setAttribute(name, text)
  }
  function removeMask(owner) {
    const mask = masks.get(owner)
    if (!mask)
      return
    mask.node.remove()
    masks.delete(owner)
    owner.classList.remove("acrylic-masked")
    owner.style.removeProperty("--acrylic-mask")
  }
  function paintMask(owner, bounds, holes, width = bounds.width, height = bounds.height) {
    if (!holes.length || !bounds.width || !bounds.height) {
      removeMask(owner)
      return
    }
    const padding = owner === shell
      ? 0
      : shadowPadding
    let mask = masks.get(owner)
    if (!mask) {
      const id = `acrylic-mask-${++serial}`
      const node = svg("mask", {
        id,
        "x": -padding,
        "y": -padding,
        "maskUnits": "userSpaceOnUse",
        "mask-type": "luminance",
      })
      const base = svg("rect", { x: -padding, y: -padding, fill: "white" })
      node.append(base)
      defs.append(node)
      mask = { node, base, holes: [] }
      masks.set(owner, mask)
      owner.style.setProperty("--acrylic-mask", `url(#${id})`)
      owner.classList.add("acrylic-masked")
    }
    const xScale = width / bounds.width
    const yScale = height / bounds.height
    for (const node of [mask.node, mask.base]) {
      setAttribute(node, "width", width + 2 * padding)
      setAttribute(node, "height", height + 2 * padding)
    }
    for (let i = 0; i < holes.length; i++) {
      if (!mask.holes[i]) {
        const hole = svg("rect", { fill: "black" })
        mask.node.append(hole)
        mask.holes.push(hole)
      }
      const { rect, radius, opacity, width: sourceWidth, height: sourceHeight } = holes[i]
      const hole = mask.holes[i]
      const values = {
        x: (rect.left - bounds.left) * xScale,
        y: (rect.top - bounds.top) * yScale,
        width: rect.width * xScale,
        height: rect.height * yScale,
        rx: ((radius * rect.width) / sourceWidth) * xScale,
        ry: ((radius * rect.height) / sourceHeight) * yScale,
        opacity,
      }
      for (const [name, value] of Object.entries(values)) setAttribute(hole, name, value)
    }
    while (mask.holes.length > holes.length) mask.holes.pop().remove()
  }
  const intersectsShadow = (a, b) =>
    a.right + shadowPadding > b.left
    && b.right > a.left - shadowPadding
    && a.bottom + shadowPadding > b.top
    && b.bottom > a.top - shadowPadding
  function slideFrames() {
    const stageRect = stage.getBoundingClientRect()
    const sources = []
    if (!stageRect.width || !stageRect.height)
      return sources
    for (const frame of stage.children) {
      const image = frame.querySelector("img")
      if (!image?.naturalWidth)
        continue
      const rect = image.getBoundingClientRect()
      const style = getComputedStyle(frame)
      if (!rect.width || !rect.height || style.visibility === "hidden")
        continue
      sources.push({
        frame,
        rect,
        url: image.currentSrc || image.src,
        opacity: style.opacity,
        blend: style.mixBlendMode,
      })
    }
    return sources
  }
  function syncSlideFrost(shown) {
    const panels = shown
      ? [
          ...shown.values(),
        ].filter(s => s.opacity > 0 && s.owner.matches(slideSurface))
      : []
    if (watchingStage !== !!panels.length) {
      watchingStage = !!panels.length
      if (watchingStage)
        boundsObserver.observe(stage)
      else boundsObserver.unobserve(stage)
    }
    const sources = panels.length
      ? slideFrames()
      : []
    const visible = sources.some(source => Number(source.opacity) > 0)
    const moving = sources.some(({ frame }) => isMoving(frame))
    const owners = new Set(panels.map(panel => panel.owner))
    for (const [owner, { layer }] of mirrors) {
      if (visible && owners.has(owner))
        continue
      owner.classList.remove("has-slide-frost")
      layer.remove()
      mirrors.delete(owner)
    }
    if (!visible)
      return moving
    const activeFrames = new Set(sources.map(source => source.frame))
    for (const { owner, rect, width, height, border } of panels) {
      let entry = mirrors.get(owner)
      if (!entry) {
        const layer = document.createElement("div")
        layer.className = "slide-frost"
        layer.setAttribute("aria-hidden", "true")
        owner.append(layer)
        entry = {
          layer,
          frames: new Map(),
        }
        mirrors.set(owner, entry)
        owner.classList.add("has-slide-frost")
      }
      const { layer, frames } = entry
      for (const [frame, mirror] of frames) {
        if (!activeFrames.has(frame)) {
          mirror.remove()
          frames.delete(frame)
        }
      }
      const stroke = `${border}px`
      if (layer.style.getPropertyValue("--overlay-border-width") !== stroke)
        layer.style.setProperty("--overlay-border-width", stroke)
      // The padding box starts inside the stroke. At fractional DPI clientLeft rounds it.
      const xScale = width / rect.width
      const yScale = height / rect.height
      let previous = null
      for (const { frame, rect: bounds, url, opacity, blend } of sources) {
        let mirror = frames.get(frame)
        if (!mirror) {
          mirror = document.createElement("img")
          mirror.alt = ""
          frames.set(frame, mirror)
        }
        const next = previous ? previous.nextElementSibling : layer.firstElementChild
        if (next !== mirror)
          layer.insertBefore(mirror, next)
        previous = mirror
        if (mirror.getAttribute("src") !== url)
          mirror.src = url
        const x = (bounds.left - rect.left) * xScale - border
        const y = (bounds.top - rect.top) * yScale - border
        const size = [
          x,
          y,
          bounds.width * xScale,
          bounds.height * yScale,
        ]
        const geometry = [...size, opacity, blend].join(",")
        if (slideGeometry.get(mirror) === geometry)
          continue
        slideGeometry.set(mirror, geometry)
        const [left, top, imageWidth, imageHeight] = size.map(value => `${value}px`)
        Object.assign(mirror.style, {
          left,
          top,
          width: imageWidth,
          height: imageHeight,
          opacity,
          mixBlendMode: blend,
        })
      }
    }
    return moving
  }
  function sync() {
    frame = 0
    // Fullscreen and non-native glass sample the actual content beneath the overlay.
    if (
      !root.matches(".glass-enabled,.glass-cover")
      || root.matches(".classroom-fullscreen,.glass-local")
    ) {
      for (const owner of masks.keys()) removeMask(owner)
      surfaces.clear()
      boundsObserver.disconnect()
      syncSlideFrost()
      return
    }
    const mix = Number.parseFloat(getComputedStyle(root).getPropertyValue("--glass-mix")) / 100
    let moving = root
      .getAnimations()
      .some(animation => animation.transitionProperty === "--glass-mix")
    const shown = new Map()
    for (const owner of document.querySelectorAll(selector)) {
      const rect = owner.getBoundingClientRect()
      if (rect.width && rect.height) {
        const style = getComputedStyle(owner)
        if (style.visibility === "hidden")
          continue
        // All surfaces use border-box. Keep subpixel sizes for mask and image alignment.
        const width = Number.parseFloat(style.width) || owner.offsetWidth
        const height = Number.parseFloat(style.height) || owner.offsetHeight
        if (!width || !height)
          continue
        const border = Number.parseFloat(style.borderLeftWidth) || 0
        const opacity = Number(style.opacity) * mix
        shown.set(owner, {
          owner,
          rect,
          width,
          height,
          border,
          radius: Number.parseFloat(style.borderTopLeftRadius) || 0,
          opacity,
        })
        if (!surfaces.has(owner)) {
          boundsObserver.observe(owner)
          surfaces.add(owner)
        }
        moving
          ||= isMoving(owner)
            || (owner.classList.contains("toast-card") && isMoving(owner.parentElement))
      }
    }
    for (const owner of surfaces) {
      if (!shown.has(owner)) {
        boundsObserver.unobserve(owner)
        surfaces.delete(owner)
        removeMask(owner)
      }
    }
    // The classroom controls sit below the native top layer, which follows open order.
    const layers = [...surfaces]
      .sort((a, b) => layerOrder(a) - layerOrder(b))
      .map(owner => shown.get(owner))
    // The cutout leaves room for the desktop and the blurred copy of the current slide.
    const slidesMoving = syncSlideFrost(shown)
    const nativeSurfaces = layers.filter(
      ({ owner, opacity }) => opacity > 0 && owner.id !== "interaction-toggle",
    )
    paintMask(shell, shell.getBoundingClientRect(), nativeSurfaces)
    layers.forEach(({ owner, rect, width, height }, index) => {
      paintMask(
        owner,
        rect,
        layers
          .slice(index + 1)
          .filter(layer => layer.opacity > 0 && intersectsShadow(rect, layer.rect)),
        width,
        height,
      )
    })
    if (moving || slidesMoving)
      schedule()
  }
  const relevant = node =>
    node instanceof Element && (node.matches(selector) || node.querySelector(selector))
  new MutationObserver((records) => {
    if (
      records.some(record =>
        record.type === "childList"
          ? record.target === stage || [
            ...record.addedNodes,
            ...record.removedNodes,
          ].some(relevant)
          : record.target.matches("#official-page,#classroom,#room")
            || record.target.matches(selector)
            || (watchingStage && record.target.parentElement === stage),
      )
    ) {
      schedule()
    }
  }).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "open",
      "class",
      "style",
      "data-acrylic-motion",
    ],
  })
  new MutationObserver(schedule).observe(root, {
    attributeFilter: ["class", "data-mode"],
  })
  // The top layer follows opening order, including multiple changes in a frame.
  document.addEventListener(
    "beforetoggle",
    (event) => {
      if (event.newState === "open" && event.target.matches?.("dialog,[popover]"))
        opened.set(event.target, ++order)
      if (event.target.matches?.(`${selector},#toast-stack`))
        schedule()
    },
    true,
  )
  document.addEventListener(
    "toggle",
    (event) => {
      if (event.target.matches?.(`${selector},#toast-stack`))
        schedule()
    },
    true,
  )
  document.addEventListener(
    "transitionrun",
    (event) => {
      if (event.target.matches?.(selector))
        schedule()
    },
    true,
  )
  stage.addEventListener("load", schedule, true)
  document.querySelector("main").addEventListener(
    "scroll",
    () => {
      if (mirrors.size)
        schedule()
    },
    { passive: true },
  )
  window.addEventListener("resize", schedule)
  schedule()
})()
