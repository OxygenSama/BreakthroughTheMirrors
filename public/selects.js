;(() => {
  const controls = new Map()
  let opened = null
  let closing = null
  let revision = 0
  let pendingButton = null
  const duration = value => (matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : value)
  const focusTrigger = (button, request) => {
    const focused = document.activeElement
    if (
      request === revision
      && button.isConnected
      && !button.disabled
      && (!focused || focused === document.body || focused === button)
    ) {
      button.focus({ preventScroll: true })
    }
  }
  function dismiss(immediate = false) {
    revision++
    pendingButton = null
    if (closing && immediate) {
      closing.menu.getAnimations().forEach(animation => animation.cancel())
      window.pojingMotion.removeMenu(closing.menu)
      closing = null
    }
    if (!opened)
      return closing?.finished || Promise.resolve()
    const { button, menu } = opened
    opened = null
    button.setAttribute("aria-expanded", "false")
    menu.style.pointerEvents = "none"
    menu.inert = true
    const time = duration(180)
    if (immediate || !time) {
      window.pojingMotion.removeMenu(menu)
      return Promise.resolve()
    }
    const exit = { menu }
    exit.finished = window.pojingMotion.animateMenu(menu, false, time).then(() => {
      if (closing !== exit)
        return
      closing = null
      window.pojingMotion.removeMenu(menu)
    })
    closing = exit
    return exit.finished
  }
  function sync() {
    for (const [select, button] of controls) {
      if (!select.isConnected) {
        button.remove()
        controls.delete(select)
        continue
      }
      const option = select.selectedOptions[0]
      const label = option?.textContent || "请选择"
      button.firstElementChild.textContent = option?.dataset.shortLabel || label
      button.title = label
      button.disabled = select.matches(":disabled")
    }
    if (opened && (opened.button.disabled || !opened.button.isConnected))
      dismiss(true)
  }
  function attach(select) {
    if (controls.has(select))
      return
    const button = document.createElement("button")
    button.type = "button"
    button.className = "select-trigger"
    button.setAttribute("aria-haspopup", "listbox")
    button.setAttribute("aria-expanded", "false")
    button.setAttribute(
      "aria-label",
      select.getAttribute("aria-label")
      || { "close-action": "关闭窗口操作", "checkin-mode": "自动签到", "presentations": "切换课件" }[
        select.id
      ]
      || "选择",
    )
    select.classList.add("native-select-hidden")
    select.tabIndex = -1
    select.setAttribute("aria-hidden", "true")
    const label = document.createElement("span")
    label.className = "select-trigger-label"
    button.append(label)
    select.after(button)
    controls.set(select, button)
    const open = async () => {
      if (opened?.button === button || pendingButton === button) {
        await dismiss()
        return
      }
      const closing = dismiss()
      const opening = revision
      pendingButton = button
      await closing
      if (opening !== revision)
        return
      pendingButton = null
      sync()
      if (button.disabled || !button.isConnected)
        return
      const menu = document.createElement("div")
      menu.className = "select-menu"
      menu.setAttribute("role", "listbox")
      menu.setAttribute("popover", "manual")
      const { fontFamily, fontSize, fontWeight, letterSpacing } = getComputedStyle(button)
      Object.assign(menu.style, {
        fontFamily,
        fontSize,
        fontWeight,
        letterSpacing,
      })
      const items = document.createElement("div")
      items.className = "select-menu-items"
      for (const option of select.options) {
        if (option.hidden)
          continue
        const item = document.createElement("button")
        item.type = "button"
        item.className = "select-option"
        item.textContent = option.textContent
        item.disabled = option.disabled
        item.setAttribute("role", "option")
        item.setAttribute("aria-selected", String(option.selected))
        item.onclick = async () => {
          if (opened?.menu !== menu)
            return
          const exit = dismiss()
          const request = revision
          // Bind the choice to the current course, thread and account now.
          // Only focus restoration needs to wait for the menu animation.
          if (
            !select.isConnected
            || !select.contains(option)
            || select.matches(":disabled")
            || option.disabled
            || option.hidden
          ) {
            return
          }
          select.value = option.value
          select.dispatchEvent(new Event("change", { bubbles: true }))
          sync()
          await exit
          focusTrigger(button, request)
        }
        items.append(item)
      }
      menu.append(items)
      const r = button.getBoundingClientRect()
      const forcedUp = select.dataset.menuPlacement === "above"
      const below = innerHeight - r.bottom - 16
      const above = r.top - 16
      const width = Math.min(innerWidth - 16, Math.max(r.width, 160))
      const left = Math.max(8, Math.min(r.left + (r.width - width) / 2, innerWidth - width - 8))
      menu.dataset.anchor = select.id
      Object.assign(menu.style, {
        left: `${left}px`,
        top: "8px",
        width: `${width}px`,
        maxHeight: "none",
      })
      ;(select.closest("dialog") || document.body).append(menu)
      menu.showPopover()
      // Measure wrapped option text at the real width, rather than assuming a fixed row height.
      const edges = menu.offsetHeight - items.offsetHeight
      const wanted = Math.min(360, items.scrollHeight + edges)
      const up = forcedUp || (below < Math.min(wanted, 160) && above > below)
      const height = Math.min(wanted, Math.max(48, up ? above : below))
      menu.style.maxHeight = `${height}px`
      items.style.maxHeight = `${Math.max(0, height - edges)}px`
      const actual = menu.getBoundingClientRect().height
      menu.style.top = `${up
        ? Math.max(8, r.top - actual - 7)
        : r.bottom + 7}px`
      opened = { button, menu, anchor: r }
      button.setAttribute("aria-expanded", "true")
      window.pojingMotion.animateMenu(menu, true, duration(200))
      const options = [...items.children].filter(item => !item.disabled)
      function focusOption(item) {
        if (!item)
          return
        item.focus({ preventScroll: true })
        // Keep the page and dialog still. Show the start of a label taller than the menu.
        const bounds = items.getBoundingClientRect()
        const row = item.getBoundingClientRect()
        if (row.top < bounds.top || row.height > bounds.height)
          items.scrollTop += row.top - bounds.top
        else if (row.bottom > bounds.bottom)
          items.scrollTop += row.bottom - bounds.bottom
      }
      focusOption(options.find(x => x.getAttribute("aria-selected") === "true") || options[0])
      menu.onkeydown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          const exit = dismiss()
          const request = revision
          exit.then(() => focusTrigger(button, request))
          return
        }
        if (!options.length)
          return
        let index = options.indexOf(document.activeElement)
        if (event.key === "ArrowDown")
          index = (index + 1) % options.length
        else if (event.key === "ArrowUp")
          index = (index - 1 + options.length) % options.length
        else if (event.key === "Home")
          index = 0
        else if (event.key === "End")
          index = options.length - 1
        else return
        event.preventDefault()
        focusOption(options[index])
      }
    }
    button.onclick = open
    button.onkeydown = (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        open()
      }
    }
    new MutationObserver(sync).observe(select, { childList: true, subtree: true, attributes: true })
    sync()
  }
  document.querySelectorAll("select").forEach(attach)
  window.refreshSelects = (root) => {
    ;(root || document).querySelectorAll("select").forEach(attach)
    sync()
  }
  document.addEventListener("pointerdown", (e) => {
    if (
      (pendingButton && !pendingButton.contains(e.target))
      || (opened && !opened.menu.contains(e.target) && !opened.button.contains(e.target))
    ) {
      dismiss()
    }
  })
  window.addEventListener("resize", () => dismiss())
  document.addEventListener(
    "scroll",
    (event) => {
      if (!opened || opened.menu.contains(event.target))
        return
      const { top, left } = opened.button.getBoundingClientRect()
      const { anchor } = opened
      if (Math.abs(top - anchor.top) > 0.5 || Math.abs(left - anchor.left) > 0.5)
        dismiss()
    },
    true,
  )
  window.syncSelects = sync
  window.closeSelects = (root) => {
    if (root && !root.contains(pendingButton || opened?.button || closing?.menu))
      return Promise.resolve()
    return dismiss(true)
  }
})()
