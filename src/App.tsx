import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, ExternalLink, FileCode2, Link2 } from 'lucide-react';
import {
  analyzeGitHubRepo,
  analyzeSampleRepo,
  AnalyzerError,
  formatReportAsJson,
  formatReportAsMarkdown,
  parseGitHubRepoUrl,
  type AnalysisProgress,
  type AnalysisReport,
} from './analyzer';
import { FileDetail } from './components/FileDetail';
import { GraphView } from './components/GraphView';
import {
  CyclesSection,
  DeadCodeSection,
  MethodologySection,
  OnboardingSection,
  SkippedFilesSection,
  SummaryStrip,
} from './components/ReportSections';
import { RiskTable } from './components/RiskTable';
import { EmptyState, ErrorState, LoadingState } from './components/States';
import { TopBar } from './components/TopBar';
import { formatRelativeTime } from './lib/format';
import {
  clearHistory,
  downloadTextFile,
  loadHistory,
  safeFilename,
  saveHistoryEntry,
  type HistoryEntry,
} from './lib/storage';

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

  const runSampleAnalysis = useCallback(() => {
    cancelActiveAnalysis();
    setInputError(null);
    setRepoInput('sample/sample-shop');
    const report = analyzeSampleRepo();
    setHistory(saveHistoryEntry(report));
    setSelectedPath(report.riskScores[0]?.path ?? null);
    setView({ status: 'ready', report });
    updateShareQueryParam('sample/sample-shop');
  }, [cancelActiveAnalysis]);

  const runGitHubAnalysis = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (trimmed.toLowerCase() === 'sample/sample-shop' || trimmed.toLowerCase() === 'sample-shop') {
        runSampleAnalysis();
        return;
      }

      let normalizedSlug: string;
      try {
        const parsed = parseGitHubRepoUrl(trimmed);
        normalizedSlug = parsed.branch
          ? `${parsed.owner}/${parsed.repo}/tree/${parsed.branch}`
          : `${parsed.owner}/${parsed.repo}`;
      } catch (err) {
        const message =
          err instanceof AnalyzerError
            ? err.message
            : 'Enter a valid GitHub repository URL or owner/repo.';
        setInputError(message);
        return;
      }

      setInputError(null);
      cancelActiveAnalysis();
      const controller = new AbortController();
      abortRef.current = controller;

      setRepoInput(normalizedSlug);
      setSelectedPath(null);
      setView({
        status: 'loading',
        repoLabel: normalizedSlug,
        progress: { phase: 'validating', message: `Starting analysis for ${normalizedSlug}...` },
      });

      try {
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
        setSelectedPath(report.riskScores[0]?.path ?? null);
        setView({ status: 'ready', report });
        updateShareQueryParam(
          report.repo.analyzedBranch !== report.repo.defaultBranch
            ? `${report.repo.fullName}/tree/${report.repo.analyzedBranch}`
            : report.repo.fullName
        );
      } catch (err) {
        if (err instanceof AnalyzerError && err.code === 'ABORTED') {
          abortRef.current = null;
          setView({ status: 'idle' });
          return;
        }
        abortRef.current = null;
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
    if (repoParam.toLowerCase() === 'sample/sample-shop' || repoParam.toLowerCase() === 'sample-shop') {
      runSampleAnalysis();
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
      runSampleAnalysis();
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

  const handleExportJson = (report: AnalysisReport) => {
    downloadTextFile(
      safeFilename(report.repo.fullName, 'json'),
      formatReportAsJson(report),
      'application/json;charset=utf-8'
    );
  };

  const handleExportMarkdown = (report: AnalysisReport) => {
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

  const activeFile = useMemo(() => {
    if (view.status !== 'ready' || !selectedPath) return null;
    const file = view.report.graph.nodes.find((n) => n.path === selectedPath);
    const risk = view.report.riskScores.find((r) => r.path === selectedPath);
    if (!file || !risk) return null;
    return { file, risk };
  }, [view, selectedPath]);

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100">
      <TopBar
        repoInput={repoInput}
        onRepoInputChange={setRepoInput}
        onAnalyzeSubmit={(val) => void runGitHubAnalysis(val)}
        onLoadSample={runSampleAnalysis}
        onResetHome={handleResetHome}
        isLoading={view.status === 'loading'}
        onCancel={() => {
          cancelActiveAnalysis();
          setView({ status: 'idle' });
        }}
        sessionToken={sessionToken}
        onSessionTokenChange={setSessionToken}
        inputError={inputError}
        onClearInputError={() => setInputError(null)}
      />

      <div className="flex-1">
        {view.status === 'idle' && (
          <EmptyState
            history={history}
            onSelectRepo={handleSelectFromHistoryOrExample}
            onLoadSample={runSampleAnalysis}
            onClearHistory={handleClearHistory}
          />
        )}

        {view.status === 'loading' && (
          <LoadingState
            progress={view.progress}
            repoLabel={view.repoLabel}
            onCancel={() => {
              cancelActiveAnalysis();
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
            onLoadSample={runSampleAnalysis}
            onDismiss={handleResetHome}
          />
        )}

        {view.status === 'ready' && (
          <main className="mx-auto max-w-[1600px] space-y-4 px-4 py-4 sm:px-6">
            {/* Report Header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <h1 className="font-mono text-base font-semibold tracking-tight text-zinc-100 sm:text-lg">
                    {view.report.repo.fullName}
                  </h1>
                  <span className="inline-flex items-center gap-2 font-mono text-xs text-zinc-400">
                    <span aria-hidden="true">·</span>
                    {view.report.repo.analyzedBranch}
                  </span>
                  {view.report.repo.isSample && (
                    <span className="inline-flex items-center gap-2 text-xs text-sky-400">
                      <span className="text-zinc-400" aria-hidden="true">·</span>
                      embedded sample
                    </span>
                  )}
                  {view.report.isPartial && (
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-amber-400">
                      <span className="text-zinc-400" aria-hidden="true">·</span>
                      partial analysis
                    </span>
                  )}
                </div>

                {view.report.repo.description && (
                  <p className="mt-1 max-w-3xl text-xs leading-snug text-zinc-400">
                    {view.report.repo.description}
                  </p>
                )}

                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                  <span>Analyzed {formatRelativeTime(view.report.analyzedAt)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    TS {view.report.summary.languages.typescript} / JS {view.report.summary.languages.javascript} / PY {view.report.summary.languages.python}
                  </span>
                  {!view.report.repo.isSample && (
                    <>
                      <span aria-hidden="true">·</span>
                      <a
                        href={view.report.repo.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-zinc-300 hover:text-sky-400"
                      >
                        GitHub
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyShareUrl(view.report)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
                >
                  {copiedShare ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                      Copied link
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                      Share link
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => handleExportJson(view.report)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                  Export JSON
                </button>

                <button
                  type="button"
                  onClick={() => handleExportMarkdown(view.report)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-zinc-100 px-3 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
                >
                  <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Export Markdown
                </button>
              </div>
            </div>

            {/* Notices (partial / truncation / sample / parse notes) */}
            {view.report.notices.length > 0 && (
              <div
                role="note"
                className="rounded-md border border-zinc-800 bg-zinc-900/50 px-4 py-2.5 text-xs text-zinc-300"
              >
                <ul className="space-y-1">
                  {view.report.notices.map((notice) => (
                    <li key={notice}>{notice}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Section jump links */}
            <nav aria-label="Report sections" className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-zinc-400">
              <a href="#graph" className="hover:text-zinc-100">Graph</a>
              <a href="#risk" className="hover:text-zinc-100">Risk table</a>
              <a href="#cycles" className="hover:text-zinc-100">
                Cycles ({view.report.summary.cycleCount})
              </a>
              <a href="#dead-code" className="hover:text-zinc-100">
                Dead candidates ({view.report.summary.deadCodeCandidateCount})
              </a>
              <a href="#onboarding" className="hover:text-zinc-100">Reading order</a>
              <a href="#methodology" className="hover:text-zinc-100">Methodology</a>
            </nav>

            <SummaryStrip report={view.report} />

            {/* Centerpiece: Graph + FileDetail */}
            <div
              id="graph"
              className={`grid grid-cols-1 gap-4 ${
                activeFile ? 'lg:grid-cols-[1fr_340px]' : ''
              }`}
            >
              <GraphView
                graph={view.report.graph}
                riskScores={view.report.riskScores}
                selectedPath={selectedPath}
                onSelectPath={handleSelectFile}
              />
              {activeFile && (
                <div className="lg:h-[516px]">
                  <FileDetail
                    file={activeFile.file}
                    risk={activeFile.risk}
                    graph={view.report.graph}
                    repo={view.report.repo}
                    onSelectFile={handleSelectFile}
                    onClose={() => setSelectedPath(null)}
                  />
                </div>
              )}
            </div>

            {/* Riskiest Files Table */}
            <div id="risk">
              <RiskTable
                nodes={view.report.graph.nodes}
                riskScores={view.report.riskScores}
                selectedPath={selectedPath}
                onSelectPath={(path) => {
                  setSelectedPath(path);
                  document.getElementById('graph')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }}
              />
            </div>

            {/* Findings Grid: Cycles + Dead Code */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <CyclesSection
                cycles={view.report.cycles}
                onSelectFile={(path) => {
                  setSelectedPath(path);
                  document.getElementById('graph')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }}
              />
              <DeadCodeSection
                candidates={view.report.deadCodeCandidates}
                onSelectFile={(path) => {
                  setSelectedPath(path);
                  document.getElementById('graph')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }}
              />
            </div>

            {/* Onboarding Reading Order */}
            <OnboardingSection
              steps={view.report.onboardingOrder}
              onSelectFile={(path) => {
                setSelectedPath(path);
                document.getElementById('graph')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }}
            />

            {/* Top External Packages */}
            {view.report.graph.externalPackages.length > 0 && (
              <section className="rounded-md border border-zinc-800 bg-zinc-950 p-4">
                <h2 className="border-b border-zinc-800 pb-2.5 text-sm font-semibold text-zinc-100">
                  Top external packages referenced
                </h2>
                <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-3 lg:grid-cols-5">
                  {view.report.graph.externalPackages.slice(0, 15).map((pkg) => (
                    <li key={pkg.name} className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-zinc-200">{pkg.name}</span>
                      <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                        {pkg.count}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <MethodologySection />

            <SkippedFilesSection skipped={view.report.skipped} />
          </main>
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
