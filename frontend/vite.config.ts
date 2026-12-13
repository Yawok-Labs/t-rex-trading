import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { defineConfig } from "vitest/config";

// Koios preprod sends no Access-Control-Allow-Origin, so the browser reaches it through this
// server. A static host needs the same rewrite: /koios/* -> https://preprod.koios.rest/*
const koiosProxy = {
  "/koios": {
    target: "https://preprod.koios.rest",
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/koios/, ""),
  },
};

export default defineConfig({
  // MeshJS and its Cardano libraries expect Node's Buffer and crypto in the browser.
  plugins: [react(), nodePolyfills({ globals: { Buffer: true, global: true, process: true } })],
  // The off-chain library is linked from ../off-chain: use this directory's Mesh and polyfills
  // for it too.
  resolve: { dedupe: ["@meshsdk/core", "vite-plugin-node-polyfills"] },
  optimizeDeps: { include: ["@meshsdk/core", "t-rex-repo-off-chain"] },
  // The linked library and its deployment record live outside this directory.
  server: { fs: { allow: [".."] }, proxy: koiosProxy },
  preview: { proxy: koiosProxy },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
  test: { environment: "node" },
});
