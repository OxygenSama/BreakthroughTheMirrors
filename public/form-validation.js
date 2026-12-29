;(function (root) {
  function connectionAddress(value) {
    if (!String(value ?? "").trim())
      throw new Error("填写接口地址")
    let url
    try {
      url = new URL(String(value).trim())
    }
    catch {
      throw new Error("请输入有效地址，例如 https://example.com/v1")
    }
    const local
      = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    if (url.protocol !== "https:" && !local)
      throw new Error("接口必须使用 HTTPS，本机服务可使用 HTTP")
    if (url.username || url.password || url.search || url.hash)
      throw new Error("接口地址不能含账号、查询参数或片段")
    url.search = ""
    url.hash = ""
    return url.href.replace(/\/+$/, "")
  }
  function modelEndpoint(address) {
    const url = connectionAddress(address)
    return url.endsWith("/chat/completions")
      ? url
      : `${url}/chat/completions`
  }
  function sameModelEndpoint(previous, next) {
    try {
      return modelEndpoint(previous) === modelEndpoint(next)
    }
    catch {
      return false
    }
  }
  function validateConnection(values = {}) {
    const errors = {}
    try {
      connectionAddress(values.url)
    }
    catch (error) {
      errors.url = error.message
    }
    const models = Array.isArray(values.models)
      ? values.models
      : [
          String(values.model || "").trim(),
        ]
    if (!models.length || models.some(model => !model)) {
      errors.model = "请输入模型 ID"
    }
    else if (
      models.length > 24
      || models.some(model => model.length > 150 || /[\s,，;；]/.test(model))
    ) {
      errors.model = "每个标签填写一个模型 ID，最多 24 个"
    }
    if (/[\r\n]/.test(String(values.key || "")))
      errors.key = "API Key 不能包含换行"
    return errors
  }
  const api = {
    validateConnection,
    connectionAddress,
    modelEndpoint,
    sameModelEndpoint,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingForms = api
})(globalThis)
