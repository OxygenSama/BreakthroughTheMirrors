const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs")
const { join } = require("node:path")
const test = require("node:test")
const { runInNewContext } = require("node:vm")
const { completeAnswers } = require("../lib/exam-client.cjs")
const { previewQuestions, responseList, buildResults } = require("../lib/paper-answers.cjs")
const { answered, choose, reconcile, questionState } = require("../public/homework-paper.js")

const options = [
  { key: "A", label: "A", content: "Red" },
  { key: "B", label: "B", content: "Blue" },
  { key: "C", label: "C", content: "Green" },
]
const single = {
  id: "101",
  type: 1,
  body: "Choose one color.",
  options,
}
const multiple = {
  id: "102",
  type: 2,
  body: "Choose two colors.",
  options,
}
const blanks = {
  id: "103",
  type: 4,
  body: "The ____ and the ____.",
  blanks: 2,
  options: [],
}
const short = {
  id: "104",
  type: 5,
  body: "Describe the colors.",
  options: [],
}
const now = 1735689600000

function paperViewFixture() {
  const elements = new Map()
  function element() {
    const attributes = new Map()
    return {
      children: [],
      get childElementCount() {
        return this.children.length
      },
      replaceChildren() {
        this.children = []
      },
      contains(node) {
        return this.children.includes(node)
      },
      hasAttribute(name) {
        return attributes.has(name)
      },
      setAttribute(name, value) {
        attributes.set(name, value)
      },
      removeAttribute(name) {
        attributes.delete(name)
      },
      toggleAttribute(name, on) {
        if (on)
          attributes.set(name, "")
        else attributes.delete(name)
      },
      addEventListener(type, listener) {
        this[`on${type}`] = listener
      },
      querySelector() {
        return null
      },
      querySelectorAll() {
        return []
      },
    }
  }
  const $ = (selector) => {
    if (!elements.has(selector))
      elements.set(selector, element())
    return elements.get(selector)
  }
  const strip = $("#homework-question-strip")
  Object.defineProperty(strip, "innerHTML", {
    set(markup) {
      this.children = Array.from(markup.matchAll(/<button\b/g), element)
    },
  })
  const resizes = new Map()
  const revealed = []
  const context = {
    document: { activeElement: null },
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback
      }

      observe(target) {
        resizes.set(target, this.callback)
      }
    },
    requestAnimationFrame() {
      return 1
    },
  }
  runInNewContext(readFileSync(require.resolve("../public/homework-paper.js"), "utf8"), context)
  const view = context.pojingHomeworkPaper.create({
    $,
    esc: String,
    html: String,
    reducedMotion: () => true,
    revealSlideNumber: (strip, button) => revealed.push(strip.children.indexOf(button)),
  })
  return {
    view,
    $,
    revealed,
    resize: target =>
      resizes.get(target)([
        {
          target,
          contentRect: { width: target.clientWidth },
        },
      ]),
  }
}

test("manual answers survive closing details until discarded or verified for the same account and revision", () => {
  const { view, $ } = paperViewFixture()
  const paper = {
    questions: [multiple],
    editable: true,
    paperRevision: "r1",
  }
  const toggle = () => $("#homework-preview-question").onclick({
    target: {
      closest: () => ({
        dataset: { option: "0" },
      }),
    },
  })
  view.open("a:1")
  view.render(paper)
  assert.equal(view.hasUnsaved(), false)
  toggle()
  assert.equal(view.hasUnsaved(), true)
  toggle()
  assert.equal(view.hasUnsaved(), false)
  toggle()
  view.open("a:2")
  view.markSaved("a:1", "r2")
  view.markSaved("b:1", "r1")
  assert.equal(view.hasUnsaved(), true)
  view.open("a:1")
  view.render(paper)
  assert.equal(view.entries()[0].values[0], "A")
  view.markSaved("a:1", "r1")
  assert.equal(view.hasUnsaved(), false)
  view.render(paper)
  toggle()
  view.clear()
  assert.equal(view.hasUnsaved(), false)
})

test("paging updates the compact position and shows the multiple-choice hint independently", () => {
  const { view, $ } = paperViewFixture()
  const position = $("#homework-preview-index")
  const kind = $("#homework-preview-kind")
  const previous = $("#homework-preview-prev")
  const next = $("#homework-preview-next")
  const questions = [
    single,
    multiple,
    blanks,
    short,
    { ...single, id: "105" },
  ]
  view.open("mock-homework")
  view.render({ questions })
  assert.equal(position.textContent, "1/5")
  assert.equal(kind.hidden, true)
  assert.equal(previous.disabled, true)

  next.onclick()
  assert.equal(position.textContent, "2/5")
  assert.equal(kind.hidden, false)
  assert.match($("#homework-preview-question").innerHTML, /Choose two colors/)

  view.render({
    questions: [
      ...questions,
      { ...short, id: "106" },
    ],
  })
  assert.equal(position.textContent, "2/6")
  assert.equal(kind.hidden, false)

  previous.onclick()
  assert.equal(position.textContent, "1/6")
  assert.equal(kind.hidden, true)
  view.go(5)
  assert.equal(position.textContent, "6/6")
  assert.equal(next.disabled, true)
})

test("narrowing the question strip reveals the current number without changing pages", () => {
  const { view, $, resize, revealed } = paperViewFixture()
  const strip = $("#homework-question-strip")
  view.open("long-paper")
  view.render({
    questions: Array.from({ length: 90 }, (_, i) => ({
      ...single,
      id: String(i + 1),
    })),
  })
  view.go(88)
  strip.scrollWidth = 3300
  strip.clientWidth = 165
  resize(strip)
  assert.deepEqual(revealed, [88])
  assert.equal($("#homework-preview-index").textContent, "89/90")
})

test("homework details keep the question total out of the title and place paging after the numbered strip", () => {
  const markup = readFileSync(join(__dirname, "../public/index.html"), "utf8")
  const details = markup.match(
    /<dialog\s[^>]*\bid="homework-plan-dialog"[^>]*>[\s\S]*?<\/dialog>/,
  )?.[0]
  assert.ok(details)
  assert.match(details, /\bid="homework-plan-name"/)
  assert.doesNotMatch(details, /\bid="homework-plan-count"/)
  assert.match(details, /\bid="homework-preview-kind"[^>]*>多选</)

  assert.match(details, /id="homework-preview-index"><\/span>\s*<span id="homework-preview-state"/)
  const nav = details.match(/<nav\s[^>]*\bid="homework-preview-nav"[^>]*>[\s\S]*?<\/nav>/)?.[0]
  assert.ok(nav)
  const controls = [
    ...nav.matchAll(
      /\bid="(homework-question-strip|homework-preview-prev|homework-preview-next)"/g,
    ),
  ]
  assert.deepEqual(
    controls.map(match => match[1]),
    ["homework-question-strip", "homework-preview-prev", "homework-preview-next"],
  )
})

test("grading distinguishes unfilled, pending, checked and intentionally adjusted responses", () => {
  const reference = {
    referenceValues: ["A"],
    adjusted: true,
  }
  const draft = {
    values: ["C"],
    dirty: true,
  }
  assert.deepEqual(questionState(single, { values: [] }), { grade: "empty", label: "未作答" })
  assert.equal(questionState(single, { values: [] }, undefined, { checking: true }).label, "生成中")
  assert.equal(questionState(single, draft).grade, "pending")
  assert.equal(questionState(single, draft, reference, { checking: true }).label, "核对中")
  assert.deepEqual(questionState(single, draft, reference), {
    grade: "incorrect",
    label: "与参考不同",
  })
  assert.equal(
    questionState(
      single,
      {
        values: ["C"],
      },
      reference,
    ).label,
    "已调整 · 与参考不同",
  )
  assert.equal(
    questionState(
      single,
      {
        values: ["A"],
        dirty: true,
      },
      reference,
    ).label,
    "与参考一致",
  )
  assert.equal(
    questionState(
      single,
      {
        values: ["C"],
      },
      undefined,
    ).grade,
    "pending",
  )
  assert.equal(
    questionState(single, draft, {
      match: true,
      referenceValues: ["A"],
    }).label,
    "与参考不同",
  )
  assert.equal(
    questionState(single, draft, {
      match: false,
      referenceValues: ["C"],
    }).label,
    "与参考一致",
  )
  assert.equal(questionState(single, draft, { match: true }).grade, "pending")
})

test("grade compares unordered options, ordered blanks and free text without external grading", () => {
  const check = (question, values, referenceValues) =>
    questionState(question, { values }, { referenceValues })
  assert.equal(check(multiple, ["C", "A"], ["A", "C"]).grade, "correct")
  assert.equal(check(multiple, ["C"], ["A", "C"]).grade, "incorrect")
  assert.equal(check(blanks, ["green", "red"], ["red", "green"]).grade, "incorrect")
  assert.equal(check(blanks, ["RED ", " green"], ["red", "green"]).grade, "correct")
  assert.equal(check(blanks, ["red", ""], ["red", "green"]).label, "未答完")
  assert.equal(check(short, ["A paraphrase"], ["Longer wording"]).label, "待批阅")
})

test("a cleared draft shows the adjusted answer when later generated", () => {
  const draft = new Map()
  const [row] = reconcile([multiple], [], draft, false)
  Object.assign(row, { dirty: true, values: [] })
  const [generated] = reconcile(
    [multiple],
    [
      {
        id: multiple.id,
        values: ["A", "B"],
      },
    ],
    draft,
    true,
  )
  const result = questionState(multiple, generated, {
    adjusted: true,
    referenceValues: ["A", "C"],
  })
  assert.equal(result.label, "已调整 · 与参考不同")
})

test("single choices replace and multiple choices toggle in the question’s order", () => {
  assert.deepEqual(choose(single, ["A"], "C"), ["C"])
  assert.deepEqual(choose(multiple, ["C"], "A"), ["A", "C"])
  assert.deepEqual(choose(multiple, ["A", "C"], "C"), ["A"])
  assert.deepEqual(choose(multiple, ["A"], "A"), [])
  assert.equal(answered(single, []), false)
  assert.equal(answered(single, ["C"]), true)
  assert.equal(answered(multiple, ["A", "C"]), true)
})

test("answer status requires every blank and nonempty short answer text", () => {
  assert.equal(answered(blanks, ["red"]), false)
  assert.equal(answered(blanks, ["red", "   "]), false)
  assert.equal(answered(blanks, ["red", "blue"]), true)
  assert.equal(answered(short, ["\n\t"]), false)
  assert.equal(answered(short, ["red\nblue"]), true)
})

test("fresh generation keeps manual answers, fills empty blanks, and respects platform locks", () => {
  const questions = [single, multiple, blanks, short]
  const draft = new Map()
  const rows = reconcile(questions, [], draft, false)
  rows[0].values = ["C"]
  rows[0].dirty = true
  rows[2].values = ["manual red", ""]
  rows[2].dirty = true
  rows[3].values = ["local short answer"]
  rows[3].dirty = true

  const responses = [
    {
      id: single.id,
      values: ["A"],
      locked: false,
    },
    {
      id: multiple.id,
      values: ["A", "B"],
      locked: false,
    },
    {
      id: blanks.id,
      values: ["generated red", "generated blue"],
      locked: false,
    },
    {
      id: short.id,
      values: ["saved platform answer"],
      locked: true,
    },
  ]
  const polled = reconcile(questions, responses, draft, false)
  assert.deepEqual(polled[2].values, ["manual red", ""])
  const generated = reconcile(questions, responses, draft, true)
  assert.deepEqual(
    generated.map(row => row.values),
    [
      ["C"],
      ["A", "B"],
      ["manual red", "generated blue"],
      ["saved platform answer"],
    ],
  )
  assert.equal(generated[0].dirty, true)
  assert.equal(generated[2].dirty, true)
  assert.equal(generated[3].locked, true)
  assert.equal(generated[3].dirty, false)
})

test("reordering preserves an unchanged question’s manual draft and changing content clears it", () => {
  const draft = new Map()
  const original = reconcile([single, multiple], [], draft, false)
  original[0].values = ["C"]
  original[0].dirty = true
  original[1].values = ["A", "C"]
  original[1].dirty = true

  const reordered = reconcile(structuredClone([multiple, single]), [], draft, false)
  assert.deepEqual(
    reordered.map(({ id, values }) => ({ id, values })),
    [
      {
        id: multiple.id,
        values: ["A", "C"],
      },
      {
        id: single.id,
        values: ["C"],
      },
    ],
  )

  const revised = [
    {
      ...multiple,
      options: options.slice(0, 2),
    },
    { ...single, body: "Choose the complementary color." },
  ]
  const latest = reconcile(
    revised,
    [
      {
        id: single.id,
        values: ["A"],
        locked: false,
      },
    ],
    draft,
    false,
  )
  assert.deepEqual(
    latest.map(row => row.values),
    [
      [],
      ["A"],
    ],
  )
  assert(latest.every(row => !row.dirty))
})

test("preview exposes only approved fields and counts underscores, blank markers and explicit slots", () => {
  const platformQuestion = {
    id: 105,
    type: 1,
    body: "A plain stem.",
    html: "<p>A formatted stem.</p>",
    groupHtml: "<p>Shared passage.</p>",
    options: [
      { key: 7, content: "Plain option" },
    ],
    raw: {
      content: {
        Options: [
          { value: "<em>Formatted option</em>", correct: true },
        ],
      },
      answer: 7,
    },
  }
  const input = [
    platformQuestion,
    {
      ...blanks,
      id: "106",
      blanks: undefined,
      html: "<p>____ and ____</p>",
    },
    {
      ...blanks,
      id: "107",
      blanks: undefined,
      html: "<span class=\"blank-item\"></span><i class=\"answer blank-item\"></i>",
    },
    { ...blanks, id: "108", blankCount: 3 },
  ]
  const preview = previewQuestions(input, "pending")
  assert.equal(preview.status, "pending")
  assert.equal(preview.questionCount, 4)
  assert.deepEqual(preview.questions[0], {
    id: "105",
    type: 1,
    body: "<p>A formatted stem.</p>",
    groupHtml: "<p>Shared passage.</p>",
    options: [
      { key: "7", label: "A", content: "<em>Formatted option</em>" },
    ],
  })
  assert.deepEqual(
    preview.questions.slice(1).map(question => question.blanks),
    [2, 2, 3],
  )
})

test("platform responses take precedence over generated choices, blanks, and short answers", () => {
  const saved = new Map([
    [multiple.id, "AC"],
    [
      blanks.id,
      { 2: "blue" },
    ],
    [
      short.id,
      {
        content: "From the platform",
        pics: [],
        attachments: { filelist: [] },
      },
    ],
  ])
  const results = [
    {
      problem_id: Number(single.id),
      result: ["B"],
    },
    {
      problem_id: multiple.id,
      result: ["B"],
    },
    {
      problem_id: blanks.id,
      result: { 1: "generated red", 2: "generated blue" },
    },
    {
      problem_id: short.id,
      result: { content: "Generated answer" },
    },
  ]
  assert.deepEqual(responseList([single, multiple, blanks, short], saved, results), [
    {
      id: single.id,
      values: ["B"],
      locked: false,
    },
    {
      id: multiple.id,
      values: ["A", "C"],
      locked: true,
    },
    {
      id: blanks.id,
      values: ["", "blue"],
      locked: true,
    },
    {
      id: short.id,
      values: ["From the platform"],
      locked: true,
    },
  ])
  assert.deepEqual(responseList([single], new Map(), []), [])
})

test("submissions follow trusted paper order, key types and payload fields", () => {
  const numericChoice = {
    ...single,
    options: [
      { key: 7 },
      { key: "B" },
    ],
    parentOrder: 2,
  }
  const questions = [numericChoice, multiple, blanks, short]
  const entries = [
    {
      id: short.id,
      values: [" Explain red and blue. "],
    },
    {
      id: blanks.id,
      values: [" red ", " blue "],
    },
    {
      id: multiple.id,
      values: ["C", "A"],
    },
    {
      id: numericChoice.id,
      values: ["7"],
      parent_order: 99,
      time: -1,
      score: 100,
    },
  ]
  const results = buildResults(questions, entries, new Map(), now)
  assert.deepEqual(results, [
    {
      problem_id: single.id,
      result: [7],
      time: now,
      parent_order: 2,
    },
    {
      problem_id: multiple.id,
      result: ["C", "A"],
      time: now,
    },
    {
      problem_id: blanks.id,
      result: { 1: "red", 2: "blue" },
      time: now,
    },
    {
      problem_id: short.id,
      result: {
        content: "Explain red and blue.",
        pics: [],
        attachments: { filelist: [] },
      },
      time: now,
    },
  ])
  assert.equal(completeAnswers(questions, results), true)
})

test("submission rejects incomplete data, invalid options, and duplicate question IDs", () => {
  const submit = (questions, entries) => buildResults(questions, entries, new Map(), now)
  assert.throws(() =>
    submit(
      [single, multiple],
      [
        {
          id: single.id,
          values: ["A"],
        },
      ],
    ),
  )
  assert.throws(() =>
    submit(
      [single],
      [
        {
          id: "999",
          values: ["A"],
        },
      ],
    ),
  )
  assert.throws(() =>
    submit(
      [single],
      [
        {
          id: single.id,
          values: ["A", "B"],
        },
      ],
    ),
  )
  assert.throws(() =>
    submit(
      [single],
      [
        {
          id: single.id,
          values: ["Z"],
        },
      ],
    ),
  )
  assert.throws(() =>
    submit(
      [multiple],
      [
        {
          id: multiple.id,
          values: ["A", "A"],
        },
      ],
    ),
  )
  assert.throws(() =>
    submit(
      [blanks],
      [
        {
          id: blanks.id,
          values: ["red"],
        },
      ],
    ),
  )
  assert.throws(() =>
    submit(
      [short],
      [
        {
          id: short.id,
          values: ["   "],
        },
      ],
    ),
  )
  const entry = {
    id: single.id,
    values: ["A"],
  }
  assert.throws(() => submit([single, multiple], [
    entry,
    { ...entry },
  ]))
  assert.throws(() =>
    submit(
      [
        single,
        { ...single },
      ],
      [
        entry,
        {
          id: multiple.id,
          values: ["B"],
        },
      ],
    ),
  )
})

test("the same platform answer may be submitted and a conflicting draft is refused", () => {
  const saved = new Map([
    [
      multiple.id,
      ["A", "C"],
    ],
  ])
  const accepted = buildResults(
    [multiple],
    [
      {
        id: multiple.id,
        values: ["C", "A"],
      },
    ],
    saved,
    now,
  )
  assert.equal(completeAnswers([multiple], accepted), true)
  assert.throws(
    () =>
      buildResults(
        [multiple],
        [
          {
            id: multiple.id,
            values: ["B"],
          },
        ],
        saved,
        now,
      ),
    /平台已有不同作答/,
  )
})

test("a locked short answer retains the original platform pictures and attachments", () => {
  const original = {
    content: "Already answered on the platform",
    pics: ["test-photo"],
    attachments: {
      filelist: [
        { id: "test-file", name: "notes.txt" },
      ],
    },
  }
  const snapshot = structuredClone(original)
  const saved = new Map([
    [short.id, original],
  ])
  const results = buildResults(
    [short],
    [
      {
        id: short.id,
        values: [original.content],
      },
    ],
    saved,
    now,
  )
  assert.deepEqual(results, [
    { problem_id: short.id, result: snapshot, time: now },
  ])
  assert.deepEqual(saved.get(short.id), snapshot)
  assert.throws(
    () =>
      buildResults(
        [short],
        [
          {
            id: short.id,
            values: ["Changed text"],
          },
        ],
        saved,
        now,
      ),
    /平台已有不同作答/,
  )
})

test("short answer completeness accepts empty attachment lists only when text is present", () => {
  const result = {
    content: "A short answer",
    pics: [],
    attachments: { filelist: [] },
  }
  assert.equal(completeAnswers([short], [
    { problem_id: short.id, result },
  ]), true)
  assert.equal(
    completeAnswers(
      [short],
      [
        {
          problem_id: short.id,
          result: { ...result, content: "  \n  " },
        },
      ],
    ),
    false,
  )
  assert.equal(completeAnswers([short], [
    { problem_id: "999", result },
  ]), false)
})
