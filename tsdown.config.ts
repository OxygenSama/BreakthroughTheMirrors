import { defineConfig } from "tsdown"

const shared = {
  platform: "node",
  target: "node22",
  dts: false,
  clean: true,
  sourcemap: true,
  deps: {
    neverBundle: ["electron"],
  },
} as const

export default defineConfig([
  {
    ...shared,
    name: "main",
    entry: ["src/main/index.ts"],
    outDir: "dist/main",
    format: ["esm"],
    fixedExtension: true,
  },
  {
    ...shared,
    name: "preload",
    entry: ["src/preload/index.ts"],
    outDir: "dist/preload",
    format: ["cjs"],
    fixedExtension: true,
  },
])
