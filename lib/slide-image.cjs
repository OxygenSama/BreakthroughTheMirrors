const { imageData } = require("./chat-attachments.cjs")

async function loadSlideImage(cover, fetchImage = fetch, signal) {
  const url = new URL(cover)
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || url.port
    || !/(?:^|\.)(?:yuketang\.cn|xuetangx\.com|myqcloud\.com|qcloud\.com|clouddn\.com|qbox\.me)$/.test(
      url.hostname,
    )
  ) {
    throw new Error("课件图片地址不受支持")
  }
  const timeout = AbortSignal.timeout(15000)
  const response = await fetchImage(url.href, {
    redirect: "error",
    credentials: "omit",
    signal: signal
      ? AbortSignal.any([signal, timeout])
      : timeout,
  })
  const mime = response.headers.get("content-type")?.split(";")[0].trim()
  if (!response.ok || !response.body || !/^image\/(?:png|jpeg|webp|gif)$/.test(mime))
    throw new Error("课件图片不可用")
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 12 * 1024 * 1024)
      throw new Error("课件图片超过 12 MB")
    chunks.push(chunk)
  }
  try {
    return imageData(`data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`).data
  }
  catch {
    throw new Error("课件图片无法读取")
  }
}
module.exports = { loadSlideImage }
