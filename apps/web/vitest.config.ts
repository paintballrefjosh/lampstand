import { defineConfig } from "vitest/config";

// Next's tsconfig says `jsx: "preserve"` (Next compiles JSX itself). Vite 8 honors that, so a test that imports a .tsx file
// would see raw JSX; compile it here with the automatic runtime instead.
export default defineConfig({
  oxc: {
    jsx: { runtime: "automatic" },
  },
});
