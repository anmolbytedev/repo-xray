export function LogoMark({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="7" fill="var(--panel)" />
      <rect x="1" y="1" width="30" height="30" rx="6" stroke="var(--border-strong)" strokeWidth="1.5" />
      <path
        d="M9.5 10.5L16 16L22.5 10.5M16 16V23"
        stroke="var(--muted)"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <circle cx="9.5" cy="10.5" r="2.75" fill="var(--bg)" stroke="var(--accent)" strokeWidth="2" />
      <circle cx="22.5" cy="10.5" r="2.75" fill="var(--bg)" stroke="var(--risk-med)" strokeWidth="2" />
      <circle cx="16" cy="22.5" r="2.75" fill="var(--bg)" stroke="var(--risk-high)" strokeWidth="2" />
    </svg>
  );
}
