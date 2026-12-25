# Rot Report

Rot Report measures what you read and scroll, and never blocks any of it. Each week it gives you an honest picture of your information diet: how much time went where, how much of it you chose and how much a feed served you, how often you checked, what you actually finished, and who earned your time.

It runs on your own server. Nothing goes to the project's author or to any central service.

## What it does

- **Separates chosen from served.** A post from someone you follow, a search, a link you typed: chosen. The "For you" feed, suggestions, ads: served. The weekly report shows both, per site.
- **Counts what you saw, not just what you opened.** On X, Instagram and Hacker News it counts the posts that were actually on your screen, and for how long.
- **A weekly report and email**, with a nutrition-label summary, your goals, rabbit holes, and week-long experiments ("no feeds before noon") compared with the week before.
- **Bookmarks in one place.** Posts you save on X, Instagram and Hacker News are listed together, searchable, with notes and collections.
- **Optional help from Claude.** With your own API key it labels what you read by category and writes a short summary of the week. You can also connect Claude to your server and ask it about your own record.

It never blocks, hides or nags. [Quiet Feed](https://github.com/isstiaung/quiet-feed), a separate app, does the blocking; it embeds Rot Report's collector and can report to the same server.

## What it records

Addresses, titles, time and scrolling for the pages you open, and the posts shown to you in feeds. Not what you type, not your messages, not private windows (unless you switch the extension on there yourself), not banking or health sites. The full list, including the one deliberate exception (searches on X and Instagram are kept), is in [docs/WHAT-IS-RECORDED.md](docs/WHAT-IS-RECORDED.md). Read it before you install.

## Where it stands

This is one person's tool, used daily by its author and shared as it is.

- It works in Brave and other Chromium browsers on a computer. The extension is installed by hand from a zip; it isn't in the Chrome Web Store.
- X and Instagram change their pages often. When they do, Rot Report stops seeing posts there until its rules are updated. Some rules, mainly the ones that notice a post being un-bookmarked, are best guesses that haven't been confirmed on the real sites.
- Setting up the server takes about an hour and some comfort with Cloudflare.

## Running your own

You need a Cloudflare account on the Workers Paid plan with a domain on it. [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) is the walk-through.

## What's in here

- `apps/extension`: the browser extension. Records visits, feed posts and focus time, and sends them to your server.
- `packages/core`: the collector, the part that reads a page. The extension uses it and Quiet Feed embeds it.
- `sites/`: the rules for reading X, Instagram and Hacker News, as plain JSON with test pages.
- `apps/server`: a Cloudflare Worker with the dashboard, the weekly email, labelling, backups and the connection for Claude.
- [docs/PRD.md](docs/PRD.md): what it does and why. [spec/](spec/): the record format, the API, site definitions and signing.

Tests: `npm test -w @rot-report/core`, `cd apps/extension && npm test && npm run verify`, `cd apps/server && npm test && npm run e2e`. CI runs all of them except the checks against live sites.

## Contributing, security, licence

- [CONTRIBUTING.md](CONTRIBUTING.md): fixes to the site rules are the most useful thing. Never commit a capture of a signed-in page.
- [SECURITY.md](SECURITY.md): how to report a problem privately, and the known limits.
- Licence: [MIT](LICENSE). The dashboard's fonts (Archivo, Source Serif 4) keep their own licence, the SIL Open Font License, kept next to the font files.
