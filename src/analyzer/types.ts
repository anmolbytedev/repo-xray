export type SupportedLanguage =
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'go'
  | 'java'
  | 'rust';

export type RiskLevel = 'low' | 'medium' | 'high';

export type FileRole =
  | 'entry'
  | 'core'
  | 'test'
  | 'config'
  | 'barrel'
  | 'declaration'
  | 'dead-candidate';

export interface RepoTarget {
  owner: string;
  repo: string;
  branch?: string;
}

export interface PrTarget {
  owner: string;
  repo: string;
  pullNumber: number;
}

export type ParsedGitHubInput =
  | { kind: 'repo'; target: RepoTarget }
  | { kind: 'pr'; target: PrTarget };

export type RepoSourceKind = 'github' | 'github-pr' | 'local-folder' | 'local-zip' | 'sample';

export interface RepoInfo {
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  defaultBranch: string;
  analyzedBranch: string;
  url: string;
  isSample: boolean;
  sourceKind?: RepoSourceKind;
  stars: number | null;
  language: string | null;
  sizeKb: number | null;
  updatedAt: string | null;
}

export interface SourceFile {
  path: string;
  content: string;
  sizeBytes: number;
  language: SupportedLanguage;
}

export interface ParsedImport {
  specifier: string;
  kind:
    | 'static'
    | 'side-effect'
    | 'require'
    | 'dynamic'
    | 're-export'
    | 'python-import'
    | 'python-from'
    | 'go-import'
    | 'java-import'
    | 'rust-use'
    | 'rust-mod';
  line: number;
}

export interface FileMetrics {
  path: string;
  language: SupportedLanguage;
  sizeBytes: number;
  totalLines: number;
  loc: number;
  functions: number;
  classes: number;
  complexity: number;
  imports: ParsedImport[];
  resolvedImports: string[];
  externalImports: string[];
  unresolvedImports: string[];
  inDegree: number;
  outDegree: number;
  roles: FileRole[];
  isCycleMember: boolean;
  parseNote: string | null;
}

export interface DependencyEdge {
  source: string;
  target: string;
  kind: ParsedImport['kind'];
}

export interface DependencyGraph {
  nodes: FileMetrics[];
  edges: DependencyEdge[];
  externalPackages: Array<{ name: string; count: number }>;
  builtinModules: Array<{ name: string; count: number }>;
}

export interface RiskBreakdown {
  complexity: number;
  centrality: number;
  size: number;
  outDegree: number;
  rawComplexity: number;
  rawCentrality: number;
  rawSize: number;
  rawOutDegree: number;
}

export interface RiskScore {
  path: string;
  score: number;
  level: RiskLevel;
  breakdown: RiskBreakdown;
}

export interface CycleGroup {
  id: string;
  files: string[];
  isSelfLoop: boolean;
}

export interface DeadCodeCandidate {
  path: string;
  loc: number;
  complexity: number;
  language: SupportedLanguage;
  reason: string;
}

export interface OnboardingStep {
  rank: number;
  path: string;
  reason: string;
  role: 'entry' | 'hub' | 'core';
  inDegree: number;
  loc: number;
}

export interface SkippedFileNote {
  path: string;
  reason: string;
}

export interface AnalysisSummary {
  totalTreeFiles: number;
  analyzedFiles: number;
  skippedFiles: number;
  totalEdges: number;
  totalExternalPackages: number;
  totalBuiltinModules: number;
  totalLoc: number;
  cycleCount: number;
  filesInCycles: number;
  deadCodeCandidateCount: number;
  entryPointCount: number;
  highRiskCount: number;
  mediumRiskCount: number;
  lowRiskCount: number;
  averageRiskScore: number;
  maxRiskScore: number;
  languages: Record<SupportedLanguage, number>;
}

export interface AnalysisReport {
  schemaVersion: '1.0';
  analyzedAt: string;
  repo: RepoInfo;
  summary: AnalysisSummary;
  graph: DependencyGraph;
  riskScores: RiskScore[];
  cycles: CycleGroup[];
  entryPoints: string[];
  deadCodeCandidates: DeadCodeCandidate[];
  onboardingOrder: OnboardingStep[];
  skipped: SkippedFileNote[];
  notices: string[];
  isPartial: boolean;
}

export type AnalysisPhase =
  | 'validating'
  | 'metadata'
  | 'tree'
  | 'files'
  | 'analyzing'
  | 'done';

export interface AnalysisProgress {
  phase: AnalysisPhase;
  message: string;
  completed?: number;
  total?: number;
}

export type AnalyzerErrorCode =
  | 'INVALID_URL'
  | 'NOT_FOUND_OR_PRIVATE'
  | 'RATE_LIMITED'
  | 'EMPTY_REPO'
  | 'NO_SUPPORTED_FILES'
  | 'NETWORK_OFFLINE'
  | 'INVALID_RESPONSE'
  | 'ABORTED'
  | 'HTTP_ERROR';

export class AnalyzerError extends Error {
  public readonly code: AnalyzerErrorCode;
  public readonly status?: number;
  public readonly resetAt?: string;

  constructor(
    code: AnalyzerErrorCode,
    message: string,
    options?: { status?: number; resetAt?: string; cause?: unknown }
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'AnalyzerError';
    this.code = code;
    this.status = options?.status;
    this.resetAt = options?.resetAt;
  }
}

export const RISK_WEIGHTS = {
  complexity: 0.35,
  centrality: 0.3,
  size: 0.2,
  outDegree: 0.15,
} as const;

export const MAX_FILE_SIZE_BYTES = 200 * 1024;
export const MAX_ANALYZED_FILES = 400;
export const MAX_PARALLEL_REQUESTS = 6;
export const REQUEST_TIMEOUT_MS = 15_000;
