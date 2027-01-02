"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { rank, conceptPassage, alternateTerms } = require("../lib/search-relevance.cjs")
const { search } = require("../lib/web-search.cjs")

const row = (title, snippet, id = "1") => ({ title, snippet, url: `https://study.example/${id}` })

const motion = "匀速圆周运动 向心加速度 公式"
const line = row("匀速直线运动", "直线运动的加速度和运动公式")
const circle = row("匀速圆周运动", "向心加速度的计算公式和推导。", "2")
for (const [query, other] of [
  [motion, line],
  ["向心加速度 公式", line],
  [
    "机械能守恒定律 公式",
    row("动量守恒定律", "动量守恒定律与计算公式"),
  ],
  [
    "贝叶斯定理 条件概率",
    row("全概率定理", "用全概率定理计算概率"),
  ],
  [
    "动量守恒定律",
    row("能量守恒定律", "能量守恒定律"),
  ],
  [
    "定积分 换元积分法",
    row("分部积分法", "分部积分的计算方法"),
  ],
]) {
  test(`generic suffixes cannot replace the Chinese topic in ${query}`, () => {
    assert.deepEqual(rank([other], query), [])
  })
}
test("the original topic is required even when search engines return other motion formulas first", () => {
  assert.deepEqual(rank([line, circle], motion), [circle])
  const probability = row("贝叶斯公式", "定理与条件概率的关系")
  assert.deepEqual(rank([probability], "贝叶斯定理 条件概率"), [probability])
})
test("video directories do not substitute for an explanation unless video was requested", () => {
  const collection = row(
    "虚拟语气 过去完成时 - 短视频大全 - 高清在线观看",
    "虚拟语气 过去完成时 热门短视频",
  )
  assert.deepEqual(rank([collection], "虚拟语气 过去完成时"), [])
  assert.deepEqual(rank([collection], "虚拟语气 过去完成时 视频"), [collection])
})
test("a Chinese article with variant title spelling must introduce the topic and discuss its properties together", () => {
  const passage = "圆周运动中，匀速圆周运动的向心加速度与运动速度和半径有关。下面推导公式。"
  assert.equal(conceptPassage("圓周運動", passage, motion), passage)
  assert.equal(conceptPassage("直線運動", line.snippet, motion), undefined)
  assert.equal(conceptPassage("其他主题", `文章从另一个问题开始。${passage}`, motion), undefined)
})
test("the alternate query rotates whole terms without weakening source or edition constraints", () => {
  assert.equal(alternateTerms(motion), "向心加速度 匀速圆周运动 公式")
  for (const query of [
    `site:example.org ${motion}`,
    "\"向心加速度\" 匀速圆周运动",
    `教材 第2版 ${motion}`,
    `《物理课》 ${motion}`,
    `API 2.10 ${motion}`,
  ])
    assert.equal(alternateTerms(query), query)
})
test("the alternate provider uses at most one more focused query with the original search budget", async () => {
  const seen = []
  const result = await search(motion, {
    fetcher: async (url) => {
      const q = url.searchParams.get("q")
      seen.push(q)
      if (url.hostname === "cn.bing.com") {
        return new Response(
          `<rss><channel><item><title>${line.title}</title><link>${line.url}</link><description>${line.snippet}</description></item></channel></rss>`,
        )
      }
      const doc = q === "向心加速度 匀速圆周运动 公式"
        ? circle
        : line
      return new Response(
        `<li class="res-list"><h3><a href="${doc.url}">${doc.title}</a></h3><span data-result-summary>${doc.snippet}</span>`,
      )
    },
  })
  assert.equal(seen.length, 3)
  assert.equal(seen.filter(q => q === motion).length, 2)
  assert.deepEqual(result.sources, [circle])
})
test("Chinese search summaries keep the text after nested highlights", async () => {
  for (const marker of ["data-result-summary", "class='res-list-summary'"]) {
    const html = [
      "<li class = \"result res-list\">",
      "<h3><a href = \"https://study.example/topic\">水循环主要过程</a></h3>",
      "<span>其他内容</span>",
      `<span ${marker}>水循环主要过程包括<span><span>蒸发</span></span>和降水。</span>`,
      "<span>无关内容</span></li>",
    ].join("")
    const result = await search("水循环主要过程", {
      fetcher: async () => new Response(html),
    })
    assert.equal(result.sources[0].snippet, "水循环主要过程包括蒸发和降水。")
  }
})
test("formula and method words do not identify the subject of a query", () => {
  const pairs = [
    ["动量守恒定律", "机械能守恒定律"],
    ["向心加速度", "重力加速度"],
    ["单调递增", "单调递减"],
    ["折射定律", "反射定律"],
    ["静摩擦力", "滑动摩擦力"],
    ["等比数列", "等差数列"],
    ["定积分", "不定积分"],
    ["方差", "协方差"],
    ["弹性碰撞", "非弹性碰撞"],
    ["过去完成时", "现在完成时"],
  ]
  for (const [name, other] of pairs) {
    for (const property of ["基本公式", "适用条件", "计算方法", "定义 例题"]) {
      const query = `${name} ${property}`
      const noise = row(other, `${other} ${property}`)
      const right = row(name, `${name} ${property}`, "2")
      const contrast = row(`${other}与${name}`, `${property}对比`, "3")
      assert.deepEqual(rank([noise, right], query), [right], query)
      assert.deepEqual(rank([contrast], query), [contrast], query)
    }
  }
})
test("title repetition alone cannot answer a question, but real equations and download requests survive", () => {
  const title = "匀速圆周运动及其向心加速度公式推导"
  const doc = row(`${title} - 资料站`, `${title}.doc ${title} ${title}`)
  const math = row(title, `${title} ${title} a=v²/r`, "2")
  assert.deepEqual(rank([doc, math], motion), [math])
  assert.deepEqual(rank([doc], `${motion} 文档下载`), [doc])
})
test("a headword alone is insufficient unless the text covers the requested subject", () => {
  const q = "向量点积 夹角 余弦 公式"
  const relevant = row("点积", "向量之间的点积公式与两向量夹角的余弦有关。")
  const different = row("叉积", "叉积是另一种向量运算，涉及夹角。文末比较点积与余弦公式。", "2")
  assert.deepEqual(rank([different, relevant], q), [relevant])
  assert.equal(conceptPassage("点积", relevant.snippet, q), relevant.snippet)
  assert.equal(conceptPassage("叉积", different.snippet, q), undefined)
})
test("exact alternate searches never change date, book edition, class material or domain requests", () => {
  assert.equal(alternateTerms("向量点积 夹角 余弦 公式"), "\"向量点积\" 夹角 余弦 公式")
  for (const prefix of [
    "2025",
    "教材 第四版",
    "课本",
    "课件",
    "专业听力",
    "第二单元",
    "unit",
    "site:school.example",
    "第九章",
  ])
    assert.equal(alternateTerms(`${prefix} ${motion}`), `${prefix} ${motion}`)
})
