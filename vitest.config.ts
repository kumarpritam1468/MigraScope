import { defineConfig } from "vitest/config";

// Unit tests: fast, no Docker.
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    include: ["{packages,apps,tools}/*/src/**/*.test.ts"],
    exclude: ["**/*.int.test.ts", "**/node_modules/**", "**/dist/**"],
  },
});
