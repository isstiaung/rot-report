# Self-hosting Rot Report

Rot Report measures what you read and watch, and never blocks it. It has three parts:

- **A browser extension** for Brave or another Chromium browser. It records visits, feed items and focus time, then uploads them to your server.
- **A server** that runs on your own Cloudflare account: a Worker with D1, KV and R2. It provides the dashboard, the weekly email, the Claude labeling and an MCP endpoint, so Claude can read your data.
- **Signed site definitions**, which tell the collector how to read X, Instagram and Hacker News pages. You can fix them without rebuilding the extension.

Everything is yours: your Cloudflare account, your data, your Claude API key, and your keys for signing site definitions. Expect about an hour the first time.

## What you need

- A Cloudflare account on the Workers Paid plan, with a domain on it. These steps use `rotreport.example.com`. The free plan is not enough: see Costs.
- Node 22.18 or newer (the scripts load TypeScript files directly) and `npx wrangler login`.
- Optional: a Claude API key, for category labels and the weekly narrative. Without one, everything else still works.
- Optional: a GitHub fork, so CI builds extension releases for you.

```sh
git clone <your fork> rot-report && cd rot-report
npm ci && (cd apps/server && npm ci) && (cd apps/extension && npm ci)
```

## 1. Signing keys for site definitions

Your devices only accept definition updates signed by your key. You make two keys: the current one, plus a standby key, so you can switch keys without reinstalling anything.

```sh
npm run keys:create -- --force-public          # ~/.config/rotreport/definitions-signing.key  + sites/definitions-public-key.txt
npm run keys:create -- --next --force-public   # ~/.config/rotreport/definitions-signing-next.key + sites/definitions-public-key-next.txt
git add sites/definitions-public-key*.txt packages/core/src/definitions-public-key.ts && git commit -m "My definitions public keys"
```

`--force-public` is needed because the repository ships this project's public keys, and the script will not replace a real key without being told to. The third file, `definitions-public-key.ts`, is the copy the extension is built with: commit it too, and build the extension yourself (step 7). A zip downloaded from this project's releases carries this project's keys and would refuse definitions signed with yours.

**Back up both private key files** somewhere safe, such as a password manager or a private, versioned storage bucket. Never commit them (`.gitignore` blocks `*.key`). [spec/signing.md](../spec/signing.md) explains custody and how to switch keys.

## 2. Cloudflare resources

Run these from `apps/server`:

```sh
npx wrangler kv namespace create OAUTH_KV          # → kv_namespaces[0].id
npx wrangler d1 create rotreport                   # → d1_databases[0].database_id
npx wrangler r2 bucket create rotreport-backups    # weekly backups
```

If wrangler offers to add the new resource to your configuration file for you, answer **no**: that would write your ids into `wrangler.jsonc`, which is shared with everyone who clones the repository.

Your own values go in one file that git ignores, so pulling a newer version never conflicts with them. Copy `apps/server/deployment.example.json` to `apps/server/deployment.local.json` and fill it in:

| Setting | Set it to |
|---|---|
| `hostname` | your hostname, e.g. `rotreport.example.com` (no `https://`) |
| `email_from` | an address on a domain with Email Sending enabled (step 4) |
| `access_team_domain`, `access_aud` | from the Access application (step 3) |
| `kv_namespace_id`, `d1_database_id` | from the commands above |

Optional settings: `r2_backups_bucket` (another bucket name, or `""` to turn weekly backups off), `d1_database_name` (if you didn't call it `rotreport`), and `extension_releases_url` with `extension_latest` (only if you build your own extension, step 7).

Leave `wrangler.jsonc` alone: it holds placeholders, and `npm run deploy`, `npm run migrate` and `npm run cf -- <any wrangler command>` fill in your values before they call wrangler. If a value is missing or the wrong shape, they stop and say which.

## 3. Cloudflare Access (dashboard sign-in)

The dashboard is protected by Cloudflare Access. The Worker also checks the Access token itself, so a missing or misconfigured Access application fails closed.

1. Go to Zero Trust → Access → Applications → Add → **Self-hosted**.
2. Set the domain to `rotreport.example.com`, with **three paths**: `/app`, `/api` and `/authorize`. Leave everything else public: devices and Claude use their own tokens there.
3. Add a policy: Allow, emails = your email.
4. Copy the application's **AUD tag** and your **team domain** (`<team>.cloudflareaccess.com`) into `deployment.local.json`.

## 4. Email (weekly summary)

```sh
npx wrangler email sending enable rotreport.example.com   # adds the DNS records on that subdomain only
```

## 5. Secrets and deploy

```sh
npx wrangler secret put ALLOWED_EMAILS     # your email (checked again on top of Access)
npx wrangler secret put EMAIL_TO           # where the weekly email goes
npx wrangler secret put ANTHROPIC_API_KEY  # optional
npm run migrate                            # creates the tables in your database
npm run deploy
BASE=https://rotreport.example.com REMOTE=1 node scripts/e2e.mjs   # checks the public surface
```

Open `https://rotreport.example.com/app` and sign in. In Settings, **set your home time zone**: weeks, the nightly jobs and the Monday email all follow it. The monthly Claude budget cap is also in Settings.

## 6. Publish the site definitions

From the repo root:

```sh
npm run definitions:publish -- --execute --db rotreport
```

## 7. The extension

Build it yourself:

```sh
RELEASE=1 npm run build -w @rot-report/core   # refuses to build without your public key
cd apps/extension && npm run zip             # .output/*.zip
```

Or skip building: download the newest zip from this project's releases page. That build only accepts definition updates signed by the project's keys, so skip steps 1 and 6; it reads X, Instagram and Hacker News with the definitions built into it, and a fix for a changed page arrives as a new release.

Or, on a fork, push a tag `ext-v<version>` that matches `apps/extension/package.json`, and CI attaches the zip to a GitHub release.

To install it:
1. Unzip it to a folder you'll keep.
2. Open `brave://extensions`, turn on Developer mode, and click Load unpacked.
3. In the extension's settings, enter your server URL and a pairing code from Dashboard → Devices.

**Updating:** unpacked extensions never update themselves. The popup tells you when your server reports a newer version.
1. Unzip the new version **over the same folder**.
2. Press **Reload** on the extension.

Don't remove and re-add the extension: that deletes anything not yet uploaded and the pairing.

## 8. Connect Claude

```sh
claude mcp add --transport http rotreport https://rotreport.example.com/mcp
```

For claude.ai, add a custom connector with the same URL. You approve each client once, through Access.

## Releasing a new extension version

1. Bump `apps/extension/package.json` and commit.
2. Tag and push `ext-v<version>`.
3. Set `extension_latest` in `deployment.local.json` to that version (and `extension_releases_url` to your releases page) and run `npm run deploy`, so devices can see it.

If you use this project's releases instead, pull the newest code and run `npm run deploy`: the newest release number comes with it.

## Backups and restore

Once a week the Worker writes a complete, gzipped SQL dump of the database to the R2 bucket, at `weekly/rotreport-YYYY-MM-DD.sql.gz`. It keeps the newest 12. Cloudflare D1 can also undo changes from the last 30 days on its own (`wrangler d1 time-travel`).

**Forget and backups.** When you forget something, the Worker writes a fresh backup and deletes all the older ones, so no backup holds the forgotten data. Two things remain: the list of what you forgot (the tombstones, which devices need so they drop matching records), and D1's own 30-day history, which Cloudflare keeps and which can't be switched off.

To restore into a fresh database:

```sh
npx wrangler r2 object get rotreport-backups/weekly/rotreport-YYYY-MM-DD.sql.gz --remote --file backup.sql.gz
gunzip backup.sql.gz
npx wrangler d1 create rotreport-restored            # put its id and name in deployment.local.json
npm run migrate
npx wrangler d1 execute rotreport-restored --remote --file backup.sql
```

Search indexes rebuild during the restore. Claude connections (OAuth grants) are stored in KV, not the backup, so reconnect Claude afterwards.

## Costs

The server needs Cloudflare's Workers Paid plan (5 US dollars a month when this was written; check Cloudflare's pricing page). The free plan allows 10 ms of processor time per request, and the nightly labeling and the weekly numbers can need a few seconds. One person's use of the Worker, D1, KV, R2 and Email Sending fits inside what that plan includes. Claude usage is billed to your API account and capped by the monthly budget in Settings: nightly labeling runs as a discounted batch job, and there's one weekly narrative.
