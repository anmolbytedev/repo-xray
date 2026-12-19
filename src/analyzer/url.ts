import { z } from 'zod';
import {
  AnalyzerError,
  type ParsedGitHubInput,
  type PrTarget,
  type RepoTarget,
} from './types';

const SEGMENT_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;

const RepoTargetSchema = z.object({
  owner: z.string().regex(SEGMENT_PATTERN, 'Invalid GitHub owner name.'),
  repo: z
    .string()
    .regex(REPO_PATTERN, 'Invalid GitHub repository name.')
    .refine((name) => name !== '.' && name !== '..', 'Invalid repository name.'),
  branch: z
    .string()
    .regex(BRANCH_PATTERN, 'Invalid branch name.')
    .refine(
      (b) => !b.includes('..') && !b.startsWith('/') && !b.endsWith('/'),
      'Invalid branch name.'
    )
    .optional(),
});

const PrTargetSchema = z.object({
  owner: z.string().regex(SEGMENT_PATTERN, 'Invalid GitHub owner name.'),
  repo: z
    .string()
    .regex(REPO_PATTERN, 'Invalid GitHub repository name.')
    .refine((name) => name !== '.' && name !== '..', 'Invalid repository name.'),
  pullNumber: z.number().int().min(1).max(9_999_999),
});

const RawInputSchema = z
  .string()
  .trim()
  .min(1, 'Enter a GitHub repository URL, PR URL, or owner/repo.')
  .max(500, 'Input is too long.');

function normalizeRepoName(rawRepo: string): string {
  return rawRepo.replace(/\.git$/i, '');
}

/**
 * Parses and strictly validates a public GitHub PR reference.
 * Accepts:
 * - https://github.com/owner/repo/pull/123 (optional /files, /commits, /checks)
 * - github.com/owner/repo/pull/123
 * - owner/repo/pull/123
 * - owner/repo#123
 */
export function parseGitHubPrUrl(rawInput: string): PrTarget | null {
  const inputResult = RawInputSchema.safeParse(rawInput);
  if (!inputResult.success) return null;
  const trimmed = inputResult.data;

  if (/^(javascript|data|vbscript|file|ftp|ssh|git):/i.test(trimmed)) {
    return null;
  }

  // Shorthand owner/repo#123
  const hashMatch = trimmed.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#(\d+)$/);
  if (hashMatch) {
    const owner = hashMatch[1] ?? '';
    const repo = normalizeRepoName(hashMatch[2] ?? '');
    const pullNumber = Number(hashMatch[3]);
    if (/\.(com|org|net|io|dev|co|edu|gov|ai|app|me)$/i.test(owner)) {
      return null;
    }
    const parsed = PrTargetSchema.safeParse({ owner, repo, pullNumber });
    if (!parsed.success) {
      throw new AnalyzerError(
        'INVALID_URL',
        parsed.error.issues[0]?.message ?? 'Invalid GitHub pull request reference.'
      );
    }
    return parsed.data;
  }

  // Shorthand owner/repo/pull/123
  if (!trimmed.includes('://') && !trimmed.includes('\\')) {
    const barePrMatch = trimmed.match(
      /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)(?:\/(?:files|commits|checks))?\/?$/i
    );
    if (barePrMatch) {
      const owner = barePrMatch[1] ?? '';
      const repo = normalizeRepoName(barePrMatch[2] ?? '');
      const pullNumber = Number(barePrMatch[3]);
      if (!/\.(com|org|net|io|dev|co|edu|gov|ai|app|me)$/i.test(owner)) {
        const parsed = PrTargetSchema.safeParse({ owner, repo, pullNumber });
        if (!parsed.success) {
          throw new AnalyzerError(
            'INVALID_URL',
            parsed.error.issues[0]?.message ?? 'Invalid GitHub pull request reference.'
          );
        }
        return parsed.data;
      }
    }
  }

  let candidate = trimmed;
  if (!candidate.includes('://') && !candidate.includes('\\')) {
    if (/^(?:www\.)?github\.com\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(candidate);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== 'https:') return null;
  const host = parsedUrl.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (parsedUrl.username || parsedUrl.password || parsedUrl.port) return null;

  const segments = parsedUrl.pathname
    .split('/')
    .map((s) => decodeURIComponentSafe(s))
    .filter((s) => s.length > 0);

  if (segments.length >= 4 && segments[2] === 'pull' && /^\d+$/.test(segments[3] ?? '')) {
    const owner = segments[0] ?? '';
    const repo = normalizeRepoName(segments[1] ?? '');
    const pullNumber = Number(segments[3]);
    const result = PrTargetSchema.safeParse({ owner, repo, pullNumber });
    if (!result.success) {
      throw new AnalyzerError(
        'INVALID_URL',
        result.error.issues[0]?.message ?? 'Invalid GitHub pull request reference.'
      );
    }
    return result.data;
  }

  return null;
}

export function parseGitHubInput(rawInput: string): ParsedGitHubInput {
  const prTarget = parseGitHubPrUrl(rawInput);
  if (prTarget) {
    return { kind: 'pr', target: prTarget };
  }
  return { kind: 'repo', target: parseGitHubRepoUrl(rawInput) };
}

/**
 * Parses and strictly validates a public GitHub repository reference.
 * Accepts:
 * - owner/repo
 * - https://github.com/owner/repo
 * - https://github.com/owner/repo.git
 * - https://github.com/owner/repo/
 * - https://github.com/owner/repo/tree/<branch>
 * - github.com/owner/repo (without scheme)
 * Rejects non-github.com hosts, non-https schemes, queries with untrusted targets, and malformed paths.
 */
export function parseGitHubRepoUrl(rawInput: string): RepoTarget {
  const inputResult = RawInputSchema.safeParse(rawInput);
  if (!inputResult.success) {
    throw new AnalyzerError(
      'INVALID_URL',
      inputResult.error.issues[0]?.message ?? 'Enter a valid GitHub repository URL.'
    );
  }

  const trimmed = inputResult.data;

  // Reject unsafe schemes immediately before URL parsing
  if (/^(javascript|data|vbscript|file|ftp|ssh|git):/i.test(trimmed)) {
    throw new AnalyzerError(
      'INVALID_URL',
      'Only public https://github.com/owner/repo URLs or owner/repo shorthand are supported.'
    );
  }

  let candidate = trimmed;

  // Handle shorthand "owner/repo" or "owner/repo/tree/branch"
  if (!candidate.includes('://') && !candidate.includes('\\')) {
    if (/^github\.com\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else if (/^www\.github\.com\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/tree\/.+)?\/?$/.test(candidate)) {
      const bareParts = candidate.replace(/\/+$/, '').split('/');
      const owner = bareParts[0] ?? '';
      const repo = normalizeRepoName(bareParts[1] ?? '');
      if (/\.(com|org|net|io|dev|co|edu|gov|ai|app|me)$/i.test(owner)) {
        throw new AnalyzerError(
          'INVALID_URL',
          `Only github.com repositories are supported ("${owner}" is not github.com).`
        );
      }
      let branch: string | undefined;
      if (bareParts[2] === 'tree' && bareParts.length >= 4) {
        branch = bareParts.slice(3).join('/');
      }
      return validateTarget({ owner, repo, branch });
    } else if (candidate.includes('.') && candidate.includes('/')) {
      throw new AnalyzerError(
        'INVALID_URL',
        'Only github.com repositories are supported. Example: facebook/react or https://github.com/owner/repo.'
      );
    } else {
      throw new AnalyzerError(
        'INVALID_URL',
        'Could not parse repository reference. Use "owner/repo" or "https://github.com/owner/repo".'
      );
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new AnalyzerError(
      'INVALID_URL',
      'Invalid URL format. Use "owner/repo" or "https://github.com/owner/repo".'
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new AnalyzerError(
      'INVALID_URL',
      'Only HTTPS GitHub URLs (https://github.com/owner/repo) are allowed.'
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new AnalyzerError(
      'INVALID_URL',
      `Host "${parsed.hostname}" is not supported. Repo X-Ray only accepts github.com URLs.`
    );
  }

  if (parsed.username || parsed.password || parsed.port) {
    throw new AnalyzerError(
      'INVALID_URL',
      'Repository URLs must not include credentials or custom ports.'
    );
  }

  const segments = parsed.pathname
    .split('/')
    .map((s) => decodeURIComponentSafe(s))
    .filter((s) => s.length > 0);

  if (segments.length < 2) {
    throw new AnalyzerError(
      'INVALID_URL',
      'GitHub URL must include both owner and repository name (https://github.com/owner/repo).'
    );
  }

  const owner = segments[0] ?? '';
  const repo = normalizeRepoName(segments[1] ?? '');

  if (repo.length === 0) {
    throw new AnalyzerError(
      'INVALID_URL',
      'GitHub URL must include a repository name after the owner.'
    );
  }

  let branch: string | undefined;
  if (segments.length > 2) {
    if (segments[2] === 'tree' && segments.length >= 4) {
      branch = segments.slice(3).join('/');
    } else {
      throw new AnalyzerError(
        'INVALID_URL',
        'Unsupported GitHub path. Pass the repository root, /tree/<branch>, or /pull/<number> URL.'
      );
    }
  }

  return validateTarget({ owner, repo, branch });
}

function decodeURIComponentSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AnalyzerError('INVALID_URL', 'URL contains malformed percent-encoding.');
  }
}

function validateTarget(raw: { owner: string; repo: string; branch?: string }): RepoTarget {
  const result = RepoTargetSchema.safeParse(raw);
  if (!result.success) {
    throw new AnalyzerError(
      'INVALID_URL',
      result.error.issues[0]?.message ?? 'Invalid GitHub repository identifier.'
    );
  }
  return result.data;
}

export function formatRepoSlug(target: RepoTarget): string {
  return target.branch
    ? `${target.owner}/${target.repo}@${target.branch}`
    : `${target.owner}/${target.repo}`;
}
