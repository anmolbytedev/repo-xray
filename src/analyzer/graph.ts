import type {
  CycleGroup,
  DeadCodeCandidate,
  DependencyEdge,
  DependencyGraph,
  FileMetrics,
  FileRole,
  OnboardingStep,
  SourceFile,
} from './types';
import { parseSourceFile } from './parse';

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

function extractPackageRoot(specifier: string, isPython: boolean): string {
  if (isPython) {
    return specifier.split('.')[0] ?? specifier;
  }
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0] ?? specifier;
}

export function resolveImportSpecifier(
  fromPath: string,
  specifier: string,
  allFiles: Set<string>,
  language: 'javascript' | 'typescript' | 'python'
): { resolved: string | null; isExternal: boolean } {
  const cleanSpec = specifier.split('?')[0]?.split('#')[0]?.trim() ?? '';
  if (!cleanSpec) return { resolved: null, isExternal: false };

  if (language === 'python') {
    return resolvePythonImport(fromPath, cleanSpec, allFiles);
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
  return (
    /(?:^|\/)(?:__tests__|tests?|spec|e2e|cypress|playwright)\//.test(lower) ||
    /\.(?:test|spec)\.[a-z]+$/.test(lower) ||
    /(?:^|\/)test_[^/]+\.py$/.test(lower) ||
    /_test\.py$/.test(lower) ||
    /(?:^|\/)conftest\.py$/.test(lower)
  );
}

export function isConfigFile(filePath: string): boolean {
  const base = basename(filePath).toLowerCase();
  return (
    /^(?:vite|vitest|webpack|rollup|esbuild|jest|babel|eslint|prettier|tailwind|postcss|next|nuxt|svelte|astro|tsconfig|jsconfig|drizzle|playwright|cypress)\.config\.[a-z]+$/.test(
      base
    ) ||
    /^(?:setup|settings|wsgi|asgi|gunicorn|celery|alembic|env)\.py$/.test(base) ||
    /^\.[a-z]+rc\.[a-z]+$/.test(base) ||
    base === 'vite-env.d.ts'
  );
}

export function isDeclarationFile(filePath: string): boolean {
  return /\.d\.[cm]?ts$/i.test(filePath);
}

export function isNamedEntryPoint(filePath: string): boolean {
  const base = basename(filePath).toLowerCase();
  const s = stem(filePath).toLowerCase();
  if (isTestFile(filePath) || isConfigFile(filePath)) return false;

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
  const isIndex = /^index\.[a-z]+$/.test(base);
  const reExportCount = node.imports.filter((i) => i.kind === 're-export').length;
  if (isIndex && reExportCount > 0 && node.functions === 0 && node.classes === 0) {
    return true;
  }
  if (reExportCount >= 2 && node.loc <= 40 && node.functions === 0 && node.classes === 0) {
    return true;
  }
  return false;
}

export function buildDependencyGraph(files: SourceFile[]): {
  graph: DependencyGraph;
  cycles: CycleGroup[];
  entryPoints: string[];
  deadCodeCandidates: DeadCodeCandidate[];
  onboardingOrder: OnboardingStep[];
} {
  const allFileSet = new Set(files.map((f) => f.path));
  const nodeMap = new Map<string, FileMetrics>();
  const adjacency = new Map<string, string[]>();
  const reverseAdj = new Map<string, string[]>();
  const edges: DependencyEdge[] = [];
  const edgeKeys = new Set<string>();
  const externalCounts = new Map<string, number>();

  for (const file of files) {
    const parsed = parseSourceFile(file.path, file.content, file.language);
    const resolvedImports: string[] = [];
    const externalImports: string[] = [];
    const unresolvedImports: string[] = [];
    const resolvedSet = new Set<string>();

    for (const imp of parsed.imports) {
      const { resolved, isExternal } = resolveImportSpecifier(
        file.path,
        imp.specifier,
        allFileSet,
        file.language
      );

      if (resolved) {
        if (!resolvedSet.has(resolved)) {
          resolvedSet.add(resolved);
          resolvedImports.push(resolved);
        }
        const edgeKey = `${file.path}->${resolved}`;
        if (!edgeKeys.has(edgeKey)) {
          edgeKeys.add(edgeKey);
          edges.push({ source: file.path, target: resolved, kind: imp.kind });
        }
      } else if (isExternal) {
        const pkg = extractPackageRoot(imp.specifier, file.language === 'python');
        externalImports.push(imp.specifier);
        externalCounts.set(pkg, (externalCounts.get(pkg) ?? 0) + 1);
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

  // Identify large unimported non-test files as likely entry points too
  const locValues = Array.from(nodeMap.values())
    .map((n) => n.loc)
    .sort((a, b) => a - b);
  const medianLoc = locValues.length > 0 ? (locValues[Math.floor(locValues.length / 2)] ?? 0) : 0;
  const largeEntryThreshold = Math.max(120, medianLoc * 2);

  const entryPoints: string[] = [];
  const deadCodeCandidates: DeadCodeCandidate[] = [];

  for (const id of nodeIds) {
    const node = nodeMap.get(id)!;
    const roles: FileRole[] = [];

    node.isCycleMember = cycleFileSet.has(id);

    const test = isTestFile(id);
    const config = isConfigFile(id);
    const decl = isDeclarationFile(id);
    const barrel = isBarrelFile(node);
    const namedEntry = isNamedEntryPoint(id);
    const largeRootUnimported =
      node.inDegree === 0 && !test && !config && !decl && !barrel && node.loc >= largeEntryThreshold;

    if (test) roles.push('test');
    if (config) roles.push('config');
    if (decl) roles.push('declaration');
    if (barrel) roles.push('barrel');
    if (namedEntry || largeRootUnimported) {
      roles.push('entry');
      entryPoints.push(id);
    }

    const isDeadCandidate =
      node.inDegree === 0 && !test && !config && !decl && !barrel && !namedEntry && !largeRootUnimported;

    if (isDeadCandidate) {
      roles.push('dead-candidate');
      deadCodeCandidates.push({
        path: id,
        loc: node.loc,
        complexity: node.complexity,
        language: node.language,
        reason:
          node.outDegree > 0
            ? `Nothing imports this file, though it imports ${node.outDegree} internal module${node.outDegree === 1 ? '' : 's'}.`
            : 'Nothing imports this file and it has no resolved internal imports.',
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

  return {
    graph: {
      nodes: nodeIds.map((id) => nodeMap.get(id)!),
      edges,
      externalPackages,
    },
    cycles,
    entryPoints,
    deadCodeCandidates,
    onboardingOrder,
  };
}

function computeOnboardingOrder(
  nodeMap: Map<string, FileMetrics>,
  adjacency: Map<string, string[]>,
  entryPoints: string[]
): OnboardingStep[] {
  const MAX_STEPS = 10;
  const visited = new Set<string>();
  const ordered: OnboardingStep[] = [];

  // Seed BFS with entry points sorted by out-degree descending so real orchestrators come first
  const seeds = [...entryPoints].sort((a, b) => {
    const na = nodeMap.get(a)!;
    const nb = nodeMap.get(b)!;
    return nb.outDegree - na.outDegree || nb.loc - na.loc || a.localeCompare(b);
  });

  // Fallback if repository has no detected entry points: start from highest in-degree files
  const fallbackSeeds =
    seeds.length > 0
      ? seeds
      : Array.from(nodeMap.values())
          .filter((n) => !isTestFile(n.path) && !isConfigFile(n.path))
          .sort((a, b) => b.inDegree - a.inDegree || b.loc - a.loc)
          .slice(0, 3)
          .map((n) => n.path);

  const queue: string[] = [];
  for (const seed of fallbackSeeds) {
    if (!visited.has(seed)) {
      visited.add(seed);
      queue.push(seed);
    }
  }

  while (queue.length > 0 && ordered.length < MAX_STEPS) {
    const current = queue.shift()!;
    const node = nodeMap.get(current);
    if (!node) continue;

    if (!isTestFile(current) && !isDeclarationFile(current)) {
      const isEntry = entryPoints.includes(current);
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
        reason = `Shared dependency imported by ${node.inDegree} files (${node.loc} LOC).`;
      } else if (node.isCycleMember) {
        reason = `Part of a circular dependency chain; inspect early to understand coupling.`;
      } else {
        reason = `Reachable from entry points; ${node.loc} LOC with complexity ${node.complexity}.`;
      }

      ordered.push({
        rank: ordered.length + 1,
        path: current,
        reason,
        role,
        inDegree: node.inDegree,
        loc: node.loc,
      });
    }

    // Traverse neighbors sorted by most-depended-upon (in-degree) first
    const neighbors = [...(adjacency.get(current) ?? [])].sort((a, b) => {
      const na = nodeMap.get(a);
      const nb = nodeMap.get(b);
      return (nb?.inDegree ?? 0) - (na?.inDegree ?? 0) || (nb?.complexity ?? 0) - (na?.complexity ?? 0) || a.localeCompare(b);
    });

    for (const next of neighbors) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  // If fewer than MAX_STEPS reachable from entry points, fill with remaining highest in-degree files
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
            ? `Imported by ${node.inDegree} file${node.inDegree === 1 ? '' : 's'} outside the main entry path.`
            : `Standalone module (${node.loc} LOC) with no inbound links.`,
        role: node.inDegree >= 2 ? 'hub' : 'core',
        inDegree: node.inDegree,
        loc: node.loc,
      });
    }
  }

  return ordered;
}
