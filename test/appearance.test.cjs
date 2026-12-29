const assert = require("node:assert/strict")
const test = require("node:test")
const { createGlassController, canvasColor } = require("../electron/glass.cjs")

function fixture(release = "10.0.22621") {
  const materials = []
  const backgrounds = []
  const nativeTheme = { themeSource: "light" }
  const window = {
    setBackgroundMaterial: material => materials.push(material),
    setBackgroundColor: color => backgrounds.push(color),
  }
  return {
    controller: createGlassController(window, nativeTheme, { platform: "win32", release }),
    materials,
    backgrounds,
    nativeTheme,
  }
}
test("older Windows with a material method still uses the in-app fallback", () => {
  const f = fixture("10.0.22000")
  assert.equal(f.controller.update({ glass: true, dark: false }).glass, false)
  assert.equal(f.controller.update({ glass: true, dark: true }).glass, false)
  assert.deepEqual(f.backgrounds, [
    canvasColor(false),
    canvasColor(true),
  ])
  assert.deepEqual(f.materials, [])
})
test("reapplying appearance does not reset the native acrylic material", async () => {
  const f = fixture()
  await f.controller.update({ glass: true, dark: false })
  await f.controller.update({ glass: true, dark: false })
  assert.deepEqual(f.materials, ["acrylic"])
  await f.controller.update({ glass: true, dark: true })
  assert.equal(f.backgrounds.length, 1)
  assert.deepEqual(f.materials, ["acrylic"])
  await f.controller.update({ glass: false, dark: false })
  assert.equal(f.backgrounds.at(-1), "#f5f6f8")
  assert.equal(f.materials.at(-1), "none")
})
test("rapid native changes finish in order and dark mode retains a dark tint", async () => {
  const f = fixture()
  await Promise.all([
    f.controller.update({ glass: true, dark: false }),
    f.controller.update({ glass: true, dark: true }),
    f.controller.update({ glass: false, dark: true }),
  ])
  assert.deepEqual(f.materials, ["acrylic", "none"])
  assert.equal(f.nativeTheme.themeSource, "dark")
  assert.equal(f.backgrounds.at(-1), "#1b1e23")
})

test("following the system retains the native system theme source", async () => {
  const f = fixture()
  await f.controller.update({ glass: false, dark: false, mode: "system" })
  assert.equal(f.nativeTheme.themeSource, "system")
  await f.controller.update({ glass: false, dark: true, mode: "system" })
  assert.equal(f.nativeTheme.themeSource, "system")
  assert.equal(f.backgrounds.at(-1), "#1b1e23")
})
test("native backgrounds match the themed canvas at startup and when glass closes", () => {
  const css = require("node:fs").readFileSync(require.resolve("../public/style.css"), "utf8")
  const colors = [
    ...css.matchAll(/--canvas:\s*(#[0-9a-f]{6})/gi),
  ].map(m => m[1])
  assert.deepEqual(colors, [
    canvasColor(false),
    canvasColor(true),
  ])
})
test("missing or unavailable native material keeps an opaque base for local blur", () => {
  for (const material of [
    undefined,
    () => {
      throw new Error("Unavailable")
    },
  ]) {
    const backgrounds = []
    const window = {
      setBackgroundMaterial: material,
      setBackgroundColor: value => backgrounds.push(value),
    }
    const c = createGlassController(window, {}, { platform: "win32", release: "10.0.22621" })
    assert.equal(c.update({ glass: true, dark: true }).glass, false)
    assert.equal(backgrounds.at(-1), canvasColor(true))
    assert.equal(c.update({ glass: false, dark: false }).glass, false)
    assert.equal(backgrounds.at(-1), canvasColor(false))
  }
})
