import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests share one devnet and its faucet: run files one at a time.
    fileParallelism: false,
  },
});
