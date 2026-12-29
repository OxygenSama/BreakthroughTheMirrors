"use strict"

// A publisher's official host is stronger evidence than a title repeating its name.
const ministries = new Map([
  ["教育部", "moe.gov.cn"],
  ["财政部", "mof.gov.cn"],
  ["科技部", "most.gov.cn"],
  ["人力资源和社会保障部", "mohrss.gov.cn"],
  ["工业和信息化部", "miit.gov.cn"],
  ["民政部", "mca.gov.cn"],
  ["公安部", "mps.gov.cn"],
  ["司法部", "moj.gov.cn"],
])
const ministryName = new RegExp(`(?:${[
  ...ministries.keys(),
].join("|")})(?!门|分)`, "u")
function normalize(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
}
const schoolName = /\p{Script=Han}{2,24}?(?:大学|学院|中学|小学|学校)(?!英语|生|城|出版社|附属)/gu
const agencyName
  = /\p{Script=Han}{2,24}?(?:人民政府|[省市区县]政府|教育委员会|教育厅|教育局|财政局|人社局|发改委)/gu
const documentType
  = /通知|公告|公示|通告|意见|办法|细则|条例|规定|纲要|方案|政策|标准|公报|决定|章程|规划|指南|简章|制度|学生手册/u
const excludedMedia
  = /(?:不要|排除|不看|不需要|不含|别给)(?:给我?|推荐|提供)?(?:书店|商城|视频|网课|网盘|转载|解读|购买链接)(?:[、和或及,](?:书店|商城|视频|网课|网盘|转载|解读|购买链接))*/gu

function names(text, pattern) {
  // Keep just the issuing body, never a copy of the request or its attachments.
  return [
    ...text.matchAll(pattern),
  ]
    .map(([candidate]) =>
      candidate.replace(
        /^(?:请|帮我|给我|联网|上网|搜索|查询|查找|查一下|搜一下|找一下|[查找搜只仅在从要的]|核实|提供|给出|参考|根据|依据|来自|关于|发布|公布|印发|下载|查看)+/u,
        "",
      ),
    )
    .filter(
      name =>
        name.length >= 4 && !/^(?:普通|全国|各|高等|中小|有关|所有|义务教育|我的|我们)/u.test(name),
    )
}

function documentIntent(text) {
  const raw = normalize(text)
  const q = raw.replace(/\s+/gu, "").replace(excludedMedia, "")
  if (!q || !/\p{Script=Han}/u.test(q))
    return null
  // A request for a transcript or a store listing is not a source constraint.
  if (
    /(?:哪里|在哪|怎么|想)买|购买链接|比价|多少钱|包邮|下单|(?:教材|图书|书店)价格|(?:听力|课文|课本|教材|试题|题库)(?:官方|的)?(?:原文|答案)/u.test(
      q,
    )
  ) {
    return null
  }
  const explicit
    = /(?:官方|官网|公开|正式|原始)(?:网站)?(?:发布|印发|公布|颁布)?的?(?:文件|通知|公告|政策|原文)|(?:发布|印发|公布|颁布)的?文件/u.test(
      q,
    )
  const document = documentType.test(q)
  if (
    /购物|购买|书店|商城|题库|真题|习题|听力|教材|课本|课文|视频|网课|解读/u.test(q)
    && !/(?:办法|通知|条例|规定|政策|标准|公告).{0,16}(?:原文|全文)/u.test(q)
    && !(explicit && document)
  ) {
    return null
  }
  const ministry = q.match(ministryName)?.[0]
  const agency = q.match(/国务院(?:办公厅)?|中国政府网/u)?.[0] || names(raw, agencyName)[0]
  const school = names(raw, schoolName)[0]
  const requested = /官方|官网|原文|全文|原件|原始链接|公开发布|正式发布|印发|颁布|发文|文件/u.test(
    q,
  )
  if (
    !explicit
    && !/政策通知|政策文件/u.test(q)
    && !(document && requested)
    && !((ministry || agency || school) && /通知|公告|公示|原文|全文/u.test(q))
  ) {
    return null
  }
  if (ministry)
    return { kind: "ministry", issuer: ministry }
  if (agency)
    return { kind: "government", issuer: agency }
  if (school)
    return { kind: "school", issuer: school }
  if (/(?:义务教育|普通高中|中小学|初中|小学|高中).{0,14}课程(?:标准|方案)/u.test(q))
    return { kind: "ministry", issuer: "教育部" }
  if (/学校|校方|校务|教务处|高校/u.test(q))
    return { kind: "school" }
  if (/政府|政务|行政法规/u.test(q))
    return { kind: "government" }
  return { kind: "document" }
}

const commercial
  = /(?:^|\.)(?:dangdang\.com|jd\.com|taobao\.com|tmall\.com|kongfz\.com|bilibili\.com|douyin\.com|youku\.com|iqiyi\.com|v\.qq\.com|youtube\.com)$/i
const listing
  = /购物车|立即购买|商品详情|包邮|网上书店|正版图书|在线选购|视频播放|在线观看|视频教程|教学视频|直播回放/u
const mediaTitle = /书店|书城|商城|旗舰店|短视频|[【[(]视频[】\])]|^视频[:|]|视频$/u
const commentary = /解读|讲解|解析|读懂|答记者问|要点梳理|视频课|读后感/u
const repost = /(?<!禁止|不得|请勿|未经授权)转载|转自|摘自|原文链接:|转发:|^转发/u

function publisherDomain(intent) {
  if (intent?.kind === "ministry")
    return ministries.get(intent.issuer)
  if (intent?.kind === "government" && /^(?:国务院(?:办公厅)?|中国政府网)$/u.test(intent.issuer))
    return "gov.cn"
}

function ministryHost(host, issuer) {
  const domain = ministries.get(issuer)
  return domain && (host === domain || host.endsWith(`.${domain}`))
}

function documentRank(intent, source) {
  if (!intent)
    return 0
  let url
  try {
    url = new URL(source?.url)
  }
  catch {
    return 0
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    return 0
  const host = url.hostname.replace(/\.$/, "")
  const title = normalize(source.title)
  const content = `${title}\n${normalize(source.snippet)}`
  if (
    commercial.test(host)
    || /^(?:shop|mall|books|bookstore|video)\./i.test(host)
    || mediaTitle.test(title)
    || listing.test(content)
  ) {
    return -1
  }
  if (commentary.test(title) && !/(?:全文|原文)[及与附和+].{0,6}解读/u.test(title))
    return -1
  if (repost.test(content))
    return 1

  const { kind, issuer } = intent
  const government = /(?:^|\.)gov\.cn$/.test(host)
  const education = /\.edu\.cn$/.test(host)
  const portal = /^(?:www\.)?gov\.cn$/.test(host)
  if (!government && !education) {
    return /(?:^|\.)(?:edu|eol|jyb|smartedu)\.cn$/.test(host)
      ? 1
      : 0
  }
  if (kind === "ministry") {
    if (ministryHost(host, issuer))
      return 2
  }
  else if (kind === "school" && education) {
    const schools = names(content, schoolName)
    if (issuer
      ? schools.includes(issuer)
      : schools.length && documentType.test(title)) {
      return 2
    }
  }
  else if (kind === "government" && government) {
    if (publisherDomain(intent))
      return portal ? 2 : 1
    const region = name => name.replace("人民政府", "政府")
    if (
      issuer
        ? names(content, agencyName).some(name => region(name) === region(issuer))
        : documentType.test(title)
    ) {
      return 2
    }
  }
  else if (kind === "document" && documentType.test(title)) {
    if (
      portal
      || ministryHost(host, content.match(ministryName)?.[0])
      || (government && names(content, agencyName).length)
      || (education && names(content, schoolName).length)
    ) {
      return 2
    }
  }
  return 1
}

module.exports = { documentIntent, documentRank, publisherDomain }
