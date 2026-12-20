import { unzipSync } from 'fflate';
import { shouldSkipPath } from './fetch';
import { detectLanguage } from './parse';
import { buildAnalysisReport } from './report';
import { auxiliaryAuditPriority, isAuxiliaryAuditFile } from './sourceStore';
import {
  AnalyzerError,
  MAX_ANALYZED_FILES,
  MAX_FILE_SIZE_BYTES,
  type AnalysisReport,
  type RepoInfo,
  type SkippedFileNote,
  type SourceFile,
  type SupportedLanguage,
} from './types';

export const MAX_ZIP_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_SCANNED_LOCAL_ENTRIES = 5_000;

export interface LocalFileEntry {
  path: string;
  sizeBytes: number;
  readText: () => Promise<string>;
}

const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'vendor',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  'target',
  'third_party',
  'bower_components',
  'storybook-static',
  'playwright-report',
  'test-results',
]);

function filePriorityScore(path: string): number {
  const lower = path.toLowerCase();
  const depth = path.split('/').length - 1;
  let score = 0;

  if (
    lower.startsWith('src/') ||
    lower.startsWith('app/') ||
    lower.startsWith('lib/') ||
    lower.startsWith('cmd/') ||
    lower.startsWith('internal/') ||
    lower.startsWith('pkg/')
  ) {
    score += 40;
  } else if (
    lower.startsWith('packages/') ||
    lower.startsWith('crates/') ||
    lower.startsWith('services/')
  ) {
    score += 25;
  }

  if (/(?:^|\/)(?:main|index|app|server|cli|__main__|manage|lib|application)\.[a-z]+$/.test(lower)) {
    score += 35;
  }

  if (
    /(?:^|\/)(?:__tests__|tests?|spec|examples?|docs?|scripts?)\//.test(lower) ||
    /\.(?:test|spec)\.[a-z]+$/.test(lower) ||
    /_test\.(?:py|go|rs)$/.test(lower) ||
    /(?:Test|Tests|IT)\.java$/.test(path)
  ) {
    score -= 30;
  }

  if (/\.d\.[cm]?ts$/.test(lower)) {
    score -= 20;
  }

  score -= depth * 2;
  return score;
}

/**
 * Normalizes and validates local/archive relative paths against zip-slip traversal.
 */
export function sanitizeRelativePath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter((p) => p.length > 0 && p !== '.');
  if (parts.length === 0) return null;
  if (parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

/**
 * If every entry in a folder/zip shares a single top-level directory (like GitHub `repo-main.zip`),
 * strip that single wrapper folder so imports and root `package.json` resolve from repo root.
 */
function stripSharedRootDirectory<T extends { path: string }>(entries: T[]): {
  rootFolder: string | null;
  entries: T[];
} {
  if (entries.length === 0) return { rootFolder: null, entries };
  const firstSlashPaths = entries.filter((e) => e.path.includes('/'));
  if (firstSlashPaths.length !== entries.length) {
    return { rootFolder: null, entries };
  }
  const firstSeg = entries[0]!.path.split('/')[0]!;
  const allShare = entries.every((e) => e.path.startsWith(`${firstSeg}/`));
  if (!allShare) {
    return { rootFolder: null, entries };
  }
  return {
    rootFolder: firstSeg,
    entries: entries.map((e) => ({
      ...e,
      path: e.path.slice(firstSeg.length + 1),
    })),
  };
}

export async function analyzeLocalEntries(
  rawEntries: LocalFileEntry[],
  projectLabel: string,
  sourceKind: 'local-folder' | 'local-zip',
  preSkipped: SkippedFileNote[] = []
): Promise<AnalysisReport> {
  const sanitized: LocalFileEntry[] = [];
  for (const entry of rawEntries) {
    const clean = sanitizeRelativePath(entry.path);
    if (!clean) continue;
    sanitized.push({ ...entry, path: clean });
  }

  const { rootFolder, entries } = stripSharedRootDirectory(sanitized);
  const displayName = (rootFolder || projectLabel || 'local-project')
    .replace(/\.zip$/i, '')
    .trim() || 'local-project';

  const normalizedPreSkipped: SkippedFileNote[] = preSkipped.map((item) => {
    const clean = sanitizeRelativePath(item.path) ?? item.path;
    const stripped =
      rootFolder && clean.startsWith(`${rootFolder}/`) ? clean.slice(rootFolder.length + 1) : clean;
    return { path: stripped, reason: item.reason };
  });

  if (entries.length === 0 && normalizedPreSkipped.length === 0) {
    throw new AnalyzerError(
      'EMPTY_REPO',
      `Selected ${sourceKind === 'local-zip' ? 'zip archive' : 'folder'} "${displayName}" contains no readable files.`
    );
  }

  const skipped: SkippedFileNote[] = [...normalizedPreSkipped];
  const candidates: Array<{ entry: LocalFileEntry; language: SupportedLanguage }> = [];
  const rawAuxiliaryEntries: LocalFileEntry[] = [];
  let packageJsonEntry: LocalFileEntry | null = null;

  for (const entry of entries) {
    if (entry.path === 'package.json') {
      if (entry.sizeBytes <= MAX_FILE_SIZE_BYTES) {
        packageJsonEntry = entry;
        skipped.push({ path: entry.path, reason: 'Used for dependency audit only' });
      } else {
        skipped.push({
          path: entry.path,
          reason: `Skipped (> 200 KB: ${Math.round(entry.sizeBytes / 1024)} KB)`,
        });
      }
      continue;
    }

    const skipReason = shouldSkipPath(entry.path);
    if (skipReason) {
      skipped.push({ path: entry.path, reason: skipReason });
      continue;
    }

    const language = detectLanguage(entry.path);
    if (!language) {
      if (isAuxiliaryAuditFile(entry.path)) {
        if (entry.sizeBytes <= MAX_FILE_SIZE_BYTES) {
          rawAuxiliaryEntries.push(entry);
        } else {
          skipped.push({
            path: entry.path,
            reason: `Skipped (> 200 KB: ${Math.round(entry.sizeBytes / 1024)} KB)`,
          });
        }
        continue;
      }
      skipped.push({ path: entry.path, reason: 'Unsupported file extension' });
      continue;
    }

    if (entry.sizeBytes > MAX_FILE_SIZE_BYTES) {
      skipped.push({
        path: entry.path,
        reason: `Skipped (> 200 KB: ${Math.round(entry.sizeBytes / 1024)} KB)`,
      });
      continue;
    }

    candidates.push({ entry, language });
  }

  rawAuxiliaryEntries.sort(
    (a, b) =>
      auxiliaryAuditPriority(a.path) - auxiliaryAuditPriority(b.path) ||
      a.path.split('/').length - b.path.split('/').length ||
      a.path.localeCompare(b.path)
  );
  const auxiliaryEntries = rawAuxiliaryEntries.slice(0, 40);
  for (const aux of auxiliaryEntries) {
    skipped.push({ path: aux.path, reason: 'Used for dependency audit only' });
  }
  for (const overflowAux of rawAuxiliaryEntries.slice(40)) {
    skipped.push({ path: overflowAux.path, reason: 'Auxiliary audit file cap reached' });
  }

  if (candidates.length === 0) {
    throw new AnalyzerError(
      'NO_SUPPORTED_FILES',
      `No supported source files (.ts, .tsx, .js, .jsx, .mjs, .py, .go, .java, .rs) under 200 KB were found in "${displayName}".`
    );
  }

  candidates.sort(
    (a, b) =>
      filePriorityScore(b.entry.path) - filePriorityScore(a.entry.path) ||
      a.entry.path.localeCompare(b.entry.path)
  );

  const notices: string[] = [
    sourceKind === 'local-zip'
      ? 'Local zip archive analyzed 100% in your browser — private code never leaves your machine.'
      : 'Local folder analyzed 100% in your browser — private code never leaves your machine.',
  ];
  let isPartial = false;
  let selected = candidates;

  if (candidates.length > MAX_ANALYZED_FILES) {
    isPartial = true;
    selected = candidates.slice(0, MAX_ANALYZED_FILES);
    for (const item of candidates.slice(MAX_ANALYZED_FILES)) {
      skipped.push({
        path: item.entry.path,
        reason: `Exceeded ${MAX_ANALYZED_FILES}-file analysis cap`,
      });
    }
    notices.push(
      `Project has ${candidates.length} supported source files; analyzed the ${MAX_ANALYZED_FILES} highest-priority files.`
    );
  }

  const sourceFiles: SourceFile[] = [];
  for (const item of selected) {
    try {
      const content = await item.entry.readText();
      if (content.length > MAX_FILE_SIZE_BYTES * 2) {
        skipped.push({ path: item.entry.path, reason: 'Decoded content exceeded size limit' });
        continue;
      }
      sourceFiles.push({
        path: item.entry.path,
        content,
        sizeBytes: item.entry.sizeBytes,
        language: item.language,
      });
    } catch {
      skipped.push({ path: item.entry.path, reason: 'Failed to read local file' });
    }
  }

  if (sourceFiles.length === 0) {
    throw new AnalyzerError(
      'NO_SUPPORTED_FILES',
      `Could not read any supported source files from "${displayName}".`
    );
  }

  let packageJson: string | null = null;
  if (packageJsonEntry) {
    try {
      packageJson = await packageJsonEntry.readText();
    } catch {
      packageJson = null;
    }
  }

  const auxiliaryFiles = new Map<string, string>();
  for (const aux of auxiliaryEntries) {
    try {
      const txt = await aux.readText();
      if (txt.length <= MAX_FILE_SIZE_BYTES * 2) {
        auxiliaryFiles.set(aux.path, txt);
      }
    } catch {
      // Optional auxiliary audit file
    }
  }

  const repoInfo: RepoInfo = {
    owner: 'local',
    name: displayName,
    fullName: `local/${displayName}`,
    description: 'Local workspace snapshot analyzed client-side without uploading files.',
    defaultBranch: 'local',
    analyzedBranch: 'local',
    url: '',
    isSample: false,
    sourceKind,
    stars: null,
    language: null,
    sizeKb: Math.round(sourceFiles.reduce((sum, f) => sum + f.sizeBytes, 0) / 1024),
    updatedAt: null,
  };

  return buildAnalysisReport({
    repo: repoInfo,
    files: sourceFiles,
    totalTreeFiles: entries.length + normalizedPreSkipped.length,
    skipped,
    notices,
    isPartial,
    packageJson,
    auxiliaryFiles,
  });
}

export async function analyzeZipArrayBuffer(
  buffer: ArrayBuffer,
  archiveName: string
): Promise<AnalysisReport> {
  if (buffer.byteLength > MAX_ZIP_ARCHIVE_BYTES) {
    throw new AnalyzerError(
      'INVALID_URL',
      `Zip archive "${archiveName}" exceeds the 50 MB local analysis limit.`
    );
  }

  let totalUncompressed = 0;
  let entryCount = 0;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const preSkipped: SkippedFileNote[] = [];

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(new Uint8Array(buffer), {
      filter(file) {
        if (file.name.endsWith('/')) return false;
        entryCount += 1;
        if (entryCount > MAX_SCANNED_LOCAL_ENTRIES) {
          throw new Error('ZIP_ENTRY_LIMIT');
        }
        const clean = sanitizeRelativePath(file.name);
        if (!clean) return false;
        if (clean.split('/').slice(0, -1).some((seg) => IGNORED_DIRECTORY_NAMES.has(seg.toLowerCase()))) {
          return false;
        }
        const lower = clean.toLowerCase();
        const isPkgJson = lower === 'package.json' || lower.endsWith('/package.json');
        const isAux = isAuxiliaryAuditFile(clean) && shouldSkipPath(clean) === null;
        const isCode = detectLanguage(clean) !== null && shouldSkipPath(clean) === null;
        if (!isPkgJson && !isAux && !isCode) {
          return false;
        }
        if (file.originalSize > MAX_FILE_SIZE_BYTES) {
          preSkipped.push({
            path: clean,
            reason: `Skipped (> 200 KB: ${Math.round(file.originalSize / 1024)} KB)`,
          });
          return false;
        }
        totalUncompressed += file.originalSize;
        if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
          throw new Error('ZIP_BOMB_LIMIT');
        }
        return true;
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'ZIP_BOMB_LIMIT' || msg === 'ZIP_ENTRY_LIMIT') {
      throw new AnalyzerError(
        'INVALID_URL',
        'Zip archive exceeded safety limits (max 5,000 entries or 50 MB uncompressed code).'
      );
    }
    throw new AnalyzerError(
      'INVALID_URL',
      `Could not extract "${archiveName}". Make sure it is a valid .zip archive.`
    );
  }

  const entries: LocalFileEntry[] = Object.entries(unzipped).map(([path, bytes]) => ({
    path,
    sizeBytes: bytes.byteLength,
    readText: async () => decoder.decode(bytes),
  }));

  return analyzeLocalEntries(entries, archiveName, 'local-zip', preSkipped);
}

export async function collectEntriesFromFileList(fileList: FileList): Promise<{
  entries: LocalFileEntry[];
  rootName: string;
}> {
  const files = Array.from(fileList).slice(0, MAX_SCANNED_LOCAL_ENTRIES);
  const firstRel = (files[0] as File & { webkitRelativePath?: string })?.webkitRelativePath ?? '';
  const rootName = firstRel.includes('/') ? (firstRel.split('/')[0] ?? 'local-folder') : 'local-folder';

  const entries: LocalFileEntry[] = files.map((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    return {
      path: rel,
      sizeBytes: file.size,
      readText: () => file.text(),
    };
  });

  return { entries, rootName };
}

export interface FileSystemDirectoryHandleLike {
  kind: 'directory';
  name: string;
  values: () => AsyncIterable<FileSystemDirectoryHandleLike | FileSystemFileHandleLike>;
}

export interface FileSystemFileHandleLike {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
}

export async function collectEntriesFromDirectoryHandle(
  rootHandle: FileSystemDirectoryHandleLike
): Promise<LocalFileEntry[]> {
  const entries: LocalFileEntry[] = [];

  async function walk(dir: FileSystemDirectoryHandleLike, prefix: string): Promise<void> {
    if (entries.length >= MAX_SCANNED_LOCAL_ENTRIES) return;
    for await (const child of dir.values()) {
      if (entries.length >= MAX_SCANNED_LOCAL_ENTRIES) break;
      if (child.kind === 'directory') {
        if (IGNORED_DIRECTORY_NAMES.has(child.name.toLowerCase())) {
          continue;
        }
        await walk(child, prefix ? `${prefix}/${child.name}` : child.name);
      } else {
        const relPath = prefix ? `${prefix}/${child.name}` : child.name;
        const file = await child.getFile();
        entries.push({
          path: relPath,
          sizeBytes: file.size,
          readText: () => file.text(),
        });
      }
    }
  }

  await walk(rootHandle, '');
  return entries;
}

interface WebkitEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: WebkitEntryLike[]) => void, err?: (e: unknown) => void) => void;
  };
}

export async function collectEntriesFromWebkitEntry(
  rootEntry: WebkitEntryLike
): Promise<LocalFileEntry[]> {
  const entries: LocalFileEntry[] = [];

  const readFileEntry = (entry: WebkitEntryLike): Promise<File> =>
    new Promise((resolve, reject) => {
      entry.file?.(resolve, reject);
    });

  const readAllDirEntries = async (entry: WebkitEntryLike): Promise<WebkitEntryLike[]> => {
    const reader = entry.createReader?.();
    if (!reader) return [];
    const all: WebkitEntryLike[] = [];
    while (true) {
      const batch = await new Promise<WebkitEntryLike[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (batch.length === 0) break;
      all.push(...batch);
    }
    return all;
  };

  async function walk(entry: WebkitEntryLike, prefix: string): Promise<void> {
    if (entries.length >= MAX_SCANNED_LOCAL_ENTRIES) return;
    if (entry.isDirectory) {
      if (prefix && IGNORED_DIRECTORY_NAMES.has(entry.name.toLowerCase())) {
        return;
      }
      const children = await readAllDirEntries(entry);
      for (const child of children) {
        const nextPrefix = prefix ? `${prefix}/${child.name}` : child.name;
        await walk(child, nextPrefix);
      }
    } else if (entry.isFile) {
      const rel = prefix || entry.name;
      const file = await readFileEntry(entry);
      entries.push({
        path: rel,
        sizeBytes: file.size,
        readText: () => file.text(),
      });
    }
  }

  await walk(rootEntry, '');
  return entries;
}
