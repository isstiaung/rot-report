# Item kinds (shared with Quiet Feed)

One vocabulary for both projects. Adapters map each feed element to exactly one kind.

| Kind | Meaning | Default arrival in a chosen surface (D-5) |
|---|---|---|
| `post` | Original post by the account shown as author | chosen if the surface is chosen |
| `reply` | A reply shown in a feed or thread | chosen if the surface is chosen |
| `quote` | A post quoting another post | chosen if the surface is chosen |
| `repost` | Someone you follow reposted another account's post | **served** |
| `suggested_post` | Platform-inserted post from an account you don't follow ("Suggested for you", "Who to follow" posts) | **served** |
| `suggested_account` | Account recommendation module | **served** |
| `ad` | Promoted / sponsored item | **served** |
| `reel` | Short vertical video (Instagram Reels, X video-first cards in the video tab) | surface decides |
| `story` | Ephemeral story item | surface decides |
| `video` | Long-form or inline video item where the platform marks it as video | surface decides |
| `link` | A link submission (Hacker News story) | surface decides |
| `job` | A job posting (HN "jobs") | surface decides |
| `comment` | A comment under a post or story (HN comments, IG comments) | chosen (you opened the thread) |
| `other` | Recognised as an item but not classifiable | surface decides |

**Arrival rule:** an item's arrival is the surface's arrival (`chosen`/`served`), except kinds marked **served** above, which are always `served`. A link opened from an item inherits that item's arrival. A page carrying Quiet Feed's `data-ind-redirected-from` marker is `redirect_blocked`.

Quiet Feed uses the same kind names for its filter targets.
