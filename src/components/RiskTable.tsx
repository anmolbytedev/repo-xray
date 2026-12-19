import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react';
import type { FileMetrics, RiskScore } from '../analyzer/types';
import { dirPrefix, riskLabel, riskTextClass, shortFileName } from '../lib/format';

type SortKey = 'score' | 'path' | 'complexity' | 'inDegree' | 'outDegree' | 'loc';
type SortDir = 'asc' | 'desc';

interface RiskTableProps {
  nodes: FileMetrics[];
  riskScores: RiskScore[];
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
}

export function RiskTable({
  nodes,
  riskScores,
  selectedPath,
  onSelectPath,
}: RiskTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [query, setQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<'all' | 'high' | 'medium'>('all');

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
  }, [riskScores, nodeByPath, query, levelFilter, sortKey, sortDir]);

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
      return <ArrowUpDown className="h-3 w-3 text-zinc-400" aria-hidden="true" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-sky-400" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3 w-3 text-sky-400" aria-hidden="true" />
    );
  };

  const getAriaSort = (key: SortKey): 'ascending' | 'descending' | 'none' => {
    if (sortKey !== key) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  };

  return (
    <section
      aria-labelledby="risk-table-heading"
      className="flex flex-col rounded-lg border border-zinc-800 bg-zinc-900/30"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
        <div>
          <h2 id="risk-table-heading" className="text-[13px] font-semibold text-zinc-100">
            Riskiest files
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Relative heuristic score (0–100). Select any row to inspect it in the graph.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <label htmlFor="risk-search-input" className="sr-only">
              Filter risk table by file path
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              id="risk-search-input"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter path..."
              className="h-9 w-40 rounded-md border border-zinc-800 bg-zinc-950 pr-2.5 pl-8 font-mono text-xs text-zinc-100 placeholder:font-sans placeholder:text-zinc-400 focus:border-sky-400 sm:h-7 sm:text-[11px]"
            />
          </div>

          <div
            role="group"
            aria-label="Filter by risk level"
            className="flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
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
                className={`h-8 whitespace-nowrap rounded px-2.5 text-[11px] font-medium transition-colors duration-150 sm:h-6 ${
                  levelFilter === opt.id
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-zinc-800/80 bg-zinc-950/60 px-4 py-1.5 text-[11px] text-zinc-400">
        <span>Breakdown:</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-2.5 bg-red-500" aria-hidden="true" />
          Complexity 35%
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-2.5 bg-amber-500" aria-hidden="true" />
          Centrality 30%
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-2.5 bg-emerald-500" aria-hidden="true" />
          Size 20%
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-2.5 bg-zinc-400" aria-hidden="true" />
          Out 15%
        </span>
      </div>

      <div className="max-h-[460px] overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-zinc-950">
            <tr className="border-b border-zinc-800 text-[11px] font-medium text-zinc-400">
              <th scope="col" aria-sort={getAriaSort('path')} className="px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => toggleSort('path')}
                  className="inline-flex items-center gap-1 hover:text-zinc-100"
                >
                  File {renderSortIcon('path')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('score')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('score')}
                  className="inline-flex items-center gap-1 hover:text-zinc-100"
                >
                  Risk {renderSortIcon('score')}
                </button>
              </th>
              <th scope="col" className="hidden min-w-[140px] px-3 py-2.5 md:table-cell">
                Factors
              </th>
              <th scope="col" aria-sort={getAriaSort('complexity')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('complexity')}
                  className="inline-flex items-center gap-1 hover:text-zinc-100"
                >
                  Cmplx {renderSortIcon('complexity')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('inDegree')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('inDegree')}
                  className="inline-flex items-center gap-1 hover:text-zinc-100"
                >
                  In {renderSortIcon('inDegree')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('outDegree')} className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('outDegree')}
                  className="inline-flex items-center gap-1 hover:text-zinc-100"
                >
                  Out {renderSortIcon('outDegree')}
                </button>
              </th>
              <th scope="col" aria-sort={getAriaSort('loc')} className="px-4 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('loc')}
                  className="inline-flex items-center gap-1 hover:text-zinc-100"
                >
                  LOC {renderSortIcon('loc')}
                </button>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-xs text-zinc-400">
                  No files match the current filter.
                </td>
              </tr>
            ) : (
              rows.map(({ risk, node }) => {
                const isSelected = selectedPath === risk.path;
                const { complexity, centrality, size, outDegree } = risk.breakdown;
                return (
                  <tr
                    key={risk.path}
                    onClick={() => onSelectPath(risk.path)}
                    className={`cursor-pointer transition-colors duration-150 ${
                      isSelected ? 'bg-sky-500/10' : 'hover:bg-zinc-900/80'
                    }`}
                  >
                    <td className="max-w-[260px] px-4 py-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPath(risk.path);
                        }}
                        className="block w-full truncate text-left font-mono text-xs"
                      >
                        <span className="text-zinc-400">{dirPrefix(risk.path)}</span>
                        <span className={isSelected ? 'font-medium text-sky-300' : 'text-zinc-100'}>
                          {shortFileName(risk.path)}
                        </span>
                      </button>
                      {(node.isCycleMember || node.roles.includes('dead-candidate')) && (
                        <div className="mt-0.5 flex items-center gap-2 text-[10px]">
                          {node.isCycleMember && <span className="text-red-400">cycle</span>}
                          {node.roles.includes('dead-candidate') && (
                            <span className="text-amber-400">dead candidate</span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                      <span className={`font-semibold ${riskTextClass(risk.level)}`}>
                        {risk.score}
                      </span>
                      <span className="ml-1.5 font-sans text-[10px] text-zinc-400">
                        {riskLabel(risk.level)}
                      </span>
                    </td>
                    <td className="hidden px-3 py-2 md:table-cell">
                      <div
                        className="flex h-1.5 w-full max-w-[160px] overflow-hidden rounded-sm bg-zinc-800"
                        title={`Complexity ${complexity} + Centrality ${centrality} + Size ${size} + Out ${outDegree} = ${risk.score}`}
                      >
                        <div className="h-full bg-red-500" style={{ width: `${complexity}%` }} />
                        <div className="h-full bg-amber-500" style={{ width: `${centrality}%` }} />
                        <div className="h-full bg-emerald-500" style={{ width: `${size}%` }} />
                        <div className="h-full bg-zinc-400" style={{ width: `${outDegree}%` }} />
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-zinc-300 tabular-nums">
                      {node.complexity}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-zinc-300 tabular-nums">
                      {node.inDegree}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-zinc-300 tabular-nums">
                      {node.outDegree}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-zinc-300 tabular-nums">
                      {node.loc}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
