# Rot Report server (`apps/server`)

One Cloudflare Worker: device API, OAuth + MCP, dashboard, crons, weekly email. D1 for data (FTS5 for search), KV for OAuth grants.

| Path | Who can reach it |
|---|---|
| `/pair` | public, rate limited (5 failures per IP, 20 overall, per 10 min), needs a live pairing code |
| `/ingest`, `/tags`, `/settings`, `/definitions/*` | ingest token (`idt_…`, send-only) |
| `/mcp` | OAuth access token with `full` |
| `/.well-known/*`, `/oauth/token`, `/oauth/register` | public (OAuth discovery, token, DCR) |
| `/authorize`, `/app/*`, `/api/*` | Cloudflare Access, and the Access JWT checked again in code (fails closed) |
| `/` | redirects to `/app` |
| anything else | 404 |

Crons (UTC; the home time zone is applied in code, `src/cron.ts`):
- `*/15 * * * *`: close stale visits, apply rules/lists to new domains, poll label batches (retry errored once).
- `7 * * * *`: nightly label batch (home `label_hour`), daily aggregates + adapter canary (home `daily_hour`), Monday summary + email (home `email_hour`, waits up to `email_wait_hours` for a running batch).

## Local

```sh
npm install
cp .dev.vars.example .dev.vars   # DEV_IDENTITY stands in for Access on localhost only
npm run db:local                 # D1 migrations into .wrangler/state
npm run dev                      # http://localhost:8787/app
npm test                         # vitest: Node + real local D1 via getPlatformProxy
npm run e2e                      # fresh wrangler dev + scripts/e2e.mjs + scripts/client-sdk.mjs
npm run check                    # tsc
```

Leave `ANTHROPIC_API_KEY` empty locally: labeling and the narrative stay off. Tests never call the Claude API.
`npm run dev` passes `--local-upstream localhost:8787` so the custom-domain route doesn't rewrite the host.

## Deploy

1. **Free the hostname.** The spike Worker `rotreport-spike1` holds the custom domain `rotreport.example.com`. Remove it first: `npx wrangler delete --name rotreport-spike1` (or detach its custom domain in the dashboard).
2. **Storage.**
   ```sh
   npx wrangler kv namespace create OAUTH_KV        # id → wrangler.jsonc kv_namespaces[0].id
   npx wrangler d1 create rotreport                 # database_id → wrangler.jsonc d1_databases[0].database_id
   npx wrangler d1 migrations apply DB --remote
   ```
3. **Secrets.**
   ```sh
   npx wrangler secret put ALLOWED_EMAILS     # your email
   npx wrangler secret put EMAIL_TO           # your email
   npx wrangler secret put ANTHROPIC_API_KEY  # your Claude API key (optional; without it AI stays off)
   ```
4. **Access and email** are already set up from spike 1 (Access app on `/app`, `/api`, `/authorize`; Email Sending on `rotreport.example.com`). The AUD and team domain in `wrangler.jsonc` are that app's.
5. `npm run deploy`
6. Check the public surface: `BASE=https://rotreport.example.com REMOTE=1 node scripts/e2e.mjs`
7. Open `/app` → Settings → set the home time zone. Devices → pair the extension. Re-connect Claude (`/mcp`): grants from the spike's KV don't carry over.

Site definitions are written by the publish script into the `definition` table (`name` = `manifest.json` or `<id>.json`, `body` = exact bytes, `sha256` optional, `updated_at`). The Worker only reads them.

## Backups

Once a week (`backup` job) the Worker writes a gzipped SQL dump of the whole database to the R2 bucket `rotreport-backups`, at `weekly/rotreport-YYYY-MM-DD.sql.gz`. The newest 12 are kept. To run it now: Dashboard → Health, or `POST /api/jobs/backup`. Restore steps: [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md#backups-and-restore).

## Extension releases

After tagging `ext-v<version>`, set `vars.EXTENSION_LATEST` in `wrangler.jsonc` to that version and deploy. Devices then show "version … is available" in the popup.

Demo data for a local look at the dashboard: `npm run dev`, then `node scripts/seed-demo.mjs`. It refuses any non-localhost server.
