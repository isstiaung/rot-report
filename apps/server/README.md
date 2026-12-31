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
- `*/15 * * * *`: close stale visits, apply rules/lists to new domains, sort the pages of ordinary websites from their stored title and excerpt (`sortStored` in `src/ai.ts`).
- `7 * * * *`: daily aggregates + adapter canary (home `daily_hour`), Monday summary + email (home `email_hour`), weekly backup.

Posts are sorted into a category and topics when they arrive (`src/ingest.ts` → `src/sort.ts`); pages are sorted by the 15-minute job. The words of a post are not kept in the database. The "Was it worth it?" question (`src/worth.ts`) names a post by its account, category and time.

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

Leave the AI keys empty locally: the narrative stays off. Sorting uses the Workers AI binding, which always calls your real Cloudflare account, even from `npm run dev`. `npm test` never calls it or any AI service: it uses fakes (`test/sorter-fakes.ts`). `npm run e2e` starts a local server without the Workers AI binding, so it calls no AI service either and needs no Cloudflare login.
`npm run dev` passes `--local-upstream localhost:8787` so the custom-domain route doesn't rewrite the host.

## Deploy

`npm run setup` does all of it and asks before it goes online; [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md) is the walk-through and has the same steps by hand. What it does, in short:

1. Creates the KV namespace, the D1 database and (for backups) the R2 bucket.
2. Writes `deployment.local.json` with your hostname, Access values and ids. `wrangler.jsonc` holds placeholders; `scripts/cf.mjs` fills yours in and writes `wrangler.local.jsonc`. Both local files are ignored by git.
3. `npm run migrate`, `npm run deploy`, then the secrets `ALLOWED_EMAILS` and `EMAIL_TO` (and optionally `ANTHROPIC_API_KEY`, which you set yourself: `npm run cf -- secret put ANTHROPIC_API_KEY`).

Afterwards: check the public surface with `BASE=https://rotreport.example.com REMOTE=1 node scripts/e2e.mjs`; open `/app` → Settings → set the home time zone; Devices → pair the extension; connect Claude at `/mcp`.

Any other wrangler command that needs your ids: `npm run cf -- <command>`, for example `npm run cf -- d1 execute DB --remote --command "SELECT count(*) FROM visit"`.

Site definitions are written by the publish script into the `definition` table (`name` = `manifest.json` or `<id>.json`, `body` = exact bytes, `sha256` optional, `updated_at`). The Worker only reads them.

## Backups

Once a week (`backup` job) the Worker writes a gzipped SQL dump of the database to the R2 bucket `rotreport-backups`, at `weekly/rotreport-YYYY-MM-DD.sql.gz`. The newest 12 are kept. To run it now: Dashboard → Health, or `POST /api/jobs/backup`. Restore steps: [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md#backups-and-restore).

## Extension releases

After tagging `ext-v<version>`, set `vars.EXTENSION_LATEST` in `wrangler.jsonc` to that version and deploy (a fork sets `extension_latest` in `deployment.local.json` instead). Devices then show "version … is available" in the popup.

Demo data for a local look at the dashboard: `npm run dev`, then `node scripts/seed-demo.mjs`. It refuses any non-localhost server.
