import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string) => fileURLToPath(new URL(`./packages/${p}`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against package sources, not built dist. Regexes so
    // `@snapdiff/core` doesn't prefix-match `@snapdiff/core/node`.
    alias: [
      { find: /^@snapdiff\/core\/node$/, replacement: src('core/src/node/index.ts') },
      { find: /^@snapdiff\/core$/, replacement: src('core/src/index.ts') },
      { find: /^@snapdiff\/react\/styles\.css/, replacement: src('react/src/styles.css') },
      { find: /^@snapdiff\/react$/, replacement: src('react/src/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/src/**/*.test.{ts,tsx}'],
  },
});
