import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const target = process.env.MCP_BUILD_TARGET === 'worker' ? 'worker' : 'stdio';

export default defineConfig({
  publicDir: false,
  resolve: {
    alias: {
      '@': path.resolve(rootDir, '.'),
    },
  },
  build: {
    target: target === 'worker' ? 'es2022' : 'node22',
    outDir: path.resolve(rootDir, 'packages/mcp/dist'),
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: path.resolve(
        rootDir,
        target === 'worker' ? 'packages/mcp/src/worker.ts' : 'packages/mcp/src/stdio.ts'
      ),
      formats: ['es'],
      fileName: () => (target === 'worker' ? 'worker.mjs' : 'stdio.mjs'),
    },
    rolldownOptions: {
      external: [/^node:/],
      output: {
        banner: target === 'stdio' ? '#!/usr/bin/env node' : undefined,
        codeSplitting: false,
      },
    },
  },
});
