import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Bundles scripts/xray.ts into a single self-contained Node 22 ESM file (scripts/xray.mjs)
 * so the GitHub Action runs instantly on any repository with zero npm install step.
 */
export default defineConfig({
  publicDir: false,
  resolve: {
    alias: {
      '@': path.resolve(rootDir, '.'),
    },
  },
  build: {
    target: 'node22',
    outDir: path.resolve(rootDir, 'scripts'),
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: path.resolve(rootDir, 'scripts/xray.ts'),
      formats: ['es'],
      fileName: () => 'xray.mjs',
    },
    rolldownOptions: {
      external: [/^node:/],
      output: {
        banner: '#!/usr/bin/env node',
        codeSplitting: false,
      },
    },
  },
});
