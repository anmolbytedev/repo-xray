import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { analyzeSampleRepo } from '../analyzer/report';
import { shortFileName } from '../lib/format';
import { computeGraphLayout, type LayoutNode } from '../lib/graphLayout';
import { riskFromPalette, useCanvasPalette } from '../lib/theme';

export function MiniSamplePreview({ onOpenSample }: { onOpenSample: (focusPath?: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 560, height: 320 });
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const palette = useCanvasPalette();

  const sampleReport = useMemo(() => analyzeSampleRepo(), []);
  const targetAspect =
    size.width < 420
      ? 1.2
      : Math.max(1.4, Math.min(2.2, Math.round((size.width / Math.max(220, size.height)) * 5) / 5));

  const layout = useMemo(
    () =>
      computeGraphLayout(sampleReport.graph, sampleReport.riskScores, {
        targetAspect,
      }),
    [sampleReport, targetAspect]
  );

  const riskByPath = useMemo(
    () => new Map(sampleReport.riskScores.map((r) => [r.path, r])),
    [sampleReport.riskScores]
  );

  const nodeByPath = useMemo(
    () => new Map(sampleReport.graph.nodes.map((n) => [n.path, n])),
    [sampleReport.graph.nodes]
  );

  const topRisk = sampleReport.riskScores[0];

  const fitTransform = useMemo(() => {
    const nodes = layout.nodes;
    if (nodes.length === 0) return { cx: 0, cy: 0, zoom: 1 };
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
    const spanX = Math.max(120, maxX - minX);
    const spanY = Math.max(100, maxY - minY);
    // Reserve generous horizontal & bottom label margins so edge labels never clip
    const horizPad = size.width < 420 ? 52 : 66;
    const topPad = 18;
    const bottomPad = 34;
    const availW = Math.max(80, size.width - horizPad * 2);
    const availH = Math.max(80, size.height - topPad - bottomPad);
    const zoom = Math.min(
      1.65,
      Math.max(0.32, Math.min(availW / spanX, availH / spanY))
    );
    const verticalOffset = (bottomPad - topPad) / (2 * zoom);
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 + verticalOffset, zoom };
  }, [layout.nodes, size]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setSize({ width: rect.width, height: rect.height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = size.width;
    const h = size.height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = palette.grid;
    for (let gx = 16; gx < w; gx += 28) {
      for (let gy = 16; gy < h; gy += 28) {
        ctx.fillRect(gx, gy, 1.2, 1.2);
      }
    }

    const { cx, cy, zoom } = fitTransform;
    const toScreen = (n: LayoutNode) => ({
      sx: (n.x - cx) * zoom + w / 2,
      sy: (n.y - cy) * zoom + h / 2,
      r: Math.max(6, n.radius * zoom * 0.85),
    });

    const screenById = new Map<string, { sx: number; sy: number; r: number }>();
    for (const n of layout.nodes) {
      screenById.set(n.id, toScreen(n));
    }

    for (const edge of sampleReport.graph.edges) {
      const s = screenById.get(edge.source);
      const t = screenById.get(edge.target);
      if (!s || !t) continue;
      const isCycle =
        Boolean(nodeByPath.get(edge.source)?.isCycleMember) &&
        Boolean(nodeByPath.get(edge.target)?.isCycleMember);

      const dx = t.sx - s.sx;
      const dy = t.sy - s.sy;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) continue;
      const ux = dx / dist;
      const uy = dy / dist;
      const x1 = s.sx + ux * (s.r + 1);
      const y1 = s.sy + uy * (s.r + 1);
      const x2 = t.sx - ux * (t.r + 3);
      const y2 = t.sy - uy * (t.r + 3);

      ctx.save();
      ctx.strokeStyle = isCycle ? palette.accent : palette.edge;
      ctx.lineWidth = isCycle ? 1.6 : 1.1;
      if (isCycle) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle = isCycle ? palette.accent : palette.muted;
      const angle = Math.atan2(dy, dx);
      const head = 5.5;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    for (const n of layout.nodes) {
      const pt = screenById.get(n.id);
      if (!pt) continue;
      const risk = riskByPath.get(n.id);
      const fillHex = riskFromPalette(risk?.level ?? 'low', palette);
      const isHovered = hoveredPath === n.id;

      ctx.save();
      if (n.isCycleMember) {
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, pt.r + 4, 0, Math.PI * 2);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, pt.r, 0, Math.PI * 2);
      ctx.fillStyle = isHovered ? palette.nodeSelected : palette.nodeFill;
      ctx.fill();
      ctx.strokeStyle = isHovered ? palette.accent : fillHex;
      ctx.lineWidth = isHovered ? 2.2 : 1.6;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, Math.max(2.5, pt.r * 0.36), 0, Math.PI * 2);
      ctx.fillStyle = fillHex;
      ctx.fill();
      ctx.restore();
    }

    // Minimum 12px graph labels
    ctx.font = '500 12px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const n of layout.nodes) {
      const pt = screenById.get(n.id);
      if (!pt) continue;
      const isHovered = hoveredPath === n.id;
      const label = shortFileName(n.id);
      const ly = Math.min(h - 17, pt.sy + pt.r + (n.isCycleMember ? 6 : 4));
      const tw = ctx.measureText(label).width;
      const clampedX = Math.min(w - tw / 2 - 6, Math.max(tw / 2 + 6, pt.sx));
      ctx.fillStyle = palette.labelBg;
      ctx.fillRect(clampedX - tw / 2 - 4, ly - 1, tw + 8, 15);
      ctx.fillStyle = isHovered
        ? palette.accent
        : n.isCycleMember
          ? palette.accent
          : palette.labelText;
      ctx.fillText(label, clampedX, ly);
    }

    ctx.restore();
  }, [
    fitTransform,
    hoveredPath,
    layout.nodes,
    nodeByPath,
    palette,
    riskByPath,
    sampleReport.graph.edges,
    size,
  ]);

  const hitTest = (clientX: number, clientY: number): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const { cx, cy, zoom } = fitTransform;
    for (let i = layout.nodes.length - 1; i >= 0; i -= 1) {
      const n = layout.nodes[i]!;
      const sx = (n.x - cx) * zoom + size.width / 2;
      const sy = (n.y - cy) * zoom + size.height / 2;
      const r = Math.max(9, n.radius * zoom * 0.85 + 4);
      if (Math.hypot(mx - sx, my - sy) <= r) return n.id;
    }
    return null;
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--panel)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--panel)] px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono font-semibold text-[var(--text)]">sample/sample-shop</span>
          <span className="text-[var(--muted)]" aria-hidden="true">·</span>
          <span className="text-xs text-[var(--accent)]">Live interactive preview</span>
        </div>
        <button
          type="button"
          onClick={() => onOpenSample()}
          className="inline-flex min-h-[40px] items-center gap-1 whitespace-nowrap text-xs font-medium text-[var(--accent)] transition-colors duration-150 hover:underline sm:min-h-0"
        >
          Open full report
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div ref={containerRef} className="relative h-[280px] w-full sm:h-[320px] lg:h-[360px]">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Live preview dependency graph of sample-shop showing 9 files and 1 circular dependency between orders.ts and payments.ts"
          onPointerMove={(e) => setHoveredPath(hitTest(e.clientX, e.clientY))}
          onPointerLeave={() => setHoveredPath(null)}
          onClick={(e) => {
            const hit = hitTest(e.clientX, e.clientY);
            onOpenSample(hit ?? undefined);
          }}
          className="block h-full w-full cursor-pointer"
        />
        {hoveredPath && (
          <div className="shadow-float pointer-events-none absolute top-2.5 left-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--raised)] px-2.5 py-1 font-mono text-xs text-[var(--text)] tabular-nums">
            {hoveredPath} · score {riskByPath.get(hoveredPath)?.score ?? 0}
          </div>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-px border-t border-[var(--border)] bg-[var(--border)] sm:grid-cols-4">
        <div className="bg-[var(--panel)] px-3 py-2.5">
          <dt className="text-xs text-[var(--muted)]">Graph</dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-[var(--text)] tabular-nums">
            {sampleReport.summary.analyzedFiles}{' '}
            {sampleReport.summary.analyzedFiles === 1 ? 'file' : 'files'} ·{' '}
            {sampleReport.summary.totalEdges}{' '}
            {sampleReport.summary.totalEdges === 1 ? 'edge' : 'edges'}
          </dd>
        </div>
        <div className="bg-[var(--panel)] px-3 py-2.5">
          <dt className="text-xs text-[var(--muted)]">Cycles (Tarjan)</dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-[var(--accent)] tabular-nums">
            {sampleReport.summary.cycleCount} ({sampleReport.summary.filesInCycles}{' '}
            {sampleReport.summary.filesInCycles === 1 ? 'file' : 'files'})
          </dd>
        </div>
        <div className="bg-[var(--panel)] px-3 py-2.5">
          <dt className="text-xs text-[var(--muted)]">Dead candidates</dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-[var(--risk-med)] tabular-nums">
            {sampleReport.summary.deadCodeCandidateCount} unreferenced
          </dd>
        </div>
        <div className="bg-[var(--panel)] px-3 py-2.5">
          <dt className="text-xs text-[var(--muted)]">Riskiest hotspot</dt>
          <dd className="mt-0.5 truncate font-mono text-xs font-semibold text-[var(--risk-high)] tabular-nums">
            {topRisk ? `${shortFileName(topRisk.path)} (${topRisk.score})` : '—'}
          </dd>
        </div>
      </dl>
    </div>
  );
}
