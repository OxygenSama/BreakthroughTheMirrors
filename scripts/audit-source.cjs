"use strict"

// Audit the exact bytes staged for commit, even if a working file has since changed.
// Print locations and categories only. Never echo a suspected credential.
const { execFileSync } = require("node:child_process")
const { createHash } = require("node:crypto")
const path = require("node:path")

const root = path.resolve(__dirname, "..")
function git(args, input) {
  return execFileSync("git", args, {
    cwd: root,
    input,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
}
const assets = new Map([
  ["docs/classroom.png", "ec09003d8ab6d0b8dec0d9043b02ae54e1559223ad13b596e7588a695bc29fc9"],
  ["docs/homework.png", "d141c84dda3ec1406014a27dc26c8dde0d974c4c8a46f0d36d181eb3bcc6e108"],
  ["docs/ai-chat.png", "c96a2ad30a879724b04e534114c733909780fec85aa5ce68afeea6f1124018d9"],
  ["docs/wechat-tip.png", "245b94d885ea5d4a884ff22238379c2650e9ae5fa9535487321b8d2b59f06fdb"],
  ["docs/logo.png", "d9a0c83516b7b5925c8ad046f2aca985eef453e71f191dd72b4827ba60903ab4"],
  ["electron/app.ico", "d9debe2ff2a1a63e3c9e29096d31c213bf2d3e3c4f4679b030af13a4ee2cfc62"],
  [
    "public/assets/fonts/InterVariable-Italic.woff2",
    "e564f652916db6c139570fefb9524a77c4d48f30c92928de9db19b6b5c7a262a",
  ],
  [
    "public/assets/fonts/InterVariable.woff2",
    "693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3",
  ],
  [
    "public/assets/fonts/SanGrotesque.woff2",
    "631dc4d1c97370e7f751cdeba11f99c60aaa9c928a41da3a8f63bf2e8f3e3a85",
  ],
  [
    "public/assets/fonts/SourceHanSansCN-VF.otf.woff2",
    "7087698d52240614659957608d8c4ad446759aee3208409dc9f566412e7af8f4",
  ],
])
const allowed
  = /^(?:\.git(?:ignore|attributes)|LICENSE|README\.md|AGENTS\.md|docs\/使用说明\.md|启动最新版\.vbs|package(?:-lock)?\.json|eslint\.config\.ts|commitlint\.config\.ts|\.husky\/(?:pre-commit|commit-msg)|tsconfig(?:\.base|\.node|\.renderer)?\.json|(?:tsdown|vite)\.config\.mts|migration\/(?:README\.md|assets\/[\w.-]+\.(?:png|jpg|webp|svg|yml|cjs)|plans\/[\w.-]+\.md)|server\.cjs|scripts\/windows-installer\.nsi|(?:lib|electron|scripts|test(?:\/fixtures)?)\/[\w.-]+\.cjs|native\/Vault\.cs|public\/(?:[\w-]+\.(?:css|js|html)|assets\/fonts\/(?:README\.md|[\w-]+-OFL\.txt)))$/
const rules = [
  [
    "用户路径",
    /(?:\b[a-z]:[\\/]+(?:users|documents and settings|windows[\\/]temp)[\\/]+|\/(?:Users|home)\/[\w.-]+\/)/i,
  ],
  ["私钥", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    "访问凭据",
    /\b(?:sk-[\w-]{16,}|github_pat_\w{18,}|gh[pousr]_[a-z0-9]{20,}|AKIA[A-Z0-9]{16}|Bearer\s+[\w.+/=-]{20,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})/i,
  ],
  [
    "会话信息",
    /(?:\b(?:sessionid|csrftoken|auth_token|api[_-]?key|password|access[_-]?token|refresh[_-]?token|client[_-]?secret)["']?\s*(?:=\s*["']?|:\s*["'])[\w.-]{18,}|[?&](?:signature|x-amz-signature|access_token|token|key)=[\w-]{20,})/i,
  ],
  ["带凭据的地址", /https?:\/\/[^\s'"/@]+@[a-z0-9.-]+/i],
  [
    "邮箱",
    /(?<![\w.%+-])(?!git@github\.com:)[\w.%+-]+@(?!example\.(?:net|com|org)\b|[\w.-]+\.(?:example|test|invalid)\b)[a-z0-9.-]+\.[a-z]{2,}\b/i,
  ],
  ["个人号码", /(?<!\d)(?:1[3-9]\d{9}|\d{6}(?:19|20)\d{9}[\dx])(?!\d)/i],
  ["嵌入式附件", /data:[^,\r\n]{1,96};base64,[a-z0-9+/=]{1024}/i],
]
function inspect(file, bytes) {
  if (assets.has(file)) {
    return createHash("sha256").update(bytes).digest("hex") === assets.get(file)
      ? []
      : ["需要复核的二进制资源"]
  }
  if (!allowed.test(file) || bytes.includes(0) || bytes.length > 1024 * 1024)
    return ["非发布文件"]
  const problems = []
  let text
  try {
    text = new TextDecoder("utf8", { fatal: true }).decode(bytes)
  }
  catch {
    return ["非 UTF-8 源文件"]
  }
  for (const [index, line] of text.split("\n").entries()) {
    for (const [reason, re] of rules) {
      if (re.test(line))
        problems.push(`${reason}（第 ${index + 1} 行）`)
    }
  }
  return problems
}

function audit() {
  const files = git(["ls-files", "--stage", "-z"])
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const match = /^100(?:644|755) ([a-f0-9]+) 0\t([^\n]+)$/.exec(record)
      if (!match)
        throw new Error("包含未合并文件、符号链接或子模块")
      return { id: match[1], file: match[2] }
    })
  if (!files.length)
    throw new Error("请先暂存需要提交的源码")
  const batch = git(["cat-file", "--batch"], files.map(x => `${x.id}\n`).join(""))
  let offset = 0
  const problems = []
  const metadata = new Map()
  const contents = new Map()
  for (const { file, id } of files) {
    const end = batch.indexOf(10, offset)
    const [object, type, length] = batch.toString("ascii", offset, end).split(" ")
    if (end < 0 || object !== id || type !== "blob" || !/^\d+$/.test(length))
      throw new Error("无法读取暂存内容")
    const bytes = batch.subarray(end + 1, end + 1 + Number(length))
    offset = end + Number(length) + 2
    for (const issue of inspect(file, bytes)) problems.push(`${file} · ${issue}`)
    contents.set(file, bytes)
    if (["package.json", "package-lock.json", "public/index.html"].includes(file))
      metadata.set(file, bytes.toString("utf8"))
  }
  for (const name of [
    ...assets.keys(),
    "lib/homework-persistence.cjs",
    "lib/homework-store.cjs",
    "lib/speech-cache.cjs",
    "test/homework-store.test.cjs",
    "test/speech-cache.test.cjs",
    "tsdown.config.mts",
    "vite.config.mts",
    "LICENSE",
    "native/Vault.cs",
    "public/assets/fonts/Inter-OFL.txt",
    "public/assets/fonts/SanGrotesque-OFL.txt",
    "public/assets/fonts/SourceHanSansCN-OFL.txt",
  ]) {
    if (!files.some(entry => entry.file === name))
      problems.push(`缺少 ${name}`)
  }
  const pkg = JSON.parse(metadata.get("package.json") || "{}")
  const lock = JSON.parse(metadata.get("package-lock.json") || "{}")
  if (
    !/^\d+\.\d+\.\d+$/.test(pkg.version)
    || lock.version !== pkg.version
    || lock.packages?.[""]?.version !== pkg.version
    || !metadata.get("public/index.html")?.includes(`id="about-version">${pkg.version}</span>`)
  ) {
    problems.push("版本号不一致")
  }
  if (
    pkg.license !== "SEE LICENSE IN LICENSE"
    || lock.packages?.[""]?.license !== pkg.license
    || !contents.get("LICENSE")?.toString("utf8").startsWith("破镜非商业软件许可协议 1.0\n")
  ) {
    problems.push("请核对软件许可协议")
  }
  for (const [name, entry] of Object.entries(lock.packages || {})) {
    if (name && (!entry.resolved?.startsWith("https://registry.npmjs.org/") || !entry.integrity))
      problems.push(`请核对锁定依赖 ${name}`)
  }
  if (problems.length)
    throw new Error(problems.join("\n"))
  console.log(
    `已检查 ${files.length} 个暂存文件，版本 ${pkg.version}，固定资源 ${assets.size} 个。`,
  )
  return contents
}
if (require.main === module) {
  try {
    audit()
  }
  catch (error) {
    console.error(error instanceof SyntaxError
      ? "清单格式无效"
      : error.message)
    process.exitCode = 1
  }
}
module.exports = { inspect, audit }
