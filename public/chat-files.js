;(function (root) {
  const extensions = [
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "txt",
    "md",
    "csv",
    "json",
    "pdf",
    "docx",
    "pptx",
    "log",
    "js",
    "ts",
    "py",
    "html",
    "css",
    "xml",
    "yaml",
    "yml",
    "c",
    "cpp",
    "java",
    "sql",
    "rs",
    "go",
    "sh",
    "ini",
    "toml",
  ]
  function supported(name) {
    return extensions.includes(
      String(name || "")
        .split(".")
        .pop()
        .toLowerCase(),
    )
  }
  const api = {
    supported,
    accept: extensions.map(x => `.${x}`).join(","),
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingChatFiles = api
})(globalThis)
