// The rules here find mistakes, not style: a promise nobody waits for, a React hook that reads a stale value, an `any`, a
// leftover import. `pnpm lint`, also run by CI. A finding is fixed, or silenced on its line with the reason.
import next from "eslint-config-next";
import ts from "typescript-eslint";

// Only the plugins of Next's config: its rule sets include React Compiler checks, which this app does not use.
const { react: _react, import: _import, ...plugins } = next[0].plugins;

export default ts.config({
  files: ["{apps,packages,services}/*/src/**/*.{ts,tsx}"],
  ignores: ["**/*.d.ts"],
  plugins: { ...plugins, "@typescript-eslint": ts.plugin },
  languageOptions: { parser: ts.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  linterOptions: { reportUnusedDisableDirectives: "off" },
  rules: {
    "@typescript-eslint/no-floating-promises": "error",
    "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
    "@typescript-eslint/await-thenable": "error",
    "@typescript-eslint/no-for-in-array": "error",
    "@typescript-eslint/no-explicit-any": "error",
    "@typescript-eslint/no-unused-vars": [
      "error",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true },
    ],
    "react-hooks/rules-of-hooks": "error",
    "react-hooks/exhaustive-deps": "error",
    "@next/next/no-img-element": "error",
    "no-async-promise-executor": "error",
    "no-cond-assign": "error",
    "no-constant-binary-expression": "error",
    "no-debugger": "error",
    "no-dupe-else-if": "error",
    "no-fallthrough": "error",
    "no-loss-of-precision": "error",
    "no-self-compare": "error",
    "no-sparse-arrays": "error",
    "no-unreachable-loop": "error",
    "no-unsafe-finally": "error",
    "use-isnan": "error",
  },
});
