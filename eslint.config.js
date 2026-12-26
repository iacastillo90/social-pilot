import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const root = import.meta.dirname;

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  // Reglas con tipos: una promesa olvidada o mal usada es la causa típica de errores que nadie ve.
  {
    files: ["packages/*/src/**/*.ts", "packages/*/tests/**/*.ts", "scripts/**/*.ts", "sim/**/*.ts"],
    languageOptions: {
      parserOptions: { project: ["./tsconfig.typecheck.json"], tsconfigRootDir: root },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
    },
  },
  {
    files: ["apps/dashboard/src/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { project: ["./apps/dashboard/tsconfig.json"], tsconfigRootDir: root },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      // Las dos reglas clásicas. Las demás de la v7 son para el React Compiler, que el dashboard no usa.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "@typescript-eslint/await-thenable": "error",
    },
  },
);
