const { randomUUID } = require("node:crypto")
const fs = require("node:fs/promises")
const path = require("node:path")
const { readSlideBytes } = require("../lib/slide-image.cjs")
const { PDFDocument } = require("../lib/runtime.cjs").fromBase("pdf-lib")

async function savePdf(directory, name, data, signal) {
  const temporary = path.join(directory, `.pojing-${randomUUID()}.tmp`)
  const handle = await fs.open(temporary, "wx")
  try {
    try {
      await handle.writeFile(data, { signal })
      await handle.sync()
    }
    finally {
      await handle.close()
    }
    // Only publish fully written PDFs. A hard link is exclusive and atomic
    // on NTFS. Removable media can require an exclusive copy instead.
    let copy = false
    for (let n = 1; ; n++) {
      signal?.throwIfAborted()
      const suffix = n === 1
        ? ""
        : ` (${n})`
      const file = path.join(directory, `课件 - ${name}${suffix}.pdf`)
      try {
        if (!copy) {
          try {
            await fs.link(temporary, file)
          }
          catch (error) {
            if (![
              "ENOSYS",
              "ENOTSUP",
              "EOPNOTSUPP",
              "EPERM",
              "EINVAL",
              "EXDEV",
            ].includes(error.code)) {
              throw error
            }
            copy = true
          }
        }
        if (copy)
          await fs.copyFile(temporary, file, fs.constants.COPYFILE_EXCL)
        return file
      }
      catch (error) {
        if (error.code !== "EEXIST")
          throw error
      }
    }
  }
  finally {
    await fs.unlink(temporary).catch(() => {})
  }
}

async function exportSlides({
  lesson,
  directory,
  decodeImage,
  fetchImage = fetch,
  signal,
  loadImage = async url => (await readSlideBytes(url, fetchImage, { signal, pdf: true })).bytes,
  beforeWrite = () => {},
}) {
  const slides = lesson?.slides?.map(slide => slide?.cover)
  if (!slides?.some(Boolean))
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
  for (const [index, cover] of slides.entries()) {
    signal?.throwIfAborted()
    const page = pdf.addPage([width, height])
    if (!cover) {
      missing++
      page.drawText(`Slide ${index + 1}: image unavailable`, { x: 48, y: height / 2, size: 16 })
      continue
    }
    try {
      const buffer = await loadImage(cover)
      signal?.throwIfAborted()
      const image = decodeImage(buffer)
      if (image.isEmpty())
        throw new Error("无法读取图片")
      const size = image.getSize()
      if (!size.width || !size.height || size.width * size.height > 32_000_000)
        throw new Error("课件图片尺寸过大或无效")
      const fit = Math.min(width / size.width, height / size.height)
      const w = size.width * fit
      const h = size.height * fit
      const png = image.toPNG()
      bytes += png.length
      if (bytes > 160 * 1024 * 1024)
        throw new Error("课件图片总大小超过 160 MB")
      const embedded = await pdf.embedPng(png)
      // Finalize one page at a time so the PDF encoder can release the
      // decoded RGB/alpha data before the rest of the deck is downloaded.
      await embedded.embed()
      page.drawImage(embedded, {
        x: (width - w) / 2,
        y: (height - h) / 2,
        width: w,
        height: h,
      })
    }
    catch (error) {
      signal?.throwIfAborted()
      if (error.name === "TimeoutError")
        throw new Error(`第 ${index + 1} 页加载超时，请稍后重试`)
      throw new Error(`第 ${index + 1} 页导出失败：${error.message}`)
    }
  }
  const data = await pdf.save()
  signal?.throwIfAborted()
  beforeWrite()
  try {
    return { file: await savePdf(directory, name, data, signal), missing }
  }
  catch (error) {
    signal?.throwIfAborted()
    if (error.code === "ENOENT" || error.code === "ENOTDIR")
      throw new Error("课件保存目录不存在，请在设置中重新选择")
    if (error.code === "ENOSPC")
      throw new Error("磁盘空间不足，无法保存课件")
    throw new Error("课件保存失败，请检查保存目录和写入权限")
  }
}
module.exports = { exportSlides }
