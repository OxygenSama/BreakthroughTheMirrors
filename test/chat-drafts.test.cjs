"use strict"

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const { createChatHistory } = require("../lib/chat-history.cjs")
const { temporaryProfile } = require("./fixtures/desktop.cjs")

function draft(text) {
  return [
    {
      id: "thread",
      title: "草稿",
      messages: [],
      connectionId: "saved-model",
      draftText: text,
      draftAttachments: [
        { name: "note.txt", kind: "text", text: "notes" },
      ],
    },
  ]
}

function history(t) {
  const directory = temporaryProfile(t)
  const vault = {
    save: (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
    load: file => JSON.parse(fs.readFileSync(file, "utf8")),
  }
  const open = () => createChatHistory({ directory, vault })
  function interruptWrite() {
    const primary = fs.readdirSync(directory).find(name => name.endsWith(".chat"))
    assert.ok(primary)
    fs.truncateSync(path.join(directory, primary), 3)
  }
  const background = () => require("../lib/chat-history.cjs").desktopChatHistory({ directory, vault })
  return { open, interruptWrite, background }
}

test("desktop saves stay ordered across errors and retain a readable backup", async (t) => {
  const { open, background, interruptWrite } = history(t)
  const store = background()
  await Promise.all([
    store.save("alice", draft("first")),
    assert.rejects(store.save("alice", null)),
    store.save("alice", draft("second")),
    store.load("bob").then(value => assert.deepEqual(value, [])),
  ])
  assert.deepEqual(open().load("alice"), draft("second"))
  interruptWrite()
  assert.deepEqual(await store.load("alice"), draft("first"))
})

test("draft, attachment and selected model survive reopening and stay with their owner", (t) => {
  const { open } = history(t)
  open().save("alice", draft("first"))
  assert.deepEqual(open().load("bob"), [])
  open().save("bob", draft("second"))
  assert.deepEqual(open().load("alice"), draft("first"))
  assert.deepEqual(open().load("bob"), draft("second"))
})

test("saving a recovered draft preserves the last good copy across a second interrupted write", (t) => {
  const { open, interruptWrite } = history(t)
  open().save("alice", draft("original"))
  open().save("alice", draft("later"))
  interruptWrite()
  assert.deepEqual(open().load("alice"), draft("original"))
  open().save("alice", draft("edited"))
  assert.deepEqual(open().load("alice"), draft("edited"))
  interruptWrite()
  assert.deepEqual(open().load("alice"), draft("original"))
})

test("an unreadable draft with no backup cannot silently become an empty history", (t) => {
  const { open, interruptWrite } = history(t)
  open().save("alice", draft("only copy"))
  interruptWrite()
  assert.throws(() => open().load("alice"))
  assert.throws(() => open().save("alice", []))
  assert.throws(() => open().load("alice"))
})
