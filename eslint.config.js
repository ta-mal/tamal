import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // Generated or native code: the native projects have their own tools (Xcode, Gradle, cargo),
    // and packages/api-client/src/generated is written by `pnpm generate:api`.
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.venv/**',
      '**/ios/**',
      '**/android/**',
      '**/src-tauri/**',
      '**/e2e/.results/**',
      'packages/api-client/src/generated/**',
      '.claude/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Numbers in template strings are fine; everything else must be converted on purpose.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    // Plain JS config files are not part of any tsconfig.
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // Served to the browser as they are, as classic scripts.
    files: ['apps/app/public/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
  {
    // What is different per shell (Tauri, Capacitor, a browser) stays behind the platform
    // interface: a screen that imported a shell's package would only work in that shell.
    files: ['apps/app/src/**/*.{ts,tsx}'],
    ignores: ['apps/app/src/platform/**', 'apps/app/src/db/drivers/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@tauri-apps/*',
                '@capacitor/*',
                '@capacitor-community/*',
                '@tamal/capacitor-device',
                '@tamal/capacitor-printer',
                '@sqlite.org/*',
              ],
              message:
                'Shell-specific packages are only imported in src/platform and src/db/drivers. Use getPlatform() (src/platform/types.ts).',
            },
          ],
        },
      ],
    },
  },
  {
    // The POS data on the device has one way in: the local store (apps/app/src/local). A
    // screen reads with `useLocal(q...)` and writes with `usePos()`; it never holds the
    // database, a transaction or the functions that save a document, so it cannot skip the
    // rules the write layer keeps (docs/tamal/06-local-data.md). The first group repeats the
    // rule above, because a later rule replaces an earlier one for the same file.
    files: ['apps/app/src/**/*.{ts,tsx}'],
    ignores: ['apps/app/src/local/**', 'apps/app/src/db/**', 'apps/app/src/platform/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@tauri-apps/*',
                '@capacitor/*',
                '@capacitor-community/*',
                '@tamal/capacitor-device',
                '@tamal/capacitor-printer',
                '@sqlite.org/*',
              ],
              message:
                'Shell-specific packages are only imported in src/platform and src/db/drivers. Use getPlatform() (src/platform/types.ts).',
            },
            {
              group: ['**/db/types', '**/db/schema', '**/db/drivers/*'],
              message:
                'Only the local store (src/local) talks to the database. Read with useLocal(q...) and write with usePos() (src/local/react.ts).',
            },
            {
              group: [
                '**/local/*',
                '!**/local/index',
                '!**/local/react',
                '!**/local/sync',
                '!**/local/push',
              ],
              message:
                'Import the local store from src/local/index (q, types) and src/local/react (useLocal, usePos): its inside is not for screens.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='openDatabase']",
          message:
            'Only the local store opens the database (src/app/services.ts hands it the door). Screens use useLocal and usePos.',
        },
      ],
    },
  },
  {
    // The one place that hands the local store its database, and the device's pairing.
    // And the tests of what is built on the local store (pairing and the PIN, #141): they
    // make a store on real SQLite, with the local store's own test fixtures.
    files: [
      'apps/app/src/app/services.ts',
      'apps/app/src/pairing/**/*.test.ts',
      'apps/app/src/pin/**/*.test.ts',
      'apps/app/src/session/appAuth.test.ts',
    ],
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@tauri-apps/*',
                '@capacitor/*',
                '@capacitor-community/*',
                '@tamal/capacitor-device',
                '@tamal/capacitor-printer',
                '@sqlite.org/*',
              ],
              message:
                'Shell-specific packages are only imported in src/platform and src/db/drivers. Use getPlatform() (src/platform/types.ts).',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
