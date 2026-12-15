import { configDefaults, defineConfig } from "vitest/config";

// `tsc` compiles the tests into dist/ as CommonJS; run them from src/ only (Vitest refuses `require("vitest")`).
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"],
  },
});
