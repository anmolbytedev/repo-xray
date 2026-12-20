import { computeRepoHealthGrade } from './exports';
import type { AnalysisReport } from './types';

export interface SecretWarning {
  path: string;
  line: number;
  kind: string;
  maskedPreview: string;
}

export interface AiContextPackOptions {
  maxFiles?: number;
  includeSources?: boolean;
  redactSecrets?: boolean;
  maxCharsPerFile?: number;
}

export interface AiContextPackResult {
  text: string;
  charCount: number;
  estimatedTokens: number;
  includedFiles: string[];
  secretWarnings: SecretWarning[];
}

interface SecretRule {
  kind: string;
  regex: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  { kind: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { kind: 'GitHub Fine-Grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { kind: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'API Secret Key (sk-)', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'Slack Token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  {
    kind: 'Hardcoded Secret Assignment',
    regex:
      /\b(?:api_?key|secret_?key|access_?token|private_?key|auth_?token|client_?secret)\s*[:=]\s*['"][A-Za-z0-9_\-/.+=]{16,}['"]/gi,
  },
];

function maskValue(_raw: string): string {
  return '••••••••';
}

export function scanFilesForSecrets(
  files: Array<{ path: string; content: string }>
): SecretWarning[] {
  const warnings: SecretWarning[] = [];

  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? '';
      for (const rule of SECRET_RULES) {
        rule.regex.lastIndex = 0;
        const match = rule.regex.exec(lineText);
        if (match && match[0]) {
          warnings.push({
            path: file.path,
            line: i + 1,
            kind: rule.kind,
            maskedPreview: maskValue(match[0]),
          });
        }
      }
    }
  }

  return warnings;
}

export function redactSecretContent(content: string): string {
  let output = content;
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    output = output.replace(rule.regex, `[REDACTED:${rule.kind}]`);
  }
  return output;
}

function buildCompactFileTree(paths: string[]): string {
  const sorted = [...paths].sort();
  if (sorted.length === 0) return '(no files)';
  const limit = 160;
  const shown = sorted.slice(0, limit);
  const lines = shown.map((p) => `- ${p}`);
  if (sorted.length > limit) {
    lines.push(`- ... (${sorted.length - limit} more files)`);
  }
  return lines.join('\n');
}

function fenceLanguage(language: string): string {
  if (language === 'typescript') return 'ts';
  if (language === 'javascript') return 'js';
  if (language === 'python') return 'py';
  if (language === 'go') return 'go';
  if (language === 'java') return 'java';
  if (language === 'rust') return 'rust';
  return '';
}

function makeSafeFence(body: string, lang = ''): { open: string; close: string } {
  let maxRun = 2;
  const runs = body.match(/`+/g);
  if (runs) {
    for (const run of runs) {
      if (run.length > maxRun) {
        maxRun = run.length;
      }
    }
  }
  const ticks = '`'.repeat(Math.max(3, maxRun + 1));
  return { open: `${ticks}${lang}`, close: ticks };
}

export function buildAiContextPack(
  report: AnalysisReport,
  sourceMap: Map<string, string>,
  options: AiContextPackOptions = {}
): AiContextPackResult {
  const maxFiles = Math.max(1, Math.min(30, options.maxFiles ?? 8));
  const includeSources = options.includeSources ?? true;
  const redactSecrets = options.redactSecrets ?? true;
  const maxCharsPerFile = options.maxCharsPerFile ?? 12_000;

  // Prioritize files by onboarding reading order, then top risk scores
  const orderedPaths: string[] = [];
  const seen = new Set<string>();

  for (const step of report.onboardingOrder) {
    if (orderedPaths.length >= maxFiles) break;
    if (!seen.has(step.path)) {
      seen.add(step.path);
      orderedPaths.push(step.path);
    }
  }
  for (const risk of report.riskScores) {
    if (orderedPaths.length >= maxFiles) break;
    if (!seen.has(risk.path)) {
      seen.add(risk.path);
      orderedPaths.push(risk.path);
    }
  }

  const candidateContents = includeSources
    ? orderedPaths
        .map((p) => ({ path: p, content: sourceMap.get(p) ?? '' }))
        .filter((f) => f.content.length > 0)
    : [];

  const secretWarnings = scanFilesForSecrets(candidateContents);
  const nodeByPath = new Map(report.graph.nodes.map((n) => [n.path, n]));
  const health = computeRepoHealthGrade(report);

  const lines: string[] = [];
  lines.push(`# AI Context Pack: ${report.repo.fullName}`);
  lines.push('');
  lines.push('## Repository Summary');
  lines.push(`- **Repository:** ${report.repo.url} (branch \`${report.repo.analyzedBranch}\`)`);
  lines.push(`- **Health Grade:** ${health.grade} (${health.score}/100 — ${health.summaryLine})`);
  lines.push(
    `- **Scope:** ${report.summary.analyzedFiles} files analyzed (${report.summary.totalLoc.toLocaleString()} LOC, ${report.summary.totalEdges} internal edges)`
  );
  const langSummary = [
    ['TypeScript', report.summary.languages.typescript],
    ['JavaScript', report.summary.languages.javascript],
    ['Python', report.summary.languages.python],
    ['Go', report.summary.languages.go],
    ['Java', report.summary.languages.java],
    ['Rust', report.summary.languages.rust],
  ]
    .filter(([, count]) => Number(count) > 0)
    .map(([label, count]) => `${label} ${count}`)
    .join(', ');
  lines.push(`- **Languages:** ${langSummary || 'None'}`);
  if (report.repo.description) {
    lines.push(`- **Description:** ${report.repo.description}`);
  }
  lines.push('');

  lines.push('## Key Findings');
  if (report.cycles.length === 0) {
    lines.push('- **Circular dependencies:** None detected.');
  } else {
    lines.push(`- **Circular dependencies (${report.cycles.length}):**`);
    for (const c of report.cycles.slice(0, 10)) {
      lines.push(`  - ${c.id}: ${c.files.join(' -> ')}`);
    }
  }

  if (report.deadCodeCandidates.length > 0) {
    lines.push(
      `- **Dead-code candidates (${report.deadCodeCandidates.length}, heuristic):** ${report.deadCodeCandidates
        .slice(0, 10)
        .map((d) => `\`${d.path}\``)
        .join(', ')}`
    );
  }

  lines.push('- **Top risk hotspots (0–100):**');
  for (const r of report.riskScores.slice(0, 8)) {
    const node = nodeByPath.get(r.path);
    lines.push(
      `  - \`${r.path}\` — score ${r.score} (${r.level}), in ${node?.inDegree ?? 0}, out ${node?.outDegree ?? 0}, ${node?.loc ?? 0} LOC`
    );
  }
  lines.push('');

  lines.push('## Recommended Reading Order');
  if (report.onboardingOrder.length === 0) {
    lines.push('- No entry-point reading order detected.');
  } else {
    for (const step of report.onboardingOrder) {
      lines.push(`${step.rank}. \`${step.path}\` (${step.role}) — ${step.reason}`);
    }
  }
  lines.push('');

  lines.push('## Analyzed File Tree');
  const compactTree = buildCompactFileTree(report.graph.nodes.map((n) => n.path));
  const treeFence = makeSafeFence(compactTree, 'text');
  lines.push(treeFence.open);
  lines.push(compactTree);
  lines.push(treeFence.close);
  lines.push('');

  const includedFiles: string[] = [];
  if (includeSources && candidateContents.length > 0) {
    lines.push(`## Priority Source Files (Top ${candidateContents.length} by Reading Order)`);
    lines.push('');

    for (const item of candidateContents) {
      includedFiles.push(item.path);
      const node = nodeByPath.get(item.path);
      const lang = fenceLanguage(node?.language ?? 'typescript');
      let body = redactSecrets ? redactSecretContent(item.content) : item.content;
      if (body.length > maxCharsPerFile) {
        body = `${body.slice(0, maxCharsPerFile)}\n// ... [truncated after ${maxCharsPerFile.toLocaleString()} chars]`;
      }
      const trimmedBody = body.trimEnd();
      const fence = makeSafeFence(trimmedBody, lang);
      lines.push(`### \`${item.path}\``);
      lines.push(fence.open);
      lines.push(trimmedBody);
      lines.push(fence.close);
      lines.push('');
    }
  }

  const text = lines.join('\n');
  const charCount = text.length;
  const estimatedTokens = Math.ceil(charCount / 4);

  return {
    text,
    charCount,
    estimatedTokens,
    includedFiles,
    secretWarnings,
  };
}
