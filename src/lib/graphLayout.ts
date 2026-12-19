import type { DependencyGraph, RiskScore } from '../analyzer/types';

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

export interface GraphLayoutOptions {
  targetAspect?: number;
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
 * Uses elliptical directory-grouped seeding, anisotropic horizontal repulsion/gravity,
 * and post-collision horizontal aspect scaling so graphs fill wide canvases cleanly.
 */
export function computeGraphLayout(
  graph: DependencyGraph,
  riskScores: RiskScore[],
  options?: GraphLayoutOptions
): ComputedLayout {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const count = graph.nodes.length;
  const riskByPath = new Map(riskScores.map((r) => [r.path, r.score]));

  const aspect = Math.max(1.0, Math.min(3.6, options?.targetAspect ?? 2.5));
  const scaleX = Math.sqrt(aspect);
  const scaleY = 1 / scaleX;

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
        ? spread * (0.45 + hashString(`${node.path}:r`) * 0.48)
        : spread * (0.28 + hashString(`${node.path}:r`) * 0.72);

    const score = riskByPath.get(node.path) ?? 0;
    const radius = Math.min(
      24,
      Math.max(7, Math.round((6 + Math.sqrt(Math.max(1, node.loc)) * 1.1) * 10) / 10)
    );

    return {
      id: node.path,
      x: Math.cos(baseAngle + jitterAngle) * dist * scaleX,
      y: Math.sin(baseAngle + jitterAngle) * dist * scaleY,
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
    return { nodes: [], layoutMs: 0, width: spread * 2 * scaleX, height: spread * 2 * scaleY };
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

  // Adaptive parameters: wider horizontal spread & collision clearance for 9-80 nodes
  const iterations = count <= 25 ? 220 : count <= 80 ? 180 : count <= 220 ? 110 : 75;
  const repulsion = count <= 25 ? 8400 : count <= 80 ? 6800 : 3800;
  const idealEdgeLen = count <= 25 ? 175 : count <= 80 ? 155 : 105;
  const springK = count <= 80 ? 0.034 : 0.042;
  const gravity = count <= 25 ? 0.013 : count <= 80 ? 0.015 : 0.022;
  const gravityX = gravity / (aspect * 1.15);
  const gravityY = gravity * Math.max(1.0, Math.sqrt(aspect) * 0.78);
  const horizRepulseBoost = 1 + (aspect - 1) * 0.42;
  const damping = 0.84;

  for (let step = 0; step < iterations; step += 1) {
    const temp = 1 - step / iterations;

    const maxDistSq = (idealEdgeLen * 6.5) ** 2;
    for (let i = 0; i < count; i += 1) {
      const a = nodes[i]!;
      for (let j = i + 1; j < count; j += 1) {
        const b = nodes[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq > maxDistSq && count > 90) continue;
        if (distSq < 1) {
          dx = (hashString(`${a.id}:${j}`) - 0.5) * 4;
          dy = (hashString(`${b.id}:${i}`) - 0.5) * 4;
          distSq = Math.max(1, dx * dx + dy * dy);
        }
        const minSep = a.radius + b.radius + (count <= 80 ? 48 : 24);
        const dist = Math.sqrt(distSq);
        let force = repulsion / distSq;
        if (dist < minSep) {
          force += (minSep - dist) * 0.55;
        }
        const fx = (dx / dist) * force * horizRepulseBoost;
        const fy = (dy / dist) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }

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

    const maxStep = 28 * (0.35 + temp * 0.65);
    for (let i = 0; i < count; i += 1) {
      const n = nodes[i]!;
      n.vx -= n.x * gravityX;
      n.vy -= n.y * gravityY;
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

  // Final collision-avoidance pass accounting for node body + label clearance
  const extraClearance = count <= 80 ? 34 : 18;
  for (let pass = 0; pass < 6; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const a = nodes[i]!;
      for (let j = i + 1; j < count; j += 1) {
        const b = nodes[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 0.5) {
          dx = 1;
          dy = 0.5;
          dist = Math.hypot(dx, dy);
        }
        const minSep = a.radius + b.radius + extraClearance;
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

  // Measure bounds and gently stretch horizontally (>= 1.0) to match landscape canvas aspect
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

  const rawSpanX = Math.max(1, maxX - minX);
  const rawSpanY = Math.max(1, maxY - minY);
  const currentRatio = rawSpanX / rawSpanY;
  if (aspect > 1.15 && currentRatio < aspect * 0.96) {
    const stretchX = Math.min(3.8, Math.max(1, aspect / currentRatio));
    const midX = (minX + maxX) / 2;
    for (const n of nodes) {
      n.x = midX + (n.x - midX) * stretchX;
    }
  } else if (currentRatio > aspect * 1.04) {
    const stretchY = Math.min(2.2, Math.max(1, currentRatio / aspect));
    const midY = (minY + maxY) / 2;
    for (const n of nodes) {
      n.y = midY + (n.y - midY) * stretchY;
    }
  }

  minX = Infinity;
  maxX = -Infinity;
  minY = Infinity;
  maxY = -Infinity;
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
    width: Math.max(300, maxX - minX + 120),
    height: Math.max(240, maxY - minY + 100),
  };
}
