import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { analyzeSampleRepo } from '../analyzer/report';
import { riskColorHex, shortFileName } from '../lib/format';
import { computeGraphLayout, type LayoutNode } from '../lib/graphLayout';

export function MiniSamplePreview({ onOpenSample }: { onOpenSample: (focusPath?: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 520, height: 300 });
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);

  const sampleReport = useMemo(() => analyzeSampleRepo(), []);
  const layout = useMemo(
    () =>
      computeGraphLayout(sampleReport.graph, sampleReport.riskScores, {
        targetAspect: size.width < 420 ? 1.15 : 1.75,
      }),
    [sampleReport, size.width]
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
      minX = Math.min(minX, n.x - n.radius - 46);
      maxX = Math.max(maxX, n.x + n.radius + 46);
      minY = Math.min(minY, n.y - n.radius - 20);
      maxY = Math.max(maxY, n.y + n.radius + 32);
    }
    const spanX = Math.max(200, maxX - minX);
    const spanY = Math.max(160, maxY - minY);
    const zoom = Math.min(
      1.6,
      Math.max(0.35, Math.min((size.width * 0.88) / spanX, (size.height * 0.84) / spanY))
    );
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, zoom };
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
    ctx.fillStyle = '#0c0c0f';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#1b1b20';
    for (let gx = 16; gx < w; gx += 28) {
      for (let gy = 16; gy < h; gy += 28) {
        ctx.fillRect(gx, gy, 1, 1);
      }
    }

    const { cx, cy, zoom } = fitTransform;
    const toScreen = (n: LayoutNode) => ({
      sx: (n.x - cx) * zoom + w / 2,
      sy: (n.y - cy) * zoom + h / 2,
      r: Math.max(5.5, n.radius * zoom * 0.85),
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
      ctx.strokeStyle = isCycle ? '#ef4444' : '#32323b';
      ctx.lineWidth = isCycle ? 1.5 : 1;
      if (isCycle) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle = isCycle ? '#ef4444' : '#52525b';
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
      const fillHex = riskColorHex(risk?.level ?? 'low');
      const isHovered = hoveredPath === n.id;

      ctx.save();
      if (n.isCycleMember) {
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, pt.r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, pt.r, 0, Math.PI * 2);
      ctx.fillStyle = isHovered ? '#1e293b' : '#141418';
      ctx.fill();
      ctx.strokeStyle = isHovered ? '#38bdf8' : fillHex;
      ctx.lineWidth = isHovered ? 2 : 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, Math.max(2, pt.r * 0.35), 0, Math.PI * 2);
      ctx.fillStyle = fillHex;
      ctx.fill();
      ctx.restore();
    }

    ctx.font = '500 10px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const n of layout.nodes) {
      const pt = screenById.get(n.id);
      if (!pt) continue;
      const isHovered = hoveredPath === n.id;
      const label = shortFileName(n.id);
      const ly = pt.sy + pt.r + (n.isCycleMember ? 5 : 4);
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(9, 9, 11, 0.85)';
      ctx.fillRect(pt.sx - tw / 2 - 3, ly - 1, tw + 6, 13);
      ctx.fillStyle = isHovered ? '#38bdf8' : n.isCycleMember ? '#fca5a5' : '#d4d4d8';
      ctx.fillText(label, pt.sx, ly);
    }

    ctx.restore();
  }, [fitTransform, hoveredPath, layout.nodes, nodeByPath, riskByPath, sampleReport.graph.edges, size]);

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
      const r = Math.max(8, n.radius * zoom * 0.85 + 4);
      if (Math.hypot(mx - sx, my - sy) <= r) return n.id;
    }
    return null;
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono font-semibold text-zinc-100">sample/sample-shop</span>
          <span className="text-zinc-500" aria-hidden="true">·</span>
          <span className="text-[11px] text-sky-400">Live preview</span>
        </div>
        <button
          type="button"
          onClick={() => onOpenSample()}
          className="inline-flex h-8 items-center gap-1 text-xs font-medium text-sky-400 transition-colors duration-150 hover:text-sky-300 sm:h-auto"
        >
          Open full report
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      <div ref={containerRef} className="relative h-[280px] w-full sm:h-[310px]">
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
          <div className="pointer-events-none absolute top-2.5 left-2.5 rounded border border-zinc-700 bg-zinc-950/95 px-2 py-1 font-mono text-[11px] text-zinc-100">
            {hoveredPath} · score {riskByPath.get(hoveredPath)?.score ?? 0}
          </div>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-px border-t border-zinc-800 bg-zinc-800 sm:grid-cols-4">
        <div className="bg-zinc-950 px-3 py-2">
          <dt className="text-[10px] text-zinc-400">Graph</dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-zinc-100 tabular-nums">
            {sampleReport.summary.analyzedFiles}{' '}
            {sampleReport.summary.analyzedFiles === 1 ? 'file' : 'files'} ·{' '}
            {sampleReport.summary.totalEdges}{' '}
            {sampleReport.summary.totalEdges === 1 ? 'edge' : 'edges'}
          </dd>
        </div>
        <div className="bg-zinc-950 px-3 py-2">
          <dt className="text-[10px] text-zinc-400">Cycles (Tarjan)</dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-red-400 tabular-nums">
            {sampleReport.summary.cycleCount} ({sampleReport.summary.filesInCycles}{' '}
            {sampleReport.summary.filesInCycles === 1 ? 'file' : 'files'})
          </dd>
        </div>
        <div className="bg-zinc-950 px-3 py-2">
          <dt className="text-[10px] text-zinc-400">Dead candidates</dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-amber-400 tabular-nums">
            {sampleReport.summary.deadCodeCandidateCount} unreferenced
          </dd>
        </div>
        <div className="bg-zinc-950 px-3 py-2">
          <dt className="text-[10px] text-zinc-400">Riskiest hotspot</dt>
          <dd className="mt-0.5 truncate font-mono text-xs font-semibold text-red-400 tabular-nums">
            {topRisk ? `${shortFileName(topRisk.path)} (${topRisk.score})` : '—'}
          </dd>
        </div>
      </dl>
    </div>
  );
}
