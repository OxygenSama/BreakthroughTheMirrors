const fs = require("node:fs")
const path = require("node:path")

const names = ["model-config.enc", "rain-session.enc"]

function profile(root) {
  const files = []
  let modified = -Infinity
  for (const name of names) {
    const file = path.join(root, name)
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (stat?.isFile()) {
      files.push({ file, name })
      modified = Math.max(modified, stat.mtimeMs)
    }
  }
  return { files, modified }
}

function migrateCredentials(directory, sources = []) {
  fs.mkdirSync(directory, { recursive: true })
  const marker = path.join(directory, "credentials-migrated.json")
  const occupied = names.some(name => fs.existsSync(path.join(directory, name)))
  const marked = fs.existsSync(marker)
  if (marked) {
    let saved
    try {
      saved = JSON.parse(fs.readFileSync(marker, "utf8"))
    }
    catch {}
    // Older imports selected files independently. A partial import must not
    // borrow a missing session from another directory on the next launch.
    if (saved?.format !== 2 || saved.migrated !== false) {
      const trustedOwner = saved?.format === 2 && saved.migrated === true
        && saved.trustedOwner === true && profile(directory).files.length === names.length
      return { trustedOwner }
    }
  }
  let selected = profile(directory)
  if (!occupied) {
    for (const root of new Set(sources)) {
      const candidate = profile(root)
      if (candidate.modified > selected.modified)
        selected = candidate
    }
    if (selected.files.length && !marked) {
      const pending = { format: 2, migrated: false }
      fs.writeFileSync(marker, `${JSON.stringify(pending)}\n`, { flag: "wx" })
    }
    for (const { file, name } of selected.files)
      fs.copyFileSync(file, path.join(directory, name), fs.constants.COPYFILE_EXCL)
  }
  // A pending marker with any destination file left behind freezes that
  // partial import, even if another process has since supplied the other file.
  const trustedOwner = !(marked && occupied) && selected.files.length === names.length
  const saved = { format: 2, migrated: true, trustedOwner }
  fs.writeFileSync(marker, `${JSON.stringify(saved)}\n`)
  return { trustedOwner }
}
module.exports = { migrateCredentials }
