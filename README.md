# Repo X-Ray

[![CI](https://github.com/anmolbytedev/repo-xray/actions/workflows/ci.yml/badge.svg)](https://github.com/anmolbytedev/repo-xray/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](./LICENSE)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-repo--xray.pages.dev-38bdf8)](https://repo-xray.pages.dev/)

**Live Demo:** [https://repo-xray.pages.dev/](https://repo-xray.pages.dev/)

Repo X-Ray is a client-side static dependency graph, circular-import detector, and risk-hotspot analyzer for public GitHub repositories. Paste any GitHub URL or `owner/repo` slug to map internal module edges, flag Tarjan strongly connected components, surface unreferenced dead-code candidates, and generate an onboarding reading order directly in your browser.

![Repo X-Ray interactive dependency graph and summary workspace](docs/assets/hero.png)

---

## Features

- **Interactive Force-Directed Dependency Graph** — Canvas renderer with directory clustering, collision avoidance, zoom-aware label culling (`auto` / `all` / `off`), pan/zoom/fit controls, and a keyboard-accessible Node List drawer.
- **Circular Dependency Detection (Tarjan's SCC)** — Detects multi-file and self-import cycles among resolved internal modules and highlights cycle edges and nodes directly in the graph and Findings panel.
- **4-Factor Risk Heuristic (0–100)** — Ranks files by branch complexity, centrality (in-degree), LOC, and out-degree with per-factor breakdowns in both a sortable table and the File Inspector drawer.
- **Onboarding Reading Order** — Ranks the true entry point (`main`, `index`, `app`, `server`, `cli`) first, followed by high-in-degree architectural hubs via BFS traversal.
- **Dead-Code Candidates (Heuristic)** — Surfaces unreferenced non-entry, non-test, non-barrel modules for manual review before cleanup.
- **Third-Party vs. Builtin Separation** — Normalizes Node builtins (`fs`, `node:fs`, `node:fs/promises` → `node:fs`) and Python standard-library modules separately from third-party packages.
- **Multi-Format Exports & Shareable Links** — Export full `AnalysisReport` snapshots as JSON or Markdown reports, or copy a deep link (`?repo=owner/name` or `?repo=owner/name/tree/branch`).
- **Optional Session-Only GitHub PAT** — Kept strictly in React memory (never persisted to `localStorage`, URLs, or logs) to raise public GitHub REST API limits from 60 to 5,000 requests/hour.

---

## How It Works

![Repo X-Ray client-side pipeline architecture](docs/assets/architecture.svg)

1. **Input & URL Normalization (`src/analyzer/url.ts`)** — Parses full GitHub repository URLs, `/tree/<branch>` URLs (including branch names containing slashes like `feature/x`), and `owner/repo` shorthand using Zod validation.
2. **Bounded GitHub Fetch (`src/analyzer/fetch.ts`)** — Fetches repo metadata, branch git tree, and raw source files with a 6-request concurrency pool, 15s timeouts, `AbortController` cancellation, and explicit handling for HTTP 403/429 rate limits and truncated trees.
3. **Static Import & Complexity Parsing (`src/analyzer/parse.ts`)** — Extracts static ES imports, re-exports, `require()`, dynamic `import()`, Python `import`/`from` statements, LOC, function/class counts, and branch complexity without executing or evaluating any repository code.
4. **Graph, SCC & Heuristic Scoring (`src/analyzer/graph.ts`, `src/analyzer/risk.ts`)** — Resolves relative paths, index/barrel files, `@/` aliases, and Python dotted modules; separates Node/Python stdlib from external packages; computes Tarjan strongly connected components, onboarding order, and normalized 0–100 risk scores.

### Graph & File Inspector Close-Up

![Repo X-Ray File Inspector and Risk Table close-up](docs/assets/graph-closeup.png)

---

## Risk-Score Methodology

Each analyzed file receives a **relative 0–100 score** normalized against the maximum raw values observed in that repository snapshot. High (`65–100`), Medium (`35–64`), and Low (`0–34`) buckets are intended to guide code review priority—not to predict defects or replace security audits.

| Signal | Weight | What It Measures |
| --- | ---: | --- |
| **Branch complexity** | `35%` | Control-flow & branching tokens (`if`, `else if`/`elif`, `for`, `while`, `case`, `catch`/`except`, `&&`, `\|\|`, `??`, ternary `?`) |
| **Centrality (in-degree)** | `30%` | Number of unique internal files that import this module |
| **Size (LOC)** | `20%` | Non-blank, non-comment-only lines of code |
| **Out-degree** | `15%` | Number of resolved internal dependencies imported by this file |

---

## Quick Start

No environment variables, backend services, or API keys are required.

```bash
git clone https://github.com/anmolbytedev/repo-xray.git
cd repo-xray
npm install
npm run dev
```

Open `http://localhost:3000` in your browser, click **Analyze sample-shop** for the built-in 9-file offline fixture, or paste any public GitHub repository URL.

### Cloudflare Pages Deployment

Repo X-Ray builds to static assets (`dist/`) and auto-deploys from GitHub `main` (`anmolbytedev/repo-xray`) to [https://repo-xray.pages.dev/](https://repo-xray.pages.dev/). Every push to `main` triggers a Cloudflare Pages Git integration build using `.node-version` (`22`) and embeds `CF_PAGES_COMMIT_SHA` into the footer so the live site always matches `HEAD`:

| Setting | Value |
| --- | --- |
| **Git Repository** | `anmolbytedev/repo-xray` |
| **Production branch** | `main` (auto-deploy enabled) |
| **Build command** | `npm ci && npm run build` |
| **Build output directory** | `dist` |
| **Root directory** | `/` |
| **Node version** | `22` (`.node-version`) |
| **Environment variables** | None required (`CF_PAGES_COMMIT_SHA` injected automatically by Cloudflare Pages) |

---

## Tech Stack

- **UI & Visualization:** React 19, TypeScript (strict mode), Tailwind CSS v4, Lucide icons, HTML5 Canvas 2D force-directed graph
- **Validation & Static Analysis:** Pure TypeScript analyzer core, Zod v4 schema validation (code-split on demand)
- **Tooling & Quality:** Vite 8, Vitest 5, GitHub Actions CI

---

## Testing & Verification

```bash
npm run lint   # TypeScript strict check (tsc --noEmit)
npm test       # Vitest unit, fetch-mock, and 9/22/60/200-node layout tests
npm run build  # Production bundle build (code-split chunks)
```

---

## Honest Limitations

- **Static regex parsing only:** Computed dynamic imports, reflection, and custom `tsconfig.json` path aliases outside `@/` are not resolved.
- **Scan caps:** Repositories are capped at **400 source files** and **200 KB per file** in the browser; larger repositories produce a clearly labeled partial report.
- **Unauthenticated GitHub rate limits:** Without an optional session token, GitHub limits unauthenticated REST API calls to **60 requests/hour** per IP (`raw.githubusercontent.com` fetches are separate).
- **Heuristics, not ground truth:** Risk scores and dead-code candidate lists do not include git commit churn, test coverage, or runtime framework routing (Next.js App Router pages, decorators, CLI entrypoints). Always verify before deleting or refactoring files.

---

## Roadmap

- Optional FastAPI companion service for git commit churn & co-change hotspot weighting
- Model Context Protocol (MCP) server exposing dependency graph and cycle queries to coding agents
- [CodeProof](https://github.com/anmolbytedev) verification hooks for automated PR architectural checks

---

## Contributing

Issues and pull requests are welcome. Please run `npm run lint`, `npm test`, and `npm run build` locally before submitting a PR.

## License

[MIT](./LICENSE) © 2026 Anmol
