function bindTrayMenu({ tray, menu, screen }) {
  let open = false
  const closed = () => {
    open = false
  }
  menu.on("menu-will-close", closed)
  tray.on("right-click", () => {
    if (open)
      return
    open = true
    const point = {
      ...screen.getCursorScreenPoint(),
    }
    try {
      tray.popUpContextMenu(menu, point)
    }
    catch (error) {
      open = false
      throw error
    }
  })
  return {
    isOpen: () => open,
  }
}
module.exports = { bindTrayMenu }
