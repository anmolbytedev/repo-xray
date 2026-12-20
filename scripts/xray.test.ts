import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeRepoHealthGrade, generateHealthBadgeSvg } from '../src/analyzer/exports';
import { analyzeLocalEntries } from '../src/analyzer/local';
import { computePrBlastRadius } from '../src/analyzer/pr';
import {
  buildSummaryJson,
  collectDirectoryEntries,
  evaluateThresholds,
  formatPrStickyComment,
  parseGitDiffNameStatus,
  shouldSkipBadgeCommit,
  STICKY_COMMENT_MARKER,
  upsertStickyPrComment,
  validateOutputPath,
} from './action-core';

const tempDirs: string[] = [];

function makeTempFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'repo-xray-cli-test-'));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('Repo X-Ray CLI & GitHub Action', () => {
  it('analyzes a fixture repo offline via CLI, detects cycle + dead file, and generates badge + summary JSON', () => {
    const fixtureDir = makeTempFixture({
      'package.json': JSON.stringify({ name: 'fixture-app', version: '1.0.0' }),
      'src/index.ts': `import { a } from './a';\nconsole.log(a());\n`,
      'src/a.ts': `import { b } from './b';\nexport const a = () => b() + 1;\n`,
      'src/b.ts': `import { a } from './a';\nexport const b = () => (Math.random() > 0.5 ? a() : 0);\n`,
      'src/unused.ts': `export function deadHelper(x: number) { return x > 0 ? x : -x; }\n`,
    });

    const outDir = path.join(fixtureDir, '.repo-xray');
    const outBadge = path.join('.repo-xray', 'badge.svg');
    const outSummary = path.join('.repo-xray', 'summary.json');
    const outJson = path.join('.repo-xray', 'report.json');
    const cliPath = path.resolve('scripts/xray.mjs');

    const stdout = execFileSync(
      process.execPath,
      [
        cliPath,
        'analyze',
        '--path',
        '.',
        '--repo',
        'acme/fixture-app',
        '--out-badge',
        outBadge,
        '--out-summary',
        outSummary,
        '--out-json',
        outJson,
      ],
      { cwd: fixtureDir, encoding: 'utf8' }
    );

    expect(stdout).toContain('acme/fixture-app');
    expect(stdout).toContain('1 cycle');
    expect(stdout).toContain('1 dead');

    const badgeSvg = readFileSync(path.join(outDir, 'badge.svg'), 'utf8');
    expect(badgeSvg).toContain('<svg');
    expect(badgeSvg).toContain('Repo X-Ray');
    expect(badgeSvg).toContain('1 cycle');
    expect(badgeSvg).toContain('Grade ');

    const summary = JSON.parse(readFileSync(path.join(outDir, 'summary.json'), 'utf8')) as {
      repo: string;
      cycleCount: number;
      filesInCycles: number;
      deadCodeCandidateCount: number;
      analyzedFiles: number;
      grade: string;
      score: number;
    };
    expect(summary.repo).toBe('acme/fixture-app');
    expect(summary.cycleCount).toBe(1);
    expect(summary.filesInCycles).toBe(2);
    expect(summary.deadCodeCandidateCount).toBe(1);
    expect(summary.analyzedFiles).toBe(4);
    expect(['A', 'B', 'C', 'D', 'F']).toContain(summary.grade);
    expect(summary.score).toBeLessThan(100);
    // Deterministic summary JSON omits volatile timestamp
    expect(summary).not.toHaveProperty('analyzedAt');
  });

  it('enforces fail-on-cycle and fail-on-grade-below thresholds cleanly', async () => {
    const fixtureDir = makeTempFixture({
      'src/a.ts': `import { b } from './b';\nexport const a = () => b();\n`,
      'src/b.ts': `import { a } from './a';\nexport const b = () => a();\n`,
    });
    const entries = await collectDirectoryEntries(fixtureDir);
    const report = await analyzeLocalEntries(entries, 'cycle-app', 'local-folder');
    const health = computeRepoHealthGrade(report);

    const cycleFail = evaluateThresholds({
      report,
      health,
      failOnCycle: true,
      failOnGradeBelow: '',
    });
    expect(cycleFail.failed).toBe(true);
    expect(cycleFail.reasons[0]).toContain('1 circular dependency cycle');

    const gradeFail = evaluateThresholds({
      report,
      health,
      failOnCycle: false,
      failOnGradeBelow: 'A',
    });
    expect(gradeFail.failed).toBe(true);
    expect(gradeFail.reasons[0]).toContain('below minimum required grade A');

    const badge = generateHealthBadgeSvg(report);
    expect(badge).toContain(`Grade ${health.grade} (${health.score}/100)`);
    expect(buildSummaryJson(report, health).cycleCount).toBe(1);
  });

  it('formats sticky PR comment with hidden marker, deleted files, cycles touched, grade change, and safe escaping', async () => {
    const baseDir = makeTempFixture({
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0' }),
      'src/entry.ts': `import { service } from './service';\nexport const run = () => service();\n`,
      'src/service.ts': `import { removed } from './removed';\nimport { cycleB } from './cycleB';\nexport const service = () => removed() + cycleB();\n`,
      'src/cycleB.ts': `import { service } from './service';\nexport const cycleB = () => (Math.random() > 0.9 ? service() : 1);\n`,
      'src/removed.ts': `export const removed = () => 42;\n`,
    });
    const headDir = makeTempFixture({
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0' }),
      'src/entry.ts': `import { service } from './service';\nexport const run = () => service();\n`,
      'src/service.ts': `import { removed } from './removed';\nexport const service = () => removed();\n`,
    });

    const baseReport = await analyzeLocalEntries(
      await collectDirectoryEntries(baseDir),
      'demo',
      'local-folder'
    );
    const headReport = await analyzeLocalEntries(
      await collectDirectoryEntries(headDir),
      'demo',
      'local-folder'
    );
    const baseHealth = computeRepoHealthGrade(baseReport);
    const headHealth = computeRepoHealthGrade(headReport);

    const blast = computePrBlastRadius(
      baseReport,
      {
        number: 77,
        title: 'Drop removed helper <!-- inject --> | pipe',
        url: 'https://github.com/acme/demo/pull/77',
        state: 'open',
        author: 'dev',
        baseBranch: 'main',
        headBranch: 'feat/cleanup',
        headSha: 'abc1234567890',
        headRepoFullName: 'acme/demo',
        changedFilesCount: 2,
        additions: 1,
        deletions: 10,
      },
      [
        { path: 'src/removed.ts', status: 'removed', additions: 0, deletions: 8 },
        { path: 'src/service.ts', status: 'modified', additions: 1, deletions: 2 },
      ]
    );

    const md = formatPrStickyComment({
      prBlast: blast,
      headHealth,
      baseHealth,
      headCycleCount: headReport.summary.cycleCount,
      baseCycleCount: baseReport.summary.cycleCount,
      shareUrl: 'https://repo-xray.pages.dev/?repo=acme%2Fdemo%2Fpull%2F77',
      headSha: 'abc1234567890',
    });

    expect(md.startsWith(STICKY_COMMENT_MARKER)).toBe(true);
    expect(md).toContain('PR #77 Blast Radius');
    expect(md).toContain('**Deleted files**');
    expect(md).toContain('`src/removed.ts`');
    expect(md).toContain('**Affected files**');
    expect(md).toContain('Riskiest affected files');
    expect(md).toContain('`src/entry.ts`');
    expect(md).toContain('Cycles intersecting this PR');
    expect(md).toContain(`Grade **${baseHealth.grade} → ${headHealth.grade}**`);
    expect(md).toContain('commit `abc1234`');
  });

  it('creates a sticky PR comment when absent and PATCH-updates it in place when marker exists', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const mockCreateFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (method === 'GET') {
        return new Response(JSON.stringify([{ id: 10, body: 'Unrelated human comment' }]), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({ id: 202, html_url: 'https://github.com/acme/demo/pull/9#issuecomment-202' }),
        { status: 201 }
      );
    });

    const created = await upsertStickyPrComment({
      owner: 'acme',
      repo: 'demo',
      pullNumber: 9,
      body: `${STICKY_COMMENT_MARKER}\nFirst report`,
      token: 'ghs_test_token',
      fetchImpl: mockCreateFetch as unknown as typeof fetch,
    });
    expect(created.action).toBe('created');
    expect(created.commentId).toBe(202);
    expect(calls[1]?.method).toBe('POST');

    const updateCalls: Array<{ url: string; method: string; body?: string }> = [];
    const mockUpdateFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      updateCalls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (method === 'GET') {
        return new Response(
          JSON.stringify([
            { id: 10, body: 'Regular comment' },
            { id: 202, body: `${STICKY_COMMENT_MARKER}\nOld report` },
          ]),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ id: 202, html_url: 'https://github.com/acme/demo/pull/9#issuecomment-202' }),
        { status: 200 }
      );
    });

    const updated = await upsertStickyPrComment({
      owner: 'acme',
      repo: 'demo',
      pullNumber: 9,
      body: `${STICKY_COMMENT_MARKER}\nUpdated report`,
      token: 'ghs_test_token',
      fetchImpl: mockUpdateFetch as unknown as typeof fetch,
    });
    expect(updated.action).toBe('updated');
    expect(updated.commentId).toBe(202);
    expect(updateCalls[1]?.method).toBe('PATCH');
    expect(updateCalls[1]?.url).toContain('/issues/comments/202');
  });

  it('guards against badge commit loops, parses git diff status, and blocks path traversal outputs', () => {
    expect(shouldSkipBadgeCommit({ actor: 'github-actions[bot]', commitMessage: 'feat: x' })).toBe(
      true
    );
    expect(shouldSkipBadgeCommit({ actor: 'anmolbytedev', commitMessage: 'chore: badge [skip ci]' })).toBe(
      true
    );
    expect(shouldSkipBadgeCommit({ actor: 'anmolbytedev', commitMessage: 'feat: add parser' })).toBe(
      false
    );

    const parsed = parseGitDiffNameStatus(
      [
        'M\tsrc/app.ts',
        'A\tsrc/new.ts',
        'D\tsrc/old.ts',
        'R092\tsrc/before.ts\tsrc/after.ts',
      ].join('\n')
    );
    expect(parsed).toEqual([
      { path: 'src/app.ts', status: 'modified', additions: 0, deletions: 0 },
      { path: 'src/new.ts', status: 'added', additions: 0, deletions: 0 },
      { path: 'src/old.ts', status: 'removed', additions: 0, deletions: 0 },
      {
        path: 'src/after.ts',
        previousPath: 'src/before.ts',
        status: 'renamed',
        additions: 0,
        deletions: 0,
      },
    ]);

    expect(() => validateOutputPath('/tmp/repo', '../escape.svg')).toThrow(/outside repository/);
    expect(validateOutputPath('/tmp/repo', '.repo-xray/badge.svg')).toBe(
      '/tmp/repo/.repo-xray/badge.svg'
    );
  });
});
