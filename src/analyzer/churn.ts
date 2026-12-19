import { z } from 'zod';
import {
  AnalyzerError,
  MAX_PARALLEL_REQUESTS,
  REQUEST_TIMEOUT_MS,
  type RiskScore,
} from './types';

export interface FileChurnStat {
  path: string;
  touches: number;
  lastTouchedAt: string | null;
}

export interface RepoChurnData {
  repoFullName: string;
  branch: string;
  fetchedAt: string;
  commitsListed: number;
  commitsSampled: number;
  isRateLimited: boolean;
  note: string;
  files: Record<string, FileChurnStat>;
}

export interface HotspotScore {
  path: string;
  riskScore: number;
  touches: number;
  changeFrequency: number;
  hotspotScore: number;
}

const GitHubCommitListItemSchema = z.object({
  sha: z.string().min(7),
  commit: z
    .object({
      author: z
        .object({
          date: z.string().optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
});

const GitHubCommitDetailSchema = z.object({
  sha: z.string().min(7),
  commit: z
    .object({
      author: z
        .object({
          date: z.string().optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
  files: z
    .array(
      z.object({
        filename: z.string().min(1),
      })
    )
    .default([]),
});

export const SAMPLE_CHURN_DATA: RepoChurnData = {
  repoFullName: 'sample/sample-shop',
  branch: 'main',
  fetchedAt: '2026-12-01T00:00:00.000Z',
  commitsListed: 100,
  commitsSampled: 100,
  isRateLimited: false,
  note: 'Sampled from last 100 commits (built-in sample-shop history)',
  files: {
    'src/orders.ts': { path: 'src/orders.ts', touches: 34, lastTouchedAt: '2026-11-28T10:00:00Z' },
    'src/payments.ts': { path: 'src/payments.ts', touches: 27, lastTouchedAt: '2026-11-27T16:30:00Z' },
    'src/catalog.ts': { path: 'src/catalog.ts', touches: 19, lastTouchedAt: '2026-11-25T14:20:00Z' },
    'src/types.ts': { path: 'src/types.ts', touches: 14, lastTouchedAt: '2026-11-24T09:15:00Z' },
    'src/index.ts': { path: 'src/index.ts', touches: 12, lastTouchedAt: '2026-11-22T11:45:00Z' },
    'src/utils/currency.ts': { path: 'src/utils/currency.ts', touches: 9, lastTouchedAt: '2026-11-18T08:00:00Z' },
    'src/__tests__/catalog.test.ts': { path: 'src/__tests__/catalog.test.ts', touches: 8, lastTouchedAt: '2026-11-20T12:10:00Z' },
    'src/config.ts': { path: 'src/config.ts', touches: 5, lastTouchedAt: '2026-11-10T15:00:00Z' },
    'src/legacy/promo.ts': { path: 'src/legacy/promo.ts', touches: 1, lastTouchedAt: '2025-04-02T12:00:00Z' },
  },
};

/**
 * Computes `Hotspot = riskScore * changeFrequency` (0-100), where
 * `changeFrequency = fileTouches / maxTouchesAcrossAnalyzedFiles`.
 */
export function computeHotspotScores(
  riskScores: RiskScore[],
  churnData: RepoChurnData | null
): Map<string, HotspotScore> {
  const result = new Map<string, HotspotScore>();
  if (!churnData) return result;

  let maxTouches = 0;
  for (const r of riskScores) {
    const t = churnData.files[r.path]?.touches ?? 0;
    if (t > maxTouches) maxTouches = t;
  }

  for (const r of riskScores) {
    const touches = churnData.files[r.path]?.touches ?? 0;
    const changeFrequency = maxTouches > 0 ? touches / maxTouches : 0;
    const hotspotScore = Math.min(100, Math.round(r.score * changeFrequency));
    result.set(r.path, {
      path: r.path,
      riskScore: r.score,
      touches,
      changeFrequency,
      hotspotScore,
    });
  }

  return result;
}

export const UNAUTHENTICATED_CHURN_LIMIT = 15;
export const AUTHENTICATED_CHURN_LIMIT = 100;

export interface FetchChurnOptions {
  token?: string;
  signal?: AbortSignal;
  limit?: number;
  onProgress?: (sampled: number, total: number) => void;
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      credentials: 'omit',
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new AnalyzerError('ABORTED', 'Churn sampling cancelled.');
    }
    throw new AnalyzerError(
      'NETWORK_OFFLINE',
      'Could not reach GitHub while sampling commit history.',
      { cause: err }
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchRepoChurn(
  owner: string,
  repo: string,
  branch: string,
  options: FetchChurnOptions = {}
): Promise<RepoChurnData> {
  const { token, signal, limit, onProgress } = options;
  const trimmedToken = token?.trim() ?? '';
  const hasToken = trimmedToken.length > 0;
  const maxCommits = Math.min(
    AUTHENTICATED_CHURN_LIMIT,
    Math.max(1, limit ?? (hasToken ? AUTHENTICATED_CHURN_LIMIT : UNAUTHENTICATED_CHURN_LIMIT))
  );
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (hasToken) {
    headers.Authorization = `Bearer ${trimmedToken}`;
  }

  const fullName = `${owner}/${repo}`;
  const commitsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=${maxCommits}`;
  const listRes = await fetchJsonWithTimeout(commitsUrl, headers, signal);

  if (
    listRes.status === 429 ||
    (listRes.status === 403 && listRes.headers.get('x-ratelimit-remaining') === '0')
  ) {
    return {
      repoFullName: fullName,
      branch,
      fetchedAt: new Date().toISOString(),
      commitsListed: 0,
      commitsSampled: 0,
      isRateLimited: true,
      note: hasToken
        ? 'GitHub rate limit reached while reading recent commits.'
        : 'Rate-limited by GitHub unauthenticated quota (60 req/hr). Add a session token to sample commit churn.',
      files: {},
    };
  }

  if (!listRes.ok) {
    throw new AnalyzerError(
      'HTTP_ERROR',
      `GitHub returned HTTP ${listRes.status} while loading commit history.`,
      { status: listRes.status }
    );
  }

  const rawList: unknown = await listRes.json();
  const parsedList = z.array(GitHubCommitListItemSchema).safeParse(rawList);
  if (!parsedList.success) {
    throw new AnalyzerError('INVALID_RESPONSE', 'Unexpected commit list format from GitHub.');
  }

  const commits = parsedList.data;
  if (commits.length === 0) {
    return {
      repoFullName: fullName,
      branch,
      fetchedAt: new Date().toISOString(),
      commitsListed: 0,
      commitsSampled: 0,
      isRateLimited: false,
      note: 'No commits found on this branch.',
      files: {},
    };
  }

  // Respect remaining API budget so unauthenticated browsers don't exhaust all 60 req/hr blindly
  const remainingHeader = listRes.headers.get('x-ratelimit-remaining');
  const remaining = remainingHeader !== null ? Number(remainingHeader) : null;
  let targetCommits = commits;
  let cappedByBudget = false;

  if (!hasToken && remaining !== null && Number.isFinite(remaining)) {
    const safeBudget = Math.max(0, Math.min(commits.length, remaining - 5));
    if (safeBudget < commits.length) {
      targetCommits = commits.slice(0, safeBudget);
      cappedByBudget = true;
    }
  }

  if (targetCommits.length === 0) {
    return {
      repoFullName: fullName,
      branch,
      fetchedAt: new Date().toISOString(),
      commitsListed: commits.length,
      commitsSampled: 0,
      isRateLimited: true,
      note: `GitHub API budget too low (${remaining ?? 0} remaining). Add a session token to sample the last ${commits.length} commits.`,
      files: {},
    };
  }

  const files: Record<string, FileChurnStat> = {};
  let nextIndex = 0;
  let commitsSampled = 0;
  let hitRateLimit = cappedByBudget;
  let stopFetching = false;

  onProgress?.(0, targetCommits.length);

  const worker = async (): Promise<void> => {
    while (nextIndex < targetCommits.length && !stopFetching) {
      if (signal?.aborted) {
        throw new AnalyzerError('ABORTED', 'Churn sampling cancelled.');
      }
      const idx = nextIndex;
      nextIndex += 1;
      const item = targetCommits[idx]!;
      const commitUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(item.sha)}`;

      try {
        const res = await fetchJsonWithTimeout(commitUrl, headers, signal);
        if (
          res.status === 429 ||
          (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')
        ) {
          hitRateLimit = true;
          stopFetching = true;
          return;
        }
        if (!res.ok) {
          continue;
        }
        const detailJson: unknown = await res.json();
        const parsedDetail = GitHubCommitDetailSchema.safeParse(detailJson);
        if (!parsedDetail.success) continue;

        commitsSampled += 1;
        onProgress?.(commitsSampled, targetCommits.length);

        const touchedAt =
          parsedDetail.data.commit?.author?.date ?? item.commit?.author?.date ?? null;
        const uniquePaths = new Set(parsedDetail.data.files.map((f) => f.filename));
        for (const filePath of uniquePaths) {
          const existing = files[filePath];
          if (existing) {
            existing.touches += 1;
            if (touchedAt && (!existing.lastTouchedAt || touchedAt > existing.lastTouchedAt)) {
              existing.lastTouchedAt = touchedAt;
            }
          } else {
            files[filePath] = {
              path: filePath,
              touches: 1,
              lastTouchedAt: touchedAt,
            };
          }
        }
      } catch (err) {
        if (err instanceof AnalyzerError && err.code === 'ABORTED') throw err;
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(MAX_PARALLEL_REQUESTS, targetCommits.length) },
    () => worker()
  );
  await Promise.all(workers);

  const note = hitRateLimit
    ? `Sampled from ${commitsSampled} of ${commits.length} recent commits (paused early to respect GitHub rate limit)`
    : !hasToken
      ? `Sampled from last ${commitsSampled} ${commitsSampled === 1 ? 'commit' : 'commits'} (unauthenticated cap: ${UNAUTHENTICATED_CHURN_LIMIT}; add a token for up to ${AUTHENTICATED_CHURN_LIMIT})`
      : `Sampled from last ${commitsSampled} ${commitsSampled === 1 ? 'commit' : 'commits'}`;

  return {
    repoFullName: fullName,
    branch,
    fetchedAt: new Date().toISOString(),
    commitsListed: commits.length,
    commitsSampled,
    isRateLimited: hitRateLimit,
    note,
    files,
  };
}
