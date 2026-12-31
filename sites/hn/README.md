# Hacker News (`hn`)

news.ycombinator.com. A public site, so the fixtures are real logged-out captures (unscrubbed), except that nothing in them points at a real person: every username is replaced by an invented one (`sample_user_01`, `SampleReader02`, …), post and comment ids are invented (`90000001` onwards), comment text is scrubbed to `x`, and the user page's details are made up. Story titles and their links are the real ones.

- **Last verified live:** 2026-12-17. The fixtures (front, newest, an item thread, a user page, jobs) were captured with Playwright's Chromium at 1280×800 and 390×844. HN serves the same HTML to both and its CSS switches at 750 px, so `layouts` uses that breakpoint. The user page came from curl, because HN answers headless Chromium on `/user` with "Sorry.".
- **Items:** every `tr.athing`: stories (`link`), job ads (`job`, no vote arrow) and comments (`comment`, class `comtr`). The id is the row's `id`.
- **Fields:**
  - text: the story title or the comment text.
  - author: the comment's header link. For stories it is the `user?id=` link in the next subtext row, read in `hooks.ts`, because one extractor can't read both places.
  - media_type: `link` for external stories; `text` for Ask/Show text posts and comments.
- **Surfaces:**
  - Served (ranked or listed by the site): `hn:front`, `hn:newest`, `hn:ask`, `hn:show`, `hn:jobs`, `hn:best`, `hn:comments`.
  - Chosen: `hn:item`, `hn:user`, `hn:past` (`/front?day=`), `hn:from`.
- **keep_params:**
  - `id` and `p` on `/item`, `/user`, `/submitted`, `/threads`, `/favorites`.
  - `p` and `day` on list pages.
  - `site` and `p` on `/from`.
- **Private surfaces:** none, since HN has no messages. Core's default rules already exclude login, reset and similar pages.
- **Known gaps:**
  - "favorite" and the comments link sit in the subtext row, outside the story's `tr.athing`. Clicks on them are not recorded as `save`/`open` on the story. Upvotes, reply links and title links are recorded.
  - On a comment's own page "favorite" is inside the comment's row, so it is a save, and "un-favorite" (its address carries `un=t`) takes it back (`unsave`, 2026.12.23-1, needs core 0.1.10). Fixtures `desktop-comment` and `desktop-comment-favorited` are hand-built from memory of the logged-in page.
  - Logged-in markup (e.g. `a.hnuser`, vote state) was not captured. No selector depends on it.
- **Fixtures:** `desktop-*` and `mobile-*` under `fixtures/`. Each `.expected.json` lists every row in order. The comment form's `hmac` value is blanked.
