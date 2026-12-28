import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const service = "http://127.0.0.1:18964"

export default defineConfig({
  root: "src/renderer",
  base: "/",
  plugins: [
    react(),
  ],
  build: {
    outDir: "../../dist/renderer",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: service, ws: true },
    },
  },
})
