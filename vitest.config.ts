import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@linkedin-assistant/core": `${root}packages/core/src/index.ts`,
      "@linkedin-assistant/adapters": `${root}packages/adapters/src/index.ts`,
    },
  },
  test: {
    environment: "node",
    include: ["packages/**/tests/**/*.test.ts"],
  },
});
