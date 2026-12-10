import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/", "**/dist/", "**/release/", "**/coverage/", "apps/desktop/vendor/", "benchmarks/*/results/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    // The end-to-end harness (tools/e2e) is plain CommonJS run by Node and Playwright.
    files: ["tools/e2e/**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
