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

  server.registerTool(
    'items_seen',
    {
      description:
        'Feed items the user saw (or that were blocked) between since and until, oldest first: platform, kind, author, text, dwell time, arrival (chosen/served/…), action, labels. Paginated.',
      inputSchema: {
        since: when,
        until: when,
        platform: z.string().optional().describe('Site id: x, instagram or hn'),
        kind: z.string().optional().describe('Item kind, e.g. post, repost, ad, reel'),
        full_text: z.boolean().optional().describe('Return item text uncut (default: cut at 1,000 characters)'),
        ...page,
      },
      annotations: ro,
    },
    (a) => guard(() => tools.items_seen(a))
  );

  server.registerTool(
    'bookmarks',
    {
      description:
        'Posts the user saved (Quiet Feed\'s Save, the bookmark button on X or Instagram, or a favourite on Hacker News), newest first: platform, author, text, link, when saved, labels, and whether they read or opened it, its collection and their note. Paginated.',
      inputSchema: { platform: z.string().optional().describe('Site id: x or instagram'), ...page },
      annotations: ro,
    },
    (a) => guard(() => tools.bookmarks(a))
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
      description: 'Full-text search over page titles, excerpts and feed item text. Every word must match.',
      inputSchema: { query: z.string().min(1).max(200), since: when.optional(), limit: z.number().int().min(1).max(100).optional() },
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
