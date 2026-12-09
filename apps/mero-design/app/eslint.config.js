import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": ["error", {
        varsIgnorePattern: "^_",
        argsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
      "no-unused-disable-directives": "off",
    },
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: "off",
    },
  },
  {
    // mero-js's deprecated wrappers (`client.getOrg(...)`, `client.invite(...)`,
    // ...) fail lint: the app calls the generated methods (`client.orgs.get({ org })`,
    // ...). Tests are left out (their fakes may keep the wrapper names).
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // The deprecations this app had before the mero-js migration stay allowed by
      // name; anything newly deprecated (mero-js's wrappers first) fails.
      "@typescript-eslint/no-deprecated": [
        "error",
        {
          allow: [
            { from: "package", package: "fabric", name: ["FabricText", "Line"] },
            { from: "package", package: "react", name: ["FormEvent"] },
            { from: "lib", name: ["platform"] },
          ],
        },
      ],
    },
  },
  {
    // core rc.41's generated client declares every byte helper, `#publicRead`
    // included, though this app has no public stream view.
    files: ["src/generated/**"],
    rules: { "no-unused-private-class-members": "off" },
  },
);
