import { z } from 'zod';
import {
  analyzeGitHubRepoTarget,
  buildRateLimitError,
  fetchWithRetry,
  shouldSkipPath,
  type AnalyzeGitHubOptions,
} from './fetch';
import { resolveImportSpecifier } from './graph';
import { detectLanguage } from './parse';
import { analyzeSampleRepo } from './report';
import { SAMPLE_PR_FIXTURE } from './sample';
import { copyReportStores, getReportAuxiliaryFiles } from './sourceStore';
import {
  AnalyzerError,
  type AnalysisReport,
  type CycleGroup,
  type PrTarget,
  type RiskLevel,
} from './types';
import { parseGitHubPrUrl } from './url';

const GitHubPrMetaSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().min(1),
  html_url: z.string().url(),
  state: z.enum(['open', 'closed']),
  merged: z.boolean().optional(),
  user: z.object({ login: z.string().min(1) }).nullable().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  changed_files: z.number().int().nonnegative().optional(),
  base: z.object({
    ref: z.string().min(1),
    sha: z.string().min(1),
    repo: z.object({ full_name: z.string().min(1) }).nullable().optional(),
  }),
  head: z.object({
    ref: z.string().min(1),
    sha: z.string().min(1),
    repo: z
      .object({
        full_name: z.string().min(1),
        private: z.boolean().optional(),
      })
      .nullable()
      .optional(),
  }),
});

const GitHubPrFileSchema = z.object({
  filename: z.string().min(1),
  status: z.enum(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: z.number().int().nonnegative().optional().default(0),
  deletions: z.number().int().nonnegative().optional().default(0),
  previous_filename: z.string().optional(),
});

const GitHubPrFilesSchema = z.array(GitHubPrFileSchema);

export interface PrMetadata {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  author: string;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  headRepoFullName: string;
  headRepoAccessible?: boolean;
  changedFilesCount: number;
  additions: number;
  deletions: number;
}

export interface PrChangedFileInput {
  path: string;
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  previousPath?: string;
}

export interface PrChangedFileReport extends PrChangedFileInput {
  inAnalyzedGraph: boolean;
  mappedGraphPath: string | null;
  deletedAtRisk: boolean;
  riskScore: number | null;
  riskLevel: RiskLevel | null;
  directDependentCount: number;
}

export interface PrBlastDependent {
  path: string;
  hopDepth: number;
  riskScore: number;
  riskLevel: RiskLevel;
  loc: number;
  inDegree: number;
  triggeredBy: string[];
}

export interface PrBlastReport {
  repoFullName: string;
  pr: PrMetadata;
  changedFiles: PrChangedFileReport[];
  changedPathsInGraph: string[];
  deletedFilesAtRisk: string[];
  fetchedFilesCount: number;
  isFilesTruncated: boolean;
  blastRadius: PrBlastDependent[];
  directAffectedCount: number;
  transitiveAffectedCount: number;
  totalAffectedCount: number;
  highRiskAffectedCount: number;
  cyclesTouched: CycleGroup[];
  shareSummaryMarkdown: string;
}

export function computePrBlastRadius(
  report: AnalysisReport,
  pr: PrMetadata,
  prFiles: PrChangedFileInput[]
): PrBlastReport {
  const nodeMap = new Map(report.graph.nodes.map((n) => [n.path, n]));
  const riskMap = new Map(report.riskScores.map((r) => [r.path, r]));

  // Build reverse adjacency map (target -> importers)
  const reverseAdj = new Map<string, Set<string>>();
  for (const node of report.graph.nodes) {
    reverseAdj.set(node.path, new Set());
  }
  for (const edge of report.graph.edges) {
    if (edge.source === edge.target) continue;
    reverseAdj.get(edge.target)?.add(edge.source);
  }

  // Detect any files in the analyzed snapshot whose unresolved local imports still point to a removed PR file
  const removedPaths = new Set(
    prFiles
      .filter((f) => f.status === 'removed' && detectLanguage(f.path) !== null && !shouldSkipPath(f.path))
      .map((f) => f.path)
  );
  const danglingImportersByRemoved = new Map<string, Set<string>>();
  if (removedPaths.size > 0) {
    const auxiliaryFiles = getReportAuxiliaryFiles(report);
    for (const removedPath of removedPaths) {
      danglingImportersByRemoved.set(removedPath, new Set());
      if (!reverseAdj.has(removedPath)) {
        reverseAdj.set(removedPath, new Set());
      }
    }
    for (const node of report.graph.nodes) {
      if (node.unresolvedImports.length === 0) continue;
      for (const spec of node.unresolvedImports) {
        const { resolved } = resolveImportSpecifier(node.path, spec, removedPaths, node.language, {
          auxiliaryFiles,
        });
        if (resolved && removedPaths.has(resolved)) {
          danglingImportersByRemoved.get(resolved)?.add(node.path);
          reverseAdj.get(resolved)?.add(node.path);
        }
      }
    }
  }

  const changedSet = new Set<string>();
  const changedPathsInGraphSet = new Set<string>();
  const deletedFilesAtRisk: string[] = [];

  const changedFiles: PrChangedFileReport[] = prFiles.map((file) => {
    const mappedPath = nodeMap.has(file.path)
      ? file.path
      : file.status === 'renamed' && file.previousPath && nodeMap.has(file.previousPath)
        ? file.previousPath
        : null;

    const inGraph = mappedPath !== null;
    const isRemovedSource =
      file.status === 'removed' && detectLanguage(file.path) !== null && !shouldSkipPath(file.path);

    if (inGraph && mappedPath) {
      changedSet.add(mappedPath);
      changedPathsInGraphSet.add(mappedPath);
    }

    const danglingImporters = isRemovedSource
      ? (danglingImportersByRemoved.get(file.path) ?? new Set<string>())
      : new Set<string>();
    if (danglingImporters.size > 0) {
      // Seed removed file path into reverse-dependency BFS for broken importers
      changedSet.add(file.path);
    }
    if (isRemovedSource) {
      deletedFilesAtRisk.push(file.path);
    }

    const risk = mappedPath ? riskMap.get(mappedPath) : undefined;
    const directDependentCount = inGraph && mappedPath
      ? (reverseAdj.get(mappedPath)?.size ?? 0)
      : danglingImporters.size;

    return {
      ...file,
      inAnalyzedGraph: inGraph,
      mappedGraphPath: mappedPath,
      deletedAtRisk: isRemovedSource,
      riskScore: risk ? risk.score : null,
      riskLevel: risk ? risk.level : null,
      directDependentCount,
    };
  });

  // Multi-source BFS walking reverse dependencies from all changed (and removed-with-importers) files
  const depthMap = new Map<string, number>();
  const triggerMap = new Map<string, Set<string>>();
  const queue: Array<{ path: string; depth: number; origin: string }> = [];

  for (const seed of changedSet) {
    for (const importer of reverseAdj.get(seed) ?? []) {
      if (changedSet.has(importer)) continue;
      if (!triggerMap.has(importer)) triggerMap.set(importer, new Set());
      triggerMap.get(importer)!.add(seed);

      const prevDepth = depthMap.get(importer);
      if (prevDepth === undefined || prevDepth > 1) {
        depthMap.set(importer, 1);
        queue.push({ path: importer, depth: 1, origin: seed });
      }
    }
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head]!;
    head += 1;

    for (const importer of reverseAdj.get(current.path) ?? []) {
      if (changedSet.has(importer)) continue;
      if (!triggerMap.has(importer)) triggerMap.set(importer, new Set());
      triggerMap.get(importer)!.add(current.origin);

      const nextDepth = current.depth + 1;
      const prevDepth = depthMap.get(importer);
      if (prevDepth === undefined || nextDepth < prevDepth) {
        depthMap.set(importer, nextDepth);
        queue.push({ path: importer, depth: nextDepth, origin: current.origin });
      }
    }
  }

  const blastRadius: PrBlastDependent[] = [];
  for (const [path, hopDepth] of depthMap.entries()) {
    const node = nodeMap.get(path);
    const risk = riskMap.get(path);
    if (!node || !risk) continue;
    blastRadius.push({
      path,
      hopDepth,
      riskScore: risk.score,
      riskLevel: risk.level,
      loc: node.loc,
      inDegree: node.inDegree,
      triggeredBy: Array.from(triggerMap.get(path) ?? []).sort(),
    });
  }

  blastRadius.sort(
    (a, b) => b.riskScore - a.riskScore || a.hopDepth - b.hopDepth || a.path.localeCompare(b.path)
  );

  const affectedAndChanged = new Set<string>([
    ...changedPathsInGraphSet,
    ...blastRadius.map((b) => b.path),
  ]);
  const cyclesTouched = report.cycles.filter((c) =>
    c.files.some((file) => affectedAndChanged.has(file))
  );

  const directAffectedCount = blastRadius.filter((d) => d.hopDepth === 1).length;
  const transitiveAffectedCount = blastRadius.filter((d) => d.hopDepth > 1).length;
  const highRiskAffectedCount = blastRadius.filter((d) => d.riskLevel === 'high').length;
  const changedPathsInGraph = Array.from(changedPathsInGraphSet).sort();
  const isFilesTruncated = pr.changedFilesCount > prFiles.length || prFiles.length >= 300 && pr.changedFilesCount > 300;

  const preliminary: Omit<PrBlastReport, 'shareSummaryMarkdown'> = {
    repoFullName: report.repo.fullName,
    pr,
    changedFiles,
    changedPathsInGraph,
    deletedFilesAtRisk: deletedFilesAtRisk.sort(),
    fetchedFilesCount: prFiles.length,
    isFilesTruncated,
    blastRadius,
    directAffectedCount,
    transitiveAffectedCount,
    totalAffectedCount: blastRadius.length,
    highRiskAffectedCount,
    cyclesTouched,
  };

  return {
    ...preliminary,
    shareSummaryMarkdown: formatPrBlastMarkdown(preliminary),
  };
}

function escapeMdLinkText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/\r?\n/g, ' ');
}

export function formatPrBlastMarkdown(
  blast: Omit<PrBlastReport, 'shareSummaryMarkdown'>,
  shareUrl?: string
): string {
  const { pr } = blast;
  const lines: string[] = [];
  lines.push(`### Repo X-Ray · PR #${pr.number} Blast Radius`);
  lines.push(`**PR:** [${escapeMdLinkText(pr.title)}](${pr.url}) (\`${pr.headBranch}\` → \`${pr.baseBranch}\`)`);
  lines.push('');
  lines.push(
    `- **Changed files:** ${pr.changedFilesCount} total PR ${pr.changedFilesCount === 1 ? 'file' : 'files'} (${blast.changedPathsInGraph.length} in code graph${blast.isFilesTruncated ? `; file list truncated to first ${blast.fetchedFilesCount}` : ''})`
  );
  if (blast.deletedFilesAtRisk.length > 0) {
    lines.push(
      `- **Removed source files (dependents at risk):** ${blast.deletedFilesAtRisk.map((f) => `\`${f}\``).join(', ')}`
    );
  }
  lines.push(
    `- **Blast radius:** **${blast.totalAffectedCount}** dependent ${blast.totalAffectedCount === 1 ? 'file' : 'files'} affected (${blast.directAffectedCount} direct · ${blast.transitiveAffectedCount} transitive · ${blast.highRiskAffectedCount} high-risk)`
  );
  lines.push(
    `- **Cycles touched:** ${blast.cyclesTouched.length === 0 ? 'None' : `${blast.cyclesTouched.length} (${blast.cyclesTouched.map((c) => c.id).join(', ')})`}`
  );

  if (blast.blastRadius.length > 0) {
    lines.push('');
    lines.push('| Affected file | Risk | Hop | Triggered by |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const dep of blast.blastRadius.slice(0, 12)) {
      lines.push(
        `| \`${dep.path}\` | ${dep.riskScore} (${dep.riskLevel}) | ${dep.hopDepth} | ${dep.triggeredBy.map((t) => `\`${t}\``).join(', ')} |`
      );
    }
    if (blast.blastRadius.length > 12) {
      lines.push(`| … +${blast.blastRadius.length - 12} more files | | | |`);
    }
  }

  if (blast.cyclesTouched.length > 0) {
    lines.push('');
    lines.push('**Circular dependencies intersecting this PR:**');
    for (const cycle of blast.cyclesTouched) {
      lines.push(`- **${cycle.id}**: ${cycle.files.map((f) => `\`${f}\``).join(' ↔ ')}`);
    }
  }

  if (shareUrl) {
    lines.push('');
    lines.push(`[Inspect interactive PR blast graph in Repo X-Ray](${shareUrl})`);
  }

  return lines.join('\n');
}

export function buildSamplePrBlastReport(): {
  report: AnalysisReport;
  prBlast: PrBlastReport;
} {
  const report = analyzeSampleRepo();
  const prReport: AnalysisReport = {
    ...report,
    repo: {
      ...report.repo,
      sourceKind: 'github-pr',
    },
  };
  copyReportStores(report, prReport);
  const prBlast = computePrBlastRadius(prReport, SAMPLE_PR_FIXTURE.meta, SAMPLE_PR_FIXTURE.files);
  return { report: prReport, prBlast };
}

export async function analyzeGitHubPr(
  rawPrInput: string | PrTarget,
  options: AnalyzeGitHubOptions = {}
): Promise<{ report: AnalysisReport; prBlast: PrBlastReport }> {
  const { signal, onProgress } = options;
  const trimmedToken = options.token?.trim() ?? '';
  const hasToken = trimmedToken.length > 0;

  onProgress?.({ phase: 'validating', message: 'Validating GitHub Pull Request URL...' });

  const target: PrTarget | null =
    typeof rawPrInput === 'string' ? parseGitHubPrUrl(rawPrInput) : rawPrInput;

  if (!target) {
    throw new AnalyzerError(
      'INVALID_URL',
      'Enter a valid GitHub PR URL (https://github.com/owner/repo/pull/123) or owner/repo#123.'
    );
  }

  const apiHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (hasToken) {
    apiHeaders.Authorization = `Bearer ${trimmedToken}`;
  }

  onProgress?.({
    phase: 'metadata',
    message: `Fetching PR #${target.pullNumber} metadata for ${target.owner}/${target.repo}...`,
  });

  const prUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.pullNumber}`;
  const prResponse = await fetchWithRetry(prUrl, {
    headers: apiHeaders,
    signal,
    hasToken,
    isApi: true,
  });

  if (prResponse.status === 404) {
    throw new AnalyzerError(
      'NOT_FOUND_OR_PRIVATE',
      `Pull request #${target.pullNumber} in "${target.owner}/${target.repo}" was not found or is private.`,
      { status: 404 }
    );
  }
  if (prResponse.status === 401) {
    throw new AnalyzerError(
      'HTTP_ERROR',
      'GitHub rejected the session token (HTTP 401). Clear or update the token and try again.',
      { status: 401 }
    );
  }
  if (prResponse.status === 403) {
    throw buildRateLimitError(prResponse, hasToken);
  }
  if (!prResponse.ok) {
    throw new AnalyzerError(
      'HTTP_ERROR',
      `GitHub returned HTTP ${prResponse.status} while loading PR #${target.pullNumber}.`,
      { status: prResponse.status }
    );
  }

  let rawPrJson: unknown;
  try {
    rawPrJson = await prResponse.json();
  } catch (err) {
    throw new AnalyzerError(
      'INVALID_RESPONSE',
      'GitHub returned malformed JSON for PR metadata.',
      { cause: err }
    );
  }

  const parsedMeta = GitHubPrMetaSchema.safeParse(rawPrJson);
  if (!parsedMeta.success) {
    throw new AnalyzerError(
      'INVALID_RESPONSE',
      'GitHub pull request metadata did not match the expected schema.'
    );
  }

  const meta = parsedMeta.data;

  // Fetch up to 3 pages (300 files) of changed PR files
  onProgress?.({
    phase: 'tree',
    message: `Loading changed files for PR #${target.pullNumber}...`,
  });

  const collectedFiles: PrChangedFileInput[] = [];
  for (let page = 1; page <= 3; page += 1) {
    const filesUrl = `${prUrl}/files?per_page=100&page=${page}`;
    const filesRes = await fetchWithRetry(filesUrl, {
      headers: apiHeaders,
      signal,
      hasToken,
      isApi: true,
    });

    if (filesRes.status === 403) {
      throw buildRateLimitError(filesRes, hasToken);
    }
    if (!filesRes.ok) {
      throw new AnalyzerError(
        'HTTP_ERROR',
        `GitHub returned HTTP ${filesRes.status} while loading changed files for PR #${target.pullNumber}.`,
        { status: filesRes.status }
      );
    }

    let rawFilesJson: unknown;
    try {
      rawFilesJson = await filesRes.json();
    } catch (err) {
      throw new AnalyzerError(
        'INVALID_RESPONSE',
        'GitHub returned malformed JSON for PR changed files.',
        { cause: err }
      );
    }

    const parsedFiles = GitHubPrFilesSchema.safeParse(rawFilesJson);
    if (!parsedFiles.success) {
      throw new AnalyzerError(
        'INVALID_RESPONSE',
        'GitHub PR files list did not match the expected schema.'
      );
    }

    for (const item of parsedFiles.data) {
      collectedFiles.push({
        path: item.filename,
        status: item.status,
        additions: item.additions,
        deletions: item.deletions,
        previousPath: item.previous_filename,
      });
    }

    if (parsedFiles.data.length < 100) break;
  }

  // Analyze the PR head repository snapshot if public, falling back to base branch if deleted/private fork
  const headFull = meta.head.repo?.full_name;
  const headParts = headFull && !meta.head.repo?.private ? headFull.split('/') : null;
  const useHeadRepo = Boolean(headParts && headParts.length === 2 && headParts[0] && headParts[1]);

  let headRepoAccessible = false;
  let report: AnalysisReport;
  if (useHeadRepo) {
    try {
      report = await analyzeGitHubRepoTarget(
        {
          owner: headParts![0]!,
          repo: headParts![1]!,
          branch: meta.head.sha,
        },
        {
          token: options.token,
          signal,
          onProgress,
          sourceKind: 'github-pr',
        }
      );
      headRepoAccessible = true;
    } catch (err) {
      if (err instanceof AnalyzerError && err.code === 'NOT_FOUND_OR_PRIVATE') {
        report = await analyzeGitHubRepoTarget(
          {
            owner: target.owner,
            repo: target.repo,
            branch: meta.base.ref,
          },
          {
            token: options.token,
            signal,
            onProgress,
            sourceKind: 'github-pr',
          }
        );
      } else {
        throw err;
      }
    }
  } else {
    report = await analyzeGitHubRepoTarget(
      {
        owner: target.owner,
        repo: target.repo,
        branch: meta.base.ref,
      },
      {
        token: options.token,
        signal,
        onProgress,
        sourceKind: 'github-pr',
      }
    );
  }

  const prMetadata: PrMetadata = {
    number: meta.number,
    title: meta.title,
    url: meta.html_url,
    state: meta.merged ? 'merged' : meta.state,
    author: meta.user?.login ?? 'unknown',
    baseBranch: meta.base.ref,
    headBranch: meta.head.ref,
    headSha: meta.head.sha,
    headRepoFullName: headFull ?? `${target.owner}/${target.repo}`,
    headRepoAccessible,
    changedFilesCount: meta.changed_files ?? collectedFiles.length,
    additions: meta.additions ?? collectedFiles.reduce((sum, f) => sum + f.additions, 0),
    deletions: meta.deletions ?? collectedFiles.reduce((sum, f) => sum + f.deletions, 0),
  };

  // Preserve base repo slug for consistent PR identification even on forks
  const normalizedReport: AnalysisReport = {
    ...report,
    repo: {
      ...report.repo,
      owner: target.owner,
      name: target.repo,
      fullName: `${target.owner}/${target.repo}`,
      analyzedBranch: meta.head.ref,
      sourceKind: 'github-pr',
    },
  };
  copyReportStores(report, normalizedReport);

  const prBlast = computePrBlastRadius(normalizedReport, prMetadata, collectedFiles);
  return { report: normalizedReport, prBlast };
}
