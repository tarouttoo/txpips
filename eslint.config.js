import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // scripts — electron-скрипт под electron runtime; .sandcastle —
    // агентная фабрика (не продукт, стилистика не наша ответственность).
    ignores: ['dist', 'node_modules', 'drizzle', 'coverage', 'scripts', '.sandcastle'],
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    // Сервер и тесты живут в Node, а не в браузере.
    files: ['server/**/*.ts', 'test/**/*.ts', 'vite.config.ts', 'drizzle.config.ts'],
    languageOptions: {
      globals: globals.node,
    },
  },
);
