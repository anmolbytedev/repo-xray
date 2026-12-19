import type { AnalysisReport, SourceFile } from './types';

const reportSourceStore = new WeakMap<AnalysisReport, Map<string, string>>();
const reportPackageJsonStore = new WeakMap<AnalysisReport, string>();

export function registerReportSources(report: AnalysisReport, files: SourceFile[]): void {
  const map = new Map<string, string>();
  for (const file of files) {
    map.set(file.path, file.content);
  }
  reportSourceStore.set(report, map);
}

export function getReportSourceMap(report: AnalysisReport): Map<string, string> {
  return reportSourceStore.get(report) ?? new Map<string, string>();
}

export function registerReportPackageJson(report: AnalysisReport, rawPackageJson: string | null): void {
  if (rawPackageJson && rawPackageJson.trim().length > 0) {
    reportPackageJsonStore.set(report, rawPackageJson);
  }
}

export function getReportPackageJson(report: AnalysisReport): string | null {
  return reportPackageJsonStore.get(report) ?? null;
}

export function copyReportStores(source: AnalysisReport, target: AnalysisReport): void {
  const sources = reportSourceStore.get(source);
  if (sources) {
    reportSourceStore.set(target, sources);
  }
  const pkgJson = reportPackageJsonStore.get(source);
  if (pkgJson) {
    reportPackageJsonStore.set(target, pkgJson);
  }
}
