;(function (root) {
  function currentQuestion(lesson, id) {
    // Published events take precedence over the active deck and saved previews.
    return (
      lesson?.problems?.find(item => item.id === id)
      ?? lesson?.slides?.findLast(slide => slide.problem?.id === id)?.problem
      ?? lesson?.questionPreviews?.findLast(item => item.id === id)
    )
  }
  function classroomQuestions(lesson) {
    const decks = new Map(
      (lesson?.presentations || []).map((deck, index) => [
        String(deck.id),
        index,
      ]),
    )
    const questions = new Map()
    for (const problem of lesson?.questionPreviews || []) {
      if (problem.id)
        questions.set(problem.id, { ...problem, published: false })
    }
    for (const [pageIndex, slide] of (lesson?.slides || []).entries()) {
      const problem = slide.problem
      if (problem?.id) {
        questions.set(problem.id, {
          ...problem,
          cover: problem.cover || slide.cover,
          pageIndex,
          presentationId: lesson.presentationId,
          published: false,
        })
      }
    }
    for (const problem of lesson?.problems || []) {
      if (!problem.id)
        continue
      const candidate = questions.get(problem.id)
      const preview
        = candidate?.questionRevision
          && problem.questionRevision
          && candidate.questionRevision !== problem.questionRevision
          ? undefined
          : candidate
      questions.set(problem.id, {
        ...preview,
        ...problem,
        published: true,
        body: problem.body || preview?.body || "",
        title:
          !problem.title || problem.title === "随堂题目"
            ? preview?.title || problem.title
            : problem.title,
        type: problem.type || preview?.type,
        options: problem.options?.length
          ? problem.options
          : (preview?.options ?? problem.options),
        cover: problem.cover || preview?.cover,
        blankCount: problem.blankCount ?? preview?.blankCount,
        pageIndex: preview?.pageIndex ?? problem.pageIndex,
        presentationId: problem.presentationId ?? preview?.presentationId,
        submitted: problem.submitted || preview?.submitted,
        submittedAnswer: problem.submittedAnswer ?? preview?.submittedAnswer,
      })
    }
    const order = problem => decks.get(String(problem.presentationId)) ?? decks.size
    return [
      ...questions.values(),
    ].sort(
      (a, b) =>
        order(a) - order(b)
        || (a.pageIndex ?? Infinity) - (b.pageIndex ?? Infinity)
        || (a.dt ?? 0) - (b.dt ?? 0)
        || a.id.localeCompare(b.id, undefined, { numeric: true }),
    )
  }

  function fillChoices(content) {
    if (!content.startsWith("A"))
      return
    // Scan labels once. A missing option must not retry every split of a long space run.
    const labels = []
    for (const label of content.matchAll(/(?:^|\s)([A-Z])([.)、．）]|(?=\s))/g)) {
      const index = label[1].charCodeAt(0) - 65
      if (index === labels.length)
        labels.push(label)
      // Prefer an explicit "B." to a single letter in the previous choice, e.g. "vitamin B".
      else if (index === labels.length - 1 && label[2] && !labels[index][2])
        labels[index] = label
      else if (label[2])
        return
    }
    if (labels.length < 2 || labels[0].index !== 0)
      return
    const choices = labels.map((label, index) =>
      content.slice(label.index + label[0].length, labels[index + 1]?.index).trim(),
    )
    if (choices.every(Boolean))
      return choices
  }

  function fillQuestion(problem) {
    const body = problem.body || ""
    const markers = []
    let highest = 0
    for (const marker of body.matchAll(/\[\s*(?:blank|空)\s*(\d{1,2})\s*\]/gi)) {
      const number = Number(marker[1])
      const previous = markers.at(-1)
      const offset = previous?.end ?? 0
      const end = marker.index + marker[0].length
      // Some slides repeat the item number before each blank, e.g. "1 [Blank 1]".
      // Keep bare numbers in prose and equations unless a list of choices starts here.
      const prefix = /(?:^|\s)(\d{1,2})([.)、．）]?)$/.exec(body.slice(offset, marker.index).trimEnd())
      const list = previous?.numbered ?? /^A[.)、．）\s]/.test(body.slice(end).trimStart())
      const numbered = !!prefix && Number(prefix[1]) === number && (!!prefix[2] || list)
      markers.push({
        number,
        numbered,
        start: numbered
          ? offset + prefix.index
          : marker.index,
        end,
      })
      highest = Math.max(highest, number)
    }
    const blanks
      = Number.isInteger(problem.blankCount) && problem.blankCount > 0
        ? problem.blankCount
        : highest
    const intro = markers.length
      ? body.slice(0, markers[0].start).trim()
      : body
    const parts = markers.map((marker, index) => {
      const content = body.slice(marker.end, markers[index + 1]?.start).trim()
      return {
        number: marker.number,
        content,
        choices: fillChoices(content),
      }
    })
    return { intro, parts, blanks }
  }

  const supportsAI = type => [1, 2, 4, 5].includes(type)
  const api = {
    classroomQuestions,
    currentQuestion,
    fillQuestion,
    supportsAI,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingClassroomQuestions = api
})(globalThis)
