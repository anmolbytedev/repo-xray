import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Check,
  Copy,
  Download,
  FileText,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { buildAiContextPack } from '../analyzer/contextPack';
import {
  computeRepoHealthGrade,
  generateBadgeMarkdown,
  generateHealthBadgeSvg,
  generateMermaidDiagram,
} from '../analyzer/exports';
import { getReportSourceMap } from '../analyzer/sourceStore';
import type { AnalysisReport } from '../analyzer/types';
import { downloadTextFile, safeFilename } from '../lib/storage';

interface ExportsDialogProps {
  report: AnalysisReport;
  onClose: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function ExportsDialog({ report, onClose, onToast }: ExportsDialogProps) {
  const [copiedId, setCopiedId] = useState<'md-badge' | 'svg-badge' | 'mermaid' | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const health = useMemo(() => computeRepoHealthGrade(report), [report]);
  const badgeSvg = useMemo(() => generateHealthBadgeSvg(report), [report]);
  const badgeMarkdown = useMemo(() => generateBadgeMarkdown(report), [report]);
  const mermaidCode = useMemo(() => generateMermaidDiagram(report), [report]);

  const badgeDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(badgeSvg)}`,
    [badgeSvg]
  );

  const copyText = async (id: 'md-badge' | 'svg-badge' | 'mermaid', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
      onToast(
        id === 'md-badge'
          ? 'Copied badge Markdown'
          : id === 'svg-badge'
            ? 'Copied badge SVG'
            : 'Copied Mermaid diagram'
      );
    } catch {
      onToast('Clipboard access failed — please copy manually from the preview.', true);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="exports-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="shadow-float flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--panel)] outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 id="exports-dialog-title" className="text-sm font-semibold text-[var(--text)]">
              Health Badge &amp; Mermaid Diagram
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="flex h-9 w-9 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          {/* Health Grade Badge */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--text)]">
                  README Health Badge — Grade {health.grade} ({health.score}/100)
                </h3>
                <p className="mt-0.5 text-[var(--muted)]">
                  Scored from {health.summaryLine}.
                </p>
              </div>
              <img
                src={badgeDataUri}
                alt={`Repo X-Ray Grade ${health.grade} badge`}
                className="h-[22px] w-auto shrink-0 rounded"
              />
            </div>

            <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-2.5 font-mono text-[11px] break-all text-[var(--text)]">
              {badgeMarkdown}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void copyText('md-badge', badgeMarkdown)}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] sm:h-8"
              >
                {copiedId === 'md-badge' ? (
                  <>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Copied badge Markdown
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy badge Markdown
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void copyText('svg-badge', badgeSvg)}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
              >
                {copiedId === 'svg-badge' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                    Copied SVG
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    Copy raw SVG
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  downloadTextFile(
                    safeFilename(report.repo.fullName, 'svg'),
                    badgeSvg,
                    'image/svg+xml;charset=utf-8'
                  );
                  onToast('Downloaded health badge SVG');
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
              >
                <Download className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                Download SVG
              </button>
            </div>
          </section>

          {/* Mermaid Diagram */}
          <section className="space-y-3 border-t border-[var(--border)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--text)]">
                  Mermaid Dependency Diagram
                </h3>
                <p className="mt-0.5 text-[var(--muted)]">
                  Paste into GitHub Markdown, Notion, or Obsidian. Dashed arrows highlight cycles.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyText('mermaid', mermaidCode)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
                >
                  {copiedId === 'mermaid' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                      Copied Mermaid
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      Copy Mermaid
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadTextFile(
                      safeFilename(report.repo.fullName, 'mmd'),
                      mermaidCode,
                      'text/plain;charset=utf-8'
                    );
                    onToast('Downloaded Mermaid diagram (.mmd)');
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  Download .mmd
                </button>
              </div>
            </div>

            <pre className="max-h-56 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text)]">
              {mermaidCode}
            </pre>
          </section>
        </div>
      </div>
    </div>
  );
}

interface AiContextDialogProps {
  report: AnalysisReport;
  onClose: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function AiContextDialog({ report, onClose, onToast }: AiContextDialogProps) {
  const [maxFiles, setMaxFiles] = useState(8);
  const [includeSources, setIncludeSources] = useState(true);
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const sourceMap = useMemo(() => getReportSourceMap(report), [report]);
  const pack = useMemo(
    () =>
      buildAiContextPack(report, sourceMap, {
        maxFiles,
        includeSources,
        redactSecrets,
      }),
    [report, sourceMap, maxFiles, includeSources, redactSecrets]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pack.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      onToast('Copied AI context pack');
    } catch {
      onToast('Clipboard access failed — download the .md pack instead.', true);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-pack-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="shadow-float flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--panel)] outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 id="ai-pack-dialog-title" className="text-sm font-semibold text-[var(--text)]">
              Copy for AI — Architecture Context Pack
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI context pack modal"
            className="flex h-9 w-9 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          <p className="text-[var(--muted)]">
            Packages repository summary, cycles, risk hotspots, reading order, file tree, and top
            priority files ordered by dependency graph entry points.
          </p>

          {/* Controls + live token estimate */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3">
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-[var(--text)]">
                <span>Top files:</span>
                <select
                  value={maxFiles}
                  onChange={(e) => setMaxFiles(Number(e.target.value))}
                  disabled={!includeSources}
                  className="h-8 rounded border border-[var(--border)] bg-[var(--panel)] px-2 font-mono text-xs text-[var(--text)] disabled:opacity-50"
                >
                  <option value={5}>5</option>
                  <option value={8}>8</option>
                  <option value={12}>12</option>
                  <option value={20}>20</option>
                </select>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={includeSources}
                  onChange={(e) => setIncludeSources(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>Include source code</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={redactSecrets}
                  onChange={(e) => setRedactSecrets(e.target.checked)}
                  disabled={!includeSources}
                  className="accent-[var(--accent)]"
                />
                <span>Auto-redact secret patterns</span>
              </label>
            </div>

            <div className="font-mono text-xs text-[var(--accent)] tabular-nums">
              ~{pack.estimatedTokens.toLocaleString()} tokens · {(pack.charCount / 1024).toFixed(1)} KB
            </div>
          </div>

          {/* Secret scan notice */}
          {pack.secretWarnings.length > 0 ? (
            <div
              role="alert"
              className="rounded-md border border-[var(--risk-high)]/60 bg-[var(--risk-high-soft)] p-3 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--risk-high)]">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {pack.secretWarnings.length} potential secret pattern
                  {pack.secretWarnings.length === 1 ? '' : 's'} detected in selected files
                </span>
              </div>
              <p className="mt-1 text-[var(--text)]">
                {redactSecrets
                  ? 'Automatic redaction is enabled ([REDACTED]) before copying or downloading.'
                  : 'Warning: redaction is disabled — secret-like strings will be included verbatim.'}
              </p>
              <ul className="mt-2 space-y-1 font-mono text-[11px] text-[var(--text)]">
                {pack.secretWarnings.slice(0, 6).map((w, idx) => (
                  <li key={`${w.path}:${w.line}:${idx}`}>
                    {w.path}:{w.line} — {w.kind} ({w.maskedPreview})
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--risk-low)]">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Secret scan passed — no API keys, tokens, or private key blocks detected in{' '}
                {pack.includedFiles.length > 0
                  ? `${pack.includedFiles.length} included files.`
                  : 'summary.'}
              </span>
            </div>
          )}

          {/* Included reading-order files summary */}
          {pack.includedFiles.length > 0 && (
            <div className="text-[var(--muted)]">
              <span className="font-medium text-[var(--text)]">Prioritized files: </span>
              <span className="font-mono">{pack.includedFiles.join(', ')}</span>
            </div>
          )}

          {/* Preview */}
          <pre className="max-h-64 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text)]">
            {pack.text.slice(0, 6000)}
            {pack.text.length > 6000
              ? `\n\n... [preview clipped — full ${(pack.charCount / 1024).toFixed(1)} KB copied/downloaded]`
              : ''}
          </pre>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg)] px-5 py-3">
          <span className="text-xs text-[var(--muted)]">
            Token estimate uses ~4 chars/token heuristic.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                downloadTextFile(
                  safeFilename(`${report.repo.fullName}-ai-pack`, 'md'),
                  pack.text,
                  'text/markdown;charset=utf-8'
                );
                onToast('Downloaded AI context pack (.md)');
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:h-8"
            >
              <FileText className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
              Download .md
            </button>

            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[var(--btn-primary-bg)] px-3.5 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] sm:h-8"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Copied pack
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy for AI
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
