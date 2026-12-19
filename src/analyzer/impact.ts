import type { DependencyGraph, RiskLevel, RiskScore } from './types';

export interface ImpactDependent {
  path: string;
  depth: number;
  riskScore: number;
  riskLevel: RiskLevel;
}

export interface ImpactAnalysis {
  targetPath: string;
  affectedCount: number;
  directCount: number;
  transitiveCount: number;
  highRiskAffectedCount: number;
  dependents: ImpactDependent[];
}

/**
 * Computes transitive reverse-dependency impact for a given file:
 * "If I change `targetPath`, which files directly or transitively import it?"
 * Results are ranked by risk score descending, then hop depth ascending.
 */
export function computeImpactAnalysis(
  targetPath: string,
  graph: DependencyGraph,
  riskScores: RiskScore[]
): ImpactAnalysis {
  const reverseAdj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    reverseAdj.set(node.path, []);
  }
  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue;
    const list = reverseAdj.get(edge.target);
    if (list) {
      list.push(edge.source);
    }
  }
  for (const list of reverseAdj.values()) {
    list.sort();
  }

  const riskByPath = new Map(riskScores.map((r) => [r.path, r]));
  const depthMap = new Map<string, number>();
  const queue: Array<{ path: string; depth: number }> = [{ path: targetPath, depth: 0 }];
  const visited = new Set<string>([targetPath]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const dependents = reverseAdj.get(current.path) ?? [];
    for (const dep of dependents) {
      if (visited.has(dep)) continue;
      visited.add(dep);
      const nextDepth = current.depth + 1;
      depthMap.set(dep, nextDepth);
      queue.push({ path: dep, depth: nextDepth });
    }
  }

  const dependents: ImpactDependent[] = [];
  let directCount = 0;
  let highRiskAffectedCount = 0;

  for (const [path, depth] of depthMap.entries()) {
    const risk = riskByPath.get(path);
    const riskScore = risk?.score ?? 0;
    const riskLevel = risk?.level ?? 'low';
    if (depth === 1) directCount += 1;
    if (riskLevel === 'high') highRiskAffectedCount += 1;
    dependents.push({ path, depth, riskScore, riskLevel });
  }

  dependents.sort(
    (a, b) => b.riskScore - a.riskScore || a.depth - b.depth || a.path.localeCompare(b.path)
  );

  return {
    targetPath,
    affectedCount: dependents.length,
    directCount,
    transitiveCount: dependents.length - directCount,
    highRiskAffectedCount,
    dependents,
  };
}

/**
 * Finds the shortest directed dependency path (`fromPath -> ... -> toPath`)
 * following resolved import edges. Returns `null` if no path exists.
 */
export function findShortestDependencyPath(
  fromPath: string,
  toPath: string,
  graph: DependencyGraph
): string[] | null {
  const nodeSet = new Set(graph.nodes.map((n) => n.path));
  if (!nodeSet.has(fromPath) || !nodeSet.has(toPath)) return null;
  if (fromPath === toPath) return [fromPath];

  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    adj.set(node.path, []);
  }
  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue;
    adj.get(edge.source)?.push(edge.target);
  }
  for (const list of adj.values()) {
    list.sort();
  }

  const visited = new Set<string>([fromPath]);
  const parent = new Map<string, string>();
  const queue: string[] = [fromPath];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const neighbors = adj.get(current) ?? [];
    for (const next of neighbors) {
      if (visited.has(next)) continue;
      visited.add(next);
      parent.set(next, current);
      if (next === toPath) {
        const path: string[] = [toPath];
        let cursor: string | undefined = toPath;
        while (cursor && cursor !== fromPath) {
          cursor = parent.get(cursor);
          if (cursor) path.push(cursor);
        }
        return path.reverse();
      }
      queue.push(next);
    }
  }

  return null;
}
