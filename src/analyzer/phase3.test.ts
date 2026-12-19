import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeKnipLite,
  analyzeLocalEntries,
  analyzeZipArrayBuffer,
  buildAnalysisReport,
  buildSamplePrBlastReport,
  checkOsvVulnerabilities,
  computePrBlastRadius,
  evaluateBoundaryPresets,
  formatPrBlastMarkdown,
  parseBoundaryRulesParam,
  parseDeclaredSemver,
  parseGitHubInput,
  parseGitHubPrUrl,
  sanitizeRelativePath,
  serializeBoundaryRulesParam,
  type SourceFile,
} from './index';

describe('Phase 3 analyzers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses GitHub PR URLs and shorthands accurately', () => {
    expect(parseGitHubPrUrl('https://github.com/facebook/react/pull/31415')).toEqual({
      owner: 'facebook',
      repo: 'react',
      pullNumber: 31415,
    });
    expect(parseGitHubPrUrl('https://github.com/vercel/next.js/pull/70001/files')).toEqual({
      owner: 'vercel',
      repo: 'next.js',
      pullNumber: 70001,
    });
    expect(parseGitHubPrUrl('colinhacks/zod#4120')).toEqual({
      owner: 'colinhacks',
      repo: 'zod',
      pullNumber: 4120,
    });
    expect(parseGitHubInput('owner/repo/pull/99')).toEqual({
      kind: 'pr',
      target: { owner: 'owner', repo: 'repo', pullNumber: 99 },
    });
    expect(parseGitHubInput('owner/repo')).toEqual({
      kind: 'repo',
      target: { owner: 'owner', repo: 'repo' },
    });
    expect(parseGitHubPrUrl('https://gitlab.com/org/repo/pull/10')).toBeNull();
  });

  it('computes PR blast radius ranked by risk and identifies touched cycles', () => {
    const { report, prBlast } = buildSamplePrBlastReport();

    expect(prBlast.pr.number).toBe(42);
    expect(prBlast.changedPathsInGraph).toEqual(['src/orders.ts', 'src/utils/currency.ts']);
    expect(prBlast.totalAffectedCount).toBeGreaterThanOrEqual(4);
    expect(prBlast.cyclesTouched.length).toBe(1);
    expect(prBlast.cyclesTouched[0]?.files).toEqual(['src/orders.ts', 'src/payments.ts']);

    const prAudit = analyzeKnipLite(report);
    expect(prAudit.packageManifestFound).toBe(true);
    expect(prAudit.unusedDependencies.map((d) => d.name)).toContain('lodash');

    // Ranked descending by riskScore
    for (let i = 1; i < prBlast.blastRadius.length; i += 1) {
      expect(prBlast.blastRadius[i - 1]!.riskScore).toBeGreaterThanOrEqual(
        prBlast.blastRadius[i]!.riskScore
      );
    }

    expect(prBlast.shareSummaryMarkdown).toContain('PR #42 Blast Radius');
    expect(prBlast.shareSummaryMarkdown).toContain('cycle-1');
  });

  it('handles >300 truncated PRs, removed dangling imports, renamed files, and escapes PR title markdown', () => {
    const files: SourceFile[] = [
      {
        path: 'src/consumer.ts',
        language: 'typescript',
        sizeBytes: 120,
        content: `import { goneFn } from './removed-module';\nimport { newThing } from './new-name';\nexport const run = () => goneFn() + newThing();`,
      },
      {
        path: 'src/new-name.ts',
        language: 'typescript',
        sizeBytes: 80,
        content: `export const newThing = () => 1;`,
      },
    ];

    const report = buildAnalysisReport({
      repo: {
        owner: 'acme',
        name: 'demo',
        fullName: 'acme/demo',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/acme/demo',
        isSample: false,
        stars: null,
        language: 'TypeScript',
        sizeKb: 2,
        updatedAt: null,
      },
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    const prFiles = [
      { path: 'src/removed-module.ts', status: 'removed' as const, additions: 0, deletions: 25 },
      {
        path: 'src/renamed-in-pr.ts',
        previousPath: 'src/new-name.ts',
        status: 'renamed' as const,
        additions: 1,
        deletions: 1,
      },
      ...Array.from({ length: 298 }, (_, i) => ({
        path: `docs/note-${i}.md`,
        status: 'modified' as const,
        additions: 1,
        deletions: 0,
      })),
    ];

    const blast = computePrBlastRadius(
      report,
      {
        number: 77,
        title: 'Fix [edge] case] & cleanup',
        url: 'https://github.com/acme/demo/pull/77',
        state: 'open',
        author: 'dev',
        baseBranch: 'main',
        headBranch: 'fix/cleanup',
        headSha: 'abc1234',
        headRepoFullName: 'acme/demo',
        changedFilesCount: 340,
        additions: 10,
        deletions: 30,
      },
      prFiles
    );

    expect(blast.isFilesTruncated).toBe(true);
    expect(blast.fetchedFilesCount).toBe(300);
    expect(blast.deletedFilesAtRisk).toContain('src/removed-module.ts');
    const removedEntry = blast.changedFiles.find((f) => f.path === 'src/removed-module.ts');
    expect(removedEntry?.deletedAtRisk).toBe(true);
    expect(removedEntry?.directDependentCount).toBe(1);
    expect(blast.blastRadius.some((d) => d.path === 'src/consumer.ts')).toBe(true);

    const renamedEntry = blast.changedFiles.find((f) => f.path === 'src/renamed-in-pr.ts');
    expect(renamedEntry?.inAnalyzedGraph).toBe(true);
    expect(renamedEntry?.mappedGraphPath).toBe('src/new-name.ts');

    const md = formatPrBlastMarkdown(blast);
    expect(md).toContain('Fix \\[edge\\] case\\] & cleanup');
    expect(md).toContain('file list truncated to first 300');
  });

  it('propagates blast radius through multi-hop dependents when ONLY a removed file affects the consumer', () => {
    const files: SourceFile[] = [
      {
        path: 'src/entry.ts',
        language: 'typescript',
        sizeBytes: 90,
        content: `import { useDeleted } from './consumer';\nexport const start = () => useDeleted();`,
      },
      {
        path: 'src/consumer.ts',
        language: 'typescript',
        sizeBytes: 110,
        content: `import { deletedHelper } from './removed-only';\nexport const useDeleted = () => deletedHelper();`,
      },
      {
        path: 'src/unrelated.ts',
        language: 'typescript',
        sizeBytes: 40,
        content: `export const idle = () => 42;`,
      },
    ];

    const report = buildAnalysisReport({
      repo: {
        owner: 'acme',
        name: 'removed-test',
        fullName: 'acme/removed-test',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/acme/removed-test',
        isSample: false,
        stars: null,
        language: 'TypeScript',
        sizeKb: 1,
        updatedAt: null,
      },
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    const blast = computePrBlastRadius(
      report,
      {
        number: 88,
        title: 'Remove obsolete helper',
        url: 'https://github.com/acme/removed-test/pull/88',
        state: 'open',
        author: 'dev',
        baseBranch: 'main',
        headBranch: 'chore/remove-helper',
        headSha: 'def5678',
        headRepoFullName: 'acme/removed-test',
        changedFilesCount: 1,
        additions: 0,
        deletions: 20,
      },
      [{ path: 'src/removed-only.ts', status: 'removed', additions: 0, deletions: 20 }]
    );

    expect(blast.deletedFilesAtRisk).toEqual(['src/removed-only.ts']);
    expect(blast.totalAffectedCount).toBe(2);
    expect(blast.directAffectedCount).toBe(1);
    expect(blast.transitiveAffectedCount).toBe(1);

    const consumer = blast.blastRadius.find((d) => d.path === 'src/consumer.ts');
    const entry = blast.blastRadius.find((d) => d.path === 'src/entry.ts');
    expect(consumer).toBeDefined();
    expect(consumer?.hopDepth).toBe(1);
    expect(consumer?.triggeredBy).toEqual(['src/removed-only.ts']);
    expect(entry).toBeDefined();
    expect(entry?.hopDepth).toBe(2);
    expect(entry?.triggeredBy).toEqual(['src/removed-only.ts']);
  });

  it('audits unused exports and unused/unlisted package.json dependencies (Knip-lite)', () => {
    const files: SourceFile[] = [
      {
        path: 'src/index.ts',
        language: 'typescript',
        sizeBytes: 120,
        content: `import { usedFn } from './service';\nimport chalk from 'chalk';\nexport const main = () => chalk.green(usedFn());`,
      },
      {
        path: 'src/service.ts',
        language: 'typescript',
        sizeBytes: 160,
        content: `export function usedFn() { return 'ok'; }\nexport function unusedHelper() { return 'nope'; }\nexport interface DeadConfig { a: string; }\n`,
      },
    ];

    const pkgJson = JSON.stringify({
      name: 'demo-app',
      scripts: {
        lint: 'eslint src',
      },
      dependencies: {
        axios: '^1.7.0',
        tailwindcss: '^4.0.0',
      },
      devDependencies: {
        vitest: '^2.0.0',
        autoprefixer: '^10.4.0',
        '@vitejs/plugin-react': '^4.3.0',
        eslint: '^9.0.0',
      },
    });

    const report = buildAnalysisReport({
      repo: {
        owner: 'acme',
        name: 'demo',
        fullName: 'acme/demo',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/acme/demo',
        isSample: false,
        stars: null,
        language: 'TypeScript',
        sizeKb: 2,
        updatedAt: null,
      },
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
      packageJson: pkgJson,
      auxiliaryFiles: new Map([
        ['src/index.css', `@import "tailwindcss";\n`],
        ['vite.config.ts', `import react from '@vitejs/plugin-react';\nexport default { plugins: [react()] };\n`],
        ['postcss.config.cjs', `module.exports = { plugins: { autoprefixer: {} } };\n`],
      ]),
    });

    const audit = analyzeKnipLite(report);
    expect(audit.unusedExports.map((e) => e.symbol)).toEqual(['unusedHelper', 'DeadConfig']);
    expect(audit.unusedDependencies.map((d) => d.name)).toEqual(['axios']);
    expect(audit.unusedDevDependencies.map((d) => d.name)).toEqual([]);
    expect(audit.unlistedPackages.map((p) => p.name)).toEqual(['chalk']);
    const tailwindItem = audit.declaredDependencies.find((d) => d.name === 'tailwindcss');
    const viteReactItem = audit.declaredDependencies.find((d) => d.name === '@vitejs/plugin-react');
    const eslintItem = audit.declaredDependencies.find((d) => d.name === 'eslint');
    const autoprefixerItem = audit.declaredDependencies.find((d) => d.name === 'autoprefixer');
    expect(tailwindItem?.usageReason).toBe('css');
    expect(viteReactItem?.usageReason).toBe('config');
    expect(autoprefixerItem?.usageReason).toBe('config');
    expect(eslintItem?.usageReason).toBe('scripts');
    expect(audit.heuristicNotes.length).toBeGreaterThanOrEqual(2);
  });

  it('does not falsely mark scoped packages like @tailwindcss/vite or @types/node used from bare CLI script tokens', () => {
    const files: SourceFile[] = [
      {
        path: 'src/index.ts',
        language: 'typescript',
        sizeBytes: 60,
        content: `export const hello = () => 'world';\n`,
      },
    ];

    const pkgJson = JSON.stringify({
      name: 'scoped-check',
      scripts: {
        build: 'vite build',
        start: 'node server.js',
        e2e: 'playwright test',
      },
      dependencies: {
        '@acme/node': '^1.0.0',
      },
      devDependencies: {
        vite: '^6.0.0',
        '@tailwindcss/vite': '^4.0.0',
        '@types/node': '^22.0.0',
        '@acme/vite': '^1.0.0',
        '@playwright/test': '^1.48.0',
      },
    });

    const report = buildAnalysisReport({
      repo: {
        owner: 'acme',
        name: 'scoped-check',
        fullName: 'acme/scoped-check',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/acme/scoped-check',
        isSample: false,
        stars: null,
        language: 'TypeScript',
        sizeKb: 1,
        updatedAt: null,
      },
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
      packageJson: pkgJson,
    });

    const audit = analyzeKnipLite(report);
    const byName = new Map(audit.declaredDependencies.map((d) => [d.name, d]));
    expect(byName.get('@tailwindcss/vite')?.usageReason).toBeNull();
    expect(byName.get('@types/node')?.usageReason).toBeNull();
    expect(byName.get('@acme/vite')?.usageReason).toBeNull();
    expect(byName.get('@acme/node')?.usageReason).toBeNull();
    expect(byName.get('vite')?.usageReason).toBe('scripts');
    expect(byName.get('@playwright/test')?.usageReason).toBe('scripts');

    expect(audit.unusedDependencies.map((d) => d.name)).toContain('@acme/node');
    const unusedDev = audit.unusedDevDependencies.map((d) => d.name);
    expect(unusedDev).toContain('@acme/vite');
    expect(unusedDev).not.toContain('vite');
    expect(unusedDev).not.toContain('@playwright/test');
  });

  it('evaluates layered, cross-feature, and test->src boundary rule presets with URL params', () => {
    const files: SourceFile[] = [
      {
        path: 'src/utils/format.ts',
        language: 'typescript',
        sizeBytes: 100,
        content: `import { Button } from '../components/Button';\nexport const fmt = () => Button();`,
      },
      {
        path: 'src/components/Button.tsx',
        language: 'typescript',
        sizeBytes: 80,
        content: `export const Button = () => 'btn';`,
      },
      {
        path: 'src/features/auth/login.ts',
        language: 'typescript',
        sizeBytes: 120,
        content: `import { invoice } from '../billing/invoice';\nexport const login = () => invoice();`,
      },
      {
        path: 'src/features/billing/invoice.ts',
        language: 'typescript',
        sizeBytes: 100,
        content: `import { mockUser } from '../../__tests__/fixtures.test';\nexport const invoice = () => mockUser();`,
      },
      {
        path: 'src/__tests__/fixtures.test.ts',
        language: 'typescript',
        sizeBytes: 80,
        content: `export const mockUser = () => ({ id: 1 });`,
      },
    ];

    const report = buildAnalysisReport({
      repo: {
        owner: 'acme',
        name: 'rules-app',
        fullName: 'acme/rules-app',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/acme/rules-app',
        isSample: false,
        stars: null,
        language: 'TypeScript',
        sizeKb: 2,
        updatedAt: null,
      },
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    const parsedParams = parseBoundaryRulesParam('layered,no-test-leaks,bogus');
    expect(parsedParams).toEqual(['layered', 'no-test-leaks']);
    expect(serializeBoundaryRulesParam(['layered', 'feature-isolation'])).toBe(
      'layered,feature-isolation'
    );

    const boundaries = evaluateBoundaryPresets(report.graph, [
      'layered',
      'feature-isolation',
      'no-test-leaks',
    ]);
    expect(boundaries.countsByPreset.layered).toBe(1);
    expect(boundaries.countsByPreset['feature-isolation']).toBe(1);
    expect(boundaries.countsByPreset['no-test-leaks']).toBe(1);
    expect(boundaries.violations.length).toBe(3);
  });

  it('analyzes local zip archives and folder entries cleanly with zip-slip protection and CSS audit files', async () => {
    expect(sanitizeRelativePath('../etc/passwd')).toBeNull();
    expect(sanitizeRelativePath('src/../../secret.ts')).toBeNull();
    expect(sanitizeRelativePath('/src/index.ts')).toBe('src/index.ts');

    const hugeContent = `export const big = "${'x'.repeat(210 * 1024)}";\n`;
    const zipBytes = zipSync({
      'my-repo-main/package.json': strToU8(
        JSON.stringify({ name: 'my-repo', dependencies: { zod: '^3.23.0', tailwindcss: '^4.0.0' } })
      ),
      'my-repo-main/src/index.css': strToU8(`@import "tailwindcss";\n`),
      'my-repo-main/src/index.ts': strToU8(
        `import { z } from 'zod';\nimport { helper } from './helper';\nexport const run = () => z.string().parse(helper());`
      ),
      'my-repo-main/src/helper.ts': strToU8(`export const helper = () => 'hi';`),
      'my-repo-main/src/oversized.ts': strToU8(hugeContent),
      'my-repo-main/node_modules/bad/index.js': strToU8(`module.exports = {};`),
    });

    const ab = zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength);
    const zipReport = await analyzeZipArrayBuffer(ab as ArrayBuffer, 'my-repo-main.zip');

    expect(zipReport.repo.sourceKind).toBe('local-zip');
    expect(zipReport.summary.analyzedFiles).toBe(2);
    expect(zipReport.notices[0]).toContain('private code never leaves your machine');
    expect(zipReport.graph.externalPackages).toEqual([{ name: 'zod', count: 1 }]);
    expect(zipReport.skipped.find((s) => s.path === 'src/oversized.ts')?.reason).toContain(
      'Skipped (> 200 KB:'
    );
    expect(zipReport.skipped.find((s) => s.path === 'src/index.css')?.reason).toBe(
      'Used for dependency audit only'
    );
    expect(zipReport.skipped.find((s) => s.path === 'package.json')?.reason).toBe(
      'Used for dependency audit only'
    );
    const zipAudit = analyzeKnipLite(zipReport);
    expect(zipAudit.unusedDependencies).toEqual([]);
    expect(zipAudit.declaredDependencies.find((d) => d.name === 'tailwindcss')?.usageReason).toBe('css');

    const folderReport = await analyzeLocalEntries(
      [
        {
          path: 'src/app.py',
          sizeBytes: 32,
          readText: async () => `import os\nprint(os.name)\n`,
        },
      ],
      'py-local',
      'local-folder'
    );
    expect(folderReport.repo.sourceKind).toBe('local-folder');
    expect(folderReport.summary.languages.python).toBe(1);
  });

  it('names affected files in parse-warning notices when files have parse notes', () => {
    const files: SourceFile[] = [
      {
        path: 'src/broken_comment.ts',
        language: 'typescript',
        sizeBytes: 60,
        content: `import { a } from './a';\nconst x = ((((((((1;\nfunction broken() { { { {\n`,
      },
      {
        path: 'src/a.ts',
        language: 'typescript',
        sizeBytes: 40,
        content: `export const a = () => 1;\n`,
      },
    ];

    const report = buildAnalysisReport({
      repo: {
        owner: 'acme',
        name: 'warn-app',
        fullName: 'acme/warn-app',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/acme/warn-app',
        isSample: false,
        stars: null,
        language: 'TypeScript',
        sizeKb: 1,
        updatedAt: null,
      },
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    const parseNotice = report.notices.find((n) => n.includes('parse warning'));
    expect(parseNotice).toBeDefined();
    expect(parseNotice).toContain('src/broken_comment.ts');
  });

  it('checks OSV.dev vulnerabilities and fails silently when offline', async () => {
    expect(parseDeclaredSemver('^4.17.20')).toBe('4.17.20');
    expect(parseDeclaredSemver('~1.2.3')).toBe('1.2.3');
    expect(parseDeclaredSemver('workspace:*')).toBeNull();

    const deps = [
      {
        name: 'lodash',
        declaredVersion: '^4.17.20',
        section: 'dependencies' as const,
        importCount: 1,
        isLikelyTooling: false,
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('querybatch')) {
          return new Response(
            JSON.stringify({ results: [{ vulns: [{ id: 'GHSA-35jh-r3h4-6jhm' }] }] }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            id: 'GHSA-35jh-r3h4-6jhm',
            summary: 'Command injection in lodash',
            aliases: ['CVE-2021-23337'],
          }),
          { status: 200 }
        );
      })
    );

    const onlineResult = await checkOsvVulnerabilities(deps);
    expect(onlineResult.status).toBe('checked');
    expect(onlineResult.vulnerablePackageCount).toBe(1);
    expect(onlineResult.vulnerabilitiesByPackage.lodash?.vulnerabilities[0]?.summary).toBe(
      'Command injection in lodash'
    );

    // Offline / network error must fail silently without throwing
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const offlineResult = await checkOsvVulnerabilities(deps);
    expect(offlineResult.status).toBe('unavailable');
    expect(offlineResult.vulnerablePackageCount).toBe(0);
    expect(offlineResult.vulnerabilitiesByPackage).toEqual({});
  });
});

