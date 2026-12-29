// Keep the native window and the CSS canvas in sync during startup and material changes.
const canvasColor = dark => (dark ? "#1b1e23" : "#f5f6f8")
function createGlassController(
  window,
  nativeTheme,
  { platform = process.platform, release = require("node:os").release() } = {},
) {
  // Older Windows builds can expose the Electron method without drawing a backdrop.
  const supported
    = platform === "win32"
      && Number(release.split(".")[2]) >= 22621
      && typeof window.setBackgroundMaterial === "function"
  let previous = null
  return {
    update(value) {
      const glass = supported && !!value?.glass
      const dark = !!value?.dark
      const theme = value?.mode === "system"
        ? "system"
        : dark ? "dark" : "light"
      if (nativeTheme.themeSource !== theme)
        nativeTheme.themeSource = theme
      if (previous?.glass !== glass) {
        try {
          window.setBackgroundColor(glass
            ? "#00000000"
            : canvasColor(dark))
          if (supported)
            window.setBackgroundMaterial(glass ? "acrylic" : "none")
        }
        catch {
          // On systems without native material keep a solid base and blur the app locally.
          window.setBackgroundColor(canvasColor(dark))
          previous = { glass: false, dark }
          return { glass: false }
        }
      }
      else if (!glass && previous.dark !== dark) {
        window.setBackgroundColor(canvasColor(dark))
      }
      previous = { glass, dark }
      return { glass }
    },
  }
}
module.exports = { canvasColor, createGlassController }
