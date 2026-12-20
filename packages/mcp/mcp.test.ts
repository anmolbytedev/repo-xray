import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import mcpPackageJson from './package.json';
import {
  createRepoXrayMcpServer,
  createRepoXrayToolHandlers,
  RepoReportCache,
} from './src/tools';
import { handleMcpWorkerRequest } from './src/worker';

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

function installMockGitHubAndOsvFetch() {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: 'demo-repo',
      dependencies: { chalk: '^5.3.0', lodash: '^4.17.20' },
      devDependencies: { vitest: '^2.0.0' },
    }),
    'src/index.ts': `import { run } from './service';\nimport chalk from 'chalk';\nexport const main = () => chalk.green(run());\n`,
    'src/service.ts': `import { cycleB } from './cycleB';\nexport function run() { return cycleB(); }\nexport function unusedServiceFn() { return 1; }\n`,
    'src/cycleB.ts': `import { run } from './service';\nexport const cycleB = () => (Math.random() > 0.8 ? run() : 'ok');\n`,
    'src/dead.ts': `export const ghost = () => 'never-imported';\n`,
  };

  let fetchCount = 0;

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    fetchCount += 1;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Never allow GITHUB_TOKEN header on raw.githubusercontent.com
    if (url.startsWith('https://raw.githubusercontent.com/')) {
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBeNull();
      const rawPrefix = 'https://raw.githubusercontent.com/acme/demo-repo/';
      const rest = url.slice(rawPrefix.length);
      const slash = rest.indexOf('/');
      const filePath = slash >= 0 ? rest.slice(slash + 1) : '';
      const content = files[filePath];
      return content !== undefined ? textResponse(content) : textResponse('Not found', 404);
    }

    if (url === 'https://api.github.com/repos/acme/demo-repo') {
      return jsonResponse({
        name: 'demo-repo',
        full_name: 'acme/demo-repo',
        owner: { login: 'acme' },
        description: 'Sample repo for MCP tests',
        default_branch: 'main',
        html_url: 'https://github.com/acme/demo-repo',
        stargazers_count: 42,
        language: 'TypeScript',
        size: 12,
        updated_at: '2026-12-01T00:00:00Z',
        private: false,
      });
    }

    if (url === 'https://api.github.com/repos/acme/demo-repo/git/trees/main?recursive=1') {
      return jsonResponse({
        sha: 'tree123',
        truncated: false,
        tree: Object.entries(files).map(([filePath, content]) => ({
          path: filePath,
          type: 'blob',
          size: content.length,
        })),
      });
    }

    if (url === 'https://api.github.com/repos/acme/demo-repo/pulls/15') {
      return jsonResponse({
        number: 15,
        title: 'Update cycleB logic',
        html_url: 'https://github.com/acme/demo-repo/pull/15',
        state: 'open',
        user: { login: 'dev' },
        additions: 4,
        deletions: 2,
        changed_files: 1,
        base: { ref: 'main', sha: 'base123', repo: { full_name: 'acme/demo-repo' } },
        head: { ref: 'feat/cycle', sha: 'head123', repo: { full_name: 'acme/demo-repo', private: false } },
      });
    }

    if (url === 'https://api.github.com/repos/acme/demo-repo/pulls/15/files?per_page=100&page=1') {
      return jsonResponse([
        { filename: 'src/cycleB.ts', status: 'modified', additions: 4, deletions: 2 },
      ]);
    }

    if (url === 'https://api.osv.dev/v1/querybatch') {
      return jsonResponse({
        results: [
          {}, // chalk
          { vulns: [{ id: 'GHSA-35jh-r3h4-6jhm' }] }, // lodash
          {}, // vitest
        ],
      });
    }

    if (url === 'https://api.osv.dev/v1/vulns/GHSA-35jh-r3h4-6jhm') {
      return jsonResponse({
        id: 'GHSA-35jh-r3h4-6jhm',
        summary: 'Command Injection in lodash',
        aliases: ['CVE-2021-23337'],
      });
    }

    return jsonResponse({ message: `Unmocked URL: ${url}` }, 404);
  });

  vi.stubGlobal('fetch', mockFetch);
  return {
    getFetchCount: () => fetchCount,
    mockFetch,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Repo X-Ray MCP Server', () => {
  it('registers all 4 tools and serves analyze_repo, file_impact, unused_audit, and pr_blast_radius with caching over MCP transport', async () => {
    const { getFetchCount } = installMockGitHubAndOsvFetch();
    const cache = new RepoReportCache();
    const server = createRepoXrayMcpServer({ cache });
    const client = new Client({ name: 'test-client', version: '1.0.0' });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      expect(client.getServerVersion()?.version).toBe(mcpPackageJson.version);

      const listed = await client.listTools();
      expect(listed.tools.map((t) => t.name).sort()).toEqual([
        'analyze_repo',
        'file_impact',
        'pr_blast_radius',
        'unused_audit',
      ]);

      // 1. analyze_repo (cold fetch)
      const analyzeRes = await client.callTool({
        name: 'analyze_repo',
        arguments: { owner: 'acme', repo: 'demo-repo' },
      });
      expect(analyzeRes.isError).toBeFalsy();
      const analyzeData = analyzeRes.structuredContent as {
        repo: string;
        grade: string;
        cached: boolean;
        summary: { analyzedFiles: number; cycleCount: number; deadCodeCandidateCount: number };
        cycles: Array<{ id: string; files: string[] }>;
        deadCandidates: Array<{ path: string }>;
        riskiestFiles: Array<{ path: string; score: number }>;
        readingOrder: Array<{ path: string }>;
      };
      expect(analyzeData.repo).toBe('acme/demo-repo');
      expect(analyzeData.cached).toBe(false);
      expect(analyzeData.summary.analyzedFiles).toBe(4);
      expect(analyzeData.summary.cycleCount).toBe(1);
      expect(analyzeData.summary.deadCodeCandidateCount).toBe(1);
      expect(analyzeData.deadCandidates.map((d) => d.path)).toEqual(['src/dead.ts']);
      expect(analyzeData.riskiestFiles.length).toBeGreaterThan(0);
      expect(analyzeData.readingOrder.length).toBeGreaterThan(0);

      const fetchesAfterAnalyze = getFetchCount();

      // 2. file_impact reuses cached repo report (0 extra GitHub fetches!)
      const impactRes = await client.callTool({
        name: 'file_impact',
        arguments: { owner: 'acme', repo: 'demo-repo', path: 'src/cycleB.ts' },
      });
      expect(impactRes.isError).toBeFalsy();
      expect(getFetchCount()).toBe(fetchesAfterAnalyze);
      const impactData = impactRes.structuredContent as {
        cached: boolean;
        affectedCount: number;
        dependents: Array<{ path: string; depth: number }>;
      };
      expect(impactData.cached).toBe(true);
      expect(impactData.affectedCount).toBe(2);
      expect(impactData.dependents.map((d) => d.path).sort()).toEqual([
        'src/index.ts',
        'src/service.ts',
      ]);

      // 3. unused_audit reuses cached repo + fetches OSV summary
      const auditRes = await client.callTool({
        name: 'unused_audit',
        arguments: { owner: 'acme', repo: 'demo-repo' },
      });
      expect(auditRes.isError).toBeFalsy();
      const auditData = auditRes.structuredContent as {
        cached: boolean;
        unusedExports: Array<{ symbol: string; path: string }>;
        unusedDependencies: Array<{ name: string }>;
        osv: {
          status: string;
          vulnerablePackageCount: number;
          vulnerablePackages: Array<{ packageName: string }>;
        };
      };
      expect(auditData.cached).toBe(true);
      expect(auditData.unusedExports.some((e) => e.symbol === 'unusedServiceFn')).toBe(true);
      expect(auditData.unusedDependencies.map((d) => d.name)).toEqual(['lodash']);
      expect(auditData.osv.status).toBe('checked');
      expect(auditData.osv.vulnerablePackageCount).toBe(1);
      expect(auditData.osv.vulnerablePackages[0]?.packageName).toBe('lodash');

      // 4. pr_blast_radius
      const prRes = await client.callTool({
        name: 'pr_blast_radius',
        arguments: { pr_url: 'https://github.com/acme/demo-repo/pull/15' },
      });
      expect(prRes.isError).toBeFalsy();
      const prData = prRes.structuredContent as {
        summary: { totalAffectedCount: number; directAffectedCount: number };
        blastRadius: Array<{ path: string }>;
      };
      expect(prData.summary.totalAffectedCount).toBe(2);
      expect(prData.summary.directAffectedCount).toBe(1);
      expect(prData.blastRadius.map((d) => d.path).sort()).toEqual([
        'src/index.ts',
        'src/service.ts',
      ]);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it('rejects invalid GitHub inputs, traversal paths, and nonexistent files cleanly', async () => {
    installMockGitHubAndOsvFetch();
    const handlers = createRepoXrayToolHandlers();

    const badOwner = await handlers.analyzeRepo({ owner: '../evil', repo: 'demo-repo' });
    expect(badOwner.isError).toBe(true);

    const badPr = await handlers.prBlastRadius({ pr_url: 'https://evil.example.com/a/b/pull/1' });
    expect(badPr.isError).toBe(true);

    const badPath = await handlers.fileImpact({
      owner: 'acme',
      repo: 'demo-repo',
      path: '../../etc/passwd',
    });
    expect(badPath.isError).toBe(true);

    const missingFile = await handlers.fileImpact({
      owner: 'acme',
      repo: 'demo-repo',
      path: 'src/does-not-exist.ts',
    });
    expect(missingFile.isError).toBe(true);
    const missingText = (missingFile.content[0] as { text: string }).text;
    expect(missingText).toContain('FILE_NOT_FOUND');
  });

  it('returns clear RATE_LIMITED tool error and redacts any token if echoed', async () => {
    const secretToken = 'ghp_super_secret_token_value_12345';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { message: `API rate limit exceeded (${secretToken})` },
          403,
          { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) }
        )
      )
    );

    const handlers = createRepoXrayToolHandlers({ token: secretToken });
    const res = await handlers.analyzeRepo({ owner: 'acme', repo: 'demo-repo' });
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('RATE_LIMITED');
    expect(text).toContain('rate limit reached');
    expect(text).not.toContain(secretToken);
  });

  it('serves /health and MCP Streamable HTTP JSON-RPC requests in the Cloudflare Worker entry', async () => {
    const healthRes = await handleMcpWorkerRequest(new Request('https://mcp.example.dev/health'));
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      ok: boolean;
      service: string;
      version: string;
      transport: string;
    };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.service).toBe('repo-xray-mcp');
    expect(healthBody.version).toBe(mcpPackageJson.version);
    expect(healthBody.transport).toBe('streamable-http');

    const initReq = new Request('https://mcp.example.dev/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'worker-test', version: '1.0.0' },
        },
      }),
    });

    const initRes = await handleMcpWorkerRequest(initReq);
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result?: { serverInfo?: { name?: string; version?: string } };
    };
    expect(initJson.result?.serverInfo?.name).toBe('repo-xray-mcp');
    expect(initJson.result?.serverInfo?.version).toBe(mcpPackageJson.version);

    const listReq = new Request('https://mcp.example.dev/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });

    const listRes = await handleMcpWorkerRequest(listReq);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    expect(listJson.result?.tools?.map((t) => t.name).sort()).toEqual([
      'analyze_repo',
      'file_impact',
      'pr_blast_radius',
      'unused_audit',
    ]);
  });
});
