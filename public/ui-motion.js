;(function (root) {
  const courseOffset = (elapsed, duration = 320, distance = 16) =>
    distance * (1 - Math.max(0, Math.min(1, duration
      ? elapsed / duration
      : 1))) ** 3
  const courseFrames = (distance = 16) =>
    Array.from({ length: 33 }, (_, i) => ({
      offset: i / 32,
      transform: `translateY(${courseOffset(i, 32, distance)}px)`,
    }))
  function createToasts(
    host,
    {
      reducedMotion = () => false,
      lifetime = 3000,
      setTimer = setTimeout,
      clearTimer = clearTimeout,
    } = {},
  ) {
    const entries = []
    const layout = new Map()
    const duration = n => (reducedMotion()
      ? 0
      : n)
    const positions = () =>
      new Map(entries.map(entry => [entry, entry.slot.getBoundingClientRect().top]))
    function reflow(before) {
      for (const entry of entries) {
        const previous = before.get(entry)
        layout.get(entry)?.cancel()
        layout.delete(entry)
        if (previous === undefined)
          continue
        const dy = previous - entry.slot.getBoundingClientRect().top
        if (Math.abs(dy) > 0.1) {
          layout.set(
            entry,
            entry.slot.animate(
              [
                { transform: `translateY(${dy}px)` },
                { transform: "translateY(0)" },
              ],
              {
                duration: duration(300),
                easing: "cubic-bezier(.2,.8,.2,1)",
              },
            ),
          )
        }
      }
    }
    async function dismiss(entry) {
      if (entry.closing)
        return
      entry.closing = true
      clearTimer(entry.timer)
      entry.card.setAttribute?.("data-acrylic-motion", "closing")
      const visible = host.ownerDocument.defaultView?.getComputedStyle(entry.card)
      const from = {
        opacity: visible?.opacity || 1,
        transform: visible?.transform || "translateY(0) scale(1)",
      }
      entry.enter?.cancel()
      const animation = entry.card.animate(
        [
          from,
          { opacity: 0, transform: "translateY(9px) scale(.985)" },
        ],
        {
          duration: duration(190),
          easing: "cubic-bezier(.4,0,1,1)",
          fill: "forwards",
        },
      )
      entry.exit = animation
      await animation.finished.catch(() => {})
      if (entry.exit !== animation)
        return
      const before = positions()
      const index = entries.indexOf(entry)
      if (index < 0)
        return
      entries.splice(index, 1)
      layout.get(entry)?.cancel()
      layout.delete(entry)
      entry.slot.remove()
      reflow(before)
      if (!entries.length)
        host.hidePopover?.()
    }
    function push(message, group) {
      const current = group && entries.find(entry => entry.group === group)
      if (current) {
        clearTimer(current.timer)
        if (current.closing) {
          current.closing = false
          current.exit.cancel()
          current.exit = null
          current.card.removeAttribute?.("data-acrylic-motion")
        }
        if (current.text.textContent !== String(message))
          current.text.textContent = String(message)
        current.timer = setTimer(() => dismiss(current), lifetime)
        return
      }
      if (host.showPopover) {
        if (host.matches(":popover-open"))
          host.hidePopover()
        host.showPopover()
      }
      const before = positions()
      while (entries.length >= 3) {
        const old = entries.shift()
        old.closing = true
        clearTimer(old.timer)
        old.enter?.cancel()
        layout.get(old)?.cancel()
        layout.delete(old)
        old.slot.remove()
      }
      const slot = host.ownerDocument.createElement("div")
      const card = host.ownerDocument.createElement("div")
      const text = host.ownerDocument.createElement("span")
      slot.className = "toast-slot"
      card.className = "toast-card"
      text.textContent = String(message)
      card.append(text)
      slot.append(card)
      host.append(slot)
      const entry = {
        slot,
        card,
        text,
        group,
        closing: false,
      }
      entries.push(entry)
      reflow(before)
      entry.enter = card.animate(
        [
          { opacity: 0, transform: "translateY(16px) scale(.985)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        {
          duration: duration(280),
          easing: "cubic-bezier(.16,1,.3,1)",
        },
      )
      entry.timer = setTimer(() => dismiss(entry), lifetime)
    }
    return { push }
  }
  // <details> stays open during the closing animation. The summary records
  // the user's last choice even if a classroom update replaces the element.
  function captureDisclosure(details) {
    if (!details)
      return null
    const summary = details.querySelector("summary")
    const area = details.querySelector("[role=\"region\"]")
    const expanded = summary.getAttribute("aria-expanded")
    const active = details.ownerDocument.activeElement
    return {
      text: details.textContent,
      open: expanded === null
        ? details.open
        : expanded === "true",
      scrollTop: area?.scrollTop || 0,
      focus: active === summary
        ? "summary"
        : area && active === area
          ? "content"
          : null,
    }
  }
  function attachDisclosure(
    details,
    { reducedMotion = () => false, duration = 300, previous } = {},
  ) {
    const summary = details.querySelector("summary")
    const body = details.ownerDocument.createElement("div")
    body.className = "disclosure-content"
    while (summary.nextSibling) body.append(summary.nextSibling)
    details.append(body)
    if (previous && previous.text === details.textContent) {
      details.open = previous.open
      const area = details.querySelector("[role=\"region\"]")
      if (details.open && area && previous.scrollTop)
        area.scrollTop = previous.scrollTop
      if (previous.focus) {
        const target = previous.focus === "content" && details.open && area
          ? area
          : summary
        target.focus({ preventScroll: true })
      }
    }
    let current
    let desired = details.open
    summary.setAttribute("aria-expanded", String(desired))
    summary.onclick = async (event) => {
      event.preventDefault()
      desired = !desired
      const before = details.open
        ? body.getBoundingClientRect().height
        : 0
      const opacity = details.open
        ? Number(getComputedStyle(body).opacity)
        : 0
      current?.cancel()
      details.open = true
      summary.setAttribute("aria-expanded", String(desired))
      body.style.height = "auto"
      const target = desired
        ? body.getBoundingClientRect().height
        : 0
      // Commit the exact measured end size before releasing the animation's fill.
      body.style.height = `${target}px`
      body.style.overflow = "clip"
      const animation = body.animate(
        [
          { height: `${before}px`, opacity },
          {
            height: `${target}px`,
            opacity: desired ? 1 : 0,
          },
        ],
        {
          duration: reducedMotion()
            ? 0
            : duration,
          easing: "cubic-bezier(.2,.8,.2,1)",
          fill: "forwards",
        },
      )
      current = animation
      try {
        await animation.finished
      }
      catch {
        return
      }
      if (current !== animation)
        return
      details.open = desired
      animation.cancel()
      body.style.height = ""
      body.style.overflow = ""
      current = null
    }
  }
  function attachOutsideDismiss(dialog, dismiss) {
    let beganOutside = false
    const outside = (event) => {
      const r = dialog.getBoundingClientRect()
      return (
        event.target === dialog
        && (event.clientX < r.left
          || event.clientX > r.right
          || event.clientY < r.top
          || event.clientY > r.bottom)
      )
    }
    dialog.addEventListener("pointerdown", (event) => {
      beganOutside = outside(event)
    })
    dialog.addEventListener("click", (event) => {
      if (beganOutside && outside(event))
        dismiss()
      beganOutside = false
    })
    dialog.addEventListener("close", () => {
      beganOutside = false
    })
  }
  function createDialogLifecycle({
    reducedMotion = () => false,
    beforeModal = () => {},
    afterClose = () => {},
  } = {}) {
    const exits = new WeakMap()
    function cancelExit(dialog) {
      const exit = exits.get(dialog)
      exits.delete(dialog)
      dialog.classList.remove("closing")
      exit?.resolve(false)
    }
    function show(dialog, { modal = true } = {}) {
      cancelExit(dialog)
      if (dialog.open)
        return
      if (modal) {
        beforeModal()
        dialog.showModal()
      }
      else {
        dialog.show()
      }
    }
    function closeNow(dialog) {
      cancelExit(dialog)
      if (dialog.open)
        dialog.close()
    }
    function dismiss(dialog, after) {
      const pending = exits.get(dialog)
      if (pending)
        return pending.promise
      if (!dialog.open)
        return Promise.resolve(false)
      const exit = Promise.withResolvers()
      exits.set(dialog, exit)
      dialog.classList.add("closing")
      function finish() {
        if (exits.get(dialog) !== exit)
          return
        exits.delete(dialog)
        dialog.classList.remove("closing")
        if (!dialog.open) {
          exit.resolve(false)
          return
        }
        try {
          dialog.close()
          afterClose()
          after?.()
          exit.resolve(true)
        }
        catch (error) {
          exit.reject(error)
        }
      }
      if (reducedMotion()) {
        finish()
      }
      else {
        const transitions = dialog
          .getAnimations({ subtree: true })
          .filter(
            animation => animation.effect?.target === dialog && animation.transitionProperty,
          )
        Promise.allSettled(transitions.map(animation => animation.finished)).then(finish)
      }
      return exit.promise
    }
    return { show, dismiss, closeNow }
  }
  function animateReorder(elements, before, { reducedMotion = false } = {}) {
    if (reducedMotion)
      return
    for (const element of elements) {
      const previous = before.get(element.dataset.courseItem)
      if (!previous)
        continue
      const next = element.getBoundingClientRect()
      const dx = previous.left - next.left
      const dy = previous.top - next.top
      if (Math.abs(dx) + Math.abs(dy) > 0.5) {
        element.animate(
          [
            { transform: `translate(${dx}px,${dy}px)` },
            { transform: "translate(0,0)" },
          ],
          { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" },
        )
      }
    }
  }
  const listTransitions = new WeakMap()
  function animateListChange(list, paint) {
    const start = list.getBoundingClientRect()
    const before = new Map(
      Array.from(list.children, row => [
        row.dataset.courseRow || "",
        {
          row,
          top: row.getBoundingClientRect().top - start.top,
          opacity: Number(getComputedStyle(row).opacity),
        },
      ]),
    )
    listTransitions.get(list)?.cancel()
    paint()
    const end = list.getBoundingClientRect()
    const timing = { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }
    const height = list.animate(
      [
        { height: `${start.height}px` },
        { height: `${end.height}px` },
      ],
      timing,
    )
    listTransitions.set(list, height)
    list.classList.add("course-list-moving")
    const top = list.getBoundingClientRect().top
    const next = new Set()
    for (const row of list.children) {
      const key = row.dataset.courseRow || ""
      next.add(key)
      const previous = before.get(key)
      const offset = previous
        ? previous.top - (row.getBoundingClientRect().top - top)
        : 6
      if (!previous || Math.abs(offset) > 0.5 || previous.opacity < 1) {
        row.animate(
          [
            { opacity: previous?.opacity ?? 0, transform: `translateY(${offset}px)` },
            { opacity: 1, transform: "translateY(0)" },
          ],
          timing,
        )
      }
    }
    for (const [key, { row, top, opacity }] of before) {
      if (next.has(key))
        continue
      const outgoing = row.cloneNode(true)
      outgoing.inert = true
      outgoing.setAttribute("aria-hidden", "true")
      outgoing.classList.add("course-list-departing")
      outgoing.style.top = `${top}px`
      list.append(outgoing)
      outgoing
        .animate([
          { opacity },
          { opacity: 0, transform: "translateY(-4px)" },
        ], {
          ...timing,
          fill: "forwards",
        })
        .finished
        .then(
          () => outgoing.remove(),
          () => outgoing.remove(),
        )
    }
    function finish() {
      if (listTransitions.get(list) !== height)
        return
      listTransitions.delete(list)
      list.classList.remove("course-list-moving")
    }
    height.finished.then(finish, finish)
  }

  function removeMenu(menu) {
    menu.remove()
  }
  function animateMenu(menu, opening, duration) {
    if (!duration)
      return Promise.resolve()
    const fromOpacity = opening
      ? 0
      : Number(getComputedStyle(menu).opacity)
    menu.getAnimations().forEach(animation => animation.cancel())
    const options = {
      duration,
      easing: opening ? "cubic-bezier(.2,.7,.3,1)" : "ease-in",
      fill: opening ? "none" : "forwards",
    }
    return menu
      .animate(
        [
          { opacity: fromOpacity },
          {
            opacity: opening ? 1 : 0,
          },
        ],
        options,
      )
      .finished
      .catch(() => {})
  }

  const api = {
    courseOffset,
    courseFrames,
    createToasts,
    captureDisclosure,
    attachDisclosure,
    attachOutsideDismiss,
    createDialogLifecycle,
    animateReorder,
    animateListChange,
    animateMenu,
    removeMenu,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingMotion = api
})(globalThis)
