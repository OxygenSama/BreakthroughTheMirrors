const DEFAULT_PORT = 18961
function localPort(value = process.env.PORT) {
  if (value === undefined || value === "")
    return DEFAULT_PORT
  if (!/^\d{1,5}$/.test(String(value)) || +value < 1 || +value > 65535)
    throw new Error("PORT 需要是 1 到 65535 之间的整数")
  return Number(value)
}
module.exports = { DEFAULT_PORT, localPort }
