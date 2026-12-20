import { buildDependencyGraph } from './graph';
import { computeRiskScores } from './risk';
import {
  getSampleGoFiles,
  getSampleJavaFiles,
  getSampleRustFiles,
  getSampleShopFiles,
  SAMPLE_CARGO_TOML,
  SAMPLE_GO_MOD,
  SAMPLE_GO_REPO_INFO,
  SAMPLE_JAVA_REPO_INFO,
  SAMPLE_PACKAGE_JSON,
  SAMPLE_REPO_INFO,
  SAMPLE_RUST_REPO_INFO,
} from './sample';
import {
  registerReportAuxiliaryFiles,
  registerReportPackageJson,
  registerReportSources,
} from './sourceStore';
import {
  RISK_WEIGHTS,
  type AnalysisReport,
  type AnalysisSummary,
  type RepoInfo,
  type SkippedFileNote,
  type SourceFile,
  type SupportedLanguage,
} from './types';

export interface BuildReportInput {
  repo: RepoInfo;
  files: SourceFile[];
  totalTreeFiles: number;
  skipped: SkippedFileNote[];
  notices: string[];
  isPartial: boolean;
  analyzedAt?: string;
  packageJson?: string | null;
  auxiliaryFiles?: Map<string, string>;
}

export function buildAnalysisReport(input: BuildReportInput): AnalysisReport {
  const { graph, cycles, entryPoints, deadCodeCandidates, onboardingOrder } =
    buildDependencyGraph(input.files, { auxiliaryFiles: input.auxiliaryFiles });
  const riskScores = computeRiskScores(graph.nodes);

  const languages: Record<SupportedLanguage, number> = {
    typescript: 0,
    javascript: 0,
    python: 0,
    go: 0,
    java: 0,
    rust: 0,
  };

  let totalLoc = 0;
  for (const node of graph.nodes) {
    totalLoc += node.loc;
    languages[node.language] += 1;
  }

  let highRiskCount = 0;
  let mediumRiskCount = 0;
  let lowRiskCount = 0;
  let riskSum = 0;
  let maxRiskScore = 0;

  for (const r of riskScores) {
    riskSum += r.score;
    if (r.score > maxRiskScore) maxRiskScore = r.score;
    if (r.level === 'high') highRiskCount += 1;
    else if (r.level === 'medium') mediumRiskCount += 1;
    else lowRiskCount += 1;
  }

  const filesInCycles = new Set(cycles.flatMap((c) => c.files)).size;

  const summary: AnalysisSummary = {
    totalTreeFiles: input.totalTreeFiles,
    analyzedFiles: graph.nodes.length,
    skippedFiles: input.skipped.length,
    totalEdges: graph.edges.length,
    totalExternalPackages: graph.externalPackages.length,
    totalBuiltinModules: graph.builtinModules.length,
    totalLoc,
    cycleCount: cycles.length,
    filesInCycles,
    deadCodeCandidateCount: deadCodeCandidates.length,
    entryPointCount: entryPoints.length,
    highRiskCount,
    mediumRiskCount,
    lowRiskCount,
    averageRiskScore:
      riskScores.length > 0 ? Math.round((riskSum / riskScores.length) * 10) / 10 : 0,
    maxRiskScore,
    languages,
  };

  const notices = [...input.notices];
  const parseNotes = graph.nodes.filter((n) => n.parseNote !== null);
  if (parseNotes.length > 0) {
    const previewNames = parseNotes
      .slice(0, 5)
      .map((n) => n.path)
      .join(', ');
    const extra = parseNotes.length > 5 ? `, and ${parseNotes.length - 5} more` : '';
    notices.push(
      `${parseNotes.length} ${parseNotes.length === 1 ? 'file' : 'files'} had parse warnings and used best-effort metrics (${previewNames}${extra}).`
    );
  }

  const report: AnalysisReport = {
    schemaVersion: '1.0',
    analyzedAt: input.analyzedAt ?? new Date().toISOString(),
    repo: input.repo,
    summary,
    graph,
    riskScores,
    cycles,
    entryPoints,
    deadCodeCandidates,
    onboardingOrder,
    skipped: input.skipped,
    notices,
    isPartial: input.isPartial,
  };
  registerReportSources(report, input.files);
  registerReportPackageJson(report, input.packageJson ?? null);
  registerReportAuxiliaryFiles(report, input.auxiliaryFiles);
  return report;
}

export type SampleRepoSlug =
  | 'sample/sample-shop'
  | 'sample/sample-go'
  | 'sample/sample-java'
  | 'sample/sample-rust';

export function analyzeSampleRepo(slug: SampleRepoSlug = 'sample/sample-shop'): AnalysisReport {
  if (slug === 'sample/sample-go') {
    const files = getSampleGoFiles();
    return buildAnalysisReport({
      repo: SAMPLE_GO_REPO_INFO,
      files,
      totalTreeFiles: files.length + 1,
      skipped: [{ path: 'go.mod', reason: 'Used for dependency audit only' }],
      notices: [
        'Running on embedded sample-go fixture (offline Go demo with 1 circular package import and 1 dead-code candidate).',
      ],
      isPartial: false,
      auxiliaryFiles: new Map([['go.mod', SAMPLE_GO_MOD]]),
    });
  }
  if (slug === 'sample/sample-java') {
    const files = getSampleJavaFiles();
    return buildAnalysisReport({
      repo: SAMPLE_JAVA_REPO_INFO,
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [
        'Running on embedded sample-java fixture (offline Java demo with 1 circular class dependency and 1 dead-code candidate).',
      ],
      isPartial: false,
    });
  }
  if (slug === 'sample/sample-rust') {
    const files = getSampleRustFiles();
    return buildAnalysisReport({
      repo: SAMPLE_RUST_REPO_INFO,
      files,
      totalTreeFiles: files.length + 1,
      skipped: [{ path: 'Cargo.toml', reason: 'Used for dependency audit only' }],
      notices: [
        'Running on embedded sample-rust fixture (offline Rust demo with 1 circular module import and 1 dead-code candidate).',
      ],
      isPartial: false,
      auxiliaryFiles: new Map([['Cargo.toml', SAMPLE_CARGO_TOML]]),
    });
  }

  const files = getSampleShopFiles();
  return buildAnalysisReport({
    repo: SAMPLE_REPO_INFO,
    files,
    totalTreeFiles: files.length,
    skipped: [],
    notices: [
      'Running on embedded sample-shop fixture (offline demo with 1 deliberate circular dependency and 1 dead-code candidate).',
    ],
    isPartial: false,
    packageJson: SAMPLE_PACKAGE_JSON,
  });
}

export function formatReportAsJson(report: AnalysisReport): string {
  return JSON.stringify(report, null, 2);
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatReportAsMarkdown(report: AnalysisReport): string {
  const lines: string[] = [];
  const { repo, summary } = report;

  lines.push(`# Repo X-Ray Report: ${repo.fullName}`);
  lines.push('');
  lines.push(`- **Repository:** ${repo.url}`);
  lines.push(`- **Branch:** \`${repo.analyzedBranch}\``);
  lines.push(`- **Analyzed at:** ${report.analyzedAt}`);
  lines.push(`- **Scope:** ${summary.analyzedFiles} files analyzed (${summary.skippedFiles} skipped, ${summary.totalTreeFiles} total tree files)${report.isPartial ? ' — **PARTIAL ANALYSIS**' : ''}`);
  lines.push('');

  if (report.notices.length > 0) {
    lines.push('## Notices');
    lines.push('');
    for (const notice of report.notices) {
      lines.push(`- ${notice}`);
    }
    lines.push('');
  }

  lines.push('## Summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Analyzed source files | ${summary.analyzedFiles} |`);
  lines.push(`| Internal dependency edges | ${summary.totalEdges} |`);
  lines.push(`| Third-party packages referenced | ${summary.totalExternalPackages} |`);
  lines.push(`| Builtin / stdlib modules referenced | ${summary.totalBuiltinModules} |`);
  lines.push(`| Non-blank code lines (LOC) | ${summary.totalLoc.toLocaleString()} |`);
  lines.push(`| Circular dependency groups | ${summary.cycleCount} (${summary.filesInCycles} files) |`);
  lines.push(`| Dead-code candidates (verify before deleting) | ${summary.deadCodeCandidateCount} |`);
  lines.push(`| Entry points detected | ${summary.entryPointCount} |`);
  lines.push(`| High / Medium / Low risk files | ${summary.highRiskCount} / ${summary.mediumRiskCount} / ${summary.lowRiskCount} |`);
  lines.push('');

  lines.push('## Riskiest Files');
  lines.push('');
  lines.push(
    `> Risk scores are a relative 0-100 heuristic weighted by complexity (${Math.round(RISK_WEIGHTS.complexity * 100)}%), centrality/in-degree (${Math.round(RISK_WEIGHTS.centrality * 100)}%), size/LOC (${Math.round(RISK_WEIGHTS.size * 100)}%), and out-degree (${Math.round(RISK_WEIGHTS.outDegree * 100)}%).`
  );
  lines.push('');
  lines.push('| File | Score | Level | Complexity | Centrality | Size | Out-Degree |');
  lines.push('| --- | ---: | --- | ---: | ---: | ---: | ---: |');
  for (const r of report.riskScores.slice(0, 20)) {
    lines.push(
      `| \`${escapeMdCell(r.path)}\` | ${r.score} | ${r.level} | ${r.breakdown.complexity} | ${r.breakdown.centrality} | ${r.breakdown.size} | ${r.breakdown.outDegree} |`
    );
  }
  lines.push('');

  lines.push('## Circular Dependencies');
  lines.push('');
  if (report.cycles.length === 0) {
    lines.push('No circular dependencies detected among resolved internal imports.');
  } else {
    for (const cycle of report.cycles) {
      const label = cycle.isSelfLoop ? 'Self-import' : `${cycle.files.length}-file cycle`;
      lines.push(`- **${cycle.id}** (${label}): ${cycle.files.map((f) => `\`${f}\``).join(' -> ')}`);
    }
  }
  lines.push('');

  lines.push('## Dead-Code Candidates (verify before deleting)');
  lines.push('');
  lines.push(
    '> These files have zero resolved inbound imports and are not classified as entry points, tests, config, barrels, or type declarations. Dynamic imports, framework conventions, or external entry points may still reference them.'
  );
  lines.push('');
  if (report.deadCodeCandidates.length === 0) {
    lines.push('No dead-code candidates detected.');
  } else {
    lines.push('| File | LOC | Complexity | Reason |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const item of report.deadCodeCandidates) {
      lines.push(
        `| \`${escapeMdCell(item.path)}\` | ${item.loc} | ${item.complexity} | ${escapeMdCell(item.reason)} |`
      );
    }
  }
  lines.push('');

  lines.push('## Onboarding Reading Order');
  lines.push('');
  if (report.onboardingOrder.length === 0) {
    lines.push('No reading order generated.');
  } else {
    for (const step of report.onboardingOrder) {
      lines.push(`${step.rank}. \`${step.path}\` — ${step.reason}`);
    }
  }
  lines.push('');

  if (report.graph.externalPackages.length > 0) {
    lines.push('## Top Third-Party Packages');
    lines.push('');
    lines.push('| Package | References |');
    lines.push('| --- | ---: |');
    for (const pkg of report.graph.externalPackages.slice(0, 15)) {
      lines.push(`| \`${escapeMdCell(pkg.name)}\` | ${pkg.count} |`);
    }
    lines.push('');
  }

  if (report.graph.builtinModules.length > 0) {
    lines.push('## Builtin & Standard Library Modules');
    lines.push('');
    lines.push('| Module | References |');
    lines.push('| --- | ---: |');
    for (const mod of report.graph.builtinModules.slice(0, 15)) {
      lines.push(`| \`${escapeMdCell(mod.name)}\` | ${mod.count} |`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('Generated by Repo X-Ray. Static heuristics only — verify findings before refactoring.');
  lines.push('');

  return lines.join('\n');
}
