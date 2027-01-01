import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  test: { include: ["tests/*.test.ts"], globalSetup: ["tests/setup.ts"], fileParallelism: false, testTimeout: 20_000, hookTimeout: 30_000 },
});
