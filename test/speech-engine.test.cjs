"use strict"

const assert = require("node:assert/strict")
const { createHash } = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { engineFiles, stamp, verify, installEngine } = require("../lib/speech-engine.cjs")
const { digestOf } = require("../lib/speech-model.cjs")

function fixture(t, listing = "whisper-cli.exe") {
  const temp = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(temp, "pojing-engine-"))
  t.after(() => {
    if (
      path.dirname(fs.realpathSync(root)) === temp
      && path.basename(root).startsWith("pojing-engine-")
    ) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  const runtime = path.join(root, "runtime")
  const files = engineFiles(runtime).map(({ name, file }) => ({
    name,
    file,
    bytes: Buffer.byteLength(name),
    digest: createHash("sha256").update(name).digest("hex"),
  }))
  let extractions = 0
  const install = (corrupt = false) =>
    installEngine({
      root,
      files,
      notify() {},
      digestOf,
      download: async () => {},
      async run(tool, args) {
        assert.equal(tool, "tar.exe")
        if (args[0] === "-tf")
          return { stdout: listing }
        extractions++
        const target = args.at(-1)
        assert.equal(path.dirname(target), root)
        for (const { name } of files) {
          const bytes = Buffer.from(name)
          if (corrupt && name === "whisper.dll")
            bytes[0] ^= 1
          fs.writeFileSync(path.join(target, name), bytes)
        }
      },
      find: (folder, name) => path.join(folder, name),
    })
  const leftovers = () =>
    fs.readdirSync(root, { recursive: true }).filter(n => /^engine-|\.part$/.test(n))
  return {
    files,
    install,
    leftovers,
    get extractions() {
      return extractions
    },
  }
}

test("both speech CPU variants verify before use and a same-size change can be repaired", async (t) => {
  const f = fixture(t)
  assert.equal(f.files.length, 10)
  assert.equal(stamp(f.files), null)
  const first = await f.install()
  assert.equal(first, await verify(f.files, digestOf))
  const { file, bytes } = f.files.at(-1)
  const replacement = `${file}.replacement`
  fs.writeFileSync(replacement, Buffer.alloc(bytes))
  fs.renameSync(replacement, file)
  assert.notEqual(stamp(f.files), first)
  assert.equal(await verify(f.files, digestOf), null)
  const repaired = await f.install()
  assert.equal(await verify(f.files, digestOf), repaired)
  assert.deepEqual(f.leftovers(), [])
})

test("the downloader cannot activate damaged or changing speech components", async (t) => {
  const f = fixture(t)
  await assert.rejects(f.install(true), /组件校验失败/)
  assert.equal(await verify(f.files, digestOf), null)
  await f.install()
  const changing = await verify(f.files, async (file) => {
    const digest = await digestOf(file)
    if (file === f.files.at(-1).file)
      fs.truncateSync(f.files[0].file, 0)
    return digest
  })
  assert.equal(changing, null)
  assert.deepEqual(f.leftovers(), [])
})

test("unusable component archive paths are rejected before extraction", async (t) => {
  const f = fixture(t, "whisper-cli.exe\n../other-file")
  await assert.rejects(f.install(), /压缩包路径异常/)
  assert.equal(f.extractions, 0)
  assert.deepEqual(f.leftovers(), [])
})
