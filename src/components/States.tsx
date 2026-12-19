import { AlertTriangle, ArrowUpRight, Clock, Trash2 } from 'lucide-react';
import type { AnalysisProgress, AnalyzerError } from '../analyzer';
import { formatRelativeTime } from '../lib/format';
import type { HistoryEntry } from '../lib/storage';

interface EmptyStateProps {
  history: HistoryEntry[];
  onSelectRepo: (fullName: string, isSample: boolean) => void;
  onLoadSample: () => void;
  onClearHistory: () => void;
}

const EXAMPLE_REPOS = [
  { slug: 'pallets/flask', lang: 'Python' },
  { slug: 'colinhacks/zod', lang: 'TypeScript' },
  { slug: 'sindresorhus/ky', lang: 'TypeScript' },
];

export function EmptyState({
  history,
  onSelectRepo,
  onLoadSample,
  onClearHistory,
}: EmptyStateProps) {
  return (
    <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-100 sm:text-3xl [text-wrap:balance]">
          Inspect dependencies, cycles, and risk hotspots in any public GitHub repo.
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-zinc-400">
          Paste a GitHub URL or <span className="font-mono text-zinc-200">owner/repo</span> above.
          Repo X-Ray runs static import analysis directly in your browser using the public GitHub
          API — no backend, no accounts, and no secrets required. Supports JavaScript, TypeScript,
          and Python up to 400 files per scan.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onLoadSample}
            className="h-9 rounded-md bg-zinc-100 px-4 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
          >
            Analyze sample-shop demo
          </button>
          <span className="text-xs text-zinc-400">
            Offline 9-file fixture with one intentional cycle and one dead-code candidate.
          </span>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-800/80 pt-4 text-xs text-zinc-400">
          <span>Public examples:</span>
          {EXAMPLE_REPOS.map((ex) => (
            <button
              key={ex.slug}
              type="button"
              onClick={() => onSelectRepo(ex.slug, false)}
              className="font-mono text-zinc-300 underline decoration-zinc-700 underline-offset-4 transition-colors hover:text-sky-400 hover:decoration-sky-400/60"
            >
              {ex.slug}{' '}
              <span className="font-sans text-zinc-400">({ex.lang})</span>
            </button>
          ))}
        </div>
      </div>

      <section className="mt-10 grid grid-cols-1 gap-px border border-zinc-800 bg-zinc-800 sm:grid-cols-3">
        <div className="bg-zinc-950 p-5">
          <h2 className="text-xs font-semibold text-zinc-200">Dependency graph</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
            Resolves relative imports, index files, <span className="font-mono">@/</span> aliases,
            and Python modules. Flags Tarjan strongly connected components as circular imports.
          </p>
        </div>
        <div className="bg-zinc-950 p-5">
          <h2 className="text-xs font-semibold text-zinc-200">Risk heuristic</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
            Ranks files 0–100 using branch complexity (35%), in-degree centrality (30%), size
            (20%), and out-degree (15%). Heuristic only — never predicts bugs directly.
          </p>
        </div>
        <div className="bg-zinc-950 p-5">
          <h2 className="text-xs font-semibold text-zinc-200">Onboarding &amp; cleanup</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
            Builds a top-10 reading order from entry points via BFS and lists unreferenced
            dead-code candidates you should verify before deleting.
          </p>
        </div>
      </section>

      {history.length > 0 && (
        <section className="mt-10">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
            <h2 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
              <Clock className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              Recent analyses
            </h2>
            <button
              type="button"
              onClick={onClearHistory}
              className="flex items-center gap-1 text-xs text-zinc-400 transition-colors hover:text-zinc-200"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              Clear history
            </button>
          </div>
          <ul className="divide-y divide-zinc-800/80 border-b border-zinc-800">
            {history.map((item) => (
              <li key={`${item.fullName}:${item.branch}`}>
                <button
                  type="button"
                  onClick={() => onSelectRepo(item.fullName, item.isSample)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-left transition-colors hover:bg-zinc-900/60 sm:px-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-xs font-medium text-zinc-100">
                      {item.fullName}
                    </span>
                    <span className="text-[11px] text-zinc-400">{item.branch}</span>
                    {item.isSample && (
                      <span className="text-[11px] text-sky-400">sample</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-400 tabular-nums">
                    <span>{item.files} files</span>
                    <span>{item.cycles} cycles</span>
                    <span>{item.deadCandidates} dead cand.</span>
                    <span className="font-sans">{formatRelativeTime(item.analyzedAt)}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

interface LoadingStateProps {
  progress: AnalysisProgress;
  repoLabel: string;
  onCancel: () => void;
}

export function LoadingState({ progress, repoLabel, onCancel }: LoadingStateProps) {
  const ratio =
    progress.total && progress.total > 0 && progress.completed !== undefined
      ? Math.min(1, progress.completed / progress.total)
      : null;

  return (
    <main
      className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
        <div>
          <p className="font-mono text-xs text-sky-400">{repoLabel}</p>
          <h1 className="mt-1 text-base font-semibold text-zinc-100">{progress.message}</h1>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="h-8 rounded-md border border-zinc-700 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
        >
          Cancel analysis
        </button>
      </div>

      {ratio !== null && (
        <div className="mt-3 h-1 w-full overflow-hidden bg-zinc-900">
          <div
            className="h-full bg-sky-400 transition-transform duration-150 ease-out"
            style={{
              width: '100%',
              transformOrigin: 'left',
              transform: `scaleX(${ratio})`,
            }}
          />
        </div>
      )}

      {/* Skeleton matching final report layout */}
      <div className="mt-6 grid grid-cols-2 gap-px border border-zinc-800 bg-zinc-800 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="bg-zinc-950 p-4">
            <div className="h-3 w-16 rounded bg-zinc-800/80" />
            <div className="mt-2.5 h-6 w-12 rounded bg-zinc-800/60" />
          </div>
        ))}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
        <div className="h-[520px] rounded-md border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="h-8 w-64 rounded bg-zinc-800/70" />
          <div className="mt-8 flex h-[400px] items-center justify-center">
            <div className="text-xs text-zinc-400">
              {progress.completed !== undefined && progress.total
                ? `Fetching source files (${progress.completed} / ${progress.total})...`
                : 'Preparing dependency graph...'}
            </div>
          </div>
        </div>
        <div className="h-[520px] rounded-md border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="h-4 w-32 rounded bg-zinc-800/70" />
          <div className="mt-4 space-y-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-7 w-full rounded bg-zinc-800/50" />
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}

interface ErrorStateProps {
  error: AnalyzerError;
  onRetry: () => void;
  onLoadSample: () => void;
  onDismiss: () => void;
}

const ERROR_TITLES: Record<AnalyzerError['code'], string> = {
  INVALID_URL: 'Invalid GitHub repository URL',
  NOT_FOUND_OR_PRIVATE: 'Repository not found or private',
  RATE_LIMITED: 'GitHub API rate limit reached',
  EMPTY_REPO: 'Repository is empty',
  NO_SUPPORTED_FILES: 'No supported source files found',
  NETWORK_OFFLINE: 'Network request failed',
  INVALID_RESPONSE: 'Unexpected response from GitHub',
  ABORTED: 'Analysis cancelled',
  HTTP_ERROR: 'GitHub request failed',
};

export function ErrorState({ error, onRetry, onLoadSample, onDismiss }: ErrorStateProps) {
  return (
    <main className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
      <div
        role="alert"
        className="rounded-md border border-red-900/70 bg-zinc-900/80 p-6"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-red-400"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <h1 className="text-sm font-semibold text-zinc-100">
              {ERROR_TITLES[error.code]}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-zinc-300">{error.message}</p>
            <p className="mt-2 font-mono text-[11px] text-zinc-400">
              Code: {error.code}
              {error.status ? ` · HTTP ${error.status}` : ''}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {error.code !== 'INVALID_URL' && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="h-8 rounded-md bg-zinc-100 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
                >
                  Try again
                </button>
              )}
              <button
                type="button"
                onClick={onLoadSample}
                className="h-8 rounded-md border border-zinc-700 bg-zinc-950 px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:border-zinc-600 hover:bg-zinc-800"
              >
                Run sample-shop demo
              </button>
              <button
                type="button"
                onClick={onDismiss}
                className="h-8 rounded-md px-3 text-xs text-zinc-400 transition-colors hover:text-zinc-200"
              >
                Back
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
