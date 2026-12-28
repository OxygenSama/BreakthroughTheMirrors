const fs = require("node:fs")
const path = require("node:path")

function migrateCredentials(directory, sources) {
  fs.mkdirSync(directory, { recursive: true })
  const marker = path.join(directory, "credentials-migrated.json")
  if (fs.existsSync(marker))
    return
  const names = ["model-config.enc", "rain-session.enc"]
  for (const name of names) {
    const destination = path.join(directory, name)
    const candidates = [
      ...new Set([directory, ...sources]),
    ]
      .map(root => path.join(root, name))
      .filter(file => fs.existsSync(file) && fs.statSync(file).isFile())
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    if (candidates[0] && path.resolve(candidates[0]) !== path.resolve(destination))
      fs.copyFileSync(candidates[0], destination)
  }
  fs.writeFileSync(marker, `${JSON.stringify({ format: 1, migrated: true })}\n`)
}
module.exports = { migrateCredentials }
