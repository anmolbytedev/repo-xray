import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  GitPullRequest,
  Link2,
  Package,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  BOUNDARY_PRESETS,
  type BoundaryPresetId,
  type BoundaryReport,
} from '../analyzer/boundaries';
import type { KnipLiteReport } from '../analyzer/knip';
import { buildOsvBatchQueries, type OsvAuditResult } from '../analyzer/osv';
import { formatPrBlastMarkdown, type PrBlastReport } from '../analyzer/pr';
import type { RiskLevel } from '../analyzer/types';

function riskTextColor(level: RiskLevel): string {
  if (level === 'high') return 'text-[var(--risk-high)]';
  if (level === 'medium') return 'text-[var(--risk-med)]';
  return 'text-[var(--risk-low)]';
}

interface PrBlastSectionProps {
  repoFullName: string;
  isSample: boolean;
  isLocal: boolean;
  prBlast: PrBlastReport | null;
  prLoading: boolean;
  highlightPrInGraph: boolean;
  onToggleHighlightPr: () => void;
  onAnalyzePr: (rawInput: string) => void;
  onLoadSamplePr: () => void;
  onSelectFile: (path: string) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function PrBlastSection({
  repoFullName,
  isSample,
  isLocal,
  prBlast,
  prLoading,
  highlightPrInGraph,
  onToggleHighlightPr,
  onAnalyzePr,
  onLoadSamplePr,
  onSelectFile,
  onToast,
}: PrBlastSectionProps) {
  const [prInput, setPrInput] = useState('');
  const [copiedSummary, setCopiedSummary] = useState(false);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = prInput.trim();
    if (!trimmed) return;
    // Allow plain PR numbers like "42" or "#42" when viewing a GitHub repo
    if (/^#?\d+$/.test(trimmed)) {
      const num = trimmed.replace(/^#/, '');
      if (isSample && num === '42') {
        onLoadSamplePr();
        return;
      }
      if (!isLocal && !isSample) {
        onAnalyzePr(`${repoFullName}#${num}`);
        return;
      }
    }
    onAnalyzePr(trimmed);
  };

  const handleCopySummary = async () => {
    if (!prBlast) return;
    const shareUrl = typeof window !== 'undefined' ? window.location.href : undefined;
    const md = formatPrBlastMarkdown(prBlast, shareUrl);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 1800);
      onToast('Copied PR blast summary');
    } catch {
      onToast('Clipboard access failed — unable to copy PR summary.', true);
    }
  };

  return (
    <div className="space-y-5">
      {/* PR Lookup / Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div>
          <h3 className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
            <GitPullRequest className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <span>Pull Request Blast Radius</span>
          </h3>
          <p className="mt-1 text-xs text-[var(--muted)]">
            Fetch changed files from any public GitHub PR, walk reverse dependencies across the graph,
            and rank affected modules by risk and touched cycles.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label htmlFor="pr-lookup-input" className="sr-only">
            GitHub PR URL or number
          </label>
          <input
            id="pr-lookup-input"
            type="text"
            value={prInput}
            onChange={(e) => setPrInput(e.target.value)}
            placeholder={
              isSample || isLocal
                ? 'https://github.com/owner/repo/pull/123'
                : `${repoFullName}#123 or PR URL`
            }
            spellCheck={false}
            className="h-10 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 font-mono text-xs text-[var(--text)] placeholder:font-sans placeholder:text-[var(--muted)] focus:border-[var(--accent)] sm:h-8 sm:w-72 sm:flex-initial"
          />
          <button
            type="submit"
            disabled={prLoading || !prInput.trim()}
            className="h-10 shrink-0 whitespace-nowrap rounded-md bg-[var(--btn-primary-bg)] px-3.5 text-xs font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50 sm:h-8"
          >
            {prLoading ? 'Analyzing PR...' : 'Analyze PR'}
          </button>
          {isSample && (
            <button
              type="button"
              onClick={onLoadSamplePr}
              className="h-10 shrink-0 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--raised)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--accent)] sm:h-8"
            >
              Sample PR #42
            </button>
          )}
        </form>
      </div>

      {!prBlast ? (
        <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-4 py-6 text-center">
          <p className="text-xs font-medium text-[var(--text)]">
            No pull request loaded for this workspace yet.
          </p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            Paste a GitHub PR link above (for example{' '}
            <span className="font-mono text-[var(--text)]">owner/repo#123</span>)
            {isSample ? ' or preview the built-in Sample PR #42 fixture.' : '.'}
          </p>
          {isSample && (
            <button
              type="button"
              onClick={onLoadSamplePr}
              className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 text-xs font-medium text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--raised)]"
            >
              <GitPullRequest className="h-3.5 w-3.5" aria-hidden="true" />
              Run Sample PR #42 Blast Radius
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* PR Metadata Header + Actions */}
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-[var(--border)] bg-[var(--bg)] p-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono text-xs font-semibold text-[var(--accent)]">
                  PR #{prBlast.pr.number}
                </span>
                <span className="text-xs text-[var(--muted)]">·</span>
                <span className="text-xs font-medium text-[var(--text)]">{prBlast.pr.state}</span>
                <span className="text-xs text-[var(--muted)]">·</span>
                <span className="font-mono text-xs text-[var(--muted)]">
                  @{prBlast.pr.author}
                </span>
              </div>
              <h4 className="mt-1 text-sm font-semibold text-[var(--text)]">{prBlast.pr.title}</h4>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-[var(--muted)]">
                <span>
                  {prBlast.pr.headBranch} → {prBlast.pr.baseBranch}
                </span>
                <span>·</span>
                <span className="text-[var(--risk-low)]">+{prBlast.pr.additions}</span>
                <span className="text-[var(--risk-high)]">-{prBlast.pr.deletions}</span>
                {!isSample && prBlast.pr.url.startsWith('https://github.com/') && (
                  <>
                    <span>·</span>
                    <a
                      href={prBlast.pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-sans text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)]"
                    >
                      Open on GitHub
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={highlightPrInGraph}
                onClick={onToggleHighlightPr}
                className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors duration-150 sm:h-8 ${
                  highlightPrInGraph
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--panel)] text-[var(--text)] hover:border-[var(--border-strong)]'
                }`}
              >
                {highlightPrInGraph ? 'Highlighting PR blast' : 'Highlight blast in graph'}
              </button>

              <button
                type="button"
                onClick={() => void handleCopySummary()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)] sm:h-8"
              >
                {copiedSummary ? (
                  <>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Copied PR summary
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy PR summary
                  </>
                )}
              </button>
            </div>
          </div>

          {prBlast.isFilesTruncated && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-[var(--risk-med)]/60 bg-[var(--risk-med-soft)] px-3.5 py-2.5 text-xs text-[var(--text)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--risk-med)]" aria-hidden="true" />
              <span>
                PR file list truncated: GitHub returns at most {prBlast.fetchedFilesCount} changed
                files (this PR modifies {prBlast.pr.changedFilesCount} total files). Dependents of
                files beyond the first {prBlast.fetchedFilesCount} are excluded.
              </span>
            </div>
          )}

          {prBlast.deletedFilesAtRisk.length > 0 && (
            <div
              role="note"
              className="flex items-start gap-2 rounded-md border border-[var(--risk-high)]/50 bg-[var(--risk-high-soft)] px-3.5 py-2.5 text-xs text-[var(--text)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--risk-high)]" aria-hidden="true" />
              <span>
                {prBlast.deletedFilesAtRisk.length} removed source{' '}
                {prBlast.deletedFilesAtRisk.length === 1 ? 'file' : 'files'} marked{' '}
                <span className="font-mono font-semibold text-[var(--risk-high)]">
                  deleted — dependents at risk
                </span>
                . Any remaining unresolved imports or base-branch callers should be verified.
              </span>
            </div>
          )}

          {/* Metrics Row */}
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-[var(--border)] bg-[var(--border)] sm:grid-cols-5">
            <div className="bg-[var(--bg)] px-3.5 py-2.5">
              <dt className="text-xs text-[var(--muted)]">PR changed files</dt>
              <dd className="mt-0.5 font-mono text-base font-semibold text-[var(--text)] tabular-nums">
                {prBlast.pr.changedFilesCount}
                <span className="ml-1.5 font-sans text-[11px] font-normal text-[var(--muted)]">
                  ({prBlast.changedPathsInGraph.length} in graph)
                </span>
              </dd>
            </div>
            <div className="bg-[var(--bg)] px-3.5 py-2.5">
              <dt className="text-xs text-[var(--muted)]">Affected files</dt>
              <dd className="mt-0.5 font-mono text-base font-semibold text-[var(--accent)] tabular-nums">
                {prBlast.totalAffectedCount}
              </dd>
            </div>
            <div className="bg-[var(--bg)] px-3.5 py-2.5">
              <dt className="text-xs text-[var(--muted)]">Direct / transitive</dt>
              <dd className="mt-0.5 font-mono text-base font-semibold text-[var(--text)] tabular-nums">
                {prBlast.directAffectedCount} / {prBlast.transitiveAffectedCount}
              </dd>
            </div>
            <div className="bg-[var(--bg)] px-3.5 py-2.5">
              <dt className="text-xs text-[var(--muted)]">High-risk impacted</dt>
              <dd
                className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${
                  prBlast.highRiskAffectedCount > 0
                    ? 'text-[var(--risk-high)]'
                    : 'text-[var(--risk-low)]'
                }`}
              >
                {prBlast.highRiskAffectedCount}
              </dd>
            </div>
            <div className="col-span-2 bg-[var(--bg)] px-3.5 py-2.5 sm:col-span-1">
              <dt className="text-xs text-[var(--muted)]">Cycles touched</dt>
              <dd
                className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${
                  prBlast.cyclesTouched.length > 0
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--risk-low)]'
                }`}
              >
                {prBlast.cyclesTouched.length}
              </dd>
            </div>
          </dl>

          {/* Blast Radius Ranked Dependents + Changed Files / Cycles */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.35fr_1fr]">
            <section aria-label="Affected dependents ranked by risk">
              <div className="flex items-baseline justify-between border-b border-[var(--border)] pb-2">
                <h4 className="text-[13px] font-semibold text-[var(--text)]">
                  Affected files ranked by risk
                </h4>
                <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                  {prBlast.blastRadius.length} downstream
                </span>
              </div>

              {prBlast.blastRadius.length === 0 ? (
                <p className="py-4 text-xs text-[var(--muted)]">
                  No downstream files in the analyzed graph depend on these changed files.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                        <th className="py-2 pr-3 font-medium">File</th>
                        <th className="px-2 py-2 text-right font-medium">Risk</th>
                        <th className="px-2 py-2 text-right font-medium">Hop</th>
                        <th className="py-2 pl-2 font-medium">Triggered by</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {prBlast.blastRadius.map((dep) => (
                        <tr key={dep.path} className="hover:bg-[var(--raised)]">
                          <td className="py-2 pr-3">
                            <button
                              type="button"
                              onClick={() => onSelectFile(dep.path)}
                              className="font-mono text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                            >
                              {dep.path}
                            </button>
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-2 text-right font-mono font-semibold tabular-nums ${riskTextColor(dep.riskLevel)}`}
                          >
                            {dep.riskScore} ({dep.riskLevel})
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right font-mono text-[var(--muted)] tabular-nums">
                            {dep.hopDepth === 1 ? 'direct' : `hop ${dep.hopDepth}`}
                          </td>
                          <td className="py-2 pl-2 font-mono text-[11px] text-[var(--muted)]">
                            {dep.triggeredBy.join(', ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <div className="space-y-5">
              <section aria-label="Files modified in pull request">
                <div className="flex items-baseline justify-between border-b border-[var(--border)] pb-2">
                  <h4 className="text-[13px] font-semibold text-[var(--text)]">
                    PR changed files
                  </h4>
                  <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                    {prBlast.changedPathsInGraph.length} in graph / {prBlast.pr.changedFilesCount}{' '}
                    total{prBlast.isFilesTruncated ? ` (${prBlast.changedFiles.length} shown)` : ''}
                  </span>
                </div>
                <ul className="mt-2 divide-y divide-[var(--border)]">
                  {prBlast.changedFiles.map((file) => (
                    <li key={file.path} className="flex items-center justify-between gap-2 py-2 text-xs">
                      <div className="min-w-0">
                        {file.inAnalyzedGraph && file.mappedGraphPath ? (
                          <button
                            type="button"
                            onClick={() => onSelectFile(file.mappedGraphPath!)}
                            className="truncate font-mono text-[var(--accent)] underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--accent)]"
                          >
                            {file.path}
                          </button>
                        ) : (
                          <span
                            className={`truncate font-mono ${
                              file.deletedAtRisk ? 'text-[var(--risk-high)]' : 'text-[var(--muted)]'
                            }`}
                          >
                            {file.path}
                          </span>
                        )}
                        <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                          {file.status}
                          {file.status === 'renamed' && file.previousPath
                            ? ` (from ${file.previousPath})`
                            : ''}{' '}
                          · +{file.additions}/-{file.deletions}
                          {file.deletedAtRisk ? (
                            <span className="font-medium text-[var(--risk-high)]">
                              {' '}
                              · deleted — dependents at risk
                              {file.directDependentCount > 0
                                ? ` (${file.directDependentCount} broken ${
                                    file.directDependentCount === 1 ? 'importer' : 'importers'
                                  })`
                                : ''}
                            </span>
                          ) : file.inAnalyzedGraph ? (
                            ` · ${file.directDependentCount} direct ${
                              file.directDependentCount === 1 ? 'importer' : 'importers'
                            }`
                          ) : (
                            ' · outside analyzed code graph'
                          )}
                        </div>
                      </div>
                      {file.riskScore !== null && file.riskLevel !== null && (
                        <span
                          className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${riskTextColor(file.riskLevel)}`}
                        >
                          {file.riskScore}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>

              <section aria-label="Circular dependencies touched by PR">
                <div className="flex items-baseline justify-between border-b border-[var(--border)] pb-2">
                  <h4 className="text-[13px] font-semibold text-[var(--text)]">Cycles touched</h4>
                  <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                    {prBlast.cyclesTouched.length}
                  </span>
                </div>
                {prBlast.cyclesTouched.length === 0 ? (
                  <p className="py-3 text-xs text-[var(--muted)]">
                    No circular dependency groups intersect this PR.
                  </p>
                ) : (
                  <ul className="mt-2.5 space-y-2">
                    {prBlast.cyclesTouched.map((cycle) => (
                      <li
                        key={cycle.id}
                        className="rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-2.5 text-xs"
                      >
                        <div className="font-mono font-semibold text-[var(--accent)]">
                          {cycle.id} ({cycle.isSelfLoop ? 'self-loop' : `${cycle.files.length} files`})
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5 font-mono">
                          {cycle.files.map((f) => (
                            <button
                              key={f}
                              type="button"
                              onClick={() => onSelectFile(f)}
                              className="text-[var(--text)] underline decoration-[var(--accent)] underline-offset-4 hover:text-[var(--accent)]"
                            >
                              {f}
                            </button>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface AuditAndVulnsSectionProps {
  knip: KnipLiteReport;
  osv: OsvAuditResult | null;
  osvLoading: boolean;
  isLocal: boolean;
  onRunOsvCheck: () => void;
  onSelectFile: (path: string) => void;
}

export function AuditAndVulnsSection({
  knip,
  osv,
  osvLoading,
  isLocal,
  onRunOsvCheck,
  onSelectFile,
}: AuditAndVulnsSectionProps) {
  const runtimeDeps = knip.declaredDependencies.filter((d) => d.section === 'dependencies');
  const devDeps = knip.declaredDependencies.filter((d) => d.section === 'devDependencies');
  const vulnMap = osv?.status === 'checked' ? osv.vulnerabilitiesByPackage : {};
  const osvQueryList = buildOsvBatchQueries(knip.declaredDependencies);

  return (
    <div className="space-y-6">
      {/* Heuristic notice */}
      <div
        role="note"
        className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-xs text-[var(--muted)]"
      >
        <p className="font-medium text-[var(--text)]">
          Knip-lite static audit (heuristic-labeled)
        </p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {knip.heuristicNotes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </div>

      {/* Package.json Dependency Audit + OSV.dev */}
      <section aria-label="Package manifest dependency and vulnerability audit">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-2">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
            <Package className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <span>
              Package.json dependency &amp; OSV.dev audit
              {knip.packageName ? ` (${knip.packageName})` : ''}
            </span>
          </h3>
          <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-[var(--muted)] tabular-nums">
            {osvLoading && <span>Checking OSV.dev…</span>}
            {!osvLoading && osv?.status === 'checked' && (
              <span
                className={
                  osv.vulnerablePackageCount > 0
                    ? 'text-[var(--risk-high)]'
                    : 'text-[var(--risk-low)]'
                }
              >
                OSV: {osv.vulnerablePackageCount} vulnerable / {osv.checkedCount} checked
              </span>
            )}
            {!osvLoading && isLocal && !osv && (
              <span className="font-sans text-[var(--accent)]">Local privacy mode: OSV not queried</span>
            )}
          </div>
        </div>

        {isLocal && knip.packageManifestFound && !osv && (
          <div
            role="region"
            aria-label="Local repository OSV vulnerability check opt-in"
            className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border-strong)] bg-[var(--bg)] p-3.5 text-xs"
          >
            <div className="max-w-3xl space-y-1">
              <p className="font-medium text-[var(--text)]">
                Private code stays offline — OSV.dev lookup is disabled automatically for local workspaces.
              </p>
              <p className="text-[var(--muted)]">
                Nothing has been sent. Clicking the button sends only{' '}
                <span className="font-mono text-[var(--text)]">
                  {osvQueryList.length} package@version
                </span>{' '}
                {osvQueryList.length === 1 ? 'pair' : 'pairs'} from{' '}
                <span className="font-mono">package.json</span> to{' '}
                <span className="font-mono">https://api.osv.dev/v1/querybatch</span> — no file paths,
                repository names, or source code leave your machine.
              </p>
            </div>
            <button
              type="button"
              disabled={osvLoading || osvQueryList.length === 0}
              onClick={onRunOsvCheck}
              className="h-9 shrink-0 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--raised)] disabled:cursor-not-allowed disabled:opacity-50 sm:h-8"
            >
              {osvLoading
                ? 'Checking OSV.dev...'
                : osvQueryList.length === 0
                  ? 'No concrete semver deps'
                  : 'Check declared versions on OSV.dev'}
            </button>
          </div>
        )}

        {knip.packageManifestFound && (!isLocal || osv !== null) && (
          <p className="mt-2.5 text-[11px] text-[var(--muted)]">
            OSV caveat: checked against declared minimum version in{' '}
            <span className="font-mono">package.json</span>; lockfile not read — may already be
            patched.
          </p>
        )}

        {!knip.packageManifestFound ? (
          <p className="py-4 text-xs text-[var(--muted)]">
            No root <span className="font-mono">package.json</span> was found in this repository
            snapshot.
          </p>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Declared Dependencies + OSV inline */}
            <div>
              <div className="flex items-baseline justify-between pb-2">
                <h4 className="text-xs font-semibold text-[var(--text)]">
                  Declared packages &amp; OSV advisories
                </h4>
                <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                  {knip.unusedDependencies.length} unused runtime
                </span>
              </div>

              {knip.declaredDependencies.length === 0 ? (
                <p className="py-2 text-xs text-[var(--muted)]">
                  No dependencies declared in <span className="font-mono">package.json</span>.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                  {[...runtimeDeps, ...devDeps].map((dep) => {
                    const vulnInfo = vulnMap[dep.name];
                    const isUnused =
                      dep.importCount === 0 && !dep.usageReason && !dep.isLikelyTooling;
                    return (
                      <li key={`${dep.section}:${dep.name}`} className="py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-medium text-[var(--text)]">
                              {dep.name}
                            </span>
                            <span className="font-mono text-[11px] text-[var(--muted)]">
                              {dep.declaredVersion}
                            </span>
                            <span className="text-[11px] text-[var(--muted)]">
                              · {dep.section === 'dependencies' ? 'prod' : 'dev'}
                            </span>
                          </div>

                          <div className="flex items-center gap-2.5 font-mono text-xs tabular-nums">
                            {dep.importCount > 0 ? (
                              <span className="text-[var(--risk-low)]">
                                {dep.importCount} import{dep.importCount === 1 ? '' : 's'}
                              </span>
                            ) : dep.usageReason === 'css' ? (
                              <span className="text-[var(--risk-low)]">used in CSS</span>
                            ) : dep.usageReason === 'config' ? (
                              <span className="text-[var(--risk-low)]">used in config</span>
                            ) : dep.usageReason === 'scripts' ? (
                              <span className="text-[var(--risk-low)]">used in scripts</span>
                            ) : isUnused ? (
                              <span className="text-[var(--risk-med)]">
                                0 imports (heuristic unused)
                              </span>
                            ) : (
                              <span className="text-[var(--muted)]">tooling/CLI</span>
                            )}
                          </div>
                        </div>

                        {vulnInfo && vulnInfo.vulnerabilities.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--risk-high)]">
                            <span className="inline-flex items-center gap-1 font-medium">
                              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                              {vulnInfo.vulnerabilities.length} OSV{' '}
                              {vulnInfo.vulnerabilities.length === 1 ? 'advisory' : 'advisories'} (@
                              {vulnInfo.checkedVersion}):
                            </span>
                            {vulnInfo.vulnerabilities.map((v) => (
                              <a
                                key={v.id}
                                href={v.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-mono underline decoration-[var(--risk-high)] underline-offset-2 hover:text-[var(--text)]"
                                title={v.summary ?? v.id}
                              >
                                {v.id}
                                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                              </a>
                            ))}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Unlisted external imports */}
            <div>
              <div className="flex items-baseline justify-between pb-2">
                <h4 className="text-xs font-semibold text-[var(--text)]">
                  Unlisted imports (missing from package.json)
                </h4>
                <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                  {knip.unlistedPackages.length} found
                </span>
              </div>

              {knip.unlistedPackages.length === 0 ? (
                <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-xs text-[var(--risk-low)]">
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>All imported external packages are listed in package.json.</span>
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                  {knip.unlistedPackages.map((pkg) => (
                    <li
                      key={pkg.name}
                      className="flex items-center justify-between gap-2 py-2 text-xs"
                    >
                      <span className="font-mono text-[var(--risk-high)]">{pkg.name}</span>
                      <span className="font-mono text-[var(--muted)] tabular-nums">
                        {pkg.count} import{pkg.count === 1 ? '' : 's'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Unused Exports */}
      <section aria-label="Heuristic unused exports">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-2">
          <h3 className="text-[13px] font-semibold text-[var(--text)]">
            Unused exports (heuristic — never imported internally)
          </h3>
          <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
            {knip.unusedExports.length} unused / {knip.totalExportsChecked} exports checked
          </span>
        </div>

        {knip.unusedExports.length === 0 ? (
          <p className="py-4 text-xs text-[var(--muted)]">
            No unused JS/TS exports detected across {knip.totalExportsChecked} checked symbols.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                  <th className="py-2 pr-3 font-medium">Symbol</th>
                  <th className="px-2 py-2 font-medium">Kind</th>
                  <th className="px-2 py-2 font-medium">File</th>
                  <th className="py-2 pl-2 text-right font-medium">Line</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {knip.unusedExports.slice(0, 120).map((exp) => (
                  <tr key={`${exp.path}:${exp.symbol}:${exp.line}`} className="hover:bg-[var(--raised)]">
                    <td className="py-2 pr-3 font-mono font-medium text-[var(--risk-med)]">
                      {exp.symbol}
                    </td>
                    <td className="px-2 py-2 font-mono text-[var(--muted)]">{exp.kind}</td>
                    <td className="px-2 py-2">
                      <button
                        type="button"
                        onClick={() => onSelectFile(exp.path)}
                        className="font-mono text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                      >
                        {exp.path}
                      </button>
                    </td>
                    <td className="py-2 pl-2 text-right font-mono text-[var(--muted)] tabular-nums">
                      L{exp.line}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

interface BoundariesSectionProps {
  boundaryReport: BoundaryReport;
  enabledPresets: BoundaryPresetId[];
  onTogglePreset: (presetId: BoundaryPresetId) => void;
  highlightInGraph: boolean;
  onToggleHighlight: () => void;
  onSelectFile: (path: string) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function BoundariesSection({
  boundaryReport,
  enabledPresets,
  onTogglePreset,
  highlightInGraph,
  onToggleHighlight,
  onSelectFile,
  onToast,
}: BoundariesSectionProps) {
  const [copiedRuleLink, setCopiedRuleLink] = useState(false);

  const handleCopyRulesUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedRuleLink(true);
      setTimeout(() => setCopiedRuleLink(false), 1800);
      onToast('Copied boundary rule URL');
    } catch {
      onToast('Clipboard access failed — copy the URL from the address bar.', true);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div>
          <h3 className="text-[13px] font-semibold text-[var(--text)]">
            Architecture boundary presets
          </h3>
          <p className="mt-1 text-xs text-[var(--muted)]">
            Toggle architectural guardrails across internal import edges. Selection syncs to the{' '}
            <span className="font-mono text-[var(--text)]">?rules=</span> URL parameter for
            sharing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={highlightInGraph}
            disabled={boundaryReport.violations.length === 0}
            title={
              boundaryReport.violations.length === 0
                ? 'No violations to highlight'
                : highlightInGraph
                  ? 'Clear boundary violation highlights'
                  : 'Highlight boundary violations in graph'
            }
            onClick={onToggleHighlight}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 sm:h-8 ${
              highlightInGraph
                ? 'border-[var(--risk-high)] bg-[var(--raised)] text-[var(--risk-high)]'
                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--border-strong)]'
            }`}
          >
            {highlightInGraph ? 'Highlighting violations' : 'Highlight in graph'}
          </button>
          {boundaryReport.violations.length === 0 && (
            <span className="text-[11px] text-[var(--muted)]">No violations to highlight</span>
          )}

          <button
            type="button"
            onClick={() => void handleCopyRulesUrl()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] sm:h-8"
          >
            {copiedRuleLink ? (
              <>
                <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                Copied rule URL
              </>
            ) : (
              <>
                <Link2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                Share rules URL
              </>
            )}
          </button>
        </div>
      </div>

      {/* Preset Toggle Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {BOUNDARY_PRESETS.map((preset) => {
          const active = enabledPresets.includes(preset.id);
          const count = boundaryReport.countsByPreset[preset.id] ?? 0;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onTogglePreset(preset.id)}
              className={`flex flex-col justify-between rounded-md border p-3.5 text-left transition-colors duration-150 ${
                active
                  ? 'border-[var(--accent)] bg-[var(--bg)]'
                  : 'border-[var(--border)] bg-[var(--bg)] opacity-65 hover:opacity-100'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text)]">{preset.label}</span>
                  <span
                    className={`font-mono text-xs ${active ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                  >
                    {active ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                  {preset.ruleSummary}
                </p>
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2 font-mono text-xs tabular-nums">
                <span className="text-[var(--muted)]">{preset.shortDesc}</span>
                {active ? (
                  <span
                    className={
                      count > 0 ? 'font-semibold text-[var(--risk-high)]' : 'text-[var(--risk-low)]'
                    }
                  >
                    {count} {count === 1 ? 'violation' : 'violations'}
                  </span>
                ) : (
                  <span className="text-[var(--muted)]">disabled</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Violation Pairs Table */}
      {boundaryReport.violations.length === 0 ? (
        <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-xs text-[var(--risk-low)]">
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {enabledPresets.length === 0
              ? 'Enable one or more presets above to check architectural boundaries.'
              : 'Zero boundary violations detected across all enabled presets.'}
          </span>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                <th className="py-2 pr-3 font-medium">Preset</th>
                <th className="px-2 py-2 font-medium">Source file</th>
                <th className="px-2 py-2 font-medium">Imports target</th>
                <th className="py-2 pl-2 font-medium">Violation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {boundaryReport.violations.map((v, idx) => (
                <tr key={`${v.presetId}:${v.source}:${v.target}:${idx}`} className="hover:bg-[var(--raised)]">
                  <td className="whitespace-nowrap py-2 pr-3 font-medium text-[var(--risk-high)]">
                    <span className="inline-flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                      {v.presetLabel}
                    </span>
                  </td>
                  <td className="px-2 py-2">
                    <button
                      type="button"
                      onClick={() => onSelectFile(v.source)}
                      className="font-mono text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                    >
                      {v.source}
                    </button>
                  </td>
                  <td className="px-2 py-2">
                    <button
                      type="button"
                      onClick={() => onSelectFile(v.target)}
                      className="font-mono text-[var(--risk-high)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                    >
                      {v.target}
                    </button>
                  </td>
                  <td className="py-2 pl-2 text-[var(--muted)]">{v.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
