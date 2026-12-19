import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { List, Maximize2, Minus, Plus, Search, X } from 'lucide-react';
import type { DependencyGraph, RiskScore } from '../analyzer';
import { riskColorHex, shortFileName } from '../lib/format';
import { computeGraphLayout, type LayoutNode } from '../lib/graphLayout';

type GraphFilter = 'all' | 'cycles' | 'high' | 'dead';

interface GraphViewProps {
  graph: DependencyGraph;
  riskScores: RiskScore[];
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export function GraphView({
  graph,
  riskScores,
  selectedPath,
  onSelectPath,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 900, height: 520 });
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<GraphFilter>('all');
  const [listOpen, setListOpen] = useState(false);
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);

  // Camera and node positions live in refs to avoid React re-render storms during drag/zoom
  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const nodesRef = useRef<LayoutNode[]>([]);
  const dragRef = useRef<{
    mode: 'pan' | 'node';
    nodeId: string | null;
    startClientX: number;
    startClientY: number;
    startCamX: number;
    startCamY: number;
    startNodeX: number;
    startNodeY: number;
    moved: boolean;
  } | null>(null);

  const rafRef = useRef<number | null>(null);

  const riskByPath = useMemo(
    () => new Map(riskScores.map((r) => [r.path, r])),
    [riskScores]
  );

  const nodeByPath = useMemo(
    () => new Map(graph.nodes.map((n) => [n.path, n])),
    [graph.nodes]
  );

  const layout = useMemo(
    () => computeGraphLayout(graph, riskScores),
    [graph, riskScores]
  );

  // Build quick neighbor lookups
  const adjacency = useMemo(() => {
    const outgoing = new Map<string, Set<string>>();
    const incoming = new Map<string, Set<string>>();
    for (const n of graph.nodes) {
      outgoing.set(n.path, new Set());
      incoming.set(n.path, new Set());
    }
    for (const e of graph.edges) {
      if (e.source === e.target) continue;
      outgoing.get(e.source)?.add(e.target);
      incoming.get(e.target)?.add(e.source);
    }
    return { outgoing, incoming };
  }, [graph]);

  // Identify top hubs so zoomed-out graphs remain legible without label overlap
  const topHubSet = useMemo(() => {
    const sorted = [...graph.nodes]
      .sort((a, b) => b.inDegree - a.inDegree || (riskByPath.get(b.path)?.score ?? 0) - (riskByPath.get(a.path)?.score ?? 0))
      .slice(0, 14)
      .map((n) => n.path);
    return new Set(sorted);
  }, [graph.nodes, riskByPath]);

  const matchingPaths = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const set = new Set<string>();
    for (const n of graph.nodes) {
      if (filter === 'cycles' && !n.isCycleMember) continue;
      if (filter === 'high' && riskByPath.get(n.path)?.level !== 'high') continue;
      if (filter === 'dead' && !n.roles.includes('dead-candidate')) continue;
      if (q && !n.path.toLowerCase().includes(q)) continue;
      set.add(n.path);
    }
    return set;
  }, [graph.nodes, filter, searchQuery, riskByPath]);

  const filteredNodeList = useMemo(() => {
    return graph.nodes
      .filter((n) => matchingPaths.has(n.path))
      .sort((a, b) => (riskByPath.get(b.path)?.score ?? 0) - (riskByPath.get(a.path)?.score ?? 0));
  }, [graph.nodes, matchingPaths, riskByPath]);

  const computeFitCamera = useCallback((layoutNodes: LayoutNode[], w: number, h: number): Camera => {
    if (layoutNodes.length === 0) return { x: 0, y: 0, zoom: 1 };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of layoutNodes) {
      minX = Math.min(minX, n.x - n.radius);
      maxX = Math.max(maxX, n.x + n.radius);
      minY = Math.min(minY, n.y - n.radius);
      maxY = Math.max(maxY, n.y + n.radius);
    }
    const spanX = Math.max(180, maxX - minX + 120);
    const spanY = Math.max(160, maxY - minY + 110);
    const zoom = Math.min(1.45, Math.max(0.22, Math.min(w / spanX, h / spanY)));
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom };
  }, []);

  const drawRef = useRef<() => void>(() => {});

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      drawRef.current();
    });
  }, []);

  // Main Canvas render function stored in ref for zero-overhead updates
  drawRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = size.width;
    const h = size.height;

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Flat neutral dark background
    ctx.fillStyle = '#0c0c0e';
    ctx.fillRect(0, 0, w, h);

    // Subtle hairline dot grid aligned with world origin
    const cam = cameraRef.current;
    const gridSpacing = 40 * cam.zoom;
    if (gridSpacing >= 18) {
      ctx.fillStyle = '#1f1f23';
      const offsetX = ((w / 2 - cam.x * cam.zoom) % gridSpacing + gridSpacing) % gridSpacing;
      const offsetY = ((h / 2 - cam.y * cam.zoom) % gridSpacing + gridSpacing) % gridSpacing;
      for (let gx = offsetX; gx < w; gx += gridSpacing) {
        for (let gy = offsetY; gy < h; gy += gridSpacing) {
          ctx.fillRect(gx, gy, 1.5, 1.5);
        }
      }
    }

    ctx.translate(w / 2, h / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    const nodes = nodesRef.current;
    const posById = new Map<string, LayoutNode>();
    for (const n of nodes) posById.set(n.id, n);

    const activePath = hoveredPath ?? selectedPath;
    const isFiltering = filter !== 'all' || searchQuery.trim().length > 0;
    const outSet = activePath ? adjacency.outgoing.get(activePath) : undefined;
    const inSet = activePath ? adjacency.incoming.get(activePath) : undefined;

    // 1. Draw edges
    for (const edge of graph.edges) {
      if (edge.source === edge.target) continue;
      const s = posById.get(edge.source);
      const t = posById.get(edge.target);
      if (!s || !t) continue;

      const sNode = nodeByPath.get(edge.source);
      const tNode = nodeByPath.get(edge.target);
      const isCycleEdge = Boolean(sNode?.isCycleMember && tNode?.isCycleMember);

      const isActiveOut = activePath === edge.source;
      const isActiveIn = activePath === edge.target;
      const matchesFilter =
        !isFiltering || (matchingPaths.has(edge.source) && matchingPaths.has(edge.target));

      let stroke = '#27272a';
      let alpha = 0.65;
      let lineWidth = 1;

      if (isCycleEdge) {
        stroke = '#b91c1c';
        alpha = 0.8;
        lineWidth = 1.5;
      }

      if (activePath) {
        if (isActiveOut) {
          stroke = isCycleEdge ? '#ef4444' : '#d4d4d8';
          alpha = 0.95;
          lineWidth = 1.8;
        } else if (isActiveIn) {
          stroke = isCycleEdge ? '#ef4444' : '#38bdf8';
          alpha = 0.95;
          lineWidth = 1.8;
        } else {
          alpha = 0.1;
        }
      } else if (!matchesFilter) {
        alpha = 0.08;
      }

      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) continue;

      const ux = dx / dist;
      const uy = dy / dist;
      const startX = s.x + ux * (s.radius + 1);
      const startY = s.y + uy * (s.radius + 1);
      const endX = t.x - ux * (t.radius + 3);
      const endY = t.y - uy * (t.radius + 3);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth / Math.max(0.55, Math.sqrt(cam.zoom));
      if (isCycleEdge) {
        ctx.setLineDash([4, 3]);
      }
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // Arrowhead (skip tiny dimmed arrows on 200+ node graphs for speed & clarity)
      const showArrow = isActiveOut || isActiveIn || isCycleEdge || nodes.length <= 60 || cam.zoom >= 0.85;
      if (showArrow) {
        ctx.setLineDash([]);
        ctx.fillStyle = stroke;
        const headLen = Math.min(8, Math.max(5, 7 / Math.max(0.6, Math.sqrt(cam.zoom))));
        const angle = Math.atan2(dy, dx);
        ctx.beginPath();
        ctx.moveTo(endX, endY);
        ctx.lineTo(
          endX - headLen * Math.cos(angle - Math.PI / 6),
          endY - headLen * Math.sin(angle - Math.PI / 6)
        );
        ctx.lineTo(
          endX - headLen * Math.cos(angle + Math.PI / 6),
          endY - headLen * Math.sin(angle + Math.PI / 6)
        );
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Draw nodes
    for (const n of nodes) {
      const risk = riskByPath.get(n.id);
      const level = risk?.level ?? 'low';
      const fillHex = riskColorHex(level);
      const isSelected = selectedPath === n.id;
      const isHovered = hoveredPath === n.id;
      const isNeighbor = Boolean(outSet?.has(n.id) || inSet?.has(n.id));
      const matchesFilter = matchingPaths.has(n.id);

      let alpha = 1;
      if (activePath && !isSelected && !isHovered && !isNeighbor) {
        alpha = 0.2;
      } else if (isFiltering && !matchesFilter && !isSelected && !isHovered) {
        alpha = 0.14;
      }

      ctx.save();
      ctx.globalAlpha = alpha;

      // Dashed red outer ring marks Tarjan cycle members
      if (n.isCycleMember) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1.6 / Math.max(0.55, Math.sqrt(cam.zoom));
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Node fill (dark center with crisp colored ring for dense readability)
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? fillHex : '#18181b';
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#f4f4f5' : isHovered ? '#e4e4e7' : fillHex;
      ctx.lineWidth = (isSelected ? 2.5 : isHovered ? 2.2 : 1.7) / Math.max(0.55, Math.sqrt(cam.zoom));
      ctx.stroke();

      // Inner dot indicating risk hue
      if (!isSelected) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, Math.max(2.5, n.radius * 0.4), 0, Math.PI * 2);
        ctx.fillStyle = fillHex;
        ctx.fill();
      }

      ctx.restore();
    }

    // 3. Draw culled labels cleanly on top of nodes/edges
    const fontSize = Math.max(10, Math.min(12, 11 / Math.max(0.55, Math.sqrt(cam.zoom))));
    ctx.font = `500 ${fontSize}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const showAllLabels = nodes.length <= 36 || cam.zoom >= 1.25;

    for (const n of nodes) {
      const isSelected = selectedPath === n.id;
      const isHovered = hoveredPath === n.id;
      const isNeighbor = Boolean(activePath && (outSet?.has(n.id) || inSet?.has(n.id)));
      const matchesFilter = matchingPaths.has(n.id);

      const shouldDrawLabel =
        isSelected ||
        isHovered ||
        isNeighbor ||
        (isFiltering && matchesFilter && filteredNodeList.length <= 50) ||
        (showAllLabels && !activePath && (!isFiltering || matchesFilter)) ||
        (!activePath && (n.isCycleMember || topHubSet.has(n.id)) && (!isFiltering || matchesFilter));

      if (!shouldDrawLabel) continue;

      const label = shortFileName(n.id);
      const textWidth = ctx.measureText(label).width;
      const ly = n.y + n.radius + (n.isCycleMember ? 7 : 5);

      ctx.save();
      ctx.globalAlpha = isSelected || isHovered ? 1 : isNeighbor ? 0.95 : 0.88;
      ctx.fillStyle = 'rgba(9, 9, 11, 0.86)';
      ctx.fillRect(n.x - textWidth / 2 - 4, ly - 1, textWidth + 8, fontSize + 4);

      ctx.fillStyle = isSelected
        ? '#f4f4f5'
        : isHovered
          ? '#38bdf8'
          : n.isCycleMember
            ? '#fca5a5'
            : '#d4d4d8';
      ctx.fillText(label, n.x, ly + 1);
      ctx.restore();
    }

    ctx.restore();
  };

  // Initialize node positions and fit camera whenever the graph changes
  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => {
    nodesRef.current = layout.nodes.map((n) => ({ ...n }));
    cameraRef.current = computeFitCamera(
      nodesRef.current,
      sizeRef.current.width,
      sizeRef.current.height
    );
    scheduleDraw();
  }, [layout, computeFitCamera, scheduleDraw]);

  // ResizeObserver keeps canvas crisp across viewport changes and refits on initial measurement
  const measuredOnceRef = useRef(false);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width === 0 || rect.height === 0) return;
      setSize({ width: rect.width, height: rect.height });
      if (!measuredOnceRef.current && nodesRef.current.length > 0) {
        measuredOnceRef.current = true;
        cameraRef.current = computeFitCamera(nodesRef.current, rect.width, rect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [computeFitCamera]);

  useEffect(() => {
    scheduleDraw();
  }, [size, selectedPath, hoveredPath, matchingPaths, filter, searchQuery, scheduleDraw]);

  // Cleanup pending animation frame
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const cam = cameraRef.current;
      return {
        x: (sx - size.width / 2) / cam.zoom + cam.x,
        y: (sy - size.height / 2) / cam.zoom + cam.y,
      };
    },
    [size]
  );

  const hitTestNode = useCallback((worldX: number, worldY: number): LayoutNode | null => {
    const nodes = nodesRef.current;
    const hitPad = 6 / Math.max(0.5, cameraRef.current.zoom);
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i]!;
      const dist = Math.hypot(worldX - n.x, worldY - n.y);
      if (dist <= n.radius + hitPad) return n;
    }
    return null;
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const world = screenToWorld(event.clientX, event.clientY);
    const hit = hitTestNode(world.x, world.y);

    if (hit) {
      dragRef.current = {
        mode: 'node',
        nodeId: hit.id,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startCamX: cameraRef.current.x,
        startCamY: cameraRef.current.y,
        startNodeX: hit.x,
        startNodeY: hit.y,
        moved: false,
      };
    } else {
      dragRef.current = {
        mode: 'pan',
        nodeId: null,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startCamX: cameraRef.current.x,
        startCamY: cameraRef.current.y,
        startNodeX: 0,
        startNodeY: 0,
        moved: false,
      };
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag) {
      const dx = event.clientX - drag.startClientX;
      const dy = event.clientY - drag.startClientY;
      if (Math.hypot(dx, dy) > 4) {
        drag.moved = true;
      }

      if (drag.mode === 'pan') {
        const cam = cameraRef.current;
        cam.x = drag.startCamX - dx / cam.zoom;
        cam.y = drag.startCamY - dy / cam.zoom;
        scheduleDraw();
      } else if (drag.nodeId) {
        const target = nodesRef.current.find((n) => n.id === drag.nodeId);
        if (target) {
          target.x = drag.startNodeX + dx / cameraRef.current.zoom;
          target.y = drag.startNodeY + dy / cameraRef.current.zoom;
          scheduleDraw();
        }
      }
      return;
    }

    const world = screenToWorld(event.clientX, event.clientY);
    const hit = hitTestNode(world.x, world.y);
    const nextHover = hit ? hit.id : null;
    if (nextHover !== hoveredPath) {
      setHoveredPath(nextHover);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (!drag) return;
    if (!drag.moved) {
      if (drag.mode === 'node' && drag.nodeId) {
        onSelectPath(drag.nodeId);
      } else if (drag.mode === 'pan') {
        onSelectPath(null);
      }
    }
  };

  // Attach non-passive wheel listener so zoom prevents page scrolling without console warnings
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const before = screenToWorld(event.clientX, event.clientY);
      const factor = event.deltaY > 0 ? 0.88 : 1.14;
      const cam = cameraRef.current;
      cam.zoom = Math.min(3.2, Math.max(0.18, cam.zoom * factor));

      const rect = canvas.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      cam.x = before.x - (sx - sizeRef.current.width / 2) / cam.zoom;
      cam.y = before.y - (sy - sizeRef.current.height / 2) / cam.zoom;
      scheduleDraw();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [screenToWorld, scheduleDraw]);

  const zoomBy = (factor: number) => {
    const cam = cameraRef.current;
    cam.zoom = Math.min(3.2, Math.max(0.18, cam.zoom * factor));
    scheduleDraw();
  };

  const fitView = () => {
    cameraRef.current = computeFitCamera(nodesRef.current, size.width, size.height);
    scheduleDraw();
  };

  const cycleCount = graph.nodes.filter((n) => n.isCycleMember).length;
  const highCount = riskScores.filter((r) => r.level === 'high').length;
  const deadCount = graph.nodes.filter((n) => n.roles.includes('dead-candidate')).length;

  const filterOptions: Array<{ id: GraphFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: graph.nodes.length },
    { id: 'cycles', label: 'Cycles', count: cycleCount },
    { id: 'high', label: 'High risk', count: highCount },
    { id: 'dead', label: 'Dead cand.', count: deadCount },
  ];

  return (
    <section
      aria-label="Dependency graph"
      className="flex flex-col overflow-hidden rounded-md border border-zinc-800 bg-[#0c0c0e]"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <label htmlFor="graph-search-input" className="sr-only">
              Search files in graph
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              id="graph-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter files..."
              className="h-7 w-44 rounded border border-zinc-800 bg-zinc-900 pr-6 pl-7 font-mono text-[11px] text-zinc-100 placeholder:font-sans placeholder:text-zinc-400 focus:border-sky-400 sm:w-52"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear graph filter"
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="Filter graph nodes"
            className="flex items-center rounded border border-zinc-800 bg-zinc-900 p-0.5"
          >
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={filter === opt.id}
                onClick={() => setFilter(opt.id)}
                className={`whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  filter === opt.id
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
                <span className="ml-1 font-mono text-[10px] text-zinc-400 tabular-nums">
                  {opt.count}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setListOpen((prev) => !prev)}
            aria-expanded={listOpen}
            className={`flex h-7 items-center gap-1 whitespace-nowrap rounded border px-2 text-[11px] font-medium transition-colors ${
              listOpen
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
            }`}
          >
            <List className="h-3 w-3" aria-hidden="true" />
            <span>Node list</span>
          </button>

          <button
            type="button"
            onClick={() => zoomBy(1.22)}
            aria-label="Zoom in graph"
            className="flex h-7 w-7 items-center justify-center rounded border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.82)}
            aria-label="Zoom out graph"
            className="flex h-7 w-7 items-center justify-center rounded border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
          >
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={fitView}
            aria-label="Fit graph to view"
            className="flex h-7 items-center gap-1 whitespace-nowrap rounded border border-zinc-800 bg-zinc-900 px-2 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
          >
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* Canvas + optional keyboard-accessible node selector drawer */}
      <div className="relative flex h-[380px] sm:h-[430px]">
        {listOpen && (
          <div
            aria-label="Keyboard-accessible file list"
            className="absolute inset-y-0 left-0 z-10 flex w-64 flex-col border-r border-zinc-800 bg-zinc-950/95 sm:static sm:shrink-0"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[11px] text-zinc-400">
              <span>{filteredNodeList.length} matching files</span>
              <button
                type="button"
                onClick={() => setListOpen(false)}
                aria-label="Close node list"
                className="text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <ul className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
              {filteredNodeList.length === 0 ? (
                <li className="p-3 text-xs text-zinc-400">No files match the current filter.</li>
              ) : (
                filteredNodeList.map((n) => {
                  const r = riskByPath.get(n.path);
                  const active = selectedPath === n.path;
                  return (
                    <li key={n.path}>
                      <button
                        type="button"
                        onClick={() => onSelectPath(n.path)}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left transition-colors ${
                          active
                            ? 'bg-sky-500/15 text-sky-300'
                            : 'text-zinc-300 hover:bg-zinc-900'
                        }`}
                      >
                        <span className="truncate font-mono text-[11px]">{n.path}</span>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-400 tabular-nums">
                          {r?.score ?? 0}
                        </span>
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
          </div>
        )}

        <div ref={containerRef} className="relative flex-1 overflow-hidden">
          <canvas
            ref={canvasRef}
            data-testid="graph-canvas"
            data-node-count={graph.nodes.length}
            data-selected-node={selectedPath ?? ''}
            role="img"
            aria-label={`Interactive dependency graph with ${graph.nodes.length} files and ${graph.edges.length} internal imports. Use the Node list button or Risk table for keyboard selection.`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => setHoveredPath(null)}
            className="block h-full w-full cursor-grab touch-none active:cursor-grabbing"
          />

          {hoveredPath && (
            <div className="pointer-events-none absolute top-3 left-3 max-w-xs truncate rounded border border-zinc-700 bg-zinc-950/95 px-2.5 py-1 font-mono text-[11px] text-zinc-100">
              {hoveredPath}
              <span className="ml-2 text-zinc-400 tabular-nums">
                score {riskByPath.get(hoveredPath)?.score ?? 0}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Legend footer */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-zinc-800 bg-zinc-950 px-3 py-1.5 text-[11px] text-zinc-400">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-red-500 bg-zinc-900" aria-hidden="true" />
            High risk (65–100)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-amber-500 bg-zinc-900" aria-hidden="true" />
            Medium (35–64)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-sky-400 bg-zinc-900" aria-hidden="true" />
            Low (0–34)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full border border-dashed border-red-500" aria-hidden="true" />
            Cycle member
          </span>
        </div>
        <span className="text-zinc-400">
          Drag nodes or background · Scroll to zoom · Click node to inspect
        </span>
      </div>
    </section>
  );
}
