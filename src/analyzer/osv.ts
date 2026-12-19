import { z } from 'zod';
import type { PackageDependencyItem } from './knip';

export interface OsvVulnerabilitySummary {
  id: string;
  summary: string | null;
  url: string;
  aliases: string[];
}

export interface OsvPackageResult {
  packageName: string;
  checkedVersion: string;
  vulnerabilities: OsvVulnerabilitySummary[];
}

export interface OsvAuditResult {
  status: 'checked' | 'unavailable' | 'no-concrete-versions';
  checkedCount: number;
  vulnerablePackageCount: number;
  vulnerabilitiesByPackage: Record<string, OsvPackageResult>;
}

const OsvBatchResponseSchema = z.object({
  results: z.array(
    z.object({
      vulns: z
        .array(
          z.object({
            id: z.string().min(1),
            modified: z.string().optional(),
          })
        )
        .optional(),
    })
  ),
});

const OsvVulnDetailSchema = z.object({
  id: z.string().min(1),
  summary: z.string().optional(),
  aliases: z.array(z.string()).optional(),
});

const OSV_TIMEOUT_MS = 8_000;
const MAX_OSV_PACKAGES = 60;
const MAX_DETAIL_FETCHES = 10;

/**
 * Normalizes a declared npm version range into a concrete floor semver when safe
 * (e.g. "^4.17.21" -> "4.17.21", "~1.2.3" -> "1.2.3", "=2.0.0" -> "2.0.0").
 * Complex ranges ("^1 || ^2", "*", "latest", "workspace:*") return null.
 */
export function parseDeclaredSemver(rawVersion: string): string | null {
  const trimmed = rawVersion.trim();
  if (!trimmed || /\s|\|\||\*|workspace:|file:|git:|https?:/i.test(trimmed)) {
    return null;
  }
  const match = trimmed.match(/^(?:[~^=v]|>=)?\s*(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$/);
  return match ? (match[1] ?? null) : null;
}

export function buildOsvBatchQueries(deps: PackageDependencyItem[]): Array<{
  packageName: string;
  version: string;
}> {
  const queries: Array<{ packageName: string; version: string }> = [];
  const seen = new Set<string>();

  for (const dep of deps) {
    if (queries.length >= MAX_OSV_PACKAGES) break;
    if (seen.has(dep.name)) continue;
    const version = parseDeclaredSemver(dep.declaredVersion);
    if (!version) continue;
    seen.add(dep.name);
    queries.push({ packageName: dep.name, version });
  }

  return queries;
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  outerSignal?: AbortSignal
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OSV_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();

  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      return null;
    }
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      credentials: 'omit',
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Queries OSV.dev public vulnerability API for declared npm packages.
 * Intentionally fails silently offline or on API errors so offline usage remains quiet.
 */
export async function checkOsvVulnerabilities(
  deps: PackageDependencyItem[],
  signal?: AbortSignal
): Promise<OsvAuditResult> {
  const queries = buildOsvBatchQueries(deps);
  if (queries.length === 0) {
    return {
      status: 'no-concrete-versions',
      checkedCount: 0,
      vulnerablePackageCount: 0,
      vulnerabilitiesByPackage: {},
    };
  }

  const response = await fetchJsonWithTimeout(
    'https://api.osv.dev/v1/querybatch',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        queries: queries.map((q) => ({
          package: { ecosystem: 'npm', name: q.packageName },
          version: q.version,
        })),
      }),
    },
    signal
  );

  if (!response || !response.ok) {
    return {
      status: 'unavailable',
      checkedCount: 0,
      vulnerablePackageCount: 0,
      vulnerabilitiesByPackage: {},
    };
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    return {
      status: 'unavailable',
      checkedCount: 0,
      vulnerablePackageCount: 0,
      vulnerabilitiesByPackage: {},
    };
  }

  const parsed = OsvBatchResponseSchema.safeParse(rawJson);
  if (!parsed.success || parsed.data.results.length !== queries.length) {
    return {
      status: 'unavailable',
      checkedCount: 0,
      vulnerablePackageCount: 0,
      vulnerabilitiesByPackage: {},
    };
  }

  const rawByPkg = new Map<string, { version: string; ids: string[] }>();
  const uniqueIds: string[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < queries.length; i += 1) {
    const query = queries[i]!;
    const vulns = parsed.data.results[i]?.vulns ?? [];
    if (vulns.length === 0) continue;

    const ids = vulns.map((v) => v.id);
    rawByPkg.set(query.packageName, { version: query.version, ids });
    for (const id of ids) {
      if (!seenIds.has(id) && uniqueIds.length < MAX_DETAIL_FETCHES) {
        seenIds.add(id);
        uniqueIds.push(id);
      }
    }
  }

  // Best-effort lookup of human-readable summaries for up to 10 advisories
  const detailMap = new Map<string, { summary: string | null; aliases: string[] }>();
  await Promise.all(
    uniqueIds.map(async (id) => {
      const res = await fetchJsonWithTimeout(
        `https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`,
        { method: 'GET' },
        signal
      );
      if (!res || !res.ok) return;
      try {
        const json: unknown = await res.json();
        const detail = OsvVulnDetailSchema.safeParse(json);
        if (detail.success) {
          detailMap.set(id, {
            summary: detail.data.summary ?? null,
            aliases: detail.data.aliases ?? [],
          });
        }
      } catch {
        // Ignore single detail parse failures silently
      }
    })
  );

  const vulnerabilitiesByPackage: Record<string, OsvPackageResult> = {};
  let vulnerablePackageCount = 0;

  for (const [packageName, entry] of rawByPkg.entries()) {
    vulnerablePackageCount += 1;
    vulnerabilitiesByPackage[packageName] = {
      packageName,
      checkedVersion: entry.version,
      vulnerabilities: entry.ids.map((id) => {
        const info = detailMap.get(id);
        return {
          id,
          summary: info?.summary ?? null,
          aliases: info?.aliases ?? [],
          url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
        };
      }),
    };
  }

  return {
    status: 'checked',
    checkedCount: queries.length,
    vulnerablePackageCount,
    vulnerabilitiesByPackage,
  };
}
