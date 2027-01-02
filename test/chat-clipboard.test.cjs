const assert = require("node:assert/strict")
const test = require("node:test")
const { createChatClipboard } = require("../electron/chat-clipboard.cjs")

const image
  = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="
const nativeImage = {
  createFromBuffer: () => ({
    isEmpty: () => false,
    toPNG: () => Buffer.from("png-encoded"),
  }),
}
test("classroom paste checks clipboard type, input length, decoded pixels and PNG size", async () => {
  const tooLarge = 12 * 1024 * 1024 + 1
  const items = [
    {
      types: ["text/plain"],
    },
  ]
  const decoded = {
    isEmpty: () => false,
    getSize: () => ({ width: 1, height: 1 }),
    toPNG: () => Buffer.from("png"),
  }
  const { readClassroomImage } = createChatClipboard({
    clipboard: {
      read: async () => items,
    },
    nativeImage: {
      createFromBuffer(bytes) {
        assert.equal(bytes.toString(), "raw")
        return decoded
      },
    },
  })
  await assert.rejects(readClassroomImage(), /没有图片/)
  items.push({
    types: ["image/png"],
    getType: async () => ({ size: tooLarge }),
  })
  await assert.rejects(readClassroomImage(), /12 MB/)
  items[1].getType = async (type) => {
    assert.equal(type, "image/png")
    return new Blob(["raw"], { type })
  }
  assert.deepEqual(await readClassroomImage(), new Uint8Array(Buffer.from("png")))
  decoded.toPNG = () => ({ length: tooLarge })
  await assert.rejects(readClassroomImage(), /12 MB/)
  decoded.getSize = () => ({ width: 8001, height: 4000 })
  await assert.rejects(readClassroomImage(), /尺寸过大/)
  decoded.isEmpty = () => true
  await assert.rejects(readClassroomImage(), /没有图片/)
})

test("modern Electron image copying uses ClipboardItem and awaits asynchronous write", async () => {
  let release
  let item
  let finished = false
  class ClipboardItem {
    constructor(data) {
      this.data = data
    }
  }
  const writer = createChatClipboard({
    nativeImage,
    ClipboardItem,
    clipboard: {
      write: (items) => {
        item = items[0]
        return new Promise(r => (release = r))
      },
    },
  })
  const action = writer.copyImage(image).then(() => (finished = true))
  assert.equal(finished, false)
  assert.equal(item.data["image/png"].type, "image/png")
  assert.equal(await item.data["image/png"].text(), "png-encoded")
  release()
  await action
  assert.equal(finished, true)
})
test("failed asynchronous image writes do not report success or expose internal IPC errors", async () => {
  class ClipboardItem {}
  const writer = createChatClipboard({
    nativeImage,
    ClipboardItem,
    clipboard: {
      write: async () => {
        throw new Error("native internal")
      },
    },
  })
  await assert.rejects(writer.copyImage(image), e => e.message === "图片复制失败，请稍后重试")
})
test("text copy also waits for the new asynchronous API", async () => {
  let release
  let finished = false
  const writer = createChatClipboard({
    clipboard: {
      writeText: () => new Promise(r => (release = r)),
    },
  })
  const pending = writer.copyText("测试").then(() => (finished = true))
  assert(!finished)
  release()
  await pending
  assert(finished)
})
