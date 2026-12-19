import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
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

const ReportWorkspace = lazy(() =>
  import('./components/ReportWorkspace').then((m) => ({ default: m.ReportWorkspace }))
);

type ViewState =
  | { status: 'idle' }
  | { status: 'loading'; repoLabel: string; progress: AnalysisProgress }
  | { status: 'error'; error: AnalyzerError; lastTarget: string | null }
  | { status: 'ready'; report: AnalysisReport };

function updateShareQueryParam(repoParam: string | null) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (repoParam) {
      url.searchParams.set('repo', repoParam);
    } else {
      url.searchParams.delete('repo');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history API restrictions in embedded sandboxes
  }
}

export default function App() {
  const [repoInput, setRepoInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  // Session-only GitHub token: kept exclusively in React memory (never localStorage/URL/logs)
  const [sessionToken, setSessionToken] = useState('');
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [view, setView] = useState<ViewState>({ status: 'idle' });
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const initialQueryHandledRef = useRef(false);

  const cancelActiveAnalysis = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const runSampleAnalysis = useCallback(
    async (focusPath?: string) => {
      cancelActiveAnalysis();
      setInputError(null);
      setRepoInput('sample/sample-shop');
      const { analyzeSampleRepo } = await import('./analyzer/report');
      const report = analyzeSampleRepo();
      setHistory(saveHistoryEntry(report));
      // Do NOT auto-select or dim nodes on report load unless explicitly clicked from preview
      setSelectedPath(focusPath ?? null);
      setView({ status: 'ready', report });
      updateShareQueryParam('sample/sample-shop');
    },
    [cancelActiveAnalysis]
  );

  const runGitHubAnalysis = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (
        trimmed.toLowerCase() === 'sample/sample-shop' ||
        trimmed.toLowerCase() === 'sample-shop'
      ) {
        void runSampleAnalysis();
        return;
      }

      cancelActiveAnalysis();
      setSelectedPath(null);

      let normalizedSlug: string;
      try {
        const { parseGitHubRepoUrl } = await import('./analyzer/url');
        const parsed = parseGitHubRepoUrl(trimmed);
        normalizedSlug = parsed.branch
          ? `${parsed.owner}/${parsed.repo}/tree/${parsed.branch}`
          : `${parsed.owner}/${parsed.repo}`;
      } catch (err) {
        const analyzerError =
          err instanceof AnalyzerError
            ? err
            : new AnalyzerError(
                'INVALID_URL',
                'Enter a valid GitHub repository URL or owner/repo.'
              );
        setInputError(analyzerError.message);
        updateShareQueryParam(null);
        setView({ status: 'error', error: analyzerError, lastTarget: trimmed });
        return;
      }

      setInputError(null);
      updateShareQueryParam(null);
      const controller = new AbortController();
      abortRef.current = controller;

      setRepoInput(normalizedSlug);
      setView({
        status: 'loading',
        repoLabel: normalizedSlug,
        progress: { phase: 'validating', message: `Starting analysis for ${normalizedSlug}...` },
      });

      try {
        const { analyzeGitHubRepo } = await import('./analyzer/fetch');
        const report = await analyzeGitHubRepo(trimmed, {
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
        setView({ status: 'ready', report });
        updateShareQueryParam(
          report.repo.analyzedBranch !== report.repo.defaultBranch
            ? `${report.repo.fullName}/tree/${report.repo.analyzedBranch}`
            : report.repo.fullName
        );
      } catch (err) {
        if (err instanceof AnalyzerError && err.code === 'ABORTED') {
          abortRef.current = null;
          updateShareQueryParam(null);
          setView({ status: 'idle' });
          return;
        }
        abortRef.current = null;
        updateShareQueryParam(null);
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
    [cancelActiveAnalysis, runSampleAnalysis, sessionToken]
  );

  // Auto-load ?repo=owner/name or ?repo=sample/sample-shop on first mount
  useEffect(() => {
    if (initialQueryHandledRef.current) return;
    initialQueryHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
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
  }, [runGitHubAnalysis, runSampleAnalysis]);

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
    setInputError(null);
    setSelectedPath(null);
    setView({ status: 'idle' });
    updateShareQueryParam(null);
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
    const param = report.repo.isSample
      ? 'sample/sample-shop'
      : report.repo.analyzedBranch !== report.repo.defaultBranch
        ? `${report.repo.fullName}/tree/${report.repo.analyzedBranch}`
        : report.repo.fullName;
    url.searchParams.set('repo', param);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      updateShareQueryParam(param);
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 1800);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100">
      <TopBar
        repoInput={repoInput}
        onRepoInputChange={setRepoInput}
        onAnalyzeSubmit={(val) => void runGitHubAnalysis(val)}
        onLoadSample={() => void runSampleAnalysis()}
        onResetHome={handleResetHome}
        isLoading={view.status === 'loading'}
        onCancel={() => {
          cancelActiveAnalysis();
          updateShareQueryParam(null);
          setView({ status: 'idle' });
        }}
        sessionToken={sessionToken}
        onSessionTokenChange={setSessionToken}
        inputError={inputError}
        onClearInputError={() => setInputError(null)}
      />

      <div className="flex flex-1 flex-col">
        {view.status === 'idle' && (
          <EmptyState
            history={history}
            onSelectRepo={handleSelectFromHistoryOrExample}
            onLoadSample={(focusPath) => void runSampleAnalysis(focusPath)}
            onClearHistory={handleClearHistory}
          />
        )}

        {view.status === 'loading' && (
          <LoadingState
            progress={view.progress}
            repoLabel={view.repoLabel}
            onCancel={() => {
              cancelActiveAnalysis();
              updateShareQueryParam(null);
              setView({ status: 'idle' });
            }}
          />
        )}

        {view.status === 'error' && (
          <ErrorState
            error={view.error}
            onRetry={() => {
              if (view.lastTarget) void runGitHubAnalysis(view.lastTarget);
            }}
            onLoadSample={() => void runSampleAnalysis()}
            onDismiss={handleResetHome}
          />
        )}

        {view.status === 'ready' && (
          <Suspense
            fallback={
              <div className="mx-auto max-w-[1600px] px-4 py-8 text-xs text-zinc-400 sm:px-6">
                Loading analysis workspace...
              </div>
            }
          >
            <ReportWorkspace
              report={view.report}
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

      <footer className="mt-10 border-t border-zinc-800/80 px-4 py-4 text-[11px] text-zinc-400 sm:px-6">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2">
          <span>
            Repo X-Ray · Client-side static analysis · All repository content is treated as untrusted text.
          </span>
          <span>
            Risk scores and dead-code lists are heuristics — verify before modifying production code.
          </span>
        </div>
      </footer>
    </div>
  );
}
