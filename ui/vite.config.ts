import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// During development the engine API runs on :8080; Vite proxies /api to it.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:8080" } },
});
