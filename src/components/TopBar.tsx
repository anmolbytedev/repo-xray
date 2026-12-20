import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, KeyRound, Moon, Search, Sun, X } from 'lucide-react';
import type { ThemeMode } from '../lib/theme';
import { LogoMark } from './LogoMark';

interface TopBarProps {
  repoInput: string;
  onRepoInputChange: (value: string) => void;
  onAnalyzeSubmit: (rawValue: string) => void;
  onLoadSample: () => void;
  onResetHome: () => void;
  isLoading: boolean;
  onCancel: () => void;
  sessionToken: string;
  onSessionTokenChange: (token: string) => void;
  hasInputError: boolean;
  onClearInputError: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export function TopBar({
  repoInput,
  onRepoInputChange,
  onAnalyzeSubmit,
  onLoadSample,
  onResetHome,
  isLoading,
  onCancel,
  sessionToken,
  onSessionTokenChange,
  hasInputError,
  onClearInputError,
  theme,
  onToggleTheme,
}: TopBarProps) {
  const [tokenOpen, setTokenOpen] = useState(false);
  const tokenRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && tokenOpen) {
        event.preventDefault();
        setTokenOpen(false);
      }
    }
    function handleClickOutside(event: MouseEvent) {
      if (tokenRef.current && !tokenRef.current.contains(event.target as Node)) {
        setTokenOpen(false);
      }
    }
    window.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [tokenOpen]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onAnalyzeSubmit(repoInput);
  }

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2.5 px-4 py-2 sm:flex-nowrap sm:gap-3 sm:px-6">
        <button
          type="button"
          onClick={onResetHome}
          className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap text-left text-[13px] font-semibold tracking-tight text-[var(--text)] transition-colors duration-150 hover:text-[var(--accent)] sm:h-8"
        >
          <LogoMark className="h-5 w-5 shrink-0" />
          <span>Repo X-Ray</span>
        </button>

        <form
          onSubmit={handleSubmit}
          className="order-3 flex w-full basis-full min-w-0 items-center gap-2 sm:order-2 sm:w-auto sm:basis-auto sm:flex-1"
          noValidate
        >
          <div className="relative min-w-0 flex-1">
            <label htmlFor="repo-url-input" className="sr-only">
              GitHub repository URL, PR URL, or owner/repo
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              id="repo-url-input"
              type="text"
              value={repoInput}
              onChange={(e) => {
                onRepoInputChange(e.target.value);
                if (hasInputError) onClearInputError();
              }}
              placeholder="owner/repo, PR URL, or owner/repo#123"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={hasInputError}
              className={`h-10 w-full rounded-md border bg-[var(--panel)] pr-8 pl-8 font-mono text-xs text-[var(--text)] placeholder:font-sans placeholder:text-[var(--muted)] transition-colors duration-150 sm:h-8 ${
                hasInputError
                  ? 'border-[var(--risk-high)] focus:border-[var(--risk-high)]'
                  : 'border-[var(--border)] hover:border-[var(--border-strong)] focus:border-[var(--accent)]'
              }`}
            />
            {repoInput && !isLoading && (
              <button
                type="button"
                onClick={() => {
                  onRepoInputChange('');
                  onClearInputError();
                  inputRef.current?.focus();
                }}
                aria-label="Clear repository input"
                className="absolute top-1/2 right-0.5 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded text-[var(--muted)] transition-colors duration-150 hover:text-[var(--text)] sm:right-1 sm:h-7 sm:w-7"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {isLoading ? (
            <button
              type="button"
              onClick={onCancel}
              className="h-10 shrink-0 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--panel)] px-3.5 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:bg-[var(--raised)] sm:h-8"
            >
              Cancel
            </button>
          ) : (
            <button
              type="submit"
              className="h-10 shrink-0 whitespace-nowrap rounded-md bg-[var(--btn-primary-bg)] px-3.5 text-xs font-semibold text-[var(--btn-primary-fg)] transition-colors duration-150 hover:bg-[var(--btn-primary-hover)] sm:h-8"
            >
              Analyze
            </button>
          )}
        </form>

        <div className="order-2 ml-auto flex shrink-0 items-center gap-1.5 sm:order-3 sm:ml-0">
          <button
            type="button"
            onClick={onLoadSample}
            disabled={isLoading}
            className="h-10 shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 text-xs font-medium text-[var(--text)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--raised)] disabled:cursor-not-allowed disabled:opacity-50 sm:h-8"
          >
            Sample
          </button>

          <div ref={tokenRef} className="relative">
            <button
              type="button"
              onClick={() => setTokenOpen((prev) => !prev)}
              aria-expanded={tokenOpen}
              aria-label={
                sessionToken
                  ? 'Session GitHub token active (click to manage)'
                  : 'Optional session GitHub token'
              }
              title="Optional session-only GitHub token (in memory only)"
              className={`flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 sm:h-8 ${
                sessionToken
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--panel)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden md:inline">{sessionToken ? 'Token set' : 'Token'}</span>
            </button>

            {tokenOpen && (
              <div
                role="dialog"
                aria-label="Session GitHub token settings"
                className="shadow-float fixed inset-x-4 top-28 z-40 rounded-lg border border-[var(--border-strong)] bg-[var(--raised)] p-4 sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-80"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-semibold text-[var(--text)]">
                      Session GitHub Token (Optional)
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                      Raises public GitHub API rate limits from 60 to 5,000 requests/hour. Held
                      only in memory for this tab — never saved to localStorage, URL, or logs, and
                      sent only to api.github.com.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTokenOpen(false)}
                    aria-label="Close token dialog"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--panel)] hover:text-[var(--text)]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <label htmlFor="session-token-input" className="mt-3 block text-xs text-[var(--text)]">
                  Personal access token (optional)
                </label>
                <input
                  id="session-token-input"
                  type="password"
                  value={sessionToken}
                  onChange={(e) => onSessionTokenChange(e.target.value)}
                  placeholder="Paste token for this session"
                  autoComplete="off"
                  spellCheck={false}
                  className="mt-1.5 h-10 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 font-mono text-xs text-[var(--text)] placeholder:font-sans placeholder:text-[var(--muted)] focus:border-[var(--accent)] sm:h-9"
                />

                <div className="mt-3 flex items-center justify-between">
                  <span className="text-xs text-[var(--muted)]">
                    {sessionToken ? 'Active in memory only' : 'No token active'}
                  </span>
                  {sessionToken && (
                    <button
                      type="button"
                      onClick={() => onSessionTokenChange('')}
                      className="min-h-[32px] text-xs font-medium text-[var(--risk-high)] hover:underline"
                    >
                      Clear token
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--panel)] text-[var(--muted)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--text)] sm:h-8 sm:w-8"
          >
            {theme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <a
            href="https://github.com/anmolbytedev/repo-xray"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View Repo X-Ray source on GitHub"
            className="inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--panel)] px-2.5 text-xs font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--text)] sm:h-8 sm:min-w-0"
          >
            <span className="hidden lg:inline">GitHub</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </header>
  );
}
