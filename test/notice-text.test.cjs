const assert = require("node:assert/strict")
const { test } = require("node:test")
const { noticeText, noticeDescription } = require("../lib/notice-text.cjs")

test("inline styles, links and comments never add spaces to a sentence", () => {
  const html
    = "<p>各位<span>同学</span><b>好！</b><!-- editor --></p>"
      + "<div>请提前到<strong style=\"font-weight:700\">考场</strong>，日期为<span>2030年1</span><span>月</span>2日。</div>"
      + "<p>Read <a title=\"x > y\" href=\"#\">chapter 1</a> before <i>Friday</i>.</p>"
  assert.equal(
    noticeText({ html }),
    "各位同学好！\n请提前到考场，日期为2030年1月2日。\nRead chapter 1 before Friday.",
  )
})

test("paragraph ends, nested divs, line breaks and empty paragraphs stay distinct", () => {
  const html
    = "<div>\n <p>标题<br /></p>\n <div><p>第一行<br>第二行</p></div>\n"
      + "<p><br></p><p><br/></p><ul><li>甲</li><li>乙</li></ul></div>"
  assert.equal(noticeText(html), "标题\n第一行\n第二行\n\n甲\n乙")
  assert.equal(
    noticeText(
      "<table><tr><th>班次</th><th>教室</th></tr><tr><td>周四</td><td>A1</td></tr></table>",
    ),
    "班次 教室\n周四 A1",
  )
})

test("original spaces, plain text, comparisons and encoded literals are not mistaken for markup", () => {
  const plain = "请到 A 组  B 组\r\n  下一行\r\n\r\n2 < 3 && 5 > 4"
  assert.equal(noticeText(plain), plain.replaceAll("\r", ""))
  assert.equal(
    noticeText("<p>&lt;b&gt; &amp; &#x41;&#66; &amp;lt; 一&nbsp;二</p>"),
    "<b> & AB &lt; 一 二",
  )
  assert.equal(noticeText("a&#x200b;b&#xFEFF;c"), "abc")
  assert.equal(
    noticeText("<p>甲<script>alert(1)</script><style>p{}</style><audio>fallback</audio>乙</p>"),
    "甲乙",
  )
})

test("detail keeps the entire announcement including a long final section", () => {
  const body = `${"一".repeat(13000)}末尾`
  assert.deepEqual(noticeDescription({ text: "", html: `<p>${body}</p>` }), {
    description: body,
    descriptionFormat: 2,
  })
  assert.deepEqual(noticeDescription(null), { description: "", descriptionFormat: 2 })
})
