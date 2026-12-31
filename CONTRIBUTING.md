# Contributing

Rot Report is one person's project, built for their own use first. Issues and pull requests are welcome, with no promise about when they'll be looked at.

## The most useful thing to fix

X and Instagram change their pages often, and when they do, Rot Report stops seeing posts there. The rules for reading each site are plain JSON in `sites/<site>/site.json`, with test pages next to them. [sites/CONTRIBUTING.md](sites/CONTRIBUTING.md) walks through changing a rule or adding a site.

## One hard rule: no real captures of signed-in pages

A saved copy of your X or Instagram feed is other people's posts and your own account, and scrubbing the text doesn't remove the handles and ids in its links. **Never commit one, and never attach one to an issue or pull request.** Test pages for signed-in sites are built by hand with made-up accounts; keep real captures in `sites/<site>/fixtures/local/`, which git ignores. Pages anyone can see signed out (Hacker News) may be captured as they are.

A pull request that contains a real signed-in capture will be closed and its branch deleted.

## Before you open a pull request

```sh
npm ci && npm test -w @rot-report/core && npm run check -w @rot-report/core
cd apps/extension && npm ci && npm test
cd ../server && npm ci && npm run check && npm test
```

CI runs these, and also builds the extension and runs `npm run e2e` in `apps/server` (a local server, no AI service, no Cloudflare login). Changes to what is recorded must also update [docs/WHAT-IS-RECORDED.md](docs/WHAT-IS-RECORDED.md), and a new private page needs a test page proving nothing is recorded there.

## Security problems

Not here: see [SECURITY.md](SECURITY.md).
