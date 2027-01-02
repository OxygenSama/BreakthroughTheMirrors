function createChatClipboard({ clipboard, ClipboardItem, nativeImage }) {
  return {
    async readClassroomImage() {
      const limit = 12 * 1024 * 1024
      const item = (await clipboard.read()).find(entry => entry.types.includes("image/png"))
      if (!item)
        throw new Error("剪贴板里没有图片")
      const blob = await item.getType("image/png")
      if (blob.size > limit)
        throw new Error("单张图片不能超过 12 MB")
      const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))
      if (image.isEmpty())
        throw new Error("剪贴板里没有图片")
      const { width, height } = image.getSize()
      if (width * height > 32_000_000)
        throw new Error("图片尺寸过大")
      const png = image.toPNG()
      if (png.length > limit)
        throw new Error("单张图片不能超过 12 MB")
      return new Uint8Array(png)
    },
    async copyText(text) {
      if (typeof text !== "string" || text.length > 500000)
        throw new Error("文字内容过长")
      try {
        await clipboard.writeText(text)
      }
      catch {
        throw new Error("文字复制失败，请稍后重试")
      }
      return { copied: true }
    },
    async copyImage(data) {
      const { bytes } = require("../lib/chat-attachments.cjs").imageData(data)
      const image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty())
        throw new Error("图片无法解码")
      try {
        if (typeof ClipboardItem === "function" && typeof clipboard.write === "function") {
          const png = image.toPNG()
          await clipboard.write([
            new ClipboardItem({
              "image/png": new Blob([
                new Uint8Array(png),
              ], { type: "image/png" }),
            }),
          ])
        }
        else if (typeof clipboard.writeImage === "function") {
          await clipboard.writeImage(image)
        }
        else {
          throw new Error("当前运行环境不支持图片复制")
        }
      }
      catch {
        throw new Error("图片复制失败，请稍后重试")
      }
      return { copied: true }
    },
  }
}
module.exports = { createChatClipboard }
