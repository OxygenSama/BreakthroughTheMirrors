const { randomInt } = require("node:crypto")

function applyTarget(questions, results, target, random) {
  const adjusted = structuredClone(results)
  const modified = []
  if (!Number.isInteger(target) || target < 0 || target >= results.length)
    return { results: adjusted, modified }
  const byId = new Map(adjusted.map(entry => [
    String(entry.problem_id),
    entry,
  ]))
  const eligible = []
  for (const question of questions) {
    if (![1, 2, 6].includes(question.type))
      continue
    const id = String(question.id)
    const entry = byId.get(id)
    if (!Array.isArray(entry?.result) || !entry.result.length)
      continue
    const selected = new Set(entry.result.map(String))
    const alternatives = (question.options || []).filter(
      option => !selected.has(String(option.key)),
    )
    if (alternatives.length || (question.type === 2 && selected.size > 1))
      eligible.push({ id, entry, alternatives })
  }
  const index = random
    ? count => Math.min(count - 1, Math.max(0, Math.floor(random() * count)))
    : randomInt
  const count = Math.min(eligible.length, results.length - target)
  for (let i = 0; i < count; i++) {
    const picked = i + index(eligible.length - i)
    ;[eligible[i], eligible[picked]] = [eligible[picked], eligible[i]]
    const { id, entry, alternatives } = eligible[i]
    const position = index(entry.result.length)
    if (alternatives.length)
      entry.result[position] = alternatives[index(alternatives.length)].key
    else entry.result.splice(position, 1)
    modified.push(id)
  }
  return { results: adjusted, modified }
}
module.exports = { applyTarget }
