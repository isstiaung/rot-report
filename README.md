# Rot Report

Rot Report measures what you read and scroll, and never blocks any of it. Each week it gives you an honest picture of your information diet: how much time went where, how much of it you chose and how much a feed served you, how often you checked, what you actually finished, and who earned your time.

It runs on your own server. Nothing goes to the project's author or to any central service.

https://github.com/user-attachments/assets/dad530db-9b65-49dc-91b7-4c4ef47311ff

A 55-second video with no sound: one week in the report (time spent, chosen against served, day by day, a rabbit hole, "Was it worth it?", an experiment and a goal), then posts found by topic, the Sorting setting and the "Your data" page. The week, the accounts and the address in it are made up.

## What it does

- **Separates chosen from served.** A post from someone you follow, a search, a link you typed: chosen. The "For you" feed, suggestions, ads: served. The weekly report shows both, per site.
- **Counts what you saw, not just what you opened.** On X, Instagram and Hacker News it counts the posts that were actually on your screen, and for how long.
- **A weekly report and email**, with a nutrition-label summary, your goals, rabbit holes, and week-long experiments ("no feeds before noon") compared with the week before.
- **Sorts what you saw into categories and topics.** A small AI model in your own Cloudflare account reads each post once, as it arrives, and picks a category and a topic for it. The post's words are then thrown away: your server keeps the result, not the text. You can use your own key for Claude, OpenAI, Gemini or a similar service instead. Then the words go to that company, which may keep them under its own terms.
- **Optional written summary.** With your own AI key it also writes a few sentences about the week. You can connect Claude to your server and ask it about your own record.

It never blocks, hides, clicks or nags, and it adds nothing to the pages you visit. Quiet Feed, a separate project, does the hiding.

## What it records

Addresses, titles, time and scrolling for the pages you open. For posts shown to you in feeds on X, Instagram and Hacker News: which post, whose it was, how long it was on your screen, and the category and topic it was sorted into. Not the words of posts, not what you type, not your messages, not private windows (unless you switch the extension on there yourself), not banking or health sites. The full list, including the exceptions (searches on X and Instagram are kept), is in [docs/WHAT-IS-RECORDED.md](docs/WHAT-IS-RECORDED.md). Read it before you install.

## How it works with X and Instagram

Rot Report is an extension you load into your own browser. It reads the pages you open yourself, while you are looking at them, and sends what it counts to a server that you run. It opens no pages by itself, signs in nowhere and clicks nothing. From your server, a post goes on to one place only: the AI model that sorts it.

Rot Report is not made, endorsed or approved by X, Instagram or Meta, and using it is your own choice and at your own risk. It isn't in any extension store, and there is no hosted version: every person runs their own copy for themselves.

What it keeps includes other people's details: the names of the accounts whose posts you saw, and links to those posts. They're stored only on your own server. The account name also goes, with the post's text (or, for an Instagram post with no caption, its image description), to the AI model that sorts it: Cloudflare's by default, or the company whose key you add. **Forget** on the "Your data" page removes them, for one account, a site, a day or everything: see [docs/WHAT-IS-RECORDED.md](docs/WHAT-IS-RECORDED.md).

## Where it stands

This is one person's tool, used daily by its author and shared as it is.

- It works in Brave and other Chromium browsers on a computer. The extension is installed by hand from a zip; it isn't in the Chrome Web Store.
- On an Android phone it can run in a browser that loads extensions by hand (Brave Nightly with a setting switched on, for example). Nobody has confirmed that on a real phone yet; the steps are in [apps/extension/README.md](apps/extension/README.md). It can't run on an iPhone, and it never sees what you do in the X and Instagram apps.
- X and Instagram change their pages often. When they do, Rot Report stops seeing posts there until its rules are updated. Health in the dashboard warns you when that happens.
- Setting it up takes about 20 minutes and a Cloudflare account. One command does most of it.

## Running your own

You need a Cloudflare account on the Workers Paid plan (5 US dollars a month) with a domain on it, and Node 22.18 or newer.

```sh
git clone https://github.com/isstiaung/rot-report.git
cd rot-report/apps/server
npm ci
npx wrangler login
npm run setup
```

`npm run setup` asks for an address and your email, creates what the server needs in your own Cloudflare account, and puts it online. It stops once to walk you through the sign-in page that keeps your dashboard private. Then you load the extension from a zip and press "Pair this browser" on your dashboard.

[docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) has every step, what to check before you start, and what to do when something goes wrong.

## What's in here

- `apps/extension`: the browser extension. Records visits, feed posts and focus time, and sends them to your server.
- `packages/core`: the collector, the part that reads a page. The extension uses it.
- `sites/`: the rules for reading X, Instagram and Hacker News, as plain JSON with test pages.
- `apps/server`: a Cloudflare Worker with the dashboard, the weekly email, sorting, backups and the connection for Claude.
- [docs/PRD.md](docs/PRD.md): the original design document. Parts of it are out of date; its first lines say which. [spec/](spec/): the record format, the API, site definitions and signing.

Tests: `npm test -w @rot-report/core`, `cd apps/extension && npm test && npm run verify`, `cd apps/server && npm test && npm run e2e`. CI runs all of them except the checks against live sites.

## Contributing, security, licence

- [CONTRIBUTING.md](CONTRIBUTING.md): fixes to the site rules are the most useful thing. Never commit a capture of a signed-in page.
- [SECURITY.md](SECURITY.md): how to report a problem privately, and the known limits.
- Licence: [MIT](LICENSE). The dashboard's fonts (Archivo, Source Serif 4) keep their own licence, the SIL Open Font License, kept next to the font files.
