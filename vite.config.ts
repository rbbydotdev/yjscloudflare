import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Plain Vite SPA build → dist/. The Cloudflare Worker + Durable Object
// (worker/index.ts) is bundled by wrangler, which also serves dist/ as static
// assets — so `wrangler dev` / `wrangler deploy` run the whole app on one origin.
//
// nodePolyfills: y-webrtc → simple-peer references Node globals (global/Buffer/
// process) that the browser doesn't provide; polyfill them so the WebRTC sync
// mode loads. (Harmless for the Cloudflare/WebSocket mode.)
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    nodePolyfills({ globals: { Buffer: true, global: true, process: true } }),
  ],
  build: { outDir: "dist" },
});
