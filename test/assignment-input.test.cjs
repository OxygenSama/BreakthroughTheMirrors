"use strict"

const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { assignmentInput } = require("../lib/assignment-input.cjs")
const { normalizePaper } = require("../lib/exam-client.cjs")

test("repeated passages are sent once with exact child IDs, including separate reading and listening groups", async () => {
  const passage = "Bikes can be returned to either entrance. ".repeat(80)
  const questions = normalizePaper({
    has_problem_dict: true,
    problems: [
      {
        Body: `<p>${passage}</p>`,
        order: 3,
        problems: [7, 8, 19, 22, 31].map(problem_id => ({
          ProblemType: 4,
          problem_id,
          Body: "The <span class=\"blank-item\"></span> is next to the <i class=\"answer blank-item\"></i>.",
        })),
      },
      {
        Body: "<audio src=\"https://mock.yuketang.cn/sample.m4a\"></audio>Listen.",
        problems: [
          {
            problem_id: 46,
            ProblemType: 1,
            Body: "Which gate?",
            Options: [
              { key: "original-label", value: "South" },
            ],
          },
          { problem_id: 48, ProblemType: 4, Body: "The announcement is at ____." },
        ],
      },
      {
        Body: "Last paragraph",
        problems: [
          { problem_id: 54, ProblemType: 5, Body: "Write one line." },
        ],
      },
    ],
  })
  const clips = [
    {
      audioIndex: 1,
      questionIds: ["46", "48"],
      text: "Use the south gate at ten.",
    },
  ]
  const client = new AI(() => assert.fail("Unexpected network"))
  client.solveWithTools = async (messages) => {
    const request = messages[1].content
    const { questions: items, readingMaterials, listeningTranscripts } = JSON.parse(request)
    assert.ok(request.length < passage.length * 2)
    assert.equal(request.split(passage.trim()).length - 1, 1)
    assert.equal(readingMaterials.length, 2)
    assert.deepEqual(readingMaterials[0].questionIds, ["7", "8", "19", "22", "31"])
    assert.deepEqual(readingMaterials[1].questionIds, clips[0].questionIds)
    assert.equal(items.at(-1).context, "Last paragraph")
    assert.deepEqual(listeningTranscripts, clips)
    assert.equal(items[0].blankCount, 2)
    assert.match(items[0].body, /The \[blank 1\] is next to the \[blank 2\]/)
    assert.equal(items[6].blankCount, 1)
    assert.match(items[6].body, /at \[blank 1\]/)
    assert.doesNotMatch(request, /sample\.m4a|original-label/)
    assert.match(messages[0].content, /questionIds/)
    return JSON.stringify({
      answers: items
        .map(({ id, type, blankCount }) => ({
          id,
          answer:
            type === 4
              ? blankCount === 1
                ? { 1: "ten" }
                : { 1: "gate", 2: "rack" }
              : type === 1
                ? ["A"]
                : "One line.",
        }))
        .reverse(),
    })
  }
  const result = await client.answerAssignment(questions, clips)
  assert.deepEqual(
    result.map(q => q.problem_id),
    questions.map(q => q.id),
  )
  assert.equal(result[0].parent_order, 3)
  assert.deepEqual(result[5].result, ["original-label"])
  assert.deepEqual(result[6].result, { 1: "ten" })
})

test("signed recording links, scripts, inline styles and hidden account fields are excluded from model input", () => {
  const link = "https://mock.yuketang.cn/media?token=temporary"
  const source = [
    {
      id: "12",
      type: 1,
      body: `Choose a route. ${link}`,
      groupHtml: `<style>hiddenStyle</style><script>hiddenScript()</script><p>Line one.</p><p>Line two. ${link}</p>`,
      raw: { user: "hiddenUser" },
      options: [
        { label: "A", key: "hiddenOption", content: `South ${link}` },
      ],
    },
  ]
  const payload = assignmentInput(source, [])
  assert.equal(payload.questions[0].context, "Line one.\nLine two.")
  assert.equal(payload.questions[0].options[0].content, "South")
  assert.doesNotMatch(JSON.stringify(payload), /hidden|temporary|mock\.yuketang/)
  assert.ok(source[0].body.includes("temporary"))
})

test("numbered answers preserve one-based positions across HTML, underlines and explicit counts", () => {
  const items = assignmentInput(
    [
      {
        type: 4,
        body: "two blanks",
        html: "A <span class='blank-item'>old value</span> B <input class=blank-item />",
      },
      { type: 4, body: "First ＿＿, then [blank 2]" },
      { type: 4, body: "Complete four lines.", blankCount: 4 },
    ],
    [],
  ).questions
  assert.deepEqual(
    items.map(item => item.blankCount),
    [2, 2, 4],
  )
  for (const item of items.slice(0, 2)) {
    assert.match(item.body, /\[blank 1\].*\[blank 2\]/)
    assert.doesNotMatch(item.body, /old value/)
  }
})
