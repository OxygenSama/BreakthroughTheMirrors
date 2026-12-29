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

  function fillQuestion(problem) {
    const body = problem.body || ""
    const markers = [
      ...body.matchAll(/(?:^|\s)(?:\d+[.)、]?\s+)?\[\s*(?:blank|空)\s*(\d{1,2})\s*\]/gi),
    ]
    const blanks
      = Number.isInteger(problem.blankCount) && problem.blankCount > 0
        ? problem.blankCount
        : markers.length
          ? Math.max(...markers.map(marker => Number(marker[1])))
          : 0
    const intro = markers.length
      ? body.slice(0, markers[0].index).trim()
      : body
    const parts = markers.map((marker, index) => {
      const content = body.slice(marker.index + marker[0].length, markers[index + 1]?.index).trim()
      const choices = content.match(
        /^A[.)、]?\s+(.+?)\s+B[.)、]?\s+(.+?)\s+C[.)、]?\s+(.+?)\s+D[.)、]?\s+(.+)$/s,
      )
      return {
        number: Number(marker[1]),
        content,
        choices: choices?.slice(1),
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
