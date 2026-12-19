import { describe, expect, it } from 'vitest';
import { buildAnalysisReport, type SourceFile } from '../analyzer';
import { computeGraphLayout } from './graphLayout';

function makeFixture(count: number): SourceFile[] {
  return Array.from({ length: count }, (_, i) => {
    const deps: string[] = [];
    if (i > 0) deps.push(`./mod${i - 1}`);
    if (i > 3 && i % 3 === 0) deps.push(`./mod${i - 3}`);
    if (i === 1 && count > 2) deps.push('./mod2');
    const dir = i % 4 === 0 ? 'core' : i % 4 === 1 ? 'ui' : i % 4 === 2 ? 'api' : 'utils';
    const content =
      deps.map((d) => `import { fn } from '${d.replace('./', '../' + dir + '/')}';`).join('\n') +
      `\nexport function f${i}(x: number) { if (x > 0) return x; return 0; }\n`;
    return {
      path: `src/${dir}/mod${i}.ts`,
      content,
      sizeBytes: content.length,
      language: 'typescript',
    };
  });
}

describe('computeGraphLayout', () => {
  it.each([9, 27, 60, 200])(
    'produces non-overlapping, landscape-filled layout for %i nodes',
    (count) => {
      const files = makeFixture(count);
      const report = buildAnalysisReport({
        repo: {
          owner: 'test',
          name: `fixture-${count}`,
          fullName: `test/fixture-${count}`,
          description: null,
          defaultBranch: 'main',
          analyzedBranch: 'main',
          url: `https://github.com/test/fixture-${count}`,
          isSample: true,
          stars: null,
          language: 'TypeScript',
          sizeKb: count,
          updatedAt: null,
        },
        files,
        totalTreeFiles: count,
        skipped: [],
        notices: [],
        isPartial: false,
      });

      const layout = computeGraphLayout(report.graph, report.riskScores, { targetAspect: 3.0 });
      expect(layout.nodes).toHaveLength(count);
      expect(layout.layoutMs).toBeLessThan(400);

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const n of layout.nodes) {
        expect(Number.isFinite(n.x)).toBe(true);
        expect(Number.isFinite(n.y)).toBe(true);
        expect(n.radius).toBeGreaterThanOrEqual(7);
        minX = Math.min(minX, n.x - n.radius);
        maxX = Math.max(maxX, n.x + n.radius);
        minY = Math.min(minY, n.y - n.radius);
        maxY = Math.max(maxY, n.y + n.radius);
      }

      const spanX = maxX - minX;
      const spanY = Math.max(1, maxY - minY);
      expect(spanX / spanY).toBeGreaterThanOrEqual(2.55);
      expect(spanX / spanY).toBeLessThanOrEqual(3.45);

      // Verify zero node-body overlaps after collision pass
      let overlaps = 0;
      for (let i = 0; i < layout.nodes.length; i += 1) {
        const a = layout.nodes[i]!;
        for (let j = i + 1; j < layout.nodes.length; j += 1) {
          const b = layout.nodes[j]!;
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          if (dist < a.radius + b.radius + 4) {
            overlaps += 1;
          }
        }
      }
      expect(overlaps).toBe(0);
    }
  );
});
