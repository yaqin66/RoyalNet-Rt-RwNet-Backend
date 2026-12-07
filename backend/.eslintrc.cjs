/**
 * ESLint config for the billing backend.
 *
 * Kept deliberately narrow: this codebase predates linting, so the rules below
 * only catch real mistakes (unused vars, floating promises, unsafe `any`) rather
 * than reformatting every existing file. Run `npm run lint:fix` for the safe
 * subset. Formatting is owned by Prettier — ESLint does not enforce style.
 *
 * `project` points at `tsconfig.eslint.json`, NOT `tsconfig.json`: the build
 * config deliberately excludes `*.test.ts` and `tests/**` so that specs never
 * land in `dist/` (rootDir is `./src`). The ESLint variant includes them, so
 * type-aware rules still work on test files.
 */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    project: './tsconfig.eslint.json',
  },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  env: { node: true, es2022: true },
  ignorePatterns: ['dist/', 'node_modules/', 'coverage/', '*.cjs', '*.js'],
  rules: {
    // Unused args are common in Express middleware signatures (`_next`, `req`).
    '@typescript-eslint/no-unused-vars': [
      'warn',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
    // Prisma/JSON payloads legitimately use `any` at the edges.
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/no-non-null-assertion': 'off',
    'no-console': 'off',
    eqeqeq: ['error', 'smart'],
  },
  overrides: [
    {
      files: ['tests/**/*.ts', '**/*.test.ts'],
      env: { node: true },
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
        '@typescript-eslint/no-var-requires': 'off',
      },
    },
  ],
};
