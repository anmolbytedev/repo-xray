import { useMemo, useState } from 'react';
import { Check, Download, ExternalLink, FileCode2, Link2 } from 'lucide-react';
import type { AnalysisReport } from '../analyzer/types';
import { formatRelativeTime } from '../lib/format';
import { FileDetail } from './FileDetail';
import { GraphView } from './GraphView';
import {
  CyclesSection,
  DeadCodeSection,
  MethodologySection,
  OnboardingSection,
  PackagesSection,
  SkippedFilesSection,
  SummaryStrip,
} from './ReportSections';
import { RiskTable } from './RiskTable';

export type ReportTab = 'findings' | 'onboarding' | 'packages' | 'methodology';

interface ReportWorkspaceProps {
  report: AnalysisReport;
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
  onShareLink: (report: AnalysisReport) => void;
  onExportJson: (report: AnalysisReport) => void;
  onExportMarkdown: (report: AnalysisReport) => void;
  copiedShare: boolean;
}

export function ReportWorkspace({
  report,
  selectedPath,
  onSelectPath,
  onShareLink,
  onExportJson,
  onExportMarkdown,
  copiedShare,
}: ReportWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<ReportTab>('findings');

  const activeFile = useMemo(() => {
    if (!selectedPath) return null;
    const file = report.graph.nodes.find((n) => n.path === selectedPath);
    const risk = report.riskScores.find((r) => r.path === selectedPath);
    if (!file || !risk) return null;
    return { file, risk };
  }, [report, selectedPath]);

  const handleSelectAndScrollToGraph = (path: string) => {
    onSelectPath(path);
    document.getElementById('graph')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleJumpSection = (tab: ReportTab) => {
    setActiveTab(tab);
    document.getElementById('report-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const tabs: Array<{ id: ReportTab; label: string; count?: number }> = [
    {
      id: 'findings',
      label: 'Findings',
      count: report.cycles.length + report.deadCodeCandidates.length,
    },
    {
      id: 'onboarding',
      label: 'Reading order',
      count: report.onboardingOrder.length,
    },
    {
      id: 'packages',
      label: 'Packages',
      count: report.graph.externalPackages.length + report.graph.builtinModules.length,
    },
    {
      id: 'methodology',
      label: 'Methodology',
    },
  ];

  return (
    <main className="mx-auto max-w-[1600px] space-y-4 px-4 py-4 sm:px-6">
      {/* Report Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h1 className="font-mono text-base font-semibold tracking-tight text-zinc-100 sm:text-lg">
              {report.repo.fullName}
            </h1>
            <span className="inline-flex items-center gap-2 font-mono text-xs text-zinc-400">
              <span aria-hidden="true">·</span>
              {report.repo.analyzedBranch}
            </span>
            {report.repo.isSample && (
              <span className="inline-flex items-center gap-2 text-xs text-sky-400">
                <span className="text-zinc-400" aria-hidden="true">·</span>
                embedded sample
              </span>
            )}
            {report.isPartial && (
              <span className="inline-flex items-center gap-2 text-xs font-medium text-amber-400">
                <span className="text-zinc-400" aria-hidden="true">·</span>
                partial analysis
              </span>
            )}
          </div>

          {report.repo.description && (
            <p className="mt-1 max-w-3xl text-xs leading-snug text-zinc-400">
              {report.repo.description}
            </p>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
            <span>Analyzed {formatRelativeTime(report.analyzedAt)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              TS {report.summary.languages.typescript} / JS {report.summary.languages.javascript} / PY{' '}
              {report.summary.languages.python}
            </span>
            {!report.repo.isSample && report.repo.url.startsWith('https://github.com/') && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={report.repo.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-zinc-300 transition-colors duration-150 hover:text-sky-400"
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
            onClick={() => onShareLink(report)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition-colors duration-150 hover:border-zinc-700 hover:bg-zinc-800 sm:h-8"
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
            onClick={() => onExportJson(report)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition-colors duration-150 hover:border-zinc-700 hover:bg-zinc-800 sm:h-8"
          >
            <Download className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
            Export JSON
          </button>

          <button
            type="button"
            onClick={() => onExportMarkdown(report)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-zinc-100 px-3 text-xs font-semibold text-zinc-950 transition-colors duration-150 hover:bg-white sm:h-8"
          >
            <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
            Export Markdown
          </button>
        </div>
      </div>

      {/* Notices (partial / truncation / sample / parse notes) */}
      {report.notices.length > 0 && (
        <div
          role="note"
          className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-2.5 text-xs text-zinc-300"
        >
          <ul className="space-y-1">
            {report.notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        </div>
      )}

      <SummaryStrip report={report} onJumpSection={handleJumpSection} />

      {/* Centerpiece: Graph + FileDetail */}
      <div
        id="graph"
        className={`scroll-mt-14 grid grid-cols-1 gap-4 ${activeFile ? 'lg:grid-cols-[1fr_340px]' : ''}`}
      >
        <GraphView
          graph={report.graph}
          riskScores={report.riskScores}
          selectedPath={selectedPath}
          onSelectPath={onSelectPath}
        />
        {activeFile && (
          <div className="lg:h-[536px]">
            <FileDetail
              file={activeFile.file}
              risk={activeFile.risk}
              graph={report.graph}
              repo={report.repo}
              onSelectFile={onSelectPath}
              onClose={() => onSelectPath(null)}
            />
          </div>
        )}
      </div>

      {/* Dense Two-Column Inspection Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.25fr_1fr] lg:items-start">
        <div id="risk" className="scroll-mt-14">
          <RiskTable
            nodes={report.graph.nodes}
            riskScores={report.riskScores}
            selectedPath={selectedPath}
            onSelectPath={handleSelectAndScrollToGraph}
          />
        </div>

        <section
          id="report-tabs"
          aria-label="Structural analysis details"
          className="scroll-mt-14 flex flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/30"
        >
          <div
            role="tablist"
            aria-label="Analysis views"
            className="flex flex-wrap items-center gap-1 border-b border-zinc-800 bg-zinc-950 px-3 py-2"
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
                  className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors duration-150 sm:h-7 ${
                    selected
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        selected ? 'text-sky-400' : 'text-zinc-500'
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
            className="max-h-[540px] overflow-y-auto p-4"
          >
            {activeTab === 'findings' && (
              <div className="space-y-6">
                <CyclesSection cycles={report.cycles} onSelectFile={handleSelectAndScrollToGraph} />
                <DeadCodeSection
                  candidates={report.deadCodeCandidates}
                  onSelectFile={handleSelectAndScrollToGraph}
                />
              </div>
            )}
            {activeTab === 'onboarding' && (
              <OnboardingSection
                steps={report.onboardingOrder}
                onSelectFile={handleSelectAndScrollToGraph}
              />
            )}
            {activeTab === 'packages' && (
              <PackagesSection
                externalPackages={report.graph.externalPackages}
                builtinModules={report.graph.builtinModules}
              />
            )}
            {activeTab === 'methodology' && <MethodologySection />}
          </div>
        </section>
      </div>

      <SkippedFilesSection skipped={report.skipped} />
    </main>
  );
}
