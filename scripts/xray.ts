import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  computeRepoHealthGrade,
  generateHealthBadgeSvg,
} from '../src/analyzer/exports';
import { analyzeLocalEntries } from '../src/analyzer/local';
import { computePrBlastRadius, type PrChangedFileInput, type PrMetadata } from '../src/analyzer/pr';
import type { AnalysisReport } from '../src/analyzer/types';
import {
  buildSummaryJson,
  collectDirectoryEntries,
  evaluateThresholds,
  formatPrStickyComment,
  parseGitDiffNameStatus,
  shouldSkipBadgeCommit,
  upsertStickyPrComment,
  validateOutputPath,
} from './action-core';

interface ParsedArgs {
  command: 'analyze' | 'pr-comment' | 'should-skip-commit';
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = [...argv];
  let command: ParsedArgs['command'] = 'analyze';
  if (args[0] === 'analyze' || args[0] === 'pr-comment' || args[0] === 'should-skip-commit') {
    command = args.shift() as ParsedArgs['command'];
  }

  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (!token.startsWith('--')) continue;
    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      flags.set(token.slice(2, eqIndex), token.slice(eqIndex + 1));
      continue;
    }
    const key = token.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('--')) {
      flags.set(key, next);
      i += 1;
    } else {
      flags.set(key, true);
    }
  }

  return { command, flags };
}

function getStringFlag(flags: Map<string, string | true>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === 'string' ? val : undefined;
}

function getBoolFlag(flags: Map<string, string | true>, key: string): boolean {
  const val = flags.get(key);
  if (val === true) return true;
  if (typeof val === 'string') {
    return val.toLowerCase() === 'true' || val === '1';
  }
  return false;
}

async function writeFileSafe(baseDir: string, targetPath: string, content: string): Promise<string> {
  const resolved = validateOutputPath(baseDir, targetPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, content, 'utf8');
  return resolved;
}

async function writeGithubOutput(outputs: Record<string, string | number>): Promise<void> {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile) return;
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, ' ')}`);
  await appendFile(outFile, `${lines.join('\n')}\n`, 'utf8');
}

async function analyzeDirectory(dirPath: string, repoSlug?: string): Promise<AnalysisReport> {
  const resolved = path.resolve(dirPath);
  const label = repoSlug ? repoSlug.split('/').pop() ?? path.basename(resolved) : path.basename(resolved);
  const entries = await collectDirectoryEntries(resolved);
  const report = await analyzeLocalEntries(entries, label, 'local-folder');
  if (repoSlug && repoSlug.includes('/')) {
    const [owner, name] = repoSlug.split('/');
    return {
      ...report,
      repo: {
        ...report.repo,
        owner: owner || report.repo.owner,
        name: name || report.repo.name,
        fullName: repoSlug,
        url: `https://github.com/${repoSlug}`,
      },
    };
  }
  return report;
}

function readChangedFilesFromGit(cwd: string, baseRef: string, headRef = 'HEAD'): PrChangedFileInput[] {
  // Two-dot diff works reliably on shallow (--depth=1) PR merge checkouts in GitHub Actions
  const out = execFileSync(
    'git',
    ['diff', '--name-status', '-M', baseRef, headRef],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  return parseGitDiffNameStatus(out);
}

async function runAnalyzeCommand(flags: Map<string, string | true>): Promise<void> {
  const targetDir = path.resolve(getStringFlag(flags, 'path') ?? '.');
  const workspaceDir = path.resolve('.');
  const repoSlug = getStringFlag(flags, 'repo') ?? process.env.GITHUB_REPOSITORY;
  const outJson = getStringFlag(flags, 'out-json');
  const outSummary = getStringFlag(flags, 'out-summary');
  const outBadge = getStringFlag(flags, 'out-badge');
  const printJson = getBoolFlag(flags, 'json');
  const failOnCycle = getBoolFlag(flags, 'fail-on-cycle');
  const failOnGradeBelow = getStringFlag(flags, 'fail-on-grade-below') ?? '';

  const report = await analyzeDirectory(targetDir, repoSlug);
  const health = computeRepoHealthGrade(report);
  const summary = buildSummaryJson(report, health);
  const badgeSvg = generateHealthBadgeSvg(report);

  if (outJson) {
    await writeFileSafe(workspaceDir, outJson, JSON.stringify(report, null, 2));
  }
  if (outSummary) {
    await writeFileSafe(workspaceDir, outSummary, `${JSON.stringify(summary, null, 2)}\n`);
  }
  if (outBadge) {
    await writeFileSafe(workspaceDir, outBadge, `${badgeSvg}\n`);
  }

  await writeGithubOutput({
    grade: health.grade,
    score: health.score,
    cycles: report.summary.cycleCount,
    'dead-candidates': report.summary.deadCodeCandidateCount,
    'high-risk': report.summary.highRiskCount,
    'analyzed-files': report.summary.analyzedFiles,
    'badge-path': outBadge ?? '',
    'summary-path': outSummary ?? '',
  });

  if (printJson) {
    process.stdout.write(`${JSON.stringify({ ...summary, report }, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Repo X-Ray: ${summary.repo} | Grade ${health.grade} (${health.score}/100) | ${health.summaryLine} | ${summary.analyzedFiles} files analyzed\n`
    );
  }

  const check = evaluateThresholds({
    report,
    health,
    failOnCycle,
    failOnGradeBelow,
  });

  if (check.failed) {
    for (const reason of check.reasons) {
      process.stderr.write(`ERROR: ${reason}\n`);
    }
    process.exitCode = 1;
  }
}

async function runPrCommentCommand(flags: Map<string, string | true>): Promise<void> {
  const headDir = path.resolve(getStringFlag(flags, 'path') ?? '.');
  const baseDirFlag = getStringFlag(flags, 'base-path');
  const workspaceDir = path.resolve('.');
  const repoSlug = getStringFlag(flags, 'repo') ?? process.env.GITHUB_REPOSITORY ?? 'local/repo';
  const [owner = 'local', repo = 'repo'] = repoSlug.split('/');

  const prNumberRaw = getStringFlag(flags, 'pr-number') ?? process.env.PR_NUMBER ?? '0';
  const prNumber = Number.parseInt(prNumberRaw, 10);
  const prTitle = getStringFlag(flags, 'pr-title') ?? process.env.PR_TITLE ?? `PR #${prNumber}`;
  const prUrl =
    getStringFlag(flags, 'pr-url') ??
    process.env.PR_URL ??
    `https://github.com/${repoSlug}/pull/${prNumber}`;
  const baseRef = getStringFlag(flags, 'base-ref') ?? process.env.PR_BASE_REF ?? 'main';
  const headRef = getStringFlag(flags, 'head-ref') ?? process.env.PR_HEAD_REF ?? 'HEAD';
  const headSha = getStringFlag(flags, 'head-sha') ?? process.env.PR_HEAD_SHA ?? process.env.GITHUB_SHA ?? '';
  const filesJsonPath = getStringFlag(flags, 'files-json');
  const diffBase = getStringFlag(flags, 'diff-base');
  const outMarkdown = getStringFlag(flags, 'out-markdown');
  const shouldPost = getBoolFlag(flags, 'post');
  const failOnCycle = getBoolFlag(flags, 'fail-on-cycle');
  const failOnGradeBelow = getStringFlag(flags, 'fail-on-grade-below') ?? '';

  const headReport = await analyzeDirectory(headDir, repoSlug);
  const headHealth = computeRepoHealthGrade(headReport);

  let baseReport: AnalysisReport | null = null;
  let baseHealth = null;
  if (baseDirFlag) {
    baseReport = await analyzeDirectory(path.resolve(baseDirFlag), repoSlug);
    baseHealth = computeRepoHealthGrade(baseReport);
  }

  let changedFiles: PrChangedFileInput[] = [];
  if (filesJsonPath) {
    const raw = await readFile(path.resolve(filesJsonPath), 'utf8');
    changedFiles = JSON.parse(raw) as PrChangedFileInput[];
  } else if (diffBase) {
    changedFiles = readChangedFilesFromGit(workspaceDir, diffBase, 'HEAD');
  }

  // Analyze blast radius against the base graph when available so deleted files
  // and their pre-existing dependents are always captured accurately.
  const graphReportForBlast = baseReport ?? headReport;

  const prMeta: PrMetadata = {
    number: Number.isFinite(prNumber) && prNumber > 0 ? prNumber : 0,
    title: prTitle,
    url: prUrl,
    state: 'open',
    author: process.env.GITHUB_ACTOR ?? 'unknown',
    baseBranch: baseRef,
    headBranch: headRef,
    headSha,
    headRepoFullName: repoSlug,
    changedFilesCount: changedFiles.length,
    additions: changedFiles.reduce((sum, f) => sum + (f.additions || 0), 0),
    deletions: changedFiles.reduce((sum, f) => sum + (f.deletions || 0), 0),
  };

  const prBlast = computePrBlastRadius(graphReportForBlast, prMeta, changedFiles);
  const shareUrl =
    repoSlug.includes('/') && prMeta.number > 0
      ? `https://repo-xray.pages.dev/?repo=${encodeURIComponent(`${repoSlug}/pull/${prMeta.number}`)}`
      : null;

  const markdown = formatPrStickyComment({
    prBlast,
    headHealth,
    baseHealth,
    headCycleCount: headReport.summary.cycleCount,
    baseCycleCount: baseReport ? baseReport.summary.cycleCount : null,
    shareUrl,
    headSha,
  });

  if (outMarkdown) {
    const runnerTemp = process.env.RUNNER_TEMP?.trim();
    const resolvedMd = path.resolve(workspaceDir, outMarkdown);
    const inRunnerTemp =
      runnerTemp &&
      resolvedMd.startsWith(path.resolve(runnerTemp) + path.sep);
    if (inRunnerTemp && runnerTemp) {
      await writeFileSafe(runnerTemp, resolvedMd, `${markdown}\n`);
    } else {
      await writeFileSafe(workspaceDir, outMarkdown, `${markdown}\n`);
    }
  } else {
    process.stdout.write(`${markdown}\n`);
  }

  await writeGithubOutput({
    grade: headHealth.grade,
    score: headHealth.score,
    cycles: headReport.summary.cycleCount,
    'dead-candidates': headReport.summary.deadCodeCandidateCount,
    'high-risk': headReport.summary.highRiskCount,
    'affected-files': prBlast.totalAffectedCount,
  });

  if (shouldPost) {
    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      throw new Error('GITHUB_TOKEN is required when --post is set.');
    }
    if (!prNumber || prNumber <= 0) {
      throw new Error('Valid --pr-number is required when --post is set.');
    }
    const result = await upsertStickyPrComment({
      owner,
      repo,
      pullNumber: prNumber,
      body: markdown,
      token,
      apiBaseUrl: process.env.GITHUB_API_URL,
    });
    process.stdout.write(
      `Sticky PR comment ${result.action} (id=${result.commentId}) on ${owner}/${repo}#${prNumber}\n`
    );
  }

  const check = evaluateThresholds({
    report: headReport,
    health: headHealth,
    failOnCycle,
    failOnGradeBelow,
  });
  if (check.failed) {
    for (const reason of check.reasons) {
      process.stderr.write(`ERROR: ${reason}\n`);
    }
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === 'should-skip-commit') {
    const skip = shouldSkipBadgeCommit({
      actor: getStringFlag(flags, 'actor') ?? process.env.GITHUB_ACTOR,
      commitMessage: getStringFlag(flags, 'message') ?? process.env.COMMIT_MESSAGE,
    });
    process.stdout.write(`${skip ? 'true' : 'false'}\n`);
    await writeGithubOutput({ skip: skip ? 'true' : 'false' });
    return;
  }

  if (command === 'pr-comment') {
    await runPrCommentCommand(flags);
    return;
  }

  await runAnalyzeCommand(flags);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Repo X-Ray CLI error: ${msg}\n`);
  process.exitCode = 1;
});
