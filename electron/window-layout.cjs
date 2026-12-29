// Electron screen work areas and BrowserWindow bounds are already expressed in DIP.
const defaultSize = { width: 1464, height: 913 }
const windowMargin = 16
function initialWindowBounds(area, size = defaultSize) {
  const limitW = Math.max(1, area.width - windowMargin * 2)
  const limitH = Math.max(1, area.height - windowMargin * 2)
  const minWidth = Math.min(850, limitW)
  const minHeight = Math.min(620, limitH)
  const savedWidth = Math.round(Number(size?.width))
  const savedHeight = Math.round(Number(size?.height))
  const width = Math.min(
    limitW,
    Math.max(minWidth, savedWidth > 0
      ? savedWidth
      : defaultSize.width),
  )
  const height = Math.min(
    limitH,
    Math.max(minHeight, savedHeight > 0
      ? savedHeight
      : defaultSize.height),
  )
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    minWidth,
    minHeight,
  }
}
function fitWindowBounds(bounds, area) {
  const { width, height, minWidth, minHeight } = initialWindowBounds(area, bounds)
  const padX = Math.floor(Math.min(windowMargin, (area.width - width) / 2))
  const padY = Math.floor(Math.min(windowMargin, (area.height - height) / 2))
  return {
    x: Math.max(area.x + padX, Math.min(bounds.x, area.x + area.width - width - padX)),
    y: Math.max(area.y + padY, Math.min(bounds.y, area.y + area.height - height - padY)),
    width,
    height,
    minWidth,
    minHeight,
  }
}
module.exports = { initialWindowBounds, fitWindowBounds }
