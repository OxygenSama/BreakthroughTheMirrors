const { modelEndpoint } = require("../public/form-validation.js")
const { retryTime } = require("./retry-time.cjs")

// Keep model transport errors local. Gateways can echo headers and request content.
function httpMessage(status) {
  const hint = {
    400: "请检查模型名称和请求内容",
    401: "请检查 API Key",
    403: "请检查访问权限",
    404: "请检查接口地址和模型名称",
    413: "请缩短对话或减少附件",
    429: "请稍后重试或检查剩余额度",
  }[status]
  return `模型接口返回 HTTP ${status}${hint
    ? `，${hint}`
    : ""}`
}

function checkPayload(data, stream = false) {
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error(stream ? "模型流式响应格式异常" : "模型响应格式异常")
  if (data.error)
    throw new Error("模型服务返回错误")
  return data
}

async function requestModel(
  client,
  messages,
  { signal: caller, timeoutMs, stream = false, tools, toolChoice },
) {
  if (!client.config)
    throw new Error("请先配置模型")
  const { url, key, model } = client.config
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = caller
    ? AbortSignal.any([caller, timeout])
    : timeout
  function check() {
    if (!signal.aborted)
      return
    if (
      caller?.aborted
      && signal.reason === caller.reason
      && caller.reason?.name !== "TimeoutError"
    ) {
      throw new DOMException("已取消模型请求", "AbortError")
    }
    throw new Error(`模型响应超时（${Math.round(timeoutMs / 1000)} 秒）`)
  }
  async function receive(read, failure) {
    check()
    let value
    try {
      value = await read()
    }
    catch {
      check()
      throw new Error(failure)
    }
    check()
    return value
  }
  const endpoint = modelEndpoint(url)
  const response = await receive(
    () =>
      client.fetcher(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key
            ? { Authorization: `Bearer ${key}` }
            : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          stream,
          ...(tools
            ? { tools, tool_choice: toolChoice || "auto" }
            : {}),
        }),
        redirect: "error",
        signal,
      }),
    "模型连接失败",
  )
  if (!response.ok) {
    // Never parse the body or let a stalled error page block the status.
    try {
      response.body?.cancel().catch(() => {})
    }
    catch {}
    // Never use the classroom session error code for a model authentication failure.
    const { status, headers } = response
    const failure = Object.assign(new Error(httpMessage(status)), { modelStatus: status })
    if (status === 429 || (status >= 500 && headers?.get("retry-after"))) {
      const received = Date.now()
      failure.retryAfterMs = headers
        ? retryTime(headers, received) - received
        : 60000
    }
    throw failure
  }
  return {
    response,
    check,
    async json() {
      return checkPayload(await receive(() => response.json(), "模型接口未返回 JSON"))
    },
    read(reader) {
      return receive(() => reader.read(), "模型回复中断，未收到完整内容")
    },
  }
}
module.exports = { requestModel, checkPayload, httpMessage }
