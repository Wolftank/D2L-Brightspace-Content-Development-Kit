// @ts-check
import tseslint from 'typescript-eslint';

const SDK_IMPORTS = {
  group: ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/claude-agent-sdk/*'],
  message: 'Import the agent SDK only inside src/agent (NFR-10). Use the AgentDriver interface instead.',
};

const UNIT_TEST_IMPORTS = [
  {
    group: ['node:fs', 'node:fs/*', 'fs', 'fs/*'],
    message: 'Unit tests (*.test.ts) must not use the filesystem. Rename to *.int.test.ts.',
  },
  {
    group: ['better-sqlite3', 'drizzle-orm', 'drizzle-orm/*', '**/test-db*'],
    message: 'Unit tests (*.test.ts) must not use the database. Rename to *.int.test.ts.',
  },
  {
    group: ['supertest', 'node:http', 'node:https', 'http', 'https'],
    message: 'Unit tests (*.test.ts) must not use the network. Rename to *.int.test.ts.',
  },
  {
    group: ['node:child_process', 'child_process'],
    message: 'Unit tests (*.test.ts) must not use child processes. Rename to *.int.test.ts.',
  },
];

const UNIT_TESTS = ['src/**/*.test.ts'];
const NOT_UNIT_TESTS = ['src/**/*.int.test.ts', 'src/**/*.live.test.ts'];

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'kit/**'],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/agent/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [SDK_IMPORTS] }],
    },
  },
  {
    files: UNIT_TESTS,
    ignores: NOT_UNIT_TESTS,
    rules: {
      'no-restricted-imports': ['error', { patterns: [...UNIT_TEST_IMPORTS, SDK_IMPORTS] }],
    },
  },
  {
    files: ['src/agent/**/*.test.ts'],
    ignores: NOT_UNIT_TESTS,
    rules: {
      'no-restricted-imports': ['error', { patterns: UNIT_TEST_IMPORTS }],
    },
  },
);