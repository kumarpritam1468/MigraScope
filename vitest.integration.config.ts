import { defineConfig } from "vitest/config";

// Integration tests: need a running Docker daemon (Testcontainers).
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    include: ["{packages,apps,tools}/*/src/**/*.int.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
