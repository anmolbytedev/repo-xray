import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function resolveCommitSha(): string {
  const envSha =
    process.env.CF_PAGES_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.VITE_COMMIT_SHA ||
    '';
  const cleanedEnv = envSha.trim();
  if (cleanedEnv) {
    return cleanedEnv.slice(0, 7);
  }
  try {
    const gitSha = execSync('git rev-parse --short=7 HEAD', {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (gitSha) return gitSha;
  } catch {
    // Workspace may be built outside a .git directory
  }
  return 'local';
}

export default defineConfig(({ command }) => {
  if (command === 'build') {
    process.env.NODE_ENV = 'production';
  }
  const commitSha = resolveCommitSha();

  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_COMMIT_SHA__: JSON.stringify(commitSha),
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
