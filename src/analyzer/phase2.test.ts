import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTHENTICATED_CHURN_LIMIT,
  SAMPLE_CHURN_DATA,
  UNAUTHENTICATED_CHURN_LIMIT,
  computeHotspotScores,
  fetchRepoChurn,
} from './churn';
import {
  buildAiContextPack,
  redactSecretContent,
  scanFilesForSecrets,
} from './contextPack';
import {
  computeRepoHealthGrade,
  generateBadgeMarkdown,
  generateHealthBadgeSvg,
  generateMermaidDiagram,
} from './exports';
import {
  computeImpactAnalysis,
  findShortestDependencyPath,
} from './impact';
import { analyzeSampleRepo } from './report';
import { getReportSourceMap } from './sourceStore';

describe('Phase 2 analyzers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes transitive reverse-dependency impact ranked by risk', () => {
    const report = analyzeSampleRepo();
    const impact = computeImpactAnalysis('src/utils/currency.ts', report.graph, report.riskScores);

    expect(impact.affectedCount).toBeGreaterThanOrEqual(5);
    expect(impact.directCount).toBeGreaterThanOrEqual(4);
    expect(impact.dependents.some((d) => d.path === 'src/orders.ts')).toBe(true);
    // Ranked descending by risk score
    for (let i = 1; i < impact.dependents.length; i += 1) {
      expect(impact.dependents[i - 1]!.riskScore).toBeGreaterThanOrEqual(
        impact.dependents[i]!.riskScore
      );
    }
  });

  it('finds shortest directed dependency path and returns null when unreachable', () => {
    const report = analyzeSampleRepo();
    const path = findShortestDependencyPath('src/index.ts', 'src/payments.ts', report.graph);
    expect(path).toEqual(['src/index.ts', 'src/orders.ts', 'src/payments.ts']);

    const selfPath = findShortestDependencyPath('src/orders.ts', 'src/orders.ts', report.graph);
    expect(selfPath).toEqual(['src/orders.ts']);

    const missing = findShortestDependencyPath('src/legacy/promo.ts', 'src/orders.ts', report.graph);
    expect(missing).toBeNull();
  });

  it('computes health grade, SVG badge, Markdown badge, and Mermaid diagram', () => {
    const report = analyzeSampleRepo();
    const grade = computeRepoHealthGrade(report);
    expect(['A', 'B', 'C', 'D', 'F']).toContain(grade.grade);
    expect(grade.score).toBeGreaterThanOrEqual(0);
    expect(grade.score).toBeLessThanOrEqual(100);

    const svg = generateHealthBadgeSvg(report);
    expect(svg).toContain('<svg');
    expect(svg).toContain('Repo X-Ray');
    expect(svg).toContain(`Grade ${grade.grade}`);

    const md = generateBadgeMarkdown(report);
    expect(md).toContain('[![Repo X-Ray Health:');
    expect(md).toContain('https://repo-xray.pages.dev/?repo=');

    const mermaid = generateMermaidDiagram(report);
    expect(mermaid).toContain('flowchart LR');
    expect(mermaid).toContain('-.->');
    expect(mermaid).toContain('src/orders.ts');
  });

  it('builds AI context pack prioritized by reading order with zero-char secret masking and dynamic fences', () => {
    const report = analyzeSampleRepo();
    const sourceMap = new Map(getReportSourceMap(report));
    const fakeGithubPat = 'ghp_1234567890abcdefghij1234567890abcd';
    sourceMap.set(
      'src/config.ts',
      `${sourceMap.get('src/config.ts') ?? ''}\nconst tok = "${fakeGithubPat}";\nconst md = \`\`\`ts\nhello\n\`\`\`;\nconst deep = \`\`\`\`\nnested\n\`\`\`\`\n`
    );

    const warnings = scanFilesForSecrets([{ path: 'src/config.ts', content: sourceMap.get('src/config.ts')! }]);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]!.kind).toBe('GitHub Token');
    expect(warnings[0]!.maskedPreview).toBe('••••••••');
    expect(warnings[0]!.maskedPreview).not.toContain('ghp_');
    expect(warnings[0]!.maskedPreview).not.toContain('abcd');

    const redacted = redactSecretContent(sourceMap.get('src/config.ts')!);
    expect(redacted).not.toContain(fakeGithubPat);
    expect(redacted).toContain('[REDACTED:GitHub Token]');

    const pack = buildAiContextPack(report, sourceMap, {
      maxFiles: 8,
      includeSources: true,
      redactSecrets: true,
    });
    expect(pack.includedFiles.length).toBe(8);
    expect(pack.includedFiles[0]).toBe('src/index.ts');
    expect(pack.estimatedTokens).toBeGreaterThan(100);
    expect(pack.secretWarnings.length).toBeGreaterThan(0);
    expect(pack.text).not.toContain(fakeGithubPat);
    expect(pack.text).toContain('[REDACTED:GitHub Token]');
    // Dynamic fence around src/config.ts must exceed 4 backticks present in file body
    expect(pack.text).toContain('`````ts\n');
  });

  it('caps unauthenticated churn at 15 commits and uses 100 commits with a token', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/commits?')) {
          return new Response(
            JSON.stringify([
              { sha: 'ccc1111111', commit: { author: { date: '2026-12-01T00:00:00Z' } } },
            ]),
            { status: 200, headers: { 'x-ratelimit-remaining': '40' } }
          );
        }
        return new Response(
          JSON.stringify({ sha: 'ccc1111111', files: [{ filename: 'src/index.ts' }] }),
          { status: 200, headers: { 'x-ratelimit-remaining': '39' } }
        );
      })
    );

    const anonChurn = await fetchRepoChurn('acme', 'app', 'main');
    expect(requestedUrls[0]).toContain(`per_page=${UNAUTHENTICATED_CHURN_LIMIT}`);
    expect(anonChurn.note).toContain(`${UNAUTHENTICATED_CHURN_LIMIT}`);

    requestedUrls.length = 0;
    await fetchRepoChurn('acme', 'app', 'main', { token: 'ghp_testtoken1234567890' });
    expect(requestedUrls[0]).toContain(`per_page=${AUTHENTICATED_CHURN_LIMIT}`);
  });

  it('computes Hotspot = risk * changeFrequency and degrades gracefully on rate limit', async () => {
    const report = analyzeSampleRepo();
    const hotspots = computeHotspotScores(report.riskScores, SAMPLE_CHURN_DATA);
    const ordersHotspot = hotspots.get('src/orders.ts');
    const promoHotspot = hotspots.get('src/legacy/promo.ts');

    expect(ordersHotspot).toBeDefined();
    expect(ordersHotspot!.touches).toBe(34);
    expect(ordersHotspot!.changeFrequency).toBe(1);
    expect(ordersHotspot!.hotspotScore).toBe(ordersHotspot!.riskScore);
    expect(promoHotspot!.hotspotScore).toBeLessThan(ordersHotspot!.hotspotScore);

    // Mock 2 commits where the 2nd commit hits HTTP 403 rate limit
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        callCount += 1;
        if (url.includes('/commits?')) {
          return new Response(
            JSON.stringify([
              { sha: 'aaaaaaa1111111', commit: { author: { date: '2026-12-01T00:00:00Z' } } },
              { sha: 'bbbbbbb2222222', commit: { author: { date: '2026-11-30T00:00:00Z' } } },
            ]),
            { status: 200, headers: { 'x-ratelimit-remaining': '50' } }
          );
        }
        if (url.includes('aaaaaaa1111111')) {
          return new Response(
            JSON.stringify({
              sha: 'aaaaaaa1111111',
              files: [{ filename: 'src/index.ts' }],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ message: 'rate limit' }),
          { status: 403, headers: { 'x-ratelimit-remaining': '0' } }
        );
      })
    );

    const churn = await fetchRepoChurn('acme', 'app', 'main');
    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(churn.isRateLimited).toBe(true);
    expect(churn.commitsSampled).toBe(1);
    expect(churn.files['src/index.ts']?.touches).toBe(1);
  });
});

