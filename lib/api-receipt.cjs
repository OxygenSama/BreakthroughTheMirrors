"use strict"

// Different endpoints use different success fields. Treat missing fields
// separately from malformed values such as null, false, or an empty string.
function inspectReceipt(body) {
  const codes = [body?.code, body?.errcode, body?.error_code]
    .filter(value => value !== undefined)
    .map((value) => {
      if (typeof value === "string" && /^-?\d+$/.test(value.trim()))
        value = Number(value)
      return Number.isSafeInteger(value)
        ? value
        : undefined
    })
  const failure = codes.find(code => code !== undefined && code !== 0)
  const consistent
    = body !== null
      && typeof body === "object"
      && codes.every(code => code === 0)
      && (body.success === undefined || body.success === true)
  return { consistent, failure, refused: body?.success === false || failure !== undefined }
}

function httpBody({ status, body }) {
  if (status !== undefined && (!Number.isInteger(status) || status < 200 || status >= 300))
    throw Object.assign(new Error(`雨课堂请求未成功（HTTP ${status}）`), { code: status })
  return body
}

module.exports = { inspectReceipt, httpBody }
