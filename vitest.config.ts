import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@social-pilot/core": `${root}packages/core/src/index.ts`,
      "@social-pilot/adapters": `${root}packages/adapters/src/index.ts`,
      "@social-pilot/mcp-server": `${root}packages/mcp-server/src/index.ts`,
      "@social-pilot/assistant": `${root}packages/assistant/src/index.ts`,
      "@social-pilot/api": `${root}packages/api/src/index.ts`,
    },
  },
  test: {
    environment: "node",
    testTimeout: 20000,
    include: ["packages/**/tests/**/*.test.ts", "apps/**/tests/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
