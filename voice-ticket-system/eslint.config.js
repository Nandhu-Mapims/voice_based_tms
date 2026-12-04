import js from '@eslint/js';
import globals from 'globals';
import eslintReact from '@eslint-react/eslint-plugin';

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', 'e2e/report/**', 'e2e/results/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
  {
    // mongosh init scripts
    files: ['deploy/mongo-init/**/*.js'],
    languageOptions: { globals: { db: 'readonly', print: 'readonly' } },
  },
  {
    // Playwright: test code runs in Node, page.evaluate callbacks in the browser.
    files: ['e2e/**/*.{js,mjs}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // Includes rules-of-hooks and exhaustive-deps.
    files: ['client/src/**/*.{js,jsx}'],
    ...eslintReact.configs.recommended,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
];
