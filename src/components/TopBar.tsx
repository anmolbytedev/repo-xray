import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, KeyRound, Search, X } from 'lucide-react';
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
  inputError: string | null;
  onClearInputError: () => void;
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
  inputError,
  onClearInputError,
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
    <header className="sticky top-0 z-30 border-b border-zinc-800 bg-zinc-950">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2.5 px-4 py-2 sm:flex-nowrap sm:gap-3 sm:px-6">
        <button
          type="button"
          onClick={onResetHome}
          className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap text-left text-[13px] font-semibold text-zinc-100 transition-colors duration-150 hover:text-sky-400 sm:h-8"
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
              GitHub repository URL or owner/repo
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              id="repo-url-input"
              type="text"
              value={repoInput}
              onChange={(e) => {
                onRepoInputChange(e.target.value);
                if (inputError) onClearInputError();
              }}
              placeholder="owner/repo or https://github.com/owner/repo"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(inputError)}
              aria-describedby={inputError ? 'repo-url-error' : undefined}
              className={`h-10 w-full rounded-md border bg-zinc-900 pr-8 pl-8 font-mono text-xs text-zinc-100 placeholder:font-sans placeholder:text-zinc-400 transition-colors duration-150 sm:h-8 ${
                inputError
                  ? 'border-red-500/80 focus:border-red-400'
                  : 'border-zinc-800 hover:border-zinc-700 focus:border-sky-400'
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
                className="absolute top-1/2 right-1.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-zinc-400 transition-colors duration-150 hover:text-zinc-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {isLoading ? (
            <button
              type="button"
              onClick={onCancel}
              className="h-10 shrink-0 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-900 px-3.5 text-xs font-medium text-zinc-100 transition-colors duration-150 hover:border-zinc-500 hover:bg-zinc-800 sm:h-8"
            >
              Cancel
            </button>
          ) : (
            <button
              type="submit"
              className="h-10 shrink-0 whitespace-nowrap rounded-md bg-zinc-100 px-3.5 text-xs font-semibold text-zinc-950 transition-colors duration-150 hover:bg-white sm:h-8"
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
            className="h-10 shrink-0 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-900/70 px-3 text-xs font-medium text-zinc-200 transition-colors duration-150 hover:border-zinc-700 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 sm:h-8"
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
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden md:inline">{sessionToken ? 'Token set' : 'Token'}</span>
            </button>

            {tokenOpen && (
              <div
                role="dialog"
                aria-label="Session GitHub token settings"
                className="fixed inset-x-4 top-14 z-40 rounded-lg border border-zinc-800 bg-zinc-900 p-4 sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-80"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-semibold text-zinc-100">
                      Session GitHub Token (Optional)
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                      Raises public GitHub API rate limits from 60 to 5,000 requests/hour. Held
                      only in memory for this tab — never saved to localStorage, URL, or logs, and
                      sent only to api.github.com.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTokenOpen(false)}
                    aria-label="Close token dialog"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-zinc-400 hover:text-zinc-100"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <label htmlFor="session-token-input" className="mt-3 block text-xs text-zinc-300">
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
                  className="mt-1.5 h-9 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 font-mono text-xs text-zinc-100 placeholder:font-sans placeholder:text-zinc-400 focus:border-sky-400"
                />

                <div className="mt-3 flex items-center justify-between">
                  <span className="text-[11px] text-zinc-400">
                    {sessionToken ? 'Active in memory only' : 'No token active'}
                  </span>
                  {sessionToken && (
                    <button
                      type="button"
                      onClick={() => onSessionTokenChange('')}
                      className="text-xs font-medium text-red-400 hover:text-red-300"
                    >
                      Clear token
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <a
            href="https://github.com/anmolbytedev/repo-xray"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View Repo X-Ray source on GitHub"
            className="inline-flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 text-xs font-medium text-zinc-300 transition-colors duration-150 hover:border-zinc-700 hover:text-zinc-100 sm:h-8"
          >
            <span className="hidden lg:inline">GitHub</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      {inputError && (
        <div
          id="repo-url-error"
          role="alert"
          className="border-t border-red-900/60 bg-red-950/40 px-4 py-1.5 text-xs text-red-300 sm:px-6"
        >
          <div className="mx-auto max-w-[1600px]">{inputError}</div>
        </div>
      )}
    </header>
  );
}
