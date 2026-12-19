import { ArrowLeft, ArrowRight, ExternalLink, X } from 'lucide-react';
import type { DependencyGraph, FileMetrics, RepoInfo, RiskScore } from '../analyzer/types';
import { dirPrefix, formatBytes, riskLabel, riskTextClass, shortFileName } from '../lib/format';

interface FileDetailProps {
  file: FileMetrics;
  risk: RiskScore;
  graph: DependencyGraph;
  repo: RepoInfo;
  onSelectFile: (path: string) => void;
  onClose: () => void;
}

export function FileDetail({
  file,
  risk,
  graph,
  repo,
  onSelectFile,
  onClose,
}: FileDetailProps) {
  const importedBy = graph.edges
    .filter((e) => e.target === file.path && e.source !== file.path)
    .map((e) => e.source)
    .sort();

  const imports = [...file.resolvedImports].filter((p) => p !== file.path).sort();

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
    { label: 'Complexity (35%)', value: risk.breakdown.complexity, max: 35, color: 'bg-red-500' },
    { label: 'Centrality / In (30%)', value: risk.breakdown.centrality, max: 30, color: 'bg-amber-500' },
    { label: 'Size / LOC (20%)', value: risk.breakdown.size, max: 20, color: 'bg-emerald-500' },
    { label: 'Out-degree (15%)', value: risk.breakdown.outDegree, max: 15, color: 'bg-zinc-400' },
  ];

  return (
    <aside
      aria-label={`Details for ${file.path}`}
      className="flex h-full flex-col rounded-lg border border-zinc-800 bg-zinc-900/50"
    >
      <div className="flex items-start justify-between gap-2 border-b border-zinc-800 p-4">
        <div className="min-w-0">
          <p className="truncate font-mono text-[11px] text-zinc-400">{dirPrefix(file.path) || '/'}</p>
          <h2 className="truncate font-mono text-sm font-semibold text-zinc-100">
            {shortFileName(file.path)}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400">
            <span>{file.language}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatBytes(file.sizeBytes)}</span>
            {file.isCycleMember && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-red-400">in cycle</span>
              </>
            )}
            {file.roles.map((role) => (
              <span key={role} className="inline-flex items-center gap-2">
                <span aria-hidden="true">·</span>
                <span className={role === 'dead-candidate' ? 'text-amber-400' : 'text-zinc-300'}>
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
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {file.parseNote && (
          <div className="rounded-md border border-amber-800/60 bg-amber-950/30 p-2.5 text-[11px] text-amber-200">
            {file.parseNote}
          </div>
        )}

        <section>
          <h3 className="text-[11px] font-medium text-zinc-400">Static metrics</h3>
          <dl className="mt-2 grid grid-cols-3 gap-y-2.5 border-y border-zinc-800 py-3 font-mono text-xs tabular-nums">
            <div>
              <dt className="font-sans text-[11px] text-zinc-400">LOC</dt>
              <dd className="mt-0.5 text-zinc-100">{file.loc}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-zinc-400">Complexity</dt>
              <dd className="mt-0.5 text-zinc-100">{file.complexity}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-zinc-400">Functions</dt>
              <dd className="mt-0.5 text-zinc-100">{file.functions}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-zinc-400">Classes</dt>
              <dd className="mt-0.5 text-zinc-100">{file.classes}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-zinc-400">Imported by</dt>
              <dd className="mt-0.5 text-zinc-100">{file.inDegree}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-zinc-400">Imports</dt>
              <dd className="mt-0.5 text-zinc-100">{file.outDegree}</dd>
            </div>
          </dl>
        </section>

        <section>
          <div className="flex items-baseline justify-between">
            <h3 className="text-[11px] font-medium text-zinc-400">Risk heuristic breakdown</h3>
            <span className={`font-mono text-sm font-semibold tabular-nums ${riskTextClass(risk.level)}`}>
              {risk.score} / 100 ({riskLabel(risk.level)})
            </span>
          </div>
          <div className="mt-2.5 space-y-2">
            {breakdownRows.map((row) => {
              const pct = Math.round((row.value / row.max) * 100);
              return (
                <div key={row.label}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-300">{row.label}</span>
                    <span className="font-mono text-zinc-400 tabular-nums">
                      {row.value} / {row.max}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div className={`h-full ${row.color}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section>
          <h3 className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
            Imports ({imports.length})
          </h3>
          {imports.length === 0 ? (
            <p className="mt-1.5 text-xs text-zinc-400">No resolved internal imports.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-zinc-800/70 rounded-md border border-zinc-800 bg-zinc-950/70">
              {imports.map((target) => (
                <li key={target}>
                  <button
                    type="button"
                    onClick={() => onSelectFile(target)}
                    className="flex min-h-[34px] w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-200 transition-colors duration-150 hover:bg-zinc-800 hover:text-sky-400"
                  >
                    <span className="truncate">{target}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
            Imported by ({importedBy.length})
          </h3>
          {importedBy.length === 0 ? (
            <p className="mt-1.5 text-xs text-zinc-400">
              Nothing in the analyzed files imports this file.
            </p>
          ) : (
            <ul className="mt-1.5 divide-y divide-zinc-800/70 rounded-md border border-zinc-800 bg-zinc-950/70">
              {importedBy.map((source) => (
                <li key={source}>
                  <button
                    type="button"
                    onClick={() => onSelectFile(source)}
                    className="flex min-h-[34px] w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-200 transition-colors duration-150 hover:bg-zinc-800 hover:text-sky-400"
                  >
                    <span className="truncate">{source}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {file.externalImports.length > 0 && (
          <section>
            <h3 className="text-[11px] font-medium text-zinc-400">
              External / builtin imports ({file.externalImports.length})
            </h3>
            <p className="mt-1.5 break-words font-mono text-[11px] leading-relaxed text-zinc-400">
              {file.externalImports.join(', ')}
            </p>
          </section>
        )}

        {file.unresolvedImports.length > 0 && (
          <section>
            <h3 className="text-[11px] font-medium text-zinc-400">
              Unresolved local specifiers ({file.unresolvedImports.length})
            </h3>
            <p className="mt-1.5 break-words font-mono text-[11px] leading-relaxed text-zinc-400">
              {file.unresolvedImports.join(', ')}
            </p>
          </section>
        )}
      </div>

      {githubFileUrl && (
        <div className="border-t border-zinc-800 p-3">
          <a
            href={githubFileUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-950 text-xs font-medium text-zinc-200 transition-colors duration-150 hover:border-zinc-500 hover:text-white sm:h-8"
          >
            Open on GitHub
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      )}
    </aside>
  );
}
