import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { List, Maximize2, Minus, Plus, Search, Tag, X } from 'lucide-react';
import type { DependencyGraph, RiskScore } from '../analyzer/types';
import { riskColorHex, shortFileName } from '../lib/format';
import { computeGraphLayout, type LayoutNode } from '../lib/graphLayout';

type GraphFilter = 'all' | 'cycles' | 'high' | 'dead';
type LabelMode = 'auto' | 'all' | 'off';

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

interface LabelBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

export function GraphView({
  graph,
  riskScores,
  selectedPath,
  onSelectPath,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 900, height: 460 });
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<GraphFilter>('all');
  const [labelMode, setLabelMode] = useState<LabelMode>('auto');
  const [listOpen, setListOpen] = useState(false);
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [zoomHintVisible, setZoomHintVisible] = useState(false);

  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const hasUserMovedCameraRef = useRef(false);
  const zoomHintTimerRef = useRef<number | null>(null);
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
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const riskByPath = useMemo(
    () => new Map(riskScores.map((r) => [r.path, r])),
    [riskScores]
  );

  const nodeByPath = useMemo(
    () => new Map(graph.nodes.map((n) => [n.path, n])),
    [graph.nodes]
  );

  const layoutAspect = size.width < 560 ? 1.1 : 2.85;
  const layout = useMemo(
    () => computeGraphLayout(graph, riskScores, { targetAspect: layoutAspect }),
    [graph, riskScores, layoutAspect]
  );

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

  const topHubSet = useMemo(() => {
    const sorted = [...graph.nodes]
      .sort(
        (a, b) =>
          b.inDegree - a.inDegree ||
          (riskByPath.get(b.path)?.score ?? 0) - (riskByPath.get(a.path)?.score ?? 0)
      )
      .slice(0, 16)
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
      .sort(
        (a, b) =>
          (riskByPath.get(b.path)?.score ?? 0) - (riskByPath.get(a.path)?.score ?? 0)
      );
  }, [graph.nodes, matchingPaths, riskByPath]);

  const computeFitCamera = useCallback(
    (layoutNodes: LayoutNode[], w: number, h: number): Camera => {
      if (layoutNodes.length === 0) return { x: 0, y: 0, zoom: 1 };
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const n of layoutNodes) {
        minX = Math.min(minX, n.x - n.radius - 26);
        maxX = Math.max(maxX, n.x + n.radius + 26);
        minY = Math.min(minY, n.y - n.radius - 14);
        maxY = Math.max(maxY, n.y + n.radius + 24);
      }
      const spanX = Math.max(160, maxX - minX);
      const spanY = Math.max(120, maxY - minY);
      const zoom = Math.min(2.4, Math.max(0.2, Math.min((w * 0.9) / spanX, (h * 0.86) / spanY)));
      return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom };
    },
    []
  );

  const drawRef = useRef<() => void>(() => {});

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      drawRef.current();
    });
  }, []);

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

    // Subtle dark canvas surface
    ctx.fillStyle = '#0c0c0f';
    ctx.fillRect(0, 0, w, h);

    const cam = cameraRef.current;
    const gridSpacing = 40 * cam.zoom;
    if (gridSpacing >= 18) {
      ctx.fillStyle = '#1c1c21';
      const offsetX = (((w / 2 - cam.x * cam.zoom) % gridSpacing) + gridSpacing) % gridSpacing;
      const offsetY = (((h / 2 - cam.y * cam.zoom) % gridSpacing) + gridSpacing) % gridSpacing;
      for (let gx = offsetX; gx < w; gx += gridSpacing) {
        for (let gy = offsetY; gy < h; gy += gridSpacing) {
          ctx.fillRect(gx, gy, 1.25, 1.25);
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

    // 1. Edges with opacity by relevance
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

      let stroke = '#2e2e36';
      let alpha = nodes.length > 100 ? 0.32 : 0.58;
      let lineWidth = 1;

      if (isCycleEdge) {
        stroke = '#dc2626';
        alpha = 0.78;
        lineWidth = 1.45;
      }

      if (activePath) {
        if (isActiveOut) {
          stroke = isCycleEdge ? '#ef4444' : '#e4e4e7';
          alpha = 0.95;
          lineWidth = 1.75;
        } else if (isActiveIn) {
          stroke = isCycleEdge ? '#ef4444' : '#38bdf8';
          alpha = 0.95;
          lineWidth = 1.75;
        } else {
          alpha = 0.08;
        }
      } else if (!matchesFilter) {
        alpha = 0.06;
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

      const showArrow =
        isActiveOut || isActiveIn || isCycleEdge || nodes.length <= 65 || cam.zoom >= 0.9;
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

    // 2. Nodes sized by LOC, colored by risk, cycle members ringed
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
        alpha = 0.22;
      } else if (isFiltering && !matchesFilter && !isSelected && !isHovered) {
        alpha = 0.14;
      }

      ctx.save();
      ctx.globalAlpha = alpha;

      if (n.isCycleMember) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1.5 / Math.max(0.55, Math.sqrt(cam.zoom));
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + (n.isCycleMember ? 8 : 4.5), 0, Math.PI * 2);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2 / Math.max(0.55, Math.sqrt(cam.zoom));
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#1e293b' : '#141418';
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#38bdf8' : isHovered ? '#e4e4e7' : fillHex;
      ctx.lineWidth =
        (isSelected ? 2.4 : isHovered ? 2.2 : 1.75) / Math.max(0.55, Math.sqrt(cam.zoom));
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(n.x, n.y, Math.max(2.5, n.radius * 0.38), 0, Math.PI * 2);
      ctx.fillStyle = fillHex;
      ctx.fill();

      ctx.restore();
    }

    // 3. Labels with screen-space AABB collision culling so 20-60 and 200 nodes remain legible
    ctx.restore();
    ctx.save();
    ctx.scale(dpr, dpr);

    const fontSize = 11;
    ctx.font = `500 ${fontSize}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const prioritized = [...nodes].sort((a, b) => {
      const rank = (n: LayoutNode) => {
        if (n.id === selectedPath) return 0;
        if (n.id === hoveredPath) return 1;
        if (activePath && (outSet?.has(n.id) || inSet?.has(n.id))) return 2;
        if (n.isCycleMember) return 3;
        if (topHubSet.has(n.id)) return 4;
        return 5;
      };
      return rank(a) - rank(b) || b.inDegree - a.inDegree;
    });

    const placedBoxes: LabelBox[] = [];
    const showAllOnZoom = nodes.length <= 32 ? cam.zoom >= 0.48 : cam.zoom >= 1.28;

    for (const n of prioritized) {
      const isSelected = selectedPath === n.id;
      const isHovered = hoveredPath === n.id;
      const isNeighbor = Boolean(activePath && (outSet?.has(n.id) || inSet?.has(n.id)));
      const matchesFilter = matchingPaths.has(n.id);

      let eligible = false;
      if (labelMode === 'off') {
        eligible = isSelected || isHovered;
      } else if (labelMode === 'all') {
        eligible = !isFiltering || matchesFilter || isSelected || isHovered;
      } else {
        eligible =
          isSelected ||
          isHovered ||
          isNeighbor ||
          (isFiltering && matchesFilter && filteredNodeList.length <= 40) ||
          (showAllOnZoom && !activePath && (!isFiltering || matchesFilter)) ||
          (!activePath && (n.isCycleMember || topHubSet.has(n.id)) && (!isFiltering || matchesFilter));
      }

      if (!eligible) continue;

      const sx = (n.x - cam.x) * cam.zoom + w / 2;
      const sy = (n.y + n.radius - cam.y) * cam.zoom + h / 2 + (n.isCycleMember ? 7 : 5);

      if (sx < -60 || sx > w + 60 || sy < -20 || sy > h + 20) continue;

      const label = shortFileName(n.id);
      const textWidth = ctx.measureText(label).width;
      const padX = 5;
      const box: LabelBox = {
        x1: sx - textWidth / 2 - padX,
        y1: sy - 1,
        x2: sx + textWidth / 2 + padX,
        y2: sy + fontSize + 5,
      };

      // Collision check (always allow selected/hovered labels)
      if (labelMode !== 'all' && !isSelected && !isHovered) {
        const paddedBox: LabelBox = {
          x1: box.x1 - 4,
          y1: box.y1 - 3,
          x2: box.x2 + 4,
          y2: box.y2 + 3,
        };
        if (placedBoxes.some((existing) => boxesOverlap(existing, paddedBox))) {
          continue;
        }
      }
      placedBoxes.push(box);

      ctx.save();
      ctx.globalAlpha = isSelected || isHovered ? 1 : isNeighbor ? 0.96 : 0.9;
      ctx.fillStyle = 'rgba(9, 9, 11, 0.88)';
      ctx.fillRect(box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1);

      ctx.fillStyle = isSelected
        ? '#38bdf8'
        : isHovered
          ? '#f4f4f5'
          : n.isCycleMember
            ? '#fca5a5'
            : '#d4d4d8';
      ctx.fillText(label, sx, sy + 2);
      ctx.restore();
    }

    ctx.restore();
  };

  useEffect(() => {
    nodesRef.current = layout.nodes.map((n) => ({ ...n }));
    hasUserMovedCameraRef.current = false;
    cameraRef.current = computeFitCamera(
      nodesRef.current,
      sizeRef.current.width,
      sizeRef.current.height
    );
    scheduleDraw();
  }, [layout, computeFitCamera, scheduleDraw]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width === 0 || rect.height === 0) return;
      setSize({ width: rect.width, height: rect.height });
      if (!hasUserMovedCameraRef.current && nodesRef.current.length > 0) {
        cameraRef.current = computeFitCamera(nodesRef.current, rect.width, rect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [computeFitCamera]);

  useEffect(() => {
    scheduleDraw();
  }, [size, selectedPath, hoveredPath, matchingPaths, filter, searchQuery, labelMode, scheduleDraw]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (zoomHintTimerRef.current !== null) window.clearTimeout(zoomHintTimerRef.current);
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
        x: (sx - sizeRef.current.width / 2) / cam.zoom + cam.x,
        y: (sy - sizeRef.current.height / 2) / cam.zoom + cam.y,
      };
    },
    []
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
        if (drag.moved) hasUserMovedCameraRef.current = true;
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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      // Allow normal page scroll unless Ctrl or Cmd is held
      if (!event.ctrlKey && !event.metaKey) {
        setZoomHintVisible(true);
        if (zoomHintTimerRef.current !== null) {
          window.clearTimeout(zoomHintTimerRef.current);
        }
        zoomHintTimerRef.current = window.setTimeout(() => {
          setZoomHintVisible(false);
          zoomHintTimerRef.current = null;
        }, 1600);
        return;
      }

      event.preventDefault();
      hasUserMovedCameraRef.current = true;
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
    hasUserMovedCameraRef.current = true;
    const cam = cameraRef.current;
    cam.zoom = Math.min(3.2, Math.max(0.18, cam.zoom * factor));
    scheduleDraw();
  };

  const fitView = () => {
    hasUserMovedCameraRef.current = false;
    cameraRef.current = computeFitCamera(
      nodesRef.current,
      sizeRef.current.width,
      sizeRef.current.height
    );
    scheduleDraw();
  };

  const cycleLabelMode = () => {
    setLabelMode((prev) => (prev === 'auto' ? 'all' : prev === 'all' ? 'off' : 'auto'));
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
      className="flex flex-col overflow-hidden rounded-lg border border-zinc-800 bg-[#0c0c0f]"
    >
      {/* Top filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <label htmlFor="graph-search-input" className="sr-only">
              Search files in graph
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              id="graph-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter files..."
              className="h-9 w-44 rounded-md border border-zinc-800 bg-zinc-950 pr-7 pl-8 font-mono text-xs text-zinc-100 placeholder:font-sans placeholder:text-zinc-400 focus:border-sky-400 sm:h-7 sm:w-52 sm:text-[11px]"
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
            className="flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
          >
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={filter === opt.id}
                onClick={() => setFilter(opt.id)}
                className={`h-8 whitespace-nowrap rounded px-2.5 text-[11px] font-medium transition-colors duration-150 sm:h-6 sm:px-2 ${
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

        <button
          type="button"
          onClick={() => setListOpen((prev) => !prev)}
          aria-expanded={listOpen}
          className={`flex h-9 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 sm:h-7 sm:text-[11px] ${
            listOpen
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
              : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
          }`}
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Node list</span>
        </button>
      </div>

      {/* Canvas + floating controls + optional keyboard list */}
      <div className="relative flex h-[380px] sm:h-[460px]">
        {listOpen && (
          <div
            aria-label="Keyboard-accessible file list"
            className="absolute inset-y-0 left-0 z-20 flex w-64 flex-col border-r border-zinc-800 bg-zinc-950 sm:static sm:shrink-0"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[11px] text-zinc-400">
              <span>{filteredNodeList.length} matching files</span>
              <button
                type="button"
                onClick={() => setListOpen(false)}
                aria-label="Close node list"
                className="flex h-7 w-7 items-center justify-center rounded text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <ul className="flex-1 divide-y divide-zinc-800/60 overflow-y-auto">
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
                        className={`flex min-h-[36px] w-full items-center justify-between gap-2 px-3 py-1.5 text-left transition-colors duration-150 ${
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

          {/* Floating graph controls toolbar */}
          <div
            role="toolbar"
            aria-label="Graph view controls"
            className="absolute right-3 bottom-3 z-10 flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/95 p-1"
          >
            <button
              type="button"
              onClick={cycleLabelMode}
              aria-label={`Cycle graph labels (currently ${labelMode})`}
              className="flex h-8 items-center gap-1 whitespace-nowrap rounded px-2 text-[11px] font-medium text-zinc-300 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-100 sm:h-7"
            >
              <Tag className="h-3 w-3 text-zinc-400" aria-hidden="true" />
              <span>Labels: {labelMode}</span>
            </button>
            <div className="h-4 w-px bg-zinc-800" aria-hidden="true" />
            <button
              type="button"
              onClick={() => zoomBy(1.22)}
              aria-label="Zoom in graph"
              className="flex h-8 w-8 items-center justify-center rounded text-zinc-300 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-100 sm:h-7 sm:w-7"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => zoomBy(0.82)}
              aria-label="Zoom out graph"
              className="flex h-8 w-8 items-center justify-center rounded text-zinc-300 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-100 sm:h-7 sm:w-7"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={fitView}
              aria-label="Fit graph to view"
              className="flex h-8 items-center gap-1 whitespace-nowrap rounded px-2 text-[11px] font-medium text-zinc-300 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-100 sm:h-7"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              <span>Fit</span>
            </button>
          </div>

          {hoveredPath && (
            <div className="pointer-events-none absolute top-3 left-3 max-w-xs truncate rounded-md border border-zinc-700 bg-zinc-950/95 px-2.5 py-1 font-mono text-[11px] text-zinc-100">
              {hoveredPath}
              <span className="ml-2 text-zinc-400 tabular-nums">
                score {riskByPath.get(hoveredPath)?.score ?? 0}
              </span>
            </div>
          )}

          {zoomHintVisible && (
            <div
              role="status"
              className="pointer-events-none absolute top-3 right-3 rounded-md border border-zinc-700 bg-zinc-950/95 px-2.5 py-1 text-[11px] text-zinc-300"
            >
              Hold <kbd className="font-mono text-sky-400">Ctrl</kbd> /{' '}
              <kbd className="font-mono text-sky-400">⌘</kbd> + scroll to zoom
            </div>
          )}
        </div>
      </div>

      {/* Compact legend footer */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-zinc-800 bg-zinc-900/40 px-3 py-1.5 text-[11px] text-zinc-400">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-red-500 bg-zinc-900" aria-hidden="true" />
            High (65–100)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-amber-500 bg-zinc-900" aria-hidden="true" />
            Med (35–64)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-emerald-500 bg-zinc-900" aria-hidden="true" />
            Low (0–34)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full border border-dashed border-red-500" aria-hidden="true" />
            Cycle
          </span>
        </div>
        <span className="text-zinc-400">
          Size = LOC · Drag to pan · Ctrl/⌘ + scroll to zoom · Click node to inspect
        </span>
      </div>
    </section>
  );
}
