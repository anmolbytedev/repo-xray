import { z } from 'zod';
import { detectLanguage } from './parse';
import { buildAnalysisReport } from './report';
import { auxiliaryAuditPriority, isAuxiliaryAuditFile } from './sourceStore';
import {
  AnalyzerError,
  MAX_ANALYZED_FILES,
  MAX_FILE_SIZE_BYTES,
  MAX_PARALLEL_REQUESTS,
  REQUEST_TIMEOUT_MS,
  type AnalysisProgress,
  type AnalysisReport,
  type RepoInfo,
  type RepoTarget,
  type SkippedFileNote,
  type SourceFile,
  type SupportedLanguage,
} from './types';
import { parseGitHubRepoUrl } from './url';

const GitHubRepoSchema = z.object({
  name: z.string().min(1),
  full_name: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
  description: z.string().nullable().optional(),
  default_branch: z.string().min(1),
  html_url: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://github.com/'), 'Repository URL must start with https://github.com/'),
  stargazers_count: z.number().nullable().optional(),
  language: z.string().nullable().optional(),
  size: z.number().nullable().optional(),
  updated_at: z.string().nullable().optional(),
  private: z.boolean().optional(),
});

const GitHubTreeEntrySchema = z.object({
  path: z.string().min(1),
  mode: z.string().optional(),
  type: z.enum(['blob', 'tree', 'commit']),
  size: z.number().optional(),
  sha: z.string().optional(),
});

const GitHubTreeSchema = z.object({
  sha: z.string().optional(),
  truncated: z.boolean().default(false),
  tree: z.array(GitHubTreeEntrySchema),
});

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'vendor',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  'target',
  'third_party',
  'bower_components',
  'storybook-static',
  'playwright-report',
  'test-results',
]);

const LOCKFILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'poetry.lock',
  'pipfile.lock',
  'uv.lock',
  'cargo.lock',
  'go.sum',
  'composer.lock',
  'gemfile.lock',
]);

const BINARY_OR_ASSET_EXTENSIONS = [
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp', '.avif',
  '.mp4', '.webm', '.mov', '.mp3', '.wav', '.ogg', '.woff', '.woff2', '.ttf',
  '.eot', '.otf', '.pdf', '.zip', '.tar', '.gz', '.bz2', '.7z', '.rar',
  '.wasm', '.so', '.dylib', '.dll', '.exe', '.bin', '.pyc', '.pyo', '.class',
  '.map', '.db', '.sqlite', '.sqlite3', '.snap',
];

export function shouldSkipPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  const filename = (segments[segments.length - 1] ?? '').toLowerCase();

  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = (segments[i] ?? '').toLowerCase();
    if (IGNORED_DIRS.has(seg)) {
      return `Ignored directory (${segments[i]})`;
    }
  }

  if (LOCKFILES.has(filename)) {
    return 'Lockfile';
  }

  if (
    filename.endsWith('.min.js') ||
    filename.endsWith('.min.mjs') ||
    filename.endsWith('.min.cjs') ||
    filename.endsWith('.bundle.js') ||
    filename.endsWith('.chunk.js')
  ) {
    return 'Minified or bundled file';
  }

  if (
    filename.endsWith('.generated.ts') ||
    filename.endsWith('.generated.js') ||
    filename.endsWith('.pb.ts') ||
    filename.endsWith('.pb.js') ||
    filename.endsWith('_pb2.py') ||
    filename.endsWith('.g.ts')
  ) {
    return 'Generated file';
  }

  if (BINARY_OR_ASSET_EXTENSIONS.some((ext) => filename.endsWith(ext))) {
    return 'Binary or non-code asset';
  }

  return null;
}

function filePriorityScore(path: string): number {
  const lower = path.toLowerCase();
  const depth = path.split('/').length - 1;
  let score = 0;

  if (
    lower.startsWith('src/') ||
    lower.startsWith('app/') ||
    lower.startsWith('lib/') ||
    lower.startsWith('cmd/') ||
    lower.startsWith('internal/') ||
    lower.startsWith('pkg/')
  ) {
    score += 40;
  } else if (
    lower.startsWith('packages/') ||
    lower.startsWith('crates/') ||
    lower.startsWith('services/')
  ) {
    score += 25;
  }

  if (/(?:^|\/)(?:main|index|app|server|cli|__main__|manage|lib|application)\.[a-z]+$/.test(lower)) {
    score += 35;
  }

  if (
    /(?:^|\/)(?:__tests__|tests?|spec|examples?|docs?|scripts?)\//.test(lower) ||
    /\.(?:test|spec)\.[a-z]+$/.test(lower) ||
    /_test\.(?:py|go|rs)$/.test(lower) ||
    /(?:Test|Tests|IT)\.java$/.test(path)
  ) {
    score -= 30;
  }

  if (/\.d\.[cm]?ts$/.test(lower)) {
    score -= 20;
  }

  score -= depth * 2;
  return score;
}

function encodePathSegments(filePath: string): string {
  return filePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function formatResetTime(resetHeader: string | null): string | undefined {
  if (!resetHeader) return undefined;
  const epochSeconds = Number(resetHeader);
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) return undefined;
  const resetDate = new Date(epochSeconds * 1000);
  const diffMin = Math.max(1, Math.ceil((resetDate.getTime() - Date.now()) / 60_000));
  return `${resetDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (in ~${diffMin} min)`;
}

export function buildRateLimitError(response: Response, hasToken: boolean): AnalyzerError {
  const resetAt = formatResetTime(response.headers.get('x-ratelimit-reset'));
  const retryAfter = response.headers.get('retry-after');
  const resetClause = resetAt
    ? ` Resets around ${resetAt}.`
    : retryAfter
      ? ` Retry after ${retryAfter}s.`
      : '';
  const hint = hasToken
    ? ' Your session token also reached its limit.'
    : ' Add a temporary session-only GitHub token in the header for higher limits, or run the built-in sample-shop demo.';

  return new AnalyzerError(
    'RATE_LIMITED',
    `GitHub API rate limit reached (HTTP ${response.status}).${resetClause}${hint}`,
    { status: response.status, resetAt }
  );
}

function linkAbortSignals(outer: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
  wasTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onOuterAbort = (): void => {
    controller.abort();
  };

  if (outer) {
    if (outer.aborted) {
      controller.abort();
    } else {
      outer.addEventListener('abort', onOuterAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (outer) {
        outer.removeEventListener('abort', onOuterAbort);
      }
    },
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AnalyzerError('ABORTED', 'Analysis cancelled.'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(new AnalyzerError('ABORTED', 'Analysis cancelled.'));
    };
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchWithRetry(
  url: string,
  options: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    retries?: number;
    hasToken?: boolean;
    isApi?: boolean;
  } = {}
): Promise<Response> {
  const maxRetries = options.retries ?? 2;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      throw new AnalyzerError('ABORTED', 'Analysis cancelled.');
    }

    const { signal, cleanup, wasTimeout } = linkAbortSignals(options.signal, REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: options.headers,
        signal,
        credentials: 'omit',
      });
      cleanup();

      // Do not retry client or rate-limit errors
      if (
        response.status === 429 ||
        (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
      ) {
        throw buildRateLimitError(response, Boolean(options.hasToken));
      }

      if (response.status >= 502 && response.status <= 504 && attempt < maxRetries) {
        await sleep(350 * 2 ** attempt, options.signal);
        continue;
      }

      return response;
    } catch (err) {
      cleanup();
      if (err instanceof AnalyzerError) {
        throw err;
      }
      if (options.signal?.aborted) {
        throw new AnalyzerError('ABORTED', 'Analysis cancelled.');
      }
      lastError = err;
      if (attempt < maxRetries) {
        await sleep(350 * 2 ** attempt, options.signal);
        continue;
      }
      if (wasTimeout()) {
        throw new AnalyzerError(
          'NETWORK_OFFLINE',
          'Request to GitHub timed out. Check your connection and try again.',
          { cause: err }
        );
      }
    }
  }

  throw new AnalyzerError(
    'NETWORK_OFFLINE',
    'Could not reach GitHub. You may be offline or blocked by a network/CORS policy. Try the built-in sample-shop demo.',
    { cause: lastError }
  );
}

async function runBoundedPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runner = async (): Promise<void> => {
    while (nextIndex < items.length) {
      if (signal?.aborted) {
        throw new AnalyzerError('ABORTED', 'Analysis cancelled.');
      }
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]!, currentIndex);
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

export interface AnalyzeGitHubOptions {
  /** Optional session-only GitHub token. Sent ONLY to api.github.com in Authorization header. */
  token?: string;
  signal?: AbortSignal;
  onProgress?: (progress: AnalysisProgress) => void;
}

export async function analyzeGitHubRepo(
  rawUrl: string,
  options: AnalyzeGitHubOptions = {}
): Promise<AnalysisReport> {
  options.onProgress?.({ phase: 'validating', message: 'Validating GitHub repository URL...' });
  const target = parseGitHubRepoUrl(rawUrl);
  return analyzeGitHubRepoTarget(target, options);
}

export async function analyzeGitHubRepoTarget(
  target: RepoTarget,
  options: AnalyzeGitHubOptions & { sourceKind?: RepoInfo['sourceKind'] } = {}
): Promise<AnalysisReport> {
  const { signal, onProgress } = options;
  const trimmedToken = options.token?.trim() ?? '';
  const hasToken = trimmedToken.length > 0;

  const apiHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (hasToken) {
    apiHeaders.Authorization = `Bearer ${trimmedToken}`;
  }

  // 1. Fetch repository metadata
  onProgress?.({
    phase: 'metadata',
    message: `Fetching metadata for ${target.owner}/${target.repo}...`,
  });

  const repoApiUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;
  const metaResponse = await fetchWithRetry(repoApiUrl, {
    headers: apiHeaders,
    signal,
    hasToken,
    isApi: true,
  });

  if (metaResponse.status === 404) {
    throw new AnalyzerError(
      'NOT_FOUND_OR_PRIVATE',
      `Repository "${target.owner}/${target.repo}" was not found or is private.`,
      { status: 404 }
    );
  }
  if (metaResponse.status === 401) {
    throw new AnalyzerError(
      'HTTP_ERROR',
      'GitHub rejected the session token (HTTP 401). Clear or update the token and try again.',
      { status: 401 }
    );
  }
  if (metaResponse.status === 403) {
    throw buildRateLimitError(metaResponse, hasToken);
  }
  if (!metaResponse.ok) {
    throw new AnalyzerError(
      'HTTP_ERROR',
      `GitHub returned an unexpected status (HTTP ${metaResponse.status}) while loading repository metadata.`,
      { status: metaResponse.status }
    );
  }

  let rawMetaJson: unknown;
  try {
    rawMetaJson = await metaResponse.json();
  } catch (err) {
    throw new AnalyzerError(
      'INVALID_RESPONSE',
      'GitHub returned malformed JSON for repository metadata.',
      { cause: err }
    );
  }

  const parsedMeta = GitHubRepoSchema.safeParse(rawMetaJson);
  if (!parsedMeta.success) {
    throw new AnalyzerError(
      'INVALID_RESPONSE',
      'GitHub repository metadata did not match the expected schema.'
    );
  }

  const meta = parsedMeta.data;
  if (meta.private) {
    throw new AnalyzerError(
      'NOT_FOUND_OR_PRIVATE',
      `Repository "${meta.full_name}" is private. Repo X-Ray only analyzes public repositories.`
    );
  }

  const branch = target.branch ?? meta.default_branch;
  const repoInfo: RepoInfo = {
    owner: meta.owner.login,
    name: meta.name,
    fullName: meta.full_name,
    description: meta.description ?? null,
    defaultBranch: meta.default_branch,
    analyzedBranch: branch,
    url: meta.html_url,
    isSample: false,
    sourceKind: options.sourceKind ?? 'github',
    stars: meta.stargazers_count ?? null,
    language: meta.language ?? null,
    sizeKb: meta.size ?? null,
    updatedAt: meta.updated_at ?? null,
  };

  // 2. Fetch recursive git tree (preserve slash path segments for refs like feature/x and fall back via /branches/{branch} -> tree SHA if needed)
  onProgress?.({
    phase: 'tree',
    message: `Reading file tree on branch "${branch}"...`,
  });

  const encodedBranchPath = encodePathSegments(branch);
  let treeUrl = `${repoApiUrl}/git/trees/${encodedBranchPath}?recursive=1`;
  let treeResponse = await fetchWithRetry(treeUrl, {
    headers: apiHeaders,
    signal,
    hasToken,
    isApi: true,
  });

  if (treeResponse.status === 404 && branch.includes('/')) {
    const branchMetaUrl = `${repoApiUrl}/branches/${encodedBranchPath}`;
    const branchMetaRes = await fetchWithRetry(branchMetaUrl, {
      headers: apiHeaders,
      signal,
      hasToken,
      isApi: true,
    });
    if (branchMetaRes.ok) {
      try {
        const branchJson = (await branchMetaRes.json()) as {
          commit?: { sha?: string; commit?: { tree?: { sha?: string } } };
        };
        const treeSha = branchJson.commit?.commit?.tree?.sha ?? branchJson.commit?.sha;
        if (treeSha) {
          treeUrl = `${repoApiUrl}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`;
          treeResponse = await fetchWithRetry(treeUrl, {
            headers: apiHeaders,
            signal,
            hasToken,
            isApi: true,
          });
        }
      } catch {
        // Keep original 404 response handling below
      }
    }
  }

  if (treeResponse.status === 409) {
    throw new AnalyzerError(
      'EMPTY_REPO',
      `Repository "${meta.full_name}" is empty (no commits on branch "${branch}").`,
      { status: 409 }
    );
  }
  if (treeResponse.status === 404) {
    throw new AnalyzerError(
      'NOT_FOUND_OR_PRIVATE',
      `Branch "${branch}" could not be found in "${meta.full_name}".`,
      { status: 404 }
    );
  }
  if (treeResponse.status === 403) {
    throw buildRateLimitError(treeResponse, hasToken);
  }
  if (!treeResponse.ok) {
    throw new AnalyzerError(
      'HTTP_ERROR',
      `GitHub returned HTTP ${treeResponse.status} while reading the repository tree.`,
      { status: treeResponse.status }
    );
  }

  let rawTreeJson: unknown;
  try {
    rawTreeJson = await treeResponse.json();
  } catch (err) {
    throw new AnalyzerError(
      'INVALID_RESPONSE',
      'GitHub returned malformed JSON for the repository file tree.',
      { cause: err }
    );
  }

  const parsedTree = GitHubTreeSchema.safeParse(rawTreeJson);
  if (!parsedTree.success) {
    throw new AnalyzerError(
      'INVALID_RESPONSE',
      'GitHub file tree response did not match the expected schema.'
    );
  }

  const blobs = parsedTree.data.tree.filter((entry) => entry.type === 'blob');
  if (blobs.length === 0) {
    throw new AnalyzerError(
      'EMPTY_REPO',
      `Repository "${meta.full_name}" contains no files on branch "${branch}".`
    );
  }

  const notices: string[] = [];
  let isPartial = false;

  if (parsedTree.data.truncated) {
    isPartial = true;
    notices.push(
      'GitHub truncated the recursive file tree because this repository is very large. Results cover a partial snapshot.'
    );
  }

  // 3. Filter and prioritize source files
  const skipped: SkippedFileNote[] = [];
  const candidates: Array<{ path: string; sizeBytes: number; language: SupportedLanguage }> = [];

  // Capture optional root package.json and auxiliary CSS/config files for Knip-lite & OSV auditing
  const hasRootPackageJson = blobs.some(
    (b) => b.path === 'package.json' && (b.size ?? 0) <= MAX_FILE_SIZE_BYTES
  );
  const rawAuxiliaryCandidates: string[] = [];

  for (const blob of blobs) {
    const skipReason = shouldSkipPath(blob.path);
    if (skipReason) {
      skipped.push({ path: blob.path, reason: skipReason });
      continue;
    }

    const sizeBytes = blob.size ?? 0;
    const language = detectLanguage(blob.path);
    if (!language) {
      if (blob.path === 'package.json') {
        skipped.push({
          path: blob.path,
          reason:
            sizeBytes <= MAX_FILE_SIZE_BYTES
              ? 'Used for dependency audit only'
              : `Skipped (> 200 KB: ${Math.round(sizeBytes / 1024)} KB)`,
        });
        continue;
      }
      if (isAuxiliaryAuditFile(blob.path)) {
        if (sizeBytes <= MAX_FILE_SIZE_BYTES) {
          rawAuxiliaryCandidates.push(blob.path);
        } else {
          skipped.push({
            path: blob.path,
            reason: `Skipped (> 200 KB: ${Math.round(sizeBytes / 1024)} KB)`,
          });
        }
        continue;
      }
      skipped.push({ path: blob.path, reason: 'Unsupported file extension' });
      continue;
    }

    if (sizeBytes > MAX_FILE_SIZE_BYTES) {
      skipped.push({
        path: blob.path,
        reason: `Skipped (> 200 KB: ${Math.round(sizeBytes / 1024)} KB)`,
      });
      continue;
    }

    candidates.push({ path: blob.path, sizeBytes, language });
  }

  rawAuxiliaryCandidates.sort(
    (a, b) =>
      auxiliaryAuditPriority(a) - auxiliaryAuditPriority(b) ||
      a.split('/').length - b.split('/').length ||
      a.localeCompare(b)
  );
  const auxiliaryCandidates = rawAuxiliaryCandidates.slice(0, 30);
  for (const auxPath of auxiliaryCandidates) {
    skipped.push({ path: auxPath, reason: 'Used for dependency audit only' });
  }
  for (const overflowAux of rawAuxiliaryCandidates.slice(30)) {
    skipped.push({ path: overflowAux, reason: 'Auxiliary audit file cap reached' });
  }

  if (candidates.length === 0) {
    throw new AnalyzerError(
      'NO_SUPPORTED_FILES',
      `No supported source files (.ts, .tsx, .js, .jsx, .mjs, .py, .go, .java, .rs) under 200 KB were found in "${meta.full_name}".`
    );
  }

  // Prioritize entry points & src/ files before capping at 400
  candidates.sort((a, b) => filePriorityScore(b.path) - filePriorityScore(a.path) || a.path.localeCompare(b.path));

  let selected = candidates;
  if (candidates.length > MAX_ANALYZED_FILES) {
    isPartial = true;
    selected = candidates.slice(0, MAX_ANALYZED_FILES);
    const dropped = candidates.slice(MAX_ANALYZED_FILES);
    for (const item of dropped) {
      skipped.push({ path: item.path, reason: `Exceeded ${MAX_ANALYZED_FILES}-file analysis cap` });
    }
    notices.push(
      `Repository has ${candidates.length} supported source files; analyzed the ${MAX_ANALYZED_FILES} highest-priority files (src/lib/app and entry points first).`
    );
  }

  // 4. Fetch raw source files with bounded concurrency (max 6 parallel)
  // NOTE: raw.githubusercontent.com does NOT receive the user's GitHub token.
  let completed = 0;
  let fetchFailures = 0;
  const total = selected.length;

  onProgress?.({
    phase: 'files',
    message: `Reading 0 of ${total} source files...`,
    completed: 0,
    total,
  });

  const fetched = await runBoundedPool(
    selected,
    MAX_PARALLEL_REQUESTS,
    async (entry): Promise<SourceFile | null> => {
      const rawUrlFile = `https://raw.githubusercontent.com/${encodeURIComponent(meta.owner.login)}/${encodeURIComponent(meta.name)}/${encodePathSegments(branch)}/${encodePathSegments(entry.path)}`;
      try {
        const res = await fetchWithRetry(rawUrlFile, {
          signal,
          retries: 1,
          hasToken: false,
          isApi: false,
        });

        completed += 1;
        onProgress?.({
          phase: 'files',
          message: `Reading ${completed} of ${total} source files...`,
          completed,
          total,
        });

        if (!res.ok) {
          fetchFailures += 1;
          skipped.push({ path: entry.path, reason: `Download failed (HTTP ${res.status})` });
          return null;
        }

        const content = await res.text();
        if (content.length > MAX_FILE_SIZE_BYTES * 2) {
          skipped.push({ path: entry.path, reason: 'Decoded content exceeded size limit' });
          return null;
        }

        return {
          path: entry.path,
          content,
          sizeBytes: entry.sizeBytes || new TextEncoder().encode(content).byteLength,
          language: entry.language,
        };
      } catch (err) {
        if (err instanceof AnalyzerError && (err.code === 'ABORTED' || err.code === 'RATE_LIMITED')) {
          throw err;
        }
        completed += 1;
        fetchFailures += 1;
        skipped.push({ path: entry.path, reason: 'Network error downloading file' });
        onProgress?.({
          phase: 'files',
          message: `Reading ${completed} of ${total} source files...`,
          completed,
          total,
        });
        return null;
      }
    },
    signal
  );

  const sourceFiles = fetched.filter((f): f is SourceFile => f !== null);

  if (sourceFiles.length === 0) {
    throw new AnalyzerError(
      'NETWORK_OFFLINE',
      `Failed to download source files for "${meta.full_name}". You may be offline or GitHub blocked raw file requests.`
    );
  }

  if (fetchFailures > 0) {
    isPartial = true;
    notices.push(
      `${fetchFailures} source file${fetchFailures === 1 ? '' : 's'} could not be fetched and were excluded.`
    );
  }

  let packageJson: string | null = null;
  if (hasRootPackageJson) {
    try {
      const pkgUrl = `https://raw.githubusercontent.com/${encodeURIComponent(meta.owner.login)}/${encodeURIComponent(meta.name)}/${encodePathSegments(branch)}/package.json`;
      const pkgRes = await fetchWithRetry(pkgUrl, {
        signal,
        retries: 0,
        hasToken: false,
        isApi: false,
      });
      if (pkgRes.ok) {
        const txt = await pkgRes.text();
        if (txt.length <= MAX_FILE_SIZE_BYTES) {
          packageJson = txt;
        }
      }
    } catch (err) {
      if (err instanceof AnalyzerError && err.code === 'ABORTED') throw err;
      // Optional manifest; never fail repository analysis if package.json fetch fails
    }
  }

  const auxiliaryFiles = new Map<string, string>();
  if (auxiliaryCandidates.length > 0) {
    await runBoundedPool(
      auxiliaryCandidates,
      MAX_PARALLEL_REQUESTS,
      async (auxPath) => {
        const rawAuxUrl = `https://raw.githubusercontent.com/${encodeURIComponent(meta.owner.login)}/${encodeURIComponent(meta.name)}/${encodePathSegments(branch)}/${encodePathSegments(auxPath)}`;
        try {
          const res = await fetchWithRetry(rawAuxUrl, {
            signal,
            retries: 0,
            hasToken: false,
            isApi: false,
          });
          if (res.ok) {
            const txt = await res.text();
            if (txt.length <= MAX_FILE_SIZE_BYTES * 2) {
              auxiliaryFiles.set(auxPath, txt);
            }
          }
        } catch (err) {
          if (err instanceof AnalyzerError && err.code === 'ABORTED') throw err;
        }
      },
      signal
    );
  }

  onProgress?.({
    phase: 'analyzing',
    message: `Parsing imports and computing dependency graph for ${sourceFiles.length} files...`,
    completed: sourceFiles.length,
    total: sourceFiles.length,
  });

  const report = buildAnalysisReport({
    repo: repoInfo,
    files: sourceFiles,
    totalTreeFiles: blobs.length,
    skipped,
    notices,
    isPartial,
    packageJson,
    auxiliaryFiles,
  });

  onProgress?.({
    phase: 'done',
    message: `Finished analyzing ${report.summary.analyzedFiles} files.`,
    completed: report.summary.analyzedFiles,
    total: report.summary.analyzedFiles,
  });

  return report;
}
