import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeGitHubRepo } from './fetch';
import { AnalyzerError } from './types';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain' },
  });
}

describe('analyzeGitHubRepo (mocked fetch)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces a human rate-limit error on HTTP 403 with x-ratelimit-remaining: 0', async () => {
    const futureEpoch = String(Math.floor(Date.now() / 1000) + 600);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { message: 'API rate limit exceeded' },
          403,
          {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': futureEpoch,
          }
        )
      )
    );

    await expect(analyzeGitHubRepo('owner/repo')).rejects.toMatchObject({
      name: 'AnalyzerError',
      code: 'RATE_LIMITED',
      status: 403,
    });

    try {
      await analyzeGitHubRepo('owner/repo');
    } catch (err) {
      expect(err).toBeInstanceOf(AnalyzerError);
      const ae = err as AnalyzerError;
      expect(ae.message).toContain('GitHub API rate limit reached');
      expect(ae.message).toContain('sample-shop');
    }
  });

  it('handles truncated git trees with partial analysis notice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/acme/big-repo') {
          return jsonResponse({
            name: 'big-repo',
            full_name: 'acme/big-repo',
            owner: { login: 'acme' },
            description: 'Large monorepo',
            default_branch: 'main',
            html_url: 'https://github.com/acme/big-repo',
            private: false,
          });
        }
        if (url === 'https://api.github.com/repos/acme/big-repo/git/trees/main?recursive=1') {
          return jsonResponse({
            truncated: true,
            tree: [
              { path: 'src/index.ts', type: 'blob', size: 80 },
              { path: 'src/util.ts', type: 'blob', size: 50 },
            ],
          });
        }
        if (url.endsWith('/src/index.ts')) {
          return textResponse(`import { helper } from './util';\nexport const main = () => helper();`);
        }
        if (url.endsWith('/src/util.ts')) {
          return textResponse(`export const helper = () => 1;`);
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const report = await analyzeGitHubRepo('https://github.com/acme/big-repo');
    expect(report.isPartial).toBe(true);
    expect(report.notices.some((n) => n.toLowerCase().includes('truncated'))).toBe(true);
    expect(report.summary.analyzedFiles).toBe(2);
    expect(report.summary.totalEdges).toBe(1);
  });

  it('handles branch names containing slashes like feature/x', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === 'https://api.github.com/repos/acme/app') {
          return jsonResponse({
            name: 'app',
            full_name: 'acme/app',
            owner: { login: 'acme' },
            default_branch: 'main',
            html_url: 'https://github.com/acme/app',
            private: false,
          });
        }
        if (url === 'https://api.github.com/repos/acme/app/git/trees/feature/x?recursive=1') {
          return jsonResponse({
            truncated: false,
            tree: [
              { path: 'src/main.ts', type: 'blob', size: 42 },
              { path: 'src/index.css', type: 'blob', size: 28 },
              { path: 'package.json', type: 'blob', size: 45 },
            ],
          });
        }
        if (url === 'https://raw.githubusercontent.com/acme/app/feature/x/src/main.ts') {
          return textResponse(`export const boot = () => 'ok';`);
        }
        if (url === 'https://raw.githubusercontent.com/acme/app/feature/x/src/index.css') {
          return textResponse(`@import "tailwindcss";\n`);
        }
        if (url === 'https://raw.githubusercontent.com/acme/app/feature/x/package.json') {
          return textResponse(JSON.stringify({ name: 'app', dependencies: { tailwindcss: '^4.0.0' } }));
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const report = await analyzeGitHubRepo('https://github.com/acme/app/tree/feature/x');
    expect(report.repo.analyzedBranch).toBe('feature/x');
    expect(requestedUrls).toContain(
      'https://api.github.com/repos/acme/app/git/trees/feature/x?recursive=1'
    );
    expect(requestedUrls).toContain(
      'https://raw.githubusercontent.com/acme/app/feature/x/src/main.ts'
    );
    const cssSkip = report.skipped.find((s) => s.path === 'src/index.css');
    const pkgSkip = report.skipped.find((s) => s.path === 'package.json');
    expect(cssSkip?.reason).toBe('Used for dependency audit only');
    expect(pkgSkip?.reason).toBe('Used for dependency audit only');
  });

  it('falls back to /branches/{branch} -> tree SHA when /git/trees/{branch} with slashes returns 404', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === 'https://api.github.com/repos/acme/app') {
          return jsonResponse({
            name: 'app',
            full_name: 'acme/app',
            owner: { login: 'acme' },
            default_branch: 'main',
            html_url: 'https://github.com/acme/app',
            private: false,
          });
        }
        if (url === 'https://api.github.com/repos/acme/app/git/trees/release/v2?recursive=1') {
          return new Response('Not Found', { status: 404 });
        }
        if (url === 'https://api.github.com/repos/acme/app/branches/release/v2') {
          return jsonResponse({
            name: 'release/v2',
            commit: { sha: 'commit123', commit: { tree: { sha: 'treesha999' } } },
          });
        }
        if (url === 'https://api.github.com/repos/acme/app/git/trees/treesha999?recursive=1') {
          return jsonResponse({
            truncated: false,
            tree: [{ path: 'src/index.ts', type: 'blob', size: 30 }],
          });
        }
        if (url === 'https://raw.githubusercontent.com/acme/app/release/v2/src/index.ts') {
          return textResponse(`export const v = 2;`);
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const report = await analyzeGitHubRepo('https://github.com/acme/app/tree/release/v2');
    expect(report.repo.analyzedBranch).toBe('release/v2');
    expect(report.summary.analyzedFiles).toBe(1);
    expect(requestedUrls).toContain('https://api.github.com/repos/acme/app/branches/release/v2');
    expect(requestedUrls).toContain(
      'https://api.github.com/repos/acme/app/git/trees/treesha999?recursive=1'
    );
  });

  it('marks partial analysis when individual raw file downloads fail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/acme/partial') {
          return jsonResponse({
            name: 'partial',
            full_name: 'acme/partial',
            owner: { login: 'acme' },
            default_branch: 'main',
            html_url: 'https://github.com/acme/partial',
            private: false,
          });
        }
        if (url === 'https://api.github.com/repos/acme/partial/git/trees/main?recursive=1') {
          return jsonResponse({
            truncated: false,
            tree: [
              { path: 'src/index.ts', type: 'blob', size: 60 },
              { path: 'src/missing.ts', type: 'blob', size: 60 },
            ],
          });
        }
        if (url.endsWith('/src/index.ts')) {
          return textResponse(`export const ok = true;`);
        }
        if (url.endsWith('/src/missing.ts')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const report = await analyzeGitHubRepo('acme/partial');
    expect(report.isPartial).toBe(true);
    expect(report.summary.analyzedFiles).toBe(1);
    expect(report.skipped.some((s) => s.path === 'src/missing.ts')).toBe(true);
    expect(report.notices.some((n) => n.includes('could not be fetched'))).toBe(true);
  });
});
