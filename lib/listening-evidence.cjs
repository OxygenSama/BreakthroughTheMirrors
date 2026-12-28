function dictationDate(problem) {
  if (problem.type !== 4)
    return null
  const match = `${problem.title || ""} ${problem.body || ""}`.match(
    /\b(20\d{2})(0[1-9]|1[0-2])\s*\/\s*\d{1,3}[A-Z]\b/i,
  )
  return match
    ? `${match[1]}年${Number(match[2])}月`
    : null
}

function words(value) {
  return (
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/\blife[- ]time\b/g, "lifetime")
      .match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) || []
  )
}

function matchesDictation(body, answers, excerpts) {
  const parts = body.split(/\[\s*(?:blank|空)\s*(\d{1,2})\s*\]/gi)
  if (parts.length !== answers.length * 2 + 1)
    return false
  const contexts = answers.map((answer, index) => {
    const before = words(parts[index * 2]).slice(-3)
    const after = words(parts[index * 2 + 2]).slice(0, 3)
    if (Number(parts[index * 2 + 1]) !== index + 1 || before.length + after.length < 3)
      return ""
    const fill = words(answer)
    return fill.length
      ? [
          ...before,
          ...fill,
          ...after,
        ].join(" ")
      : ""
  })
  if (contexts.some(context => !context))
    return false
  return excerpts.some((excerpt) => {
    const transcript = ` ${words(excerpt).join(" ")} `
    let position = 0
    return contexts.every((context) => {
      const found = transcript.indexOf(` ${context} `, position)
      if (found < 0)
        return false
      position = found + 1
      return true
    })
  })
}

module.exports = { dictationDate, matchesDictation }
