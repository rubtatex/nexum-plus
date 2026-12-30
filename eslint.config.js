import js from '@eslint/js';
import vue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/', '**/coverage/'] },
  js.configs.recommended,
  {
    files: ['**/*.ts', '**/*.vue'],
    extends: [
      ...tseslint.configs.recommendedTypeChecked,
      ...vue.configs['flat/recommended'].map((config) => ({ ...config, files: ['**/*.vue'] })),
    ],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        projectService: { allowDefaultProject: ['vitest.config.ts', 'packages/app/vite.config.ts'] },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      // The compiler already reports undefined names, and knows the browser and Node globals.
      'no-undef': 'off',
      '@typescript-eslint/consistent-type-imports': 'error',
      // Fastify and storage interfaces are asynchronous by contract.
      '@typescript-eslint/require-await': 'off',
      // Layout is left to the author.
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': ['error', { html: { void: 'always' } }],
      'vue/require-default-prop': 'off',
    },
  },
  {
    // `useI18n` and friends return plain functions typed as methods.
    files: ['packages/app/**'],
    rules: { '@typescript-eslint/unbound-method': 'off' },
  },
  {
    // Test responses are parsed JSON whose shape is what is being asserted.
    files: ['packages/*/test/**', 'integrations/*/test/**'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
    },
  },
  { files: ['**/*.js', '**/*.mjs'], ignores: ['**/cards/**'], languageOptions: { globals: globals.node } },
  // Custom cards run in the browser, as they are.
  { files: ['integrations/*/cards/**', 'packages/core/test/fixtures/**/cards/**'], languageOptions: { globals: globals.browser } },
);
