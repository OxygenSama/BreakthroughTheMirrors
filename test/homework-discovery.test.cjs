const assert = require("node:assert/strict")
const test = require("node:test")
const { createHomeworkDiscovery } = require("../lib/homework-discovery.cjs")
const { createHomeworkRunner } = require("../lib/homework-runner.cjs")
const { resolveHomeworkPolicy } = require("../public/ai-policy.js")

function setup(initial = []) {
  let clock = 1000000
  let saved
  const prefs = {
    7: {
      42: { autoStart: "off", generate: "on", submit: "off" },
    },
  }
  const options = {
    initial,
    now: () => clock,
    resolvePolicy: (owner, course) =>
      resolveHomeworkPolicy({ courseAIPolicies: prefs }, owner, course),
    persist: value => (saved = structuredClone(value)),
  }
  const discovery = createHomeworkDiscovery(options)
  return {
    discovery,
    prefs,
    options,
    get saved() {
      return saved
    },
    advance: ms => (clock += ms),
  }
}
const old = { id: "42:old", courseId: "42", type: 6 }
const fresh = { ...old, id: "42:new" }
test("login records locked and unlocked backlog and opening an existing paper does not enqueue it", () => {
  const f = setup()
  f.prefs[7][42].autoStart = "on"
  const locked = {
    ...fresh,
    locked: true,
    canOpen: false,
    publishedAt: f.options.now() + 1000,
  }
  assert.deepEqual(f.discovery.observe("7", [old, locked]), [old.id, locked.id])
  assert.deepEqual(f.discovery.candidates("7", [old, locked]), [])
  f.advance(2000)
  const opened = { ...locked, locked: false, canOpen: true }
  assert.deepEqual(f.discovery.observe("7", [old, opened]), [old.id, opened.id])
  assert.deepEqual(f.discovery.candidates("7", [old, opened]), [])
})
test("turning automation on does not backfill a previously discovered task", () => {
  const f = setup()
  f.discovery.observe("7", [old])
  f.prefs[7][42].autoStart = "on"
  f.discovery.update("7")
  f.discovery.observe("7", [old])
  assert.equal(f.discovery.candidates("7", [old]).length, 0)
  f.discovery.observe("7", [old, fresh])
  assert.equal(f.discovery.candidates("7", [old, fresh])[0].item.id, fresh.id)
})
test("queued discoveries use the latest policy until the runner starts them", () => {
  const f = setup()
  const model = "00000000-0000-0000-0000-000000000042"
  f.prefs[7][42] = {
    autoStart: "2",
    generate: "on",
    submit: "off",
    targetRate: 100,
  }
  f.discovery.observe("7", [])
  f.discovery.observe("7", [old])
  f.prefs[7][42] = {
    autoStart: "20",
    generate: model,
    submit: "2min",
    targetRate: 95,
  }
  f.advance(120000)
  assert.deepEqual(f.discovery.candidates("7", [old]), [])
  f.discovery.observe("7", [old, fresh])
  f.advance(18 * 60000)
  const [candidate] = f.discovery.candidates("7", [old, fresh])
  assert.equal(candidate.item.id, old.id)
  assert.equal(candidate.record.policy.generate, true)
  assert.equal(candidate.record.policy.modelId, model)
  assert.equal(candidate.record.policy.targetRate, 95)
  assert.equal(candidate.record.policy.submitDelayMs, 120000)
  f.discovery.consume("7", old.id)
  assert.deepEqual(f.discovery.candidates("7", [old, fresh]), [])
  f.advance(120000)
  assert.equal(f.discovery.candidates("7", [old, fresh])[0].item.id, fresh.id)
})
test("relogin and restart never restore pending starts and discovery stays account-scoped", () => {
  const f = setup()
  const legacy = { ...old, id: "42:legacy-pending" }
  f.prefs[7][42].autoStart = "on"
  f.discovery.begin("7")
  f.discovery.observe("7", [old])
  f.discovery.observe("7", [old, fresh])
  assert.deepEqual(
    f.discovery.candidates("7", [old, fresh]).map(x => x.item.id),
    [fresh.id],
  )
  f.discovery.begin()
  f.discovery.begin("7")
  assert.deepEqual(f.discovery.observe("7", [old, fresh]), [old.id, fresh.id])
  assert.deepEqual(f.discovery.candidates("7", [old, fresh]), [])
  f.discovery.close()
  assert.deepEqual(f.saved, [
    {
      owner: "7",
      known: [old.id, fresh.id],
    },
  ])

  const restored = createHomeworkDiscovery({
    ...f.options,
    initial: f.saved.map(row => ({
      ...row,
      pending: [
        { id: legacy.id },
      ],
    })),
  })
  restored.observe("7", [])
  assert.deepEqual(restored.observe("7", [old, fresh, legacy]), [old.id, fresh.id, legacy.id])
  assert.deepEqual(restored.candidates("7", [old, fresh, legacy]), [])

  f.prefs[8] = {
    42: { autoStart: "on", generate: "on", submit: "off" },
  }
  restored.begin("8")
  assert.deepEqual(restored.observe("8", [old]), [old.id])
  assert.deepEqual(restored.observe("8", [old, fresh]), [old.id])
  assert.deepEqual(
    restored.candidates("8", [old, fresh]).map(x => x.item.id),
    [fresh.id],
  )
})
test("turning off a course drops delayed starts and re-enabling affects only newly discovered tasks", () => {
  const f = setup()
  f.prefs[7][42].autoStart = "2"
  f.discovery.observe("7", [])
  f.discovery.observe("7", [old])
  assert.equal(f.discovery.hasPending("7"), true)

  f.prefs[7][42].autoStart = "off"
  assert.deepEqual(f.discovery.candidates("7", [old]), [])
  assert.equal(f.discovery.hasPending("7"), false)
  f.prefs[7][42].autoStart = "on"
  f.advance(120000)
  f.discovery.observe("7", [old, fresh])
  assert.deepEqual(
    f.discovery.candidates("7", [old, fresh]).map(x => x.item.id),
    [fresh.id],
  )
})
test("a delayed item is dropped when a fuller scan shows it was published before login", () => {
  const f = setup()
  const loginAt = f.options.now()
  f.prefs[7][42].autoStart = "2"
  f.discovery.begin("7")
  f.discovery.observe("7", [])
  f.advance(1000)
  assert.deepEqual(f.discovery.observe("7", [old]), [])
  assert.equal(f.discovery.hasPending("7"), true)

  const revised = { ...old, publishedAt: loginAt - 1 }
  assert.deepEqual(f.discovery.observe("7", [revised]), [old.id])
  assert.equal(f.discovery.existing("7", revised), true)
  f.advance(120000)
  assert.deepEqual(f.discovery.candidates("7", [revised]), [])
  const newRelease = { ...fresh, publishedAt: loginAt + 1000 }
  f.prefs[7][42].autoStart = "on"
  assert.deepEqual(f.discovery.observe("7", [revised, newRelease]), [old.id])
  assert.deepEqual(
    f.discovery.candidates("7", [revised, newRelease]).map(x => x.item.id),
    [fresh.id],
  )
})
test("settings changes do not trigger a network rescan or start old homework", async (t) => {
  let clock = 1000000
  let reads = 0
  const started = []
  const items = [old]
  const prefs = {
    homeworkCoursePolicies: {
      7: {
        42: { autoStart: "off", generate: "on", submit: "off" },
      },
    },
  }
  const platform = {
    profile: { id: "7" },
    epoch: 0,
  }
  const runner = createHomeworkRunner({
    getPlatform: () => platform,
    getSettings: () => prefs,
    now: () => clock,
    homework: {
      scan: async () => {
        reads++
        return {
          items: [...items],
        }
      },
    },
    getAI: () => ({ config: {} }),
    makeExercise: (_p, item) => ({
      cover: async () => ({
        result: { status: 0 },
      }),
      async start() {
        this.beforeStart()
        started.push(item.id)
        return { started: true, localOnly: true }
      },
      timing: async () => ({}),
    }),
  })
  t.after(() => runner.close())
  runner.observe({
    items: [...items],
  })
  await runner.pump()
  assert.equal(reads, 0)
  prefs.homeworkCoursePolicies[7][42].autoStart = "on"
  await runner.pump()
  assert.equal(reads, 0)
  assert.equal(started.length, 0)
  clock += 60000
  await runner.pump()
  assert.equal(reads, 1)
  assert.equal(started.length, 0)
  items.push(fresh)
  clock += 60000
  await runner.pump()
  assert.deepEqual(started, [fresh.id])
})
