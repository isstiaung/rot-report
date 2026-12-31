import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler, getMcpAuthContext } from 'agents/mcp/server';
import { z } from 'zod';
import { env as rawEnv } from 'cloudflare:workers';
import type { Env } from './env';
import { mcpTools } from './mcp-tools';

/** MCP server (PRD §13). Reached only with an OAuth access token carrying `full` (checked in index.ts). */
function createServer() {
  const server = new McpServer({ name: 'rot-report', version: '1.0.0' });
  const env = rawEnv as unknown as Env;
  const tools = mcpTools(env);
  const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const guard = async (fn: () => Promise<unknown>) => {
    try {
      return text(await fn());
    } catch (e) {
      return { ...text({ error: e instanceof Error ? e.message : String(e) }), isError: true };
    }
  };
  const ro = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'whoami',
    { description: 'Who this connection is signed in as, and how.', annotations: ro },
    async () => text(getMcpAuthContext()?.props ?? {})
  );

  const when = z.string().describe('ISO date (YYYY-MM-DD, home time zone) or ISO datetime');
  const page = {
    limit: z.number().int().min(1).max(200).optional().describe('Page size (default 50, max 200)'),
    cursor: z.string().optional().describe('next_cursor from the previous page'),
  };

  const postFilters = {
    platform: z.string().optional().describe('Site id: x, instagram or hn'),
    kind: z.string().optional().describe('Item kind, e.g. post, repost, ad, reel'),
    category: z.string().optional().describe('Category the post was sorted into, e.g. technology, news, social'),
    topic: z.string().optional().describe('One topic the post was sorted into, e.g. ai, sports'),
    account: z.string().optional().describe('The account that posted it: the whole name, any case, with or without @'),
  };

  server.registerTool(
    'items_seen',
    {
      description:
        'Feed items the user saw (or that were blocked) between since and until, oldest first: platform, kind, account (author), link, dwell time, arrival (chosen/served/…), action, category, topics and tone. Post text is never stored, so there is no text. Can be narrowed by platform, kind, category, topic and account. Paginated.',
      inputSchema: { since: when, until: when, ...postFilters, ...page },
      annotations: ro,
    },
    (a) => guard(() => tools.items_seen(a))
  );

  server.registerTool(
    'visits',
    {
      description: 'Page visits between since and until, oldest first: URL, title, engaged time, read state, arrival, category and topics. Optional domain filter (includes subdomains). Paginated.',
      inputSchema: { since: when, until: when, domain: z.string().optional(), ...page },
      annotations: ro,
    },
    (a) => guard(() => tools.visits(a))
  );

  server.registerTool(
    'search',
    {
      description:
        'Find pages and feed posts. Pages: every word of query must be in the page title or excerpt. Post text is never stored, so posts are found by account, category and topic (and by platform, kind and time): no words can be matched against what a post said. For posts, query matches part of the account name only. Posts come newest first with account, platform, kind, category, topics, when, dwell time, arrival and link; pass next_cursor as cursor for older ones. Leave query out to list posts by the filters alone.',
      inputSchema: {
        query: z.string().max(200).optional().describe('Words for page titles and excerpts; for posts, part of the account name'),
        since: when.optional(),
        until: when.optional(),
        ...postFilters,
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional().describe('next_cursor from the previous page of posts'),
      },
      annotations: ro,
    },
    (a) => guard(() => tools.search(a))
  );

  server.registerTool(
    'weekly_summary',
    {
      description:
        'The weekly summary: panels (intake, checking, depth, focus, chosen vs served, range, source quality, freshness, goals), the narrative and reflection question, and the 4-week baseline. week = "last" (default), "current", or any date in the week.',
      inputSchema: { week: z.string().optional() },
      annotations: ro,
    },
    (a) => guard(() => tools.weekly_summary(a))
  );

  server.registerTool(
    'goal_progress',
    {
      description: 'Progress on the user\'s own targets, time on valued vs low-value sources, and topic intentions (neglected "more of" topics) for a week. week = "current" (default), "last", or a date.',
      inputSchema: { week: z.string().optional() },
      annotations: ro,
    },
    (a) => guard(() => tools.goal_progress(a))
  );

  server.registerTool(
    'daily_aggregates',
    {
      description: 'Per local day, platform and kind: impressions, unique items, blocked count, checks and engaged time. since/until are YYYY-MM-DD (max 92 days).',
      inputSchema: { since: z.string(), until: z.string() },
      annotations: ro,
    },
    (a) => guard(() => tools.daily_aggregates(a))
  );

  return server;
}

export function makeMcpHandler(publicOrigin: string) {
  const host = new URL(publicOrigin).hostname;
  return createMcpHandler(createServer, { route: '/mcp', allowedHostnames: [host] });
}
