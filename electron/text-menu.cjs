const { Menu } = require("electron")

function attachTextMenu(contents, window) {
  contents.on("context-menu", (_event, info) => {
    if (!info.isEditable)
      return
    const flags = info.editFlags
    const items = [
      { label: "剪切", role: "cut", enabled: flags.canCut },
      { label: "复制", role: "copy", enabled: flags.canCopy },
      { label: "粘贴", role: "paste", enabled: flags.canPaste },
      { label: "删除", role: "delete", enabled: flags.canDelete },
      { type: "separator" },
      { label: "全选", role: "selectAll", enabled: flags.canSelectAll },
    ]
    Menu.buildFromTemplate(items).popup({ window, frame: info.frame })
  })
}
module.exports = { attachTextMenu }
