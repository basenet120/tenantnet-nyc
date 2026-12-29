import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // The tests load no CSS. An inline config keeps Vite from loading the app's PostCSS setup.
  css: { postcss: {} },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Rebuilds the test database from the migrations, once per run.
    globalSetup: ["tests/setup/global-setup.ts"],
    // Points the app at that database and empties it before every test.
    setupFiles: ["tests/setup/each-test-file.ts"],
    // A hook that builds a database from the first migration on takes about 10 seconds in CI,
    // which is Vitest's limit, and longer with each migration that is added.
    hookTimeout: 60_000,
    // Every test file uses the same database, so they run one at a time.
    fileParallelism: false,
    // Console output is shown for failing tests only.
    silent: "passed-only",
    // Mocks and stubbed environment variables never carry over from one test to the next.
    mockReset: true,
    unstubEnvs: true,
    // Tests never reach a real service, whatever the developer's shell has set.
    // A test that needs one of these stubs it and mocks the client.
    env: {
      ANTHROPIC_API_KEY: "",
      RESEND_API_KEY: "",
      BLOB_READ_WRITE_TOKEN: "",
      VAULT_READ_WRITE_TOKEN: "",
    },
  },
});
