import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Camera,
  List,
  Maximize2,
  Minus,
  Plus,
  Route,
  Search,
  Tag,
  X,
} from 'lucide-react';
import type { DependencyGraph, RiskScore } from '../analyzer/types';
import { shortFileName } from '../lib/format';
import { computeGraphLayout, type LayoutNode } from '../lib/graphLayout';
import { safeFilename } from '../lib/storage';
import { riskFromPalette, useCanvasPalette } from '../lib/theme';

type GraphFilter = 'all' | 'cycles' | 'high' | 'dead';
type LabelMode = 'auto' | 'all' | 'off';

export interface GraphOverlayHighlight {
  mode: 'pr-blast' | 'boundaries';
  primaryPaths: Set<string>;
  secondaryPaths?: Set<string>;
  edgePairs?: Set<string>;
}

interface GraphViewProps {
  repoFullName: string;
  branch: string;
  cycleCountTotal: number;
  graph: DependencyGraph;
  riskScores: RiskScore[];
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
  pathFrom: string | null;
  pathTo: string | null;
  shortestPath: string[] | null;
  onChangePathFrom: (path: string | null) => void;
  onChangePathTo: (path: string | null) => void;
  impactPaths: Set<string> | null;
  overlayHighlight?: GraphOverlayHighlight | null;
  onToast?: (message: string, isError?: boolean) => void;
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
  repoFullName,
  branch,
  cycleCountTotal,
  graph,
  riskScores,
  selectedPath,
  onSelectPath,
  pathFrom,
  pathTo,
  shortestPath,
  onChangePathFrom,
  onChangePathTo,
  impactPaths,
  overlayHighlight = null,
  onToast,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 960, height: 480 });
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<GraphFilter>('all');
  const [labelMode, setLabelMode] = useState<LabelMode>('auto');
  const [listOpen, setListOpen] = useState(false);
  const [pathBarOpen, setPathBarOpen] = useState(false);
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [zoomHintVisible, setZoomHintVisible] = useState(false);
  const palette = useCanvasPalette();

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

  // Bucketed aspect matching actual canvas container aspect so layout fills ~85% width and ~80% height
  const layoutAspect = useMemo(() => {
    if (size.width < 560) return 1.25;
    const raw = size.width / Math.max(240, size.height);
    return Math.max(1.6, Math.min(3.5, Math.round(raw * 5) / 5));
  }, [size.width, size.height]);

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
      .slice(0, 18)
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

  const sortedAllPaths = useMemo(
    () => graph.nodes.map((n) => n.path).sort((a, b) => a.localeCompare(b)),
    [graph.nodes]
  );

  const pathHighlight = useMemo(() => {
    if (!shortestPath || shortestPath.length === 0) {
      return { nodeSet: null as Set<string> | null, edgeSet: null as Set<string> | null };
    }
    const nodeSet = new Set(shortestPath);
    const edgeSet = new Set<string>();
    for (let i = 0; i < shortestPath.length - 1; i += 1) {
      edgeSet.add(`${shortestPath[i]}->${shortestPath[i + 1]}`);
    }
    return { nodeSet, edgeSet };
  }, [shortestPath]);

  useEffect(() => {
    if (pathFrom || pathTo) {
      setPathBarOpen(true);
    }
  }, [pathFrom, pathTo]);

  const computeFitCamera = useCallback(
    (layoutNodes: LayoutNode[], w: number, h: number): Camera => {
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
      const spanX = Math.max(120, maxX - minX);
      const spanY = Math.max(90, maxY - minY);
      // Reserve pixel padding for 12px labels at edges while targeting ~85% width and ~80% height fill on desktop
      const isNarrow = w < 540;
      const availW = isNarrow ? Math.max(120, w - 96) : Math.max(120, w * 0.91 - 32);
      const availH = isNarrow ? Math.max(100, h - 84) : Math.max(100, h * 0.86 - 22);
      const zoom = Math.min(2.8, Math.max(0.2, Math.min(availW / spanX, availH / spanY)));
      return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 + (isNarrow ? 10 / zoom : 4 / zoom), zoom };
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

    // Canvas surface + dot grid
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, w, h);

    const cam = cameraRef.current;
    const gridSpacing = 36 * cam.zoom;
    if (gridSpacing >= 16) {
      ctx.fillStyle = palette.grid;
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
    const hasPathOverlay = Boolean(pathHighlight.nodeSet && pathHighlight.nodeSet.size > 0);
    const hasImpactOverlay = Boolean(!hasPathOverlay && impactPaths && impactPaths.size > 0 && selectedPath);
    const hasCustomOverlay = Boolean(
      !hasPathOverlay &&
        !hasImpactOverlay &&
        overlayHighlight &&
        (overlayHighlight.primaryPaths.size > 0 || (overlayHighlight.secondaryPaths?.size ?? 0) > 0)
    );
    const isFiltering = filter !== 'all' || searchQuery.trim().length > 0;
    const outSet = activePath ? adjacency.outgoing.get(activePath) : undefined;
    const inSet = activePath ? adjacency.incoming.get(activePath) : undefined;

    // 1. Edges: shortest-path overlay, impact blast radius, PR/boundary overlay, dashed cyan cycle edges, or neighborhood emphasis
    for (const edge of graph.edges) {
      if (edge.source === edge.target) continue;
      const s = posById.get(edge.source);
      const t = posById.get(edge.target);
      if (!s || !t) continue;

      const sNode = nodeByPath.get(edge.source);
      const tNode = nodeByPath.get(edge.target);
      const isCycleEdge = Boolean(sNode?.isCycleMember && tNode?.isCycleMember);
      const isOnShortestPath = Boolean(pathHighlight.edgeSet?.has(`${edge.source}->${edge.target}`));
      const isOnImpact = Boolean(
        hasImpactOverlay &&
          (edge.target === selectedPath || impactPaths?.has(edge.target)) &&
          impactPaths?.has(edge.source)
      );
      const isOnCustomEdge = Boolean(
        hasCustomOverlay &&
          (overlayHighlight?.edgePairs
            ? overlayHighlight.edgePairs.has(`${edge.source}->${edge.target}`)
            : (overlayHighlight?.primaryPaths.has(edge.target) ||
                overlayHighlight?.secondaryPaths?.has(edge.target)) &&
              (overlayHighlight?.primaryPaths.has(edge.source) ||
                overlayHighlight?.secondaryPaths?.has(edge.source)))
      );

      const isActiveOut = activePath === edge.source;
      const isActiveIn = activePath === edge.target;
      const matchesFilter =
        !isFiltering || (matchingPaths.has(edge.source) && matchingPaths.has(edge.target));

      let stroke = palette.edge;
      let alpha = nodes.length > 100 ? 0.36 : 0.65;
      let lineWidth = 1.1;

      if (isCycleEdge) {
        stroke = palette.accent;
        alpha = 0.85;
        lineWidth = 1.55;
      }

      if (isFiltering && !matchesFilter) {
        alpha = 0.05;
      } else if (hasPathOverlay) {
        if (isOnShortestPath) {
          stroke = palette.accent;
          alpha = 1;
          lineWidth = 2.6;
        } else {
          alpha = 0.06;
        }
      } else if (hasImpactOverlay) {
        if (isOnImpact) {
          stroke = palette.riskMed;
          alpha = 0.92;
          lineWidth = 1.9;
        } else {
          alpha = 0.07;
        }
      } else if (hasCustomOverlay) {
        if (isOnCustomEdge) {
          stroke = overlayHighlight?.mode === 'boundaries' ? palette.riskHigh : palette.riskMed;
          alpha = 0.95;
          lineWidth = 2.1;
        } else {
          alpha = 0.07;
        }
      } else if (activePath) {
        if (isActiveOut) {
          stroke = isCycleEdge ? palette.accent : palette.edgeActive;
          alpha = 0.95;
          lineWidth = 1.8;
        } else if (isActiveIn) {
          stroke = palette.accent;
          alpha = 0.95;
          lineWidth = 1.8;
        } else {
          alpha = 0.08;
        }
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
      if (isCycleEdge && !isOnShortestPath) {
        ctx.setLineDash([5, 3]);
      }
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      const showArrow =
        (!isFiltering || matchesFilter) &&
        (isOnShortestPath ||
          isOnImpact ||
          isActiveOut ||
          isActiveIn ||
          isCycleEdge ||
          nodes.length <= 65 ||
          cam.zoom >= 0.9);
      if (showArrow) {
        ctx.setLineDash([]);
        ctx.fillStyle = stroke;
        const headLen = Math.min(9, Math.max(5, (isOnShortestPath ? 8.5 : 7) / Math.max(0.6, Math.sqrt(cam.zoom))));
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

    // 2. Nodes: subtle ring + risk fill, dashed cyan cycle ring, path/impact rings, solid cyan selection ring
    for (const n of nodes) {
      const risk = riskByPath.get(n.id);
      const level = risk?.level ?? 'low';
      const fillHex = riskFromPalette(level, palette);
      const isSelected = selectedPath === n.id;
      const isHovered = hoveredPath === n.id;
      const isOnPath = Boolean(pathHighlight.nodeSet?.has(n.id));
      const isImpacted = Boolean(hasImpactOverlay && impactPaths?.has(n.id));
      const isCustomPrimary = Boolean(hasCustomOverlay && overlayHighlight?.primaryPaths.has(n.id));
      const isCustomSecondary = Boolean(hasCustomOverlay && overlayHighlight?.secondaryPaths?.has(n.id));
      const isNeighbor = Boolean(outSet?.has(n.id) || inSet?.has(n.id));
      const matchesFilter = matchingPaths.has(n.id);

      const filterHidden = isFiltering && !matchesFilter && !isSelected && !isHovered;
      let alpha = 1;
      if (filterHidden) {
        alpha = 0.12;
      } else if (hasPathOverlay) {
        if (!isOnPath && !isHovered) alpha = 0.14;
      } else if (hasImpactOverlay) {
        if (!isSelected && !isImpacted && !isHovered) alpha = 0.16;
      } else if (hasCustomOverlay) {
        if (!isCustomPrimary && !isCustomSecondary && !isSelected && !isHovered) alpha = 0.14;
      } else if (activePath && !isSelected && !isHovered && !isNeighbor) {
        alpha = 0.2;
      }

      ctx.save();
      ctx.globalAlpha = alpha;

      if (n.isCycleMember) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.5 / Math.max(0.55, Math.sqrt(cam.zoom));
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (
        !filterHidden &&
        (isSelected || isOnPath || isImpacted || isCustomPrimary || isCustomSecondary)
      ) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + (n.isCycleMember ? 8.5 : 4.5), 0, Math.PI * 2);
        ctx.strokeStyle = isCustomPrimary
          ? overlayHighlight?.mode === 'boundaries'
            ? palette.riskHigh
            : palette.accent
          : isCustomSecondary || (isImpacted && !isSelected && !isOnPath)
            ? palette.riskMed
            : palette.accent;
        ctx.lineWidth = 2.1 / Math.max(0.55, Math.sqrt(cam.zoom));
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
      ctx.fillStyle = isSelected || isHovered || isOnPath ? palette.nodeSelected : palette.nodeFill;
      ctx.fill();
      ctx.strokeStyle = isSelected || isHovered || isOnPath ? palette.accent : fillHex;
      ctx.lineWidth =
        (isSelected || isOnPath ? 2.4 : isHovered ? 2.2 : 1.75) /
        Math.max(0.55, Math.sqrt(cam.zoom));
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(n.x, n.y, Math.max(2.6, n.radius * 0.38), 0, Math.PI * 2);
      ctx.fillStyle = fillHex;
      ctx.fill();

      ctx.restore();
    }

    // 3. Labels (>= 12px) with exact screen-space collision culling
    ctx.restore();
    ctx.save();
    ctx.scale(dpr, dpr);

    const fontSize = 12;
    ctx.font = `500 ${fontSize}px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const prioritized = [...nodes].sort((a, b) => {
      const rank = (n: LayoutNode) => {
        if (n.id === selectedPath) return 0;
        if (pathHighlight.nodeSet?.has(n.id)) return 0;
        if (hasCustomOverlay && overlayHighlight?.primaryPaths.has(n.id)) return 0;
        if (n.id === hoveredPath) return 1;
        if (hasImpactOverlay && impactPaths?.has(n.id)) return 1;
        if (hasCustomOverlay && overlayHighlight?.secondaryPaths?.has(n.id)) return 1;
        if (activePath && (outSet?.has(n.id) || inSet?.has(n.id))) return 2;
        if (n.isCycleMember) return 3;
        if (topHubSet.has(n.id)) return 4;
        return 5;
      };
      return rank(a) - rank(b) || b.inDegree - a.inDegree;
    });

    const placedBoxes: LabelBox[] = [];
    const showAllOnZoom = nodes.length <= 36 ? cam.zoom >= 0.42 : cam.zoom >= 1.25;

    for (const n of prioritized) {
      const isSelected = selectedPath === n.id;
      const isHovered = hoveredPath === n.id;
      const isOnPath = Boolean(pathHighlight.nodeSet?.has(n.id));
      const isImpacted = Boolean(hasImpactOverlay && impactPaths?.has(n.id));
      const isCustomNode = Boolean(
        hasCustomOverlay &&
          (overlayHighlight?.primaryPaths.has(n.id) || overlayHighlight?.secondaryPaths?.has(n.id))
      );
      const isNeighbor = Boolean(activePath && (outSet?.has(n.id) || inSet?.has(n.id)));
      const matchesFilter = matchingPaths.has(n.id);

      let eligible = false;
      if (isFiltering && !matchesFilter && !isSelected && !isHovered) {
        eligible = false;
      } else if (labelMode === 'off') {
        eligible = isSelected || isHovered || isOnPath;
      } else if (labelMode === 'all') {
        eligible = !isFiltering || matchesFilter || isSelected || isHovered || isOnPath;
      } else if (hasPathOverlay) {
        eligible = isOnPath || isHovered;
      } else if (hasImpactOverlay) {
        eligible = isSelected || isImpacted || isHovered;
      } else if (hasCustomOverlay) {
        eligible = isCustomNode || isSelected || isHovered;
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

      if (labelMode !== 'all' && !isSelected && !isHovered && !isOnPath) {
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
      ctx.globalAlpha = isSelected || isHovered || isOnPath ? 1 : isNeighbor || isImpacted ? 0.96 : 0.92;
      ctx.fillStyle = palette.labelBg;
      ctx.fillRect(box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1);

      ctx.fillStyle =
        isSelected || isHovered || isOnPath || n.isCycleMember
          ? palette.accent
          : isImpacted
            ? palette.riskMed
            : palette.labelText;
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
  }, [
    size,
    palette,
    selectedPath,
    hoveredPath,
    matchingPaths,
    filter,
    searchQuery,
    labelMode,
    pathHighlight,
    impactPaths,
    overlayHighlight,
    scheduleDraw,
  ]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (zoomHintTimerRef.current !== null) window.clearTimeout(zoomHintTimerRef.current);
    };
  }, []);

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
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
  }, []);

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

  const handleDownloadPng = () => {
    const srcCanvas = canvasRef.current;
    if (!srcCanvas) return;
    const headerHeight = 44;
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = srcCanvas.width;
    exportCanvas.height = srcCanvas.height + headerHeight * (window.devicePixelRatio || 1);
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

    ctx.save();
    ctx.scale(dpr, dpr);
    const logicalW = exportCanvas.width / dpr;
    ctx.fillStyle = palette.labelBg;
    ctx.fillRect(0, 0, logicalW, headerHeight);
    ctx.fillStyle = palette.edge;
    ctx.fillRect(0, headerHeight - 1, logicalW, 1);

    ctx.font = '600 13px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = palette.accent;
    ctx.textBaseline = 'middle';
    ctx.fillText(`Repo X-Ray  ·  ${repoFullName} (${branch})`, 16, headerHeight / 2);

    const summaryText = `${graph.nodes.length} files · ${graph.edges.length} edges · ${cycleCountTotal} ${cycleCountTotal === 1 ? 'cycle' : 'cycles'}`;
    ctx.font = '500 12px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = palette.labelText;
    ctx.textAlign = 'right';
    ctx.fillText(summaryText, logicalW - 16, headerHeight / 2);
    ctx.restore();

    ctx.drawImage(srcCanvas, 0, headerHeight * dpr);

    const dataUrl = exportCanvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = safeFilename(repoFullName, 'png');
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    onToast?.('Downloaded graph PNG snapshot');
  };

  const isFilteringActive = filter !== 'all' || searchQuery.trim().length > 0;
  const hasActiveOverlay = Boolean(
    (shortestPath && shortestPath.length > 0) ||
      (impactPaths && impactPaths.size > 0 && selectedPath) ||
      (overlayHighlight &&
        (overlayHighlight.primaryPaths.size > 0 || (overlayHighlight.secondaryPaths?.size ?? 0) > 0))
  );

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
      className="flex flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--panel)]"
    >
      {/* Top filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--panel)] px-3 py-2">
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 lg:w-auto lg:flex-1">
          <div className="relative w-full basis-full min-w-0 sm:w-auto sm:basis-auto sm:flex-initial">
            <label htmlFor="graph-search-input" className="sr-only">
              Search files in graph
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
              aria-hidden="true"
            />
            <input
              id="graph-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter files..."
              className="h-10 w-full rounded-md border border-[var(--border)] bg-[var(--bg)] pr-7 pl-8 font-mono text-xs text-[var(--text)] placeholder:font-sans placeholder:text-[var(--muted)] focus:border-[var(--accent)] sm:h-8 sm:w-52"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear graph filter"
                className="absolute top-1/2 right-1.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="Filter graph nodes"
            className="flex w-full flex-wrap items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--bg)] p-0.5 sm:w-auto"
          >
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={filter === opt.id}
                onClick={() => setFilter(opt.id)}
                className={`h-10 shrink-0 whitespace-nowrap rounded px-2 text-xs font-medium transition-colors duration-150 sm:h-7 sm:px-2.5 ${
                  filter === opt.id
                    ? 'bg-[var(--raised)] text-[var(--text)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {opt.label}
                <span className="ml-1 font-mono text-xs text-[var(--muted)] tabular-nums">
                  {opt.count}
                </span>
              </button>
            ))}
          </div>

          {isFilteringActive && (
            <span
              role="status"
              className="shrink-0 font-mono text-xs text-[var(--muted)] tabular-nums"
            >
              <span className="font-semibold text-[var(--accent)]">
                {filteredNodeList.length}
              </span>{' '}
              matching {filteredNodeList.length === 1 ? 'file' : 'files'}
            </span>
          )}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
          <button
            type="button"
            onClick={() => setPathBarOpen((prev) => !prev)}
            aria-expanded={pathBarOpen}
            className={`flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors duration-150 sm:h-8 ${
              pathBarOpen || pathFrom || pathTo
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
            }`}
          >
            <Route className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Path finder</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadPng}
            aria-label="Download PNG snapshot of graph"
            className="flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--text)] sm:h-8"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            <span>PNG</span>
          </button>

          <button
            type="button"
            onClick={() => setListOpen((prev) => !prev)}
            aria-expanded={listOpen}
            className={`flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors duration-150 sm:h-8 ${
              listOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
            }`}
          >
            <List className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Node list</span>
          </button>
        </div>
      </div>

      {pathBarOpen && (
        <div
          aria-label="Shortest dependency path finder"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs"
        >
          <span className="w-full font-medium text-[var(--muted)] sm:w-auto">Shortest path:</span>
          <label htmlFor="path-from-select" className="sr-only">
            Start file
          </label>
          <select
            id="path-from-select"
            value={pathFrom ?? ''}
            onChange={(e) => onChangePathFrom(e.target.value || null)}
            className="h-9 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--panel)] px-2 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] sm:h-7 sm:flex-initial sm:max-w-[220px]"
          >
            <option value="">From file…</option>
            {sortedAllPaths.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              const prevFrom = pathFrom;
              onChangePathFrom(pathTo);
              onChangePathTo(prevFrom);
            }}
            aria-label="Swap start and end files"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--panel)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] sm:h-7 sm:w-7"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <label htmlFor="path-to-select" className="sr-only">
            Target file
          </label>
          <select
            id="path-to-select"
            value={pathTo ?? ''}
            onChange={(e) => onChangePathTo(e.target.value || null)}
            className="h-9 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--panel)] px-2 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] sm:h-7 sm:flex-initial sm:max-w-[220px]"
          >
            <option value="">To file…</option>
            {sortedAllPaths.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          {(pathFrom || pathTo) && (
            <button
              type="button"
              onClick={() => {
                onChangePathFrom(null);
                onChangePathTo(null);
              }}
              className="inline-flex h-9 items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--panel)] px-2 text-xs text-[var(--muted)] hover:text-[var(--text)] sm:h-7"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              Clear
            </button>
          )}

          {pathFrom && pathTo && (
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
              {shortestPath ? (
                <>
                  <span className="font-sans font-medium text-[var(--accent)]">
                    {shortestPath.length - 1} {shortestPath.length - 1 === 1 ? 'hop' : 'hops'}:
                  </span>
                  {shortestPath.map((nodePath, idx) => (
                    <span key={nodePath} className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectPath(nodePath)}
                        className="text-[var(--text)] underline decoration-[var(--accent)] underline-offset-4 hover:text-[var(--accent)]"
                      >
                        {shortFileName(nodePath)}
                      </button>
                      {idx < shortestPath.length - 1 && (
                        <span className="text-[var(--muted)]" aria-hidden="true">
                          →
                        </span>
                      )}
                    </span>
                  ))}
                </>
              ) : (
                <span className="font-sans text-[var(--risk-med)]">
                  No directed import path from {shortFileName(pathFrom)} to {shortFileName(pathTo)}.
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Canvas + floating controls + optional keyboard list */}
      <div className="relative flex h-[340px] sm:h-[480px]">
        {listOpen && (
          <div
            aria-label="Keyboard-accessible file list"
            className="shadow-float absolute inset-0 z-20 flex w-full flex-col border-r border-[var(--border)] bg-[var(--panel)] sm:static sm:w-64 sm:max-w-[85vw] sm:shadow-none sm:shrink-0"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2 text-xs text-[var(--muted)]">
              <span className="tabular-nums">
                {filteredNodeList.length} matching{' '}
                {filteredNodeList.length === 1 ? 'file' : 'files'}
              </span>
              <button
                type="button"
                onClick={() => setListOpen(false)}
                aria-label="Close node list"
                className="flex h-8 w-8 items-center justify-center rounded text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <ul className="flex-1 divide-y divide-[var(--border)] overflow-y-auto">
              {filteredNodeList.length === 0 ? (
                <li className="p-3 text-xs text-[var(--muted)]">No files match the current filter.</li>
              ) : (
                filteredNodeList.map((n) => {
                  const r = riskByPath.get(n.path);
                  const active = selectedPath === n.path;
                  return (
                    <li key={n.path}>
                      <button
                        type="button"
                        onClick={() => onSelectPath(n.path)}
                        className={`flex min-h-[40px] w-full items-center justify-between gap-2 px-3 py-1.5 text-left transition-colors duration-150 ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--text)] hover:bg-[var(--raised)]'
                        }`}
                      >
                        <span className="truncate font-mono text-xs">{n.path}</span>
                        <span className="shrink-0 font-mono text-xs text-[var(--muted)] tabular-nums">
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
            aria-label={`Interactive dependency graph with ${graph.nodes.length} files and ${graph.edges.length} internal imports. Use the Node list button or Riskiest table for keyboard selection.`}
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
            className="shadow-float absolute right-3 bottom-3 z-10 flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--panel)] p-1"
          >
            <button
              type="button"
              onClick={cycleLabelMode}
              aria-label={`Cycle graph labels (currently ${labelMode})`}
              className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded px-2.5 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] sm:h-7"
            >
              <Tag className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
              <span>Labels: {labelMode}</span>
            </button>
            <div className="h-4 w-px bg-[var(--border)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => zoomBy(1.22)}
              aria-label="Zoom in graph"
              className="flex h-9 w-9 items-center justify-center rounded text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] sm:h-7 sm:w-7"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => zoomBy(0.82)}
              aria-label="Zoom out graph"
              className="flex h-9 w-9 items-center justify-center rounded text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] sm:h-7 sm:w-7"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={fitView}
              aria-label="Fit graph to view"
              className="flex h-9 items-center gap-1 whitespace-nowrap rounded px-2.5 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] sm:h-7"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              <span>Fit</span>
            </button>
          </div>

          {hoveredPath && (
            <div className="shadow-float pointer-events-none absolute top-3 left-3 max-w-xs truncate rounded-md border border-[var(--border-strong)] bg-[var(--raised)] px-2.5 py-1 font-mono text-xs text-[var(--text)] tabular-nums">
              {hoveredPath}
              <span className="ml-2 text-[var(--muted)]">
                score {riskByPath.get(hoveredPath)?.score ?? 0}
              </span>
            </div>
          )}

          {isFilteringActive && hasActiveOverlay && (
            <div
              role="status"
              className="shadow-float pointer-events-none absolute bottom-3 left-3 rounded-md border border-[var(--accent)]/60 bg-[var(--panel)] px-2.5 py-1 text-xs text-[var(--text)]"
            >
              Filter active: narrowing overlay to{' '}
              <span className="font-mono font-semibold text-[var(--accent)] tabular-nums">
                {filteredNodeList.length}
              </span>{' '}
              matching {filteredNodeList.length === 1 ? 'file' : 'files'}
            </div>
          )}

          {zoomHintVisible && (
            <div
              role="status"
              className="shadow-float pointer-events-none absolute top-3 right-3 rounded-md border border-[var(--border-strong)] bg-[var(--raised)] px-2.5 py-1 text-xs text-[var(--text)]"
            >
              Hold <kbd className="font-mono text-[var(--accent)]">Ctrl</kbd> /{' '}
              <kbd className="font-mono text-[var(--accent)]">⌘</kbd> + scroll to zoom
            </div>
          )}
        </div>
      </div>

      {/* Compact legend footer */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[var(--border)] bg-[var(--panel)] px-3 py-2 text-xs text-[var(--muted)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full border-2 border-[var(--risk-high)] bg-[var(--bg)]"
              aria-hidden="true"
            />
            High (65–100)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full border-2 border-[var(--risk-med)] bg-[var(--bg)]"
              aria-hidden="true"
            />
            Med (35–64)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full border-2 border-[var(--risk-low)] bg-[var(--bg)]"
              aria-hidden="true"
            />
            Low (0–34)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-3 w-3 rounded-full border border-dashed border-[var(--accent)]"
              aria-hidden="true"
            />
            Cycle
          </span>
        </div>
        <span>Size = LOC · Drag to pan · Ctrl/⌘ + scroll to zoom · Click node to inspect</span>
      </div>
    </section>
  );
}
