import { useEffect, useState } from 'react';
import type { RiskLevel } from '../analyzer/types';

export type ThemeMode = 'dark' | 'light';

const THEME_STORAGE_KEY = 'repo-xray:theme';

export function loadStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  try {
    const val = window.localStorage.getItem(THEME_STORAGE_KEY);
    return val === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'light' ? '#F6F8FA' : '#0A0C10');
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota errors
  }
}

export interface CanvasPalette {
  bg: string;
  grid: string;
  edge: string;
  edgeActive: string;
  nodeFill: string;
  nodeSelected: string;
  labelBg: string;
  labelText: string;
  accent: string;
  text: string;
  muted: string;
  riskHigh: string;
  riskMed: string;
  riskLow: string;
}

function readVar(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const val = styles.getPropertyValue(name).trim();
  return val || fallback;
}

export function readCanvasPalette(): CanvasPalette {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      bg: '#0A0C10',
      grid: '#19202C',
      edge: '#2A3343',
      edgeActive: '#E6EAF2',
      nodeFill: '#10131A',
      nodeSelected: '#13222B',
      labelBg: 'rgba(10, 12, 16, 0.90)',
      labelText: '#D6DEEB',
      accent: '#22D3EE',
      text: '#E6EAF2',
      muted: '#8B94A7',
      riskHigh: '#F87171',
      riskMed: '#FBBF24',
      riskLow: '#34D399',
    };
  }
  const styles = getComputedStyle(document.documentElement);
  return {
    bg: readVar(styles, '--canvas-bg', '#0A0C10'),
    grid: readVar(styles, '--canvas-grid', '#19202C'),
    edge: readVar(styles, '--canvas-edge', '#2A3343'),
    edgeActive: readVar(styles, '--canvas-edge-active', '#E6EAF2'),
    nodeFill: readVar(styles, '--canvas-node-fill', '#10131A'),
    nodeSelected: readVar(styles, '--canvas-node-selected', '#13222B'),
    labelBg: readVar(styles, '--canvas-label-bg', 'rgba(10, 12, 16, 0.90)'),
    labelText: readVar(styles, '--canvas-label-text', '#D6DEEB'),
    accent: readVar(styles, '--accent', '#22D3EE'),
    text: readVar(styles, '--text', '#E6EAF2'),
    muted: readVar(styles, '--muted', '#8B94A7'),
    riskHigh: readVar(styles, '--risk-high', '#F87171'),
    riskMed: readVar(styles, '--risk-med', '#FBBF24'),
    riskLow: readVar(styles, '--risk-low', '#34D399'),
  };
}

export function riskFromPalette(level: RiskLevel, palette: CanvasPalette): string {
  switch (level) {
    case 'high':
      return palette.riskHigh;
    case 'medium':
      return palette.riskMed;
    case 'low':
      return palette.riskLow;
  }
}

export function useCanvasPalette(): CanvasPalette {
  const [palette, setPalette] = useState<CanvasPalette>(() => readCanvasPalette());

  useEffect(() => {
    setPalette(readCanvasPalette());
    const observer = new MutationObserver(() => {
      setPalette(readCanvasPalette());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return palette;
}
