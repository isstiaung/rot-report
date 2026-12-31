# Security

Rot Report holds a record of someone's browsing. If you find a way for anyone but the owner to read, change or add to that record, please report it privately.

## Reporting

Use **Report a vulnerability** under this repository's Security tab (GitHub private vulnerability reporting). Please don't open a public issue for it.

This is one person's project. There is no bounty and no promised response time, but reports are read and fixed as fast as one person can.

## What counts

- Reading or changing a server's data without signing in as its owner.
- Getting the extension or collector to record a page it says it never records ([docs/WHAT-IS-RECORDED.md](docs/WHAT-IS-RECORDED.md)), or to send records anywhere but the paired server.
- Getting a device to accept a site definition that wasn't signed by a trusted key, or one that drops a private page.
- Script injection in the dashboard, the weekly email or the shareable label.

## How it is meant to hold

- The dashboard and its API sit behind Cloudflare Access, and the server checks the Access token again itself, so a missing Access application fails closed.
- A paired device holds a send-only token: it can add records and read settings, never read the record back. Tokens have daily limits and can be revoked in Devices.
- Claude clients connect through OAuth and are approved one at a time by the owner.
- Site definitions fetched from a server are signed (Ed25519). A device checks the signature against keys built into it, never takes an older version, and refuses an update that removes a private page.

## Known limits

These are accepted for now and written down so nobody has to rediscover them.

- **A page can fake a click.** The collector doesn't yet tell a real press on a site's like or reply button from one made by a script on that page, so X, Instagram or Hacker News themselves could make a post look liked. They can't read anything back.
- **A send-only token can still write.** Someone holding a device's token can add made-up records, within its daily limits. Made-up page titles can appear in the owner's dashboard (as text, never as markup), and made-up posts are sorted like real ones, which costs a little: the monthly limit in Settings stops it for Cloudflare's sorter and Claude, but not for OpenAI, Gemini or a custom service, whose prices the server doesn't know. Revoking the token stops it.
- **Post text is read by an AI model.** A post can contain words aimed at the model instead of at you. The sorter can only answer with a category and topics from fixed lists, so the worst a post can do is get itself sorted wrongly. With your own key for Claude, OpenAI, Gemini or a similar service, posts are sent 20 at a time, and such a post could also get the other 19 sorted wrongly. Cloudflare's built-in sorter reads one post at a time.
- **The exclusion lists are a best effort.** A sensitive site whose address doesn't look like one is recorded until the owner excludes it.

## Keys

Private signing keys never belong in this repository (`.gitignore` blocks `*.key`, `*.pem` and `*.p8`). If you ever see one here, report it as above.
