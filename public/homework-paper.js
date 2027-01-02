;(function (root) {
  "use strict"

  // One course leaf can be reassigned. A matching leaf ID never outweighs
  // two different known exam numbers, even if both papers use the same questions.
  function examNumber(item) {
    return (item?.type ?? item?.activityType) === 5
      ? String(item.examId || item.resourceId || "")
      : ""
  }
  function homeworkKey(item) {
    const exam = examNumber(item)
    return exam
      ? `${item.courseId}:exam:${exam}`
      : item.id
  }
  function sameHomework(item, other) {
    if (item.courseId && other.courseId && String(item.courseId) !== String(other.courseId))
      return false
    const type = item.type ?? item.activityType
    const otherType = other.type ?? other.activityType
    if (type && otherType && type !== otherType)
      return false
    if (examNumber(item) && examNumber(other))
      return homeworkKey(item) === homeworkKey(other)
    return item.id === other.id || homeworkKey(item) === homeworkKey(other)
  }
  // Old versions could persist a course job and a classroom job independently.
  // Both the list and the writer must honor a lost receipt in either order.
  function jobPriority(job) {
    if (job.submissionIssue === "uncertain")
      return 5
    if (job.status === "submitted")
      return 4
    if (job.status === "submitting")
      return 3
    return job.referenceOnly ? 1 : 2
  }

  function answered(question, values) {
    if (!values?.length)
      return false
    if (question.type === 4 && values.length < (question.blanks || 1))
      return false
    return values.every(value => typeof value === "string" && !!value.trim())
  }
  function choose(question, values, key) {
    if (question.type !== 2)
      return [key]
    const selected = new Set(values)
    if (!selected.delete(key))
      selected.add(key)
    return question.options.map(option => String(option.key)).filter(k => selected.has(k))
  }

  // Keep manually edited answers across polling and page changes. A fresh
  // generation fills gaps; a verified platform answer always wins.
  function reconcile(questions, responses, draft, fill) {
    const incoming = new Map(responses.map(r => [
      String(r.id),
      r,
    ]))
    return questions.map((question) => {
      const id = String(question.id)
      const next = incoming.get(id)
      const shape = JSON.stringify([
        question.type,
        question.groupId,
        question.groupHtml,
        question.body,
        question.options,
        question.blanks,
      ])
      const old = draft.get(id)
      let values = next?.values?.map(String) || []
      const baseline = values
      let dirty = false
      if (!next?.locked && old?.dirty && old.shape === shape) {
        dirty = !fill || old.values.some(value => value.trim())
        if (fill && question.type === 4 && values.length) {
          values = Array.from(
            {
              length: Math.max(values.length, old.values.length),
            },
            (_, i) => (old.values[i]?.trim()
              ? old.values[i]
              : (values[i] ?? "")),
          )
        }
        else if (!fill || answered(question, old.values) || !values.length) {
          values = old.values
        }
      }
      const row = {
        id,
        shape,
        values,
        baseline,
        locked: !!next?.locked,
        dirty,
      }
      draft.set(id, row)
      return row
    })
  }

  // Judge the current draft, never a stale comparison from an earlier save.
  function compareReference(question, values, expected) {
    if (!answered(question, expected))
      return
    if (question.options?.length) {
      const actual = new Set(values)
      return actual.size === expected.length && expected.every(key => actual.has(key))
    }
    const normalize = value => value.trim().replace(/\s+/g, " ").toLowerCase()
    const same
      = values.length === expected.length
        && expected.every((text, i) => normalize(text) === normalize(values[i]))
    // Other wording in a free response is not proof of an incorrect answer.
    if (question.type !== 5 || same)
      return same
  }
  function questionState(question, row, answer, { checking = false } = {}) {
    const values = row.values
    const done = answered(question, values)
    if (!done) {
      if (values.some(value => value?.trim()))
        return { grade: "pending", label: "未答完" }
      return checking
        ? { grade: "pending", label: "生成中" }
        : { grade: "empty", label: "未作答" }
    }
    if (checking)
      return { grade: "pending", label: "核对中" }
    if (!answer)
      return { grade: "pending", label: "已作答 · 待核对" }
    const correct = compareReference(question, values, answer.referenceValues)
    if (correct === undefined) {
      return {
        grade: "pending",
        label: question.type === 5
          ? "待批阅"
          : "已作答 · 待核对",
      }
    }
    if (correct)
      return { grade: "correct", label: "与参考一致" }
    if (answer.adjusted && !row.dirty)
      return { grade: "incorrect", label: "已调整 · 与参考不同" }
    return { grade: "incorrect", label: "与参考不同" }
  }

  function create({ $, esc, html, explanation, reducedMotion, onReadonly, revealSlideNumber }) {
    const dialog = $("#homework-plan-dialog")
    const host = $("#homework-preview")
    const nav = $("#homework-preview-nav")
    const strip = $("#homework-question-strip")
    const prev = $("#homework-preview-prev")
    const next = $("#homework-preview-next")
    const page = $("#homework-preview-page")
    const body = $("#homework-preview-question")
    const group = $("#homework-preview-group")
    const status = $("#homework-preview-state")
    const scroll = $("#homework-plan-scroll")
    const position = $("#homework-preview-index")
    const kind = $("#homework-preview-kind")
    const content = $("#homework-plan-content")
    const placeholder = $("#homework-placeholder")
    const drafts = new Map()
    let checking = false
    let session
    let questions = []
    let rows = []
    let index = 0
    let editable = false
    let answers = []
    let completed = false
    let visiblePage = ""
    let visibleGroup = ""
    let detailsSignature = ""
    let lastWidth = 0
    let measureFrame = 0
    const animations = new WeakMap()
    let resizing
    let painted = false
    function beforeLayout() {
      if (!painted || !dialog.open || dialog.classList.contains("closing") || reducedMotion())
        return
      return {
        width: dialog.offsetWidth,
        height: dialog.offsetHeight,
        overflow: !scroll.hasAttribute("data-fits") && scroll.scrollHeight > scroll.clientHeight,
      }
    }
    function cancelResize() {
      resizing?.cancel()
      resizing = undefined
      scroll.removeAttribute("data-fits")
    }
    function afterLayout(before) {
      painted = true
      if (!before || !dialog.open)
        return
      cancelResize()
      const width = dialog.offsetWidth
      const height = dialog.offsetHeight
      if (width === before.width && height === before.height)
        return
      // While the dialog grows, a short page can temporarily exceed the old height.
      // Reserve the same gutter and only clip when neither resting page needs a bar.
      scroll.toggleAttribute(
        "data-fits",
        !before.overflow && scroll.scrollHeight <= scroll.clientHeight,
      )
      const keyframes = [
        { height: `${before.height}px` },
        { height: `${height}px` },
      ]
      if (width !== before.width) {
        keyframes[0].width = `${before.width}px`
        keyframes[1].width = `${width}px`
      }
      resizing = dialog.animate(keyframes, {
        duration: width === before.width
          ? 195
          : 245,
        easing: "cubic-bezier(.2,.76,.24,1)",
      })
      resizing.onfinish = () => {
        scroll.removeAttribute("data-fits")
        resizing = undefined
        measure()
      }
    }
    dialog.addEventListener("close", () => {
      painted = false
      cancelResize()
    })
    function animate(element, frames, duration = 190) {
      animations.get(element)?.cancel()
      if (reducedMotion() || !dialog.open || !element.getClientRects().length)
        return
      const motion = element.animate(frames, { duration, easing: "cubic-bezier(.2,.72,.25,1)" })
      animations.set(element, motion)
    }
    function enter(element, direction = 0) {
      animate(
        element,
        direction
          ? [
              { opacity: 0.3, transform: `translateX(${direction * 12}px)` },
              { opacity: 1, transform: "translateX(0)" },
            ]
          : [
              { opacity: 0.35 },
              { opacity: 1 },
            ],
      )
    }
    function open(key) {
      painted = false
      cancelResize()
      if (!drafts.has(key)) {
        drafts.set(key, {
          draft: new Map(),
          index: 0,
        })
      }
      session = drafts.get(key)
      questions = []
      rows = []
      index = session.index
      editable = false
      visiblePage = ""
      visibleGroup = ""
      detailsSignature = ""
      strip.replaceChildren()
      content.replaceChildren()
      body.replaceChildren()
      group.replaceChildren()
      status.textContent = ""
      position.textContent = ""
      kind.hidden = true
      status.removeAttribute("data-answered")
      host.hidden = nav.hidden = content.hidden = group.hidden = true
      placeholder.hidden = false
    }
    function clear() {
      drafts.clear()
      session = null
      questions = []
      rows = []
      answers = []
      editable = false
      strip.replaceChildren()
      group.replaceChildren()
      body.replaceChildren()
      content.replaceChildren()
    }
    function fitOptions() {
      measureFrame = 0
      const grid = body.querySelector(".homework-preview-options")
      if (!grid || grid.childElementCount !== 4 || !grid.clientWidth)
        return
      // Measure the real typeset text in four tracks, including labels, fonts
      // and spacing. An image or wrapping in any track switches the whole row.
      grid.dataset.columns = "4"
      const wrap
        = grid.clientWidth < 440
          || [
            ...grid.querySelectorAll(".homework-option-text"),
          ].some((text) => {
            if (text.querySelector("img,br,table,pre,ul,ol"))
              return true
            const height = Number.parseFloat(getComputedStyle(text).lineHeight)
            return (
              text.scrollWidth > text.clientWidth + 1
              || text.getBoundingClientRect().height > height * 1.4
            )
          })
      if (wrap)
        grid.dataset.columns = "2"
    }
    function measure() {
      if (!measureFrame)
        measureFrame = requestAnimationFrame(fitOptions)
    }
    new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== lastWidth) {
        lastWidth = entry.contentRect.width
        measure()
      }
    }).observe(scroll)
    document.fonts?.ready.then(measure)
    function questionHtml(question, row) {
      const options = question.options || []
      const stem = `<div class="homework-preview-stem">${html(question.body)}</div>`
      if (options.length) {
        const columns = options.length === 4
          ? 4
          : options.length === 2
            ? 2
            : 1
        return `${stem}<div class="homework-preview-options" role="group" aria-label="${
          question.type === 2
            ? "多选题"
            : "单选题"
        }" data-columns="${columns}">${options
          .map(
            (option, i) =>
              `<button class="homework-preview-option" type="button" data-option="${i}"><span class="homework-option-key">${esc(
                option.label || String.fromCharCode(65 + i),
              )}</span><div class="homework-option-text">${html(option.content)}</div></button>`,
          )
          .join("")}</div>`
      }
      if (question.type === 5)
        return `${stem}<div class="homework-preview-inputs"><textarea rows="3" aria-label="作答内容" placeholder="输入答案" autocomplete="off"></textarea></div>`
      if (question.type !== 4)
        return stem
      const count = Math.max(question.blanks || 1, row.values.length)
      return `${stem}<div class="homework-preview-inputs">${Array.from(
        { length: count },
        (_, i) => {
          const hint = count === 1
            ? "输入答案"
            : `第 ${i + 1} 空`
          return `<input type="text" autocomplete="off" aria-label="${hint}" placeholder="${hint}">`
        },
      ).join("")}</div>`
    }
    function showNumber(i, animateChange) {
      const button = strip.children[i]
      const row = rows[i]
      const done = answered(questions[i], row.values)
      const { grade, label } = questionState(questions[i], row, answers[i], { checking })
      const changed = button.getAttribute?.("data-grade") !== grade
      button.toggleAttribute("data-answered", done)
      button.setAttribute("data-grade", grade)
      button.setAttribute("aria-label", `第 ${i + 1} 题，${label}`)
      button.title = label
      if (i === index) {
        button.setAttribute("aria-current", "step")
        if (status.textContent !== label)
          status.textContent = label
        status.toggleAttribute("data-answered", done)
        status.setAttribute("data-grade", grade)
        body.setAttribute("data-grade", grade)
      }
      else {
        button.removeAttribute("aria-current")
      }
      if (animateChange && changed) {
        animate(button, [
          { transform: "scale(.92)" },
          { transform: "scale(1)" },
        ], 180)
        if (i === index)
          enter(status)
      }
    }
    function showResponses() {
      const question = questions[index]
      const row = rows[index]
      const readOnly = !editable || row.locked
      for (const button of body.querySelectorAll("[data-option]")) {
        const option = question.options[Number(button.dataset.option)]
        button.setAttribute("aria-pressed", String(row.values.includes(String(option.key))))
        button.setAttribute("aria-disabled", String(readOnly))
        button.tabIndex = readOnly
          ? -1
          : 0
      }
      body.querySelectorAll("input,textarea").forEach((field, i) => {
        field.readOnly = readOnly
        if (field.value !== (row.values[i] ?? ""))
          field.value = row.values[i] ?? ""
      })
      const reference = answers[index]
      // A comparison from the server describes the saved response. An unlocked
      // draft can already be different, so only show its current grade and reference.
      const answer
        = reference && !row.locked && !completed
          ? {
              ...reference,
              yourAnswer: undefined,
              adjustedAnswer: row.dirty ? undefined : reference.adjustedAnswer,
            }
          : reference
      const key = JSON.stringify([index, answer, completed])
      if (detailsSignature !== key) {
        detailsSignature = key
        content.hidden = !answer
        content.innerHTML = answer
          ? explanation(answer, completed)
          : ""
        const disclosure = content.querySelector("details")
        if (disclosure) {
          if (session.expanded != null)
            disclosure.open = session.expanded
          root.pojingMotion.attachDisclosure(disclosure, { reducedMotion, duration: 210 })
          const summary = disclosure.querySelector("summary")
          summary.addEventListener("click", () => {
            session.expanded = summary.getAttribute("aria-expanded") === "true"
          })
        }
        if (answer)
          enter(content)
      }
    }
    function revealNumber() {
      const button = strip.children[index]
      if (button && strip.clientWidth && strip.scrollWidth > strip.clientWidth)
        revealSlideNumber(strip, button)
    }
    new ResizeObserver(revealNumber).observe(strip)
    function showMaterial(question, material) {
      group.hidden = !material
      group.scrollTop = 0
      if (!material) {
        group.replaceChildren()
        return
      }
      const title = question.groupTitle || "题目材料"
      const range = question.groupRange
        ? `<span>${esc(question.groupRange)}</span>`
        : ""
      group.innerHTML
        = `<header><strong>${esc(title)}</strong>${
          range
        }<button type="button" aria-controls="homework-passage" aria-expanded="false" aria-label="${esc(`阅读材料，${title}`)}"></button></header>`
        + `<div id="homework-passage">${html(material)}</div>`
      const toggle = group.querySelector("button")
      toggle.onclick = () => {
        const before = beforeLayout()
        const open = toggle.getAttribute("aria-expanded") !== "true"
        toggle.setAttribute("aria-expanded", String(open))
        if (open)
          enter($("#homework-passage"))
        afterLayout(before)
      }
      enter(group)
    }
    function showPage(direction = 0) {
      const question = questions[index]
      const row = rows[index]
      const material = question.groupHtml || ""
      const identity = question.groupId || material
      const samePassage = material && visibleGroup === identity
      if (visibleGroup !== identity) {
        visibleGroup = identity
        showMaterial(question, material)
      }
      const number = `${index + 1}/${questions.length}`
      if (position.textContent !== number)
        position.textContent = number
      kind.hidden = question.type !== 2
      const key = JSON.stringify([index, row.id, row.shape])
      if (visiblePage !== key) {
        visiblePage = key
        body.innerHTML = questionHtml(question, row)
        if (!samePassage) {
          scroll.scrollTop = 0
        }
        else if (direction) {
          const top = page.getBoundingClientRect().top - scroll.getBoundingClientRect().top
          if (top < 0 || top > scroll.clientHeight - 96)
            scroll.scrollTop += top
        }
        fitOptions()
        measure()
        enter(page, direction)
      }
      prev.disabled = index === 0
      next.disabled = index === questions.length - 1
      showResponses()
    }
    function render(data) {
      if (!session)
        return
      // A preview can arrive through the classroom before the course job
      // is known. Switch to the receipt's draft before enabling any edits.
      if (data.draftKey && drafts.get(data.draftKey) !== session)
        open(data.draftKey)
      const { questions: list = [], responses = [], explanations = [], generatedAt } = data
      const countChanged = strip.childElementCount !== list.length
      questions = list
      editable = !!data.editable
      completed = !!data.completed
      checking = data.checking
      const byId = new Map(explanations.filter(a => a.id != null).map(a => [
        String(a.id),
        a,
      ]))
      const byNumber = new Map(explanations.filter(a => a.id == null).map(a => [a.number, a]))
      answers = list.map((q, i) => byId.get(String(q.id)) || byNumber.get(i + 1))
      host.hidden = nav.hidden = !questions.length
      placeholder.hidden = !!questions.length
      if (!questions.length) {
        visiblePage = visibleGroup = detailsSignature = ""
        rows = []
        group.hidden = content.hidden = true
        strip.replaceChildren()
        group.replaceChildren()
        body.replaceChildren()
        content.replaceChildren()
        return
      }
      const fill = generatedAt != null && session.generatedAt !== generatedAt
      if (data.paperRevision && session.revision && data.paperRevision !== session.revision && !fill)
        session.draft.clear()
      if (data.paperRevision)
        session.revision = data.paperRevision
      if (generatedAt != null)
        session.generatedAt = generatedAt
      rows = reconcile(questions, responses, session.draft, fill)
      index = session.index = Math.min(index, questions.length - 1)
      if (countChanged) {
        strip.innerHTML = questions
          .map((_, i) => `<button type="button" data-question="${i}">${i + 1}</button>`)
          .join("")
      }
      rows.forEach((_, i) => showNumber(i, !countChanged))
      showPage()
      if (countChanged) {
        enter(nav)
        requestAnimationFrame(revealNumber)
      }
    }
    function go(to) {
      if (!session || !Number.isInteger(to) || to < 0 || to >= questions.length || to === index)
        return
      const before = beforeLayout()
      const from = index
      const focus = document.activeElement
      index = session.index = to
      showNumber(from, false)
      showNumber(to, false)
      showPage(Math.sign(to - from))
      afterLayout(before)
      if (strip.contains(focus))
        strip.children[index].focus({ preventScroll: true })
      else if (focus === prev && prev.disabled)
        next.focus({ preventScroll: true })
      else if (focus === next && next.disabled)
        prev.focus({ preventScroll: true })
      revealNumber()
    }
    function edit(values) {
      const row = rows[index]
      if (!row || !editable || row.locked) {
        onReadonly(row?.locked)
        return
      }
      row.values = values
      row.dirty = true
      showNumber(index, true)
      showResponses()
    }
    body.addEventListener("click", (event) => {
      const button = event.target.closest("[data-option]")
      const question = questions[index]
      if (!button || !question)
        return
      const option = question.options[Number(button.dataset.option)]
      edit(choose(question, rows[index].values, String(option.key)))
    })
    body.addEventListener("input", (event) => {
      if (event.target.matches("input,textarea")) {
        edit([
          ...body.querySelectorAll("input,textarea"),
        ].map(field => field.value))
      }
    })
    prev.onclick = () => go(index - 1)
    next.onclick = () => go(index + 1)
    strip.onclick = (event) => {
      const button = event.target.closest("[data-question]")
      if (button)
        go(Number(button.dataset.question))
    }
    strip.onwheel = (event) => {
      if (event.ctrlKey || !event.deltaY || event.deltaX || strip.scrollWidth <= strip.clientWidth)
        return
      event.preventDefault()
      strip.scrollLeft += event.deltaY
    }
    dialog.addEventListener("keydown", (event) => {
      if (
        event.altKey
        || event.ctrlKey
        || event.metaKey
        || event.shiftKey
        || event.isComposing
        || host.hidden
      ) {
        return
      }
      if (event.target.closest("input,textarea,select,[contenteditable]"))
        return
      const destination = {
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
        Home: 0,
        End: questions.length - 1,
      }[event.key]
      if (destination !== undefined) {
        event.preventDefault()
        go(destination)
      }
    })
    return {
      open,
      markSaved(key, revision) {
        const saved = drafts.get(key)
        if (revision && saved?.revision === revision)
          saved.draft.clear()
      },
      hasUnsaved() {
        for (const { draft } of drafts.values()) {
          for (const { dirty, values, baseline } of draft.values()) {
            if (!dirty)
              continue
            for (let i = 0; i < Math.max(values.length, baseline.length); i++) {
              if ((values[i] ?? "") !== (baseline[i] ?? ""))
                return true
            }
          }
        }
        return false
      },
      render,
      go,
      clear,
      enter,
      beforeLayout,
      afterLayout,
      entries: () =>
        rows.map(({ id, values }) => ({
          id,
          values: [...values],
        })),
      missing: () => questions.flatMap((q, i) => (answered(q, rows[i].values)
        ? []
        : [i])),
    }
  }

  const api = {
    create,
    examNumber,
    homeworkKey,
    sameHomework,
    jobPriority,
    answered,
    choose,
    reconcile,
    questionState,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingHomeworkPaper = api
})(globalThis)
