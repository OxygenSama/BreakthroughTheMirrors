"use strict"
const test = require("node:test")
const { temporaryProfile, runDesktop } = require("./fixtures/desktop.cjs")

test(
  "Windows homework opens the official exercise and verifies a manual start before explicit adoption",
  { skip: process.platform !== "win32" },
  (t) => {
    runDesktop(temporaryProfile(t), "check-homework-official.cjs", {
      args: ["--force-device-scale-factor=1"],
    })
  },
)
