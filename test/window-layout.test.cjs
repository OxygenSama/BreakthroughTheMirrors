const assert = require("node:assert/strict")
const test = require("node:test")
const { initialWindowBounds, fitWindowBounds } = require("../electron/window-layout.cjs")

test("the default size matches the current 1464 by 913 window and is centered in the active work area", () => {
  const bounds = initialWindowBounds({
    x: 1920,
    y: 0,
    width: 1920,
    height: 1040,
  })
  assert.equal(bounds.width, 1464)
  assert.equal(bounds.height, 913)
  assert.equal(bounds.x, 2148)
  assert.equal(bounds.y, 64)
})
test("smaller high-DPI work areas fit within the usable display without scaling DIP twice", () => {
  for (const area of [
    { x: 0, y: 0, width: 1280, height: 680 },
    {
      x: -960,
      y: 0,
      width: 960,
      height: 500,
    },
  ]) {
    const bounds = initialWindowBounds(area)
    assert(bounds.x >= area.x)
    assert(bounds.y >= area.y)
    assert(bounds.x + bounds.width <= area.x + area.width)
    assert(bounds.y + bounds.height <= area.y + area.height)
    assert(bounds.minWidth <= bounds.width)
    assert(bounds.minHeight <= bounds.height)
  }
})
test("resolution changes keep a larger manually sized window when it still fits and recover offscreen bounds", () => {
  const area = {
    x: 0,
    y: 0,
    width: 2560,
    height: 1400,
  }
  assert.equal(
    fitWindowBounds(
      {
        x: 100,
        y: 100,
        width: 1900,
        height: 1100,
      },
      area,
    ).width,
    1900,
  )
  const fit = fitWindowBounds(
    {
      x: 2200,
      y: 1200,
      width: 1380,
      height: 880,
    },
    { x: 0, y: 0, width: 1280, height: 720 },
  )
  assert(fit.x + fit.width <= 1280)
  assert(fit.y + fit.height <= 720)
})
test("reopening a size saved on a smaller work area centers the minimum usable size on a larger display", () => {
  const area = {
    x: -1920,
    y: 0,
    width: 1920,
    height: 1040,
  }
  assert.deepEqual(initialWindowBounds(area, { width: 700, height: 468 }), {
    x: -1385,
    y: 210,
    width: 850,
    height: 620,
    minWidth: 850,
    minHeight: 620,
  })
})
