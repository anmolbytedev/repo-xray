import type { AnalysisReport } from './types';

export type HealthLetterGrade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface HealthGradeResult {
  grade: HealthLetterGrade;
  score: number;
  colorHex: string;
  shieldsColor: string;
  cyclePenalty: number;
  deadPenalty: number;
  highRiskPenalty: number;
  summaryLine: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function computeRepoHealthGrade(report: AnalysisReport): HealthGradeResult {
  const { summary } = report;
  const total = Math.max(12, summary.analyzedFiles);

  const cyclePenalty = Math.min(
    45,
    Math.round((summary.filesInCycles / total) * 85) + summary.cycleCount * 3
  );
  const deadPenalty = Math.min(
    25,
    Math.round((summary.deadCodeCandidateCount / total) * 45)
  );
  const highRiskPenalty = Math.min(
    30,
    Math.round((summary.highRiskCount / total) * 60)
  );

  const score = Math.max(0, Math.min(100, 100 - cyclePenalty - deadPenalty - highRiskPenalty));

  let grade: HealthLetterGrade;
  let colorHex: string;
  let shieldsColor: string;

  if (score >= 88) {
    grade = 'A';
    colorHex = '#34D399';
    shieldsColor = '34D399';
  } else if (score >= 74) {
    grade = 'B';
    colorHex = '#22D3EE';
    shieldsColor = '22D3EE';
  } else if (score >= 58) {
    grade = 'C';
    colorHex = '#FBBF24';
    shieldsColor = 'FBBF24';
  } else if (score >= 40) {
    grade = 'D';
    colorHex = '#FB923C';
    shieldsColor = 'FB923C';
  } else {
    grade = 'F';
    colorHex = '#F87171';
    shieldsColor = 'F87171';
  }

  const cycleWord = summary.cycleCount === 1 ? 'cycle' : 'cycles';
  const summaryLine = `${summary.cycleCount} ${cycleWord} · ${summary.deadCodeCandidateCount} dead · ${summary.highRiskCount} high-risk`;

  return {
    grade,
    score,
    colorHex,
    shieldsColor,
    cyclePenalty,
    deadPenalty,
    highRiskPenalty,
    summaryLine,
  };
}

export function generateHealthBadgeSvg(report: AnalysisReport): string {
  const health = computeRepoHealthGrade(report);
  const leftLabel = 'Repo X-Ray';
  const cycleText = `${report.summary.cycleCount} ${report.summary.cycleCount === 1 ? 'cycle' : 'cycles'}`;
  const rightLabel = `Grade ${health.grade} (${health.score}/100) · ${cycleText}`;

  // Approximate monospace/sans width safely with generous padding
  const leftWidth = Math.round(leftLabel.length * 6.8 + 18);
  const rightWidth = Math.round(rightLabel.length * 6.4 + 20);
  const totalWidth = leftWidth + rightWidth;

  const rightTextColor = health.grade === 'A' || health.grade === 'B' || health.grade === 'C' ? '#0A0C10' : '#0A0C10';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="22" role="img" aria-label="${escapeXml(leftLabel)}: ${escapeXml(rightLabel)}">
  <title>${escapeXml(leftLabel)}: ${escapeXml(rightLabel)}</title>
  <clipPath id="r">
    <rect width="${totalWidth}" height="22" rx="4" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="22" fill="#10131A"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="22" fill="${health.colorHex}"/>
    <rect width="${totalWidth}" height="22" fill="none" stroke="#1F2632" stroke-width="1"/>
  </g>
  <g fill="#E6EAF2" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="11" font-weight="600">
    <text x="${Math.round(leftWidth / 2)}" y="15">${escapeXml(leftLabel)}</text>
    <text x="${leftWidth + Math.round(rightWidth / 2)}" y="15" fill="${rightTextColor}">${escapeXml(rightLabel)}</text>
  </g>
</svg>`;
}

export function generateBadgeMarkdown(report: AnalysisReport): string {
  const health = computeRepoHealthGrade(report);
  const repoParam = report.repo.isSample
    ? 'sample/sample-shop'
    : report.repo.analyzedBranch !== report.repo.defaultBranch
      ? `${report.repo.fullName}/tree/${report.repo.analyzedBranch}`
      : report.repo.fullName;

  const statusText = `Grade_${health.grade}_${health.score}%2F100`;
  const badgeUrl = `https://img.shields.io/badge/Repo_X--Ray-${statusText}-${health.shieldsColor}?style=flat-square`;
  const targetUrl = `https://repo-xray.pages.dev/?repo=${encodeURIComponent(repoParam)}`;

  return `[![Repo X-Ray Health: Grade ${health.grade}](${badgeUrl})](${targetUrl})`;
}

function escapeMermaidLabel(value: string): string {
  return value.replace(/"/g, "'").replace(/[\r\n<>]/g, ' ');
}

export function generateMermaidDiagram(
  report: AnalysisReport,
  options: { maxNodes?: number } = {}
): string {
  const maxNodes = Math.max(5, Math.min(100, options.maxNodes ?? 45));
  const riskByPath = new Map(report.riskScores.map((r) => [r.path, r]));

  const prioritizedNodes = [...report.graph.nodes]
    .sort((a, b) => {
      const cycleDiff = (b.isCycleMember ? 1 : 0) - (a.isCycleMember ? 1 : 0);
      if (cycleDiff !== 0) return cycleDiff;
      const riskDiff = (riskByPath.get(b.path)?.score ?? 0) - (riskByPath.get(a.path)?.score ?? 0);
      if (riskDiff !== 0) return riskDiff;
      return b.inDegree - a.inDegree || a.path.localeCompare(b.path);
    })
    .slice(0, maxNodes);

  const includedSet = new Set(prioritizedNodes.map((n) => n.path));
  const idMap = new Map<string, string>();
  prioritizedNodes.forEach((n, idx) => {
    idMap.set(n.path, `m${idx}`);
  });

  const lines: string[] = [];
  lines.push(`%% Repo X-Ray dependency diagram for ${report.repo.fullName} (${report.repo.analyzedBranch})`);
  if (report.graph.nodes.length > prioritizedNodes.length) {
    lines.push(
      `%% Showing top ${prioritizedNodes.length} of ${report.graph.nodes.length} files (cycles and highest-risk modules prioritized)`
    );
  }
  lines.push('flowchart LR');
  lines.push('  classDef high fill:#161B24,stroke:#F87171,stroke-width:2px,color:#E6EAF2;');
  lines.push('  classDef med fill:#161B24,stroke:#FBBF24,stroke-width:1.5px,color:#E6EAF2;');
  lines.push('  classDef low fill:#10131A,stroke:#34D399,stroke-width:1px,color:#E6EAF2;');
  lines.push('  classDef cycle fill:#10131A,stroke:#22D3EE,stroke-width:2px,stroke-dasharray:4 3,color:#E6EAF2;');

  for (const node of prioritizedNodes) {
    const id = idMap.get(node.path)!;
    const risk = riskByPath.get(node.path);
    const level = risk?.level ?? 'low';
    const className = node.isCycleMember ? 'cycle' : level === 'high' ? 'high' : level === 'medium' ? 'med' : 'low';
    lines.push(`  ${id}["${escapeMermaidLabel(node.path)}"]:::${className}`);
  }

  const nodeByPath = new Map(report.graph.nodes.map((n) => [n.path, n]));
  for (const edge of report.graph.edges) {
    if (edge.source === edge.target) continue;
    if (!includedSet.has(edge.source) || !includedSet.has(edge.target)) continue;
    const srcId = idMap.get(edge.source)!;
    const tgtId = idMap.get(edge.target)!;
    const isCycleEdge =
      Boolean(nodeByPath.get(edge.source)?.isCycleMember) &&
      Boolean(nodeByPath.get(edge.target)?.isCycleMember);
    const arrow = isCycleEdge ? '-.->' : '-->';
    lines.push(`  ${srcId} ${arrow} ${tgtId}`);
  }

  return lines.join('\n');
}
