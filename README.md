# Repo X-Ray

Repo X-Ray is a client-side static dependency analyzer for public GitHub repositories. Paste a GitHub URL or `owner/repo` shorthand and it fetches the repository tree and source files directly from GitHub, parses JavaScript, TypeScript, and Python imports, builds a file-level dependency graph, detects circular dependencies, flags dead-code candidates, and produces an exportable report.

No backend, accounts, API keys, or secrets are required. All repository source code is treated strictly as untrusted text — it is never executed or injected as HTML.

## How to Run

```bash
npm install
npm run dev      # Start dev server on http://localhost:3000
npm test         # Run analyzer unit tests (Vitest)
npm run lint     # Strict TypeScript check (tsc --noEmit)
npm run build    # Production bundle
```

### Optional Session GitHub Token

Unauthenticated requests to `api.github.com` are limited to 60 requests/hour per IP. You can optionally enter a temporary GitHub token via the **Token** button in the top bar:

- Held exclusively in React memory for the current tab.
- Never written to `localStorage`, `sessionStorage`, URL query parameters, or logs.
- Sent strictly to `api.github.com` in the `Authorization: Bearer` header (never sent to `raw.githubusercontent.com`).

The built-in **Sample** (`sample/sample-shop`) fixture works completely offline and when GitHub rate-limits are reached.

## Architecture

```text
src/
  analyzer/           Pure, framework-independent TypeScript engine (zero React imports)
    types.ts          Domain models (RepoInfo, SourceFile, DependencyGraph, RiskScore, AnalysisReport)
    url.ts            Zod-validated github.com URL parser & normalizer
    parse.ts          Comment/string-aware JS/TS & Python import and metrics extractor
    graph.ts          Import resolver, iterative Tarjan SCC, entry/dead-code detection, BFS onboarding
    risk.ts           Relative 0-100 risk heuristic with per-factor breakdown
    sample.ts         Embedded 9-file sample-shop fixture (1 cycle + 1 dead candidate)
    report.ts         Report assembler, sample runner, JSON & Markdown formatters
    fetch.ts          GitHub API client (Zod schemas, 6x concurrency cap, timeout, safe retries, cancel)
    analyzer.test.ts  Vitest unit suite
    index.ts          Barrel export
  lib/
    graphLayout.ts    Deterministic force-directed layout tuned for 200-400+ nodes
    storage.ts        Zod-validated localStorage recent-analyses history & safe downloads
    format.ts         Formatting and risk semantic helpers
  components/
    TopBar.tsx        Repo input, sample trigger, and in-memory session token dialog
    GraphView.tsx     Canvas 2D dependency graph (pan, zoom, drag, hover, filter, node list)
    FileDetail.tsx    Inspector drawer with clickable imports/imported-by and risk breakdown
    RiskTable.tsx     Sortable risk table with inline stacked breakdown bars
    ReportSections.tsx Summary strip, cycles, dead-code candidates, reading order, methodology, skipped files
    States.tsx        Empty/welcome state + history, loading skeleton with real counts, error state
  App.tsx             View composition, ?repo= sharing, cancellation, and keyboard handling
```

### Design & Engineering Decisions

- **Pure analyzer module:** `src/analyzer/` has zero DOM or React dependencies so it can be moved unchanged into a future FastAPI/Node worker backend or MCP server.
- **Canvas 2D graph over DOM SVG:** Keeps rendering and pan/zoom smooth at 200–400 nodes without DOM node bloat. Paired with a keyboard-accessible **Node list** drawer and synced **Risk table** so every interaction works without a mouse.
- **Raw file fetching via `raw.githubusercontent.com`:** Fetching file bodies from `raw.githubusercontent.com` avoids spending the 60 req/hr `api.github.com` quota on individual file blobs.
- **URL allowlist:** Only `https://github.com/owner/repo` (plus `.git`, trailing slash, `/tree/<branch>`, and `owner/repo` shorthand) are accepted. Non-GitHub hosts, unsafe schemes, credentials, and custom ports are rejected before any network call.

## Risk-Score Methodology

Each file receives a **relative 0–100 heuristic score** normalized against the maximum value observed in the analyzed repository:

| Factor | Weight | Definition |
| --- | ---: | --- |
| Branch complexity | 35% | Count of `if`, `for`, `while`, `case`, `catch`/`except`, `&&`/`\|\|`/`??`, and ternaries |
| Centrality (in-degree) | 30% | Unique analyzed files importing this file (blast radius) |
| Size (LOC) | 20% | Non-blank, non-comment-only lines of code |
| Out-degree | 15% | Unique resolved internal modules imported by this file |

Levels: **High** (65–100), **Med** (35–64), **Low** (0–34).

> Scores are heuristics intended to prioritize reading and code review. They do not predict bugs, measure test coverage, or include git-history churn.

## Performance Notes

Measured in this environment (`npx tsx` on a synthetic 250-node, 311-edge TypeScript codebase with 1 cycle):

- Analysis (parse + resolve + Tarjan SCC + risk + onboarding): **25.8 ms**
- Force-directed layout (`computeGraphLayout`, 90 cooled iterations + overlap pass): **83.3 ms**
- Total pipeline: **109.8 ms**

Optimizations applied after measurement:
- Camera, drag state, and node coordinates live in refs with `requestAnimationFrame` throttling (zero React re-render storms during pan/zoom/drag).
- Label culling displays only hovered, selected, filtered, cycle-member, and top-14 hub labels when zoomed out on large graphs (>36 files).
- Iterative (non-recursive) Tarjan SCC avoids call-stack overflow on deep dependency chains.

## Honest Limitations

- **Static regex/lexical parsing:** Accurate for standard ES module, CommonJS, and Python imports, but does not execute a full AST parser. Computed dynamic imports (`import(variable)`), conditional imports built from strings, and unusual syntax may be missed.
- **Path aliases:** Resolves relative imports, index files (`index.ts`, `__init__.py`), ESM `.js` → `.ts` mappings, and `@/` → `src/`. Custom `tsconfig.json` `paths` mappings are not evaluated.
- **Language scope:** Supports `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`, and `.py`. Other languages are skipped and listed under **Skipped files**.
- **Repository limits:** Files larger than 200 KB are skipped. Analysis is capped at 400 prioritized source files (`src/`, `lib/`, `app/`, and entry points first). Very large repositories whose recursive git tree is truncated by GitHub are explicitly marked **partial analysis**.
- **Dead-code candidates:** Files with zero resolved inbound imports are always labeled **candidates — verify before deleting**. Framework file-system routing (e.g. Next.js pages), dynamic registries, CLI hooks, or external library consumers can make an active file appear unreferenced.
- **No churn or runtime data:** Git history churn, PR ownership, and runtime coverage are intentionally out of scope for this client-only phase.
- **GitHub CORS & rate limits:** Works against public repositories only; private repositories require a server-side proxy in a future phase.
