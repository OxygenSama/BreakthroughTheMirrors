"use strict"

const fs = require("node:fs")
const path = require("node:path")

// These files come from the pinned x64 archive. Keep both CPU variants
// separate so Whisper can fall back on machines without AVX2.
const archive = {
  name: "whisper-v1.9.2.zip",
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip",
  digest: "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a",
}
const common = [
  ["whisper-cli.exe", 479232, "95e3c0b0e778ad9499eb0125f97c1dcf437dd9eb4ea77050b043574f93c2631d"],
  ["whisper.dll", 1368064, "792fc523c7ad16e6b9c348e30ad5e5f591165cbcf6a80ca8d0db02a38ce3eea2"],
  ["ggml.dll", 67584, "894c6237ee7849843213906a2b6a0b371aaa6234048d465f206d910ae846fafb"],
  ["ggml-base.dll", 666624, "1482359d921b4c1b183d49db1d770f9b5e90d86a618b8b648d4845c2471ad6b0"],
]
const variants = {
  avx2: [
    "ggml-cpu-haswell.dll",
    811008,
    "f8cf2f35a06498d783d77fde42004dd54d2f8236b0d42ac323b94bba65a603c4",
  ],
  portable: [
    "ggml-cpu-x64.dll",
    794112,
    "af0f1c2f28ff9e3f472481dd969907bda85fa39d4fde17617d4bb0b389301b60",
  ],
}

function engineFiles(root) {
  return Object.entries(variants).flatMap(([folder, cpu]) =>
    [...common, cpu].map(([name, bytes, digest]) => ({
      name,
      file: path.join(root, folder, name),
      bytes,
      digest,
    })),
  )
}

function stamp(files) {
  const values = []
  try {
    for (const { file, bytes } of files) {
      const stat = fs.lstatSync(file, { bigint: true })
      if (!stat.isFile() || stat.size !== BigInt(bytes))
        return null
      values.push(stat.ino, stat.ctimeNs, stat.mtimeNs)
    }
    return values.join("/")
  }
  catch {
    return null
  }
}

async function verify(files, digestOf) {
  const before = stamp(files)
  if (!before)
    return null
  for (const { file, digest } of files) {
    if ((await digestOf(file)) !== digest)
      return null
  }
  return before === stamp(files)
    ? before
    : null
}

async function installEngine({ root, files, download, run, find, notify, digestOf }) {
  const zip = path.join(root, archive.name)
  await download(archive.url, zip, archive.digest, (done, total) =>
    notify("正在下载听力组件", { done, total }))
  const engine = await fs.promises.mkdtemp(path.join(root, "engine-"))
  try {
    notify("正在校验听力组件")
    const { stdout } = await run("tar.exe", ["-tf", zip], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 60000,
    })
    for (const entry of stdout.split(/\r?\n/).filter(Boolean)) {
      if (!path.resolve(engine, entry).startsWith(engine + path.sep))
        throw new Error("听力压缩包路径异常")
    }
    notify("正在解压听力组件")
    await run("tar.exe", ["-xf", zip, "-C", engine], { windowsHide: true, timeout: 120000 })
    const cli = find(engine, "whisper-cli.exe")
    if (!cli)
      throw new Error("未找到听力转写组件")
    for (const { name, file } of files) {
      const staging = `${file}.part`
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await fs.promises.unlink(staging).catch(() => {})
      try {
        await fs.promises.copyFile(
          path.join(path.dirname(cli), name),
          staging,
          fs.constants.COPYFILE_EXCL,
        )
        await fs.promises.rename(staging, file)
      }
      finally {
        await fs.promises.unlink(staging).catch(() => {})
      }
    }
    const verified = await verify(files, digestOf)
    if (!verified)
      throw new Error("听力组件校验失败，请重新部署")
    return verified
  }
  finally {
    await fs.promises.rm(engine, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 75,
    })
  }
}

module.exports = {
  engineFiles,
  stamp,
  verify,
  installEngine,
}
