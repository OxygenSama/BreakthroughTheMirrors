const fs = require("node:fs/promises")
const path = require("node:path")
const { PDFDocument } = require("../lib/runtime.cjs").fromBase("pdf-lib")

async function readSlide(url, fetchImage) {
  const address = new URL(url)
  if (
    address.protocol !== "https:"
    || address.username
    || address.password
    || address.port
    || !/(?:^|\.)(?:yuketang\.cn|xuetangx\.com|myqcloud\.com|qcloud\.com|clouddn\.com|qbox\.me)$/.test(
      address.hostname,
    )
  ) {
    throw new Error("课件图片地址不受支持")
  }
  const response = await fetchImage(address, {
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok || !response.body)
    throw new Error("图片下载失败")
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 20 * 1024 * 1024)
      throw new Error("单页图片过大")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function exportSlides({
  lesson,
  directory,
  decodeImage,
  fetchImage = fetch,
  loadImage = url => readSlide(url, fetchImage),
}) {
  const slides = lesson?.slides
  if (!slides?.some(slide => slide.cover))
    throw new Error("当前课件还没有可下载的页面")
  if (slides.length > 400)
    throw new Error("当前课件超过 400 页，无法一次导出")
  const title
    = lesson.presentations?.find(item => item.id === lesson.presentationId)?.title || "课堂课件"
  const name
    = title
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
      .trim()
      .slice(0, 100)
      .replace(/[. ]+$/, "") || "课堂课件"
  const pdf = await PDFDocument.create()
  pdf.setTitle(title)
  const width = 960
  const height = 540
  let missing = 0
  let bytes = 0
  for (const [index, item] of slides.entries()) {
    const page = pdf.addPage([width, height])
    if (!item.cover) {
      missing++
      page.drawText(`Slide ${index + 1}: image unavailable`, { x: 48, y: height / 2, size: 16 })
      continue
    }
    try {
      const image = decodeImage(await loadImage(item.cover))
      if (image.isEmpty())
        throw new Error("无法读取图片")
      const size = image.getSize()
      const fit = Math.min(width / size.width, height / size.height)
      const w = size.width * fit
      const h = size.height * fit
      const png = image.toPNG()
      bytes += png.length
      if (bytes > 160 * 1024 * 1024)
        throw new Error("课件图片总大小超过 160 MB")
      page.drawImage(await pdf.embedPng(png), {
        x: (width - w) / 2,
        y: (height - h) / 2,
        width: w,
        height: h,
      })
    }
    catch (error) {
      throw new Error(`第 ${index + 1} 页导出失败：${error.message}`)
    }
  }
  const data = await pdf.save()
  for (let n = 0; ; n++) {
    const file = path.join(directory, `课件 - ${name}${n
      ? ` (${n + 1})`
      : ""}.pdf`)
    const handle = await fs.open(file, "wx").catch((error) => {
      if (error.code !== "EEXIST")
        throw error
    })
    if (!handle)
      continue
    try {
      await handle.writeFile(data)
      await handle.close()
    }
    catch (error) {
      await handle.close().catch(() => {})
      await fs.unlink(file).catch(() => {})
      throw error
    }
    return { file, missing }
  }
}
module.exports = { exportSlides }
