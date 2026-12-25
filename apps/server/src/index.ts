import { OAuthProvider, insufficientScope } from '@cloudflare/workers-oauth-provider';
import { env as rawEnv } from 'cloudflare:workers';
import { handleRequest } from './app';
import { SCOPE_FULL } from './authorize';
import { runScheduled } from './cron';
import type { AuthProps, Env } from './env';
import { allowed } from './identity';
import { makeMcpHandler } from './mcp';

const ENV = rawEnv as unknown as Env;
const ORIGIN = ENV.PUBLIC_ORIGIN.replace(/\/$/, '');
const MCP_RESOURCE = `${ORIGIN}/mcp`;
const mcp = makeMcpHandler(ORIGIN);

const provider = new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const c = ctx as ExecutionContext & { props: AuthProps; auth: { scope: string[] } };
      // Only OAuth grants reach here (machine tokens are send-only and never valid on /mcp).
      if (!c.auth.scope.includes(SCOPE_FULL)) return insufficientScope(c.auth as never, [SCOPE_FULL]);
      // A connection made by someone since removed from ALLOWED_EMAILS stops working at once, not when its tokens run out.
      if (!allowed(env, c.props.userId)) return new Response('This connection belongs to an account that is no longer allowed.', { status: 403 });
      return mcp(request, env, ctx);
    },
  },
  defaultHandler: { fetch: (request, env, ctx) => handleRequest(request, env as Env, ctx) },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  scopesSupported: [SCOPE_FULL],
  requiredScopes: [SCOPE_FULL],
  resourceMetadata: { resource: MCP_RESOURCE, authorization_servers: [ORIGIN], resource_name: 'Rot Report' },
  clientIdMetadataDocumentEnabled: true,
  // Stay connected while in use; a grant idle for 30 days needs a fresh sign-in.
  refreshTokenTTL: 365 * 86400,
  refreshTokenIdleTTL: 30 * 86400,
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => provider.fetch(request, env, ctx),
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduled(controller.cron, env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
