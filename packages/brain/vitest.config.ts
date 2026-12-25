import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    typecheck: { enabled: true, include: ["src/**/*.test.ts"] },
    // Tests must never reach the developer's real Keychain.
    env: { CORTEX_SECRET_BACKEND: "file" },
  },
});
