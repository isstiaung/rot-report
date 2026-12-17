# Rot Report

Measures what you read and watch, and never blocks it. You get a weekly "information diet": how much time you spend, how much of it you chose versus what a feed served you, how often you check feeds, how much you actually finish, and the range of sources. Everything runs on your own server.

- **Browser extension** (`apps/extension`): Brave or another Chromium browser. Records visits, feed items and focus time.
- **Collector** (`packages/core`): the capture logic. The extension uses it, and Quiet Feed embeds it as a single script.
- **Site definitions** (`sites/`): signed JSON describing how to read X, Instagram and Hacker News. They can be fixed without a rebuild.
- **Server** (`apps/server`): a Cloudflare Worker with the dashboard, weekly email, Claude labeling, an MCP endpoint for Claude, and weekly backups.

Start here:
- [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md): set it up on your own Cloudflare account.
- [docs/PRD.md](docs/PRD.md): what it does and why.
- [spec/](spec/): records, API, site definitions, signing.
- [docs/DECISIONS.md](docs/DECISIONS.md): decisions made along the way. [docs/BACKLOG.md](docs/BACKLOG.md): what's left.

Tests: `npm test -w @info-diet/core`, `cd apps/extension && npm test && npm run verify`, `cd apps/server && npm test && npm run e2e`. CI runs all of them except the checks against live sites.
