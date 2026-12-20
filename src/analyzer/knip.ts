import { z } from 'zod';
import {
  isBarrelFile,
  isConfigFile,
  isDeclarationFile,
  isNamedEntryPoint,
  isTestFile,
  resolveImportSpecifier,
} from './graph';
import {
  getReportAuxiliaryFiles,
  getReportPackageJson,
  getReportSourceMap,
} from './sourceStore';
import type { AnalysisReport } from './types';

export interface ExportedSymbol {
  path: string;
  symbol: string;
  kind: 'function' | 'const' | 'class' | 'type' | 'interface' | 'enum' | 'default' | 're-export';
  line: number;
}

export interface PackageDependencyItem {
  name: string;
  declaredVersion: string;
  section: 'dependencies' | 'devDependencies';
  importCount: number;
  isLikelyTooling: boolean;
  usageReason?: 'imports' | 'scripts' | 'css' | 'config' | null;
}

export interface KnipLiteReport {
  unusedExports: ExportedSymbol[];
  totalExportsChecked: number;
  packageManifestFound: boolean;
  packageName: string | null;
  declaredDependencies: PackageDependencyItem[];
  unusedDependencies: PackageDependencyItem[];
  unusedDevDependencies: PackageDependencyItem[];
  unlistedPackages: Array<{ name: string; count: number }>;
  heuristicNotes: string[];
}

const PackageJsonSchema = z.object({
  name: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

const TOOLING_PATTERNS = [
  /^@types\//,
  /^@vitejs\//,
  /^@tailwindcss\//,
  /^(vite|vitest|typescript|eslint|prettier|tailwindcss|postcss|autoprefixer|tsx|tsup|esbuild|webpack|rollup|jest|playwright|cypress|husky|lint-staged|nodemon)$/,
];

function isLikelyToolingPackage(name: string): boolean {
  return TOOLING_PATTERNS.some((re) => re.test(name));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractRootPackageName(specifier: string): string | null {
  const clean = specifier.trim().replace(/^['"]|['"]$/g, '');
  if (!clean || clean.startsWith('.') || clean.startsWith('/') || clean.startsWith('http://') || clean.startsWith('https://')) {
    return null;
  }
  const normalized = clean.startsWith('~') ? clean.slice(1) : clean;
  if (normalized.startsWith('@')) {
    const parts = normalized.split('/');
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return `${parts[0]}/${parts[1]}`;
    }
    return null;
  }
  return normalized.split('/')[0] ?? null;
}

const CONFIG_AUDIT_PATH_RE =
  /(?:^|\/)(?:(?:vite|vitest|tailwind|postcss|eslint)\.config\.[cm]?[jt]s|\.eslintrc(?:\.[cm]?[jt]s|\.json|\.ya?ml)?)$/i;

const CSS_AUDIT_PATH_RE = /\.(?:css|scss|sass|less)$/i;

function collectSecondaryDependencyUsages(
  declaredNames: Set<string>,
  scripts: Record<string, string>,
  sourceMap: Map<string, string>,
  auxMap: Map<string, string>
): Map<string, 'scripts' | 'css' | 'config'> {
  const usageMap = new Map<string, 'scripts' | 'css' | 'config'>();
  const mark = (pkg: string, reason: 'scripts' | 'css' | 'config') => {
    if (declaredNames.has(pkg) && !usageMap.has(pkg)) {
      usageMap.set(pkg, reason);
    }
  };

  // 1. Scan package.json scripts for invoked packages/CLIs.
  // Scoped packages (e.g. @tailwindcss/vite, @types/node) must match their full scoped name
  // or an explicit CLI-bin allowlist — never their bare second path segment ("vite", "node").
  const SCOPED_CLI_BINS: Record<string, string[]> = {
    '@biomejs/biome': ['biome'],
    '@tailwindcss/cli': ['tailwindcss'],
    '@playwright/test': ['playwright'],
    '@playwright/cli': ['playwright-cli'],
    '@storybook/cli': ['storybook'],
    '@angular/cli': ['ng'],
    '@vue/cli-service': ['vue-cli-service'],
    '@nestjs/cli': ['nest'],
  };

  const scriptValues = Object.values(scripts);
  if (scriptValues.length > 0) {
    const joinedScripts = scriptValues.join('\n');
    for (const pkg of declaredNames) {
      const pkgRegex = new RegExp(
        `(?:^|[\\s/"';&=|])${escapeRegExp(pkg)}(?:$|[\\s/"';&=|@:])`,
        'i'
      );
      if (pkgRegex.test(joinedScripts)) {
        mark(pkg, 'scripts');
        continue;
      }
      if (pkg.startsWith('@')) {
        const bins = SCOPED_CLI_BINS[pkg] ?? [];
        const matchedBin = bins.some((bin) =>
          new RegExp(`(?:^|[\\s/"';&=|])${escapeRegExp(bin)}(?:$|[\\s/"';&=|@:])`, 'i').test(
            joinedScripts
          )
        );
        if (matchedBin) {
          mark(pkg, 'scripts');
        }
      }
    }
  }

  // Combine sourceMap + auxMap so configs in either JS/TS or non-JS/TS are inspected
  const combinedFiles = new Map<string, string>([...sourceMap.entries(), ...auxMap.entries()]);

  for (const [filePath, content] of combinedFiles.entries()) {
    if (!content) continue;

    // 2. Scan CSS @import, @plugin, and @tailwind references
    if (CSS_AUDIT_PATH_RE.test(filePath)) {
      if (/@tailwind\b/.test(content)) {
        mark('tailwindcss', 'css');
      }
      const cssImportRe = /@(?:import|plugin)\s+(?:url\(\s*)?['"]([^'"\n]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = cssImportRe.exec(content)) !== null) {
        const pkg = extractRootPackageName(m[1] ?? '');
        if (pkg) mark(pkg, 'css');
      }
      // Tailwind v4 `@import "tailwindcss";` or `@import 'tailwindcss/preflight';`
      const bareCssImportRe = /@import\s+['"]([^'"\n]+)['"]/g;
      while ((m = bareCssImportRe.exec(content)) !== null) {
        const pkg = extractRootPackageName(m[1] ?? '');
        if (pkg) mark(pkg, 'css');
      }
    }

    // 3. Scan config files (vite, vitest, tailwind, postcss, eslint) for imports, requires, and plugin strings
    if (CONFIG_AUDIT_PATH_RE.test(filePath)) {
      const modRe = /(?:from\s+|require\s*\(\s*|import\s*\(\s*)['"]([^'"\n]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = modRe.exec(content)) !== null) {
        const pkg = extractRootPackageName(m[1] ?? '');
        if (pkg) mark(pkg, 'config');
      }
      for (const pkg of declaredNames) {
        const strRef = new RegExp(`['"\`]${escapeRegExp(pkg)}(?:/[^'"\`]*)?['"\`]`);
        const unquotedPlugin = new RegExp(`\\b${escapeRegExp(pkg)}\\b`);
        if (
          strRef.test(content) ||
          (/postcss|eslint/i.test(filePath) && unquotedPlugin.test(content))
        ) {
          mark(pkg, 'config');
        }
      }
    }
  }

  return usageMap;
}

function stripCommentsAndStringsForExports(source: string): string {
  // Replace comments with spaces (preserving line breaks) so line numbers stay accurate
  let out = '';
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < len) {
        const sc = source[i];
        if (sc === '\\') {
          out += source[i + 1] === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
        if (sc === quote) {
          out += quote;
          i += 1;
          break;
        }
        out += sc === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

export function extractJsTsExports(path: string, content: string): ExportedSymbol[] {
  const clean = stripCommentsAndStringsForExports(content);
  const exports: ExportedSymbol[] = [];
  const seen = new Set<string>();

  const push = (symbol: string, kind: ExportedSymbol['kind'], index: number) => {
    const name = symbol.trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    exports.push({
      path,
      symbol: name,
      kind,
      line: lineNumberAt(clean, index),
    });
  };

  let m: RegExpExecArray | null;

  // export [async] function[* ] name
  const fnRe = /^[ \t]*export[ \t]+(?:async[ \t]+)?function\b(?:\s*\*)?\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = fnRe.exec(clean)) !== null) {
    push(m[1] ?? '', 'function', m.index);
  }

  // export const/let/var name
  const varRe = /^[ \t]*export[ \t]+(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)/gm;
  while ((m = varRe.exec(clean)) !== null) {
    push(m[1] ?? '', 'const', m.index);
  }

  // export [abstract] class Name
  const clsRe = /^[ \t]*export[ \t]+(?:abstract[ \t]+)?class[ \t]+([A-Za-z_$][\w$]*)/gm;
  while ((m = clsRe.exec(clean)) !== null) {
    push(m[1] ?? '', 'class', m.index);
  }

  // export interface Name / export type Name / export enum Name
  const typeRe = /^[ \t]*export[ \t]+(?:declare[ \t]+)?(interface|type|enum)[ \t]+([A-Za-z_$][\w$]*)/gm;
  while ((m = typeRe.exec(clean)) !== null) {
    const kind = (m[1] as 'interface' | 'type' | 'enum') ?? 'type';
    push(m[2] ?? '', kind, m.index);
  }

  // export default ...
  const defRe = /^[ \t]*export[ \t]+default\b/gm;
  if ((m = defRe.exec(clean)) !== null) {
    push('default', 'default', m.index);
  }

  // export { foo, bar as baz } (only when NOT followed by from)
  const blockRe = /^[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]+)\}(?![ \t]*from\b)/gm;
  while ((m = blockRe.exec(clean)) !== null) {
    const items = (m[1] ?? '').split(',');
    for (const item of items) {
      const cleaned = item.trim().replace(/^type[ \t]+/, '');
      if (!cleaned) continue;
      const parts = cleaned.split(/\s+as\s+/);
      const exportedName = (parts[1] ?? parts[0] ?? '').trim();
      if (exportedName) {
        push(exportedName, 'const', m.index);
      }
    }
  }

  return exports;
}

interface ImportedBindingUsage {
  wildcardTargets: Set<string>;
  namedByTarget: Map<string, Set<string>>;
}

function collectImportedSymbols(
  sourceMap: Map<string, string>,
  report: AnalysisReport
): ImportedBindingUsage {
  const allFileSet = new Set(report.graph.nodes.map((n) => n.path));
  const wildcardTargets = new Set<string>();
  const namedByTarget = new Map<string, Set<string>>();

  const addNamed = (target: string, symbol: string) => {
    if (!namedByTarget.has(target)) {
      namedByTarget.set(target, new Set());
    }
    namedByTarget.get(target)!.add(symbol);
  };

  for (const node of report.graph.nodes) {
    if (node.language !== 'javascript' && node.language !== 'typescript') continue;
    const raw = sourceMap.get(node.path);
    if (!raw) {
      // If source text is absent, fall back conservatively to marking resolved imports wildcard-used
      for (const target of node.resolvedImports) {
        wildcardTargets.add(target);
      }
      continue;
    }

    // Preserve string quotes for `from '...'` while stripping comments
    const withoutComments = raw
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));

    let m: RegExpExecArray | null;

    // 1. Standard static imports: import <clause> from 'specifier'
    const importRe =
      /(?:^|[;\n}])\s*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"\n]+)['"]/g;
    while ((m = importRe.exec(withoutComments)) !== null) {
      const clause = (m[1] ?? '').trim();
      const spec = (m[2] ?? '').trim();
      const { resolved } = resolveImportSpecifier(node.path, spec, allFileSet, node.language);
      if (!resolved) continue;

      if (/\*\s+as\s+[A-Za-z_$]/.test(clause)) {
        wildcardTargets.add(resolved);
      }

      const braceMatch = clause.match(/\{([\s\S]*?)\}/);
      if (braceMatch) {
        const inner = braceMatch[1] ?? '';
        for (const item of inner.split(',')) {
          const cleanItem = item.trim().replace(/^type\s+/, '');
          if (!cleanItem) continue;
          const original = cleanItem.split(/\s+as\s+/)[0]?.trim();
          if (original) {
            if (original === 'default') addNamed(resolved, 'default');
            else addNamed(resolved, original);
          }
        }
      }

      const beforeBrace = clause.replace(/\{[\s\S]*?\}/, '').replace(/,\s*$/, '').trim();
      if (beforeBrace && !beforeBrace.startsWith('*') && /^[A-Za-z_$][\w$]*$/.test(beforeBrace)) {
        addNamed(resolved, 'default');
      }
    }

    // 2. Re-exports from another module: export { a, b as c } from 'spec' / export * from 'spec'
    const reExportRe =
      /(?:^|[;\n}])\s*export\s+(?:type\s+)?(\*(?:\s+as\s+[A-Za-z0-9_$]+)?|\{[^}]*\})\s+from\s+['"]([^'"\n]+)['"]/g;
    while ((m = reExportRe.exec(withoutComments)) !== null) {
      const clause = (m[1] ?? '').trim();
      const spec = (m[2] ?? '').trim();
      const { resolved } = resolveImportSpecifier(node.path, spec, allFileSet, node.language);
      if (!resolved) continue;
      if (clause.startsWith('*')) {
        wildcardTargets.add(resolved);
      } else {
        const inner = clause.replace(/^\{|\}$/g, '');
        for (const item of inner.split(',')) {
          const cleanItem = item.trim().replace(/^type\s+/, '');
          if (!cleanItem) continue;
          const original = cleanItem.split(/\s+as\s+/)[0]?.trim();
          if (original) addNamed(resolved, original);
        }
      }
    }

    // 3. Dynamic import(...) and require(...) conservatively mark wildcard used
    const dynOrReqRe = /(?:^|[^\w$.])(?:import|require)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
    while ((m = dynOrReqRe.exec(withoutComments)) !== null) {
      const spec = (m[1] ?? '').trim();
      const { resolved } = resolveImportSpecifier(node.path, spec, allFileSet, node.language);
      if (resolved) {
        wildcardTargets.add(resolved);
      }
    }

    // 4. Side-effect imports mark module used
    const sideRe = /(?:^|[;\n}])\s*import\s+['"]([^'"\n]+)['"]/g;
    while ((m = sideRe.exec(withoutComments)) !== null) {
      const spec = (m[1] ?? '').trim();
      const { resolved } = resolveImportSpecifier(node.path, spec, allFileSet, node.language);
      if (resolved) {
        wildcardTargets.add(resolved);
      }
    }
  }

  return { wildcardTargets, namedByTarget };
}

export function analyzeKnipLite(
  report: AnalysisReport,
  overrideSourceMap?: Map<string, string>,
  overridePackageJson?: string | null,
  overrideAuxiliaryFiles?: Map<string, string>
): KnipLiteReport {
  const sourceMap = overrideSourceMap ?? getReportSourceMap(report);
  const auxMap = overrideAuxiliaryFiles ?? getReportAuxiliaryFiles(report);
  const rawPkgJson =
    overridePackageJson !== undefined ? overridePackageJson : getReportPackageJson(report);

  const { wildcardTargets, namedByTarget } = collectImportedSymbols(sourceMap, report);

  const unusedExports: ExportedSymbol[] = [];
  let totalExportsChecked = 0;

  for (const node of report.graph.nodes) {
    if (node.language !== 'javascript' && node.language !== 'typescript') continue;
    if (
      node.roles.includes('entry') ||
      isNamedEntryPoint(node.path) ||
      isTestFile(node.path) ||
      isConfigFile(node.path) ||
      isDeclarationFile(node.path) ||
      isBarrelFile(node)
    ) {
      continue;
    }

    const content = sourceMap.get(node.path);
    if (!content) continue;

    const exports = extractJsTsExports(node.path, content);
    totalExportsChecked += exports.length;

    if (wildcardTargets.has(node.path)) {
      continue;
    }

    const usedNames = namedByTarget.get(node.path);
    for (const exp of exports) {
      if (!usedNames || !usedNames.has(exp.symbol)) {
        unusedExports.push(exp);
      }
    }
  }

  unusedExports.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);

  // Package.json audit
  let packageManifestFound = false;
  let packageName: string | null = null;
  const declaredDependencies: PackageDependencyItem[] = [];
  const unusedDependencies: PackageDependencyItem[] = [];
  const unusedDevDependencies: PackageDependencyItem[] = [];
  const unlistedPackages: Array<{ name: string; count: number }> = [];

  const externalCountMap = new Map(report.graph.externalPackages.map((p) => [p.name, p.count]));

  if (rawPkgJson) {
    try {
      const parsedJson: unknown = JSON.parse(rawPkgJson);
      const parsedPkg = PackageJsonSchema.safeParse(parsedJson);
      if (parsedPkg.success) {
        packageManifestFound = true;
        packageName = parsedPkg.data.name ?? null;
        const scripts = parsedPkg.data.scripts ?? {};
        const deps = parsedPkg.data.dependencies ?? {};
        const devDeps = parsedPkg.data.devDependencies ?? {};
        const peerDeps = parsedPkg.data.peerDependencies ?? {};
        const declaredSet = new Set<string>([
          ...Object.keys(deps),
          ...Object.keys(devDeps),
          ...Object.keys(peerDeps),
        ]);
        const secondaryUsageMap = collectSecondaryDependencyUsages(
          declaredSet,
          scripts,
          sourceMap,
          auxMap
        );
        if (packageName) declaredSet.add(packageName);

        for (const [name, version] of Object.entries(deps)) {
          const importCount = externalCountMap.get(name) ?? 0;
          const secondaryReason = secondaryUsageMap.get(name) ?? null;
          const usageReason = importCount > 0 ? 'imports' : secondaryReason;
          const item: PackageDependencyItem = {
            name,
            declaredVersion: version,
            section: 'dependencies',
            importCount,
            isLikelyTooling: isLikelyToolingPackage(name),
            usageReason,
          };
          declaredDependencies.push(item);
          if (importCount === 0 && !secondaryReason) {
            unusedDependencies.push(item);
          }
        }

        for (const [name, version] of Object.entries(devDeps)) {
          const importCount = externalCountMap.get(name) ?? 0;
          const secondaryReason = secondaryUsageMap.get(name) ?? null;
          const usageReason = importCount > 0 ? 'imports' : secondaryReason;
          const item: PackageDependencyItem = {
            name,
            declaredVersion: version,
            section: 'devDependencies',
            importCount,
            isLikelyTooling: isLikelyToolingPackage(name),
            usageReason,
          };
          declaredDependencies.push(item);
          if (importCount === 0 && !secondaryReason && !item.isLikelyTooling) {
            unusedDevDependencies.push(item);
          }
        }

        for (const ext of report.graph.externalPackages) {
          if (!declaredSet.has(ext.name)) {
            unlistedPackages.push(ext);
          }
        }
      }
    } catch {
      // Malformed package.json ignored safely
    }
  }

  return {
    unusedExports,
    totalExportsChecked,
    packageManifestFound,
    packageName,
    declaredDependencies,
    unusedDependencies,
    unusedDevDependencies,
    unlistedPackages,
    heuristicNotes: [
      'Heuristic check only: unused exports use static lexical import matching across analyzed files (up to 400). Entry points, test files, barrels, and wildcard/dynamic imports are excluded to reduce false positives.',
      'Unused dependency audit scans JS/TS imports plus package.json scripts, CSS @import/@plugin rules, and vite/tailwind/postcss/eslint config files, but dynamic requires, workspace binaries, or monorepo hoists can still hide usage — verify before uninstalling.',
    ],
  };
}
