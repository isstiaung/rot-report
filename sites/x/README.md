# X (`x`)

x.com and twitter.com, desktop and mobile web layouts (mobile below 700 px).

> **Every selector here is unverified. Replace the fixtures with captures from the probe extension (spikes/2-nightly-probe).**
> Nobody has logged in to check them. The fixtures are **synthetic**: built by hand from memory of X's DOM (`data-testid` hooks, `cellInnerDiv` virtualised timeline cells, `css-175oi2r` class names). User text is scrubbed (letters → x, digits → 0). X's own UI labels (`Ad`, `… reposted`, `Pinned`, `For you`, `Following`, `Follow`) are kept, because kind and surface rules read them. The probe's scrubber turns those labels into `xx` as well (see "Fixtures" below).

- **Last verified live:** 2026-12-18, desktop Home (For you) in X's 2026-12 layout: posts, reposts and quotes from a logged-in capture (kept in the gitignored `fixtures/local/`). Nothing else has been checked live.
- **Two layouts.** The old one uses `data-testid` hooks. The 2026-12 one has none: an item is `li > div[role="article"][data-href*="/status/"]`, its parts are elements whose ids end in `-author`, `-text`, `-time`, `-social` and `-attachments`, and its buttons carry `data-engagement-action`. Every rule below has a branch for each.
- **Items:** a timeline cell `div[data-testid="cellInnerDiv"]` that holds a post (`article[data-testid="tweet"]`) or an account card (`[data-testid="UserCell"]`). The item is the cell, not the article, because:
  - Quiet Feed marks the cell (`data-ind-hidden`, `data-ind-action`);
  - promoted posts are wrapped in `placementTracking` inside the cell.
- **Id:** the first `/status/<id>` link, or the handle for account cards. For most posts that link is the timestamp. Promoted posts have no timestamp, so it is the first media or analytics link.
- **Fields:**
  - author: the `User-Name` (or `UserCell`) profile link.
  - text: the first `tweetText`, which is the post's own text, not a quoted post's.
  - media_type: `video` | `image` | `link` (card) | `text`.
- **Kinds (first match):**
  - `ad`: `placementTracking` around the article, or an exact `Ad`/`Promoted` label (in the 2026-12 layout, any span in the post). **Unverified in the 2026-12 layout:** no capture has had an ad yet. The test page `desktop-home-2026-12-kinds.html` puts the label where the timestamp is, which is a guess.
  - `other`: account cards on follower lists.
  - `suggested_account`: account cards anywhere else, e.g. "Who to follow".
  - `repost`: social context "… reposted".
  - `suggested_post`: any other social context except `Pinned`, e.g. "… liked" (`socialContext`, or the `-social` line in the 2026-12 layout). **Unverified in the 2026-12 layout.**
  - `reply`: posts on a `/status/` page other than the focal post (the focal post is `article[tabindex="-1"]`).
  - `quote`: a `role=link` card with its own `User-Name`.
  - else `post`.
- **Surfaces:**
  - Chosen: `x:following` (Home with the Following tab selected, by label or as the 2nd tab), `x:list` (a pinned list tab, or `/i/lists/<id>`), `x:search`, `x:thread`, `x:bookmarks`, `x:profile`.
  - Served: `x:for_you`, `x:notifications`, `x:explore` (including `/i/trends`).
  - A tab switch on `/home` changes the surface without changing the URL, so the collector re-checks surfaces on DOM mutations.
- **Private surfaces (PRD §6.6):**
  - `/messages…` and `/i/chat…`;
  - `/settings…` (2026.12.25-1): the account pages, which show the handle, email address and phone number. `/i/flow…` and `/account/access…` (sign-in and account checks) are private too;
  - the DM drawer when it shows conversations (`DMDrawer` containing `DmScrollerContainer`, `conversation`, `dmComposerTextInput` or `DmActivityContainer`). The collapsed drawer on its own is not private.
- **Actions:** `like`; `bookmark` → save; the bookmark button of an already-bookmarked post → unsave; `reply`; any link → open. Retweet has no action in the vocabulary.
  - Already bookmarked is recognised by `data-testid="removeBookmark"` (older layout), `aria-pressed="true"` on the button, or a label containing "Bookmarked" or starting with "Remove" (2026.12.23-1 widened the labels). None of these has been seen on the live site yet: the fixtures `desktop-profile-bookmarked` and `desktop-home-2026-12-bookmarked` are guesses. In the 2026-12 layout the save rule matches the button in any state, so a saved state none of these catch would count as a new save.
- **Overlays:** `[role="dialog"][aria-modal="true"]` and the media viewer `swipe-to-dismiss`.
- **Known gaps (guesses to check first):**
  - whether `placementTracking` wraps only ads (Quiet Feed's CSS assumes so; it may also wrap video players);
  - the focal post's `tabindex`;
  - the DM drawer test ids (X moved chat to `/i/chat` in 2025);
  - the quoted-post container;
  - photo and video modal routes: `/status/<id>/photo/1` is a URL change, so it opens a new visit.
- **Fixtures:**
  1. Capture with the probe extension's snap button, logged in, on each surface, at desktop and phone width.
  2. Turn the text scrub off for X's own labels, or fix them by hand (`Ad`, `reposted`, `Pinned`, tab names).
  3. Run `npm test -w @rot-report/core -- sites/x`.
