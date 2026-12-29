#!/usr/bin/env node
/**
 * 版本发布脚本: 读取当前 tag, 计算新版本号, 更新 package.json 与 package-lock.json, 提交并打 tag (不 push).
 * 生成的 git tag 带 v 前缀 (如 v1.2.3), package.json 的 version 不带 v.
 *
 * @example npm run tag patch
 * @example npm run tag minor
 * @example npm run tag major
 * @example npm run tag v1.2.3
 * @example npm run tag patch -- --dry-run
 */

const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")

const root = path.join(__dirname, "..")
const packagePath = path.join(root, "package.json")
const lockPath = path.join(root, "package-lock.json")

/**
 * 执行 git 命令并返回标准输出.
 *
 * @param {string[]} args git 参数
 * @returns {string} 标准输出, 已去除首尾空白
 */
function git(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
  }
  catch (error) {
    const detail = (error.stderr || "").toString().trim()
    throw new Error(`git ${args.join(" ")} 失败${detail
      ? `: ${detail}`
      : ""}`)
  }
}

/**
 * 解析命令行参数.
 *
 * @param {string[]} argv 参数数组
 * @returns {{ level: string | null, dryRun: boolean, check: boolean, commit: boolean }} 解析结果
 */
function parseArgs(argv) {
  const options = {
    level: null,
    dryRun: false,
    check: true,
    commit: true,
  }
  for (const arg of argv) {
    if (arg === "--dry-run") {
      options.dryRun = true
    }
    else if (arg === "--no-check") {
      options.check = false
    }
    else if (arg === "--no-commit") {
      options.commit = false
    }
    else if (arg.startsWith("-")) {
      throw new Error(`未知参数: ${arg}`)
    }
    else if (options.level === null) {
      options.level = arg
    }
    else {
      throw new Error(`多余参数: ${arg}`)
    }
  }
  if (options.level === null) {
    throw new Error("缺少版本参数, 用法: npm run tag patch|minor|major|<v版本号>")
  }
  return options
}

/**
 * 读取版本号最高的 v 前缀 semver tag.
 *
 * @returns {string | null} tag 名, 没有则返回 null
 */
function readCurrentTag() {
  const tags = git([
    "tag",
    "--list",
    "v*",
    "--sort=-v:refname",
  ])
    .split("\n")
    .filter(tag => /^v\d+\.\d+\.\d+$/.test(tag))
  return tags.length > 0
    ? tags[0]
    : null
}

/**
 * 解析语义化版本号.
 *
 * @param {string} value 版本字符串, 可带 v 前缀
 * @returns {{ major: number, minor: number, patch: number }} 版本号
 */
function parseVersion(value) {
  const matched = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim())
  if (!matched) {
    throw new Error(`无法解析版本号: ${value}`)
  }
  return {
    major: Number(matched[1]),
    minor: Number(matched[2]),
    patch: Number(matched[3]),
  }
}

/**
 * 计算新版本号.
 *
 * @param {string} base 当前版本号
 * @param {string} level patch / minor / major, 或带 v 前缀的版本号
 * @returns {string} 新版本号, 不带 v 前缀
 */
function nextVersion(base, level) {
  if (/^v\d+\.\d+\.\d+$/.test(level)) {
    return level.slice(1)
  }
  if (/^\d+\.\d+(?:\.\d+)?$/.test(level)) {
    throw new Error(`显式版本号必须带 v 前缀, 例如 v1.2.3 (收到 ${level})`)
  }
  const current = parseVersion(base)
  if (level === "patch") {
    return `${current.major}.${current.minor}.${current.patch + 1}`
  }
  if (level === "minor") {
    return `${current.major}.${current.minor + 1}.0`
  }
  if (level === "major") {
    return `${current.major + 1}.0.0`
  }
  throw new Error(`未知的版本递增方式: ${level}`)
}

/**
 * 检查工作区是否干净.
 *
 * @returns {boolean} 干净返回 true
 */
function isClean() {
  return git(["status", "--porcelain"]) === ""
}

/**
 * 同步写入 package.json 与 package-lock.json 的版本号.
 *
 * @param {string} version 新版本号, 不带 v 前缀
 * @returns {void}
 */
function writeVersion(version) {
  const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"))
  pkg.version = version
  fs.writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`)
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"))
  lock.version = version
  if (lock.packages?.[""])
    lock.packages[""].version = version
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)
}

/**
 * 主流程.
 *
 * @returns {void}
 */
function main() {
  const options = parseArgs(process.argv.slice(2))

  if (options.check && !isClean()) {
    throw new Error(`工作区不干净, 请先提交或暂存改动:\n${git(["status", "--porcelain"])}`)
  }

  const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"))
  const currentTag = readCurrentTag()
  const base = currentTag
    ? currentTag.slice(1)
    : pkg.version
  const version = nextVersion(base, options.level)
  const newTag = `v${version}`

  if (git(["tag", "--list", newTag])) {
    throw new Error(`tag 已存在: ${newTag}`)
  }

  console.log(`当前 tag:      ${currentTag ?? "(无)"}`)
  console.log(`package.json:  ${pkg.version}`)
  console.log(`新 tag:        ${newTag}`)

  if (options.dryRun) {
    console.log("--dry-run: 不做任何修改")
    return
  }

  writeVersion(version)

  if (!options.commit) {
    console.log(`已把版本号改成 ${version}, 未提交未打 tag (--no-commit)`)
    return
  }

  git(["add", "package.json", "package-lock.json"])
  git(["commit", "-m", `chore: release ${newTag}`])
  git([
    "tag",
    "-a",
    newTag,
    "-m",
    `release: ${newTag}`,
  ])

  console.log(`已提交并打 tag: ${newTag}`)
  console.log(`未 push. 推送: git push origin main && git push origin ${newTag}`)
}

try {
  main()
}
catch (error) {
  console.error(`错误: ${error.message}`)
  process.exit(1)
}
