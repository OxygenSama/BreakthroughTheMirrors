const { randomUUID } = require("node:crypto")
const { AI } = require("./ai.cjs")

class Connections extends AI {
  constructor(saved = null, fetcher = fetch) {
    super(fetcher)
    this.items = new Map()
    this.activeId = null
    if (saved?.connections) {
      for (const [index, c] of saved.connections.entries()) {
        this.items.set(c.id, {
          ...c,
          addedOrder: Number.isSafeInteger(c.addedOrder)
            ? c.addedOrder
            : index,
          groupId: saved.version === 2
            ? c.groupId || c.id
            : c.id,
          apiType: "chat",
        })
      }
      if (this.items.size) {
        this.select(
          this.items.has(saved.activeId)
            ? saved.activeId
            : this.items.keys().next().value,
        )
      }
    }
    else if (saved?.url) {
      this.save({ ...saved, name: "原有连接" })
    }
  }

  group(id) {
    const groupId = this.items.get(id)?.groupId || id
    return [
      ...this.items.values(),
    ].filter(c => c.groupId === groupId)
  }

  prepare(input, previous) {
    const template = input.templateId
      ? this.items.get(input.templateId)
      : null
    if ((input.id && !previous) || (input.templateId && !template))
      throw new Error("连接不存在")
    const models = [
      ...new Set(
        (Array.isArray(input.models)
          ? input.models
          : [input.model]).map(value =>
          String(value || "").trim(),
        ),
      ),
    ]
    if (
      !models.length
      || models.length > 24
      || models.some(model => !model || model.length > 150 || /[\s,，;；]/.test(model))
    ) {
      throw new Error("每个标签填写一个模型名称，最多 24 个模型")
    }
    const check = new AI(this.fetcher)
    check.configure({ ...input, model: models[0] }, previous || template)
    const name
      = String(input.name || "")
        .trim()
        .slice(0, 80)
        || previous?.name
        || models[0]
    return models.map(model => ({ ...check.config, model, name }))
  }

  save(input) {
    const previous = input.id
      ? this.group(input.id)
      : []
    const configs = this.prepare(input, previous[0])
    const groupId = previous[0]?.groupId || randomUUID()
    let lastOrder = Math.max(-1, ...[
      ...this.items.values(),
    ].map(c => c.addedOrder))
    const items = configs.map((config, index) => {
      const match
        = previous.find(c => c.model === config.model)
          || (!Array.isArray(input.models) && index === 0
            ? previous[0]
            : null)
      return {
        ...config,
        id: match?.id || (previous.length || index
          ? randomUUID()
          : groupId),
        groupId,
        addedOrder: match?.addedOrder ?? ++lastOrder,
      }
    })
    // Preserve model IDs for existing course and chat preferences.
    const rebuilt = new Map()
    let inserted = false
    for (const [id, item] of this.items) {
      if (item.groupId !== groupId) {
        rebuilt.set(id, item)
      }
      else if (!inserted) {
        for (const next of items) rebuilt.set(next.id, next)
        inserted = true
      }
    }
    if (!inserted) {
      for (const item of items) rebuilt.set(item.id, item)
    }
    this.items = rebuilt
    return this.select(items.find(item => item.id === this.activeId)?.id || items[0].id)
  }

  remove(id) {
    const previous = this.group(id)
    if (!previous.length)
      throw new Error("连接不存在")
    for (const item of previous) this.items.delete(item.id)
    if (!this.items.has(this.activeId)) {
      const next = this.items.values().next().value
      this.activeId = next?.id || null
      this.config = next || null
    }
    return this.status()
  }

  forModel(id) {
    if (!id)
      return this
    const item = this.items.get(id)
    if (!item)
      return null
    const ai = new AI(this.fetcher)
    ai.configure(item)
    return ai
  }

  select(id) {
    const item = this.items.get(id) || this.group(id)[0]
    if (!item)
      throw new Error("连接不存在")
    this.activeId = item.id
    this.config = item
    return this.status()
  }

  status() {
    const connections = [
      ...this.items.values(),
    ].map(({ key, ...c }) => ({ ...c, hasKey: !!key }))
    const groups = new Map()
    for (const c of connections) {
      if (!groups.has(c.groupId)) {
        groups.set(c.groupId, {
          id: c.groupId,
          name: c.name,
          url: c.url,
          models: [],
          hasKey: c.hasKey,
        })
      }
      groups.get(c.groupId).models.push(c.model)
    }
    return {
      ...super.status(),
      activeId: this.activeId,
      activeGroupId: this.config?.groupId || null,
      groups: [
        ...groups.values(),
      ],
      // Tag order belongs to the editor. All model pickers use creation order.
      connections: connections.sort((a, b) => a.addedOrder - b.addedOrder),
    }
  }

  async testConnection(input, { signal } = {}) {
    // Only an explicit request without edits may use the active profile.
    const configs = input
      ? this.prepare(input, this.group(input.id)[0])
      : this.group(this.activeId)
    if (!configs.length)
      throw new Error("请先配置模型")
    const models = []
    for (let offset = 0; offset < configs.length; offset += 4) {
      signal?.throwIfAborted()
      const batch = await Promise.all(
        configs.slice(offset, offset + 4).map(async (config) => {
          const ai = new AI(this.fetcher)
          try {
            ai.configure(config)
            await ai.test({ timeoutMs: 15000, signal })
            return { model: config.model, connected: true }
          }
          catch (error) {
            return { model: config.model, connected: false, error: error.message }
          }
        }),
      )
      signal?.throwIfAborted()
      models.push(...batch)
    }
    return {
      connected: models.every(model => model.connected),
      models,
    }
  }

  export() {
    return {
      version: 2,
      activeId: this.activeId,
      connections: [
        ...this.items.values(),
      ],
    }
  }
}
module.exports = { Connections }
