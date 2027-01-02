const path = require("node:path")

const IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/
function imageData(value) {
  const match = typeof value === "string" && value.match(IMAGE)
  if (!match || match[2].length > 16 * 1024 * 1024)
    throw new Error("图片格式无效或超过 12 MB")
  const bytes = Buffer.from(match[2], "base64")
  if (!bytes.length)
    throw new Error("图片为空")
  return { data: value, bytes, mime: `image/${match[1]}` }
}
async function readPdfPages(bytes, visit, { signal } = {}) {
  signal?.throwIfAborted()
  const { fromBase } = require("./runtime.cjs")
  const { getDocument } = await import(
    require("node:url").pathToFileURL(fromBase.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href,
  )
  const assets = path.dirname(fromBase.resolve("pdfjs-dist/package.json")).replace(/\\/g, "/")
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    standardFontDataUrl: `${assets}/standard_fonts/`,
    cMapUrl: `${assets}/cmaps/`,
    cMapPacked: true,
  })
  try {
    const doc = await task.promise
    if (doc.numPages > 100)
      throw new Error("PDF 最多支持 100 页")
    for (let i = 1; i <= doc.numPages; i++) {
      signal?.throwIfAborted()
      const page = await doc.getPage(i)
      const { items } = await page.getTextContent()
      visit(items.map(item => item.str + (item.hasEOL ? "\n" : " ")).join(""), i)
    }
  }
  finally {
    await task.destroy()
  }
}
function xmlText(s) {
  return s
    .replace(/<\/(?:w:p|a:p|w:tr)>/g, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) =>
      String.fromCodePoint(
        n[0].toLowerCase() === "x"
          ? Number.parseInt(n.slice(1), 16)
          : Number(n),
      ))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}
async function parseAttachment(input) {
  const name = path
    .basename(String(input.name || "附件"))
    .replace(/[\x00-\x1F]/g, "")
    .slice(0, 160)
  const ext = path.extname(name).toLowerCase()
  if (typeof input.data !== "string")
    throw new TypeError("附件编码无效")
  if (input.data.startsWith("data:image/")) {
    imageData(input.data)
    return { name, kind: "image", data: input.data }
  }
  if (input.data.length > 16 * 1024 * 1024)
    throw new Error("单个附件不能超过 12 MB")
  if (!/^[A-Z0-9+/]*={0,2}$/i.test(input.data))
    throw new Error("附件编码无效")
  const bytes = Buffer.from(input.data, "base64")
  let text = ""
  if (
    [
      ".txt",
      ".md",
      ".csv",
      ".json",
      ".log",
      ".js",
      ".ts",
      ".py",
      ".html",
      ".css",
      ".xml",
      ".yaml",
      ".yml",
      ".c",
      ".cpp",
      ".java",
      ".sql",
    ].includes(ext)
  ) {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  }
  else if (ext === ".pdf") {
    await readPdfPages(bytes, (page) => {
      text += `${page}\n`
      if (text.length > 100000)
        throw new Error("附件文字超过 10 万字")
    })
  }
  else if ([".docx", ".pptx"].includes(ext)) {
    const { unzipSync } = require("./runtime.cjs").fromBase("fflate")
    let total = 0
    const files = unzipSync(bytes, {
      filter: (f) => {
        const select
          = ext === ".docx"
            ? f.name === "word/document.xml"
            : /^ppt\/slides\/slide\d+\.xml$/.test(f.name)
        if (select) {
          total += f.originalSize
          if (total > 16 * 1024 * 1024)
            throw new Error("文档解压后过大")
        }
        return select
      },
    })
    text = Object.keys(files)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map(k => xmlText(new TextDecoder().decode(files[k])))
      .join("\n")
  }
  else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      if (/[\x00-\x08\x0E-\x1F]/.test(text))
        throw new Error("binary")
    }
    catch {
      throw new Error("已读取文件，但当前模型连接无法解析此二进制格式；请转换为 PDF、文字或图片")
    }
  }
  if (!text.trim())
    throw new Error("未提取到文字；扫描件请转换为图片后上传")
  if (text.length > 100000)
    throw new Error("附件文字超过 10 万字，请拆分后上传")
  return { name, kind: "text", text }
}
function rawFile(input) {
  const name = path
    .basename(String(input.name || "附件"))
    .replace(/[\x00-\x1F]/g, "")
    .slice(0, 160)
  let data = String(input.data || "")
  if (data.startsWith("data:"))
    data = data.slice(data.indexOf(",") + 1)
  if (!/^[A-Z0-9+/]+={0,2}$/i.test(data) || data.length > 16 * 1024 * 1024)
    throw new Error("附件为空、编码无效或超过 12 MB")
  const mime = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mime || "")
    ? input.mime
    : "application/octet-stream"
  return { name, kind: "file", data: `data:${mime};base64,${data}` }
}
async function prepareAttachment(input) {
  if (!require("../public/chat-files.js").supported(input.name))
    throw new Error("此附件格式无法处理，未发送给 AI")
  const data = String(input.data || "")
  return parseAttachment({
    ...input,
    data:
      data.startsWith("data:") && !data.startsWith("data:image/")
        ? data.slice(data.indexOf(",") + 1)
        : data,
  })
}
module.exports = {
  parseAttachment,
  imageData,
  prepareAttachment,
  rawFile,
  readPdfPages,
}
