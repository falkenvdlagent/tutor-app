import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // PGlite is a single-threaded WASM database; one worker per file keeps
    // each test file's in-memory database isolated without racing.
    pool: "forks",
  },
});
