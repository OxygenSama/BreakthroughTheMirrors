const { Connections } = require("./connections.cjs")

// Validate both the original single-connection format and the account archive
// before choosing an account. A malformed record must not crash later at login.
function validArchive(saved) {
  const validId = id => typeof id === "string" && !!id && id === id.trim()
  function validGroup(group) {
    if (!group || typeof group !== "object" || Array.isArray(group))
      return false
    if (group.connections !== undefined) {
      if (!Array.isArray(group.connections)
        || group.connections.some(item => !validId(item?.id) || typeof item.model !== "string" || typeof item.url !== "string")) {
        return false
      }
    }
    else if (!group.url) {
      return false
    }
    try {
      const bank = new Connections(group)
      return bank.items.size === (group.connections?.length ?? 1)
    }
    catch {
      return false
    }
  }
  if (saved?.accounts === undefined)
    return validGroup(saved)
  if (saved.version !== 1 || !Array.isArray(saved.accounts))
    return false
  const owners = new Set()
  for (const item of saved.accounts) {
    if (!validId(item?.accountId) || owners.has(item.accountId) || !validGroup(item.config))
      return false
    owners.add(item.accountId)
  }
  const legacy = saved.legacy
  return legacy == null || ((legacy.ownerId == null || validId(legacy.ownerId)) && validGroup(legacy.config))
}

// Only the verified Rain Classroom account can activate its encrypted connection set.
class AccountConnections {
  constructor(saved = null, legacyOwnerId = null) {
    this.accounts = new Map()
    this.owner = null
    this.ai = new Connections()
    this.pendingMigration = false
    if (saved?.version === 1 && Array.isArray(saved.accounts)) {
      for (const item of saved.accounts) {
        if (item.accountId)
          this.accounts.set(String(item.accountId), item.config)
      }
      this.legacy = saved.legacy || null
    }
    else {
      // The last saved session is usable as an ownership hint only once.
      // Record even an unknown owner before a different session replaces it.
      this.pendingMigration = !!saved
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
    const migrate = owner && this.legacy?.ownerId === owner
    const saved = owner && (this.accounts.get(owner) || (migrate && this.legacy.config))
    const ai = new Connections(saved)
    if (migrate || (saved?.url && !saved.connections)) {
      // Single-endpoint profiles have no model ID until first loaded. Persist
      // that ID so course policies and conversations still point to it later.
      this.accounts.set(owner, ai.export())
      if (migrate)
        this.legacy = null
      this.pendingMigration = true
    }
    this.owner = owner
    this.ai = ai
    return true
  }

  persistMigration(persist) {
    if (!this.pendingMigration)
      return
    persist(this.export())
    this.pendingMigration = false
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
    this.pendingMigration = false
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
module.exports = { AccountConnections, validArchive }
