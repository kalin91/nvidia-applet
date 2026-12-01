import js from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";

export default defineConfig([
  // Flat config does not read .gitignore: keep local environments and generated files out of `eslint .`
  { ignores: [".venv/", "node_modules/", "htmlcov/", "out/", "workspace_temp/"] },
  { files: ["**/*.{js,mjs,cjs}"], plugins: { js }, extends: ["js/recommended"], languageOptions: { globals: globals.browser } },
  { files: ["**/*.js"], languageOptions: { sourceType: "commonjs" } },
  // VS Code extension for the JS suite: CommonJS on Node
  { files: ["tools/vscode-cjs-tests/**/*.js"], languageOptions: { sourceType: "commonjs", globals: globals.node } },
  // JS test suite: ES modules run by cjs (Cinnamon's GJS), see tests/js/run.js
  {
    files: ["tests/js/**/*.js"],
    languageOptions: {
      sourceType: "module",
      globals: { imports: "readonly", print: "readonly", printerr: "readonly", ARGV: "readonly", TextDecoder: "readonly" },
    },
  },
]);
