import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Flame, Loader2, Search } from 'lucide-react';
import {
  AUTHENTICATED_CHURN_LIMIT,
  UNAUTHENTICATED_CHURN_LIMIT,
  type HotspotScore,
  type RepoChurnData,
} from '../analyzer/churn';
import type { FileMetrics, RiskScore } from '../analyzer/types';
import { dirPrefix, riskLabel, riskTextClass, shortFileName } from '../lib/format';

type SortKey = 'score' | 'hotspot' | 'touches' | 'path' | 'complexity' | 'inDegree' | 'outDegree' | 'loc';
type SortDir = 'asc' | 'desc';

interface RiskTableProps {
  nodes: FileMetrics[];
  riskScores: RiskScore[];
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
  churnData: RepoChurnData | null;
  hotspotScores: Map<string, HotspotScore>;
  churnLoading: boolean;
  churnError: string | null;
  onLoadChurn: (forceRefresh?: boolean) => void;
  isLocal?: boolean;
  hasToken?: boolean;
  churnDisabledReason?: string | null;
}

export function RiskTable({
  nodes,
  riskScores,
  selectedPath,
  onSelectPath,
  churnData,
  hotspotScores,
  churnLoading,
  churnError,
  onLoadChurn,
  isLocal = false,
  hasToken = false,
  churnDisabledReason = null,
}: RiskTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [query, setQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<'all' | 'high' | 'medium'>('all');
  const [confirmUnauthChurn, setConfirmUnauthChurn] = useState(false);

  const nodeByPath = useMemo(
    () => new Map(nodes.map((n) => [n.path, n])),
    [nodes]
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const joined = riskScores
      .map((risk) => ({ risk, node: nodeByPath.get(risk.path) }))
      .filter((entry): entry is { risk: RiskScore; node: FileMetrics } => Boolean(entry.node))
      .filter((entry) => {
        if (levelFilter === 'high' && entry.risk.level !== 'high') return false;
        if (levelFilter === 'medium' && entry.risk.level === 'low') return false;
        if (q && !entry.risk.path.toLowerCase().includes(q)) return false;
        return true;
      });

    joined.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'path':
          cmp = a.risk.path.localeCompare(b.risk.path);
          break;
        case 'score':
          cmp = a.risk.score - b.risk.score;
          break;
        case 'hotspot':
          cmp =
            (hotspotScores.get(a.risk.path)?.hotspotScore ?? 0) -
            (hotspotScores.get(b.risk.path)?.hotspotScore ?? 0);
          break;
        case 'touches':
          cmp =
            (hotspotScores.get(a.risk.path)?.touches ?? 0) -
            (hotspotScores.get(b.risk.path)?.touches ?? 0);
          break;
        case 'complexity':
          cmp = a.node.complexity - b.node.complexity;
          break;
        case 'inDegree':
          cmp = a.node.inDegree - b.node.inDegree;
          break;
        case 'outDegree':
          cmp = a.node.outDegree - b.node.outDegree;
          break;
        case 'loc':
          cmp = a.node.loc - b.node.loc;
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp || a.risk.path.localeCompare(b.risk.path);
    });

    return joined;
  }, [riskScores, nodeByPath, hotspotScores, query, levelFilter, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'path' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 text-[var(--muted)]" aria-hidden="true" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
    );
  };

  const getAriaSort = (key: SortKey): 'ascending' | 'descending' | 'none' => {
    if (sortKey !== key) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  };

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
        <div>
          <h2 className="text-[13px] font-semibold text-[var(--text)]">Riskiest files</h2>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            Relative heuristic score (0–100). Select any row to inspect it in the graph.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isLocal && !churnDisabledReason && (
            <button
              type="button"
              disabled={churnLoading}
              onClick={() => {
                if (!hasToken && !churnData) {
                  setConfirmUnauthChurn((prev) => !prev);
                } else {
                  setConfirmUnauthChurn(false);
                  onLoadChurn(Boolean(churnData));
                }
              }}
              className={`inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors duration-150 disabled:opacity-60 sm:h-8 ${
                churnData
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--raised)]'
              }`}
            >
              {churnLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Flame className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {churnLoading
                  ? 'Sampling commits...'
                  : churnData
                    ? 'Refresh git churn'
                    : hasToken
                      ? `Load git churn (~${AUTHENTICATED_CHURN_LIMIT} commits)`
                      : `Load git churn (${UNAUTHENTICATED_CHURN_LIMIT} commits)`}
              </span>
            </button>
          )}

          <div className="relative">
            <label htmlFor="risk-search-input" className="sr-only">
              Filter risk table by file path
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
              aria-hidden="true"
            />
            <input
              id="risk-search-input"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter path..."
              className="h-10 w-44 rounded-md border border-[var(--border)] bg-[var(--bg)] pr-2.5 pl-8 font-mono text-xs text-[var(--text)] placeholder:font-sans placeholder:text-[var(--muted)] focus:border-[var(--accent)] sm:h-8 sm:w-48"
            />
          </div>

          <div
            role="group"
            aria-label="Filter by risk level"
            className="flex items-center rounded-md border border-[var(--border)] bg-[var(--bg)] p-0.5"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'medium', label: 'Med+' },
                { id: 'high', label: 'High' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={levelFilter === opt.id}
                onClick={() => setLevelFilter(opt.id)}
                className={`h-9 whitespace-nowrap rounded px-2.5 text-xs font-medium transition-colors duration-150 sm:h-7 ${
                  levelFilter === opt.id
                    ? 'bg-[var(--raised)] text-[var(--text)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[var(--border)] bg-[var(--bg)] px-4 py-2 text-xs text-[var(--muted)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>Breakdown:</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-2.5 bg-[var(--risk-high)]" aria-hidden="true" />
            Complexity 35%
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-2.5 bg-[var(--risk-med)]" aria-hidden="true" />
            Centrality 30%
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-2.5 bg-[var(--risk-low)]" aria-hidden="true" />
            Size 20%
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-2.5 bg-[var(--muted)]" aria-hidden="true" />
            Out 15%
          </span>
        </div>

        {(churnData || churnError || churnDisabledReason) && (
          <div className="text-xs">
            {churnError ? (
              <span className="text-[var(--risk-med)]">{churnError}</span>
            ) : churnDisabledReason ? (
              <span className="text-[var(--muted)]">{churnDisabledReason}</span>
            ) : churnData ? (
              <span
                className={
                  churnData.isRateLimited ? 'text-[var(--risk-med)]' : 'text-[var(--accent)]'
                }
              >
                Hotspot = risk × change frequency · {churnData.note}
              </span>
            ) : null}
          </div>
        )}
      </div>

      {confirmUnauthChurn && !hasToken && !churnData && !churnDisabledReason && (
        <div
          role="region"
          aria-label="GitHub unauthenticated churn quota warning"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--risk-med-soft)] px-4 py-2.5 text-xs"
        >
          <p className="max-w-3xl text-[var(--text)]">
            Sampling commit history without a token uses up to{' '}
            <span className="font-mono font-semibold">
              {UNAUTHENTICATED_CHURN_LIMIT + 1} of your 60/hr
            </span>{' '}
            unauthenticated GitHub API requests (capped at {UNAUTHENTICATED_CHURN_LIMIT} commits). Add
            a session token in the top bar for up to {AUTHENTICATED_CHURN_LIMIT} commits.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmUnauthChurn(false)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--text)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmUnauthChurn(false);
                onLoadChurn(false);
              }}
              className="h-8 rounded-md bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
            >
              Sample {UNAUTHENTICATED_CHURN_LIMIT} commits
            </button>
          </div>
        </div>
      )}

      <div className="max-h-[460px] overflow-auto">
        <table className="w-full min-w-[540px] border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-[var(--panel)]">
            <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--muted)]">
              <th scope="col" aria-sort={getAriaSort('path')} className="px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => toggleSort('path')}
                  className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                >
                  File {renderSortIcon('path')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('score')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('score')}
                  className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                >
                  Risk {renderSortIcon('score')}
                </button>
              </th>
              {churnData && (
                <>
                  <th scope="col" aria-sort={getAriaSort('hotspot')} className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('hotspot')}
                      className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                    >
                      Hotspot {renderSortIcon('hotspot')}
                    </button>
                  </th>
                  <th scope="col" aria-sort={getAriaSort('touches')} className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('touches')}
                      className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                    >
                      Touches {renderSortIcon('touches')}
                    </button>
                  </th>
                </>
              )}
              <th scope="col" className="hidden min-w-[140px] px-3 py-2.5 md:table-cell">
                Factors
              </th>
              <th scope="col" aria-sort={getAriaSort('complexity')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('complexity')}
                  className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                >
                  Cmplx {renderSortIcon('complexity')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('inDegree')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('inDegree')}
                  className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                >
                  In {renderSortIcon('inDegree')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('outDegree')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('outDegree')}
                  className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                >
                  Out {renderSortIcon('outDegree')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('loc')} className="px-4 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('loc')}
                  className="inline-flex min-h-[32px] items-center gap-1 hover:text-[var(--text)]"
                >
                  LOC {renderSortIcon('loc')}
                </button>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={churnData ? 9 : 7} className="px-4 py-8 text-center text-xs text-[var(--muted)]">
                  No files match the current filter.
                </td>
              </tr>
            ) : (
              rows.map(({ risk, node }) => {
                const isSelected = selectedPath === risk.path;
                const { complexity, centrality, size, outDegree } = risk.breakdown;
                const hotspot = hotspotScores.get(risk.path);
                return (
                  <tr
                    key={risk.path}
                    onClick={() => onSelectPath(risk.path)}
                    className={`cursor-pointer transition-colors duration-150 ${
                      isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--raised)]'
                    }`}
                  >
                    <td className="max-w-[260px] px-4 py-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPath(risk.path);
                        }}
                        className="block min-h-[32px] w-full truncate text-left font-mono text-xs"
                      >
                        <span className="text-[var(--muted)]">{dirPrefix(risk.path)}</span>
                        <span className={isSelected ? 'font-medium text-[var(--accent)]' : 'text-[var(--text)]'}>
                          {shortFileName(risk.path)}
                        </span>
                      </button>
                      {(node.isCycleMember || node.roles.includes('dead-candidate')) && (
                        <div className="mt-0.5 flex items-center gap-2 text-xs">
                          {node.isCycleMember && (
                            <span className="text-[var(--accent)]">cycle</span>
                          )}
                          {node.roles.includes('dead-candidate') && (
                            <span className="text-[var(--risk-med)]">dead candidate</span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                      <span className={`font-semibold ${riskTextClass(risk.level)}`}>
                        {risk.score}
                      </span>
                      <span className="ml-1.5 font-sans text-xs text-[var(--muted)]">
                        {riskLabel(risk.level)}
                      </span>
                    </td>
                    {churnData && (
                      <>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold text-[var(--risk-med)] tabular-nums">
                          {hotspot?.hotspotScore ?? 0}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[var(--text)] tabular-nums">
                          {hotspot?.touches ?? 0}
                        </td>
                      </>
                    )}
                    <td className="hidden px-3 py-2 md:table-cell">
                      <div
                        className="flex h-1.5 w-full max-w-[160px] overflow-hidden rounded-sm bg-[var(--raised)]"
                        title={`Complexity ${complexity} + Centrality ${centrality} + Size ${size} + Out ${outDegree} = ${risk.score}`}
                      >
                        <div className="h-full bg-[var(--risk-high)]" style={{ width: `${complexity}%` }} />
                        <div className="h-full bg-[var(--risk-med)]" style={{ width: `${centrality}%` }} />
                        <div className="h-full bg-[var(--risk-low)]" style={{ width: `${size}%` }} />
                        <div className="h-full bg-[var(--muted)]" style={{ width: `${outDegree}%` }} />
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--text)] tabular-nums">
                      {node.complexity}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--text)] tabular-nums">
                      {node.inDegree}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--text)] tabular-nums">
                      {node.outDegree}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-[var(--text)] tabular-nums">
                      {node.loc}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
