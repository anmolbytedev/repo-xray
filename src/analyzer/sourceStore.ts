import type { AnalysisReport, SourceFile } from './types';

const reportSourceStore = new WeakMap<AnalysisReport, Map<string, string>>();
const reportPackageJsonStore = new WeakMap<AnalysisReport, string>();
const reportAuxiliaryFilesStore = new WeakMap<AnalysisReport, Map<string, string>>();

const AUXILIARY_AUDIT_FILE_RE =
  /(?:^|\/)(?:go\.mod|cargo\.toml|(?:vite|vitest|tailwind|postcss|eslint)\.config\.[cm]?[jt]s|\.eslintrc(?:\.[cm]?[jt]s|\.json|\.ya?ml)?)$|\.(?:css|scss|sass|less)$/i;

export function isAuxiliaryAuditFile(filePath: string): boolean {
  return AUXILIARY_AUDIT_FILE_RE.test(filePath.replace(/\\/g, '/'));
}

export function auxiliaryAuditPriority(filePath: string): number {
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  if (/(?:^|\/)(?:go\.mod|cargo\.toml)$/.test(norm)) return 0;
  if (/\.(?:css|scss|sass|less)$/.test(norm)) return 2;
  return 1;
}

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

export function registerReportAuxiliaryFiles(
  report: AnalysisReport,
  auxFiles?: Map<string, string> | null
): void {
  if (auxFiles && auxFiles.size > 0) {
    reportAuxiliaryFilesStore.set(report, auxFiles);
  }
}

export function getReportAuxiliaryFiles(report: AnalysisReport): Map<string, string> {
  return reportAuxiliaryFilesStore.get(report) ?? new Map<string, string>();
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
  const aux = reportAuxiliaryFilesStore.get(source);
  if (aux) {
    reportAuxiliaryFilesStore.set(target, aux);
  }
  const pkgJson = reportPackageJsonStore.get(source);
  if (pkgJson) {
    reportPackageJsonStore.set(target, pkgJson);
  }
}
