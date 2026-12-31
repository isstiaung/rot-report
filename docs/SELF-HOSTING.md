# Setting up Rot Report

Rot Report has two parts you install:

- **A server**, which runs in your own Cloudflare account. It holds your record, shows the dashboard, sorts what you saw into categories, and sends the weekly email.
- **A browser extension** for Brave or another Chromium browser. It counts what you read and sends the counts to your server.

Everything is yours: your Cloudflare account, your data, your AI key if you use one. Nothing goes to this project.

The quick start below takes about 20 minutes. One command does most of it.

## Before you start

You need four things. Check each one first; they are the usual reasons a setup stops half way.

| You need | How to check |
|---|---|
| A Cloudflare account on the **Workers Paid** plan (5 US dollars a month; the free plan is too small, see [Costs](#costs)) | Cloudflare dashboard → Workers & Pages → Plans |
| **A domain in that account** | Cloudflare dashboard → your domain is listed under Websites. You will use an address on it, such as `rotreport.yourdomain.com` |
| **R2 switched on** (storage for the weekly backups) | Cloudflare dashboard → R2 Object Storage. If it asks you to subscribe, do that once; one person's backups fit in the free allowance |
| **Node 22.18 or newer** and git, on your computer | `node --version` |

## Quick start

### 1. Get the code

```sh
git clone https://github.com/isstiaung/rot-report.git
cd rot-report/apps/server
npm ci
```

### 2. Sign in to Cloudflare

```sh
npx wrangler login
```

A browser tab opens; approve it.

### 3. Run setup

```sh
npm run setup
```

It asks for two things and then does the rest:

- **The address for your server**, such as `rotreport.yourdomain.com`.
- **Your email.** You sign in to the dashboard with it, and the weekly email goes to it.

Then it creates a database and two storage areas in your account, and stops once for the one part that has to be done in Cloudflare's dashboard: **the sign-in page**. It prints these steps at that point; they take about three minutes.

1. Open `https://one.dash.cloudflare.com`. If it asks you to pick a team name, pick any; the free plan is enough.
2. Access → Applications → Add an application → **Self-hosted**.
3. Give it **three addresses**, all on your server's address, with the paths `app`, `api` and `authorize`. Leave every other path alone: the extension and Claude sign in there with their own tokens.
4. Add a policy: **Allow**, Include → Emails → your email.
5. Save. Open the application again and copy its **Application Audience (AUD) Tag** into the terminal when setup asks.
6. Copy your **team domain** (Settings in the same dashboard; it looks like `my-team.cloudflareaccess.com`) into the terminal when setup asks.

Setup then asks once before going online, creates the tables, deploys, and sets who may sign in. If the database was filled by a version before 0.2.0, it says what will be deleted and goes ahead only when you type the words it asks for.

If it stops with a message, or you stop it yourself, fix what the message says and run `npm run setup` again. Every answer is saved as you give it, nothing is created twice, and a sign-in email that is already set is left as it is. To see what it would do without changing anything: `npm run setup -- --dry-run`.

### 4. Install the extension and connect it

1. Download the newest zip from this project's [releases page](https://github.com/isstiaung/rot-report/releases) and unzip it into a folder you will keep.
2. In your browser open `brave://extensions` (or `chrome://extensions`), switch on **Developer mode**, press **Load unpacked** and choose that folder.
3. Open your dashboard at `https://rotreport.yourdomain.com/app` and sign in with your email. Under **Settings**, set your **home time zone**: weeks, the daily jobs and the Monday email all follow it.
4. On the dashboard open **Devices** and press **Pair this browser**. The extension opens its settings with your server's address and a code filled in: press **Connect**. (For a browser on another computer, press **Code for another device** and type the address and code into that extension's settings.)

### How to tell it works

Browse for a minute, then open the dashboard. Today's time and sites show up within a minute or two. **Health** shows each device's last upload, and whether sorting is working. Posts you saw on X, Instagram and Hacker News get a category as they arrive; ordinary web pages get one within 15 minutes.

## If something goes wrong

| What you see | What to do |
|---|---|
| Setup says you are not signed in | `npx wrangler login`, then `npm run setup` again |
| Creating the bucket fails | Switch R2 on once in the Cloudflare dashboard (see "Before you start"), then run setup again |
| The deploy fails with a message about the address or domain | The address must be on a domain that is in this Cloudflare account. Run setup again and give another address |
| The dashboard's address does not open | A new address can take a few minutes. If it still fails, check that the domain is active in Cloudflare |
| The dashboard says you are not allowed | The email in the Access policy and the one you gave setup must be the same. To change it: `npm run cf -- secret put ALLOWED_EMAILS` from `apps/server` |
| A sign-in loop, or "invalid token" | The AUD tag or team domain is wrong. Open `apps/server/deployment.local.json`, correct `access_aud` or `access_team_domain`, then `npm run deploy` |
| The extension says the pairing code is wrong | A code lasts ten minutes and works once. Make a new one on the Devices page |
| "Pair this browser" opens nothing | The extension isn't installed or switched on in this browser. Check `brave://extensions` |
| Nothing shows up on the dashboard | Open the extension's popup: it says when it last uploaded and why not. Health on the dashboard shows the same from the server's side |
| No weekly email | Email could not be switched on during setup. From `apps/server`: `npx wrangler email sending enable rotreport.yourdomain.com` |
| Posts stay unsorted | Health → Sorting shows the sorter's last problem in plain words |

`deployment.local.json` holds your own address and ids. Git ignores it, so pulling a newer version never conflicts with it. Leave `wrangler.jsonc` alone: it holds placeholders, and `npm run deploy`, `npm run migrate` and `npm run cf -- <any wrangler command>` fill in your values before they call wrangler.

## Options

None of these is needed. Rot Report works without them.

### Sorting with your own AI key

Posts are sorted into a category and topics as they arrive, and pages within 15 minutes. Post text is read for that and not stored: see [WHAT-IS-RECORDED.md](WHAT-IS-RECORDED.md).

- **With no setup**, sorting uses Clef, a small model from Cloudflare that runs in your own account and is billed there: see [Costs](#costs).
- **Sorting is on from the first deploy**, with a spending limit of 40 US dollars a month. Both the switch and the limit are in Settings → Sorting.
- **With your own key**, choose the service under Settings → Sorting, then set its key as a secret from `apps/server`. A key is never typed into the dashboard.

| Service in Settings | Secret to set | Also needed in Settings |
| --- | --- | --- |
| Claude | `ANTHROPIC_API_KEY` | nothing |
| OpenAI | `OPENAI_API_KEY` | the model's name |
| Gemini | `GEMINI_API_KEY` | the model's name |
| Another service that speaks OpenAI's chat format | `CUSTOM_AI_KEY` (leave unset if it needs none) | its https address and the model's name |

```sh
npm run cf -- secret put ANTHROPIC_API_KEY     # or OPENAI_API_KEY, GEMINI_API_KEY, CUSTOM_AI_KEY
```

Until that secret is set, and whenever your chosen service fails or is too slow, Clef sorts instead. Health shows which model sorted how many posts since yesterday, the sorter's last problem, and how many posts were left unsorted in the last day.

A Claude key also switches on the written weekly summary: a few sentences about your week, made from the week's numbers.

To never use Clef, add `"cloudflare_sorter": "off"` to `deployment.local.json` and run `npm run deploy` again. Your server is then deployed without Cloudflare's sorter. Choose your own service in Settings and set its key first: until both are done, posts that arrive are not sorted and are not asked for again. After that, a post your own service fails on waits: the browser sends it again for up to 24 hours, and after that it stays without a category.

The monthly limit counts Cloudflare's sorter and Claude. It does not count OpenAI, Gemini or a custom service, because the server doesn't know their prices: set a spending limit in your account with that company.

### Connect Claude

So you can ask Claude about your own record:

```sh
claude mcp add --transport http rotreport https://rotreport.yourdomain.com/mcp
```

For claude.ai, add a custom connector with the same address. You approve each one once, through your sign-in page.

### Your own site rules and your own extension build

The rules for reading X, Instagram and Hacker News are built into the extension, and a fix for a changed page arrives as a new release of this project. You only need this section if you want to change those rules yourself and send them to your devices without waiting for a release.

Your devices only accept rule updates signed by a key they were built with. So you make your own keys, build your own extension, and publish your rules to your server. From the repository root:

```sh
npm ci && (cd apps/extension && npm ci)
npm run keys:create -- --force-public          # ~/.config/rotreport/definitions-signing.key  + sites/definitions-public-key.txt
npm run keys:create -- --next --force-public   # a standby key, so you can switch keys without reinstalling
git add sites/definitions-public-key*.txt packages/core/src/definitions-public-key.ts && git commit -m "My definitions public keys"
```

`--force-public` is needed because the repository ships this project's public keys, and the script will not replace a real key without being told to. **Back up both private key files** somewhere safe, such as a password manager. Never commit them (`.gitignore` blocks `*.key`). [spec/signing.md](../spec/signing.md) explains how to look after them and how to switch keys.

Build the extension with your keys, and publish your rules:

```sh
RELEASE=1 npm run build -w @rot-report/core      # refuses to build without your public key
(cd apps/extension && npm run zip)               # the zip is in apps/extension/.output/
npm run definitions:publish -- --execute --db rotreport
```

If your database has another name, use it in place of `rotreport`. Install that zip in place of the project's (quick start, step 4). A zip from this project's releases carries this project's keys and would refuse rules signed with yours.

To tell your devices about your own builds, add `extension_releases_url` (where your zips are) and `extension_latest` (the newest version) to `deployment.local.json` and run `npm run deploy`. On a fork, pushing a tag `ext-v<version>` that matches `apps/extension/package.json` makes GitHub build the zip and attach it to a release.

## The same setup by hand

`npm run setup` runs these for you. Use this if you would rather type each step, or if setup cannot finish. All commands run from `apps/server`.

1. **Storage.** If wrangler offers to add the new resource to your configuration file, answer **no**: that would write your ids into `wrangler.jsonc`, which is shared with everyone who clones the repository.

   ```sh
   npx wrangler kv namespace create rotreport-oauth   # prints an id
   npx wrangler d1 create rotreport                   # prints a database_id
   npx wrangler r2 bucket create rotreport-backups
   ```

2. **The sign-in page.** Follow the six steps under "Run setup" above and note the AUD tag and the team domain.

3. **Your settings file.** Copy `deployment.example.json` to `deployment.local.json` and fill it in:

   | Setting | Set it to |
   |---|---|
   | `hostname` | your server's address, e.g. `rotreport.yourdomain.com` (no `https://`) |
   | `email_from` | the address the weekly email comes from, e.g. `weekly@rotreport.yourdomain.com` |
   | `access_team_domain`, `access_aud` | from the sign-in page |
   | `kv_namespace_id`, `d1_database_id` | from the commands in step 1 |

   Optional: `cloudflare_sorter` (`"off"` to leave Cloudflare's built-in sorter out, see "Your own AI key" above), `r2_backups_bucket` (another bucket name, or `""` to turn weekly backups off) and `d1_database_name` (if you didn't call it `rotreport`). If a value is missing or the wrong shape, the next commands stop and say which.

4. **Email, tables, deploy, secrets.** Each `secret put` asks you to type the value; nothing is written to a file.

   ```sh
   npx wrangler email sending enable rotreport.yourdomain.com   # adds DNS records on that address only
   npm run migrate                              # creates the tables
   npm run deploy
   npm run cf -- secret put ALLOWED_EMAILS      # your email (checked again on top of the sign-in page)
   npm run cf -- secret put EMAIL_TO            # where the weekly email goes
   ```

5. Install the extension: quick start, step 4.

## Updating

**The server.** From the repository root:

```sh
git pull
cd apps/server
npm ci
npm run migrate     # first: updates the tables
npm run deploy      # then the new code
```

Run `migrate` before `deploy`: new code expects the new tables.

**The extension.** It never updates itself. Its popup tells you when your server knows of a newer version.

1. Download the new zip and unzip it **over the same folder**.
2. Press **Reload** on the extension in `brave://extensions`.

Don't remove and re-add the extension: that deletes anything not yet uploaded, and the pairing.

**Coming from a version before 0.2.0?** This update deletes data, for good, when you run `npm run migrate`:

- the stored words of every post, every saved post with its note, and the stored titles of pages on X and Instagram are deleted. They are not sent to any sorter first.
- Everything else is kept: which posts you saw, whose they were, when and for how long; your visits, categories, rules and settings.
- Sorting then starts by itself, using Cloudflare's model in your account, unless you switch it off in Settings → Sorting.

If you want a copy of your saved posts, export from the "Your data" page **before** you update. Backups made before the update still hold the old text: after updating, press **Back up now** on Health, then delete the older files under `weekly/` in your backups bucket. [WHAT-IS-RECORDED.md](WHAT-IS-RECORDED.md#if-you-used-an-earlier-version) has the full list.

## Backups and restore

Once a week the server writes a compressed copy of the database to your backups bucket, at `weekly/rotreport-YYYY-MM-DD.sql.gz`, and keeps the newest 12. Cloudflare D1 can also undo changes from the last 30 days on its own (`wrangler d1 time-travel`).

**Forget and backups.** When you forget something, the server deletes every backup and then writes a fresh one, so no backup holds the forgotten data. Two things remain: the list of what you forgot (your devices need it, so they drop matching records), and D1's own 30-day history, which Cloudflare keeps and which can't be switched off.

To restore into a fresh database, from `apps/server`:

```sh
npx wrangler r2 object get rotreport-backups/weekly/rotreport-YYYY-MM-DD.sql.gz --remote --file backup.sql.gz
gunzip backup.sql.gz
npx wrangler d1 create rotreport-restored            # put its id and name in deployment.local.json
npm run migrate
npm run cf -- d1 execute rotreport-restored --remote --file backup.sql
```

Search rebuilds itself during the restore. Claude's connections are not in the backup, so connect Claude again afterwards.

## Costs

The server needs Cloudflare's Workers Paid plan (5 US dollars a month when this was written; check Cloudflare's pricing page). The free plan allows 10 ms of processor time per request, and sorting and the weekly numbers can need a few seconds. One person's use of the server, database, storage and email fits inside what that plan includes.

Sorting is billed by Cloudflare Workers AI, by the amount of text read. In a trial in December 2026 the default model (`clef-flash`) worked out at about 2 US dollars a month for 1,000 posts a day, before Cloudflare's free daily allowance; the larger `clef-2` was about six times that and sorted no better. Check Cloudflare's Workers AI pricing page for current prices. With your own key, sorting and the weekly summary are billed to that account instead. The monthly limit in Settings covers Cloudflare's sorter and Claude: when it is reached, sorting stops until the next month and posts are left unsorted. It does not count OpenAI, Gemini or a custom service.
