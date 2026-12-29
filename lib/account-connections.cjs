const { Connections } = require("./connections.cjs")

// Only the verified Rain Classroom account can activate its encrypted connection set.
class AccountConnections {
  constructor(saved = null, legacyOwnerId = null) {
    this.accounts = new Map()
    this.owner = null
    this.ai = new Connections()
    if (saved?.version === 1 && Array.isArray(saved.accounts)) {
      for (const item of saved.accounts) {
        if (item.accountId)
          this.accounts.set(String(item.accountId), item.config)
      }
      this.legacy = saved.legacy || null
    }
    else {
      this.legacy = saved
        ? {
            ownerId: legacyOwnerId
              ? String(legacyOwnerId)
              : null,
            config: saved,
          }
        : null
    }
  }

  activate(profile) {
    const owner = profile?.id
      ? String(profile.id)
      : null
    if (owner === this.owner)
      return false
    this.owner = owner
    if (owner && this.legacy?.ownerId === owner) {
      if (!this.accounts.has(owner))
        this.accounts.set(owner, this.legacy.config)
      this.legacy = null
    }
    this.ai = new Connections(owner
      ? this.accounts.get(owner)
      : null)
    return true
  }

  current() {
    if (!this.owner)
      throw new Error("请先登录雨课堂账号")
    return this.ai
  }

  // The vault writes synchronously. Do not publish a change until it succeeds.
  commit(change, persist) {
    const previous = this.current()
    const next = new Connections(previous.export(), previous.fetcher)
    const result = change(next)
    const accounts = new Map(this.accounts)
    accounts.set(this.owner, next.export())
    try {
      persist(this.export(accounts))
    }
    catch {
      throw new Error("API 设置保存失败，原配置未更改")
    }
    this.accounts = accounts
    this.ai = next
    return result
  }

  status() {
    return this.ai.status()
  }

  export(accounts = this.accounts) {
    return {
      version: 1,
      accounts: [...accounts].map(([accountId, config]) => ({ accountId, config })),
      ...(this.legacy
        ? { legacy: this.legacy }
        : {}),
    }
  }
}
module.exports = { AccountConnections }
