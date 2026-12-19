import type { DependencyGraph, RiskScore } from '../analyzer';

export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  inDegree: number;
  outDegree: number;
  score: number;
  isCycleMember: boolean;
}

export interface ComputedLayout {
  nodes: LayoutNode[];
  layoutMs: number;
  width: number;
  height: number;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/**
 * Deterministic force-directed layout tuned for 8 to 400+ nodes.
 * Uses directory-grouped radial seeding plus bounded cooling iterations so layout
 * settles rapidly without per-frame React re-renders.
 */
export function computeGraphLayout(
  graph: DependencyGraph,
  riskScores: RiskScore[]
): ComputedLayout {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const count = graph.nodes.length;
  const riskByPath = new Map(riskScores.map((r) => [r.path, r.score]));

  const areaScale = Math.max(1, Math.sqrt(count / 12));
  const spread = 240 * areaScale;

  // Group files by top-level directory for initial angular clustering
  const groups = new Map<string, number>();
  let groupCount = 0;
  for (const n of graph.nodes) {
    const slash = n.path.indexOf('/');
    const group = slash === -1 ? '(root)' : n.path.slice(0, slash);
    if (!groups.has(group)) {
      groups.set(group, groupCount);
      groupCount += 1;
    }
  }

  const nodes: LayoutNode[] = graph.nodes.map((node) => {
    const slash = node.path.indexOf('/');
    const group = slash === -1 ? '(root)' : node.path.slice(0, slash);
    const groupIdx = groups.get(group) ?? 0;
    const baseAngle = groupCount > 1 ? (groupIdx / groupCount) * Math.PI * 2 : 0;
    const jitterAngle = (hashString(node.path) - 0.5) * (Math.PI * 2 / Math.max(2, groupCount)) * 0.85;
    const dist =
      count <= 12
        ? spread * (0.42 + hashString(`${node.path}:r`) * 0.45)
        : spread * (0.28 + hashString(`${node.path}:r`) * 0.72);

    const score = riskByPath.get(node.path) ?? 0;
    const radius = Math.min(22, Math.max(7, 7 + Math.sqrt(node.inDegree * 3.5 + node.loc / 45)));

    return {
      id: node.path,
      x: Math.cos(baseAngle + jitterAngle) * dist,
      y: Math.sin(baseAngle + jitterAngle) * dist,
      vx: 0,
      vy: 0,
      radius,
      inDegree: node.inDegree,
      outDegree: node.outDegree,
      score,
      isCycleMember: node.isCycleMember,
    };
  });

  if (count === 0) {
    return { nodes: [], layoutMs: 0, width: spread * 2, height: spread * 2 };
  }

  if (count === 1) {
    nodes[0]!.x = 0;
    nodes[0]!.y = 0;
    return { nodes, layoutMs: 0, width: 400, height: 300 };
  }

  const indexById = new Map<string, number>();
  nodes.forEach((n, idx) => indexById.set(n.id, idx));

  const edgePairs: Array<[number, number]> = [];
  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue;
    const s = indexById.get(edge.source);
    const t = indexById.get(edge.target);
    if (s !== undefined && t !== undefined) {
      edgePairs.push([s, t]);
    }
  }

  // Adaptive iteration budget keeps 200-400 node graphs under ~45ms
  const iterations = count <= 25 ? 200 : count <= 100 ? 140 : count <= 250 ? 90 : 60;
  const repulsion = count <= 25 ? 5200 : count <= 120 ? 3800 : 2800;
  const idealEdgeLen = count <= 25 ? 145 : count <= 120 ? 110 : 88;
  const springK = 0.045;
  const gravity = count <= 25 ? 0.018 : 0.025;
  const damping = 0.84;

  for (let step = 0; step < iterations; step += 1) {
    const temp = 1 - step / iterations;

    // Pairwise repulsion (capped distance check speeds up dense large graphs)
    const maxDistSq = (idealEdgeLen * 5) ** 2;
    for (let i = 0; i < count; i += 1) {
      const a = nodes[i]!;
      for (let j = i + 1; j < count; j += 1) {
        const b = nodes[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq > maxDistSq && count > 80) continue;
        if (distSq < 1) {
          dx = (hashString(`${a.id}:${j}`) - 0.5) * 2;
          dy = (hashString(`${b.id}:${i}`) - 0.5) * 2;
          distSq = Math.max(1, dx * dx + dy * dy);
        }
        const minSep = a.radius + b.radius + 26;
        const dist = Math.sqrt(distSq);
        let force = repulsion / distSq;
        if (dist < minSep) {
          force += (minSep - dist) * 0.4;
        }
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }

    // Spring attraction along resolved imports
    for (let e = 0; e < edgePairs.length; e += 1) {
      const [si, ti] = edgePairs[e]!;
      const s = nodes[si]!;
      const t = nodes[ti]!;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const force = (dist - idealEdgeLen) * springK;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      s.vx += fx;
      s.vy += fy;
      t.vx -= fx;
      t.vy -= fy;
    }

    // Center gravity and velocity integration
    const maxStep = 24 * (0.35 + temp * 0.65);
    for (let i = 0; i < count; i += 1) {
      const n = nodes[i]!;
      n.vx -= n.x * gravity;
      n.vy -= n.y * gravity;
      n.vx *= damping;
      n.vy *= damping;

      const speed = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
      if (speed > maxStep) {
        n.vx = (n.vx / speed) * maxStep;
        n.vy = (n.vy / speed) * maxStep;
      }
      n.x += n.vx;
      n.y += n.vy;
    }
  }

  // Final overlap-resolution pass so no two nodes sit directly on top of each other
  for (let pass = 0; pass < 3; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const a = nodes[i]!;
      for (let j = i + 1; j < count; j += 1) {
        const b = nodes[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(0.5, Math.sqrt(dx * dx + dy * dy));
        const minSep = a.radius + b.radius + 14;
        if (dist < minSep) {
          const push = (minSep - dist) * 0.5;
          const px = (dx / dist) * push;
          const py = (dy / dist) * push;
          a.x -= px;
          a.y -= py;
          b.x += px;
          b.y += py;
        }
      }
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.radius);
    maxX = Math.max(maxX, n.x + n.radius);
    minY = Math.min(minY, n.y - n.radius);
    maxY = Math.max(maxY, n.y + n.radius);
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  for (const n of nodes) {
    n.x -= cx;
    n.y -= cy;
    n.vx = 0;
    n.vy = 0;
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    nodes,
    layoutMs: Math.round((t1 - t0) * 10) / 10,
    width: Math.max(300, maxX - minX + 100),
    height: Math.max(240, maxY - minY + 100),
  };
}
