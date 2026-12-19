import {
  RISK_WEIGHTS,
  type FileMetrics,
  type RiskLevel,
  type RiskScore,
} from './types';

function classifyRisk(score: number): RiskLevel {
  if (score >= 65) return 'high';
  if (score >= 35) return 'medium';
  return 'low';
}

function normalizeValue(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.min(1, value / max);
}

/**
 * Computes a normalized 0-100 risk heuristic per file using:
 * - Branch complexity: 35%
 * - Centrality (in-degree): 30%
 * - Size (LOC): 20%
 * - Out-degree (coupling): 15%
 *
 * Normalized relative to the maximum value in the analyzed repository so scores
 * highlight relative hotspots. This is a heuristic, not a defect prediction.
 */
export function computeRiskScores(nodes: FileMetrics[]): RiskScore[] {
  if (nodes.length === 0) return [];

  let maxComplexity = 0;
  let maxInDegree = 0;
  let maxLoc = 0;
  let maxOutDegree = 0;

  for (const node of nodes) {
    if (node.complexity > maxComplexity) maxComplexity = node.complexity;
    if (node.inDegree > maxInDegree) maxInDegree = node.inDegree;
    if (node.loc > maxLoc) maxLoc = node.loc;
    if (node.outDegree > maxOutDegree) maxOutDegree = node.outDegree;
  }

  const scores: RiskScore[] = nodes.map((node) => {
    const rawComplexity = normalizeValue(node.complexity, maxComplexity);
    const rawCentrality = normalizeValue(node.inDegree, maxInDegree);
    const rawSize = normalizeValue(node.loc, maxLoc);
    const rawOutDegree = normalizeValue(node.outDegree, maxOutDegree);

    const complexityPoints = Math.round(rawComplexity * RISK_WEIGHTS.complexity * 100);
    const centralityPoints = Math.round(rawCentrality * RISK_WEIGHTS.centrality * 100);
    const sizePoints = Math.round(rawSize * RISK_WEIGHTS.size * 100);
    const outDegreePoints = Math.round(rawOutDegree * RISK_WEIGHTS.outDegree * 100);

    const score = Math.min(
      100,
      complexityPoints + centralityPoints + sizePoints + outDegreePoints
    );

    return {
      path: node.path,
      score,
      level: classifyRisk(score),
      breakdown: {
        complexity: complexityPoints,
        centrality: centralityPoints,
        size: sizePoints,
        outDegree: outDegreePoints,
        rawComplexity,
        rawCentrality,
        rawSize,
        rawOutDegree,
      },
    };
  });

  return scores.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}
