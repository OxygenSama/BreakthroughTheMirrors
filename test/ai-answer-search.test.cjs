const assert = require("node:assert/strict")
const test = require("node:test")
const { AI } = require("../lib/ai.cjs")
const { fillQuestion } = require("../public/classroom-questions.js")

const question = {
  type: 1,
  title: "Example",
  body: "Which method does this example use?",
  options: [
    { label: "A", content: "Queue" },
    { label: "B", content: "Stack" },
  ],
}
function response(message) {
  return Response.json({
    choices: [
      { message },
    ],
  })
}

test("a complete seven-item image is transcribed in one model call without loading slides or searching", async () => {
  const uploaded = "data:image/png;base64,AAAA"
  const answers = [
    "blue envelope",
    "2034",
    "15",
    "label maker",
    "notebooks",
    "paper and glue",
    "scrap paper",
  ]
  const requests = []
  const client = new AI(async (_url, { body }) => {
    requests.push(JSON.parse(body).messages)
    return response({
      content: JSON.stringify({ answers }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const result = await client.solve(
    { type: 4, blankCount: 7, cover: "https://qn-a.yuketang.cn/slide.png" },
    {
      supplement: { image: uploaded },
      webSearch: true,
      loadImage: () => assert.fail("OCR must not wait for the slide"),
      search: () => assert.fail("OCR must not trigger search"),
    },
  )
  assert.equal(requests.length, 1)
  const [system, attachment, question] = requests[0]
  assert.match(system.content, /只做文字识别/)
  assert.match(system.content, /题目照片下方独立列出的编号答案/)
  assert.equal(attachment.content[1].image_url.url, uploaded)
  assert.equal(JSON.parse(question.content).blankCount, 7)
  assert.deepEqual(result.answers, answers)
  assert.match(result.explanation, /逐项转录/)
})

test("an incomplete image fails instead of filling blanks from another source", async () => {
  let requests = 0
  const client = new AI(async () => {
    requests++
    return response({ content: "{\"answers\":[\"2034\",\"15\"]}" })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  await assert.rejects(
    client.solve(
      { type: 4, blankCount: 7, body: "Complete seven blanks." },
      {
        supplement: { image: "data:image/png;base64,AAAA" },
        webSearch: true,
        search: () => assert.fail("incomplete OCR must not trigger search"),
      },
    ),
    /未能从图片完整转录 7 项答案/,
  )
  assert.equal(requests, 1)
})

test("classroom blanks recognize inline markers without consuming numbers in the question", () => {
  const comparison = fillQuestion({ body: "试比较 2025 [空1] 2026。" })
  assert.equal(comparison.intro, "试比较 2025")
  assert.equal(comparison.parts[0].content, "2026。")
  const equation = fillQuestion({ body: "1 [空1] 2 [空2] 3" })
  assert.equal(equation.intro, "1")
  assert.equal(equation.parts[0].content, "2")
  const options = fillQuestion({ body: "[空1] A. 1 B. 2 [空2] A. 3 B. 4" })
  assert.deepEqual(options.parts[0].choices, ["1", "2"])
  const body = "甲是[空1]，乙是[空2]。"
  const inline = fillQuestion({ body })
  assert.equal(inline.blanks, 2)
  assert.equal(inline.intro, "甲是")
  assert.deepEqual(inline.parts.map(part => part.content), ["，乙是", "。"])
  assert.equal(fillQuestion({ body, blankCount: 3 }).blanks, 3)
})

test("numbered classroom blanks keep separate option groups of different lengths", () => {
  const gap = " ".repeat(128)
  const result = fillQuestion({
    body: [
      "1 [Blank 1] A Red. B Green. C Blue. D Black.",
      `2 [Blank 2] A. 甲${gap}B. 乙${gap}C. 丙`,
      "3 [Blank 3] A、壹 B、贰 C、叁 D、肆 E 伍",
      "4 [Blank 4] A single sentence.",
    ].join(" "),
  })
  assert.equal(result.intro, "")
  assert.equal(result.blanks, 4)
  assert.deepEqual(result.parts.map(part => part.choices), [
    ["Red.", "Green.", "Blue.", "Black."],
    ["甲", "乙", "丙"],
    ["壹", "贰", "叁", "肆", "伍"],
    undefined,
  ])
  assert.equal(result.parts[3].content, "A single sentence.")
})

test("classroom matching blanks use the original case of labels in the slide image", async () => {
  const client = new AI(async (_url, init) => {
    const { messages } = JSON.parse(init.body)
    assert.match(messages[0].content, /保留题目给出的字母、单词和短语的原有大小写/)
    assert.match(messages[0].content, /从题干或课件图逐个抄录/)
    assert.equal(messages[1].content[1].type, "image_url")
    return response({
      content: JSON.stringify({
        matchLabels: ["a", "b", "c", "d", "e", "f"],
        answers: ["C", "A", "F", "D", "E", "B"],
      }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const result = await client.solve(
    { type: 4, blankCount: 6, cover: "https://qn-a.yuketang.cn/slide.png" },
    {
      loadImage: async () => "data:image/png;base64,AAAA",
    },
  )
  assert.deepEqual(result.answers, ["c", "a", "f", "d", "e", "b"])
})

test("classroom fill blanks prefer the label range in the question and preserve ordinary words", async () => {
  let reply = {
    matchLabels: ["A", "B", "C", "D", "E", "F"],
    answers: ["C", "A"],
  }
  const client = new AI(async () =>
    response({
      content: JSON.stringify(reply),
    }),
  )
  client.configure({ url: "https://example.test/v1", model: "test" })
  const problem = { type: 4, blankCount: 2 }
  const matching = await client.solve({
    ...problem,
    body: "Match the descriptions a–f to the items.",
  })
  assert.deepEqual(matching.answers, ["c", "a"])
  reply = {
    matchLabels: [],
    answers: ["I", "La Boca"],
  }
  const ordinary = await client.solve({ ...problem, body: "[Blank 1] am visiting [Blank 2]." })
  assert.deepEqual(ordinary.answers, ["I", "La Boca"])
})

test("recovers a fenced answer with model commentary and validates its choice", async () => {
  let calls = 0
  const client = new AI(async () => {
    calls++
    return response({ content: "结果如下\n```json\n{\"answer\":\" a \",\"explanation\":\"FIFO\"}\n```\n" })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  assert.deepEqual(await client.solve(question), {
    answers: ["A"],
    explanation: "FIFO",
  })
  assert.equal(calls, 1)
})

test("classroom solving waits for lookup before asking for the answer", async () => {
  const steps = []
  const client = new AI(async (_url, init) => {
    const request = JSON.parse(init.body)
    assert.equal(request.tools, undefined)
    if (!steps.length) {
      steps.push("keywords")
      assert.match(request.messages[0].content, /本步骤只提取线索，不回答题目/)
      return response({
        content: JSON.stringify({
          queries: ["queue FIFO", "queue FIFO", "https://example.test/private"],
        }),
      })
    }
    steps.push("answer")
    assert.match(request.messages.at(-1).content, /Queue reference/)
    return response({
      content: JSON.stringify({
        answers: ["A"],
        explanation: "FIFO",
      }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const result = await client.solve(question, {
    webSearch: true,
    search: async (query) => {
      assert.equal(query, "queue FIFO")
      steps.push("search")
      return {
        query,
        sources: [
          {
            title: "Queue reference",
            url: "https://example.test/queue",
            snippet: "First in first out",
          },
        ],
      }
    },
  })
  assert.deepEqual(steps, ["keywords", "search", "answer"])
  assert.deepEqual(result, {
    answers: ["A"],
    explanation: "FIFO",
  })
})

test("classroom answer generation gets its own timeout after search finishes", async (t) => {
  const timers = new Map()
  t.mock.method(AbortSignal, "timeout", (timeout) => {
    const controller = new AbortController()
    timers.set(timeout, controller)
    return controller.signal
  })
  let requests = 0
  const client = new AI(async (_url, { signal }) => {
    if (++requests === 1)
      return response({ content: "{\"queries\":[\"queue FIFO\"]}" })
    assert.equal(signal, timers.get(90000)?.signal)
    timers.get(65000).abort()
    assert.equal(signal.aborted, false)
    return response({ content: "{\"answers\":[\"A\"]}" })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const result = await client.solve(question, {
    webSearch: true,
    search: async query => ({
      query,
      sources: [
        {
          title: "Queue reference",
          url: "https://example.test/queue",
          snippet: "First in first out",
        },
      ],
    }),
  })
  assert.deepEqual(result.answers, ["A"])
})

test("web search permission leaves a direct assignment answer valid", async () => {
  const client = new AI(async (_url, init) => {
    const request = JSON.parse(init.body)
    assert.equal(request.tool_choice, "auto")
    return response({
      content: JSON.stringify({
        answers: [
          {
            id: "1",
            answer: ["A"],
          },
        ],
      }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const generated = await client.answerAssignment([
    { ...question, id: "1" },
  ], [], {
    webSearch: true,
    search: () => assert.fail("Model did not request search"),
  })
  assert.equal(generated[0].problem_id, "1")
})

test("an answer from the keyword extraction step cannot bypass classroom search", async () => {
  let requests = 0
  const client = new AI(async () => {
    requests++
    return response({ content: "{\"answers\":[\"A\"]}" })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  await assert.rejects(
    client.solve(question, {
      webSearch: true,
      search: () => assert.fail("expected a rejected search plan"),
    }),
    /搜索关键词格式错误/,
  )
  assert.equal(requests, 1)
})

test("a 25-question assignment accepts one complete answer in decorated model output", async () => {
  const questions = Array.from({ length: 25 }, (_, index) => ({
    ...question,
    id: String(index + 1),
    options: question.options.map(option => ({ ...option, key: `key-${option.label}` })),
  }))
  const explanation = "保留字符串中的 ,]、,} 和 \"引号\"。"
  const answers = questions.map(({ id }) => ({
    id: Number(id),
    answer: ["B"],
    explanation,
  }))
  const json = `{"answers":[${answers.map(answer => JSON.stringify(answer)).join(",")},],}`
  let requests = 0
  const client = new AI(async (_url, init) => {
    requests++
    const { messages } = JSON.parse(init.body)
    const example = messages[0].content.match(/Single-choice example: (\{.*?\})\. Answer/)[1]
    assert.deepEqual(JSON.parse(example).answers[0].answer, ["A"])
    assert.equal(JSON.parse(messages[1].content).questions.length, 25)
    return response({
      content: [
        "<think>{\"answers\":[]}</think>",
        "```json",
        "{\"note\":\"Listening exercise\"}",
        "```",
        "作答结果",
        "```json",
        json,
        "```",
      ].join("\r\n"),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const generated = await client.answerAssignment(questions, ["合成听力转写"])
  assert.equal(requests, 1)
  assert.deepEqual(
    generated.map(entry => entry.problem_id),
    questions.map(entry => entry.id),
  )
  assert(
    generated.every(entry => entry.result[0] === "key-B" && entry.explanation === explanation),
  )
})

test("assignment validation still rejects truncated, ambiguous and duplicate answers", async () => {
  const questions = ["1", "2"].map(id => ({
    ...question,
    id,
    options: question.options.map(option => ({ ...option, key: option.label })),
  }))
  let content = "{\"answers\":[{\"id\":\"1\",\"answer\":[\"A\"]}"
  const client = new AI(async () => response({ content }))
  client.configure({ url: "https://example.test/v1", model: "test" })
  await assert.rejects(client.answerAssignment(questions), /格式不完整/)
  const entries = questions.map(({ id }) => ({
    id,
    answer: ["A"],
  }))
  const block = answers => `\`\`\`json\n${JSON.stringify({ answers })}\n\`\`\``
  content = `${block(entries)}\n${block(
    entries.map(entry => ({
      ...entry,
      answer: ["B"],
    })),
  )}`
  await assert.rejects(client.answerAssignment(questions), /格式不完整/)
  content = JSON.stringify({
    answers: [entries[0], entries[0]],
  })
  await assert.rejects(client.answerAssignment(questions), /编号不匹配/)
})

test("assignment streaming exposes model text before validation completes", async () => {
  const output = []
  const phases = []
  const client = new AI(async (_url, init) => {
    assert.equal(JSON.parse(init.body).stream, true)
    const text = "{\"answers\":[{\"id\":\"1\",\"answer\":[\"A\"]}]}"
    const packets = [
      text.slice(0, 15),
      text.slice(15),
    ].map(
      content =>
        `data: ${JSON.stringify({
          choices: [
            {
              delta: { content },
            },
          ],
        })}\n\n`,
    )
    return new Response(`${packets.join("")}data: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const answer = await client.answerAssignment([
    { ...question, id: "1" },
  ], [], {
    webSearch: true,
    search: () => assert.fail("unexpected search"),
    onOutput: text => output.push(text),
    onProgress: phase => phases.push(phase),
  })
  assert.equal(output.length, 2)
  assert.equal(JSON.parse(output.join("")).answers[0].id, answer[0].problem_id)
  assert.deepEqual(phases, ["thinking", "validating"])
})

test("classroom listening answers match exact phrases from the slide and search excerpts", async () => {
  const queries = ["\"Willow Library\" \"blue banner\"", "Walking tour P14 Willow Library"]
  const answers = [
    "visiting",
    "nearest station",
    "follow the path",
    "beside the fountain",
  ]
  const image = "data:image/png;base64,AAAA"
  const requests = []
  const client = new AI(async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    const [question, slide] = request.messages[1].content
    assert.match(question.text, /"blankCount":4/)
    assert.equal(slide.image_url.url, image)
    if (requests.length === 1) {
      assert.match(request.messages[0].content, /页眉、页脚和角标/)
      assert.match(request.messages[0].content, /教材名、版次、册次/)
      return response({
        content: JSON.stringify({ queries }),
      })
    }
    assert.match(request.messages[0].content, /按原文逐字填入缺失部分/)
    assert.match(request.messages.at(-1).content, /follow the path/)
    assert.match(request.messages.at(-1).content, /beside the fountain/)
    return response({
      content: JSON.stringify({ answers, explanation: "按空排序" }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const lookups = []
  const result = await client.solve(
    {
      type: 4,
      body: "P14 Conversation. We are [Blank 1] the Willow Library. Where is the [Blank 2]? Find the blue banner and [Blank 3]. Our meeting point is [Blank 4].",
      cover: "https://qn-scd1.yuketang.cn/fill.png",
    },
    {
      webSearch: true,
      loadImage: async () => image,
      search: async (query) => {
        lookups.push(query)
        if (query === queries[1])
          throw new Error("No excerpts")
        return {
          query,
          sources: [
            {
              title: "Guide",
              url: "https://example.test/guide",
              snippet: "follow the path … beside the fountain",
            },
          ],
        }
      },
    },
  )
  assert.deepEqual(lookups, queries)
  assert.equal(requests.length, 2)
  assert.deepEqual(result.answers, answers)
})

test("unsuccessful search is given to the solver as missing evidence, not a source", async () => {
  let requests = 0
  let lookedUp = false
  const client = new AI(async (_url, init) => {
    if (++requests === 1)
      return response({ content: "{\"queries\":[\"sample listening transcript\"]}" })
    assert(lookedUp)
    const { messages } = JSON.parse(init.body)
    assert.match(messages.at(-1).content, /联网搜索未取得可用资料/)
    return response({ content: "{\"answers\":[],\"explanation\":\"缺少听力原文\"}" })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  await assert.rejects(
    client.solve(question, {
      webSearch: true,
      search: async () => {
        lookedUp = true
        throw new Error("No results")
      },
    }),
    /缺少听力原文/,
  )
})

test("a visible textbook and section trigger search even when no queries were proposed", async () => {
  let requests = 0
  const steps = []
  const explanation = `${"仅凭当前截图无法核对音频原文，题目和教材目录中的栏目已经对应。\n".repeat(8)}需要本节音频的逐句转写。`
  const client = new AI(async (_url, init) => {
    if (++requests === 1) {
      return response({
        content: JSON.stringify({ queries: [] }),
      })
    }
    const { messages } = JSON.parse(init.body)
    if (requests === 2) {
      assert.match(messages[0].content, /这次只抄截图/)
      return response({
        content: JSON.stringify({
          textbook: "示例英语 第四版",
          section: "A visit to the park",
          queries: [],
        }),
      })
    }
    assert.match(messages.at(-1).content, /Audio catalogue/)
    return response({
      content: JSON.stringify({ answers: [], explanation }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  await assert.rejects(
    client.solve(
      { ...question, cover: "https://qn-scd1.yuketang.cn/classroom.png" },
      {
        webSearch: true,
        loadImage: async () => "data:image/png;base64,AAAA",
        onSearch: status => steps.push(status),
        search: async (query) => {
          assert.equal(query, "示例英语 第四版 A visit to the park")
          return {
            query,
            sources: [
              {
                title: "Audio catalogue",
                url: "https://example.test/audio",
                snippet: "A description without a transcript",
              },
            ],
          }
        },
      },
    ),
    error => error.message === `未能确定答案：${explanation}`,
  )
  assert.equal(requests, 3)
  assert.deepEqual(steps, ["searching", "found"])
})

test("listening evidence uses separate textbook and transcript searches and sends matched excerpts to the solver", async () => {
  const requests = []
  const queries = []
  const statuses = []
  const source = {
    title: "Unit audio",
    url: "https://example.test/lesson.pdf",
    snippet: "Audio resources",
  }
  const client = new AI(async (_url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    if (requests.length === 1) {
      return response({
        content: JSON.stringify({
          textbook: "Sample English 4th edition",
          unit: "Unit 2 Green spaces",
          section: "Guided walk",
          page: "P26",
          topic: "Elm Park",
          part: "Part 2",
          mediaTitle: "Wildlife in Elm Park",
          media: true,
          quotes: ["at the riverside theatre", "near the old recording studio"],
          queries: [],
        }),
      })
    }
    return response({
      content: JSON.stringify({
        answers: ["riverside theatre"],
        explanation: "按可核对片段填写。",
      }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const cover = "data:image/png;base64,AAAA"
  const result = await client.solve(
    {
      type: 4,
      title: "听力练习",
      body: "It is the [Blank 1].",
      cover: "https://qn-a.yuketang.cn/slide.png",
    },
    {
      webSearch: true,
      loadImage: async () => cover,
      onSearch: status => statuses.push(status),
      search: async (query) => {
        queries.push(query)
        return {
          query,
          sources: [source],
        }
      },
      readSources: async (sources, { anchors }) => {
        assert(sources.every(item => item.url === source.url))
        assert(anchors.includes("Wildlife in Elm Park"))
        return new Map([
          [
            source.url,
            { excerpt: "It is the riverside theatre.", excerptPage: 14 },
          ],
        ])
      },
    },
  )
  assert.equal(queries.length, 3)
  assert.match(
    queries[0],
    /^Sample English 4th edition Unit 2 Green spaces Guided walk Elm Park P26 Part 2$/,
  )
  assert.match(queries[1], /^Wildlife in Elm Park "at the riverside theatre" Elm Park transcript$/)
  assert.match(queries[2], /^"near the old recording studio"/)
  assert.deepEqual(statuses, ["searching", "reading", "found"])
  assert.equal(requests[0].stream, false)
  assert.equal(requests[0].messages[1].content[1].image_url.url, cover)
  assert.deepEqual(requests[1].messages[1], requests[0].messages[1])
  assert.match(requests[1].messages.at(-1).content, /"excerptPage":14/)
  assert.match(requests[1].messages.at(-1).content, /It is the riverside theatre/)
  assert.deepEqual(result.answers, ["riverside theatre"])
})

test("public PDF reading retains a matched excerpt without forwarding credentials or unmatched pages", async () => {
  const { PDFDocument } = require("pdf-lib")
  const { readClassroomSources } = require("../lib/classroom-sources.cjs")
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText("Unrelated exercise from another unit.")
  pdf.addPage().drawText("The speaker remembers the old recording studio.")
  const bytes = await pdf.save()
  const source = "https://fltrp-gy.oss-cn-shanghai.aliyuncs.com/gykejianupload/fixture.pdf"
  const blocked = "https://127.0.0.1/private.pdf"
  const requests = []
  const result = await readClassroomSources([
    { url: blocked },
    { url: source },
  ], {
    anchors: ["old recording studio"],
    fetcher: async (url, options) => {
      requests.push(url)
      assert.equal(options.credentials, "omit")
      assert.equal(options.redirect, "error")
      assert.equal(options.headers.Authorization, undefined)
      return new Response(bytes, {
        headers: { "content-type": "application/pdf" },
      })
    },
  })
  assert.deepEqual(requests, [source])
  assert.equal(result.has(blocked), false)
  assert.equal(result.get(source).excerptPage, 2)
  assert.match(result.get(source).excerpt, /old recording studio/)
  assert.doesNotMatch(result.get(source).excerpt, /Unrelated exercise/)
})

test("an untitled restaurant recording uses a textbook query and marks a generic dialogue unverified", async () => {
  const queries = []
  const statuses = []
  const requests = []
  const url = "https://www.bilibili.com/read/cv12345"
  const client = new AI(async (_url, init) => {
    requests.push(JSON.parse(init.body))
    if (requests.length === 1) {
      return response({
        content: JSON.stringify({
          textbook: "示例英语 第四版 视听说教程 1",
          page: "P12",
          section: "Audio exercise",
          topic: "restaurant",
          media: true,
          quotes: ["Two bowls of soup", "May I have some extra bread"],
          queries: [],
        }),
      })
    }
    return response({
      content: JSON.stringify({ answers: [], explanation: "没有本题录音原文。" }),
    })
  })
  client.configure({ url: "https://example.test/v1", model: "test" })
  const { readClassroomSources } = require("../lib/classroom-sources.cjs")
  await assert.rejects(
    client.solve(
      { ...question, type: 2 },
      {
        webSearch: true,
        onSearch: status => statuses.push(status),
        search: async (query) => {
          queries.push(query)
          return {
            query,
            sources: [
              { url, title: "Generic restaurant dialogue" },
            ],
          }
        },
        readSources: (sources, options) => {
          assert.equal(options.minMatches, 2)
          return readClassroomSources(sources, {
            ...options,
            fetcher: async () =>
              new Response("Waiter: Two bowls of soup?", {
                headers: { "Content-Type": "text/plain" },
              }),
          })
        },
      },
    ),
    /未能核实本题听力原文/,
  )
  assert.match(queries[0], /示例英语.*P12 Audio exercise 听力原文/)
  assert.match(queries[1], /"Two bowls of soup" "May I have some extra bread"/)
  assert.deepEqual(statuses, ["searching", "reading", "unverified"])
  assert.equal(requests.length, 1)
})

test("dated dictation forces transcript matching even when the search planner says media false", async () => {
  const passage
    = "Every summer our club plants yellow roses near the gate. The garden team saves a few seeds for the winter fair."
  const problem = {
    id: "42",
    type: 4,
    body: "203108/11A Every summer our club plants yellow [Blank 1] near the gate. The garden team saves a few [Blank 2] for the winter fair.",
  }
  for (const kind of ["unverified", "guess", "verified"]) {
    const queries = []
    const statuses = []
    let requests = 0
    const client = new AI(async () => {
      if (++requests === 1) {
        return response({
          content: JSON.stringify({
            media: false,
            topic: "garden club",
            quotes: ["yellow roses", "winter fair"],
            queries: ["203108/11A"],
          }),
        })
      }
      return response({
        content: JSON.stringify({
          answers: kind === "guess"
            ? ["lilies", "seeds"]
            : ["roses", "seeds"],
        }),
      })
    })
    client.configure({ url: "https://example.test/v1", model: "test" })
    const url = "https://example.test/transcript"
    const operation = client.solve(problem, {
      webSearch: true,
      onSearch: status => statuses.push(status),
      search: async (query) => {
        queries.push(query)
        return {
          query,
          sources: [
            { title: "Fixture", url },
          ],
        }
      },
      readSources: async (_sources, options) => {
        assert.equal(options.wide, true)
        return kind === "unverified"
          ? new Map()
          : new Map([
              [
                url,
                { excerpt: passage },
              ],
            ])
      },
    })
    if (kind === "verified") {
      assert.deepEqual((await operation).answers, ["roses", "seeds"])
    }
    else {
      await assert.rejects(
        operation,
        kind === "unverified"
          ? /未能核实本题听力原文/
          : /无法逐空核对/,
      )
    }
    assert.match(queries[0], /2031年8月.*四级.*听力原文/)
    assert.equal(requests, kind === "unverified"
      ? 1
      : 2)
    assert.equal(statuses.at(-1), kind === "verified"
      ? "found"
      : "unverified")
  }
})
