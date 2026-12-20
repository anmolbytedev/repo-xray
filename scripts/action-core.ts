import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  computeRepoHealthGrade,
  type HealthGradeResult,
  type HealthLetterGrade,
} from '../src/analyzer/exports';
import type { LocalFileEntry } from '../src/analyzer/local';
import type { PrBlastReport, PrChangedFileInput } from '../src/analyzer/pr';
import type { AnalysisReport } from '../src/analyzer/types';

export const STICKY_COMMENT_MARKER = '<!-- repo-xray-pr-blast -->';
export const MAX_LOCAL_WALK_ENTRIES = 5_000;

export const GRADE_RANK: Record<HealthLetterGrade, number> = {
  F: 0,
  D: 1,
  C: 2,
  B: 3,
  A: 4,
};

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.repo-xray',
  '.aistudio',
  '.playwright-cli',
  'dist',
  'build',
  'out',
  'vendor',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  'target',
  'third_party',
  'bower_components',
  'storybook-static',
  'playwright-report',
  'test-results',
]);

const IGNORED_FILES = new Set(['scripts/xray.mjs', 'action/dist/xray.mjs']);

export interface SummaryJson {
  schemaVersion: '1.0';
  repo: string;
  grade: HealthLetterGrade;
  score: number;
  cycleCount: number;
  filesInCycles: number;
  deadCodeCandidateCount: number;
  highRiskCount: number;
  mediumRiskCount: number;
  lowRiskCount: number;
  analyzedFiles: number;
  totalEdges: number;
  totalLoc: number;
  summaryLine: string;
  cycles: Array<{ id: string; files: string[]; isSelfLoop: boolean }>;
}

/**
 * Resolves a user-supplied output path relative to baseDir and rejects traversal outside baseDir.
 */
export function validateOutputPath(baseDir: string, rawPath: string): string {
  if (!rawPath || rawPath.includes('\0')) {
    throw new Error('Output path must be a non-empty relative or contained path.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, rawPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Refusing to write outside repository directory: ${rawPath}`);
  }
  return resolvedTarget;
}

/**
 * Walks a local directory without following symlinks and produces LocalFileEntry[]
 * compatible with the existing analyzeLocalEntries analyzer.
 */
export async function collectDirectoryEntries(rootDir: string): Promise<LocalFileEntry[]> {
  const resolvedRoot = path.resolve(rootDir);
  const rootStats = await stat(resolvedRoot);
  if (!rootStats.isDirectory()) {
    throw new Error(`Path is not a directory: ${rootDir}`);
  }

  const entries: LocalFileEntry[] = [];

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    if (entries.length >= MAX_LOCAL_WALK_ENTRIES) return;
    const dirents = await readdir(currentDir, { withFileTypes: true });
    // Sort deterministically so results match across OSes/filesystems
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const dirent of dirents) {
      if (entries.length >= MAX_LOCAL_WALK_ENTRIES) break;
      // Never follow symlinks to keep traversal confined inside the checkout
      if (dirent.isSymbolicLink()) continue;

      const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      const fullPath = path.join(currentDir, dirent.name);

      if (dirent.isDirectory()) {
        if (IGNORED_DIRS.has(dirent.name.toLowerCase())) continue;
        await walk(fullPath, relPath);
      } else if (dirent.isFile()) {
        if (IGNORED_FILES.has(relPath)) continue;
        const fileStat = await stat(fullPath);
        entries.push({
          path: relPath,
          sizeBytes: fileStat.size,
          readText: () => readFile(fullPath, 'utf8'),
        });
      }
    }
  }

  await walk(resolvedRoot, '');
  return entries;
}

export function buildSummaryJson(
  report: AnalysisReport,
  health: HealthGradeResult = computeRepoHealthGrade(report)
): SummaryJson {
  return {
    schemaVersion: '1.0',
    repo: report.repo.fullName,
    grade: health.grade,
    score: health.score,
    cycleCount: report.summary.cycleCount,
    filesInCycles: report.summary.filesInCycles,
    deadCodeCandidateCount: report.summary.deadCodeCandidateCount,
    highRiskCount: report.summary.highRiskCount,
    mediumRiskCount: report.summary.mediumRiskCount,
    lowRiskCount: report.summary.lowRiskCount,
    analyzedFiles: report.summary.analyzedFiles,
    totalEdges: report.summary.totalEdges,
    totalLoc: report.summary.totalLoc,
    summaryLine: health.summaryLine,
    cycles: report.cycles.map((c) => ({
      id: c.id,
      files: c.files,
      isSelfLoop: c.isSelfLoop,
    })),
  };
}

export function isValidGrade(value: string): value is HealthLetterGrade {
  return value === 'A' || value === 'B' || value === 'C' || value === 'D' || value === 'F';
}

export function evaluateThresholds(params: {
  report: AnalysisReport;
  health: HealthGradeResult;
  failOnCycle: boolean;
  failOnGradeBelow?: string | null;
}): { failed: boolean; reasons: string[] } {
  const reasons: string[] = [];

  if (params.failOnCycle && params.report.summary.cycleCount > 0) {
    const noun = params.report.summary.cycleCount === 1 ? 'cycle' : 'cycles';
    reasons.push(
      `Found ${params.report.summary.cycleCount} circular dependency ${noun} (${params.report.summary.filesInCycles} files involved) and fail-on-cycle is enabled.`
    );
  }

  const thresholdRaw = params.failOnGradeBelow?.trim().toUpperCase() ?? '';
  if (thresholdRaw) {
    if (!isValidGrade(thresholdRaw)) {
      reasons.push(
        `Invalid fail-on-grade-below value "${thresholdRaw}". Expected one of: A, B, C, D, F.`
      );
    } else if (GRADE_RANK[params.health.grade] < GRADE_RANK[thresholdRaw]) {
      reasons.push(
        `Health grade ${params.health.grade} (${params.health.score}/100) is below minimum required grade ${thresholdRaw}.`
      );
    }
  }

  return { failed: reasons.length > 0, reasons };
}

export function shouldSkipBadgeCommit(params: {
  actor?: string | null;
  commitMessage?: string | null;
}): boolean {
  const actor = (params.actor ?? '').trim().toLowerCase();
  if (actor === 'github-actions[bot]' || actor === '41898282+github-actions[bot]@users.noreply.github.com') {
    return true;
  }
  const message = (params.commitMessage ?? '').toLowerCase();
  return message.includes('[skip ci]') || message.includes('[ci skip]') || message.includes('[skip xray]');
}

/**
 * Escapes untrusted repository paths/titles so they cannot break Markdown tables or inject HTML/comments.
 */
function sanitizeMdText(text: string): string {
  return text
    .replace(/<!--/g, '&lt;!--')
    .replace(/-->/g, '--&gt;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, "'")
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

export function parseGitDiffNameStatus(diffOutput: string): PrChangedFileInput[] {
  const files: PrChangedFileInput[] = [];
  const lines = diffOutput.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t');
    const code = parts[0] ?? '';
    const letter = code[0];

    if (letter === 'R' || letter === 'C') {
      const previousPath = parts[1];
      const nextPath = parts[2];
      if (!nextPath) continue;
      files.push({
        path: nextPath,
        previousPath,
        status: letter === 'R' ? 'renamed' : 'copied',
        additions: 0,
        deletions: 0,
      });
      continue;
    }

    const filePath = parts[1];
    if (!filePath) continue;
    const statusMap: Record<string, PrChangedFileInput['status']> = {
      A: 'added',
      M: 'modified',
      D: 'removed',
      T: 'changed',
      U: 'changed',
    };
    files.push({
      path: filePath,
      status: statusMap[letter ?? ''] ?? 'modified',
      additions: 0,
      deletions: 0,
    });
  }

  return files;
}

export interface StickyPrCommentInput {
  prBlast: PrBlastReport;
  headHealth: HealthGradeResult;
  baseHealth?: HealthGradeResult | null;
  headCycleCount: number;
  baseCycleCount?: number | null;
  shareUrl?: string | null;
  headSha?: string | null;
}

export function formatGradeDeltaLine(
  headHealth: HealthGradeResult,
  baseHealth?: HealthGradeResult | null
): string {
  if (!baseHealth) {
    return `Grade **${headHealth.grade}** (${headHealth.score}/100)`;
  }
  const delta = headHealth.score - baseHealth.score;
  const deltaLabel = delta === 0 ? 'no score change' : delta > 0 ? `+${delta}` : `${delta}`;
  if (baseHealth.grade === headHealth.grade) {
    return `Grade **${headHealth.grade}** (${baseHealth.score} → ${headHealth.score}/100, ${deltaLabel})`;
  }
  return `Grade **${baseHealth.grade} → ${headHealth.grade}** (${baseHealth.score} → ${headHealth.score}/100, ${deltaLabel})`;
}

export function formatPrStickyComment(input: StickyPrCommentInput): string {
  const { prBlast, headHealth, baseHealth, headCycleCount, baseCycleCount, shareUrl, headSha } =
    input;
  const { pr } = prBlast;

  const gradeLine = formatGradeDeltaLine(headHealth, baseHealth);
  const cycleDelta =
    baseCycleCount === undefined || baseCycleCount === null
      ? ''
      : headCycleCount === baseCycleCount
        ? ' (unchanged)'
        : headCycleCount > baseCycleCount
          ? ` (+${headCycleCount - baseCycleCount} new)`
          : ` (${headCycleCount - baseCycleCount})`;

  const lines: string[] = [];
  lines.push(STICKY_COMMENT_MARKER);
  lines.push(`### Repo X-Ray · PR #${pr.number} Blast Radius`);
  lines.push('');

  lines.push(`| Metric | Value |`);
  lines.push(`| --- | --- |`);
  lines.push(`| **Health grade** | ${gradeLine} |`);
  lines.push(
    `| **Changed files** | ${pr.changedFilesCount} total (${prBlast.changedPathsInGraph.length} in code graph${prBlast.isFilesTruncated ? `, truncated to ${prBlast.fetchedFilesCount}` : ''}) |`
  );
  lines.push(
    `| **Affected files** | **${prBlast.totalAffectedCount}** (${prBlast.directAffectedCount} direct · ${prBlast.transitiveAffectedCount} transitive · ${prBlast.highRiskAffectedCount} high-risk) |`
  );
  lines.push(
    `| **Cycles touched** | ${prBlast.cyclesTouched.length === 0 ? 'None' : `**${prBlast.cyclesTouched.length}** (${prBlast.cyclesTouched.map((c) => sanitizeMdText(c.id)).join(', ')})`} · Repo total: ${headCycleCount}${cycleDelta} |`
  );

  if (prBlast.deletedFilesAtRisk.length > 0) {
    const deletedList = prBlast.deletedFilesAtRisk
      .slice(0, 10)
      .map((f) => `\`${sanitizeMdText(f)}\``)
      .join(', ');
    const extra =
      prBlast.deletedFilesAtRisk.length > 10
        ? ` (+${prBlast.deletedFilesAtRisk.length - 10} more)`
        : '';
    lines.push(`| **Deleted files** | ${prBlast.deletedFilesAtRisk.length} source file(s): ${deletedList}${extra} |`);
  }

  if (prBlast.blastRadius.length > 0) {
    lines.push('');
    lines.push('#### Riskiest affected files');
    lines.push('| File | Risk | Hop | Triggered by |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const dep of prBlast.blastRadius.slice(0, 10)) {
      const triggered = dep.triggeredBy
        .slice(0, 3)
        .map((t) => `\`${sanitizeMdText(t)}\``)
        .join(', ');
      const extraTrig = dep.triggeredBy.length > 3 ? ` +${dep.triggeredBy.length - 3}` : '';
      lines.push(
        `| \`${sanitizeMdText(dep.path)}\` | ${dep.riskScore} (${dep.riskLevel}) | ${dep.hopDepth} | ${triggered}${extraTrig} |`
      );
    }
    if (prBlast.blastRadius.length > 10) {
      lines.push(`| … +${prBlast.blastRadius.length - 10} more affected files | | | |`);
    }
  } else if (prBlast.deletedFilesAtRisk.length > 0) {
    lines.push('');
    lines.push(
      '> No remaining files in the base graph directly imported the deleted source file(s), so downstream blast radius is 0.'
    );
  }

  if (prBlast.cyclesTouched.length > 0) {
    lines.push('');
    lines.push('#### Cycles intersecting this PR');
    for (const cycle of prBlast.cyclesTouched) {
      const members = cycle.files.map((f) => `\`${sanitizeMdText(f)}\``).join(' ↔ ');
      lines.push(`- **${sanitizeMdText(cycle.id)}**: ${members}`);
    }
  }

  lines.push('');
  const footerParts: string[] = [];
  if (shareUrl) {
    footerParts.push(`[Inspect in Repo X-Ray](${shareUrl})`);
  }
  if (headSha) {
    footerParts.push(`commit \`${sanitizeMdText(headSha.slice(0, 7))}\``);
  }
  footerParts.push('Static heuristics only — verify before merging.');
  lines.push(`<sub>${footerParts.join(' · ')}</sub>`);

  return lines.join('\n');
}

export interface UpsertCommentParams {
  owner: string;
  repo: string;
  pullNumber: number;
  body: string;
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface UpsertCommentResult {
  action: 'created' | 'updated';
  commentId: number;
  url: string;
}

interface GitHubIssueComment {
  id: number;
  body?: string;
  html_url?: string;
  user?: { login?: string; type?: string } | null;
}

/**
 * Finds an existing PR comment containing STICKY_COMMENT_MARKER and updates it in place
 * (PATCH), or creates a new comment (POST) if none exists. Never posts duplicates.
 */
export async function upsertStickyPrComment(
  params: UpsertCommentParams
): Promise<UpsertCommentResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const apiBase = (params.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${params.token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'repo-xray-action',
  };

  const repoPath = `${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
  let existingId: number | null = null;

  for (let page = 1; page <= 10; page += 1) {
    const listUrl = `${apiBase}/repos/${repoPath}/issues/${params.pullNumber}/comments?per_page=100&page=${page}`;
    const listRes = await fetchFn(listUrl, { headers });
    if (!listRes.ok) {
      throw new Error(
        `GitHub returned HTTP ${listRes.status} while listing PR #${params.pullNumber} comments.`
      );
    }
    const comments = (await listRes.json()) as GitHubIssueComment[];
    const match = comments.find((c) => typeof c.body === 'string' && c.body.includes(STICKY_COMMENT_MARKER));
    if (match) {
      existingId = match.id;
      break;
    }
    if (comments.length < 100) break;
  }

  if (existingId !== null) {
    const updateUrl = `${apiBase}/repos/${repoPath}/issues/comments/${existingId}`;
    const updateRes = await fetchFn(updateUrl, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ body: params.body }),
    });
    if (!updateRes.ok) {
      throw new Error(
        `GitHub returned HTTP ${updateRes.status} while updating sticky comment ${existingId}.`
      );
    }
    const updated = (await updateRes.json()) as GitHubIssueComment;
    return {
      action: 'updated',
      commentId: updated.id,
      url: updated.html_url ?? '',
    };
  }

  const createUrl = `${apiBase}/repos/${repoPath}/issues/${params.pullNumber}/comments`;
  const createRes = await fetchFn(createUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ body: params.body }),
  });
  if (!createRes.ok) {
    throw new Error(
      `GitHub returned HTTP ${createRes.status} while creating comment on PR #${params.pullNumber}.`
    );
  }
  const created = (await createRes.json()) as GitHubIssueComment;
  return {
    action: 'created',
    commentId: created.id,
    url: created.html_url ?? '',
  };
}
