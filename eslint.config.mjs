import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import importBoundaries from './scripts/lint/import-boundaries.mjs';
import noNoisyComments from './scripts/lint/no-noisy-comments.mjs';

const localRules = { 'import-boundaries': importBoundaries, 'no-noisy-comments': noNoisyComments };
const ruleSources = Object.keys(localRules).map((name) => readFileSync(new URL(`./scripts/lint/${name}.mjs`, import.meta.url), 'utf8'));
const localVersion = hash('sha256', ruleSources.join('\0'));

export default defineConfig([
  globalIgnores(['**/dist/', 'artifacts/', 'reference/', 'verification/', 'src-tauri/']),
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      local: { meta: { name: 'local', version: localVersion }, rules: localRules },
    },
    rules: {
      'local/import-boundaries': 'error',

      'local/no-noisy-comments': 'error',
      'no-warning-comments': ['error', { terms: ['todo', 'fixme', 'xxx', 'hack'], location: 'start' }],

      '@typescript-eslint/no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'all', ignoreRestSiblings: true }],
      '@typescript-eslint/no-unused-expressions': 'error',
      'no-constant-binary-expression': 'error',
      'no-constant-condition': ['error', { checkLoops: 'allExceptWhileTrue' }],
      'no-dupe-else-if': 'error',
      'no-empty': 'error',
      'no-unreachable': 'error',
      'no-unreachable-loop': 'error',
      'no-unused-labels': 'error',
      'no-unused-private-class-members': 'error',
      'no-useless-assignment': 'error',
      'no-useless-return': 'error',
    },
  },
]);
