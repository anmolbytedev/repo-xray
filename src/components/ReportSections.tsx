import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type {
  AnalysisReport,
  CycleGroup,
  DeadCodeCandidate,
  OnboardingStep,
  SkippedFileNote,
} from '../analyzer';

interface SummaryStripProps {
  report: AnalysisReport;
}

export function SummaryStrip({ report }: SummaryStripProps) {
  const { summary } = report;
  const stats = [
    {
      label: 'Analyzed files',
      value: summary.analyzedFiles.toLocaleString(),
      sub: summary.skippedFiles > 0 ? `${summary.skippedFiles} skipped` : 'all included',
    },
    {
      label: 'Internal edges',
      value: summary.totalEdges.toLocaleString(),
      sub: `${summary.totalExternalPackages} external pkgs`,
    },
    {
      label: 'Code lines (LOC)',
      value: summary.totalLoc.toLocaleString(),
      sub: `avg risk ${summary.averageRiskScore}`,
    },
    {
      label: 'Cycles (Tarjan)',
      value: summary.cycleCount.toLocaleString(),
      sub:
        summary.cycleCount > 0
          ? `${summary.filesInCycles} files involved`
          : 'none detected',
      tone: summary.cycleCount > 0 ? 'text-red-400' : 'text-zinc-100',
    },
    {
      label: 'Dead candidates',
      value: summary.deadCodeCandidateCount.toLocaleString(),
      sub: 'verify before deleting',
      tone: summary.deadCodeCandidateCount > 0 ? 'text-amber-400' : 'text-zinc-100',
    },
    {
      label: 'High-risk files',
      value: summary.highRiskCount.toLocaleString(),
      sub: `${summary.mediumRiskCount} med · ${summary.lowRiskCount} low`,
      tone: summary.highRiskCount > 0 ? 'text-red-400' : 'text-zinc-100',
    },
  ];

  return (
    <dl className="grid grid-cols-2 gap-px border border-zinc-800 bg-zinc-800 sm:grid-cols-3 lg:grid-cols-6">
      {stats.map((stat) => (
        <div key={stat.label} className="bg-zinc-950 px-4 py-3">
          <dt className="text-[11px] font-medium text-zinc-400">{stat.label}</dt>
          <dd className={`mt-1 font-mono text-xl font-semibold tabular-nums ${stat.tone ?? 'text-zinc-100'}`}>
            {stat.value}
          </dd>
          <dd className="mt-0.5 text-[11px] text-zinc-400">{stat.sub}</dd>
        </div>
      ))}
    </dl>
  );
}

interface CyclesSectionProps {
  cycles: CycleGroup[];
  onSelectFile: (path: string) => void;
}

export function CyclesSection({ cycles, onSelectFile }: CyclesSectionProps) {
  return (
    <section
      id="cycles"
      aria-labelledby="cycles-heading"
      className="rounded-md border border-zinc-800 bg-zinc-950 p-4"
    >
      <div className="flex items-baseline justify-between gap-2 border-b border-zinc-800 pb-2.5">
        <h2 id="cycles-heading" className="text-sm font-semibold text-zinc-100">
          Circular dependencies
        </h2>
        <span className="font-mono text-xs text-zinc-400 tabular-nums">
          {cycles.length} group{cycles.length === 1 ? '' : 's'}
        </span>
      </div>

      {cycles.length === 0 ? (
        <p className="py-5 text-xs text-zinc-400">
          No circular dependencies found among resolved internal imports.
        </p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {cycles.map((cycle) => (
            <li
              key={cycle.id}
              className="rounded border border-red-900/50 bg-red-950/20 p-3"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-red-300">
                <span className="font-semibold">
                  {cycle.isSelfLoop ? 'Self-import' : `${cycle.files.length}-file cycle`}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-red-400/90">{cycle.id}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-xs">
                {cycle.files.map((file, idx) => (
                  <span key={file} className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectFile(file)}
                      className="text-zinc-100 underline decoration-red-500/60 underline-offset-4 transition-colors hover:text-sky-400 hover:decoration-sky-400"
                    >
                      {file}
                    </button>
                    {idx < cycle.files.length - 1 && (
                      <span className="text-zinc-400" aria-hidden="true">
                        &rarr;
                      </span>
                    )}
                  </span>
                ))}
                {!cycle.isSelfLoop && (
                  <span className="text-zinc-400" aria-hidden="true">
                    &rarr; {cycle.files[0]}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface DeadCodeSectionProps {
  candidates: DeadCodeCandidate[];
  onSelectFile: (path: string) => void;
}

export function DeadCodeSection({ candidates, onSelectFile }: DeadCodeSectionProps) {
  return (
    <section
      id="dead-code"
      aria-labelledby="dead-code-heading"
      className="rounded-md border border-zinc-800 bg-zinc-950 p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-800 pb-2.5">
        <h2 id="dead-code-heading" className="text-sm font-semibold text-zinc-100">
          Dead-code candidates — verify before deleting
        </h2>
        <span className="font-mono text-xs text-zinc-400 tabular-nums">
          {candidates.length} candidate{candidates.length === 1 ? '' : 's'}
        </span>
      </div>

      <p className="mt-2.5 text-xs leading-relaxed text-zinc-400">
        These files have zero resolved inbound imports and are not detected as entry points, tests,
        configs, barrels, or declarations. They are <strong className="font-medium text-zinc-200">candidates only</strong> —
        framework routing, dynamic strings, reflection, or external consumers may still load them.
      </p>

      {candidates.length === 0 ? (
        <p className="py-4 text-xs text-zinc-400">No dead-code candidates detected.</p>
      ) : (
        <ul className="mt-3 divide-y divide-zinc-800/80 border-t border-zinc-800/80">
          {candidates.map((item) => (
            <li key={item.path} className="py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectFile(item.path)}
                  className="font-mono text-xs text-amber-300 underline decoration-amber-500/40 underline-offset-4 transition-colors hover:text-sky-400 hover:decoration-sky-400"
                >
                  {item.path}
                </button>
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                  {item.loc} LOC · cmplx {item.complexity}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-zinc-400">{item.reason}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface OnboardingSectionProps {
  steps: OnboardingStep[];
  onSelectFile: (path: string) => void;
}

export function OnboardingSection({ steps, onSelectFile }: OnboardingSectionProps) {
  return (
    <section
      id="onboarding"
      aria-labelledby="onboarding-heading"
      className="rounded-md border border-zinc-800 bg-zinc-950 p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-800 pb-2.5">
        <h2 id="onboarding-heading" className="text-sm font-semibold text-zinc-100">
          Onboarding reading order
        </h2>
        <span className="text-[11px] text-zinc-400">
          BFS from entry points, most-depended-upon first
        </span>
      </div>

      {steps.length === 0 ? (
        <p className="py-5 text-xs text-zinc-400">No reading order could be computed.</p>
      ) : (
        <ol className="mt-2 divide-y divide-zinc-800/80">
          {steps.map((step) => (
            <li key={step.path} className="flex items-start gap-3 py-2.5">
              <span className="mt-0.5 w-5 shrink-0 font-mono text-xs font-medium text-zinc-400 tabular-nums">
                {step.rank}.
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectFile(step.path)}
                    className="truncate font-mono text-xs text-zinc-100 underline decoration-zinc-700 underline-offset-4 transition-colors hover:text-sky-400 hover:decoration-sky-400"
                  >
                    {step.path}
                  </button>
                  <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                    {step.role} · in {step.inDegree} · {step.loc} LOC
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-zinc-400">{step.reason}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function MethodologySection() {
  return (
    <section
      id="methodology"
      aria-labelledby="methodology-heading"
      className="rounded-md border border-zinc-800 bg-zinc-950 p-4"
    >
      <h2 id="methodology-heading" className="border-b border-zinc-800 pb-2.5 text-sm font-semibold text-zinc-100">
        How the risk score works
      </h2>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">
        Each file receives a <strong className="font-medium text-zinc-200">relative 0–100 heuristic score</strong> normalized
        against the largest value in the analyzed snapshot. It surfaces maintenance hotspots worth
        reading carefully — it is <strong className="font-medium text-zinc-200">not</strong> a bug prediction or security rating.
      </p>

      <dl className="mt-4 grid grid-cols-1 gap-3 border-t border-zinc-800/80 pt-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="font-medium text-zinc-200">Branch complexity (35%)</dt>
          <dd className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            Counts <span className="font-mono">if</span>, <span className="font-mono">for</span>,{' '}
            <span className="font-mono">while</span>, <span className="font-mono">case</span>,{' '}
            <span className="font-mono">catch</span>/<span className="font-mono">except</span>,{' '}
            <span className="font-mono">&amp;&amp;</span>/<span className="font-mono">||</span>/<span className="font-mono">??</span>, and ternaries.
          </dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-200">Centrality / in-degree (30%)</dt>
          <dd className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            Number of unique files inside the repo that import this module (higher blast radius).
          </dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-200">Size / LOC (20%)</dt>
          <dd className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            Non-blank, non-comment-only lines of code. Larger files carry higher reading cost.
          </dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-200">Out-degree (15%)</dt>
          <dd className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            Number of resolved internal modules this file imports (fan-out coupling).
          </dd>
        </div>
      </dl>

      <p className="mt-4 border-t border-zinc-800/80 pt-3 text-[11px] leading-relaxed text-zinc-400">
        Limitations: Static regex/lexical parsing skips computed dynamic imports (
        <span className="font-mono">import(expr)</span>), custom tsconfig path aliases other than{' '}
        <span className="font-mono">@/</span>, non-JS/TS/Python languages, files over 200 KB, and
        repositories capped at 400 files. No git churn or runtime coverage data is included.
      </p>
    </section>
  );
}

interface SkippedFilesSectionProps {
  skipped: SkippedFileNote[];
}

export function SkippedFilesSection({ skipped }: SkippedFilesSectionProps) {
  const [open, setOpen] = useState(false);
  if (skipped.length === 0) return null;

  return (
    <section className="rounded-md border border-zinc-800 bg-zinc-950">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs text-zinc-300 transition-colors hover:bg-zinc-900/60"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          )}
          Skipped files ({skipped.length})
        </span>
        <span className="text-[11px] text-zinc-400">{open ? 'Hide' : 'Inspect reasons'}</span>
      </button>

      {open && (
        <div className="max-h-72 overflow-y-auto border-t border-zinc-800">
          <table className="w-full border-collapse text-left text-[11px]">
            <tbody className="divide-y divide-zinc-800/70">
              {skipped.slice(0, 200).map((item, idx) => (
                <tr key={`${item.path}:${idx}`}>
                  <td className="px-4 py-1.5 font-mono text-zinc-300">{item.path}</td>
                  <td className="whitespace-nowrap px-4 py-1.5 text-right text-zinc-400">
                    {item.reason}
                  </td>
                </tr>
              ))}
              {skipped.length > 200 && (
                <tr>
                  <td colSpan={2} className="px-4 py-2 text-center text-zinc-400">
                    Showing first 200 of {skipped.length} skipped files. Full list is included in JSON export.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
