// mero-sheets had no lint config at all, so nothing was checking for an unused
// import, a `let` that is never reassigned, or a hook dependency array that
// lies. Matches the flat config the other apps in this monorepo use.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'build', 'src/engine/recalc'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          varsIgnorePattern: '^_',
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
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
            { from: "package", package: "react", name: ["MutableRefObject"] },
          ],
        },
      ],
    },
  },
  {
    // core rc.41's generated client declares every byte helper, `#publicRead`
    // included, though Sheets has no public stream view.
    files: ["src/generated/**"],
    rules: { "no-unused-private-class-members": "off" },
  },
);
