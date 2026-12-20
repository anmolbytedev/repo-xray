import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createRepoXrayMcpServer } from './tools';

async function main(): Promise<void> {
  const server = createRepoXrayMcpServer({
    token: () => process.env.GITHUB_TOKEN,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  const raw = err instanceof Error ? err.message : String(err);
  const token = process.env.GITHUB_TOKEN?.trim();
  const safe = token && token.length > 4 ? raw.split(token).join('[REDACTED]') : raw;
  process.stderr.write(`repo-xray-mcp fatal error: ${safe}\n`);
  process.exitCode = 1;
});
