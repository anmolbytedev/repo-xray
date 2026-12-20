import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type {
  AnalysisReport,
  CycleGroup,
  DeadCodeCandidate,
  OnboardingStep,
  SkippedFileNote,
} from '../analyzer/types';

export type ReportTab =
  | 'pr-blast'
  | 'riskiest'
  | 'audit'
  | 'boundaries'
  | 'cycles-dead'
  | 'reading-order'
  | 'insights';

interface SummaryStripProps {
  report: AnalysisReport;
  onJumpSection?: (tab: ReportTab) => void;
}

export function SummaryStrip({ report, onJumpSection }: SummaryStripProps) {
  const { summary } = report;
  const stats = [
    {
      label: 'Analyzed files',
      value: summary.analyzedFiles.toLocaleString(),
      sub: summary.skippedFiles > 0 ? `${summary.skippedFiles} skipped` : 'all included',
      tab: 'insights' as const,
    },
    {
      label: 'Internal edges',
      value: summary.totalEdges.toLocaleString(),
      sub: `${summary.totalExternalPackages} pkgs · ${summary.totalBuiltinModules} stdlib`,
      tab: 'insights' as const,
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
          ? `${summary.filesInCycles} ${summary.filesInCycles === 1 ? 'file' : 'files'} involved`
          : 'none detected',
      tone: summary.cycleCount > 0 ? 'text-[var(--accent)]' : 'text-[var(--risk-low)]',
      tab: 'cycles-dead' as const,
    },
    {
      label: 'Dead candidates',
      value: summary.deadCodeCandidateCount.toLocaleString(),
      sub: 'verify before deleting',
      tone: summary.deadCodeCandidateCount > 0 ? 'text-[var(--risk-med)]' : 'text-[var(--text)]',
      tab: 'cycles-dead' as const,
    },
    {
      label: 'High-risk files',
      value: summary.highRiskCount.toLocaleString(),
      sub: `${summary.mediumRiskCount} med · ${summary.lowRiskCount} low`,
      tone: summary.highRiskCount > 0 ? 'text-[var(--risk-high)]' : 'text-[var(--risk-low)]',
      tab: 'riskiest' as const,
    },
  ];

  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--border)] sm:grid-cols-3 lg:grid-cols-6">
      {stats.map((stat) => (
        <div key={stat.label} className="bg-[var(--panel)] px-4 py-3">
          <dt className="text-xs font-medium text-[var(--muted)]">{stat.label}</dt>
          <dd
            className={`mt-1 font-mono text-[20px] leading-tight font-semibold tabular-nums ${
              stat.tone ?? 'text-[var(--text)]'
            }`}
          >
            {stat.tab && onJumpSection ? (
              <button
                type="button"
                onClick={() => onJumpSection(stat.tab!)}
                className="underline decoration-[var(--border-strong)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
              >
                {stat.value}
              </button>
            ) : (
              stat.value
            )}
          </dd>
          <dd className="mt-1 text-xs text-[var(--muted)]">{stat.sub}</dd>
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
    <section id="cycles" aria-labelledby="cycles-heading">
      <div className="flex items-baseline justify-between gap-2 border-b border-[var(--border)] pb-2">
        <h3 id="cycles-heading" className="text-[13px] font-semibold text-[var(--text)]">
          Circular dependencies
        </h3>
        <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
          {cycles.length} group{cycles.length === 1 ? '' : 's'}
        </span>
      </div>

      {cycles.length === 0 ? (
        <p className="py-4 text-xs text-[var(--muted)]">
          No circular dependencies found among resolved internal imports.
        </p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {cycles.map((cycle) => (
            <li
              key={cycle.id}
              className="rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-3"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--accent)]">
                <span className="font-semibold">
                  {cycle.isSelfLoop ? 'Self-import' : `${cycle.files.length}-file cycle`}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{cycle.id}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-xs">
                {cycle.files.map((file, idx) => (
                  <span key={file} className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectFile(file)}
                      className="min-h-[32px] text-[var(--text)] underline decoration-[var(--accent)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)]"
                    >
                      {file}
                    </button>
                    {idx < cycle.files.length - 1 && (
                      <span className="text-[var(--muted)]" aria-hidden="true">
                        &rarr;
                      </span>
                    )}
                  </span>
                ))}
                {!cycle.isSelfLoop && (
                  <span className="text-[var(--muted)]" aria-hidden="true">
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
    <section id="dead-code" aria-labelledby="dead-code-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-2">
        <h3 id="dead-code-heading" className="text-[13px] font-semibold text-[var(--text)]">
          Dead-code candidates — verify before deleting
        </h3>
        <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
          {candidates.length} candidate{candidates.length === 1 ? '' : 's'}
        </span>
      </div>

      <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">
        Files with zero resolved inbound imports excluding entry points, tests, configs, barrels,
        and declarations. <strong className="font-medium text-[var(--text)]">Candidates only</strong> —
        dynamic imports or framework routing may still load them.
      </p>

      {candidates.length === 0 ? (
        <p className="py-4 text-xs text-[var(--muted)]">No dead-code candidates detected.</p>
      ) : (
        <ul className="mt-3 divide-y divide-[var(--border)] border-t border-[var(--border)]">
          {candidates.map((item) => (
            <li key={item.path} className="py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectFile(item.path)}
                  className="min-h-[32px] font-mono text-xs text-[var(--risk-med)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                >
                  {item.path}
                </button>
                <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                  {item.loc} LOC · cmplx {item.complexity}
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--muted)]">{item.reason}</p>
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
    <section id="onboarding" aria-labelledby="onboarding-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-2">
        <h3 id="onboarding-heading" className="text-[13px] font-semibold text-[var(--text)]">
          Onboarding reading order
        </h3>
        <span className="text-xs text-[var(--muted)]">
          True entry point first, hubs by in-degree next
        </span>
      </div>

      {steps.length === 0 ? (
        <p className="py-4 text-xs text-[var(--muted)]">No reading order could be computed.</p>
      ) : (
        <ol className="mt-2 divide-y divide-[var(--border)]">
          {steps.map((step) => (
            <li key={step.path} className="flex items-start gap-3 py-2.5">
              <span className="mt-1 w-6 shrink-0 font-mono text-xs font-medium text-[var(--muted)] tabular-nums">
                {step.rank}.
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectFile(step.path)}
                    className="min-h-[32px] truncate font-mono text-xs text-[var(--text)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                  >
                    {step.path}
                  </button>
                  <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                    <span className={step.role === 'entry' ? 'text-[var(--accent)]' : ''}>
                      {step.role}
                    </span>{' '}
                    · in {step.inDegree} · {step.loc} LOC
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-[var(--muted)]">{step.reason}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

interface InsightsSectionProps {
  report: AnalysisReport;
}

export function InsightsSection({ report }: InsightsSectionProps) {
  const { externalPackages, builtinModules } = report.graph;
  const { languages } = report.summary;

  return (
    <div className="space-y-6">
      <section>
        <div className="flex items-baseline justify-between border-b border-[var(--border)] pb-2">
          <h3 className="text-[13px] font-semibold text-[var(--text)]">Language breakdown</h3>
          <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
            {report.summary.analyzedFiles} analyzed
          </span>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-[var(--border)] bg-[var(--border)] sm:grid-cols-3 lg:grid-cols-6">
          <div className="bg-[var(--bg)] px-3 py-2.5">
            <dt className="text-xs text-[var(--muted)]">TypeScript</dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text)] tabular-nums">
              {languages.typescript}
            </dd>
          </div>
          <div className="bg-[var(--bg)] px-3 py-2.5">
            <dt className="text-xs text-[var(--muted)]">JavaScript</dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text)] tabular-nums">
              {languages.javascript}
            </dd>
          </div>
          <div className="bg-[var(--bg)] px-3 py-2.5">
            <dt className="text-xs text-[var(--muted)]">Python</dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text)] tabular-nums">
              {languages.python}
            </dd>
          </div>
          <div className="bg-[var(--bg)] px-3 py-2.5">
            <dt className="text-xs text-[var(--muted)]">Go</dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text)] tabular-nums">
              {languages.go}
            </dd>
          </div>
          <div className="bg-[var(--bg)] px-3 py-2.5">
            <dt className="text-xs text-[var(--muted)]">Java</dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text)] tabular-nums">
              {languages.java}
            </dd>
          </div>
          <div className="bg-[var(--bg)] px-3 py-2.5">
            <dt className="text-xs text-[var(--muted)]">Rust</dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text)] tabular-nums">
              {languages.rust}
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section>
          <div className="flex items-baseline justify-between border-b border-[var(--border)] pb-2">
            <h3 className="text-[13px] font-semibold text-[var(--text)]">Third-party packages</h3>
            <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
              {externalPackages.length} unique
            </span>
          </div>
          {externalPackages.length === 0 ? (
            <p className="py-3 text-xs text-[var(--muted)]">No third-party packages referenced.</p>
          ) : (
            <ul className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
              {externalPackages.slice(0, 24).map((pkg) => (
                <li
                  key={pkg.name}
                  className="flex items-center justify-between gap-2 border-b border-[var(--border)] py-1.5"
                >
                  <span className="truncate font-mono text-[var(--text)]">{pkg.name}</span>
                  <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                    {pkg.count}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <div className="flex items-baseline justify-between border-b border-[var(--border)] pb-2">
            <h3 className="text-[13px] font-semibold text-[var(--text)]">
              Builtin &amp; standard library
            </h3>
            <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
              {builtinModules.length} unique
            </span>
          </div>
          {builtinModules.length === 0 ? (
            <p className="py-3 text-xs text-[var(--muted)]">
              No Node builtins or Python stdlib modules referenced.
            </p>
          ) : (
            <ul className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
              {builtinModules.slice(0, 24).map((mod) => (
                <li
                  key={mod.name}
                  className="flex items-center justify-between gap-2 border-b border-[var(--border)] py-1.5"
                >
                  <span className="truncate font-mono text-[var(--accent)]">{mod.name}</span>
                  <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                    {mod.count}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <MethodologySection />

      <SkippedFilesSection skipped={report.skipped} />
    </div>
  );
}

export function MethodologySection() {
  return (
    <section id="methodology" aria-labelledby="methodology-heading">
      <h3
        id="methodology-heading"
        className="border-b border-[var(--border)] pb-2 text-[13px] font-semibold text-[var(--text)]"
      >
        How the risk score works
      </h3>
      <p className="mt-2.5 text-xs leading-relaxed text-[var(--muted)]">
        Each file receives a <strong className="font-medium text-[var(--text)]">relative 0–100 heuristic score</strong> normalized
        against the largest value in the analyzed snapshot. It surfaces maintenance hotspots — it is{' '}
        <strong className="font-medium text-[var(--text)]">not</strong> a bug prediction or security audit.
      </p>

      <dl className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--border)] pt-3 text-xs sm:grid-cols-2">
        <div>
          <dt className="font-medium text-[var(--text)]">Branch complexity (35%)</dt>
          <dd className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
            Counts <span className="font-mono">if</span>, <span className="font-mono">for</span>,{' '}
            <span className="font-mono">while</span>, <span className="font-mono">case</span>,{' '}
            <span className="font-mono">catch</span>/<span className="font-mono">except</span>,{' '}
            <span className="font-mono">&amp;&amp;</span>/<span className="font-mono">||</span>/<span className="font-mono">??</span>, and ternaries.
          </dd>
        </div>
        <div>
          <dt className="font-medium text-[var(--text)]">Centrality / in-degree (30%)</dt>
          <dd className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
            Number of unique files inside the repo that import this module.
          </dd>
        </div>
        <div>
          <dt className="font-medium text-[var(--text)]">Size / LOC (20%)</dt>
          <dd className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
            Non-blank, non-comment-only lines of code.
          </dd>
        </div>
        <div>
          <dt className="font-medium text-[var(--text)]">Out-degree (15%)</dt>
          <dd className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
            Number of resolved internal modules this file imports.
          </dd>
        </div>
      </dl>

      <p className="mt-3 border-t border-[var(--border)] pt-3 text-xs leading-relaxed text-[var(--muted)]">
        Limitations: Static lexical parsing skips computed dynamic imports, custom tsconfig aliases
        other than <span className="font-mono">@/</span>, files over 200 KB, and repositories capped
        at 400 files. Optional churn hotspots sample 15 recent commits unauthenticated (or up to 100
        with a session token); runtime test coverage is not included.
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
    <section className="rounded-lg border border-[var(--border)] bg-[var(--bg)]">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex min-h-[40px] w-full items-center justify-between px-4 py-2 text-left text-xs text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)]"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
          )}
          Skipped files ({skipped.length})
        </span>
        <span className="text-xs text-[var(--muted)]">{open ? 'Hide' : 'Inspect reasons'}</span>
      </button>

      {open && (
        <div className="max-h-72 overflow-auto border-t border-[var(--border)]">
          <table className="w-full border-collapse text-left text-xs">
            <tbody className="divide-y divide-[var(--border)]">
              {skipped.slice(0, 200).map((item, idx) => (
                <tr key={`${item.path}:${idx}`}>
                  <td className="px-4 py-1.5 font-mono text-[var(--text)]">{item.path}</td>
                  <td className="whitespace-nowrap px-4 py-1.5 text-right text-[var(--muted)]">
                    {item.reason}
                  </td>
                </tr>
              ))}
              {skipped.length > 200 && (
                <tr>
                  <td colSpan={2} className="px-4 py-2 text-center text-[var(--muted)]">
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
