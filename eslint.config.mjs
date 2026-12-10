import js from '@eslint/js';
import globals from 'globals';

// Each folder's code runs in one place, which decides the globals it may use.
export default [
  { ignores: ['**/dist/', 'node_modules/'] },
  js.configs.recommended,
  // A name beside a rest pattern leaves that key out, e.g. ({ password, ...source }) => source.
  { rules: { 'no-unused-vars': ['error', { ignoreRestSiblings: true }] } },
  { files: ['**/*.js'], languageOptions: { sourceType: 'module', globals: { ...globals.browser, ...globals.worker, __EXTENSION_ID__: 'readonly', acquireVsCodeApi: 'readonly' } } },
  // The extension host loads these as CommonJS.
  {
    files: ['shared/host/**/*.js', 'extensions/*/src/{extension,library,page-script,store,cache,saved-view}.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  { files: ['**/*.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
];
