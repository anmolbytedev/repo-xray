import { z } from 'zod';
import type { AnalysisReport } from '../analyzer';

const HISTORY_KEY = 'repo-xray:recent-analyses:v1';
const MAX_HISTORY_ITEMS = 8;

const HistoryEntrySchema = z.object({
  fullName: z.string().min(1),
  branch: z.string().min(1),
  analyzedAt: z.string().min(1),
  isSample: z.boolean(),
  files: z.number().int().nonnegative(),
  edges: z.number().int().nonnegative(),
  cycles: z.number().int().nonnegative(),
  deadCandidates: z.number().int().nonnegative(),
  maxRisk: z.number().min(0).max(100),
});

export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

const HistoryListSchema = z.array(HistoryEntrySchema);

export function loadHistory(): HistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsedJson: unknown = JSON.parse(raw);
    const result = HistoryListSchema.safeParse(parsedJson);
    return result.success ? result.data.slice(0, MAX_HISTORY_ITEMS) : [];
  } catch {
    return [];
  }
}

export function saveHistoryEntry(report: AnalysisReport): HistoryEntry[] {
  const entry: HistoryEntry = {
    fullName: report.repo.fullName,
    branch: report.repo.analyzedBranch,
    analyzedAt: report.analyzedAt,
    isSample: report.repo.isSample,
    files: report.summary.analyzedFiles,
    edges: report.summary.totalEdges,
    cycles: report.summary.cycleCount,
    deadCandidates: report.summary.deadCodeCandidateCount,
    maxRisk: report.summary.maxRiskScore,
  };

  const existing = loadHistory().filter(
    (item) => !(item.fullName.toLowerCase() === entry.fullName.toLowerCase() && item.branch === entry.branch)
  );
  const next = [entry, ...existing].slice(0, MAX_HISTORY_ITEMS);

  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode restrictions safely
  }
  return next;
}

export function clearHistory(): void {
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    // Ignore safely
  }
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFilename(fullName: string, ext: 'json' | 'md'): string {
  const slug = fullName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'report';
  return `repo-xray-${slug}.${ext}`;
}
