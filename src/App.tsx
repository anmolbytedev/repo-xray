import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  parseBoundaryRulesParam,
  serializeBoundaryRulesParam,
  type BoundaryPresetId,
} from './analyzer/boundaries';
import type { PrBlastReport } from './analyzer/pr';
import { AnalyzerError, type AnalysisProgress, type AnalysisReport } from './analyzer/types';
import { EmptyState, ErrorState, LoadingState } from './components/States';
import { TopBar } from './components/TopBar';
import {
  clearHistory,
  downloadTextFile,
  loadHistory,
  safeFilename,
  saveHistoryEntry,
  type HistoryEntry,
} from './lib/storage';
import { applyTheme, loadStoredTheme, type ThemeMode } from './lib/theme';

const ReportWorkspace = lazy(() =>
  import('./components/ReportWorkspace').then((m) => ({ default: m.ReportWorkspace }))
);

type ViewState =
  | { status: 'idle' }
  | { status: 'loading'; repoLabel: string; progress: AnalysisProgress }
  | { status: 'error'; error: AnalyzerError; lastTarget: string | null }
  | { status: 'ready'; report: AnalysisReport; prBlast: PrBlastReport | null };

function updateShareQueryParams(options: {
  repoParam?: string | null;
  prParam?: string | null;
  rules?: BoundaryPresetId[];
}) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (options.prParam !== undefined) {
      if (options.prParam) {
        url.searchParams.set('pr', options.prParam);
        url.searchParams.delete('repo');
      } else {
        url.searchParams.delete('pr');
      }
    }
    if (options.repoParam !== undefined) {
      if (options.repoParam) {
        url.searchParams.set('repo', options.repoParam);
        url.searchParams.delete('pr');
      } else {
        url.searchParams.delete('repo');
      }
    }
    if (options.rules !== undefined) {
      if (options.rules.length === 3) {
        url.searchParams.delete('rules');
      } else {
        url.searchParams.set('rules', serializeBoundaryRulesParam(options.rules));
      }
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history API restrictions in embedded sandboxes
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadStoredTheme());
  const [repoInput, setRepoInput] = useState('');
  const [hasInputError, setHasInputError] = useState(false);
  // Session-only GitHub token: kept exclusively in React memory (never localStorage/URL/logs)
  const [sessionToken, setSessionToken] = useState('');
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [view, setView] = useState<ViewState>({ status: 'idle' });
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const [prLoading, setPrLoading] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [boundaryRules, setBoundaryRules] = useState<BoundaryPresetId[]>(() => {
    if (typeof window === 'undefined') return ['layered', 'feature-isolation', 'no-test-leaks'];
    const params = new URLSearchParams(window.location.search);
    return parseBoundaryRulesParam(params.get('rules'));
  });

  const abortRef = useRef<AbortController | null>(null);
  const initialQueryHandledRef = useRef(false);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const cancelActiveAnalysis = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const handleToggleBoundaryRule = useCallback((rule: BoundaryPresetId) => {
    setBoundaryRules((prev) => {
      const next = prev.includes(rule) ? prev.filter((r) => r !== rule) : [...prev, rule];
      updateShareQueryParams({ rules: next });
      return next;
    });
  }, []);

  const runSampleAnalysis = useCallback(
    async (focusPath?: string) => {
      cancelActiveAnalysis();
      setHasInputError(false);
      setPrError(null);
      setRepoInput('sample/sample-shop');
      const { analyzeSampleRepo } = await import('./analyzer/report');
      const report = analyzeSampleRepo();
      setHistory(saveHistoryEntry(report));
      // Do NOT auto-select or dim nodes on report load unless explicitly clicked from preview
      setSelectedPath(focusPath ?? null);
      setView({ status: 'ready', report, prBlast: null });
      updateShareQueryParams({ repoParam: 'sample/sample-shop' });
    },
    [cancelActiveAnalysis]
  );

  const runSamplePrAnalysis = useCallback(async () => {
    cancelActiveAnalysis();
    setHasInputError(false);
    setPrError(null);
    setRepoInput('sample/sample-shop#42');
    const { buildSamplePrBlastReport } = await import('./analyzer/pr');
    const { report, prBlast } = buildSamplePrBlastReport();
    setHistory(saveHistoryEntry(report));
    setSelectedPath(null);
    setView({ status: 'ready', report, prBlast });
    updateShareQueryParams({ prParam: 'sample/sample-shop#42' });
  }, [cancelActiveAnalysis]);

  const runGitHubAnalysis = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      const lower = trimmed.toLowerCase();
      if (lower === 'sample/sample-shop#42' || lower === 'sample-shop#42') {
        void runSamplePrAnalysis();
        return;
      }
      if (lower === 'sample/sample-shop' || lower === 'sample-shop') {
        void runSampleAnalysis();
        return;
      }

      cancelActiveAnalysis();
      setSelectedPath(null);
      setPrError(null);

      let parsedInput;
      try {
        const { parseGitHubInput } = await import('./analyzer/url');
        parsedInput = parseGitHubInput(trimmed);
      } catch (err) {
        const analyzerError =
          err instanceof AnalyzerError
            ? err
            : new AnalyzerError(
                'INVALID_URL',
                'Enter a valid GitHub repository URL, PR URL, or owner/repo.'
              );
        setHasInputError(true);
        updateShareQueryParams({ repoParam: null, prParam: null });
        setView({ status: 'error', error: analyzerError, lastTarget: trimmed });
        return;
      }

      setHasInputError(false);
      updateShareQueryParams({ repoParam: null, prParam: null });
      const controller = new AbortController();
      abortRef.current = controller;

      if (parsedInput.kind === 'pr') {
        const prSlug = `${parsedInput.target.owner}/${parsedInput.target.repo}#${parsedInput.target.pullNumber}`;
        setRepoInput(prSlug);
        setPrLoading(true);
        setView({
          status: 'loading',
          repoLabel: prSlug,
          progress: { phase: 'validating', message: `Starting PR blast radius for ${prSlug}...` },
        });

        try {
          const { analyzeGitHubPr } = await import('./analyzer/pr');
          const { report, prBlast } = await analyzeGitHubPr(parsedInput.target, {
            token: sessionToken || undefined,
            signal: controller.signal,
            onProgress: (progress) => {
              if (controller.signal.aborted) return;
              setView({ status: 'loading', repoLabel: prSlug, progress });
            },
          });

          if (controller.signal.aborted) return;
          abortRef.current = null;
          setPrLoading(false);
          setHistory(saveHistoryEntry(report));
          setSelectedPath(null);
          setView({ status: 'ready', report, prBlast });
          updateShareQueryParams({ prParam: prSlug });
        } catch (err) {
          setPrLoading(false);
          if (err instanceof AnalyzerError && err.code === 'ABORTED') {
            abortRef.current = null;
            updateShareQueryParams({ repoParam: null, prParam: null });
            setView({ status: 'idle' });
            return;
          }
          abortRef.current = null;
          updateShareQueryParams({ repoParam: null, prParam: null });
          const analyzerError =
            err instanceof AnalyzerError
              ? err
              : new AnalyzerError(
                  'NETWORK_OFFLINE',
                  'An unexpected error occurred while analyzing the pull request.'
                );
          setView({ status: 'error', error: analyzerError, lastTarget: trimmed });
        }
        return;
      }

      const normalizedSlug = parsedInput.target.branch
        ? `${parsedInput.target.owner}/${parsedInput.target.repo}/tree/${parsedInput.target.branch}`
        : `${parsedInput.target.owner}/${parsedInput.target.repo}`;

      setRepoInput(normalizedSlug);
      setView({
        status: 'loading',
        repoLabel: normalizedSlug,
        progress: { phase: 'validating', message: `Starting analysis for ${normalizedSlug}...` },
      });

      try {
        const { analyzeGitHubRepoTarget } = await import('./analyzer/fetch');
        const report = await analyzeGitHubRepoTarget(parsedInput.target, {
          token: sessionToken || undefined,
          signal: controller.signal,
          onProgress: (progress) => {
            if (controller.signal.aborted) return;
            setView({ status: 'loading', repoLabel: normalizedSlug, progress });
          },
        });

        if (controller.signal.aborted) return;
        abortRef.current = null;
        setHistory(saveHistoryEntry(report));
        // Do NOT auto-select or dim nodes on initial load
        setSelectedPath(null);
        setView({ status: 'ready', report, prBlast: null });
        updateShareQueryParams({
          repoParam:
            report.repo.analyzedBranch !== report.repo.defaultBranch
              ? `${report.repo.fullName}/tree/${report.repo.analyzedBranch}`
              : report.repo.fullName,
        });
      } catch (err) {
        if (err instanceof AnalyzerError && err.code === 'ABORTED') {
          abortRef.current = null;
          updateShareQueryParams({ repoParam: null, prParam: null });
          setView({ status: 'idle' });
          return;
        }
        abortRef.current = null;
        updateShareQueryParams({ repoParam: null, prParam: null });
        const analyzerError =
          err instanceof AnalyzerError
            ? err
            : new AnalyzerError(
                'NETWORK_OFFLINE',
                'An unexpected error occurred while analyzing the repository.'
              );
        setView({ status: 'error', error: analyzerError, lastTarget: trimmed });
      }
    },
    [cancelActiveAnalysis, runSampleAnalysis, runSamplePrAnalysis, sessionToken]
  );

  const handleAnalyzeZipFile = useCallback(
    async (file: File) => {
      cancelActiveAnalysis();
      setHasInputError(false);
      setSelectedPath(null);
      setPrError(null);
      updateShareQueryParams({ repoParam: null, prParam: null });
      setRepoInput(`local/${file.name}`);
      setView({
        status: 'loading',
        repoLabel: file.name,
        progress: { phase: 'files', message: `Extracting ${file.name} locally in browser...` },
      });
      try {
        const buffer = await file.arrayBuffer();
        const { analyzeZipArrayBuffer } = await import('./analyzer/local');
        const report = await analyzeZipArrayBuffer(buffer, file.name);
        setSelectedPath(null);
        setView({ status: 'ready', report, prBlast: null });
      } catch (err) {
        const analyzerError =
          err instanceof AnalyzerError
            ? err
            : new AnalyzerError(
                'INVALID_URL',
                err instanceof Error ? err.message : 'Unable to read zip archive.'
              );
        setView({ status: 'error', error: analyzerError, lastTarget: file.name });
      }
    },
    [cancelActiveAnalysis]
  );

  const handlePickLocalFolder = useCallback(async () => {
    try {
      const picker = (
        window as unknown as {
          showDirectoryPicker?: (opts?: { mode?: string }) => Promise<{
            kind: 'directory';
            name: string;
            values: () => AsyncIterable<never>;
          }>;
        }
      ).showDirectoryPicker;
      if (!picker) return;

      const handle = await picker({ mode: 'read' });
      cancelActiveAnalysis();
      setHasInputError(false);
      setSelectedPath(null);
      setPrError(null);
      updateShareQueryParams({ repoParam: null, prParam: null });
      setRepoInput(`local/${handle.name}`);
      setView({
        status: 'loading',
        repoLabel: handle.name,
        progress: { phase: 'files', message: `Reading local folder "${handle.name}"...` },
      });

      const { collectEntriesFromDirectoryHandle, analyzeLocalEntries } = await import(
        './analyzer/local'
      );
      const entries = await collectEntriesFromDirectoryHandle(handle);
      const report = await analyzeLocalEntries(entries, handle.name, 'local-folder');
      setView({ status: 'ready', report, prBlast: null });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const analyzerError =
        err instanceof AnalyzerError
          ? err
          : new AnalyzerError(
              'NO_SUPPORTED_FILES',
              err instanceof Error ? err.message : 'Could not read local folder.'
            );
      setView({ status: 'error', error: analyzerError, lastTarget: 'local folder' });
    }
  }, [cancelActiveAnalysis]);

  const handleSelectFolderFiles = useCallback(
    async (files: FileList) => {
      cancelActiveAnalysis();
      setHasInputError(false);
      setSelectedPath(null);
      setPrError(null);
      updateShareQueryParams({ repoParam: null, prParam: null });
      setView({
        status: 'loading',
        repoLabel: 'local folder',
        progress: { phase: 'files', message: 'Reading selected local files...' },
      });
      try {
        const { collectEntriesFromFileList, analyzeLocalEntries } = await import('./analyzer/local');
        const { entries, rootName } = await collectEntriesFromFileList(files);
        setRepoInput(`local/${rootName}`);
        const report = await analyzeLocalEntries(entries, rootName, 'local-folder');
        setView({ status: 'ready', report, prBlast: null });
      } catch (err) {
        const analyzerError =
          err instanceof AnalyzerError
            ? err
            : new AnalyzerError(
                'NO_SUPPORTED_FILES',
                err instanceof Error ? err.message : 'Could not read selected folder.'
              );
        setView({ status: 'error', error: analyzerError, lastTarget: 'local folder' });
      }
    },
    [cancelActiveAnalysis]
  );

  const handleDropLocalItems = useCallback(
    async (dataTransfer: DataTransfer) => {
      const items = Array.from(dataTransfer.items ?? []);
      const files = Array.from(dataTransfer.files ?? []);

      // Check for single .zip file drop first
      const zipFile = files.find((f) => f.name.toLowerCase().endsWith('.zip'));
      if (zipFile && files.length === 1) {
        void handleAnalyzeZipFile(zipFile);
        return;
      }

      // Try WebKit directory entry drag-drop
      const firstItem = items[0] as
        | (DataTransferItem & { webkitGetAsEntry?: () => { isDirectory: boolean; isFile: boolean; name: string; fullPath: string } | null })
        | undefined;
      const entry = firstItem?.webkitGetAsEntry?.();

      if (entry && entry.isDirectory) {
        cancelActiveAnalysis();
        setHasInputError(false);
        setSelectedPath(null);
        setPrError(null);
        updateShareQueryParams({ repoParam: null, prParam: null });
        setRepoInput(`local/${entry.name}`);
        setView({
          status: 'loading',
          repoLabel: entry.name,
          progress: { phase: 'files', message: `Reading dropped folder "${entry.name}"...` },
        });
        try {
          const { collectEntriesFromWebkitEntry, analyzeLocalEntries } = await import(
            './analyzer/local'
          );
          const localEntries = await collectEntriesFromWebkitEntry(entry);
          const report = await analyzeLocalEntries(localEntries, entry.name, 'local-folder');
          setView({ status: 'ready', report, prBlast: null });
        } catch (err) {
          const analyzerError =
            err instanceof AnalyzerError
              ? err
              : new AnalyzerError(
                  'NO_SUPPORTED_FILES',
                  err instanceof Error ? err.message : 'Could not read dropped folder.'
                );
          setView({ status: 'error', error: analyzerError, lastTarget: entry.name });
        }
        return;
      }

      if (files.length > 0) {
        void handleSelectFolderFiles(dataTransfer.files);
      }
    },
    [cancelActiveAnalysis, handleAnalyzeZipFile, handleSelectFolderFiles]
  );

  // Auto-load ?pr= or ?repo= on first mount
  useEffect(() => {
    if (initialQueryHandledRef.current) return;
    initialQueryHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const prParam = params.get('pr')?.trim();
    if (prParam) {
      if (
        prParam.toLowerCase() === 'sample/sample-shop#42' ||
        prParam.toLowerCase() === 'sample-shop#42'
      ) {
        void runSamplePrAnalysis();
      } else {
        setRepoInput(prParam);
        void runGitHubAnalysis(prParam);
      }
      return;
    }

    const repoParam = params.get('repo')?.trim();
    if (!repoParam) return;
    if (
      repoParam.toLowerCase() === 'sample/sample-shop' ||
      repoParam.toLowerCase() === 'sample-shop'
    ) {
      void runSampleAnalysis();
    } else {
      setRepoInput(repoParam);
      void runGitHubAnalysis(repoParam);
    }
  }, [runGitHubAnalysis, runSampleAnalysis, runSamplePrAnalysis]);

  // Escape clears active file selection
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && selectedPath) {
        setSelectedPath(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedPath]);

  useEffect(() => {
    return () => {
      cancelActiveAnalysis();
    };
  }, [cancelActiveAnalysis]);

  const handleResetHome = () => {
    cancelActiveAnalysis();
    setHasInputError(false);
    setSelectedPath(null);
    setPrError(null);
    setView({ status: 'idle' });
    updateShareQueryParams({ repoParam: null, prParam: null });
  };

  const handleSelectFromHistoryOrExample = (fullName: string, isSample: boolean) => {
    if (isSample) {
      void runSampleAnalysis();
    } else {
      void runGitHubAnalysis(fullName);
    }
  };

  const handleClearHistory = () => {
    clearHistory();
    setHistory([]);
  };

  const handleSelectFile = useCallback((path: string | null) => {
    setSelectedPath(path);
  }, []);

  const handleExportJson = async (report: AnalysisReport) => {
    const { formatReportAsJson } = await import('./analyzer/report');
    downloadTextFile(
      safeFilename(report.repo.fullName, 'json'),
      formatReportAsJson(report),
      'application/json;charset=utf-8'
    );
  };

  const handleExportMarkdown = async (report: AnalysisReport) => {
    const { formatReportAsMarkdown } = await import('./analyzer/report');
    downloadTextFile(
      safeFilename(report.repo.fullName, 'md'),
      formatReportAsMarkdown(report),
      'text/markdown;charset=utf-8'
    );
  };

  const handleCopyShareUrl = async (report: AnalysisReport) => {
    const url = new URL(window.location.href);
    if (view.status === 'ready' && view.prBlast) {
      const prSlug = `${report.repo.fullName}#${view.prBlast.pr.number}`;
      url.searchParams.set('pr', prSlug);
      url.searchParams.delete('repo');
    } else {
      const param = report.repo.isSample
        ? 'sample/sample-shop'
        : report.repo.analyzedBranch !== report.repo.defaultBranch
          ? `${report.repo.fullName}/tree/${report.repo.analyzedBranch}`
          : report.repo.fullName;
      url.searchParams.set('repo', param);
      url.searchParams.delete('pr');
    }
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 1800);
    }
  };

  const commitSha = typeof __APP_COMMIT_SHA__ === 'string' && __APP_COMMIT_SHA__ ? __APP_COMMIT_SHA__ : 'local';
  const isGitHexSha = /^[0-9a-f]{7,}$/i.test(commitSha);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)] text-[var(--text)]">
      <TopBar
        repoInput={repoInput}
        onRepoInputChange={setRepoInput}
        onAnalyzeSubmit={(val) => void runGitHubAnalysis(val)}
        onLoadSample={() => void runSampleAnalysis()}
        onResetHome={handleResetHome}
        isLoading={view.status === 'loading'}
        onCancel={() => {
          cancelActiveAnalysis();
          updateShareQueryParams({ repoParam: null, prParam: null });
          setView({ status: 'idle' });
        }}
        sessionToken={sessionToken}
        onSessionTokenChange={setSessionToken}
        hasInputError={hasInputError}
        onClearInputError={() => setHasInputError(false)}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <div className="flex flex-1 flex-col">
        {view.status === 'idle' && (
          <EmptyState
            repoInput={repoInput}
            onRepoInputChange={(val) => {
              setRepoInput(val);
              if (hasInputError) setHasInputError(false);
            }}
            onAnalyzeSubmit={(val) => void runGitHubAnalysis(val)}
            history={history}
            onSelectRepo={handleSelectFromHistoryOrExample}
            onLoadSample={(focusPath) => void runSampleAnalysis(focusPath)}
            onLoadSamplePr={() => void runSamplePrAnalysis()}
            onClearHistory={handleClearHistory}
            onPickLocalFolder={() => void handlePickLocalFolder()}
            onSelectFolderFiles={(files) => void handleSelectFolderFiles(files)}
            onSelectZipFile={(file) => void handleAnalyzeZipFile(file)}
            onDropLocalItems={(dt) => void handleDropLocalItems(dt)}
          />
        )}

        {view.status === 'loading' && (
          <LoadingState
            progress={view.progress}
            repoLabel={view.repoLabel}
            onCancel={() => {
              cancelActiveAnalysis();
              updateShareQueryParams({ repoParam: null, prParam: null });
              setView({ status: 'idle' });
            }}
          />
        )}

        {view.status === 'error' && (
          <ErrorState
            error={view.error}
            lastTarget={view.lastTarget}
            onRetry={() => {
              if (view.lastTarget) void runGitHubAnalysis(view.lastTarget);
            }}
            onSelectExample={(slug) => void runGitHubAnalysis(slug)}
            onLoadSample={() => void runSampleAnalysis()}
            onDismiss={handleResetHome}
          />
        )}

        {view.status === 'ready' && (
          <Suspense
            fallback={
              <div className="mx-auto max-w-[1600px] px-4 py-8 text-xs text-[var(--muted)] sm:px-6">
                Loading analysis workspace...
              </div>
            }
          >
            <ReportWorkspace
              report={view.report}
              prBlast={view.prBlast}
              prLoading={prLoading}
              prError={prError}
              onAnalyzePr={(raw) => void runGitHubAnalysis(raw)}
              onLoadSamplePr={() => void runSamplePrAnalysis()}
              boundaryRules={boundaryRules}
              onToggleBoundaryRule={handleToggleBoundaryRule}
              sessionToken={sessionToken}
              selectedPath={selectedPath}
              onSelectPath={handleSelectFile}
              onShareLink={(r) => void handleCopyShareUrl(r)}
              onExportJson={(r) => void handleExportJson(r)}
              onExportMarkdown={(r) => void handleExportMarkdown(r)}
              copiedShare={copiedShare}
            />
          </Suspense>
        )}
      </div>

      <footer className="border-t border-[var(--border)] px-4 py-4 text-xs text-[var(--muted)] sm:px-6">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2">
          <span>
            Repo X-Ray · Client-side static analysis · Repository content treated as untrusted text.
          </span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Heuristics only — verify before modifying production code.</span>
            <span aria-hidden="true">·</span>
            {isGitHexSha ? (
              <a
                href={`https://github.com/anmolbytedev/repo-xray/commit/${commitSha}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-xs text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)]"
              >
                commit {commitSha}
              </a>
            ) : (
              <span className="font-mono text-xs">commit {commitSha}</span>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
