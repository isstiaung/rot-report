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
- **Fields:**
  - author: the first profile link (`/<user>/`) in the post.
  - text: the caption: `h1[dir=auto]` on post pages, `span._aacu[dir=auto]` in the feed. `_aacu` is a generated class, the most fragile selector here.
  - media_type: `video` | `carousel` | `image`.
- **Kinds (first match):**
  - `ad`: an exact "Ad" label (the phone layout's, seen 2026-12-19) or an exact "Sponsored" label in one of 12 languages, or an ad-info link. A post whose own text is exactly "Ad" would also count as an ad; accepted as rare.
  - **Known gap:** Quiet Feed saw a phone-layout video ad with no `/p/` or `/reel/` link. Without one there is no id, so such an ad isn't an item at all: neither counted as an ad nor as blocked. Needs a phone capture of an ad to fix.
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
- **Actions:** the Like, Save and Comment buttons (found by their svg `aria-label`); any link → open.
- **Overlays:** a `role=dialog` that contains an article, a video or a responsive image (the post and story viewers).
- **Known gaps:**
  - Items in the `/reels/` viewer are not extracted. As far as we know the viewer has no per-reel link. The reel code is in the URL, which changes for every reel, so each reel is currently its own visit. This needs a real capture, and probably a hook.
  - Stories, comments on post pages and the "Suggestions for you" account carousel are not items. Quiet Feed's `suggestedAccounts` and `stories` filters hide those blocks, so hiding them only sets `blocker_active`.
  - Desktop post pages (`/p/<code>/` outside the feed) may not use `<article>`. Only the mobile post page is covered.
- **Fixtures:** capture with the probe extension's snap button, logged in, on each surface at desktop and phone width. Keep Instagram's labels unscrubbed (see `sites/x/README.md`).
