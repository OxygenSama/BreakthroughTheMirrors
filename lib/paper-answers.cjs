const { hasAnswer, sameAnswer } = require("./exam-client.cjs")

const isChoice = question => [1, 2, 6].includes(question?.type)
function blankCount(question) {
  const source = question.raw?.content || question.raw
  const explicit = Number(
    question.blankCount ?? question.blanks ?? source?.blankCount ?? source?.BlankCount,
  )
  if (Number.isInteger(explicit) && explicit > 0 && explicit <= 100)
    return explicit
  const text = String(question.html || question.body || "")
  const markers = text.match(/\bclass\s*=\s*(?:["'][^"']*\bblank-item\b|blank-item\b)/gi)
  if (markers)
    return markers.length
  return (text.replace(/<[^>]*>/g, " ").match(/[_＿]{2,}|\[blank\s*\d+\]/gi) || []).length || 1
}

// Preview data never includes raw platform objects, cookies or answer keys.
function previewQuestions(list, status) {
  const questions = list.map((question) => {
    const { id, type, body, html, options, groupHtml, raw } = question
    const original = (raw?.content || raw)?.Options
    return {
      id: String(id),
      type,
      body: String(html || body || ""),
      groupHtml: String(groupHtml || ""),
      ...(type === 4
        ? {
            blanks: blankCount(question),
          }
        : {}),
      options: (options || []).map(({ key, label, content }, index) => ({
        key: String(key),
        label: String(label ?? String.fromCharCode(65 + index)),
        content: String(original?.[index]?.value ?? original?.[index]?.content ?? content ?? ""),
      })),
    }
  })
  return { status, questions, questionCount: questions.length }
}

function choiceKeys(question, raw) {
  if (Array.isArray(raw))
    return raw.map(String)
  const key = String(raw)
  const keys = new Set(question.options?.map(o => String(o.key)))
  if (keys.has(key))
    return [key]
  // The quiz service encodes multi-selects as a sequence of single-character keys.
  return question.type === 2 && [...key].every(x => keys.has(x))
    ? [...key]
    : [key]
}
function responseValues(question, raw) {
  if (!hasAnswer(raw))
    return []
  if (isChoice(question))
    return choiceKeys(question, raw)
  if (
    typeof raw === "object"
    && (question?.type === 4 || (question?.type == null && raw.content === undefined))
  ) {
    if (Array.isArray(raw))
      return raw.map(value => String(value ?? ""))
    const count = Math.max(question?.type === 4
      ? blankCount(question)
      : 0, Object.keys(raw).length)
    return Array.from({ length: count }, (_, i) => String(raw[i + 1] ?? ""))
  }
  return [
    String(raw?.content ?? raw),
  ]
}
function responseList(questions, saved, results, { overwrite = false } = {}) {
  const byId = new Map(results?.map(entry => [
    String(entry.problem_id),
    entry.result,
  ]))
  return (questions || []).flatMap((question) => {
    const id = String(question.id)
    const locked = !overwrite && saved.has(id)
    const draft = byId.get(id)
    const raw = locked || !hasAnswer(draft)
      ? saved.get(id)
      : draft
    return hasAnswer(raw)
      ? [
          {
            id,
            values: responseValues(question, raw),
            locked,
          },
        ]
      : []
  })
}

// Rebuild every platform field from the trusted question set. A renderer may
// choose values, never supply a platform payload, a timestamp or a score.
function buildResults(questions, entries, saved, now, { overwrite = false } = {}) {
  if (!questions?.length || new Set(questions.map(q => String(q.id))).size !== questions.length)
    throw new Error("试卷题号不完整，无法作答")
  if (!Array.isArray(entries) || entries.length !== questions.length)
    throw new Error("请先完成全部题目")
  const byId = new Map()
  for (const entry of entries) {
    if (typeof entry?.id !== "string" || byId.has(entry.id) || !Array.isArray(entry.values))
      throw new Error("答题数据不完整，请重新打开作业")
    byId.set(entry.id, entry.values)
  }
  return questions.map((question, index) => {
    const id = String(question.id)
    const values = byId.get(id)
    const invalid = () => new Error(`请检查第 ${index + 1} 题的答案`)
    if (!values?.length || values.some(x => typeof x !== "string" || !x.trim()))
      throw invalid()
    let result
    if (isChoice(question)) {
      const keys = new Map(question.options.map(o => [
        String(o.key),
        o.key,
      ]))
      if (
        (question.type !== 2 && values.length !== 1)
        || new Set(values).size !== values.length
        || values.some(v => !keys.has(v))
      ) {
        throw invalid()
      }
      result = values.map(v => keys.get(v))
    }
    else if (question.type === 4) {
      if (values.length !== blankCount(question))
        throw invalid()
      result = Object.fromEntries(values.map((v, i) => [
        String(i + 1),
        v.trim(),
      ]))
    }
    else if (question.type === 5 && values.length === 1) {
      result = {
        content: values[0].trim(),
        pics: [],
        attachments: { filelist: [] },
      }
    }
    else {
      throw invalid()
    }
    if (saved.has(id)) {
      const original = saved.get(id)
      const actual = responseValues(question, original)
      const same = isChoice(question)
        ? sameAnswer(values, actual)
        : JSON.stringify(values) === JSON.stringify(actual)
      if (!same && !overwrite)
        throw new Error("平台已有不同作答，未覆盖")
      if (same && isChoice(question))
        result = actual.map(value => result.find(key => String(key) === value))
      // Unchanged text answers retain attachments that the editor never receives.
      if (same && question.type === 5 && typeof original?.content === "string")
        result = structuredClone(original)
    }
    return {
      problem_id: id,
      result,
      time: now,
      ...(question.parentOrder !== undefined
        ? { parent_order: question.parentOrder }
        : {}),
    }
  })
}

module.exports = {
  blankCount,
  previewQuestions,
  responseValues,
  responseList,
  buildResults,
}
