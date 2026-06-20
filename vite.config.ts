import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Plain Vite SPA build → dist/. The Cloudflare Worker + Durable Object
// (worker/index.ts) is bundled by wrangler, which also serves dist/ as static
// assets — so `wrangler dev` / `wrangler deploy` run the whole app on one origin.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist" },
});
