import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createRepoXrayMcpServer, MCP_SERVER_VERSION, RepoReportCache } from './tools';

export interface Env {
  /** Optional Worker secret for higher public GitHub REST API rate limits; never exposed to callers. */
  GITHUB_TOKEN?: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

// Module-level isolate cache keeps repeat calls fast & GitHub rate-limit friendly across requests
const isolateCache = new RepoReportCache({
  ttlMs: 10 * 60 * 1000,
  maxEntries: 60,
});

function withCorsHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleMcpWorkerRequest(
  request: Request,
  env: Env = {}
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz')) {
    return new Response(
      JSON.stringify({
        ok: true,
        service: 'repo-xray-mcp',
        version: MCP_SERVER_VERSION,
        transport: 'streamable-http',
        cacheEntries: isolateCache.size,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      }
    );
  }

  if (url.pathname !== '/mcp' && url.pathname !== '/') {
    return new Response(JSON.stringify({ error: 'Not found. Use POST /mcp or GET /health.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  }

  const server = createRepoXrayMcpServer({
    token: () => env.GITHUB_TOKEN,
    cache: isolateCache,
  });

  // Stateless Web Standard Streamable HTTP works cleanly on Cloudflare Workers free tier (no Durable Objects required)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    return withCorsHeaders(response);
  } finally {
    await server.close().catch(() => {});
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleMcpWorkerRequest(request, env);
  },
};
