import type {
  CycleGroup,
  DeadCodeCandidate,
  DependencyEdge,
  DependencyGraph,
  FileMetrics,
  FileRole,
  OnboardingStep,
  ParsedImport,
  SourceFile,
  SupportedLanguage,
} from './types';
import { parseSourceFile, type RawParseResult } from './parse';

const JS_TS_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const JS_TS_INDEX_FILES = JS_TS_EXTS.map((ext) => `/index${ext}`);

function normalizePosixPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function dirname(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

function basename(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}

function stem(path: string): string {
  const base = basename(path);
  const idx = base.lastIndexOf('.');
  return idx === -1 ? base : base.slice(0, idx);
}

function joinPosix(dir: string, rel: string): string {
  if (!dir) return normalizePosixPath(rel);
  if (!rel) return normalizePosixPath(dir);
  return normalizePosixPath(`${dir}/${rel}`);
}

const NODE_BUILTINS = new Set([
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console',
  'constants', 'crypto', 'dgram', 'diagnostics_channel', 'dns', 'domain',
  'events', 'fs', 'http', 'http2', 'https', 'inspector', 'module', 'net',
  'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring',
  'readline', 'repl', 'sqlite', 'stream', 'string_decoder', 'sys', 'test',
  'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm',
  'wasi', 'worker_threads', 'zlib',
]);

const PYTHON_STDLIB = new Set([
  'abc', 'argparse', 'array', 'ast', 'asyncio', 'base64', 'bisect', 'builtins',
  'collections', 'concurrent', 'configparser', 'contextlib', 'copy', 'csv',
  'ctypes', 'dataclasses', 'datetime', 'decimal', 'difflib', 'email', 'enum',
  'errno', 'fcntl', 'fileinput', 'fnmatch', 'fractions', 'functools', 'gc',
  'getopt', 'getpass', 'glob', 'gzip', 'hashlib', 'heapq', 'hmac', 'html',
  'http', 'importlib', 'inspect', 'io', 'ipaddress', 'itertools', 'json',
  'keyword', 'linecache', 'locale', 'logging', 'lzma', 'math', 'mimetypes',
  'multiprocessing', 'numbers', 'operator', 'os', 'pathlib', 'pickle',
  'platform', 'pprint', 'queue', 'random', 're', 'secrets', 'select',
  'selectors', 'shlex', 'shutil', 'signal', 'site', 'socket', 'sqlite3',
  'ssl', 'stat', 'statistics', 'string', 'struct', 'subprocess', 'sys',
  'sysconfig', 'tempfile', 'textwrap', 'threading', 'time', 'timeit',
  'tkinter', 'token', 'tokenize', 'traceback', 'types', 'typing', 'unicodedata',
  'unittest', 'urllib', 'uuid', 'venv', 'warnings', 'wave', 'weakref',
  'webbrowser', 'xml', 'zipfile', 'zlib', 'zoneinfo',
]);

const RUST_STDLIB = new Set(['std', 'core', 'alloc', 'proc_macro', 'test']);

export interface GoModuleInfo {
  dir: string;
  modulePath: string;
}

export interface CargoManifestInfo {
  dir: string;
  packageName: string | null;
  packageNameNorm: string | null;
  /** Map from normalized underscore crate name -> original Cargo.toml name */
  declaredCrates: Map<string, string>;
}

export interface JavaClassIndex {
  classToPaths: Map<string, string[]>;
  pkgToPaths: Map<string, string[]>;
}

export interface BuildGraphOptions {
  auxiliaryFiles?: Map<string, string>;
}

export function parseGoModules(auxiliaryFiles?: Map<string, string>): GoModuleInfo[] {
  if (!auxiliaryFiles || auxiliaryFiles.size === 0) return [];
  const modules: GoModuleInfo[] = [];

  for (const [filePath, raw] of auxiliaryFiles.entries()) {
    const cleanPath = normalizePosixPath(filePath);
    if (basename(cleanPath).toLowerCase() !== 'go.mod') continue;
    const stripped = raw.replace(/\/\/[^\n]*/g, '');
    const m = stripped.match(/^[ \t]*module[ \t]+(?:"([^"\n]+)"|`([^`\n]+)`|([^\s]+))/m);
    const modPath = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
    if (!modPath) continue;
    modules.push({
      dir: dirname(cleanPath),
      modulePath: modPath.replace(/\/+$/, ''),
    });
  }

  return modules.sort((a, b) => b.dir.length - a.dir.length || a.dir.localeCompare(b.dir));
}

export function parseCargoManifests(auxiliaryFiles?: Map<string, string>): CargoManifestInfo[] {
  if (!auxiliaryFiles || auxiliaryFiles.size === 0) return [];
  const manifests: CargoManifestInfo[] = [];

  for (const [filePath, raw] of auxiliaryFiles.entries()) {
    const cleanPath = normalizePosixPath(filePath);
    if (basename(cleanPath).toLowerCase() !== 'cargo.toml') continue;

    let section = '';
    let packageName: string | null = null;
    const declaredCrates = new Map<string, string>();
    const depSectionRe =
      /^(?:workspace\.)?(?:dev-dependencies|build-dependencies|dependencies)$|^target\.[^.]+\.(?:dev-dependencies|build-dependencies|dependencies)$/i;
    const depSubtableRe =
      /^(?:workspace\.)?(?:dev-dependencies|build-dependencies|dependencies)\.([A-Za-z0-9_-]+)$/i;

    const lines = raw.split(/\r?\n/);
    for (const rawLine of lines) {
      // Strip `#` comments conservatively when outside double/single quotes
      let line = '';
      let inQuote: '"' | "'" | null = null;
      for (let i = 0; i < rawLine.length; i += 1) {
        const ch = rawLine[i]!;
        if ((ch === '"' || ch === "'") && rawLine[i - 1] !== '\\') {
          inQuote = inQuote === ch ? null : inQuote === null ? ch : inQuote;
        } else if (ch === '#' && inQuote === null) {
          break;
        }
        line += ch;
      }
      const trimmed = line.trim();
      if (!trimmed) continue;

      const secMatch = trimmed.match(/^\[([^\]]+)\]$/);
      if (secMatch) {
        section = (secMatch[1] ?? '').trim();
        const subMatch = section.match(depSubtableRe);
        if (subMatch?.[1]) {
          const crateRaw = subMatch[1].trim();
          declaredCrates.set(crateRaw.replace(/-/g, '_'), crateRaw);
        }
        continue;
      }

      if (section.toLowerCase() === 'package' && packageName === null) {
        const nameMatch = trimmed.match(/^name\s*=\s*["']([^"']+)["']/);
        if (nameMatch?.[1]) {
          packageName = nameMatch[1].trim();
        }
        continue;
      }

      if (depSectionRe.test(section)) {
        const kvMatch = trimmed.match(/^["']?([A-Za-z0-9_-]+)["']?\s*=/);
        if (kvMatch?.[1]) {
          const crateRaw = kvMatch[1].trim();
          declaredCrates.set(crateRaw.replace(/-/g, '_'), crateRaw);
        }
      }
    }

    manifests.push({
      dir: dirname(cleanPath),
      packageName,
      packageNameNorm: packageName ? packageName.replace(/-/g, '_') : null,
      declaredCrates,
    });
  }

  return manifests.sort((a, b) => b.dir.length - a.dir.length || a.dir.localeCompare(b.dir));
}

const JAVA_SOURCE_ROOT_RE = /^(?:.*\/)?(?:app\/)?src\/(?:main|test)\/java\/|^(?:.*\/)?src\/java\/|^(?:.*\/)?src\//i;

function buildJavaIndex(
  filePaths: Iterable<string>,
  parsedMap?: Map<string, RawParseResult>
): JavaClassIndex {
  const classToPaths = new Map<string, string[]>();
  const pkgToPaths = new Map<string, string[]>();

  const addClass = (key: string, filePath: string) => {
    if (!key) return;
    const list = classToPaths.get(key);
    if (list) {
      if (!list.includes(filePath)) list.push(filePath);
    } else {
      classToPaths.set(key, [filePath]);
    }
  };

  const addPkg = (pkg: string, filePath: string) => {
    if (!pkg || isTestFile(filePath)) return;
    const list = pkgToPaths.get(pkg);
    if (list) {
      if (!list.includes(filePath)) list.push(filePath);
    } else {
      pkgToPaths.set(pkg, [filePath]);
    }
  };

  for (const filePath of filePaths) {
    if (!filePath.toLowerCase().endsWith('.java')) continue;
    const norm = normalizePosixPath(filePath);
    const stripped = norm.replace(JAVA_SOURCE_ROOT_RE, '').replace(/\.java$/i, '');
    const dotFromPath = stripped.replace(/\//g, '.');
    if (dotFromPath) {
      addClass(dotFromPath, norm);
      const lastDot = dotFromPath.lastIndexOf('.');
      if (lastDot > 0) {
        addPkg(dotFromPath.slice(0, lastDot), norm);
      }
    }

    const parsedPkg = parsedMap?.get(filePath)?.packageName;
    if (parsedPkg) {
      const qualified = `${parsedPkg}.${stem(norm)}`;
      addClass(qualified, norm);
      addPkg(parsedPkg, norm);
    }
  }

  return { classToPaths, pkgToPaths };
}

function classifyGoExternal(specifier: string): { name: string; isBuiltin: boolean } {
  const clean = specifier.trim();
  const parts = clean.split('/').filter(Boolean);
  const first = parts[0] ?? clean;
  // Go stdlib import paths have no dot in the first path segment (plus pseudo-package "C")
  if (!first.includes('.')) {
    return { name: clean, isBuiltin: true };
  }
  if (
    (first === 'github.com' ||
      first === 'gitlab.com' ||
      first === 'bitbucket.org' ||
      (first === 'golang.org' && parts[1] === 'x')) &&
    parts.length >= 3
  ) {
    return { name: parts.slice(0, 3).join('/'), isBuiltin: false };
  }
  if (parts.length >= 2) {
    return { name: parts.slice(0, 2).join('/'), isBuiltin: false };
  }
  return { name: clean, isBuiltin: false };
}

function classifyJavaExternal(specifier: string): { name: string; isBuiltin: boolean } {
  const clean = specifier.replace(/\*$/, '').replace(/\.$/, '').trim();
  const parts = clean.split('.').filter(Boolean);
  const root = parts[0] ?? '';
  if (root === 'java' || root === 'javax' || root === 'sun' || root === 'jdk') {
    const pkg = parts.slice(0, Math.min(2, parts.length)).join('.') || clean;
    return { name: pkg, isBuiltin: true };
  }
  // Drop trailing capitalized class or UPPERCASE static constant segments so package grouping stays crisp
  const pkgParts = [...parts];
  while (pkgParts.length > 1 && /^[A-Z]/.test(pkgParts[pkgParts.length - 1] ?? '')) {
    pkgParts.pop();
  }
  const pkg =
    pkgParts.length >= 3 && /^(?:com|org|net|io|dev|edu|gov|de|uk|fr|nl)$/i.test(pkgParts[0] ?? '')
      ? pkgParts.slice(0, 3).join('.')
      : pkgParts.slice(0, Math.min(2, pkgParts.length)).join('.') || clean;
  return { name: pkg, isBuiltin: false };
}

function classifyRustExternal(
  specifier: string,
  cargoManifests: CargoManifestInfo[]
): { name: string; isBuiltin: boolean } {
  const crateRoot = (specifier.split('::')[0] ?? specifier).replace(/^::/, '').trim();
  if (RUST_STDLIB.has(crateRoot)) {
    return { name: crateRoot, isBuiltin: true };
  }
  for (const manifest of cargoManifests) {
    const original = manifest.declaredCrates.get(crateRoot);
    if (original) {
      return { name: original, isBuiltin: false };
    }
  }
  return { name: crateRoot, isBuiltin: false };
}

function classifyExternalSpecifier(
  specifier: string,
  language: SupportedLanguage,
  cargoManifests: CargoManifestInfo[] = []
): { name: string; isBuiltin: boolean } {
  if (language === 'python') {
    const root = specifier.split('.')[0] ?? specifier;
    return { name: root, isBuiltin: PYTHON_STDLIB.has(root) };
  }
  if (language === 'go') {
    return classifyGoExternal(specifier);
  }
  if (language === 'java') {
    return classifyJavaExternal(specifier);
  }
  if (language === 'rust') {
    return classifyRustExternal(specifier, cargoManifests);
  }

  if (specifier.startsWith('node:')) {
    const sub = specifier.slice(5).split('/')[0] ?? specifier.slice(5);
    return { name: `node:${sub}`, isBuiltin: true };
  }

  const root = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : (specifier.split('/')[0] ?? specifier);

  if (NODE_BUILTINS.has(root)) {
    return { name: `node:${root}`, isBuiltin: true };
  }

  return { name: root, isBuiltin: false };
}

function findNearestGoModule(fromPath: string, goModules: GoModuleInfo[]): GoModuleInfo | null {
  for (const mod of goModules) {
    if (!mod.dir || fromPath.startsWith(`${mod.dir}/`)) {
      return mod;
    }
  }
  return goModules[0] ?? null;
}

function findNearestCargoManifest(
  fromPath: string,
  manifests: CargoManifestInfo[]
): CargoManifestInfo | null {
  for (const manifest of manifests) {
    if (!manifest.dir || fromPath.startsWith(`${manifest.dir}/`)) {
      return manifest;
    }
  }
  return manifests[0] ?? null;
}

function resolveGoImportTargets(
  fromPath: string,
  specifier: string,
  allFiles: Set<string>,
  goModules: GoModuleInfo[]
): { resolved: string[]; isExternal: boolean } {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const targetDir = normalizePosixPath(
      dirname(fromPath) ? `${dirname(fromPath)}/${specifier}` : specifier
    );
    const matches = collectGoDirFiles(fromPath, targetDir, allFiles);
    return { resolved: matches, isExternal: false };
  }

  const preferredMod = findNearestGoModule(fromPath, goModules);
  const candidateMods = preferredMod
    ? [preferredMod, ...goModules.filter((m) => m !== preferredMod)]
    : goModules;

  for (const mod of candidateMods) {
    if (specifier === mod.modulePath || specifier.startsWith(`${mod.modulePath}/`)) {
      const subPkg = specifier === mod.modulePath ? '' : specifier.slice(mod.modulePath.length + 1);
      const targetDir = joinPosix(mod.dir, subPkg);
      const matches = collectGoDirFiles(fromPath, targetDir, allFiles);
      return { resolved: matches, isExternal: false };
    }
  }

  return { resolved: [], isExternal: true };
}

function collectGoDirFiles(
  fromPath: string,
  targetDir: string,
  allFiles: Set<string>
): string[] {
  const pkgName = basename(targetDir);
  const matches: string[] = [];
  for (const candidate of allFiles) {
    if (candidate === fromPath) continue;
    if (!candidate.toLowerCase().endsWith('.go')) continue;
    if (isTestFile(candidate)) continue;
    if (dirname(candidate) === targetDir) {
      matches.push(candidate);
    }
  }
  matches.sort((a, b) => {
    const aPrimary = stem(a) === pkgName || stem(a) === 'main' ? 0 : 1;
    const bPrimary = stem(b) === pkgName || stem(b) === 'main' ? 0 : 1;
    return aPrimary - bPrimary || a.localeCompare(b);
  });
  return matches.slice(0, 12);
}

function resolveJavaImportTargets(
  fromPath: string,
  specifier: string,
  allFiles: Set<string>,
  javaIndex: JavaClassIndex
): { resolved: string[]; isExternal: boolean } {
  const clean = specifier.trim();
  if (/^(?:java|javax|sun|jdk)\./.test(clean)) {
    return { resolved: [], isExternal: true };
  }

  if (clean.endsWith('.*')) {
    const pkg = clean.slice(0, -2);
    const pkgFiles = (javaIndex.pkgToPaths.get(pkg) ?? []).filter((f) => f !== fromPath);
    if (pkgFiles.length > 0) {
      return { resolved: [...pkgFiles].sort().slice(0, 15), isExternal: false };
    }
    return { resolved: [], isExternal: true };
  }

  // Try exact class, then strip trailing static member / inner class segments
  let candidate = clean;
  while (candidate.includes('.')) {
    const found = javaIndex.classToPaths.get(candidate);
    if (found && found.length > 0) {
      return {
        resolved: found.filter((f) => f !== fromPath).slice(0, 5),
        isExternal: false,
      };
    }
    const lastDot = candidate.lastIndexOf('.');
    candidate = candidate.slice(0, lastDot);
  }

  // Fallback path suffix match for default-package or non-standard folders
  const slashed = clean.replace(/\./g, '/');
  for (const file of allFiles) {
    if (file === fromPath || !file.toLowerCase().endsWith('.java')) continue;
    if (file === `${slashed}.java` || file.endsWith(`/${slashed}.java`)) {
      return { resolved: [file], isExternal: false };
    }
  }

  return { resolved: [], isExternal: true };
}

function matchRustModuleFile(baseRelPath: string, allFiles: Set<string>): string | null {
  const clean = normalizePosixPath(baseRelPath);
  if (clean) {
    if (allFiles.has(`${clean}.rs`)) return `${clean}.rs`;
    if (allFiles.has(`${clean}/mod.rs`)) return `${clean}/mod.rs`;
  }
  return null;
}

function getCrateSrcDir(manifestDir: string, allFiles: Set<string>): string {
  const srcPrefix = manifestDir ? `${manifestDir}/src` : 'src';
  for (const file of allFiles) {
    if (file.startsWith(`${srcPrefix}/`)) return srcPrefix;
  }
  return manifestDir;
}

function resolveRustImportTargets(
  fromPath: string,
  specifier: string,
  kind: ParsedImport['kind'],
  allFiles: Set<string>,
  cargoManifests: CargoManifestInfo[]
): { resolved: string[]; isExternal: boolean } {
  const clean = specifier.replace(/::\*$/, '').replace(/^::/, '').trim();
  if (!clean) return { resolved: [], isExternal: false };

  const fromDir = dirname(fromPath);
  const fromStem = stem(fromPath).toLowerCase();
  const isDirRoot = fromStem === 'main' || fromStem === 'lib' || fromStem === 'mod';

  if (kind === 'rust-mod') {
    const baseSubdir = isDirRoot ? fromDir : joinPosix(fromDir, stem(fromPath));
    const direct = matchRustModuleFile(joinPosix(baseSubdir, clean), allFiles);
    if (direct) return { resolved: [direct], isExternal: false };
    if (!isDirRoot) {
      const sibling = matchRustModuleFile(joinPosix(fromDir, clean), allFiles);
      if (sibling) return { resolved: [sibling], isExternal: false };
    }
    return { resolved: [], isExternal: false };
  }

  const segs = clean.split('::').filter(Boolean);
  if (segs.length === 0) return { resolved: [], isExternal: false };

  const nearestCargo = findNearestCargoManifest(fromPath, cargoManifests);
  const crateBaseDir = nearestCargo
    ? getCrateSrcDir(nearestCargo.dir, allFiles)
    : Array.from(allFiles).some((f) => f.startsWith('src/'))
      ? 'src'
      : '';

  const first = segs[0]!;

  // crate::... or explicit self-crate package name (use my_crate::...)
  if (first === 'crate' || (nearestCargo?.packageNameNorm && first === nearestCargo.packageNameNorm)) {
    const subSegs = segs.slice(1);
    for (let len = subSegs.length; len >= 1; len -= 1) {
      const modRel = subSegs.slice(0, len).join('/');
      const matched = matchRustModuleFile(joinPosix(crateBaseDir, modRel), allFiles);
      if (matched && matched !== fromPath) {
        return { resolved: [matched], isExternal: false };
      }
    }
    if (subSegs.length === 0) {
      for (const rootFile of ['lib.rs', 'main.rs']) {
        const candidate = joinPosix(crateBaseDir, rootFile);
        if (allFiles.has(candidate) && candidate !== fromPath) {
          return { resolved: [candidate], isExternal: false };
        }
      }
    }
    return { resolved: [], isExternal: false };
  }

  // self::...
  if (first === 'self') {
    const subSegs = segs.slice(1);
    const selfBase = isDirRoot ? fromDir : joinPosix(fromDir, stem(fromPath));
    for (let len = subSegs.length; len >= 1; len -= 1) {
      const modRel = subSegs.slice(0, len).join('/');
      const matched = matchRustModuleFile(joinPosix(selfBase, modRel), allFiles);
      if (matched && matched !== fromPath) {
        return { resolved: [matched], isExternal: false };
      }
    }
    return { resolved: [], isExternal: false };
  }

  // super::...
  if (first === 'super') {
    let superCount = 0;
    while (superCount < segs.length && segs[superCount] === 'super') {
      superCount += 1;
    }
    let parentDir = fromDir;
    const stepsUp = isDirRoot ? superCount : Math.max(0, superCount - 1);
    for (let s = 0; s < stepsUp; s += 1) {
      parentDir = dirname(parentDir);
    }
    const subSegs = segs.slice(superCount);
    for (let len = subSegs.length; len >= 1; len -= 1) {
      const modRel = subSegs.slice(0, len).join('/');
      const matched = matchRustModuleFile(joinPosix(parentDir, modRel), allFiles);
      if (matched && matched !== fromPath) {
        return { resolved: [matched], isExternal: false };
      }
    }
    // `use super::Symbol` referencing the parent module file itself (`orders.rs` or `orders/mod.rs`)
    const parentFile = matchRustModuleFile(parentDir, allFiles);
    if (parentFile && parentFile !== fromPath) {
      return { resolved: [parentFile], isExternal: false };
    }
    return { resolved: [], isExternal: false };
  }

  // Standard library
  if (RUST_STDLIB.has(first)) {
    return { resolved: [], isExternal: true };
  }

  // Workspace sibling crate package?
  for (const manifest of cargoManifests) {
    if (manifest !== nearestCargo && manifest.packageNameNorm === first) {
      const sibSrc = getCrateSrcDir(manifest.dir, allFiles);
      for (const rootFile of ['lib.rs', 'main.rs']) {
        const candidate = joinPosix(sibSrc, rootFile);
        if (allFiles.has(candidate) && candidate !== fromPath) {
          return { resolved: [candidate], isExternal: false };
        }
      }
    }
  }

  // Declared dependency in Cargo.toml -> definitely third-party crate
  if (nearestCargo?.declaredCrates.has(first)) {
    return { resolved: [], isExternal: true };
  }

  // Fallback check if bare local module matches sibling or crate root
  const localSibling = matchRustModuleFile(joinPosix(fromDir, first), allFiles);
  if (localSibling && localSibling !== fromPath) {
    return { resolved: [localSibling], isExternal: false };
  }
  const crateLocal = matchRustModuleFile(joinPosix(crateBaseDir, first), allFiles);
  if (crateLocal && crateLocal !== fromPath) {
    return { resolved: [crateLocal], isExternal: false };
  }

  return { resolved: [], isExternal: true };
}

export function resolveImportSpecifier(
  fromPath: string,
  specifier: string,
  allFiles: Set<string>,
  language: SupportedLanguage,
  options?: { auxiliaryFiles?: Map<string, string>; kind?: ParsedImport['kind'] }
): { resolved: string | null; isExternal: boolean } {
  const cleanSpec = specifier.split('?')[0]?.split('#')[0]?.trim() ?? '';
  if (!cleanSpec) return { resolved: null, isExternal: false };

  if (language === 'python') {
    return resolvePythonImport(fromPath, cleanSpec, allFiles);
  }
  if (language === 'go') {
    const goModules = parseGoModules(options?.auxiliaryFiles);
    const res = resolveGoImportTargets(fromPath, cleanSpec, allFiles, goModules);
    return { resolved: res.resolved[0] ?? null, isExternal: res.isExternal };
  }
  if (language === 'java') {
    const javaIdx = buildJavaIndex(allFiles);
    const res = resolveJavaImportTargets(fromPath, cleanSpec, allFiles, javaIdx);
    return { resolved: res.resolved[0] ?? null, isExternal: res.isExternal };
  }
  if (language === 'rust') {
    const cargoManifests = parseCargoManifests(options?.auxiliaryFiles);
    const kind = options?.kind ?? (cleanSpec.includes('::') ? 'rust-use' : 'rust-mod');
    const res = resolveRustImportTargets(fromPath, cleanSpec, kind, allFiles, cargoManifests);
    return { resolved: res.resolved[0] ?? null, isExternal: res.isExternal };
  }

  // Handle "@/..." -> "src/..." alias
  let baseCandidate: string | null = null;
  if (cleanSpec.startsWith('@/')) {
    baseCandidate = normalizePosixPath(`src/${cleanSpec.slice(2)}`);
  } else if (cleanSpec.startsWith('./') || cleanSpec.startsWith('../') || cleanSpec === '.') {
    const dir = dirname(fromPath);
    baseCandidate = normalizePosixPath(dir ? `${dir}/${cleanSpec}` : cleanSpec);
  } else if (cleanSpec.startsWith('/')) {
    baseCandidate = normalizePosixPath(cleanSpec.slice(1));
  } else {
    // Could be a bare internal alias rarely, otherwise external npm package
    return { resolved: null, isExternal: true };
  }

  // Exact match
  if (allFiles.has(baseCandidate)) {
    return { resolved: baseCandidate, isExternal: false };
  }

  // ESM TypeScript convention: importing './foo.js' when file is './foo.ts'
  if (/\.(js|jsx|mjs|cjs)$/i.test(baseCandidate)) {
    const withoutExt = baseCandidate.replace(/\.(js|jsx|mjs|cjs)$/i, '');
    for (const ext of ['.ts', '.tsx', '.mts', '.cts']) {
      const candidate = `${withoutExt}${ext}`;
      if (allFiles.has(candidate)) {
        return { resolved: candidate, isExternal: false };
      }
    }
  }

  // Try extensions
  for (const ext of JS_TS_EXTS) {
    const candidate = `${baseCandidate}${ext}`;
    if (allFiles.has(candidate)) {
      return { resolved: candidate, isExternal: false };
    }
  }

  // Try index files
  for (const idxFile of JS_TS_INDEX_FILES) {
    const candidate = `${baseCandidate}${idxFile}`;
    if (allFiles.has(candidate)) {
      return { resolved: candidate, isExternal: false };
    }
  }

  return { resolved: null, isExternal: false };
}

function resolvePythonImport(
  fromPath: string,
  specifier: string,
  allFiles: Set<string>
): { resolved: string | null; isExternal: boolean } {
  const isRelative = specifier.startsWith('.');
  if (isRelative) {
    let dotCount = 0;
    while (dotCount < specifier.length && specifier[dotCount] === '.') {
      dotCount += 1;
    }
    const remainder = specifier.slice(dotCount);
    let baseDir = dirname(fromPath);
    for (let i = 1; i < dotCount; i += 1) {
      baseDir = dirname(baseDir);
    }
    const relPath = remainder ? remainder.replace(/\./g, '/') : '';
    const candidate = normalizePosixPath(
      baseDir && relPath ? `${baseDir}/${relPath}` : baseDir || relPath
    );
    const resolved = matchPythonCandidate(candidate, allFiles);
    return { resolved, isExternal: false };
  }

  // Absolute import: try matching from repo root, src/, or app/
  const modPath = specifier.replace(/\./g, '/');
  const prefixes = ['', 'src/', 'app/', 'lib/'];
  for (const prefix of prefixes) {
    const candidate = normalizePosixPath(`${prefix}${modPath}`);
    const resolved = matchPythonCandidate(candidate, allFiles);
    if (resolved) return { resolved, isExternal: false };
  }

  // Handle "from pkg.sub import item" where item might be a submodule (already stripped to pkg.sub above)
  return { resolved: null, isExternal: true };
}

function matchPythonCandidate(candidate: string, allFiles: Set<string>): string | null {
  if (!candidate) return null;
  if (allFiles.has(`${candidate}.py`)) return `${candidate}.py`;
  if (allFiles.has(`${candidate}/__init__.py`)) return `${candidate}/__init__.py`;
  if (allFiles.has(candidate)) return candidate;
  return null;
}

/**
 * Iterative Tarjan Strongly Connected Components algorithm.
 * Iterative implementation avoids call-stack overflow on deep 400+ node graphs.
 */
export function findCyclesTarjan(
  nodeIds: string[],
  adjacency: Map<string, string[]>
): CycleGroup[] {
  const indexMap = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  let nextIndex = 0;

  // Deterministic ordering
  const sortedIds = [...nodeIds].sort();

  interface Frame {
    node: string;
    neighborIdx: number;
  }

  for (const startNode of sortedIds) {
    if (indexMap.has(startNode)) continue;

    indexMap.set(startNode, nextIndex);
    lowLink.set(startNode, nextIndex);
    nextIndex += 1;
    stack.push(startNode);
    onStack.add(startNode);

    const callStack: Frame[] = [{ node: startNode, neighborIdx: 0 }];

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1]!;
      const neighbors = adjacency.get(frame.node) ?? [];

      if (frame.neighborIdx < neighbors.length) {
        const neighbor = neighbors[frame.neighborIdx]!;
        frame.neighborIdx += 1;

        if (!indexMap.has(neighbor)) {
          indexMap.set(neighbor, nextIndex);
          lowLink.set(neighbor, nextIndex);
          nextIndex += 1;
          stack.push(neighbor);
          onStack.add(neighbor);
          callStack.push({ node: neighbor, neighborIdx: 0 });
        } else if (onStack.has(neighbor)) {
          const curLow = lowLink.get(frame.node) ?? 0;
          const nIdx = indexMap.get(neighbor) ?? 0;
          if (nIdx < curLow) {
            lowLink.set(frame.node, nIdx);
          }
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1]!;
          const parentLow = lowLink.get(parent.node) ?? 0;
          const childLow = lowLink.get(frame.node) ?? 0;
          if (childLow < parentLow) {
            lowLink.set(parent.node, childLow);
          }
        }

        if (lowLink.get(frame.node) === indexMap.get(frame.node)) {
          const component: string[] = [];
          while (stack.length > 0) {
            const w = stack.pop()!;
            onStack.delete(w);
            component.push(w);
            if (w === frame.node) break;
          }
          sccs.push(component.sort());
        }
      }
    }
  }

  const cycles: CycleGroup[] = [];
  let counter = 1;

  for (const component of sccs) {
    if (component.length >= 2) {
      cycles.push({
        id: `cycle-${counter}`,
        files: component,
        isSelfLoop: false,
      });
      counter += 1;
    } else if (component.length === 1) {
      const only = component[0]!;
      const neighbors = adjacency.get(only) ?? [];
      if (neighbors.includes(only)) {
        cycles.push({
          id: `cycle-${counter}`,
          files: [only],
          isSelfLoop: true,
        });
        counter += 1;
      }
    }
  }

  return cycles.sort((a, b) => b.files.length - a.files.length || a.files[0]!.localeCompare(b.files[0]!));
}

export function isTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const base = basename(filePath);
  return (
    /(?:^|\/)(?:__tests__|tests?|spec|e2e|cypress|playwright)\//.test(lower) ||
    /\.(?:test|spec)\.[a-z]+$/.test(lower) ||
    /(?:^|\/)test_[^/]+\.py$/.test(lower) ||
    /_test\.(?:py|go|rs)$/.test(lower) ||
    /(?:^|\/)conftest\.py$/.test(lower) ||
    /(?:Test|Tests|IT)\.java$/.test(base)
  );
}

export function isConfigFile(filePath: string): boolean {
  const base = basename(filePath).toLowerCase();
  return (
    /^(?:vite|vitest|webpack|rollup|esbuild|jest|babel|eslint|prettier|tailwind|postcss|next|nuxt|svelte|astro|tsconfig|jsconfig|drizzle|playwright|cypress)\.config\.[a-z]+$/.test(
      base
    ) ||
    /^(?:setup|settings|wsgi|asgi|gunicorn|celery|alembic|env)\.py$/.test(base) ||
    base === 'build.rs' ||
    base === 'module-info.java' ||
    base === 'package-info.java' ||
    /^\.[a-z]+rc\.[a-z]+$/.test(base) ||
    base === 'vite-env.d.ts'
  );
}

export function isDeclarationFile(filePath: string): boolean {
  return /\.d\.[cm]?ts$/i.test(filePath);
}

export function isNamedEntryPoint(filePath: string, hasEntrySignature = false): boolean {
  const base = basename(filePath).toLowerCase();
  const s = stem(filePath).toLowerCase();
  if (isTestFile(filePath) || isConfigFile(filePath)) return false;
  if (hasEntrySignature) return true;

  if (base === 'lib.rs' || /(?:^|\/)src\/bin\/[^/]+\.rs$/i.test(filePath)) {
    return true;
  }

  const entryStems = new Set([
    'main',
    'index',
    'app',
    'server',
    'cli',
    '__main__',
    'manage',
    'run',
  ]);
  if (base === '__init__.py') return false;
  if (entryStems.has(s)) {
    // Deep nested index.ts files are usually barrels unless at root or src/
    const depth = filePath.split('/').length - 1;
    if (s === 'index' && depth >= 2) return false;
    return true;
  }
  return false;
}

export function isBarrelFile(node: {
  path: string;
  imports: Array<{ kind: string }>;
  loc: number;
  functions: number;
  classes: number;
}): boolean {
  const base = basename(node.path).toLowerCase();
  if (base === '__init__.py') return true;
  const isIndexOrMod = /^index\.[a-z]+$/.test(base) || base === 'mod.rs';
  const reExportCount = node.imports.filter((i) => i.kind === 're-export').length;
  if (isIndexOrMod && reExportCount > 0 && node.functions === 0 && node.classes === 0) {
    return true;
  }
  if (reExportCount >= 2 && node.loc <= 40 && node.functions === 0 && node.classes === 0) {
    return true;
  }
  return false;
}

export function buildDependencyGraph(
  files: SourceFile[],
  options: BuildGraphOptions = {}
): {
  graph: DependencyGraph;
  cycles: CycleGroup[];
  entryPoints: string[];
  deadCodeCandidates: DeadCodeCandidate[];
  onboardingOrder: OnboardingStep[];
} {
  const allFileSet = new Set(files.map((f) => f.path));
  const goModules = parseGoModules(options.auxiliaryFiles);
  const cargoManifests = parseCargoManifests(options.auxiliaryFiles);

  // Pre-parse all files so Java package declarations can index non-standard layouts before resolving imports
  const parsedByPath = new Map<string, RawParseResult>();
  for (const file of files) {
    parsedByPath.set(file.path, parseSourceFile(file.path, file.content, file.language));
  }
  const javaIndex = buildJavaIndex(allFileSet, parsedByPath);

  const nodeMap = new Map<string, FileMetrics>();
  const entrySignatureByPath = new Map<string, boolean>();
  const adjacency = new Map<string, string[]>();
  const reverseAdj = new Map<string, string[]>();
  const edges: DependencyEdge[] = [];
  const edgeKeys = new Set<string>();
  const externalCounts = new Map<string, number>();
  const builtinCounts = new Map<string, number>();

  for (const file of files) {
    const parsed = parsedByPath.get(file.path)!;
    const resolvedImports: string[] = [];
    const externalImports: string[] = [];
    const unresolvedImports: string[] = [];
    const resolvedSet = new Set<string>();

    for (const imp of parsed.imports) {
      let resolvedList: string[] = [];
      let isExternal = false;

      if (file.language === 'go') {
        const res = resolveGoImportTargets(file.path, imp.specifier, allFileSet, goModules);
        resolvedList = res.resolved;
        isExternal = res.isExternal;
      } else if (file.language === 'java') {
        const res = resolveJavaImportTargets(file.path, imp.specifier, allFileSet, javaIndex);
        resolvedList = res.resolved;
        isExternal = res.isExternal;
      } else if (file.language === 'rust') {
        const res = resolveRustImportTargets(
          file.path,
          imp.specifier,
          imp.kind,
          allFileSet,
          cargoManifests
        );
        resolvedList = res.resolved;
        isExternal = res.isExternal;
      } else {
        const res = resolveImportSpecifier(file.path, imp.specifier, allFileSet, file.language);
        if (res.resolved) resolvedList = [res.resolved];
        isExternal = res.isExternal;
      }

      if (resolvedList.length > 0) {
        for (const resolved of resolvedList) {
          if (!resolvedSet.has(resolved)) {
            resolvedSet.add(resolved);
            resolvedImports.push(resolved);
          }
          const edgeKey = `${file.path}->${resolved}`;
          if (!edgeKeys.has(edgeKey)) {
            edgeKeys.add(edgeKey);
            edges.push({ source: file.path, target: resolved, kind: imp.kind });
          }
        }
      } else if (isExternal) {
        const classified = classifyExternalSpecifier(imp.specifier, file.language, cargoManifests);
        externalImports.push(classified.isBuiltin ? classified.name : imp.specifier);
        if (classified.isBuiltin) {
          builtinCounts.set(classified.name, (builtinCounts.get(classified.name) ?? 0) + 1);
        } else {
          externalCounts.set(classified.name, (externalCounts.get(classified.name) ?? 0) + 1);
        }
      } else {
        unresolvedImports.push(imp.specifier);
      }
    }

    const metrics: FileMetrics = {
      path: file.path,
      language: file.language,
      sizeBytes: file.sizeBytes,
      totalLines: parsed.totalLines,
      loc: parsed.loc,
      functions: parsed.functions,
      classes: parsed.classes,
      complexity: parsed.complexity,
      imports: parsed.imports,
      resolvedImports,
      externalImports,
      unresolvedImports,
      inDegree: 0,
      outDegree: resolvedImports.filter((r) => r !== file.path).length,
      roles: [],
      isCycleMember: false,
      parseNote: parsed.parseNote,
    };

    nodeMap.set(file.path, metrics);
    entrySignatureByPath.set(file.path, Boolean(parsed.hasEntrySignature));
    adjacency.set(file.path, resolvedImports);
    reverseAdj.set(file.path, []);
  }

  // Compute in-degrees from unique resolved edges
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    const targetNode = nodeMap.get(edge.target);
    if (targetNode) {
      targetNode.inDegree += 1;
      reverseAdj.get(edge.target)?.push(edge.source);
    }
  }

  const nodeIds = Array.from(nodeMap.keys()).sort();
  const cycles = findCyclesTarjan(nodeIds, adjacency);
  const cycleFileSet = new Set<string>();
  for (const cycle of cycles) {
    for (const file of cycle.files) {
      cycleFileSet.add(file);
    }
  }

  // --- Language-aware dead-code liveness precomputation (Go / Java / Rust) ---
  // 1. Go: group by directory + package name; whole package is dead only if unreferenced, not main,
  //    has no tests, and is not a root/public-API library package.
  const goModuleDirs = new Set(goModules.map((m) => m.dir));
  const goFileGroup = new Map<string, string>();
  const goGroupFiles = new Map<string, string[]>();
  const goTestedKeys = new Set<string>();

  for (const id of nodeIds) {
    const node = nodeMap.get(id)!;
    if (node.language !== 'go') continue;
    const dir = dirname(id);
    const parsed = parsedByPath.get(id);
    const pkgName = (parsed?.packageName ?? basename(dir)) || '_';
    const key = `${dir}::${pkgName}`;
    goFileGroup.set(id, key);
    const list = goGroupFiles.get(key) ?? [];
    list.push(id);
    goGroupFiles.set(key, list);

    if (isTestFile(id)) {
      goTestedKeys.add(key);
      if (pkgName.endsWith('_test') && pkgName.length > 5) {
        goTestedKeys.add(`${dir}::${pkgName.slice(0, -5)}`);
      }
    }
  }

  const liveGoPackages = new Set<string>();
  for (const [key, pkgFiles] of goGroupFiles.entries()) {
    const dir = dirname(pkgFiles[0]!);
    const pkgName = parsedByPath.get(pkgFiles[0]!)?.packageName ?? basename(dir);
    const isInternalDir = /(?:^|\/)internal(?:\/|$)/i.test(dir);
    const isRootPkg = dir === '' || goModuleDirs.has(dir);
    const hasMain =
      pkgName === 'main' ||
      pkgFiles.some((f) => !isTestFile(f) && (entrySignatureByPath.get(f) ?? false));
    const hasTest = goTestedKeys.has(key);
    const hasExternalRef = pkgFiles.some((f) =>
      (reverseAdj.get(f) ?? []).some((src) => goFileGroup.get(src) !== key)
    );
    const hasExported =
      !isInternalDir &&
      pkgFiles.some((f) => !isTestFile(f) && Boolean(parsedByPath.get(f)?.hasExportedSymbols));

    if (hasMain || hasTest || hasExternalRef || isRootPkg || hasExported) {
      liveGoPackages.add(key);
    }
  }

  // 2. Rust: BFS reachability from crate/binary entry roots (main.rs, lib.rs, src/bin/*.rs, fn main)
  const rustNodes = nodeIds.filter((id) => nodeMap.get(id)!.language === 'rust');
  const rustRootNodes: string[] = [];
  for (const id of rustNodes) {
    if (isTestFile(id) || isConfigFile(id)) continue;
    const baseLower = basename(id).toLowerCase();
    const isRustCrateRoot =
      baseLower === 'main.rs' ||
      baseLower === 'lib.rs' ||
      /(?:^|\/)src\/bin\/[^/]+\.rs$/i.test(id) ||
      Boolean(entrySignatureByPath.get(id));
    if (isRustCrateRoot) {
      rustRootNodes.push(id);
    }
  }
  const hasRustRoots = rustRootNodes.length > 0;
  const liveRustFiles = new Set<string>(rustRootNodes);
  if (hasRustRoots) {
    const queue = [...rustRootNodes];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      for (const next of adjacency.get(cur) ?? []) {
        if (nodeMap.get(next)?.language === 'rust' && !liveRustFiles.has(next)) {
          liveRustFiles.add(next);
          queue.push(next);
        }
      }
    }
  }

  // Identify large unimported non-test files as likely entry points too
  const locValues = Array.from(nodeMap.values())
    .map((n) => n.loc)
    .sort((a, b) => a - b);
  const medianLoc = locValues.length > 0 ? (locValues[Math.floor(locValues.length / 2)] ?? 0) : 0;
  const largeEntryThreshold = Math.max(120, medianLoc * 2);

  // 3. Java: group by package; compute initial referenced/entry files and propagate same-package usage
  const inferJavaPkg = (filePath: string): string => {
    const parsedPkg = parsedByPath.get(filePath)?.packageName;
    if (parsedPkg) return parsedPkg;
    const stripped = normalizePosixPath(filePath).replace(JAVA_SOURCE_ROOT_RE, '');
    const d = dirname(stripped);
    return d ? d.replace(/\//g, '.') : '';
  };

  const javaPkgFiles = new Map<string, string[]>();
  const javaFilePkg = new Map<string, string>();
  const liveJavaFiles = new Set<string>();
  const javaPkgReferencedByExternal = new Set<string>();

  for (const id of nodeIds) {
    const node = nodeMap.get(id)!;
    if (node.language !== 'java') continue;
    const pkg = inferJavaPkg(id);
    javaFilePkg.set(id, pkg);
    const list = javaPkgFiles.get(pkg) ?? [];
    list.push(id);
    javaPkgFiles.set(pkg, list);

    const test = isTestFile(id);
    const config = isConfigFile(id);
    const decl = isDeclarationFile(id);
    const nonTestInDeg = (reverseAdj.get(id) ?? []).filter(
      (src) => src !== id && !isTestFile(src)
    ).length;
    const isEntry =
      (isNamedEntryPoint(id, entrySignatureByPath.get(id) ?? false) && nonTestInDeg === 0) ||
      (node.inDegree === 0 && !test && !config && !decl && node.loc >= largeEntryThreshold);

    if (node.inDegree > 0 || isEntry) {
      liveJavaFiles.add(id);
      if (!test) {
        javaPkgReferencedByExternal.add(pkg);
      }
    }
  }

  for (const [pkg, pkgFiles] of javaPkgFiles.entries()) {
    if (pkgFiles.length < 2) continue;
    const pkgIsReferenced = javaPkgReferencedByExternal.has(pkg);

    // Build word-token sets per file in this package once for fast same-package reference checks
    const tokensByFile = new Map<string, Set<string>>();
    const getTokens = (fileId: string): Set<string> => {
      const existing = tokensByFile.get(fileId);
      if (existing) return existing;
      const code = parsedByPath.get(fileId)?.strippedCode ?? '';
      const words = new Set<string>(code.match(/\b[A-Za-z_]\w*\b/g) ?? []);
      tokensByFile.set(fileId, words);
      return words;
    };

    // Seed propagation from live files OR same-package test files
    const queue = pkgFiles.filter((f) => liveJavaFiles.has(f) || isTestFile(f));
    const queued = new Set<string>(queue);
    let head = 0;

    while (head < queue.length) {
      const src = queue[head++]!;
      const srcTokens = getTokens(src);

      for (const target of pkgFiles) {
        if (target === src || isTestFile(target) || liveJavaFiles.has(target)) continue;
        const parsedTarget = parsedByPath.get(target);
        const typeNames = parsedTarget?.declaredTypeNames ?? [];
        const fallbackStem = stem(target);
        const namesToCheck = typeNames.length > 0 ? typeNames : [fallbackStem];

        const publicSiblingKept =
          pkgIsReferenced && Boolean(parsedTarget?.hasPublicClass);
        const referencedBySibling = namesToCheck.some((name) => srcTokens.has(name));

        if (publicSiblingKept || referencedBySibling) {
          liveJavaFiles.add(target);
          if (!queued.has(target)) {
            queued.add(target);
            queue.push(target);
          }
        }
      }
    }
  }

  const entryPoints: string[] = [];
  const deadCodeCandidates: DeadCodeCandidate[] = [];

  for (const id of nodeIds) {
    const node = nodeMap.get(id)!;
    const roles: FileRole[] = [];

    node.isCycleMember = cycleFileSet.has(id);

    const nonTestInDegree = (reverseAdj.get(id) ?? []).filter(
      (src) => src !== id && !isTestFile(src)
    ).length;

    const test = isTestFile(id);
    const config = isConfigFile(id);
    const decl = isDeclarationFile(id);
    const barrel = isBarrelFile(node);
    const namedEntry =
      isNamedEntryPoint(id, entrySignatureByPath.get(id) ?? false) && nonTestInDegree === 0;
    const suppressLargeRootEntry = node.language === 'rust' && hasRustRoots && !liveRustFiles.has(id);
    const largeRootUnimported =
      node.inDegree === 0 &&
      !test &&
      !config &&
      !decl &&
      !barrel &&
      !suppressLargeRootEntry &&
      node.loc >= largeEntryThreshold;

    if (test) roles.push('test');
    if (config) roles.push('config');
    if (decl) roles.push('declaration');
    if (barrel) roles.push('barrel');
    if (namedEntry || largeRootUnimported) {
      roles.push('entry');
      entryPoints.push(id);
    }

    let isDeadCandidate = false;
    let deadReason =
      node.outDegree > 0
        ? `Nothing imports this file, though it imports ${node.outDegree} internal module${node.outDegree === 1 ? '' : 's'}.`
        : 'Nothing imports this file and it has no resolved internal imports.';

    if (!test && !config && !decl && !barrel && !namedEntry && !largeRootUnimported) {
      if (node.language === 'go') {
        const groupKey = goFileGroup.get(id) ?? '';
        if (!liveGoPackages.has(groupKey)) {
          isDeadCandidate = true;
          deadReason =
            'Go package has no cross-package callers, no tests, and is outside public root packages.';
        }
      } else if (node.language === 'java') {
        if (node.inDegree === 0 && !liveJavaFiles.has(id)) {
          isDeadCandidate = true;
        }
      } else if (node.language === 'rust') {
        if (hasRustRoots) {
          if (!liveRustFiles.has(id)) {
            isDeadCandidate = true;
            deadReason =
              node.inDegree === 0
                ? 'Module is unreachable from crate entry roots (main.rs / lib.rs).'
                : `Unreachable from crate entry roots (only referenced inside dead module subgraph).`;
          }
        } else if (node.inDegree === 0) {
          isDeadCandidate = true;
        }
      } else if (node.inDegree === 0) {
        isDeadCandidate = true;
      }
    }

    if (isDeadCandidate) {
      roles.push('dead-candidate');
      deadCodeCandidates.push({
        path: id,
        loc: node.loc,
        complexity: node.complexity,
        language: node.language,
        reason: deadReason,
      });
    }

    if (roles.length === 0) {
      roles.push('core');
    }

    node.roles = roles;
  }

  deadCodeCandidates.sort((a, b) => b.loc - a.loc || a.path.localeCompare(b.path));

  const onboardingOrder = computeOnboardingOrder(nodeMap, adjacency, entryPoints);

  const externalPackages = Array.from(externalCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const builtinModules = Array.from(builtinCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    graph: {
      nodes: nodeIds.map((id) => nodeMap.get(id)!),
      edges,
      externalPackages,
      builtinModules,
    },
    cycles,
    entryPoints,
    deadCodeCandidates,
    onboardingOrder,
  };
}

function entryRankPriority(filePath: string): number {
  const s = stem(filePath).toLowerCase();
  if (s === 'main' || s === '__main__') return 0;
  if (s === 'index') return 1;
  if (s === 'app' || s === 'server' || s === 'cli' || s === 'manage' || s === 'run') return 2;
  return 3;
}

function computeOnboardingOrder(
  nodeMap: Map<string, FileMetrics>,
  adjacency: Map<string, string[]>,
  entryPoints: string[]
): OnboardingStep[] {
  const MAX_STEPS = 10;
  const visited = new Set<string>();
  const ordered: OnboardingStep[] = [];

  // True named entry points (main.tsx, index.ts, main.py, etc.) with lowest in-degree & shallowest depth rank first
  const seeds = [...entryPoints].sort((a, b) => {
    const aNamed = isNamedEntryPoint(a) ? 0 : 1;
    const bNamed = isNamedEntryPoint(b) ? 0 : 1;
    if (aNamed !== bNamed) return aNamed - bNamed;

    const na = nodeMap.get(a)!;
    const nb = nodeMap.get(b)!;
    const aZeroIn = na.inDegree === 0 ? 0 : 1;
    const bZeroIn = nb.inDegree === 0 ? 0 : 1;
    if (aZeroIn !== bZeroIn) return aZeroIn - bZeroIn;

    const aPrio = entryRankPriority(a);
    const bPrio = entryRankPriority(b);
    if (aPrio !== bPrio) return aPrio - bPrio;

    const aDepth = a.split('/').length;
    const bDepth = b.split('/').length;
    if (aDepth !== bDepth) return aDepth - bDepth;

    return nb.outDegree - na.outDegree || nb.loc - na.loc || a.localeCompare(b);
  });

  const fallbackSeeds =
    seeds.length > 0
      ? seeds
      : Array.from(nodeMap.values())
          .filter((n) => !isTestFile(n.path) && !isConfigFile(n.path))
          .sort((a, b) => b.inDegree - a.inDegree || b.loc - a.loc)
          .slice(0, 3)
          .map((n) => n.path);

  const primarySeed = fallbackSeeds[0];
  if (!primarySeed) return [];

  // Emit true primary entry point #1, then expand frontier picking highest-in-degree hubs first
  const frontier = new Set<string>();
  const seedSet = new Set(fallbackSeeds);

  const pushNode = (path: string) => {
    if (visited.has(path) || ordered.length >= MAX_STEPS) return;
    visited.add(path);
    frontier.delete(path);
    const node = nodeMap.get(path);
    if (!node) return;

    if (!isTestFile(path) && !isDeclarationFile(path)) {
      const isEntry = entryPoints.includes(path);
      const role: OnboardingStep['role'] = isEntry
        ? 'entry'
        : node.inDegree >= 2
          ? 'hub'
          : 'core';

      let reason: string;
      if (isEntry) {
        reason =
          node.outDegree > 0
            ? `Entry point that coordinates ${node.outDegree} internal module${node.outDegree === 1 ? '' : 's'}.`
            : 'Likely entry point where execution starts.';
      } else if (node.inDegree >= 2) {
        reason = `Shared hub imported by ${node.inDegree} files (${node.loc} LOC).`;
      } else if (node.isCycleMember) {
        reason = 'Part of a circular dependency chain; inspect early to understand coupling.';
      } else {
        reason = `Reachable from entry points; ${node.loc} LOC with complexity ${node.complexity}.`;
      }

      ordered.push({
        rank: ordered.length + 1,
        path,
        reason,
        role,
        inDegree: node.inDegree,
        loc: node.loc,
      });
    }

    for (const next of adjacency.get(path) ?? []) {
      if (!visited.has(next)) {
        frontier.add(next);
      }
    }
  };

  pushNode(primarySeed);
  for (const extraSeed of fallbackSeeds.slice(1)) {
    if (!visited.has(extraSeed)) {
      frontier.add(extraSeed);
    }
  }

  while (frontier.size > 0 && ordered.length < MAX_STEPS) {
    // Pick next reachable node: hubs (highest in-degree) first, then secondary entries, then complexity/LOC
    const nextBest = Array.from(frontier).sort((a, b) => {
      const na = nodeMap.get(a);
      const nb = nodeMap.get(b);
      const inDiff = (nb?.inDegree ?? 0) - (na?.inDegree ?? 0);
      if (inDiff !== 0) return inDiff;
      const seedDiff = (seedSet.has(a) ? 0 : 1) - (seedSet.has(b) ? 0 : 1);
      if (seedDiff !== 0) return seedDiff;
      return (nb?.complexity ?? 0) - (na?.complexity ?? 0) || (nb?.loc ?? 0) - (na?.loc ?? 0) || a.localeCompare(b);
    })[0];

    if (!nextBest) break;
    pushNode(nextBest);
  }

  // Fill remaining slots with unvisited hubs/core files if entry reachability was narrow
  if (ordered.length < MAX_STEPS) {
    const remaining = Array.from(nodeMap.values())
      .filter(
        (n) =>
          !visited.has(n.path) &&
          !isTestFile(n.path) &&
          !isDeclarationFile(n.path) &&
          !n.roles.includes('dead-candidate')
      )
      .sort((a, b) => b.inDegree - a.inDegree || b.loc - a.loc || a.path.localeCompare(b.path));

    for (const node of remaining) {
      if (ordered.length >= MAX_STEPS) break;
      ordered.push({
        rank: ordered.length + 1,
        path: node.path,
        reason:
          node.inDegree > 0
            ? `Imported by ${node.inDegree} file${node.inDegree === 1 ? '' : 's'} outside the primary entry path.`
            : `Standalone module (${node.loc} LOC) with no inbound links.`,
        role: node.inDegree >= 2 ? 'hub' : 'core',
        inDegree: node.inDegree,
        loc: node.loc,
      });
    }
  }

  return ordered;
}
