import { defineConfig } from "tsdown"

// The current runtime resolves preloads, workers and modules relative to
// their own files. Keep that layout until the TypeScript migration lands.
const outDir = "dist/desktop"

export default defineConfig({
  entry: [
    "server.cjs",
    "electron/*.cjs",
    "lib/*.cjs",
    "scripts/dev-restart.cjs",
    "scripts/prepare-vault.cjs",
  ],
  root: ".",
  outDir,
  format: "cjs",
  fixedExtension: true,
  platform: "node",
  target: "node22",
  dts: false,
  report: false,
  // Vite owns public/. The two commands may run in either order.
  clean: ["lib", "electron", "native", "scripts"].map(dir => `${outDir}/${dir}`),
  deps: {
    neverBundle: [
      "electron",
      "original-fs",
      "pe-library",
      "resedit",
      /^\.\.?\//,
    ],
  },
  inputOptions: { makeAbsoluteExternalsRelative: false },
  copy: [
    "package.json",
    "package-lock.json",
    "LICENSE",
    { from: "electron/app.ico", to: `${outDir}/electron` },
    { from: "native/Vault.cs", to: `${outDir}/native` },
    {
      // These two browser scripts are served directly by server.cjs.
      from: ["node_modules/katex/dist/katex.min.js", "node_modules/dompurify/dist/purify.min.js"],
      to: `${outDir}/node_modules`,
      flatten: false,
    },
  ],
})
