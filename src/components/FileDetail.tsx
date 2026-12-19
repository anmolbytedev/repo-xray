import { useMemo } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Flame, Route, X, Zap } from 'lucide-react';
import type { HotspotScore } from '../analyzer/churn';
import { computeImpactAnalysis } from '../analyzer/impact';
import type { DependencyGraph, FileMetrics, RepoInfo, RiskScore } from '../analyzer/types';
import { dirPrefix, formatBytes, riskLabel, riskTextClass, shortFileName } from '../lib/format';

interface FileDetailProps {
  file: FileMetrics;
  risk: RiskScore;
  graph: DependencyGraph;
  riskScores: RiskScore[];
  repo: RepoInfo;
  hotspot?: HotspotScore;
  churnNote?: string | null;
  highlightImpact: boolean;
  onToggleImpact: () => void;
  onSetPathFrom: (path: string) => void;
  onSetPathTo: (path: string) => void;
  onSelectFile: (path: string) => void;
  onClose: () => void;
}

export function FileDetail({
  file,
  risk,
  graph,
  riskScores,
  repo,
  hotspot,
  churnNote,
  highlightImpact,
  onToggleImpact,
  onSetPathFrom,
  onSetPathTo,
  onSelectFile,
  onClose,
}: FileDetailProps) {
  const importedBy = graph.edges
    .filter((e) => e.target === file.path && e.source !== file.path)
    .map((e) => e.source)
    .sort();

  const imports = [...file.resolvedImports].filter((p) => p !== file.path).sort();

  const impact = useMemo(
    () => computeImpactAnalysis(file.path, graph, riskScores),
    [file.path, graph, riskScores]
  );

  const safeEncodeSegments = (value: string) =>
    value
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');

  const githubFileUrl =
    !repo.isSample && repo.url.startsWith('https://github.com/')
      ? `${repo.url}/blob/${safeEncodeSegments(repo.analyzedBranch)}/${safeEncodeSegments(file.path)}`
      : null;

  const breakdownRows = [
    {
      label: 'Complexity (35%)',
      value: risk.breakdown.complexity,
      max: 35,
      color: 'bg-[var(--risk-high)]',
    },
    {
      label: 'Centrality / In (30%)',
      value: risk.breakdown.centrality,
      max: 30,
      color: 'bg-[var(--risk-med)]',
    },
    {
      label: 'Size / LOC (20%)',
      value: risk.breakdown.size,
      max: 20,
      color: 'bg-[var(--risk-low)]',
    },
    {
      label: 'Out-degree (15%)',
      value: risk.breakdown.outDegree,
      max: 15,
      color: 'bg-[var(--muted)]',
    },
  ];

  return (
    <aside
      aria-label={`Details for ${file.path}`}
      className="shadow-float flex h-full flex-col rounded-lg border border-[var(--border-strong)] bg-[var(--panel)]"
    >
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] p-4">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs text-[var(--muted)]">
            {dirPrefix(file.path) || '/'}
          </p>
          <h2 className="truncate font-mono text-sm font-semibold text-[var(--text)]">
            {shortFileName(file.path)}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--muted)]">
            <span>{file.language}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatBytes(file.sizeBytes)}</span>
            {file.isCycleMember && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-[var(--accent)]">in cycle</span>
              </>
            )}
            {file.roles.map((role) => (
              <span key={role} className="inline-flex items-center gap-2">
                <span aria-hidden="true">·</span>
                <span
                  className={
                    role === 'dead-candidate' ? 'text-[var(--risk-med)]' : 'text-[var(--text)]'
                  }
                >
                  {role === 'dead-candidate' ? 'dead candidate' : role}
                </span>
              </span>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close file details"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--raised)] hover:text-[var(--text)] sm:h-8 sm:w-8"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {file.parseNote && (
          <div className="rounded-md border border-[var(--risk-med)]/50 bg-[var(--risk-med-soft)] p-2.5 text-xs text-[var(--text)]">
            {file.parseNote}
          </div>
        )}

        <section>
          <h3 className="text-xs font-medium text-[var(--muted)]">Static metrics</h3>
          <dl className="mt-2 grid grid-cols-3 gap-y-2.5 border-y border-[var(--border)] py-3 font-mono text-xs tabular-nums">
            <div>
              <dt className="font-sans text-xs text-[var(--muted)]">LOC</dt>
              <dd className="mt-0.5 text-[var(--text)]">{file.loc}</dd>
            </div>
            <div>
              <dt className="font-sans text-xs text-[var(--muted)]">Complexity</dt>
              <dd className="mt-0.5 text-[var(--text)]">{file.complexity}</dd>
            </div>
            <div>
              <dt className="font-sans text-xs text-[var(--muted)]">Functions</dt>
              <dd className="mt-0.5 text-[var(--text)]">{file.functions}</dd>
            </div>
            <div>
              <dt className="font-sans text-xs text-[var(--muted)]">Classes</dt>
              <dd className="mt-0.5 text-[var(--text)]">{file.classes}</dd>
            </div>
            <div>
              <dt className="font-sans text-xs text-[var(--muted)]">Imported by</dt>
              <dd className="mt-0.5 text-[var(--text)]">{file.inDegree}</dd>
            </div>
            <div>
              <dt className="font-sans text-xs text-[var(--muted)]">Imports</dt>
              <dd className="mt-0.5 text-[var(--text)]">{file.outDegree}</dd>
            </div>
          </dl>
        </section>

        <section>
          <div className="flex items-baseline justify-between">
            <h3 className="text-xs font-medium text-[var(--muted)]">Risk breakdown</h3>
            <span className={`font-mono text-sm font-semibold tabular-nums ${riskTextClass(risk.level)}`}>
              {risk.score} / 100 ({riskLabel(risk.level)})
            </span>
          </div>
          <div className="mt-2.5 space-y-2">
            {breakdownRows.map((row) => {
              const pct = Math.round((row.value / row.max) * 100);
              return (
                <div key={row.label}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--text)]">{row.label}</span>
                    <span className="font-mono text-[var(--muted)] tabular-nums">
                      {row.value} / {row.max}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--raised)]">
                    <div className={`h-full ${row.color}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {hotspot && (
          <section className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text)]">
                <Flame className="h-3.5 w-3.5 text-[var(--risk-med)]" aria-hidden="true" />
                Churn hotspot
              </span>
              <span className="font-mono text-xs font-semibold text-[var(--risk-med)] tabular-nums">
                {hotspot.hotspotScore} / 100
              </span>
            </div>
            <p className="mt-1 font-mono text-[11px] text-[var(--muted)] tabular-nums">
              {hotspot.touches} {hotspot.touches === 1 ? 'touch' : 'touches'} ·{' '}
              {Math.round(hotspot.changeFrequency * 100)}% relative churn
            </p>
            {churnNote && (
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">{churnNote}</p>
            )}
          </section>
        )}

        <section>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
              <Zap className="h-3.5 w-3.5 text-[var(--risk-med)]" aria-hidden="true" />
              Impact simulator
            </h3>
            {impact.affectedCount > 0 && (
              <button
                type="button"
                onClick={onToggleImpact}
                aria-pressed={highlightImpact}
                className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 ${
                  highlightImpact
                    ? 'border-[var(--risk-med)] bg-[var(--risk-med-soft)] text-[var(--risk-med)]'
                    : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {highlightImpact ? 'Highlighting blast' : 'Highlight in graph'}
              </button>
            )}
          </div>
          <p className="mt-1.5 text-xs text-[var(--text)] tabular-nums">
            Changing this affects{' '}
            <span className="font-mono font-semibold text-[var(--accent)]">
              {impact.affectedCount}
            </span>{' '}
            {impact.affectedCount === 1 ? 'file' : 'files'}
            {impact.affectedCount > 0 && (
              <span className="text-[var(--muted)]">
                {' '}
                ({impact.directCount} direct · {impact.transitiveCount} transitive)
              </span>
            )}
            .
          </p>
          {impact.dependents.length > 0 && (
            <ul className="mt-2 divide-y divide-[var(--border)] rounded-md border border-[var(--border)] bg-[var(--bg)]">
              {impact.dependents.slice(0, 6).map((dep) => (
                <li key={dep.path}>
                  <button
                    type="button"
                    onClick={() => onSelectFile(dep.path)}
                    className="flex min-h-[36px] w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-xs transition-colors duration-150 hover:bg-[var(--raised)]"
                  >
                    <span className="truncate font-mono text-[var(--text)]">{dep.path}</span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums">
                      <span className="text-[var(--muted)]">
                        {dep.depth} {dep.depth === 1 ? 'hop' : 'hops'} ·{' '}
                      </span>
                      <span className={riskTextClass(dep.riskLevel)}>{dep.riskScore}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSetPathFrom(file.path)}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Route className="h-3 w-3" aria-hidden="true" />
              Path from here
            </button>
            <button
              type="button"
              onClick={() => onSetPathTo(file.path)}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Route className="h-3 w-3" aria-hidden="true" />
              Path to here
            </button>
          </div>
        </section>

        <section>
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            Imports ({imports.length})
          </h3>
          {imports.length === 0 ? (
            <p className="mt-1.5 text-xs text-[var(--muted)]">No resolved internal imports.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-[var(--border)] rounded-md border border-[var(--border)] bg-[var(--bg)]">
              {imports.map((target) => (
                <li key={target}>
                  <button
                    type="button"
                    onClick={() => onSelectFile(target)}
                    className="flex min-h-[40px] w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-xs text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] hover:text-[var(--accent)] sm:min-h-[34px]"
                  >
                    <span className="truncate">{target}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Imported by ({importedBy.length})
          </h3>
          {importedBy.length === 0 ? (
            <p className="mt-1.5 text-xs text-[var(--muted)]">
              Nothing in the analyzed files imports this file.
            </p>
          ) : (
            <ul className="mt-1.5 divide-y divide-[var(--border)] rounded-md border border-[var(--border)] bg-[var(--bg)]">
              {importedBy.map((source) => (
                <li key={source}>
                  <button
                    type="button"
                    onClick={() => onSelectFile(source)}
                    className="flex min-h-[40px] w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-xs text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] hover:text-[var(--accent)] sm:min-h-[34px]"
                  >
                    <span className="truncate">{source}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {file.externalImports.length > 0 && (
          <section>
            <h3 className="text-xs font-medium text-[var(--muted)]">
              External / builtin imports ({file.externalImports.length})
            </h3>
            <p className="mt-1.5 break-words font-mono text-xs leading-relaxed text-[var(--muted)]">
              {file.externalImports.join(', ')}
            </p>
          </section>
        )}

        {file.unresolvedImports.length > 0 && (
          <section>
            <h3 className="text-xs font-medium text-[var(--muted)]">
              Unresolved local specifiers ({file.unresolvedImports.length})
            </h3>
            <p className="mt-1.5 break-words font-mono text-xs leading-relaxed text-[var(--muted)]">
              {file.unresolvedImports.join(', ')}
            </p>
          </section>
        )}
      </div>

      {githubFileUrl && (
        <div className="border-t border-[var(--border)] p-3">
          <a
            href={githubFileUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg)] text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--accent)] hover:text-[var(--accent)] sm:h-8"
          >
            Open on GitHub
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      )}
    </aside>
  );
}
