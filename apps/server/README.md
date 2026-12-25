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

The full walk-through is [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md). In short:

1. Create the KV namespace, the D1 database and (for backups) the R2 bucket.
2. Copy `deployment.example.json` to `deployment.local.json` and fill in your hostname, Access values and ids. `wrangler.jsonc` holds placeholders; `scripts/cf.mjs` fills yours in and writes `wrangler.local.jsonc`. Both local files are ignored by git.
3. `npm run migrate`, set the secrets (`npx wrangler secret put ALLOWED_EMAILS`, `EMAIL_TO`, and optionally `ANTHROPIC_API_KEY`), then `npm run deploy`.
4. Check the public surface: `BASE=https://rotreport.example.com REMOTE=1 node scripts/e2e.mjs`
5. Open `/app` → Settings → set the home time zone. Devices → pair the extension. Connect Claude at `/mcp`.

Any other wrangler command that needs your ids: `npm run cf -- <command>`, for example `npm run cf -- d1 execute DB --remote --command "SELECT count(*) FROM visit"`.

Site definitions are written by the publish script into the `definition` table (`name` = `manifest.json` or `<id>.json`, `body` = exact bytes, `sha256` optional, `updated_at`). The Worker only reads them.

## Backups

Once a week (`backup` job) the Worker writes a gzipped SQL dump of the whole database to the R2 bucket `rotreport-backups`, at `weekly/rotreport-YYYY-MM-DD.sql.gz`. The newest 12 are kept. To run it now: Dashboard → Health, or `POST /api/jobs/backup`. Restore steps: [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md#backups-and-restore).

## Extension releases

After tagging `ext-v<version>`, set `vars.EXTENSION_LATEST` in `wrangler.jsonc` to that version and deploy (a fork sets `extension_latest` in `deployment.local.json` instead). Devices then show "version … is available" in the popup.

Demo data for a local look at the dashboard: `npm run dev`, then `node scripts/seed-demo.mjs`. It refuses any non-localhost server.
