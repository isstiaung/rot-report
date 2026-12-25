# What Rot Report records

Rot Report is a tool for watching your own browsing, so it holds a detailed record of it. This page says exactly what is in that record, what is never in it, and where it goes. The rules run on your device, before anything is stored or sent.

## What is recorded

**Every page you open** (outside the exclusions below):
- its address, title, and for articles a short excerpt (up to 500 characters);
- when you opened it, how long it was open, how long you were actually on it, how far you scrolled, and whether you read it in full, partly or not at all;
- how you got there: you chose it (typed, searched, followed a link from someone you follow) or a feed served it to you.

**Posts in feeds on X, Instagram and Hacker News:**
- the post's id, its author's handle, what kind of thing it is (a post, an ad, a suggestion), its text (up to 4,000 characters) and whether it has an image or video;
- how long it was on your screen, and what you did with it: opened, liked, replied, saved, or scrolled past;
- posts you save with the site's own bookmark button, so the Bookmarks page can list them.

**Your attention over the day:** stretches when a page had your focus, stretches when a background tab was playing sound, and idle time.

Each record also carries a random id for the device, the time zone, and the collector's version.

## Addresses, and what is cut from them

An address is stored without its query string and fragment (everything after `?` or `#`). That removes sign-in codes, reset tokens and tracking tags. Path parts that look like tokens are replaced with `:token`.

There is one deliberate exception: **on the search pages of X and Instagram, what you searched for is kept.** Rot Report keeps it on purpose, because what you went looking for is part of your information diet. Searches on other sites, including search engines, are not kept: a results page is stored without its title, and its address without the search. A results page is recognised by its address (`/search`, `?q=` and the other usual names) or by a title that repeats something from the address. If you set a site to keep full text, its results pages keep their titles.

A few sites also keep the part of the address that says which page you are on, because without it every page there would look the same. On Hacker News that is the item or user a page is about, the page number, the day of a past front page and the site of a "from" list. On Instagram's home page it is the part that says which feed you are on. The full list for each site is `keep_params` in `sites/*/site.json`.

## What is never recorded

- Anything you type, other than the X and Instagram searches above. No form fields, no messages, no passwords.
- Cookies, sign-in tokens, or anything else that could act as you.
- Images, video, or the full text of a page. Only the title, the excerpt and feed post text described above.
- Private windows, unless you turn on "Allow in Private" for the extension yourself.
- Direct messages and chats on X and Instagram, Close Friends stories, and account, sign-in and security pages on both.
- Banking, health, insurance and payment sites; sign-in, password reset, magic link, invite and unsubscribe pages; webmail and chat apps (Gmail, Outlook, Slack, WhatsApp, Discord); document editors (Google Docs, Notion, Office); password managers and single sign-on pages; `localhost` and private network addresses.
- Any site you add to the exclusion list in Settings.

You can also set a site to keep titles only, or no text at all.

The built-in lists are a best effort. A bank or clinic whose address doesn't say so is not recognised: add it to your exclusions.

## Where it goes

- **Your own server, and nowhere else by default.** The extension sends records only to the server address you paired it with. There is no central service and the project's author receives nothing.
- **The Claude API, only if you add your own API key.** The server then sends titles, excerpts and post text that still need a category to Claude once a night, and once a week the week's numbers, your goals and the names of your top sources (no post text) for the written summary. Excluded sites, private pages and anything set to "no text" are never sent. Text that has been sent can't be recalled.
- **Claude apps you connect.** If you connect Claude to your server, it can read your record when you ask it to. You approve each connection once and can remove it in Devices.
- **The weekly email** goes to the address you set, through your own Cloudflare account.
- **The shareable weekly label** holds totals only: no addresses, titles, authors or text.

## How long it is kept

Until you delete it. Nothing is pruned automatically.

**Forget** works on one page, a site, an account, a day, or everything. It removes the records, their labels and their search entries, tells your devices to drop matching records they haven't sent yet, and replaces the weekly backups with a fresh one so no backup still holds what you forgot. Two things remain: a note of what you forgot (your devices need it), and Cloudflare's own 30-day database history, which can't be switched off.

## Checking this yourself

The rules live in `packages/core/src/url.ts` (addresses and exclusions), `packages/core/src/collector.ts` (what is read from a page) and `sites/*/site.json` (per-site rules, including `private_surfaces` and `keep_params`). Every private page has a test page under `sites/*/fixtures/` that must produce no records at all.
