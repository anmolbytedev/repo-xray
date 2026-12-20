# repo-xray-mcp

Model Context Protocol (MCP) server for **Repo X-Ray**, published on npm as [`repo-xray-mcp`](https://www.npmjs.com/package/repo-xray-mcp) (`npx repo-xray-mcp`). Now supports **TypeScript, JavaScript, Python, Go, Java, and Rust**, exposing public GitHub repository dependency analysis, Pull Request blast radius, transitive file impact, and Knip-lite + OSV dependency audits directly to AI coding tools (Claude Code, Cursor, etc.).

## Tools

| Tool | Arguments | Output |
| --- | --- | --- |
| `analyze_repo` | `owner`, `repo`, `branch?` | Health grade (`A`–`F`), score, file/edge counts, circular imports, dead-code candidates, riskiest files, reading order |
| `pr_blast_radius` | `pr_url` | Affected dependents ranked by risk & hop depth, deleted files at risk, cycles touched |
| `file_impact` | `owner`, `repo`, `path`, `branch?` | Transitive reverse-dependency impact for a single file ranked by risk |
| `unused_audit` | `owner`, `repo`, `branch?`, `include_osv?` | Unused exports, unused `dependencies`/`devDependencies`, unlisted imports, and OSV.dev advisory summary |

## Local Stdio Setup (Published on npm: `npx repo-xray-mcp`)

### Claude Code (`~/.claude.json` or `.mcp.json`)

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

### Cursor (`.cursor/mcp.json`)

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

`GITHUB_TOKEN` is optional for public repositories and raises GitHub REST API limits from 60 to 5,000 requests/hour. All responses are cached in memory per `owner/repo@branch`.

## Remote Cloudflare Workers Deployment (Self-Hosted; Public Hosted Endpoint Coming Soon)

> A public hosted remote MCP endpoint is **coming soon**. You can self-host the Cloudflare Worker bundle on your own account today:

Build the self-contained Worker bundle from the repo root and deploy with Wrangler (free tier compatible, no auth required for public repos):

```bash
npm run build:mcp
cd packages/mcp
npx wrangler deploy
# Optional: raise public GitHub API quota
npx wrangler secret put GITHUB_TOKEN
```

The endpoint exposes:
- `POST /mcp` (Streamable HTTP MCP endpoint)
- `GET /health` (health check returning cache and transport metadata)

## Security Guarantees

- Only public `https://github.com` / `api.github.com` repositories and PRs are supported.
- All inputs (`owner`, `repo`, `branch`, `path`, `pr_url`) are strictly validated with Zod.
- Source files are statically parsed with regexes — repository code is never executed, and `GITHUB_TOKEN` is never logged or forwarded to `raw.githubusercontent.com`.
- Enforces the same analyzer caps (`400` files, `200 KB` per file, `6` concurrent requests, `15s` request timeouts).
