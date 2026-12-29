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
      "@social-pilot/voice-server": `${root}packages/voice-server/src/index.ts`,
      "@social-pilot/voice-backend": `${root}packages/voice-backend/src/index.ts`,
    },
  },
  test: {
    environment: "node",
    testTimeout: 20000,
    include: ["packages/**/tests/**/*.test.ts", "apps/**/tests/**/*.test.{ts,tsx}", "scripts/**/*.test.ts", "sim/tests/**/*.test.ts"],
    // `corepack pnpm test:coverage` (y la CI) mide la lógica: el backend y los módulos .ts del dashboard.
    // Los puntos de entrada solo arman dependencias. Los componentes .tsx tienen pruebas con happy-dom
    // (archivos .test.tsx), pero no entran al piso: se cubren de a poco, por flujo crítico.
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts", "apps/dashboard/src/**/*.ts"],
      exclude: ["**/main.ts", "**/http-main.ts", "**/files-main.ts", "**/whatsapp-main.ts", "**/seed-demo.ts", "**/*.d.ts", "**/*.tsx"],
      reporter: ["text-summary", "json-summary"],
      // Piso que la CI exige; súbelo cuando la cobertura suba, nunca lo bajes.
      thresholds: { lines: 85, statements: 82, functions: 80, branches: 72 },
    },
  },
});
