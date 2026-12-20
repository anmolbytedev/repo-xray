import { Suspense, lazy, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Clock,
  FileArchive,
  FolderOpen,
  GitPullRequest,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { AnalysisProgress, AnalyzerError } from '../analyzer/types';
import { formatRelativeTime } from '../lib/format';
import type { HistoryEntry } from '../lib/storage';

const MiniSamplePreview = lazy(() =>
  import('./MiniSamplePreview').then((m) => ({ default: m.MiniSamplePreview }))
);

interface EmptyStateProps {
  repoInput: string;
  onRepoInputChange: (value: string) => void;
  onAnalyzeSubmit: (rawValue: string) => void;
  history: HistoryEntry[];
  onSelectRepo: (fullName: string, isSample: boolean) => void;
  onLoadSample: (focusPath?: string) => void;
  onLoadSamplePr: () => void;
  onClearHistory: () => void;
  onPickLocalFolder: () => void;
  onSelectFolderFiles: (files: FileList) => void;
  onSelectZipFile: (file: File) => void;
  onDropLocalItems: (dataTransfer: DataTransfer) => void;
  localError?: string | null;
}

const EXAMPLE_REPOS = [
  { slug: 'pallets/flask', lang: 'Python' },
  { slug: 'colinhacks/zod', lang: 'TypeScript' },
  { slug: 'sindresorhus/ky', lang: 'TypeScript' },
];

export function EmptyState({
  repoInput,
  onRepoInputChange,
  onAnalyzeSubmit,
  history,
  onSelectRepo,
  onLoadSample,
  onLoadSamplePr,
  onClearHistory,
  onPickLocalFolder,
  onSelectFolderFiles,
  onSelectZipFile,
  onDropLocalItems,
  localError,
}: EmptyStateProps) {
  const [dragActive, setDragActive] = useState(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const handleHeroSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onAnalyzeSubmit(repoInput);
  };

  const handleFolderButtonClick = () => {
    const hasFsAccess =
      typeof window !== 'undefined' &&
      'showDirectoryPicker' in window &&
      typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
    if (hasFsAccess) {
      onPickLocalFolder();
    } else {
      folderInputRef.current?.click();
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    if (event.dataTransfer) {
      onDropLocalItems(event.dataTransfer);
    }
  };

  return (
    <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col justify-center gap-6 px-4 py-5 sm:px-6 lg:gap-7 lg:py-6">
      <div className="grid grid-cols-1 gap-7 lg:grid-cols-[1.04fr_1.06fr] lg:items-center lg:gap-10">
        {/* Left: Headline, PR/Repo URL input, sample CTAs, private local dropzone, history */}
        <div className="min-w-0">
          <h1 className="max-w-xl text-[24px] leading-[1.18] font-semibold tracking-[-0.025em] text-[var(--text)] sm:text-[28px] [text-wrap:balance]">
            Inspect PR blast radius, unused exports, and risk hotspots in any codebase.
          </h1>
          <p className="mt-3 max-w-xl text-[14px] leading-relaxed text-[var(--muted)]">
            Paste any public GitHub repo or Pull Request URL, or drop a private local folder /{' '}
            <span className="font-mono text-[13px] text-[var(--text)]">.zip</span> — static analysis
            runs 100% in your browser.
          </p>

          <form
            onSubmit={handleHeroSubmit}
            className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center"
            noValidate
          >
            <label htmlFor="hero-repo-input" className="sr-only">
              GitHub repository URL, PR URL, or owner/repo
            </label>
            <input
              id="hero-repo-input"
              type="text"
              value={repoInput}
              onChange={(e) => onRepoInputChange(e.target.value)}
              placeholder="owner/repo, PR URL, or owner/repo#123"
              autoComplete="off"
              spellCheck={false}
              className="h-10 w-full shrink-0 rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 font-mono text-[13px] text-[var(--text)] placeholder:font-sans placeholder:text-[var(--muted)] transition-colors duration-150 hover:border-[var(--border-strong)] focus:border-[var(--accent)] sm:w-auto sm:min-w-0 sm:flex-1"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="h-10 flex-1 shrink-0 whitespace-nowrap rounded-md bg-[var(--btn-primary-bg)] px-4 text-[13px] font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)] sm:flex-initial"
              >
                Analyze
              </button>
              <button
                type="button"
                onClick={() => onLoadSample()}
                className="h-10 shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-3.5 text-[13px] font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)]"
              >
                Sample-shop
              </button>
              <button
                type="button"
                onClick={onLoadSamplePr}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 text-[13px] font-medium text-[var(--accent)] transition-colors duration-150 hover:border-[var(--accent)]"
              >
                <GitPullRequest className="h-3.5 w-3.5" aria-hidden="true" />
                Sample PR #42
              </button>
            </div>
          </form>

          <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
            <span>Public examples:</span>
            {EXAMPLE_REPOS.map((ex) => (
              <button
                key={ex.slug}
                type="button"
                onClick={() => onSelectRepo(ex.slug, false)}
                className="inline-flex min-h-[34px] items-center gap-1 font-mono text-[12px] text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)] sm:min-h-[32px]"
              >
                <span>{ex.slug}</span>
                <span className="font-sans text-[var(--muted)]">({ex.lang})</span>
              </button>
            ))}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
            <span>Offline samples:</span>
            {[
              { slug: 'sample/sample-shop', label: 'TypeScript' },
              { slug: 'sample/sample-go', label: 'Go' },
              { slug: 'sample/sample-java', label: 'Java' },
              { slug: 'sample/sample-rust', label: 'Rust' },
            ].map((sample) => (
              <button
                key={sample.slug}
                type="button"
                onClick={() => onSelectRepo(sample.slug, true)}
                className="inline-flex min-h-[36px] items-center font-mono text-[12px] text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)] sm:min-h-[28px]"
              >
                {sample.label}
              </button>
            ))}
          </div>

          {/* Local Folder / Zip Drag-Drop Zone */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            aria-label="Private local folder or zip archive analysis"
            className={`mt-4 flex flex-col gap-3 rounded-lg border border-dashed px-4 py-3 transition-colors duration-150 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between ${
              dragActive
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border-strong)] bg-[var(--panel)]'
            }`}
          >
            <div className="min-w-0 sm:flex-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span>Private code never leaves your machine</span>
              </div>
              <p className="mt-0.5 text-xs text-[var(--muted)]">
                Drag &amp; drop a folder or <span className="font-mono">.zip</span> — source files
                stay in your browser; optional opt-in OSV checks send package names &amp; versions only.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleFolderButtonClick}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                Open folder
              </button>
              <button
                type="button"
                onClick={() => zipInputRef.current?.click()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)]"
              >
                <FileArchive className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                Upload .zip
              </button>
            </div>

            <input
              ref={folderInputRef}
              type="file"
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              multiple
              // eslint-disable-next-line react/no-unknown-property
              {...({ webkitdirectory: '' } as Record<string, string>)}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onSelectFolderFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onSelectZipFile(file);
                }
                e.target.value = '';
              }}
            />

            {localError && (
              <div
                role="alert"
                className="flex w-full basis-full items-start gap-2 rounded-md border border-[var(--risk-high)]/50 bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)]"
              >
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--risk-high)]"
                  aria-hidden="true"
                />
                <span>{localError}</span>
              </div>
            )}
          </div>

          {history.length > 0 && (
            <section className="mt-5">
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-2">
                <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Clock className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  Recent analyses
                </h2>
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="flex min-h-[40px] items-center gap-1 text-xs text-[var(--muted)] transition-colors duration-150 hover:text-[var(--text)] sm:min-h-[32px]"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  Clear history
                </button>
              </div>
              <ul className="divide-y divide-[var(--border)] border-b border-[var(--border)]">
                {history.map((item) => (
                  <li key={`${item.fullName}:${item.branch}`}>
                    <button
                      type="button"
                      onClick={() => onSelectRepo(item.fullName, item.isSample)}
                      className="flex min-h-[40px] w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-left transition-colors duration-150 hover:bg-[var(--raised)] sm:px-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-mono text-xs font-medium text-[var(--text)]">
                          {item.fullName}
                        </span>
                        <span className="text-xs text-[var(--muted)]">{item.branch}</span>
                        {item.isSample && (
                          <span className="text-xs text-[var(--accent)]">sample</span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 font-mono text-xs text-[var(--muted)] tabular-nums">
                        <span>
                          {item.files} {item.files === 1 ? 'file' : 'files'}
                        </span>
                        <span>
                          {item.cycles} {item.cycles === 1 ? 'cycle' : 'cycles'}
                        </span>
                        <span className="font-sans">{formatRelativeTime(item.analyzedAt)}</span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {/* Right: Live rendered sample-shop preview */}
        <Suspense
          fallback={
            <div className="flex flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--panel)]">
              <div className="h-[42px] border-b border-[var(--border)] bg-[var(--panel)]" />
              <div className="h-[300px] w-full bg-[var(--canvas-bg)] sm:h-[340px]" />
              <div className="h-[58px] border-t border-[var(--border)] bg-[var(--panel)]" />
            </div>
          }
        >
          <MiniSamplePreview onOpenSample={onLoadSample} />
        </Suspense>
      </div>

      {/* Bottom Strip: How it works (3 steps) + What it checks (4 signals) */}
      <section
        aria-label="How Repo X-Ray works and what it checks"
        className="grid grid-cols-1 divide-y divide-[var(--border)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--panel)] lg:grid-cols-12 lg:divide-x lg:divide-y-0"
      >
        <div className="grid grid-cols-1 divide-y divide-[var(--border)] sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:col-span-7">
          <div className="px-4 py-3.5">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
              <span className="font-mono text-xs text-[var(--accent)] tabular-nums">01</span>
              <h2>Repo, PR, or local zip</h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
              Reads GitHub trees, Pull Request diffs, or local folders/zips offline in your browser.
            </p>
          </div>

          <div className="px-4 py-3.5">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
              <span className="font-mono text-xs text-[var(--accent)] tabular-nums">02</span>
              <h2>Graph &amp; boundary audit</h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
              Builds TS/JS, Python, Go, Java &amp; Rust import graphs, checks layer presets, and
              audits exports.
            </p>
          </div>

          <div className="px-4 py-3.5">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
              <span className="font-mono text-xs text-[var(--accent)] tabular-nums">03</span>
              <h2>Blast radius &amp; exports</h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
              Ranks PR dependents by risk, scans OSV advisories, and copies AI packs or badges.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 bg-[var(--raised)] px-4 py-3.5 lg:col-span-5">
          <div>
            <h3 className="text-xs font-semibold text-[var(--text)]">PR blast radius</h3>
            <p className="mt-0.5 text-xs text-[var(--muted)]">Affected files &amp; cycles touched</p>
          </div>
          <div>
            <h3 className="text-xs font-semibold text-[var(--text)]">Knip-lite &amp; OSV.dev</h3>
            <p className="mt-0.5 text-xs text-[var(--muted)]">Unused exports &amp; package vulns</p>
          </div>
          <div>
            <h3 className="text-xs font-semibold text-[var(--text)]">Boundary presets</h3>
            <p className="mt-0.5 text-xs text-[var(--muted)]">Layers, features &amp; test leaks</p>
          </div>
          <div>
            <h3 className="text-xs font-semibold text-[var(--text)]">Cycles &amp; hotspots</h3>
            <p className="mt-0.5 text-xs text-[var(--muted)]">Tarjan SCC &amp; commit churn</p>
          </div>
        </div>
      </section>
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
      className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-6"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div>
          <p className="font-mono text-xs text-[var(--accent)]">{repoLabel}</p>
          <h1 className="mt-1 text-base font-semibold text-[var(--text)]">{progress.message}</h1>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="h-10 rounded-md border border-[var(--border-strong)] bg-[var(--panel)] px-3.5 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] sm:h-8"
        >
          Cancel analysis
        </button>
      </div>

      {ratio !== null && (
        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-[var(--raised)]">
          <div
            className="h-full bg-[var(--accent)] transition-transform duration-150 ease-out"
            style={{
              width: '100%',
              transformOrigin: 'left',
              transform: `scaleX(${ratio})`,
            }}
          />
        </div>
      )}

      {/* Skeleton matching final report layout */}
      <div className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--border)] sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="bg-[var(--panel)] p-4">
            <div className="h-3 w-16 rounded bg-[var(--raised)]" />
            <div className="mt-2.5 h-6 w-12 rounded bg-[var(--raised)]" />
          </div>
        ))}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-[1fr_340px]">
        <div className="h-[460px] rounded-lg border border-[var(--border)] bg-[var(--panel)] p-4">
          <div className="h-7 w-64 rounded bg-[var(--raised)]" />
          <div className="mt-8 flex h-[340px] items-center justify-center">
            <div className="text-xs text-[var(--muted)]">
              {progress.completed !== undefined && progress.total
                ? `Fetching source files (${progress.completed} / ${progress.total})...`
                : 'Preparing dependency graph...'}
            </div>
          </div>
        </div>
        <div className="h-[460px] rounded-lg border border-[var(--border)] bg-[var(--panel)] p-4">
          <div className="h-4 w-32 rounded bg-[var(--raised)]" />
          <div className="mt-4 space-y-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-7 w-full rounded bg-[var(--raised)]" />
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}

interface ErrorStateProps {
  error: AnalyzerError;
  lastTarget: string | null;
  onRetry: () => void;
  onSelectExample: (slug: string) => void;
  onLoadSample: () => void;
  onDismiss: () => void;
}

const ERROR_TITLES: Record<AnalyzerError['code'], string> = {
  INVALID_URL: 'Invalid input or archive',
  NOT_FOUND_OR_PRIVATE: 'Repository or PR not found or private',
  RATE_LIMITED: 'GitHub API rate limit reached',
  EMPTY_REPO: 'Repository or folder is empty',
  NO_SUPPORTED_FILES: 'No supported source files found',
  NETWORK_OFFLINE: 'Network request failed',
  INVALID_RESPONSE: 'Unexpected response from GitHub',
  ABORTED: 'Analysis cancelled',
  HTTP_ERROR: 'GitHub request failed',
};

export function ErrorState({
  error,
  lastTarget,
  onRetry,
  onSelectExample,
  onLoadSample,
  onDismiss,
}: ErrorStateProps) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-4 py-10 sm:px-6">
      <div
        role="alert"
        className="rounded-lg border border-[var(--risk-high)]/50 bg-[var(--panel)] p-6"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--risk-high)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h1 className="text-base font-semibold text-[var(--text)]">
                {ERROR_TITLES[error.code]}
              </h1>
              <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                {error.code}
                {error.status ? ` · HTTP ${error.status}` : ''}
              </span>
            </div>

            {lastTarget && (
              <p className="mt-1 truncate font-mono text-xs text-[var(--muted)]">
                Input: {lastTarget}
              </p>
            )}

            <p className="mt-3 text-[13px] leading-relaxed text-[var(--text)]">{error.message}</p>

            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {error.code !== 'INVALID_URL' && Boolean(lastTarget) && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="h-10 rounded-md bg-[var(--btn-primary-bg)] px-4 text-xs font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)] sm:h-8"
                >
                  Try again
                </button>
              )}
              <button
                type="button"
                onClick={onLoadSample}
                className="h-10 rounded-md border border-[var(--border-strong)] bg-[var(--raised)] px-3.5 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--accent)] sm:h-8"
              >
                Run sample-shop demo
              </button>
              <button
                type="button"
                onClick={onDismiss}
                className="h-10 rounded-md border border-[var(--border)] bg-[var(--panel)] px-3.5 text-xs font-medium text-[var(--muted)] transition-colors duration-150 hover:text-[var(--text)] sm:h-8"
              >
                Return home
              </button>
            </div>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-[var(--border)] pt-5 sm:grid-cols-2">
          <div>
            <h2 className="text-xs font-semibold text-[var(--text)]">Accepted formats</h2>
            <ul className="mt-2 space-y-1 font-mono text-xs text-[var(--muted)]">
              <li>https://github.com/owner/repo</li>
              <li>https://github.com/owner/repo/pull/123</li>
              <li>owner/repo · owner/repo#123</li>
            </ul>
          </div>
          <div>
            <h2 className="text-xs font-semibold text-[var(--text)]">Try a public repository</h2>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {EXAMPLE_REPOS.map((ex) => (
                <button
                  key={ex.slug}
                  type="button"
                  onClick={() => onSelectExample(ex.slug)}
                  className="inline-flex min-h-[40px] items-center font-mono text-xs text-[var(--accent)] underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--accent)] sm:min-h-[30px]"
                >
                  {ex.slug}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
