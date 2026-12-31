# Instagram (`instagram`)

instagram.com, desktop and mobile web layouts. Mobile is below 768 px, Instagram's own breakpoint.

> **Every selector here is unverified. Replace the fixtures with captures from the probe extension (spikes/2-nightly-probe).**
> Nobody has logged in to check them. The fixtures are **synthetic**: built by hand from memory of Instagram's DOM (`<article>` feed posts, `/p/<code>/` and `/reel/<code>/` links, svg icons with `aria-label`s, generated `x…` classes). User text is scrubbed. Instagram's own labels (`Sponsored`, `Suggested for you`, `Close Friends`, `likes`) are kept, because rules read them.

- **Last verified live:** never. Quiet Feed's Instagram filters share several of these assumptions; they were last checked live on 2026-10-25.
- **Items:**
  - feed and post `article`s;
  - grid tiles on Explore and profiles: a `div` whose direct child is a `/p/` or `/reel/` link with an image.
  - An element inside another item is not an item of its own.
- **Id:** the post shortcode from the first `/p/`, `/reel/` or `/tv/` link.
  - **Ads with no post link** (phone layout, 2026-12-20): `ad:<advertiser>`, from the first profile link (the same one `author` reads). Only when the item is an ad: the same "Ad"/"Sponsored" labels or ad-info link as the `ad` kind, or Quiet Feed's `data-ind-kind="ad"` on the item or a wrapper. An ordinary post that merely lacks a link is still not an item. Needs core 0.1.9 (`min_core`).
  - Two such ads from one advertiser in one visit merge into one item (and share one label across visits). Accepted: there is nothing else to tell them apart by.
  - The gate repeats the `ad` kind's label list: change both together.
- **Fields:**
  - author: the first profile link (`/<user>/`) in the post.
  - text: the caption: `h1[dir=auto]` on post pages, `span._aacu[dir=auto]` in the feed. `_aacu` is a generated class, the most fragile selector here.
    - **No caption (a profile grid, the Explore grid, a post with no words): the image's description** (its `alt`), since 2026.12.31-1. Instagram writes these itself ("May be an image of 2 people and a beach") unless the author wrote one. The "Photo by NAME on DATE." opening is cut off, with the "tagging @name, @name" list when there is one (usernames with dots included), and a description that is only that opening counts as no text. Profile pictures are skipped. The opening is recognised in English only: in another language the whole description is used. The extractor is marked `stand_in` (since 2026.12.31-2, core 0.1.17), so the server's layout-change warning still counts captions only: if `_aacu` stops matching, descriptions filling in do not hide it. Seen working on the real site on 2026-12-31 (profile grids and the grid under an open post were sorted); the sample page's descriptions are invented.
  - media_type: `video` | `carousel` | `image`.
- **Kinds (first match):**
  - `ad`: an exact "Ad" label (the phone layout's, seen 2026-12-19) or an exact "Sponsored" label in one of 12 languages, or an ad-info link. A post whose own text is exactly "Ad" would also count as an ad; accepted as rare.
  - **Phone ads with no post link** (was a known gap, handled in 2026.12.20-2): Quiet Feed's accessibility tree on 2026-12-20 showed two phone-layout video ads with the account link, an exact "Ad" text under it, a "Shop now"/"Subscribe" CTA row, like/comment/share buttons and a caption, but **no timestamp**; Quiet Feed's Save found no post address either. They are now items with an `ad:` id (above). Fixture: `mobile-home-ad-nolink.html`.
  - **Still unverified:** the real DOM of these ads (the release WebView has debugging off; the fixture is a reasoned synthetic): that the "Ad" text is its own element with exactly that text, that the first profile link is the advertiser's, and that no hidden `/p/` link exists. If an ad does carry a post link, the post-link id wins, which is fine.
  - `suggested_post`: an exact "Suggested for you" label.
  - `reel`: the item has a `/reel/` link.
  - else `post`. Posts after the "Suggested posts" heading can't be told apart from inside the post, so they count as `post`.
- **Surfaces:**
  - Chosen: `ig:home` (per D-5; served kinds on it stay served), `ig:search`, `ig:tag`, `ig:post`, `ig:profile`.
  - Served: `ig:explore`, `ig:reels`, `ig:stories`.
- **Private surfaces (PRD §6.6):**
  - `/direct/*`;
  - the DM sheet: any dialog or panel that lists DM threads (`/direct/t/…` links, `aria-label="Direct messaging"`);
  - Close Friends stories: `/stories/…` with a "Close Friends" badge.
- **Actions:** the Like, Save and Comment buttons (found by their svg `aria-label`); the Save button of an already-saved post (its icon is labelled "Remove") → unsave; any link → open. The saved state has not been seen on the live site: fixture `desktop-home-saved` is a guess.
- **Overlays:** a `role=dialog` that contains an article, a video or a responsive image (the post and story viewers).
- **Known gaps:**
  - Items in the `/reels/` viewer are not extracted. As far as we know the viewer has no per-reel link. The reel code is in the URL, which changes for every reel, so each reel is currently its own visit. This needs a real capture, and probably a hook.
  - Stories, comments on post pages and the "Suggestions for you" account carousel are not items. Quiet Feed's `suggestedAccounts` and `stories` filters hide those blocks, so hiding them only sets `blocker_active`.
  - Desktop post pages (`/p/<code>/` outside the feed) may not use `<article>`. Only the mobile post page is covered.
- **Fixtures:** capture with the probe extension's snap button, logged in, on each surface at desktop and phone width. Keep Instagram's labels unscrubbed (see `sites/x/README.md`).
