# What Rot Report records

Rot Report is a tool for watching your own browsing, so it holds a detailed record of it. This page says what is in that record, what is never in it, and where it goes. Most of the rules run in your browser, before anything is sent. The rule about post text runs on your server, before anything is stored.

## What is recorded

**Every page you open** (outside the exclusions below):
- its address, its title, and for articles a short excerpt (up to 500 characters), the word count and the date it was published;
- what kind of page it is (an article, a feed, a video, a search, something else);
- when you opened it, how long it was open, how long you were actually on it, how far you scrolled, and whether you read it in full, partly or not at all;
- how you got there: you chose it (typed, searched, followed a link from someone you follow) or a feed served it to you.

Pages on X and Instagram are the exception: their titles and excerpts are dropped by your server when they arrive, because they often repeat a post's words. They are not stored and not sent to the sorter.

**Posts in feeds on X, Instagram and Hacker News:**
- the post's id, its author's handle, what kind of thing it is (a post, an ad, a suggestion), whether it has an image or video, and which feed it was in;
- how long it was on your screen, and what you did with it: opened, liked, replied, or scrolled past;
- the category and topics it was sorted into (see "Post text" below).

If you use Quiet Feed with the collector built in, a post it hid from you is still counted, with its id, author, kind and the name of the filter that hid it.

**Your attention over the day:** stretches when a page had your focus, stretches when a background tab was playing sound, and idle time.

Each record also carries a random id for the device, the time zone, and the version of the extension's page reader.

## Post text: read once, not kept

To say what a post is about, something has to read it. Rot Report does that once and keeps only the answer.

1. Your browser sends the post's text (up to 4,000 characters) to your server along with the rest of the record. On Instagram, a post shown without a caption (in a profile or Explore grid, for example) is read by its image description instead: the short line Instagram attaches to a picture, such as "May be an image of 2 people and a beach". A description can mention the people in the picture and repeat words written in it. When Instagram is not set to English, it can also carry the name of the account and of anyone tagged. Your server keeps a yes or no for each post saying whether its words were only an image description; the words themselves are not kept either way.
2. Your server hands the text to the sorter (see "Where it goes"), which picks a category and topics from the lists in your Settings.
3. Your server stores the category and topics. It doesn't write the text to its database or its backups.

If the sorter can't be reached, your server asks your browser to send the post again later. Your browser keeps a post's text for at most 24 hours while it waits. After that the text is dropped and the post stays unsorted. If the sorter isn't sure, the post stays unsorted too.

**"Was it worth it?" keeps no words either.** The weekly report asks about a few posts you spent time on. It names each one by the account that posted it, its category and when you saw it, with a link to open it. Nothing the post said is stored for this.

Posts can't be searched by their words. The Find page lists posts by site, account, category, topic and time, and links to the post on the site itself. Page titles from ordinary websites can still be searched.

## Addresses, and what is cut from them

An address is stored without the part after `?` or `#`. That removes sign-in codes, reset codes and tracking tags. Parts of the address that look like such a code are replaced with `:token`.

There is one deliberate exception: **on the search pages of X and Instagram, what you searched for is kept.** Rot Report keeps it on purpose, because what you went looking for is part of your information diet. On other sites, including search engines, a results page is stored without its title and without the part of the address after `?`. A results page is recognised by its address (`/search`, `?q=` and similar) or by a title that repeats something from the address. If you set a site to keep full text, its results pages keep their titles.

This has a limit. A site that puts your search words in the main part of the address, before any `?`, keeps them there: a maps search is one example. If that matters to you, exclude the site.

A few sites also keep the part of the address that says which page you are on, because without it every page there would look the same. On YouTube that is the video's id. On Hacker News it is the item or user a page is about, the page number, the day of a past front page and the site of a "from" list. On Instagram's home page it is the part that says which feed you are on. The per-site lists are `keep_params` in `sites/*/site.json`; YouTube's is in `packages/core/src/url.ts`.

## What is never recorded

- Anything you type into a page: no form fields, no messages, no passwords. (Search words can still end up in an address, as described above.)
- Cookies, sign-in codes, or anything else that could act as you.
- The words of posts, beyond the single reading described above.
- The moment you save or bookmark a post. If you open your own Bookmarks page on X or your Saved page on Instagram, though, it is counted like any other page, and the posts shown there are counted as seen in that feed.
- Images, video, or the full text of a page. Only the title and the excerpt described above.
- Private windows, unless you turn on "Allow in Private" for the extension yourself.
- Direct messages and chats on X and Instagram, Close Friends stories, and account, sign-in and security pages on both.
- Banking, health, insurance and payment sites; sign-in, password reset, emailed sign-in link, invite and unsubscribe pages; webmail and chat apps (Gmail, Outlook, Slack, WhatsApp, Discord); document editors (Google Docs, Notion, Office); password managers and company sign-in pages; pages on your own computer or home network.
- Any site you add to the exclusion list in Settings.

You can also set a site to keep titles only ("Title only"), or no text at all ("Nothing").

Two limits to know about:

- The built-in lists are a best effort. A bank or clinic whose address doesn't say so is not recognised: add it to your exclusions.
- Only X and Instagram get the "no titles" treatment. On other social sites (Threads, Bluesky, LinkedIn, Reddit, Mastodon and the like) a post's page often has the post's words as its title, and that title is stored like any other page title. Set such a site to "Nothing" if you don't want that.

## Where it goes

- **Your own server.** The extension sends records only to the server address you connected it to. There is no central service, and the project's author receives nothing.
- **The sorter.** By default this is Clef, a small AI model from Cloudflare, running in your own Cloudflare account. For each post it is sent the text, the site, the kind of post and the author's handle. For each page on an ordinary website it is sent the title, the excerpt, the site and the kind of page. Every request also carries your list of topics and, if you set one, your country. It answers with a choice from those lists. Sorting is on from the start; you can switch it off in Settings. Check Cloudflare's Workers AI terms for how it treats what it is sent.
- **Your own AI service, only if you choose one.** In Settings you can sort with Claude, OpenAI, Gemini or another service, using your own account with that company. The same things then go to that company, under its terms, twenty posts at a time. Besides a category and up to three topics, such a service also gives each post a tone (informative, opinion, humour and so on), which is stored. The weekly written summary needs such a service too. It is sent the week's numbers, your goals, your topic names and the names of your top five sites, never post text.
- **What the sorter is never sent:** sites you excluded, private pages, sites set to "Nothing", and posts on a site whose category you switched off for AI in Settings. That last switch goes by the site's category, not the post's: X counts as "social" whatever a post there is about. Text that has been sent can't be recalled.
- **Claude apps you connect.** If you connect Claude to your server, it can read your record when you ask it to. You approve each connection once and can remove it in Devices.
- **The weekly email** goes to the address you set, through your own Cloudflare account.
- **The shareable weekly label** holds totals only: no addresses, titles, authors or text.
- **Cloudflare's request log.** Your server keeps Cloudflare's standard log of requests switched on. Words you type into Find are part of the page address, so they can appear there.

## How long it is kept

On your server: until you delete it. Nothing is removed automatically.

In your browser: a record that hasn't been uploaded waits for up to 30 days (50,000 records at most), with its text for only the first 24 hours. A small summary for the extension's own popup is kept for 15 days.

**Forget** works on one visit, a site, an account, a day, or everything. It removes the records, their categories and their search entries, tells your devices to drop matching records they haven't sent yet, and replaces the weekly backups with a fresh one so no backup still holds what you forgot. Forgetting an account removes its posts, not your visits to its pages. "Everything" leaves your settings in place.

Two things remain after any deletion: a note of what you forgot (your devices need it), and Cloudflare's own 30-day history of the database, which can't be switched off. For those 30 days that history still holds whatever you deleted.

## If you used an earlier version

Versions before 0.2.0 stored post text, and listed posts you had saved. Updating your server to 0.2.0 deletes all of that for good, in the one step that updates the database (`npm run migrate`):

- the stored words of every post, and the search index over them;
- every saved post, with its collection and note;
- the stored titles and excerpts of pages on X and Instagram;
- the records of the nightly batches that used to send text to Claude.

Old post text is not sent to any sorter on the way out: it is deleted unread. Posts that already had a category keep it; older posts that had none stay unsorted.

What is kept: every post's record (which post, whose, when, how long), your visits, your categories and rules, your answers and your settings.

If you want a copy of your saved posts, export your data from the "Your data" page **before** you update. Afterwards, two copies of the old text can still exist outside the database: your weekly backups made before the update (delete them from the R2 bucket, or press "Back up now" on Health and remove the older files), and Cloudflare's own 30-day history of the database, which can't be switched off and expires on its own.

## Checking this yourself

On the server: `apps/server/src/ingest.ts` (what is written), `apps/server/src/ai.ts` (`describeItem` and `describePage`: what the sorter is sent) and `apps/server/src/sort.ts` (the questions it is asked). In the browser: `packages/core/src/url.ts` (addresses and exclusions), `packages/core/src/collector.ts` (what is read from a page) and `sites/*/site.json` (per-site rules, including `private_surfaces` and `keep_params`). Private pages are tested twice: by saved test pages under `sites/*/fixtures/` that must produce no records at all, and by address in `packages/core/test/`.
