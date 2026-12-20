import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { computeRepoHealthGrade } from '../../../src/analyzer/exports';
import { analyzeGitHubRepoTarget } from '../../../src/analyzer/fetch';
import { computeImpactAnalysis } from '../../../src/analyzer/impact';
import { analyzeKnipLite } from '../../../src/analyzer/knip';
import { checkOsvVulnerabilities, type OsvAuditResult } from '../../../src/analyzer/osv';
import { analyzeGitHubPr } from '../../../src/analyzer/pr';
import { AnalyzerError, type AnalysisReport } from '../../../src/analyzer/types';
import { formatRepoSlug, parseGitHubPrUrl, parseGitHubRepoUrl } from '../../../src/analyzer/url';
import mcpPackageJson from '../package.json';

export const MCP_SERVER_VERSION: string = mcpPackageJson.version;

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_CACHE_ENTRIES = 50;

const OwnerSchema = z
  .string()
  .trim()
  .min(1, 'owner is required')
  .max(100, 'owner is too long')
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/, 'Invalid GitHub owner name');

const RepoSchema = z
  .string()
  .trim()
  .min(1, 'repo is required')
  .max(100, 'repo is too long')
  .regex(/^[A-Za-z0-9._-]{1,100}$/, 'Invalid GitHub repository name')
  .refine((val) => val !== '.' && val !== '..', 'Invalid GitHub repository name');

const BranchSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]{1,200}$/, 'Invalid branch name')
  .refine(
    (b) => !b.includes('..') && !b.startsWith('/') && !b.endsWith('/'),
    'Invalid branch name'
  );

const FilePathSchema = z
  .string()
  .trim()
  .min(1, 'path is required')
  .max(400, 'path is too long')
  .refine((p) => !p.includes('\0') && !p.includes('..'), 'Invalid repository file path');

export interface RepoReportCacheEntry {
  report: AnalysisReport;
  cachedAt: number;
}

export class RepoReportCache {
  private readonly store = new Map<string, RepoReportCacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: { ttlMs?: number; maxEntries?: number } = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  }

  get(key: string): AnalysisReport | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > this.ttlMs) {
      this.store.delete(key);
      return null;
    }
    // Refresh insertion order for simple LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.report;
  }

  set(key: string, report: AnalysisReport): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { report, cachedAt: Date.now() });
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export interface RepoXrayMcpOptions {
  /** Optional GitHub token getter or string; never logged or exposed in tool outputs. */
  token?: string | (() => string | undefined);
  cache?: RepoReportCache;
  includeOsvByDefault?: boolean;
}

function resolveToken(option?: string | (() => string | undefined)): string | undefined {
  const raw = typeof option === 'function' ? option() : option;
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeErrorMessage(err: unknown, token?: string): string {
  let msg =
    err instanceof AnalyzerError
      ? err.message
      : err instanceof Error
        ? err.message
        : String(err);

  if (token && token.length > 4) {
    msg = msg.split(token).join('[REDACTED]');
  }
  return msg;
}

function buildToolResponse<T extends Record<string, unknown>>(
  summary: string,
  data: T
): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: `${summary}\n\n${JSON.stringify(data, null, 2)}`,
      },
    ],
    structuredContent: data,
  };
}

function buildToolError(message: string, code?: string): CallToolResult {
  const payload = code ? { error: code, message } : { error: 'TOOL_ERROR', message };
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: `${message}\n\n${JSON.stringify(payload, null, 2)}`,
      },
    ],
  };
}

function resolveTargetRepoInput(owner: string, repo: string, branch?: string) {
  const o = OwnerSchema.parse(owner);
  const r = RepoSchema.parse(repo).replace(/\.git$/i, '');
  const b = branch !== undefined && branch.trim() !== '' ? BranchSchema.parse(branch) : undefined;
  const slug = b ? `${o}/${r}/tree/${b}` : `${o}/${r}`;
  return parseGitHubRepoUrl(slug);
}

async function getOrFetchRepoReport(
  owner: string,
  repo: string,
  branch: string | undefined,
  cache: RepoReportCache,
  token?: string
): Promise<{ report: AnalysisReport; cached: boolean }> {
  const target = resolveTargetRepoInput(owner, repo, branch);
  const normalizedKey = formatRepoSlug({
    owner: target.owner.toLowerCase(),
    repo: target.repo.toLowerCase(),
    branch: target.branch,
  });

  const cachedReport = cache.get(normalizedKey);
  if (cachedReport) {
    return { report: cachedReport, cached: true };
  }

  const report = await analyzeGitHubRepoTarget(target, { token });
  cache.set(normalizedKey, report);
  if (!target.branch) {
    const resolvedKey = formatRepoSlug({
      owner: report.repo.owner.toLowerCase(),
      repo: report.repo.name.toLowerCase(),
      branch: report.repo.analyzedBranch,
    });
    cache.set(resolvedKey, report);
  }
  return { report, cached: false };
}

function normalizeRepoRelativePath(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function matchFilePathInReport(report: AnalysisReport, requestedPath: string): string | null {
  const clean = normalizeRepoRelativePath(requestedPath);
  const nodePaths = report.graph.nodes.map((n) => n.path);
  if (nodePaths.includes(clean)) return clean;
  const lower = clean.toLowerCase();
  const caseExact = nodePaths.find((p) => p.toLowerCase() === lower);
  if (caseExact) return caseExact;
  const suffixMatches = nodePaths.filter((p) => p.toLowerCase().endsWith(`/${lower}`));
  if (suffixMatches.length === 1) return suffixMatches[0]!;
  return null;
}

export interface RepoXrayToolHandlers {
  analyzeRepo: (args: { owner: string; repo: string; branch?: string }) => Promise<CallToolResult>;
  prBlastRadius: (args: { pr_url: string }) => Promise<CallToolResult>;
  fileImpact: (args: {
    owner: string;
    repo: string;
    path: string;
    branch?: string;
  }) => Promise<CallToolResult>;
  unusedAudit: (args: {
    owner: string;
    repo: string;
    branch?: string;
    include_osv?: boolean;
  }) => Promise<CallToolResult>;
}

export function createRepoXrayToolHandlers(
  options: RepoXrayMcpOptions = {}
): RepoXrayToolHandlers {
  const cache = options.cache ?? new RepoReportCache();
  const includeOsvDefault = options.includeOsvByDefault ?? true;

  return {
    async analyzeRepo({ owner, repo, branch }) {
      const token = resolveToken(options.token);
      try {
        const { report, cached } = await getOrFetchRepoReport(owner, repo, branch, cache, token);
        const health = computeRepoHealthGrade(report);
        const riskByPath = new Map(report.riskScores.map((r) => [r.path, r]));

        const structured = {
          repo: report.repo.fullName,
          branch: report.repo.analyzedBranch,
          url: report.repo.url,
          grade: health.grade,
          score: health.score,
          cached,
          isPartial: report.isPartial,
          summary: {
            analyzedFiles: report.summary.analyzedFiles,
            totalTreeFiles: report.summary.totalTreeFiles,
            skippedFiles: report.summary.skippedFiles,
            totalEdges: report.summary.totalEdges,
            totalLoc: report.summary.totalLoc,
            cycleCount: report.summary.cycleCount,
            filesInCycles: report.summary.filesInCycles,
            deadCodeCandidateCount: report.summary.deadCodeCandidateCount,
            entryPointCount: report.summary.entryPointCount,
            highRiskCount: report.summary.highRiskCount,
            mediumRiskCount: report.summary.mediumRiskCount,
            lowRiskCount: report.summary.lowRiskCount,
            averageRiskScore: report.summary.averageRiskScore,
            languages: report.summary.languages,
          },
          cycles: report.cycles.slice(0, 15).map((c) => ({
            id: c.id,
            files: c.files,
            isSelfLoop: c.isSelfLoop,
          })),
          deadCandidates: report.deadCodeCandidates.slice(0, 20).map((d) => ({
            path: d.path,
            loc: d.loc,
            complexity: d.complexity,
          })),
          riskiestFiles: report.riskScores.slice(0, 15).map((r) => {
            const node = report.graph.nodes.find((n) => n.path === r.path);
            return {
              path: r.path,
              score: r.score,
              level: r.level,
              loc: node?.loc ?? 0,
              inDegree: node?.inDegree ?? 0,
              outDegree: node?.outDegree ?? 0,
              isCycleMember: node?.isCycleMember ?? false,
            };
          }),
          readingOrder: report.onboardingOrder.slice(0, 12).map((step) => ({
            rank: step.rank,
            path: step.path,
            role: step.role,
            riskScore: riskByPath.get(step.path)?.score ?? 0,
            reason: step.reason,
          })),
          notices: report.notices,
        };

        const cycleWord = report.summary.cycleCount === 1 ? 'cycle' : 'cycles';
        const humanSummary = `${report.repo.fullName}@${report.repo.analyzedBranch}: Grade ${health.grade} (${health.score}/100) — ${report.summary.analyzedFiles} files, ${report.summary.totalEdges} edges, ${report.summary.cycleCount} ${cycleWord}, ${report.summary.deadCodeCandidateCount} dead candidates, ${report.summary.highRiskCount} high-risk files.${cached ? ' (cached)' : ''}`;

        return buildToolResponse(humanSummary, structured);
      } catch (err) {
        const code = err instanceof AnalyzerError ? err.code : 'INVALID_INPUT';
        return buildToolError(sanitizeErrorMessage(err, token), code);
      }
    },

    async prBlastRadius({ pr_url }) {
      const token = resolveToken(options.token);
      try {
        const target = parseGitHubPrUrl(pr_url);
        if (!target) {
          throw new AnalyzerError(
            'INVALID_URL',
            'Enter a valid public GitHub Pull Request URL (https://github.com/owner/repo/pull/123) or owner/repo#123.'
          );
        }

        const { report, prBlast } = await analyzeGitHubPr(target, { token });
        const health = computeRepoHealthGrade(report);

        const structured = {
          repo: prBlast.repoFullName,
          pr: {
            number: prBlast.pr.number,
            title: prBlast.pr.title,
            url: prBlast.pr.url,
            state: prBlast.pr.state,
            baseBranch: prBlast.pr.baseBranch,
            headBranch: prBlast.pr.headBranch,
            changedFilesCount: prBlast.pr.changedFilesCount,
            additions: prBlast.pr.additions,
            deletions: prBlast.pr.deletions,
          },
          health: {
            grade: health.grade,
            score: health.score,
          },
          isFilesTruncated: prBlast.isFilesTruncated,
          changedPathsInGraph: prBlast.changedPathsInGraph,
          deletedFilesAtRisk: prBlast.deletedFilesAtRisk,
          summary: {
            totalAffectedCount: prBlast.totalAffectedCount,
            directAffectedCount: prBlast.directAffectedCount,
            transitiveAffectedCount: prBlast.transitiveAffectedCount,
            highRiskAffectedCount: prBlast.highRiskAffectedCount,
            cyclesTouchedCount: prBlast.cyclesTouched.length,
          },
          cyclesTouched: prBlast.cyclesTouched.map((c) => ({
            id: c.id,
            files: c.files,
          })),
          blastRadius: prBlast.blastRadius.slice(0, 40).map((dep) => ({
            path: dep.path,
            hopDepth: dep.hopDepth,
            riskScore: dep.riskScore,
            riskLevel: dep.riskLevel,
            inDegree: dep.inDegree,
            triggeredBy: dep.triggeredBy,
          })),
        };

        const humanSummary = `PR #${prBlast.pr.number} (${prBlast.repoFullName}): ${prBlast.totalAffectedCount} affected dependents (${prBlast.directAffectedCount} direct, ${prBlast.transitiveAffectedCount} transitive, ${prBlast.highRiskAffectedCount} high-risk) across ${prBlast.changedPathsInGraph.length}/${prBlast.pr.changedFilesCount} changed files; ${prBlast.cyclesTouched.length} cycles touched.`;

        return buildToolResponse(humanSummary, structured);
      } catch (err) {
        const code = err instanceof AnalyzerError ? err.code : 'INVALID_INPUT';
        return buildToolError(sanitizeErrorMessage(err, token), code);
      }
    },

    async fileImpact({ owner, repo, path: requestedPath, branch }) {
      const token = resolveToken(options.token);
      try {
        const cleanReqPath = FilePathSchema.parse(requestedPath);
        const { report, cached } = await getOrFetchRepoReport(owner, repo, branch, cache, token);
        const resolvedPath = matchFilePathInReport(report, cleanReqPath);

        if (!resolvedPath) {
          const suggestions = report.graph.nodes
            .map((n) => n.path)
            .filter((p) => p.toLowerCase().includes(normalizeRepoRelativePath(cleanReqPath).toLowerCase()))
            .slice(0, 5);
          const hint =
            suggestions.length > 0 ? ` Matching paths: ${suggestions.join(', ')}.` : '';
          return buildToolError(
            `File "${cleanReqPath}" was not found in the analyzed code graph of ${report.repo.fullName} (${report.summary.analyzedFiles} files analyzed).${hint}`,
            'FILE_NOT_FOUND'
          );
        }

        const impact = computeImpactAnalysis(resolvedPath, report.graph, report.riskScores);
        const targetRisk = report.riskScores.find((r) => r.path === resolvedPath);

        const structured = {
          repo: report.repo.fullName,
          branch: report.repo.analyzedBranch,
          cached,
          targetPath: impact.targetPath,
          targetRiskScore: targetRisk?.score ?? 0,
          targetRiskLevel: targetRisk?.level ?? 'low',
          affectedCount: impact.affectedCount,
          directCount: impact.directCount,
          transitiveCount: impact.transitiveCount,
          highRiskAffectedCount: impact.highRiskAffectedCount,
          dependents: impact.dependents.slice(0, 50),
        };

        const humanSummary = `${impact.targetPath} in ${report.repo.fullName}: changing this file affects ${impact.affectedCount} files (${impact.directCount} direct, ${impact.transitiveCount} transitive, ${impact.highRiskAffectedCount} high-risk).`;

        return buildToolResponse(humanSummary, structured);
      } catch (err) {
        const code = err instanceof AnalyzerError ? err.code : 'INVALID_INPUT';
        return buildToolError(sanitizeErrorMessage(err, token), code);
      }
    },

    async unusedAudit({ owner, repo, branch, include_osv }) {
      const token = resolveToken(options.token);
      try {
        const { report, cached } = await getOrFetchRepoReport(owner, repo, branch, cache, token);
        const knip = analyzeKnipLite(report);

        let osv: OsvAuditResult | null = null;
        const shouldCheckOsv = include_osv ?? includeOsvDefault;
        if (shouldCheckOsv && knip.packageManifestFound && knip.declaredDependencies.length > 0) {
          osv = await checkOsvVulnerabilities(knip.declaredDependencies);
        }

        const structured = {
          repo: report.repo.fullName,
          branch: report.repo.analyzedBranch,
          cached,
          packageManifestFound: knip.packageManifestFound,
          packageName: knip.packageName,
          summary: {
            totalExportsChecked: knip.totalExportsChecked,
            unusedExportCount: knip.unusedExports.length,
            unusedDependencyCount: knip.unusedDependencies.length,
            unusedDevDependencyCount: knip.unusedDevDependencies.length,
            unlistedPackageCount: knip.unlistedPackages.length,
          },
          unusedExports: knip.unusedExports.slice(0, 50),
          unusedDependencies: knip.unusedDependencies.map((d) => ({
            name: d.name,
            declaredVersion: d.declaredVersion,
          })),
          unusedDevDependencies: knip.unusedDevDependencies.map((d) => ({
            name: d.name,
            declaredVersion: d.declaredVersion,
          })),
          unlistedPackages: knip.unlistedPackages.slice(0, 30),
          osv: osv
            ? {
                status: osv.status,
                checkedCount: osv.checkedCount,
                vulnerablePackageCount: osv.vulnerablePackageCount,
                caveat:
                  'Checked against declared minimum semver in package.json; lockfile not read — advisories may already be patched.',
                vulnerablePackages: Object.values(osv.vulnerabilitiesByPackage).map((pkg) => ({
                  packageName: pkg.packageName,
                  checkedVersion: pkg.checkedVersion,
                  vulnerabilities: pkg.vulnerabilities.map((v) => ({
                    id: v.id,
                    summary: v.summary,
                    aliases: v.aliases,
                    url: v.url,
                  })),
                })),
              }
            : null,
          heuristicNotes: knip.heuristicNotes,
        };

        const osvText = osv
          ? osv.status === 'checked'
            ? `OSV: ${osv.vulnerablePackageCount}/${osv.checkedCount} packages with advisories.`
            : `OSV: ${osv.status}.`
          : 'OSV check skipped.';

        const humanSummary = `${report.repo.fullName} audit: ${knip.unusedExports.length} unused exports (of ${knip.totalExportsChecked} checked), ${knip.unusedDependencies.length} unused deps, ${knip.unusedDevDependencies.length} unused devDeps, ${knip.unlistedPackages.length} unlisted packages. ${osvText}`;

        return buildToolResponse(humanSummary, structured);
      } catch (err) {
        const code = err instanceof AnalyzerError ? err.code : 'INVALID_INPUT';
        return buildToolError(sanitizeErrorMessage(err, token), code);
      }
    },
  };
}

export function createRepoXrayMcpServer(options: RepoXrayMcpOptions = {}): McpServer {
  const server = new McpServer({
    name: 'repo-xray-mcp',
    version: MCP_SERVER_VERSION,
  });

  const handlers = createRepoXrayToolHandlers(options);
  const readOnlyHints = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  } as const;

  server.registerTool(
    'analyze_repo',
    {
      title: 'Analyze GitHub Repository',
      description:
        'Analyze a public GitHub repository dependency graph, circular imports (Tarjan SCC), dead-code candidates, riskiest files, health grade, and onboarding reading order.',
      inputSchema: {
        owner: OwnerSchema.describe('GitHub repository owner/org (e.g. "anmolbytedev")'),
        repo: RepoSchema.describe('GitHub repository name (e.g. "repo-xray")'),
        branch: BranchSchema.optional().describe('Optional branch name; defaults to repository default branch'),
      },
      annotations: readOnlyHints,
    },
    (args) => handlers.analyzeRepo(args)
  );

  server.registerTool(
    'pr_blast_radius',
    {
      title: 'Analyze PR Blast Radius',
      description:
        'Analyze a public GitHub Pull Request and compute its downstream blast radius (affected dependents ranked by risk, hop depth, deleted files at risk, and cycles touched).',
      inputSchema: {
        pr_url: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .describe('GitHub PR URL (https://github.com/owner/repo/pull/123) or owner/repo#123'),
      },
      annotations: readOnlyHints,
    },
    (args) => handlers.prBlastRadius(args)
  );

  server.registerTool(
    'file_impact',
    {
      title: 'Analyze File Change Impact',
      description:
        'Compute transitive reverse-dependency impact for a specific file path in a public GitHub repository, ranked by risk score and hop depth.',
      inputSchema: {
        owner: OwnerSchema.describe('GitHub repository owner/org'),
        repo: RepoSchema.describe('GitHub repository name'),
        path: FilePathSchema.describe('Repository-relative file path (e.g. "src/analyzer/graph.ts")'),
        branch: BranchSchema.optional().describe('Optional branch name'),
      },
      annotations: readOnlyHints,
    },
    (args) => handlers.fileImpact(args)
  );

  server.registerTool(
    'unused_audit',
    {
      title: 'Audit Unused Exports, Dependencies & OSV',
      description:
        'Run a Knip-lite audit (unused exports, unused dependencies/devDependencies, unlisted imports) and optional OSV.dev vulnerability summary on a public GitHub repository.',
      inputSchema: {
        owner: OwnerSchema.describe('GitHub repository owner/org'),
        repo: RepoSchema.describe('GitHub repository name'),
        branch: BranchSchema.optional().describe('Optional branch name'),
        include_osv: z
          .boolean()
          .optional()
          .describe('Query api.osv.dev against declared package.json versions (defaults to true)'),
      },
      annotations: readOnlyHints,
    },
    (args) => handlers.unusedAudit(args)
  );

  return server;
}
