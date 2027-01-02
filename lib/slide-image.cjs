const { imageData } = require("./chat-attachments.cjs")

async function readSlideBytes(cover, fetchImage = fetch, { signal, pdf = false } = {}) {
  signal?.throwIfAborted()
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
  const timeout = AbortSignal.timeout(pdf ? 20000 : 15000)
  const response = await fetchImage(url.href, {
    redirect: "error",
    credentials: "omit",
    signal: signal
      ? AbortSignal.any([signal, timeout])
      : timeout,
  })
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  if (!response.ok || !response.body || (!pdf && !/^image\/(?:png|jpeg|webp|gif)$/.test(mime)))
    throw new Error("课件图片不可用")
  const limit = pdf ? 20 : 12
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit * 1024 * 1024)
      throw new Error(`课件图片超过 ${limit} MB`)
    chunks.push(chunk)
  }
  return {
    bytes: Buffer.concat(chunks),
    mime,
  }
}

async function loadSlideImage(cover, fetchImage = fetch, signal) {
  const { bytes, mime } = await readSlideBytes(cover, fetchImage, { signal })
  try {
    return imageData(`data:${mime};base64,${bytes.toString("base64")}`).data
  }
  catch {
    throw new Error("课件图片无法读取")
  }
}
module.exports = { loadSlideImage, readSlideBytes }
