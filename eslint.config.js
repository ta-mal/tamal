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
