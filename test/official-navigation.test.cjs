const assert = require("node:assert/strict")
const test = require("node:test")
const { allowedOfficialNavigation: allowed } = require("../electron/official-navigation.cjs")
const withCredentials = require("./fixtures/credential-url.cjs")

test("exam authentication and question pages are allowed on exact official HTTPS origins", () => {
  for (const url of [
    "https://changjiang.yuketang.cn/v2/web/exam/42/1",
    "https://examination.xuetangx.com/login?next=%2Fexam%2F1",
    "https://examination.yuketang.cn/exam/1",
    "https://changjiang-exam.yuketang.cn/exam/1",
  ])
    assert(allowed(url))
})
test("external, spoofed, credential-bearing and unsafe navigation remains blocked", () => {
  for (const url of [
    "https://examination.xuetangx.com.evil.example/",
    "http://examination.xuetangx.com/exam/1",
    withCredentials("https://examination.xuetangx.com/"),
    "https://examination.xuetangx.com:4443/",
    "javascript:alert(1)",
    "file:///c:/secret",
    "https://evil.example",
  ])
    assert(!allowed(url))
})

test("the viewer allows the selected school site without opening unrelated school origins", () => {
  assert(allowed("https://pro.yuketang.cn/v2/web/studentLog/42", "https://pro.yuketang.cn"))
  assert(!allowed("https://changjiang.yuketang.cn/v2/web/studentLog/42", "https://pro.yuketang.cn"))
})
