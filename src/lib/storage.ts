import type { RepoChurnData } from '../analyzer/churn';
import type { AnalysisReport } from '../analyzer/types';

const HISTORY_KEY = 'repo-xray:recent-analyses:v1';
const CHURN_KEY_PREFIX = 'repo-xray:churn:v1:';
const CHURN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HISTORY_ITEMS = 8;

export interface HistoryEntry {
  fullName: string;
  branch: string;
  analyzedAt: string;
  isSample: boolean;
  files: number;
  edges: number;
  cycles: number;
  deadCandidates: number;
  maxRisk: number;
}

function isNonNegativeInt(val: unknown): val is number {
  return typeof val === 'number' && Number.isInteger(val) && val >= 0;
}

function isValidHistoryEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.fullName === 'string' &&
    v.fullName.length > 0 &&
    typeof v.branch === 'string' &&
    v.branch.length > 0 &&
    typeof v.analyzedAt === 'string' &&
    v.analyzedAt.length > 0 &&
    typeof v.isSample === 'boolean' &&
    isNonNegativeInt(v.files) &&
    isNonNegativeInt(v.edges) &&
    isNonNegativeInt(v.cycles) &&
    isNonNegativeInt(v.deadCandidates) &&
    typeof v.maxRisk === 'number' &&
    Number.isFinite(v.maxRisk) &&
    v.maxRisk >= 0 &&
    v.maxRisk <= 100
  );
}

export function loadHistory(): HistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsedJson: unknown = JSON.parse(raw);
    if (!Array.isArray(parsedJson)) return [];
    return parsedJson.filter(isValidHistoryEntry).slice(0, MAX_HISTORY_ITEMS);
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
    (item) =>
      !(
        item.fullName.toLowerCase() === entry.fullName.toLowerCase() &&
        item.branch === entry.branch
      )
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

export function safeFilename(
  fullName: string,
  ext: 'json' | 'md' | 'svg' | 'mmd' | 'png' | 'txt'
): string {
  const slug = fullName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'report';
  return `repo-xray-${slug}.${ext}`;
}

function churnStorageKey(fullName: string, branch: string): string {
  return `${CHURN_KEY_PREFIX}${fullName.toLowerCase()}@${branch}`;
}

export function loadCachedChurn(fullName: string, branch: string): RepoChurnData | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(churnStorageKey(fullName, branch));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RepoChurnData;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.fetchedAt !== 'string' ||
      typeof parsed.commitsSampled !== 'number' ||
      !parsed.files ||
      typeof parsed.files !== 'object'
    ) {
      return null;
    }
    const age = Date.now() - new Date(parsed.fetchedAt).getTime();
    if (!Number.isFinite(age) || age < 0 || age > CHURN_CACHE_TTL_MS) {
      window.localStorage.removeItem(churnStorageKey(fullName, branch));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedChurn(data: RepoChurnData): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      churnStorageKey(data.repoFullName, data.branch),
      JSON.stringify(data)
    );
  } catch {
    // Ignore storage quota or private-mode restrictions safely
  }
}

