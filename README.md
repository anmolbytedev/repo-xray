# Repo X-Ray

[![CI](https://github.com/anmolbytedev/repo-xray/actions/workflows/ci.yml/badge.svg)](https://github.com/anmolbytedev/repo-xray/actions/workflows/ci.yml)
[![Repo X-Ray Health](./.repo-xray/badge.svg)](https://repo-xray.pages.dev/?repo=anmolbytedev/repo-xray)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](./LICENSE)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-repo--xray.pages.dev-38bdf8)](https://repo-xray.pages.dev/)

**Live Demo:** [https://repo-xray.pages.dev/](https://repo-xray.pages.dev/)

Repo X-Ray is a client-side static dependency graph, circular-import detector, and risk-hotspot analyzer for public GitHub repositories. Paste any GitHub URL or `owner/repo` slug to map internal module edges, flag Tarjan strongly connected components, surface unreferenced dead-code candidates, and generate an onboarding reading order directly in your browser.

![Repo X-Ray interactive dependency graph and summary workspace](docs/assets/hero.png)

---

## Features

- **Interactive Force-Directed Dependency Graph** — Canvas renderer with directory clustering, collision avoidance, zoom-aware label culling (`auto` / `all` / `off`), impact simulation, shortest dependency path finder, pan/zoom/fit controls, and a keyboard-accessible Node List drawer.
- **Pull Request Blast Radius** — Paste any GitHub PR URL (`owner/repo/pull/123` or `owner/repo#123`) to trace reverse dependencies of changed/removed/renamed files ranked by risk, highlight affected cycles, and copy a Markdown summary.
- **Local Folder & `.zip` Analysis (Private & Offline-First)** — Drag & drop a folder or `.zip` archive (`fflate`) to run the full analyzer in your browser. Zero code or package metadata leaves your machine automatically; optional OSV.dev advisory checks require explicit opt-in with exact payload disclosure.
- **Knip-Lite & OSV.dev Dependency Audit** — Flags unused exports and unused/unlisted `package.json` dependencies (scanning code imports, `package.json` scripts, CSS `@import`/`@plugin`, and Vite/Tailwind/PostCSS/ESLint configs), alongside optional OSV.dev vulnerability lookups against declared `package.json` semver ranges.
- **Boundary Rule Presets** — Check layered architecture, cross-feature isolation, and test-to-source leaks with shareable URL parameters (`?rules=`).
- **Circular Dependency Detection (Tarjan's SCC)** — Detects multi-file and self-import cycles among resolved internal modules and highlights cycle edges and nodes directly in the graph and Findings panel.
- **4-Factor Risk Heuristic & Optional Commit Churn** — Ranks files by branch complexity, centrality (in-degree), LOC, and out-degree, with optional on-demand git commit churn sampling (`15` commits unauthenticated after quota warning, or up to `100` commits with a session token, cached in `localStorage`).
- **Onboarding Reading Order & Exports** — Ranks true entry points first, offers SVG health badges, Mermaid diagrams, PNG snapshots, JSON/Markdown exports, and AI context packs with secret scanning and redaction.
- **Optional Session-Only GitHub PAT** — Kept strictly in React memory (never persisted to `localStorage`, URLs, or logs) to raise public GitHub REST API limits from 60 to 5,000 requests/hour.

---

## How It Works

![Repo X-Ray client-side pipeline architecture](docs/assets/architecture.svg)

1. **Input & URL Normalization (`src/analyzer/url.ts`)** — Parses full GitHub repository URLs, Pull Request URLs, `/tree/<branch>` URLs (including branch names containing slashes like `feature/x`), and `owner/repo` shorthand using Zod validation.
2. **Bounded GitHub Fetch or Local Archive (`src/analyzer/fetch.ts`, `src/analyzer/local.ts`)** — Fetches repo/PR metadata, git tree, and raw source files with a 6-request concurrency pool, 15s timeouts, and `AbortController` cancellation, or reads local directories/zips strictly in browser memory.
3. **Static Import & Complexity Parsing (`src/analyzer/parse.ts`)** — Extracts static ES imports, re-exports, `require()`, dynamic `import()`, Python `import`/`from`, Go `import` blocks, Java `import`/`import static`, and Rust `use`/`mod` declarations alongside exported symbols, LOC, function/class counts, and branch complexity without executing or evaluating any repository code.
4. **Graph, SCC & Heuristic Scoring (`src/analyzer/graph.ts`, `src/analyzer/risk.ts`)** — Resolves relative paths, index/`mod.rs` barrels, `@/` aliases, Python dotted modules, `go.mod` internal packages, Java package paths (`src/main/java` and plain layouts), and Rust crate/module trees (`Cargo.toml`); separates stdlib/builtins from external packages; computes Tarjan strongly connected components, onboarding order, boundary presets, PR blast radius, and normalized 0–100 risk scores.

### Graph & File Inspector Close-Up

![Repo X-Ray File Inspector and Risk Table close-up](docs/assets/graph-closeup.png)

---

## Risk-Score Methodology

Each analyzed file receives a **relative 0–100 score** normalized against the maximum raw values observed in that repository snapshot. High (`65–100`), Medium (`35–64`), and Low (`0–34`) buckets are intended to guide code review priority—not to predict defects or replace security audits.

| Signal | Weight | What It Measures |
| --- | ---: | --- |
| **Branch complexity** | `35%` | Control-flow & branching tokens (`if`, `else if`/`elif`, `for`, `while`, `loop`, `match`, `case`, `catch`/`except`, `&&`, `\|\|`, `??`, `=>`, ternary `?`) |
| **Centrality (in-degree)** | `30%` | Number of unique internal files that import this module |
| **Size (LOC)** | `20%` | Non-blank, non-comment-only lines of code |
| **Out-degree** | `15%` | Number of resolved internal dependencies imported by this file |

---

## Quick Start

No environment variables, backend services, or API keys are required. Uses `npm` (`package-lock.json`) as the single package manager.

```bash
git clone https://github.com/anmolbytedev/repo-xray.git
cd repo-xray
npm ci
npm run dev
```

Open `http://localhost:3000` in your browser, try any built-in offline fixture (**Sample-shop** TS, **Go**, **Java**, or **Rust**), **Sample PR #42** for an offline PR blast radius preview, or paste any public GitHub repository or PR URL.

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

## GitHub Action (Auto-Updating Badge & PR Blast Radius)

Run Repo X-Ray directly inside your repository using the built-in zero-dependency GitHub Action (`GITHUB_TOKEN` only — no PAT or external secrets required). It reuses the exact same `src/analyzer` core offline against your checkout.

### Quick Copy-Paste Workflow (5 lines)

```yaml
on: [push, pull_request]
permissions: { contents: write, pull-requests: write }
jobs:
  xray:
    runs-on: ubuntu-latest
    steps: [{ uses: actions/checkout@v4 }, { uses: anmolbytedev/repo-xray@main }]
```

### Restricting Permissions (Recommended)

Split push and pull-request jobs so `contents: write` is granted **only** for committing the updated badge on pushes to your default branch, and `pull-requests: write` is granted **only** for updating the single sticky PR comment (see this repository's own dogfood workflow at [`.github/workflows/repo-xray.yml`](./.github/workflows/repo-xray.yml)):

```yaml
name: Repo X-Ray
on:
  push: { branches: [main] }
  pull_request: { branches: [main] }
jobs:
  health-badge:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
      - uses: anmolbytedev/repo-xray@main
  pr-blast-radius:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: anmolbytedev/repo-xray@main
```

- **No commit loops:** On `push`, badge/summary commits use `[skip ci]` and the action automatically skips commits authored by `github-actions[bot]` or containing `[skip ci]`. It commits only when `.repo-xray/badge.svg` or `.repo-xray/summary.json` actually changed (timestamps are omitted from `summary.json`).
- **One sticky PR comment:** On `pull_request`, the action finds its existing comment via the hidden `<!-- repo-xray-pr-blast -->` marker and updates it in place instead of posting duplicates. Fork PRs automatically skip posting when `GITHUB_TOKEN` is read-only.
- **No PAT required:** Both features work with GitHub's default per-job `GITHUB_TOKEN`.

### Badge Markdown

```markdown
[![Repo X-Ray Health](./.repo-xray/badge.svg)](https://repo-xray.pages.dev/?repo=OWNER/REPO)
```

### Action Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | Subdirectory to analyze relative to the repository root. |
| `fail-on-cycle` | `false` | Fail the job if any circular dependency is detected (`true`/`false`). |
| `fail-on-grade-below` | *(optional)* | Minimum health grade (`A`, `B`, `C`, `D`, or `F`). Fails if score drops below it. |
| `comment-on-pr` | `true` | Post or update the sticky blast-radius comment on `pull_request` events. |
| `badge-path` | `.repo-xray/badge.svg` | Output path for the SVG badge (`summary.json` is written alongside it). |

### Local CLI Usage

```bash
npm run build:action
node scripts/xray.mjs analyze --path . --repo owner/repo \
  --out-badge .repo-xray/badge.svg \
  --out-summary .repo-xray/summary.json
```

---

## MCP Server (Claude Code, Cursor & Cloudflare Worker)

Give AI coding assistants direct access to Repo X-Ray's analyzer via the [Model Context Protocol](./packages/mcp/README.md) (`packages/mcp`, published on npm as [`repo-xray-mcp`](https://www.npmjs.com/package/repo-xray-mcp) — install and run directly with `npx repo-xray-mcp`). Now supports **TypeScript, JavaScript, Python, Go, Java, and Rust**, reusing `src/analyzer` directly with in-memory `owner/repo@branch` caching, strict input validation, zero code execution, and optional `GITHUB_TOKEN` support.

### Claude Code Setup (`.mcp.json` or `~/.claude.json`)

```json
{
  "mcpServers": {
    "repo-xray": {
      "command": "npx",
      "args": ["-y", "repo-xray-mcp"],
      "env": {
        "GITHUB_TOKEN": "${GITHUB_TOKEN}"
      }
    }
  }
}
```

### Cursor Setup (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "repo-xray": {
      "command": "npx",
      "args": ["-y", "repo-xray-mcp"],
      "env": {
        "GITHUB_TOKEN": "${env:GITHUB_TOKEN}"
      }
    }
  }
}
```

> `GITHUB_TOKEN` is optional for public repositories (omit `"env"` if you don't need the 5,000 req/hr authenticated limit). Public hosted remote MCP endpoint: **coming soon** (use `npx repo-xray-mcp` locally or self-host the Worker below).

### Available MCP Tools & Example Prompts

| Tool | What It Returns | Example Prompt |
| --- | --- | --- |
| `analyze_repo(owner, repo, branch?)` | Health grade, file/edge summary, cycles, dead candidates, riskiest files, reading order | *"Analyze `pallets/flask` with Repo X-Ray and summarize its riskiest modules and reading order."* |
| `pr_blast_radius(pr_url)` | Affected dependents ranked by risk & hop depth, deleted files at risk, cycles touched | *"Check the blast radius of `https://github.com/vercel/next.js/pull/12345` before I review it."* |
| `file_impact(owner, repo, path, branch?)` | Transitive reverse-dependency impact for one file ranked by risk score | *"In `colinhacks/zod`, what breaks if I modify `src/types.ts`?"* |
| `unused_audit(owner, repo, branch?, include_osv?)` | Knip-lite unused exports, unused/unlisted `package.json` deps, and OSV.dev advisory summary | *"Run an unused code and OSV audit on `anmolbytedev/repo-xray`."* |

### Self-Hosted Remote MCP (Cloudflare Workers Free Tier — Public Hosted Endpoint Coming Soon)

`packages/mcp/src/worker.ts` implements a stateless Web Standard Streamable HTTP MCP server (`POST /mcp`, `GET /health`) with isolate caching for deploying to your own Cloudflare Workers account:

```bash
npm run build:mcp
cd packages/mcp
npx wrangler deploy
# Optional: increase GitHub API quota cleanly via Worker secret
npx wrangler secret put GITHUB_TOKEN
```

---

## Tech Stack

- **UI & Visualization:** React 19, TypeScript (strict mode), Tailwind CSS v4, Lucide icons, HTML5 Canvas 2D force-directed graph
- **Validation, Parsing & Archives:** Pure TypeScript analyzer core, Zod v4 schema validation, `fflate` client-side `.zip` decompression
- **Tooling & Quality:** Vite 8, Vitest 5, `npm` (`package-lock.json`), GitHub Actions CI

---

## Testing & Verification

```bash
npm run lint   # TypeScript strict check (tsc --noEmit)
npm test       # Vitest unit, fetch-mock, and 9/22/60/200-node layout tests
npm run build  # Production bundle build (code-split chunks)
```

---

## Honest Limitations

- **Static lexical parsing only (no full AST):** Supported languages are TypeScript, JavaScript, Python, Go, Java, and Rust. All parsing uses comment/string-aware lexical scanning and regular expressions rather than a compiler AST:
  - **JS / TS / Python:** Computed dynamic imports, reflection, and custom `tsconfig.json` path aliases outside `@/` are not resolved. Unused-export and dependency audits (`Knip-lite`) apply to JS/TS codebases only and are heuristic approximations.
  - **Go:** Imports resolve at the package-directory level via `go.mod` `module` paths (every non-test `.go` file in an imported package directory is linked), `//go:build` constraints and `replace` directives are not evaluated, and vendored `vendor/` code is skipped. Dead-code candidates are evaluated per package (`directory + package name`): root/library packages with exported symbols, `package main`, tested packages (`_test.go`), and cross-package imported packages stay alive.
  - **Java:** Resolves explicit `import`, `import static`, and wildcard `.*` references across Maven/Gradle (`src/main/java`) and plain package layouts, plus `main` / `@SpringBootApplication` entry points. Same-package references (and `public` siblings inside referenced/entry packages) count as usage for dead-code filtering, whereas reflection, Spring/CDI `@Autowired` wiring, and annotation-based framework routing are not tracked.
  - **Rust:** Expands `use` trees, `pub use` re-exports, and `mod foo;` file modules against `Cargo.toml` crate names (`main.rs`, `lib.rs`, `src/bin/*.rs`, `fn main()` targets). Dead-code detection traces module reachability from crate entry roots rather than raw file in-degree. Procedural macros, `macro_rules!`-generated imports, `include!()`, custom `#[path = "..."]` module attributes, `#[cfg(test)]` inline unit tests, and attribute-macro HTTP routing (Actix/Axum/Rocket) are not expanded.
- **Scan & PR API caps:** Repositories are capped at **400 source files** and **200 KB per file** in the browser; GitHub Pull Request file listings return at most **300 changed files** (larger repos/PRs display explicit truncation warnings).
- **Unauthenticated GitHub rate limits & churn sampling:** Without an optional session token, GitHub limits REST API calls to **60 requests/hour** per IP. Optional git commit churn is fetched only on demand and capped at **15 commits** unauthenticated (with a quota warning before fetching) or **100 commits** with a session token.
- **OSV.dev version caveat & local privacy:** Vulnerability checks query `api.osv.dev` using the declared minimum semver in `package.json`—lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) are not parsed, so reported advisories may already be patched in your lockfile. On local folder or `.zip` reports, OSV checks never run automatically; users must explicitly opt in after reviewing the exact `package@version` payload.
- **Heuristics, not ground truth:** Risk scores, blast radius estimates, and dead-code candidate lists do not include runtime test coverage or framework-specific routing. Always verify before deleting or refactoring files.

---

## Roadmap

- Optional FastAPI companion service for full git history co-change analysis
- Model Context Protocol (MCP) server exposing dependency graph and cycle queries to coding agents
- [CodeProof](https://github.com/anmolbytedev) verification hooks for automated PR architectural checks

---

## Contributing

Issues and pull requests are welcome. Please run `npm run lint`, `npm test`, and `npm run build` locally before submitting a PR.

## License

[MIT](./LICENSE) © 2026 Anmol
