import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const src = (p: string) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));

export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: ['index.html', 'clitrigger-mock.html'] } },
  resolve: {
    // Use package sources so edits show up without building the packages.
    alias: {
      '@snapdiff/core': src('core/src/index.ts'),
      '@snapdiff/react/styles.css': src('react/src/styles.css'),
      '@snapdiff/react': src('react/src/index.ts'),
    },
  },
});
