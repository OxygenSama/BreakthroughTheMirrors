import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const service = "http://127.0.0.1:18964"

export default defineConfig({
  // Classic scripts are also required by the local Node service. Preserve
  // their names, load order, and the routes served by server.cjs.
  root: "public",
  publicDir: ".",
  base: "/",
  plugins: [
    react(),
  ],
  build: {
    outDir: "../dist/desktop/public",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: service, ws: true },
      "/katex.min.js": service,
      "/purify.min.js": service,
      "/license.txt": service,
    },
  },
})
