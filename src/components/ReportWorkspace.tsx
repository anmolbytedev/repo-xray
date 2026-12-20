import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Check,
  Download,
  ExternalLink,
  FileCode2,
  GitPullRequest,
  Link2,
  Sparkles,
} from 'lucide-react';
import {
  evaluateBoundaryPresets,
  type BoundaryPresetId,
} from '../analyzer/boundaries';
import {
  SAMPLE_CHURN_DATA,
  computeHotspotScores,
  fetchRepoChurn,
  type RepoChurnData,
} from '../analyzer/churn';
import { computeRepoHealthGrade } from '../analyzer/exports';
import { computeImpactAnalysis, findShortestDependencyPath } from '../analyzer/impact';
import { analyzeKnipLite } from '../analyzer/knip';
import { checkOsvVulnerabilities, type OsvAuditResult } from '../analyzer/osv';
import type { PrBlastReport } from '../analyzer/pr';
import type { AnalysisReport } from '../analyzer/types';
import { formatRelativeTime } from '../lib/format';
import { loadCachedChurn, saveCachedChurn } from '../lib/storage';
import { AiContextDialog, ExportsDialog } from './ExportModals';
import { FileDetail } from './FileDetail';
import { GraphView, type GraphOverlayHighlight } from './GraphView';
import {
  AuditAndVulnsSection,
  BoundariesSection,
  PrBlastSection,
} from './Phase3Sections';
import {
  CyclesSection,
  DeadCodeSection,
  InsightsSection,
  OnboardingSection,
  SummaryStrip,
  type ReportTab,
} from './ReportSections';
import { RiskTable } from './RiskTable';

interface ReportWorkspaceProps {
  report: AnalysisReport;
  prBlast: PrBlastReport | null;
  prLoading: boolean;
  onAnalyzePr: (rawInput: string) => void;
  onLoadSamplePr: () => void;
  boundaryRules: BoundaryPresetId[];
  onToggleBoundaryRule: (rule: BoundaryPresetId) => void;
  sessionToken: string;
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
  onShareLink: (report: AnalysisReport) => void;
  onExportJson: (report: AnalysisReport) => void;
  onExportMarkdown: (report: AnalysisReport) => void;
  onToast: (message: string, isError?: boolean) => void;
  copiedShare: boolean;
}

export function ReportWorkspace({
  report,
  prBlast,
  prLoading,
  onAnalyzePr,
  onLoadSamplePr,
  boundaryRules,
  onToggleBoundaryRule,
  sessionToken,
  selectedPath,
  onSelectPath,
  onShareLink,
  onExportJson,
  onExportMarkdown,
  onToast,
  copiedShare,
}: ReportWorkspaceProps) {
  const isLocal =
    report.repo.sourceKind === 'local-folder' || report.repo.sourceKind === 'local-zip';

  const [activeTab, setActiveTab] = useState<ReportTab>(prBlast ? 'pr-blast' : 'riskiest');
  const [pathFrom, setPathFrom] = useState<string | null>(null);
  const [pathTo, setPathTo] = useState<string | null>(null);
  const [highlightImpact, setHighlightImpact] = useState(false);
  const [highlightPrInGraph, setHighlightPrInGraph] = useState(Boolean(prBlast));
  const [highlightBoundariesInGraph, setHighlightBoundariesInGraph] = useState(false);
  const [exportsModalOpen, setExportsModalOpen] = useState(false);
  const [aiPackModalOpen, setAiPackModalOpen] = useState(false);

  const [churnData, setChurnData] = useState<RepoChurnData | null>(null);
  const [churnLoading, setChurnLoading] = useState(false);
  const [churnError, setChurnError] = useState<string | null>(null);
  const churnAbortRef = useRef<AbortController | null>(null);

  const [osvResult, setOsvResult] = useState<OsvAuditResult | null>(null);
  const [osvLoading, setOsvLoading] = useState(false);
  const osvAbortRef = useRef<AbortController | null>(null);

  const churnTarget = useMemo(() => {
    if (isLocal || report.repo.isSample) return null;
    if (prBlast) {
      if (prBlast.pr.headRepoAccessible === false) {
        return {
          owner: null,
          repo: null,
          branch: null,
          disabledReason:
            'Git churn disabled for this PR — its fork repository or branch is unavailable.',
        };
      }
      const parts = prBlast.pr.headRepoFullName.split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        return {
          owner: parts[0],
          repo: parts[1],
          branch: prBlast.pr.headBranch,
          disabledReason: null,
        };
      }
      return {
        owner: null,
        repo: null,
        branch: null,
        disabledReason: 'Git churn disabled for this PR — head repository metadata unavailable.',
      };
    }
    return {
      owner: report.repo.owner,
      repo: report.repo.name,
      branch: report.repo.analyzedBranch,
      disabledReason: null,
    };
  }, [isLocal, prBlast, report.repo]);

  // Reset per-report interactive overlays & load cached/sample churn when report changes
  useEffect(() => {
    churnAbortRef.current?.abort();
    churnAbortRef.current = null;
    osvAbortRef.current?.abort();
    osvAbortRef.current = null;
    setPathFrom(null);
    setPathTo(null);
    setHighlightImpact(false);
    setHighlightBoundariesInGraph(false);
    setChurnLoading(false);
    setChurnError(null);
    setOsvResult(null);
    setOsvLoading(false);

    if (report.repo.fullName === 'sample/sample-shop') {
      setChurnData(SAMPLE_CHURN_DATA);
    } else if (churnTarget?.owner && churnTarget.repo && churnTarget.branch) {
      const cached = loadCachedChurn(
        `${churnTarget.owner}/${churnTarget.repo}`,
        churnTarget.branch
      );
      setChurnData(cached);
    } else {
      setChurnData(null);
    }
  }, [report, churnTarget]);

  useEffect(() => {
    if (prBlast) {
      setActiveTab('pr-blast');
      setHighlightPrInGraph(true);
      setHighlightBoundariesInGraph(false);
    } else {
      setHighlightPrInGraph(false);
    }
  }, [prBlast]);

  useEffect(() => {
    setHighlightImpact(false);
  }, [selectedPath]);

  useEffect(() => {
    return () => {
      churnAbortRef.current?.abort();
      osvAbortRef.current?.abort();
    };
  }, []);

  const knipReport = useMemo(() => analyzeKnipLite(report), [report]);
  const boundaryReport = useMemo(
    () => evaluateBoundaryPresets(report.graph, boundaryRules),
    [report.graph, boundaryRules]
  );

  // Query OSV.dev automatically ONLY for public GitHub / sample reports — NEVER automatically for local folders/zips
  useEffect(() => {
    if (isLocal || knipReport.declaredDependencies.length === 0) {
      setOsvResult(null);
      setOsvLoading(false);
      return;
    }

    const controller = new AbortController();
    osvAbortRef.current = controller;
    setOsvLoading(true);

    void checkOsvVulnerabilities(knipReport.declaredDependencies, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setOsvResult(result);
        setOsvLoading(false);
      }
    );

    return () => {
      controller.abort();
    };
  }, [knipReport, isLocal]);

  const handleRunLocalOsvCheck = useCallback(() => {
    if (knipReport.declaredDependencies.length === 0) return;
    osvAbortRef.current?.abort();
    const controller = new AbortController();
    osvAbortRef.current = controller;
    setOsvLoading(true);

    void checkOsvVulnerabilities(knipReport.declaredDependencies, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setOsvResult(result);
        setOsvLoading(false);
      }
    );
  }, [knipReport]);

  const handleLoadChurn = useCallback(
    async (forceRefresh = false) => {
      if (isLocal) return;
      if (report.repo.isSample) {
        setChurnData(SAMPLE_CHURN_DATA);
        return;
      }
      if (!churnTarget?.owner || !churnTarget.repo || !churnTarget.branch) {
        return;
      }

      const targetFullName = `${churnTarget.owner}/${churnTarget.repo}`;
      if (!forceRefresh) {
        const cached = loadCachedChurn(targetFullName, churnTarget.branch);
        if (cached) {
          setChurnData(cached);
          setChurnError(null);
          return;
        }
      }

      churnAbortRef.current?.abort();
      const controller = new AbortController();
      churnAbortRef.current = controller;
      setChurnLoading(true);
      setChurnError(null);

      try {
        const data = await fetchRepoChurn(
          churnTarget.owner,
          churnTarget.repo,
          churnTarget.branch,
          {
            token: sessionToken || undefined,
            signal: controller.signal,
          }
        );
        if (controller.signal.aborted) return;
        setChurnData(data);
        if (data.commitsSampled > 0) {
          saveCachedChurn(data);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setChurnError(
          err instanceof Error ? err.message : 'Unable to sample commit history right now.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setChurnLoading(false);
        }
      }
    },
    [churnTarget, isLocal, report.repo.isSample, sessionToken]
  );

  const hotspotScores = useMemo(
    () => computeHotspotScores(report.riskScores, churnData),
    [report.riskScores, churnData]
  );

  const health = useMemo(() => computeRepoHealthGrade(report), [report]);

  const activeFile = useMemo(() => {
    if (!selectedPath) return null;
    const file = report.graph.nodes.find((n) => n.path === selectedPath);
    const risk = report.riskScores.find((r) => r.path === selectedPath);
    if (!file || !risk) return null;
    return { file, risk };
  }, [report, selectedPath]);

  const impactPaths = useMemo(() => {
    if (!highlightImpact || !selectedPath) return null;
    const impact = computeImpactAnalysis(selectedPath, report.graph, report.riskScores);
    return new Set(impact.dependents.map((d) => d.path));
  }, [highlightImpact, selectedPath, report.graph, report.riskScores]);

  const shortestPath = useMemo(() => {
    if (!pathFrom || !pathTo) return null;
    return findShortestDependencyPath(pathFrom, pathTo, report.graph);
  }, [pathFrom, pathTo, report.graph]);

  const overlayHighlight: GraphOverlayHighlight | null = useMemo(() => {
    if (highlightBoundariesInGraph && boundaryReport.violations.length > 0) {
      const primaryPaths = new Set<string>();
      const edgePairs = new Set<string>();
      for (const v of boundaryReport.violations) {
        primaryPaths.add(v.source);
        primaryPaths.add(v.target);
        edgePairs.add(`${v.source}->${v.target}`);
      }
      return {
        mode: 'boundaries',
        primaryPaths,
        edgePairs,
      };
    }
    if (highlightPrInGraph && prBlast) {
      return {
        mode: 'pr-blast',
        primaryPaths: new Set(prBlast.changedPathsInGraph),
        secondaryPaths: new Set(prBlast.blastRadius.map((d) => d.path)),
      };
    }
    return null;
  }, [highlightBoundariesInGraph, boundaryReport.violations, highlightPrInGraph, prBlast]);

  const handleSelectAndScrollToGraph = (path: string) => {
    onSelectPath(path);
    document.getElementById('graph')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleJumpSection = (tab: ReportTab) => {
    setActiveTab(tab);
    document.getElementById('report-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const auditFindingCount =
    knipReport.unusedExports.length +
    knipReport.unusedDependencies.length +
    knipReport.unlistedPackages.length +
    (osvResult?.status === 'checked' ? osvResult.vulnerablePackageCount : 0);

  const tabs: Array<{ id: ReportTab; label: string; count?: number }> = [
    {
      id: 'pr-blast',
      label: 'PR blast',
      count: prBlast ? prBlast.totalAffectedCount : undefined,
    },
    {
      id: 'riskiest',
      label: 'Riskiest',
      count: report.riskScores.length,
    },
    {
      id: 'audit',
      label: 'Audit & vulns',
      count: auditFindingCount,
    },
    {
      id: 'boundaries',
      label: 'Boundaries',
      count: boundaryReport.violations.length,
    },
    {
      id: 'cycles-dead',
      label: 'Cycles & dead',
      count: report.cycles.length + report.deadCodeCandidates.length,
    },
    {
      id: 'reading-order',
      label: 'Reading order',
      count: report.onboardingOrder.length,
    },
    {
      id: 'insights',
      label: 'Insights',
      count: report.graph.externalPackages.length + report.graph.builtinModules.length,
    },
  ];

  return (
    <main className="mx-auto w-full max-w-[1600px] flex-1 space-y-4 px-4 py-4 sm:px-6">
      {/* Report Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h1 className="font-mono text-[18px] font-semibold tracking-[-0.02em] text-[var(--text)] sm:text-[20px]">
              {report.repo.fullName}
            </h1>
            <span className="inline-flex items-center gap-2 font-mono text-xs text-[var(--muted)]">
              <span aria-hidden="true">·</span>
              {report.repo.analyzedBranch}
            </span>
            <span className="inline-flex items-center gap-2 font-mono text-xs text-[var(--text)]">
              <span className="text-[var(--muted)]" aria-hidden="true">·</span>
              Grade {health.grade} ({health.score}/100)
            </span>
            {report.repo.isSample && (
              <span className="inline-flex items-center gap-2 text-xs text-[var(--accent)]">
                <span className="text-[var(--muted)]" aria-hidden="true">·</span>
                embedded sample
              </span>
            )}
            {isLocal && (
              <span className="inline-flex items-center gap-2 text-xs text-[var(--accent)]">
                <span className="text-[var(--muted)]" aria-hidden="true">·</span>
                {report.repo.sourceKind === 'local-zip' ? 'local zip (offline)' : 'local folder (offline)'}
              </span>
            )}
            {report.isPartial && (
              <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--risk-med)]">
                <span className="text-[var(--muted)]" aria-hidden="true">·</span>
                partial analysis
              </span>
            )}
          </div>

          {report.repo.description && (
            <p className="mt-1 max-w-3xl text-xs leading-snug text-[var(--muted)]">
              {report.repo.description}
            </p>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
            <span>Analyzed {formatRelativeTime(report.analyzedAt)}</span>
            <span aria-hidden="true">·</span>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
              {(
                [
                  ['TS', report.summary.languages.typescript],
                  ['JS', report.summary.languages.javascript],
                  ['PY', report.summary.languages.python],
                  ['GO', report.summary.languages.go],
                  ['JAVA', report.summary.languages.java],
                  ['RS', report.summary.languages.rust],
                ] as const
              )
                .filter(([, count]) => count > 0)
                .map(([label, count]) => (
                  <span
                    key={label}
                    className="rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 text-[var(--text)]"
                  >
                    {label} {count}
                  </span>
                ))}
            </div>
            {!report.repo.isSample && !isLocal && report.repo.url.startsWith('https://github.com/') && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={report.repo.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--text)] transition-colors duration-150 hover:text-[var(--accent)]"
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
            disabled={isLocal}
            onClick={() => onShareLink(report)}
            title={
              isLocal
                ? 'Local workspaces stay in your browser and cannot be shared via URL'
                : 'Copy shareable analysis URL'
            }
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)] disabled:cursor-not-allowed disabled:opacity-55 sm:h-8"
          >
            {isLocal ? (
              <>
                <Link2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                Local only
              </>
            ) : copiedShare ? (
              <>
                <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                Copied link
              </>
            ) : (
              <>
                <Link2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                Share link
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setExportsModalOpen(true)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
          >
            <Award className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            Badge &amp; Mermaid
          </button>

          <button
            type="button"
            onClick={() => onExportJson(report)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
          >
            <Download className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
            Export JSON
          </button>

          <button
            type="button"
            onClick={() => onExportMarkdown(report)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
          >
            <FileCode2 className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
            Export MD
          </button>

          <button
            type="button"
            onClick={() => setAiPackModalOpen(true)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)] sm:h-8"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Copy for AI
          </button>
        </div>
      </div>

      {/* Headline PR Blast Radius Banner when PR is active */}
      {prBlast && (
        <section
          aria-label="Pull Request Blast Radius Summary"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--accent)]/50 bg-[var(--panel)] px-4 py-3"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span className="font-mono font-semibold text-[var(--accent)]">
                PR #{prBlast.pr.number}
              </span>
              <span className="font-medium text-[var(--text)]">{prBlast.pr.title}</span>
            </div>
            <p className="mt-1 font-mono text-xs text-[var(--muted)] tabular-nums">
              {prBlast.pr.changedFilesCount} PR{' '}
              {prBlast.pr.changedFilesCount === 1 ? 'file' : 'files'} (
              {prBlast.changedPathsInGraph.length} in code graph) →{' '}
              <span className="font-semibold text-[var(--text)]">
                {prBlast.totalAffectedCount} affected{' '}
                {prBlast.totalAffectedCount === 1 ? 'dependent' : 'dependents'}
              </span>{' '}
              ({prBlast.directAffectedCount} direct · {prBlast.transitiveAffectedCount} transitive ·{' '}
              {prBlast.cyclesTouched.length} {prBlast.cyclesTouched.length === 1 ? 'cycle' : 'cycles'} touched)
              {prBlast.deletedFilesAtRisk.length > 0 &&
                ` · ${prBlast.deletedFilesAtRisk.length} deleted at risk`}
              {prBlast.isFilesTruncated && ` · truncated at ${prBlast.fetchedFilesCount}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setHighlightBoundariesInGraph(false);
                setHighlightPrInGraph((prev) => !prev);
              }}
              aria-pressed={highlightPrInGraph}
              className={`h-8 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors duration-150 ${
                highlightPrInGraph
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--border-strong)]'
              }`}
            >
              {highlightPrInGraph ? 'Graph blast active' : 'Show blast in graph'}
            </button>
            <button
              type="button"
              onClick={() => handleJumpSection('pr-blast')}
              className="h-8 whitespace-nowrap rounded-md bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)]"
            >
              Inspect PR blast
            </button>
          </div>
        </section>
      )}

      {/* Notices */}
      {report.notices.length > 0 && (
        <div
          role="note"
          className="rounded-lg border border-[var(--border)] bg-[var(--panel)] px-4 py-2.5 text-xs text-[var(--muted)]"
        >
          <ul className="space-y-1">
            {report.notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Summary Stat Bar */}
      <SummaryStrip report={report} onJumpSection={handleJumpSection} />

      {/* Centerpiece: Graph + Right Inspector Panel */}
      <div
        id="graph"
        className={`scroll-mt-14 grid grid-cols-1 gap-4 ${
          activeFile ? 'lg:grid-cols-[1fr_360px]' : ''
        }`}
      >
        <GraphView
          repoFullName={report.repo.fullName}
          branch={report.repo.analyzedBranch}
          cycleCountTotal={report.summary.cycleCount}
          graph={report.graph}
          riskScores={report.riskScores}
          selectedPath={selectedPath}
          onSelectPath={onSelectPath}
          pathFrom={pathFrom}
          pathTo={pathTo}
          shortestPath={shortestPath}
          onChangePathFrom={setPathFrom}
          onChangePathTo={setPathTo}
          impactPaths={impactPaths}
          overlayHighlight={overlayHighlight}
          onToast={onToast}
        />
        {activeFile && (
          <div className="lg:h-full lg:max-h-[618px]">
            <FileDetail
              file={activeFile.file}
              risk={activeFile.risk}
              graph={report.graph}
              riskScores={report.riskScores}
              repo={report.repo}
              hotspot={churnData ? hotspotScores.get(activeFile.file.path) : undefined}
              churnNote={churnData?.note ?? null}
              highlightImpact={highlightImpact}
              onToggleImpact={() => setHighlightImpact((prev) => !prev)}
              onSetPathFrom={(path) => setPathFrom(path)}
              onSetPathTo={(path) => setPathTo(path)}
              onSelectFile={onSelectPath}
              onClose={() => onSelectPath(null)}
            />
          </div>
        )}
      </div>

      {/* Unified Inspection Workspace */}
      <section
        id="report-tabs"
        aria-label="Detailed analysis workspace"
        className="scroll-mt-14 flex flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--panel)]"
      >
        <div
          role="tablist"
          aria-label="Analysis tabs"
          className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg)] px-3 py-2"
        >
          {tabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`panel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-xs font-medium transition-colors duration-150 sm:h-8 ${
                  selected
                    ? 'border border-[var(--border-strong)] bg-[var(--raised)] text-[var(--text)]'
                    : 'border border-transparent text-[var(--muted)] hover:bg-[var(--panel)] hover:text-[var(--text)]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      selected ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`panel-${activeTab}`}
          aria-labelledby={`tab-${activeTab}`}
          className={activeTab === 'riskiest' ? '' : 'p-4 sm:p-5'}
        >
          {activeTab === 'pr-blast' && (
            <PrBlastSection
              repoFullName={report.repo.fullName}
              isSample={report.repo.isSample}
              isLocal={isLocal}
              prBlast={prBlast}
              prLoading={prLoading}
              highlightPrInGraph={highlightPrInGraph}
              onToggleHighlightPr={() => {
                setHighlightBoundariesInGraph(false);
                setHighlightPrInGraph((prev) => !prev);
              }}
              onAnalyzePr={onAnalyzePr}
              onLoadSamplePr={onLoadSamplePr}
              onSelectFile={handleSelectAndScrollToGraph}
              onToast={onToast}
            />
          )}
          {activeTab === 'riskiest' && (
            <RiskTable
              nodes={report.graph.nodes}
              riskScores={report.riskScores}
              selectedPath={selectedPath}
              onSelectPath={handleSelectAndScrollToGraph}
              churnData={churnData}
              hotspotScores={hotspotScores}
              churnLoading={churnLoading}
              churnError={churnError}
              onLoadChurn={(force) => void handleLoadChurn(force)}
              isLocal={isLocal}
              hasToken={Boolean(sessionToken.trim())}
              churnDisabledReason={churnTarget?.disabledReason ?? null}
            />
          )}
          {activeTab === 'audit' && (
            <AuditAndVulnsSection
              knip={knipReport}
              osv={osvResult}
              osvLoading={osvLoading}
              isLocal={isLocal}
              onRunOsvCheck={handleRunLocalOsvCheck}
              onSelectFile={handleSelectAndScrollToGraph}
            />
          )}
          {activeTab === 'boundaries' && (
            <BoundariesSection
              boundaryReport={boundaryReport}
              enabledPresets={boundaryRules}
              onTogglePreset={onToggleBoundaryRule}
              highlightInGraph={highlightBoundariesInGraph}
              onToggleHighlight={() => {
                setHighlightPrInGraph(false);
                setHighlightBoundariesInGraph((prev) => !prev);
              }}
              onSelectFile={handleSelectAndScrollToGraph}
              onToast={onToast}
            />
          )}
          {activeTab === 'reading-order' && (
            <OnboardingSection
              steps={report.onboardingOrder}
              onSelectFile={handleSelectAndScrollToGraph}
            />
          )}
          {activeTab === 'cycles-dead' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <CyclesSection cycles={report.cycles} onSelectFile={handleSelectAndScrollToGraph} />
              <DeadCodeSection
                candidates={report.deadCodeCandidates}
                onSelectFile={handleSelectAndScrollToGraph}
              />
            </div>
          )}
          {activeTab === 'insights' && <InsightsSection report={report} />}
        </div>
      </section>

      {exportsModalOpen && (
        <ExportsDialog
          report={report}
          onClose={() => setExportsModalOpen(false)}
          onToast={onToast}
        />
      )}
      {aiPackModalOpen && (
        <AiContextDialog
          report={report}
          onClose={() => setAiPackModalOpen(false)}
          onToast={onToast}
        />
      )}
    </main>
  );
}
