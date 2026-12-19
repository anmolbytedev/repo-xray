import { describe, expect, it } from 'vitest';
import {
  analyzeSampleRepo,
  buildAnalysisReport,
  buildDependencyGraph,
  computeRiskScores,
  findCyclesTarjan,
  formatReportAsJson,
  formatReportAsMarkdown,
  parseGitHubRepoUrl,
  parseSourceFile,
  resolveImportSpecifier,
  shouldSkipPath,
  AnalyzerError,
  type SourceFile,
} from './index';

describe('parseGitHubRepoUrl', () => {
  it('accepts shorthand owner/repo', () => {
    expect(parseGitHubRepoUrl('facebook/react')).toEqual({
      owner: 'facebook',
      repo: 'react',
    });
  });

  it('normalizes full HTTPS URL, .git suffix, and trailing slash', () => {
    expect(parseGitHubRepoUrl('https://github.com/vercel/next.js.git/')).toEqual({
      owner: 'vercel',
      repo: 'next.js',
    });
  });

  it('extracts branch from /tree/<branch> URL including nested slashes', () => {
    expect(parseGitHubRepoUrl('https://github.com/org/project/tree/release/v2.0')).toEqual({
      owner: 'org',
      repo: 'project',
      branch: 'release/v2.0',
    });
  });

  it('accepts github.com without scheme', () => {
    expect(parseGitHubRepoUrl('github.com/pallets/flask')).toEqual({
      owner: 'pallets',
      repo: 'flask',
    });
  });

  it('rejects non-github hosts and unsafe schemes', () => {
    const badInputs = [
      '',
      '   ',
      'https://gitlab.com/org/repo',
      'gitlab.com/org/repo',
      'https://github.com/onlyowner',
      'http://github.com/owner/repo',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'https://user:pass@github.com/owner/repo',
      'https://github.com/owner/repo/blob/main/index.ts',
      'not-a-repo',
    ];
    for (const input of badInputs) {
      expect(() => parseGitHubRepoUrl(input), `expected reject for "${input}"`).toThrow(
        AnalyzerError
      );
    }
  });
});

describe('parseSourceFile (JS/TS)', () => {
  it('extracts static, side-effect, require, dynamic, and re-export imports', () => {
    const code = `
      import React, { useState } from 'react';
      import type { Config } from './types';
      import './styles.css';
      const fs = require('node:fs');
      const lazyMod = () => import('./lazy/widget');
      export { helper } from './utils/helper';
      export * from './constants';
      // import fake from './commented-out';
      /* import alsoFake from './block-comment'; */
      const note = "import fake from './inside-string'";
      const url = "https://example.com/a//b";
    `;
    const result = parseSourceFile('src/app.tsx', code, 'typescript');
    const specs = result.imports.map((i) => i.specifier);

    expect(specs).toContain('react');
    expect(specs).toContain('./types');
    expect(specs).toContain('./styles.css');
    expect(specs).toContain('node:fs');
    expect(specs).toContain('./lazy/widget');
    expect(specs).toContain('./utils/helper');
    expect(specs).toContain('./constants');

    expect(specs).not.toContain('./commented-out');
    expect(specs).not.toContain('./block-comment');
    expect(specs).not.toContain('./inside-string');
    expect(result.parseNote).toBeNull();
  });

  it('computes functions, classes, and branch complexity', () => {
    const code = `
      export class Service {
        run(x: number, y: number): number {
          if (x > 0 && y > 0) {
            return x > y ? x : y;
          }
          for (let i = 0; i < 3; i++) {
            try {
              if (i === 1 || i === 2) continue;
            } catch {
              return 0;
            }
          }
          return 0;
        }
      }
      export const helper = (a?: string) => a ?? 'fallback';
    `;
    const result = parseSourceFile('src/service.ts', code, 'typescript');
    expect(result.classes).toBe(1);
    expect(result.functions).toBeGreaterThanOrEqual(2);
    expect(result.complexity).toBeGreaterThanOrEqual(8);
  });

  it('handles malformed code and binary bytes without throwing', () => {
    const weird = parseSourceFile('src/broken.ts', 'export function ((( { { { { {', 'typescript');
    expect(weird.parseNote).not.toBeNull();

    const binary = parseSourceFile('src/bin.ts', 'abc\0def', 'typescript');
    expect(binary.imports).toEqual([]);
    expect(binary.parseNote).toContain('binary');
  });
});

describe('parseSourceFile (Python)', () => {
  it('extracts import, from-import, multi-line, and relative imports', () => {
    const py = `
import os, sys as system
from collections import defaultdict
from . import helpers, config as cfg
from ..utils.math import (
    clamp,
    lerp,
)
# import commented_out
"""
from docstring_mod import nope
"""
class Runner:
    def execute(self, items):
        for item in items:
            if item and item > 0:
                continue
            elif item == 0 or item is None:
                pass
        return True
`;
    const result = parseSourceFile('app/core/runner.py', py, 'python');
    const specs = result.imports.map((i) => i.specifier);

    expect(specs).toContain('os');
    expect(specs).toContain('sys');
    expect(specs).toContain('collections');
    expect(specs).toContain('.helpers');
    expect(specs).toContain('.config');
    expect(specs).toContain('..utils.math');
    expect(specs).not.toContain('commented_out');
    expect(specs).not.toContain('docstring_mod');

    expect(result.classes).toBe(1);
    expect(result.functions).toBe(1);
    expect(result.complexity).toBeGreaterThanOrEqual(5);
  });
});

describe('resolveImportSpecifier', () => {
  const files = new Set([
    'src/index.ts',
    'src/utils/index.ts',
    'src/components/Button.tsx',
    'src/api/client.ts',
    'pkg/__init__.py',
    'pkg/sub/mod.py',
    'pkg/utils.py',
  ]);

  it('resolves relative extensions, index files, @/ alias, and .js -> .ts ESM imports', () => {
    expect(resolveImportSpecifier('src/index.ts', './utils', files, 'typescript').resolved).toBe(
      'src/utils/index.ts'
    );
    expect(
      resolveImportSpecifier('src/index.ts', '@/components/Button', files, 'typescript').resolved
    ).toBe('src/components/Button.tsx');
    expect(resolveImportSpecifier('src/index.ts', './api/client.js', files, 'typescript').resolved).toBe(
      'src/api/client.ts'
    );
    expect(resolveImportSpecifier('src/index.ts', 'lucide-react', files, 'typescript')).toEqual({
      resolved: null,
      isExternal: true,
    });
  });

  it('resolves Python relative and package imports including __init__.py', () => {
    expect(resolveImportSpecifier('pkg/sub/mod.py', '..utils', files, 'python').resolved).toBe(
      'pkg/utils.py'
    );
    expect(resolveImportSpecifier('pkg/utils.py', 'pkg', files, 'python').resolved).toBe(
      'pkg/__init__.py'
    );
    expect(resolveImportSpecifier('pkg/utils.py', 'json', files, 'python')).toEqual({
      resolved: null,
      isExternal: true,
    });
  });
});

describe('findCyclesTarjan', () => {
  it('returns empty for a DAG', () => {
    const adj = new Map<string, string[]>([
      ['a', ['b', 'c']],
      ['b', ['d']],
      ['c', ['d']],
      ['d', []],
    ]);
    expect(findCyclesTarjan(['a', 'b', 'c', 'd'], adj)).toEqual([]);
  });

  it('finds 2-node, 3-node, and self-loop cycles accurately', () => {
    const adj = new Map<string, string[]>([
      ['a', ['b']],
      ['b', ['a']],
      ['c', ['d']],
      ['d', ['e']],
      ['e', ['c']],
      ['s', ['s']],
      ['x', ['y']],
      ['y', []],
    ]);
    const cycles = findCyclesTarjan(['a', 'b', 'c', 'd', 'e', 's', 'x', 'y'], adj);
    expect(cycles.length).toBe(3);
    expect(cycles.find((c) => c.files.length === 3)?.files).toEqual(['c', 'd', 'e']);
    expect(cycles.find((c) => c.files.length === 2)?.files).toEqual(['a', 'b']);
    expect(cycles.find((c) => c.isSelfLoop)?.files).toEqual(['s']);
  });
});

describe('risk scoring, dead-code, and entry points', () => {
  it('ranks complex central large files higher and breakdown sums to total score', () => {
    const files: SourceFile[] = [
      {
        path: 'src/index.ts',
        language: 'typescript',
        sizeBytes: 200,
        content: `import { hub } from './hub';\nexport const run = () => hub(1);`,
      },
      {
        path: 'src/hub.ts',
        language: 'typescript',
        sizeBytes: 800,
        content: `
          import { a } from './a';
          import { b } from './b';
          export function hub(x: number) {
            if (x > 1 && x < 10) {
              for (let i = 0; i < x; i++) {
                if (i % 2 === 0 || i === 3) a(i);
              }
            }
            return b(x);
          }
        `,
      },
      {
        path: 'src/a.ts',
        language: 'typescript',
        sizeBytes: 100,
        content: `import { hub } from './hub';\nexport const a = (n: number) => n + (hub ? 1 : 0);`,
      },
      {
        path: 'src/b.ts',
        language: 'typescript',
        sizeBytes: 100,
        content: `export const b = (n: number) => n * 2;`,
      },
      {
        path: 'src/orphan.ts',
        language: 'typescript',
        sizeBytes: 120,
        content: `export function neverCalled() { return 42; }`,
      },
      {
        path: 'src/__tests__/hub.test.ts',
        language: 'typescript',
        sizeBytes: 120,
        content: `import { hub } from '../hub';\nexport const t = () => hub(2);`,
      },
    ];

    const built = buildDependencyGraph(files);
    const scores = computeRiskScores(built.graph.nodes);

    expect(scores[0]?.path).toBe('src/hub.ts');
    for (const s of scores) {
      const sum =
        s.breakdown.complexity +
        s.breakdown.centrality +
        s.breakdown.size +
        s.breakdown.outDegree;
      expect(s.score).toBe(Math.min(100, sum));
    }

    expect(built.entryPoints).toContain('src/index.ts');
    const deadPaths = built.deadCodeCandidates.map((d) => d.path);
    expect(deadPaths).toEqual(['src/orphan.ts']);
    expect(deadPaths).not.toContain('src/__tests__/hub.test.ts');
    expect(deadPaths).not.toContain('src/index.ts');
  });

  it('skips lockfiles, binaries, node_modules, and minified files', () => {
    expect(shouldSkipPath('node_modules/react/index.js')).not.toBeNull();
    expect(shouldSkipPath('dist/bundle.min.js')).not.toBeNull();
    expect(shouldSkipPath('package-lock.json')).not.toBeNull();
    expect(shouldSkipPath('assets/logo.png')).not.toBeNull();
    expect(shouldSkipPath('src/core/engine.ts')).toBeNull();
    expect(shouldSkipPath('app/main.py')).toBeNull();
  });
});

describe('embedded sample-shop repo analysis', () => {
  it('finds the deliberate circular import and the dead-code candidate', () => {
    const report = analyzeSampleRepo();

    expect(report.repo.fullName).toBe('sample/sample-shop');
    expect(report.summary.analyzedFiles).toBe(9);
    expect(report.cycles.length).toBe(1);
    expect(report.cycles[0]?.files).toEqual(['src/orders.ts', 'src/payments.ts']);

    const deadPaths = report.deadCodeCandidates.map((d) => d.path);
    expect(deadPaths).toEqual(['src/legacy/promo.ts']);

    expect(report.entryPoints).toContain('src/index.ts');
    expect(report.onboardingOrder[0]?.path).toBe('src/index.ts');

    const json = formatReportAsJson(report);
    const parsed = JSON.parse(json) as { repo: { fullName: string }; cycles: unknown[] };
    expect(parsed.repo.fullName).toBe('sample/sample-shop');
    expect(parsed.cycles.length).toBe(1);

    const md = formatReportAsMarkdown(report);
    expect(md).toContain('# Repo X-Ray Report: sample/sample-shop');
    expect(md).toContain('src/orders.ts');
    expect(md).toContain('src/payments.ts');
    expect(md).toContain('src/legacy/promo.ts');
    expect(md).toContain('verify before deleting');
  });

  it('builds a clean report for a small Python repository fixture', () => {
    const pyFiles: SourceFile[] = [
      {
        path: 'main.py',
        language: 'python',
        sizeBytes: 120,
        content: `from app.service import handle\n\nif __name__ == '__main__':\n    handle()\n`,
      },
      {
        path: 'app/__init__.py',
        language: 'python',
        sizeBytes: 20,
        content: `from .service import handle\n`,
      },
      {
        path: 'app/service.py',
        language: 'python',
        sizeBytes: 160,
        content: `import json\nfrom .repo import load\n\ndef handle():\n    data = load()\n    if data:\n        return json.dumps(data)\n    return '{}'\n`,
      },
      {
        path: 'app/repo.py',
        language: 'python',
        sizeBytes: 100,
        content: `def load():\n    return {'ok': True}\n`,
      },
      {
        path: 'app/unused_helper.py',
        language: 'python',
        sizeBytes: 80,
        content: `def old_fn():\n    return 1\n`,
      },
    ];

    const report = buildAnalysisReport({
      repo: {
        owner: 'demo',
        name: 'py-api',
        fullName: 'demo/py-api',
        description: null,
        defaultBranch: 'main',
        analyzedBranch: 'main',
        url: 'https://github.com/demo/py-api',
        isSample: true,
        stars: null,
        language: 'Python',
        sizeKb: 4,
        updatedAt: null,
      },
      files: pyFiles,
      totalTreeFiles: pyFiles.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    expect(report.summary.languages.python).toBe(5);
    expect(report.summary.totalEdges).toBeGreaterThanOrEqual(3);
    expect(report.deadCodeCandidates.map((d) => d.path)).toEqual(['app/unused_helper.py']);
    expect(report.entryPoints).toContain('main.py');
    expect(report.onboardingOrder[0]?.path).toBe('main.py');
    expect(report.graph.builtinModules.some((p) => p.name === 'json')).toBe(true);
    expect(report.graph.externalPackages.some((p) => p.name === 'json')).toBe(false);
  });

  it('normalizes and deduplicates Node builtins separately from third-party packages', () => {
    const files: SourceFile[] = [
      {
        path: 'src/main.tsx',
        language: 'typescript',
        sizeBytes: 120,
        content: `import { readFile } from 'node:fs/promises';\nimport fs from 'fs';\nimport path from 'path';\nimport { z } from 'zod';\nimport { helper } from './helper';\nexport const run = () => [readFile, fs, path, z, helper()];`,
      },
      {
        path: 'src/helper.ts',
        language: 'typescript',
        sizeBytes: 100,
        content: `import { resolve } from 'node:path';\nexport const helper = () => resolve('.');`,
      },
    ];
    const built = buildDependencyGraph(files);
    expect(built.graph.externalPackages).toEqual([{ name: 'zod', count: 1 }]);
    expect(built.graph.builtinModules).toEqual([
      { name: 'node:fs', count: 2 },
      { name: 'node:path', count: 2 },
    ]);
    expect(built.onboardingOrder[0]?.path).toBe('src/main.tsx');
  });

  it('does not label App.tsx as entry when imported by main.tsx (inDegree === 1)', () => {
    const files: SourceFile[] = [
      {
        path: 'src/main.tsx',
        language: 'typescript',
        sizeBytes: 120,
        content: `import App from './App';\nexport const mount = () => App();`,
      },
      {
        path: 'src/App.tsx',
        language: 'typescript',
        sizeBytes: 160,
        content: `import { Button } from './Button';\nexport default function App() { return Button(); }`,
      },
      {
        path: 'src/Button.tsx',
        language: 'typescript',
        sizeBytes: 80,
        content: `export function Button() { return 'ok'; }`,
      },
    ];
    const built = buildDependencyGraph(files);
    const appNode = built.graph.nodes.find((n) => n.path === 'src/App.tsx');
    expect(appNode?.inDegree).toBe(1);
    expect(appNode?.roles).not.toContain('entry');
    expect(built.entryPoints).toEqual(['src/main.tsx']);

    const mainStep = built.onboardingOrder.find((s) => s.path === 'src/main.tsx');
    const appStep = built.onboardingOrder.find((s) => s.path === 'src/App.tsx');
    expect(mainStep?.role).toBe('entry');
    expect(appStep?.role).not.toBe('entry');
  });
});
