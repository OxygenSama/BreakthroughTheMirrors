const assert = require("node:assert/strict")
const test = require("node:test")
const { documentIntent, documentRank, publisherDomain } = require("../lib/official-document.cjs")

const education = { kind: "ministry", issuer: "教育部" }
const school = { kind: "school", issuer: "星港大学" }
const title = "关于印发普通高中课程方案和课程标准的通知"
function source(host, heading = title, snippet = "") {
  return {
    url: `https://${host}/notice`,
    title: heading,
    snippet,
  }
}

test("requests for public K-12 standards retain the issuing ministry but no raw request", () => {
  for (const query of [
    "请只查教育部官方发布的学生资助政策通知原文",
    "普通高中英语课程标准2017年版2020修订版的公开发布文件",
    "找《义务教育数学课程标准（2022年版）》的原文链接，不要书店、视频或解读",
    "查教育部关于印发课程方案的通知，排除书店和视频",
    "教育部《中小学教材管理办法》原文",
  ])
    assert.deepEqual(documentIntent(query), education, query)
  assert.deepEqual(documentIntent("请查公开发布文件"), { kind: "document" })
  assert.deepEqual(documentIntent("帮我找财政部发布的政策文件"), {
    kind: "ministry",
    issuer: "财政部",
  })
})

test("shopping, classroom material, transcripts and unrelated searches remain unscoped", () => {
  for (const query of [
    "",
    "英语课本官方原文",
    "新大学英语 Unit 2 听力原文和答案",
    "人教版英语教材电子版下载",
    "普通高中英语课程标准正版图书购买链接",
    "普通高中数学课程标准哪里买，多少钱",
    "教育部题库答案",
    "大学英语四级真题资料",
    "课本第八页原文",
    "找课程标准视频解读",
    "翻译以下原文",
    "Python 官方发布日志",
    "请找老师发布的作业答案",
  ])
    assert.equal(documentIntent(query), null, query)
  assert.equal(documentRank(null, source("shop.example")), 0)
})

test("only known publishers provide a domain for a follow-up search", () => {
  assert.equal(publisherDomain(education), "moe.gov.cn")
  assert.equal(publisherDomain(documentIntent("国务院办公厅发布的政策通知")), "gov.cn")
  for (const intent of [
    null,
    school,
    { kind: "ministry", issuer: "某单位" },
    { kind: "school", issuer: "教育部" },
  ]) {
    assert.equal(publisherDomain(intent), undefined)
  }
})

test("ministry releases outrank reposts and cannot be established by a lookalike host", () => {
  assert.equal(documentRank(education, source("www.moe.gov.cn")), 2)
  assert.equal(
    documentRank(education, source("moe.gov.cn", title, "来源：教育部，未经许可不得转载")),
    2,
  )
  assert.equal(documentRank(education, source("www.gov.cn")), 1)
  assert.equal(documentRank(education, source("notice.xingang.edu.cn")), 1)
  assert.equal(documentRank(education, source("www.eol.cn")), 1)
  assert.equal(documentRank(education, source("news.example", `转载：${title}`)), 1)
  assert.equal(documentRank(education, source("news.example")), 0)
  for (const host of [
    "moe.gov.cn.example",
    "notmoe.gov.cn",
    "www.moe.gov.cn@fake.example",
    "moe-gov.cn",
  ]) {
    assert.notEqual(documentRank(education, source(host, `教育部${title}`)), 2, host)
  }
})

test("the named campus outranks a government repost, a different campus and an unrelated teaching site", () => {
  assert.deepEqual(
    documentIntent("请帮我联网查询星港大学 2026 本科生 奖学金 评定 通知 官方原文"),
    school,
  )
  assert.deepEqual(documentIntent("查星港大学官网发布的招生简章原文"), school)
  const notice = "关于开展本科生奖学金评定工作的通知"
  const campus = source("affairs.xingang.edu.cn", notice, "星港大学学生处")
  assert.equal(documentRank(school, campus), 2)
  assert.equal(documentRank(school, source("city.example.gov.cn", `转载：星港大学${notice}`)), 1)
  assert.equal(documentRank(school, source("other.edu.cn", `东星港大学${notice}`)), 1)
  assert.equal(documentRank(school, source("other.edu.cn", notice)), 1)
  assert.equal(documentRank(school, source("xingang.edu.cn.example", `星港大学${notice}`)), 0)
})

test("national and local government releases do not confer authority on each other", () => {
  const local = documentIntent("请查星港市教育局官方发布的招生通知")
  assert.deepEqual(local, { kind: "government", issuer: "星港市教育局" })
  const national = documentIntent("国务院关于促进就业的政策通知原文")
  const city = source("edu.xingang.gov.cn", "星港市教育局关于招生工作的通知")
  assert.equal(documentRank(local, city), 2)
  assert.equal(documentRank(national, city), 1)
  assert.equal(documentRank(national, source("www.gov.cn", "国务院关于促进就业的通知")), 2)
  assert.equal(
    documentRank(local, source("edu.dongxingang.gov.cn", "东星港市教育局关于招生工作的通知")),
    1,
  )
})

test("store listings, video and analysis are not the requested original file", () => {
  for (const row of [
    source("item.jd.com"),
    source("shop.example"),
    source("www.bilibili.com"),
    source("news.example", title, "正版图书，加入购物车"),
    source("news.example", `${title} - 星港书店`),
    source("news.example", `【视频】${title}`),
    source("www.moe.gov.cn", `专家解读：${title}`),
    source("news.example", "一图读懂学生资助政策"),
  ])
    assert.equal(documentRank(education, row), -1, row.url)
  assert.equal(documentRank(education, source("www.moe.gov.cn", `${title}（原文及解读）`)), 2)
  assert.equal(documentRank(education, source("www.moe.gov.cn", "关于召开视频会议的通知")), 2)
})
