const { spawn } = require("node:child_process")
const path = require("node:path")
const executable = require("./prepare-runtime.cjs")

const environment = { ...process.env }
delete environment.ELECTRON_RUN_AS_NODE
function launch(args = []) {
  const child = spawn(executable, [
    path.resolve(__dirname, ".."),
    ...args,
  ], {
    env: environment,
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  })
  child.unref()
  return child
}
function report(error) {
  console.error(error.message)
  process.exitCode = 1
}
if (process.argv.includes("--restart-dev")) {
  require("../scripts/dev-restart.cjs")
    .requestRestart(launch, process.argv.includes("--homework"))
    .then(message => console.log(message), report)
}
else {
  launch().on("error", report)
}
