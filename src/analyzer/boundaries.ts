import { isTestFile } from './graph';
import type { DependencyGraph } from './types';

export type BoundaryPresetId = 'layered' | 'feature-isolation' | 'no-test-leaks';

export interface BoundaryPresetInfo {
  id: BoundaryPresetId;
  label: string;
  shortDesc: string;
  ruleSummary: string;
}

export const BOUNDARY_PRESETS: BoundaryPresetInfo[] = [
  {
    id: 'layered',
    label: 'Layered architecture',
    shortDesc: 'UI -> services -> utils/lib/types',
    ruleSummary:
      'Lower shared layers (utils, lib, helpers, types, models) must not import upper layers (components, pages, views, routes, services, controllers).',
  },
  {
    id: 'feature-isolation',
    label: 'No cross-feature imports',
    shortDesc: 'Isolate feature/module slices',
    ruleSummary:
      'Modules inside a feature or domain directory (e.g. features/<A>/, modules/<A>/, domains/<A>/) must not import directly into another sibling feature <B>.',
  },
  {
    id: 'no-test-leaks',
    label: 'No test -> src leaks',
    shortDesc: 'Prod code never imports test files',
    ruleSummary:
      'Production source files must never import test files, specs, fixtures, or mock helpers.',
  },
];

export interface BoundaryViolation {
  presetId: BoundaryPresetId;
  presetLabel: string;
  source: string;
  target: string;
  sourceScope?: string;
  targetScope?: string;
  reason: string;
}

export interface BoundaryReport {
  enabledPresets: BoundaryPresetId[];
  violations: BoundaryViolation[];
  countsByPreset: Record<BoundaryPresetId, number>;
}

const VALID_PRESET_SET = new Set<BoundaryPresetId>([
  'layered',
  'feature-isolation',
  'no-test-leaks',
]);

export function parseBoundaryRulesParam(raw: string | null): BoundaryPresetId[] {
  if (!raw) return ['layered', 'feature-isolation', 'no-test-leaks'];
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is BoundaryPresetId => VALID_PRESET_SET.has(s as BoundaryPresetId));
  return parts;
}

export function serializeBoundaryRulesParam(presets: BoundaryPresetId[]): string {
  return presets.join(',');
}

type LayerRank = { rank: number; label: string };

function classifyLayer(filePath: string): LayerRank | null {
  if (isTestFile(filePath)) return null;
  const lower = filePath.toLowerCase();
  const segments = lower.split('/');

  const hasAny = (names: string[]) => segments.some((s) => names.includes(s));

  if (hasAny(['pages', 'routes', 'views', 'screens', 'app', 'components', 'ui', 'widgets'])) {
    return { rank: 3, label: 'presentation/ui' };
  }
  if (hasAny(['services', 'controllers', 'handlers', 'api', 'features', 'domain', 'usecases', 'store'])) {
    return { rank: 2, label: 'service/domain' };
  }
  if (hasAny(['utils', 'lib', 'helpers', 'common', 'shared', 'types', 'models', 'schemas', 'constants', 'config'])) {
    return { rank: 1, label: 'foundation/shared' };
  }
  return null;
}

const SHARED_NON_FEATURE_DIRS = new Set([
  'utils',
  'lib',
  'shared',
  'common',
  'types',
  'models',
  'schemas',
  'config',
  'constants',
  'helpers',
  'hooks',
  'styles',
  'assets',
  'components',
  'ui',
  '__tests__',
  'tests',
  'test',
  'spec',
  '__mocks__',
  'fixtures',
]);

function extractFeatureSlice(filePath: string): string | null {
  if (isTestFile(filePath)) return null;
  const segments = filePath.split('/');
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = (segments[i] ?? '').toLowerCase();
    if ((seg === 'features' || seg === 'modules' || seg === 'domains') && segments[i + 1]) {
      const featureName = segments[i + 1]!;
      if (!SHARED_NON_FEATURE_DIRS.has(featureName.toLowerCase())) {
        return `${seg}/${featureName}`;
      }
    }
  }
  return null;
}

function isTestOrMockArtifact(filePath: string): boolean {
  if (isTestFile(filePath)) return true;
  const lower = filePath.toLowerCase();
  return /(?:^|\/)(?:__mocks__|fixtures?|test-utils|test-helpers)(?:\/|$)/.test(lower);
}

export function evaluateBoundaryPresets(
  graph: DependencyGraph,
  enabledPresets: BoundaryPresetId[]
): BoundaryReport {
  const enabledSet = new Set<BoundaryPresetId>(enabledPresets);
  const violations: BoundaryViolation[] = [];
  const countsByPreset: Record<BoundaryPresetId, number> = {
    layered: 0,
    'feature-isolation': 0,
    'no-test-leaks': 0,
  };

  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue;

    if (enabledSet.has('layered')) {
      const srcLayer = classifyLayer(edge.source);
      const tgtLayer = classifyLayer(edge.target);
      if (srcLayer && tgtLayer && srcLayer.rank < tgtLayer.rank) {
        countsByPreset.layered += 1;
        violations.push({
          presetId: 'layered',
          presetLabel: 'Layered architecture',
          source: edge.source,
          target: edge.target,
          sourceScope: srcLayer.label,
          targetScope: tgtLayer.label,
          reason: `Lower layer (${srcLayer.label}) imports upper layer (${tgtLayer.label}).`,
        });
      }
    }

    if (enabledSet.has('feature-isolation')) {
      const srcFeature = extractFeatureSlice(edge.source);
      const tgtFeature = extractFeatureSlice(edge.target);
      if (srcFeature && tgtFeature && srcFeature !== tgtFeature) {
        countsByPreset['feature-isolation'] += 1;
        violations.push({
          presetId: 'feature-isolation',
          presetLabel: 'No cross-feature imports',
          source: edge.source,
          target: edge.target,
          sourceScope: srcFeature,
          targetScope: tgtFeature,
          reason: `Feature "${srcFeature}" directly imports sibling feature "${tgtFeature}".`,
        });
      }
    }

    if (enabledSet.has('no-test-leaks')) {
      if (!isTestOrMockArtifact(edge.source) && isTestOrMockArtifact(edge.target)) {
        countsByPreset['no-test-leaks'] += 1;
        violations.push({
          presetId: 'no-test-leaks',
          presetLabel: 'No test -> src leaks',
          source: edge.source,
          target: edge.target,
          sourceScope: 'production',
          targetScope: 'test/mock',
          reason: 'Production module imports a test, spec, fixture, or mock file.',
        });
      }
    }
  }

  return {
    enabledPresets: [...enabledSet],
    violations,
    countsByPreset,
  };
}
