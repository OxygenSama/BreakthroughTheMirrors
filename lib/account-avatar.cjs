const { resolveAvatar } = require("./chat-images.cjs")

function createAccountAvatar({
  load = () => null,
  save = () => {},
  download = resolveAvatar,
  prepare = data => data,
} = {}) {
  const images = new Map()
  const pending = new Map()

  function cached(owner) {
    if (!images.has(owner)) {
      let image = null
      try {
        image = load(owner)
      }
      catch {}
      images.set(owner, typeof image === "string"
        ? image
        : null)
    }
    return images.get(owner)
  }

  async function refresh(profile, isCurrent) {
    const { id, avatar } = profile
    if (!avatar)
      return cached(id)
    const key = JSON.stringify([id, avatar])
    let request = pending.get(key)
    if (!request) {
      request = download(avatar)
        .then(prepare)
        .catch(() => null)
        .finally(() => pending.delete(key))
      pending.set(key, request)
    }
    const image = await request
    if (!isCurrent())
      return null
    const previous = cached(id)
    if (!image || image === previous)
      return previous
    images.set(id, image)
    try {
      save(id, image)
    }
    catch {}
    return image
  }

  return { cached, refresh }
}

module.exports = { createAccountAvatar }
