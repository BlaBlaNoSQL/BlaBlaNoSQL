import js from "@eslint/js";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";

export default defineConfig([
    globalIgnores(["dist"]),
    {
        files: ["**/*.{js,jsx}"],
        extends: [
            js.configs.recommended,
            reactHooks.configs.flat.recommended,
            reactRefresh.configs.vite,
            // Accessibility rules: docs/front/accessibilite.md, §10
            jsxA11y.flatConfigs.recommended,
        ],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: globals.browser,
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
        rules: {
            // Components are only referenced from JSX, which this rule does not see
            "no-unused-vars": ["error", { varsIgnorePattern: "^[A-Z_]" }],
            "no-console": ["error", { allow: ["info", "warn", "error"] }],
        },
    },
    {
        files: ["*.config.js"],
        languageOptions: { globals: globals.node },
    },
]);
