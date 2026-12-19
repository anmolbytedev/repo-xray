import type { RiskLevel } from '../analyzer';

export function formatRelativeTime(isoDate: string): string {
  const date = new Date(isoDate);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (!Number.isFinite(diffSec) || diffSec < 0) return 'just now';
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return date.toLocaleDateString();
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function shortFileName(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}

export function dirPrefix(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx + 1);
}

export function riskColorHex(level: RiskLevel): string {
  switch (level) {
    case 'high':
      return '#F87171';
    case 'medium':
      return '#FBBF24';
    case 'low':
      return '#34D399';
  }
}

export function riskTextClass(level: RiskLevel): string {
  switch (level) {
    case 'high':
      return 'text-[var(--risk-high)]';
    case 'medium':
      return 'text-[var(--risk-med)]';
    case 'low':
      return 'text-[var(--risk-low)]';
  }
}

export function riskLabel(level: RiskLevel): string {
  switch (level) {
    case 'high':
      return 'High';
    case 'medium':
      return 'Med';
    case 'low':
      return 'Low';
  }
}
