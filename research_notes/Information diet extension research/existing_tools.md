# Existing tools that track, measure or summarize information/media consumption (as of Dec 2026)

Scope note: notes cover products/projects and their technical approaches only. Conceptual history of "information diet" and health research are out of scope. Research budget was limited (~30 tool calls), so several tools have thin or no primary-source coverage; these are flagged in Gaps. Items marked "(unverified, background knowledge)" are not sourced and should not be stated as fact in the report without checking.

## Time trackers (RescueTime, ActivityWatch, Timing, WakaTime, Webtime Tracker, Screen Time, Digital Wellbeing): what they classify and how

### Takeaway
Time trackers measure *where attention went* (app/domain + duration), almost never *what was read*. Classification is a domain/app-to-category lookup (vendor database plus user overrides or user-written rules), sometimes collapsed into a single 0–100 "productivity" score; "active" time is inferred from focus plus an input-idle timeout (ActivityWatch 3 min; WakaTime 15 min joining window). None classifies page content or topic, which is the gap an information-diet extension would fill.

### Cited Findings
**RescueTime (cloud, commercial)**
- Every app and site is assigned a category and a productivity level; current help-center level names are Focus Work, Other Work, Neutral, Personal, Distracting. These levels power the "Productivity Pulse" score and reports — [RescueTime help: Understanding your data](https://help.rescuetime.com/article/461-understanding-your-data); [Managing activities](https://help.rescuetime.com/article/456-managing-your-activities-categories-and-productivity-levels)
- Older/third-party descriptions use five levels: very productive, productive, neutral, distracting, very distracting — [RescueTime blog](https://blog.rescuetime.com/breaking-down-the-rescuetime-productivity-score/). Sources disagree on which label set applies to all accounts today.
- Productivity Pulse = time-weighted average of the productivity rankings of activities (0–100); all-day neutral = 50, all-day very productive = 100 — [How is Productivity Pulse calculated](https://help.rescuetime.com/article/73-how-is-my-productivity-pulse-calculated); [RescueTime blog](https://blog.rescuetime.com/breaking-down-the-rescuetime-productivity-score/)
- Categories are assigned by RescueTime; a site/app defaults to its most popular category (crowd-sourced across users). Users can re-categorize individual activities and change a category's default level; categories cannot be renamed or removed — [What are categories and how are they assigned](https://help.rescuetime.com/article/65-what-are-categories-and-how-are-they-assigned)
- Delivers a weekly email report — [RescueTime weekly email](https://www.rescuetime.com/weekly-email)
- Complaints: privacy worries because all data is sent to RescueTime's servers (G2 reviewers); free-trial auto-charges without warning (Trustpilot, 2.9/5 from 12 reviews vs G2 4.2/5 from ~94); Firefox add-on requires cookies/login and users report needing to disable uBlock Origin/tracking protection, login failures and slowdowns — [G2 reviews](https://www.g2.com/products/rescuetime/reviews_and_filters); [Trustpilot](https://fr.trustpilot.com/review/www.rescuetime.com); [Firefox add-on reviews](https://addons.mozilla.org/en-US/firefox/addon/rescuetime-for-firefox/reviews/?score=1)

**ActivityWatch (open source, local-first)**
- Architecture: separate "watchers" (window, AFK, web) send heartbeats to a local server; all data stored in a local SQLite database; nothing sent to any cloud service; watchers queue heartbeats if the server is down — [ActivityWatch FAQ](https://docs.activitywatch.net/en/latest/faq.html)
- AFK detection: default AFK timeout 3 minutes (configurable); on Windows/macOS uses OS "time since last input"; on Linux monitors mouse/keyboard but "We do not store what that activity was, just that it happened." With the browser watcher, user is not considered AFK when the active tab is playing audio — [ActivityWatch FAQ](https://docs.activitywatch.net/en/latest/faq.html)
- aw-watcher-web is a cross-browser WebExtension (Chrome, Firefox, Edge) that records active-tab URL and title and sends to the local server; requires the desktop app installed — [aw-watcher-web GitHub](https://github.com/ActivityWatch/aw-watcher-web); [Firefox add-on](https://addons.mozilla.org/firefox/addon/aw-watcher-web/)
- Self-acknowledged limitations: stats "can only be seen as an estimate"; window watcher may report a window you aren't looking at; AFK misses engagement without input (e.g. reading, watching); Wayland often reports "unknown" window; macOS needs Accessibility permission for window titles — [ActivityWatch FAQ](https://docs.activitywatch.net/en/latest/faq.html)

**Timing (macOS, commercial)**
- Automatically records app, document and website usage without timers; detects idle time and prompts on return to log what you were doing; rules auto-categorize activities into projects (drag an activity onto a project to create a rule; ⌥-drag) — [Timing automatic time tracking](https://timingapp.com/automatic-time-tracking); [Timing features](https://timingapp.com/features)

**WakaTime (developer-focused, cloud; open-source self-hosted clone Wakapi)**
- Plugins send "heartbeats"; heartbeats within a timeout window of each other are merged into one duration, otherwise split. A larger timeout = coarser tracking and more reported time; WakaTime suggests ~30 min for freelancers — [WakaTime FAQ](https://wakatime.com/faq); [WakaTime blog: When is time tracking too accurate](https://wakatime.com/blog/37-when-is-time-tracking-too-accurate)
- Default timeout reported as 15 minutes by a third-party connector doc (not confirmed on WakaTime's own page in my fetch) — [withone.ai WakaTime docs](https://www.withone.ai/knowledge/waka-time/conn_mod_def%3A%3AGLMLqRSIbrA%3A%3AyyN8YMn8Q1awct6yiT18fg/md)
- Self-hosted alternative Wakapi implements the same heartbeat API — [Wakapi README](https://raw.githubusercontent.com/muety/wakapi/master/README.md)

**Webtime Tracker and similar Chrome "screen time" extensions**
- Webtime Tracker: per-site/domain time stats with a configurable idle-time interval; no evidence of categories — [Chrome Web Store](https://chrome.google.com/webstore/detail/webtime-tracker/ppaojnbmmaigjmlpjaldnkgnklhicppk?hl=en-US)
- Many clones (ScreenTime, WebTempo, Time Limit, Web Activity Time Tracker) offer per-site time + daily limits — [WebTempo](https://chromewebstore.google.com/detail/webtempo-screen-time-for/jinkjjjomgjnaliplfklgdgknfefccnj); [Web Activity Time Tracker](https://chrome.google.com/webstore/detail/web-activity-time-tracker/hhfnghjdeddcfegfekjeihfmbjenlomm?hl=en)
- ScrollSense (Chrome) separates active time from time a site merely sat open in the background — [ScrollSense](https://chromewebstore.google.com/detail/hlemjdmlmgpciijiblhoebdhciamjhbc)

**Apple Screen Time / Google Digital Wellbeing (OS-level)**
- Android Digital Wellbeing shows websites visited in Chrome and time per site per day, and can set per-website daily limits — [Google Android help](https://support.google.com/android/answer/9346420); [9to5Google (2019)](https://9to5google.com/2019/05/20/digital-wellbeing-for-websites/)
- Apple Screen Time tracks/limits Safari websites but (per community reports) not Chrome — [Apple Community thread](https://discussions.apple.com/thread/251831372); [MetaFilter Q&A](https://ask.metafilter.com/372496/Does-Screen-Time-web-page-limits-work-on-a-Mac-with-Chrome-or-Edge). Not confirmed by official Apple docs.
- ActivityWatch can optionally import macOS Screen Time data (requires Full Disk Access) — [ActivityWatch FAQ](https://docs.activitywatch.net/en/latest/faq.html)

### Inferences
- The universal measurement primitive is (domain/app, start, duration) gated by focus + idle timeout. Timeout choice materially changes totals (WakaTime's own blog admits this), so an info-diet tool should document its timeout and ideally count "engaged" time separately from "open" time.
- Classification is domain-level and productivity-oriented (work vs distraction). No surveyed time tracker labels by topic, source type, political lean, or depth (skim vs read) — a clear gap.
- Input-based idle detection systematically undercounts reading (long dwell, no input) — ActivityWatch's FAQ concedes this; scroll events or visibility-based heuristics are needed for reading.
- ActivityWatch is the strongest local-first precedent (local SQLite, open source, extensible watchers) and could even be a data source/sink for an info-diet extension.

### Gaps
- Apple Screen Time and Digital Wellbeing official docs on desktop Chrome coverage were not found; current (2026) behavior unverified.
- RescueTime current pricing and any 2024–2026 changes not found.
- ActivityWatch has a regex-based category system in its web UI (unverified, background knowledge — not confirmed on the FAQ page fetched).
- Webtime Tracker's idle algorithm and maintenance status not verified.

## Reading and "read later" apps (Readwise/Reader, Pocket, Omnivore, Matter, Instapaper): stats and "diet" reporting

### Takeaway
The read-later category has consolidated sharply: Pocket shut down July 8, 2025 and Omnivore November 15, 2024. Readwise is the survivor with the richest stats, but these focus on books and highlights, not a cross-web "diet". No read-later app found reports a topic/source-balance diet; they only see what users explicitly save.

### Cited Findings
- **Pocket**: Mozilla announced the shutdown on May 22, 2025 (new downloads/subscriptions stopped that day); web and mobile apps stopped working July 8, 2025; Pocket integration removed from Firefox 140 (and ESR 115/128); Premium refunds completed July 8, 2025 — [Mozilla support: Pocket has shut down](https://support.mozilla.org/en-US/kb/future-of-pocket); [9to5Mac](https://9to5mac.com/2025/05/22/mozilla-announces-shutdown-of-pocket/); [Mozilla blog](https://blog.mozilla.org/en/mozilla/building-whats-next/)
- Pocket data export/deletion deadline: earlier coverage said October 8, 2025; Mozilla's later support page says data permanently deleted after November 12, 2025 — [Engadget](https://engadget.com/apps/mozilla-is-shutting-down-its-read-it-later-app-pocket-183247576.html?src=rss); contradicted/updated by [Mozilla support](https://support.mozilla.org/en-US/kb/future-of-pocket)
- **Omnivore** (open source read-later): team hired by ElevenLabs (Oct 29, 2024), to work on the ElevenReader app; service shut down November 15, 2024; user data deleted. Source code remains on GitHub — [TechCrunch](https://techcrunch.com/2024/10/29/elevenlabs-has-hired-the-team-behind-omnivore-a-reader-app/); [heise](https://heise.de/-9998733); [wallabag migration post](https://wallabag.org/news/20241031-migrate-from-omnivore/). Export deadline dates conflict across sources (Nov 11, Nov 15, end of Nov) — [Seth Larson](https://buttondown.com/sethmlarson/archive/omnivore-is-shutting-down-soon-migrate-data-and); [AlternativeTo](https://alternativeto.net/news/2024/10/elevenlabs-acquires-omnivore-to-boost-elevenreader-app-for-enhanced-reading-experience)
- **Readwise**: has a stats page tracking reading and reviewing activity (e.g. Daily Review completion) — [Readwise changelog: stats](https://readwise.io/changelog/stats)
- Readwise exposes an MCP server letting AI assistants pull reading stats and log reading sessions — [Readwise changelog](https://docs.readwise.io/changelog); [readwise.io/mcp](https://readwise.io/mcp)
- Readwise launched a separate books app (Nov 2026) positioned against Kindle/Goodreads with stats including words read, pace, depth, immersion and sessions — [TechCrunch, Nov 2, 2026](https://techcrunch.com/2026/11/02/readwise-takes-on-amazons-kindle-and-goodreads-with-its-new-app-for-book-lovers/)
- Third-party add-ons fill stats gaps: Obsidian "Readwise reading tracker" plugin; "Reading Stats for Nerds" Chrome extension — [Obsidian plugin](https://community.obsidian.md/plugins/readwise-reading-tracker); [Chrome Web Store](https://chromewebstore.google.com/detail/reading-stats-for-nerds/akeejgahdhbjfdkpbdcacagjlnbfeecg)
- Open-source alternative wallabag positioned itself as the migration destination for Omnivore users — [wallabag](https://wallabag.org/news/20241031-migrate-from-omnivore/)

### Inferences
- Read-later services are fragile (two major shutdowns in 8 months, one with total data deletion). This is a strong argument for a local-first info-diet tool with easy export.
- Read-later apps measure an explicitly curated subset (saved items), not the actual diet of passive/incidental reading (feeds, search results, social). An extension observing all reading is complementary, and could optionally ingest Readwise via its API/MCP.
- Readwise's book stats vocabulary ("depth", "immersion", "pace", "sessions") is a useful precedent for reading-quality metrics.

### Gaps
- Could not find primary sources on Matter or Instapaper reading statistics (whether they show time read, articles finished, or any summary). Instapaper's ownership/status in 2026 not verified.
- Whether Readwise Reader (vs Readwise books) shows per-document time spent or a weekly reading report was not confirmed.

## News-diet and media-bias tools (AllSides, Ground News, NewsGuard, Ad Fontes, Balancer, Media Cloud): how they compute a diet or bias summary

### Takeaway
All consumer bias tools work by **source-level lookup**: map the domain/outlet to a pre-assigned rating (lean, reliability, factuality, ownership), then aggregate over what the user read. Ground News's "My News Bias" is the closest commercial analog to a personal news-diet report, but it only sees reading inside Ground News's own app. Balancer (2012, UW) is the canonical research precedent: a browser extension that computed a weekly/all-time political-lean balance of the user's reading from a domain list.

### Cited Findings
**Ground News**
- "My News Bias" shows a reader's own reading behaviour: bias distribution of what they've read, Blindspot story suggestions, ownership data and factuality of sources read; "the more you read, the more insights" — [Ground News FAQ](https://ground.news/frequently-asked-questions); [About bias ratings](https://about.ground.news/about-bias-ratings)
- Ground News does not rate bias itself; source ratings are averaged from AllSides, Ad Fontes Media and Media Bias/Fact Check (some sources have only 1–2 component ratings) — [Ground News: Our approach to media bias](https://ground.news/media-bias); [About bias ratings](https://about.ground.news/about-bias-ratings)
- CJR reported Ground News used AllSides' ratings without formal permission or compensation; MBFC said it had no agreement with Ground News — [Columbia Journalism Review](https://www.cjr.org/analysis/the-business-of-balance-ground.news.php)
- Full My News Bias access is a paid-tier feature (tier details inconsistent across pages) — [Ground News subscribe](https://ground.news/subscribe?va=NDA%3D)
- "Ground News Bias Checker" browser extension (Chrome ~30k users, ~4.0–4.3 stars; Firefox 3.1 stars from 34) shows bias labels on news sites; complaints: renders on non-news sites, broad permissions ("Access Browser Tabs should be sufficient"), no per-site disable (later added on Firefox) — [Chrome Web Store](https://chrome.google.com/webstore/detail/ground-news-bias-checker/agleiimpggapjekcdhdjbmegjbbkleie); [Firefox reviews](https://addons.mozilla.org/en-GB/firefox/addon/ground-news-bias-checker/reviews); [Ground News extension page](https://ground.news/extension)

**AllSides / Ad Fontes Media**
- AllSides rates only political lean (left/center/right), not accuracy, using methods including blind bias surveys of readers — [Harvard Library guide: AllSides](https://guides.library.harvard.edu/newsleans/allsides)
- Ad Fontes rates on two axes (political bias and reliability) via multi-analyst content analysis with politically balanced analyst panels and a defined taxonomy — [Ad Fontes methodology white paper](https://adfontesmedia.com/methodology-white-paper/); [Harvard Library guide: Ad Fontes](https://guides.library.harvard.edu/newsleans/thechart)
- No browser extension from either AllSides or Ad Fontes was found in searches (Ad Fontes offers an interactive chart and mobile app badges) — [Ad Fontes interactive chart](https://adfontesmedia.com/interactive-media-bias-chart/0)

**NewsGuard**
- Rates sites on nine apolitical journalistic criteria for credibility and transparency, yielding a 0–100 trust score; each rating has a "Nutrition Label" (grid of the nine criteria + written explanation of who is behind the site and why it got its rating) — [NewsGuard rating criteria](https://www.newsguardtech.com/ratings/rating-process-criteria/); [NewsGuard FAQ](https://www.newsguardtech.com/newsguard-faq/)
- Browser extension shows rating icons next to links; became paid (~$1.95–$4.99/mo historically) in 2020, free on Microsoft Edge and for libraries/schools; Chrome reviewers complain of the paywall. Current pricing not confirmed — [Wikipedia: NewsGuard](https://en.wikipedia.org/wiki/NewsGuard); [Chrome Web Store](https://chrome.google.com/webstore/detail/newsguard/hcgajcpgaalgpeholhdooeddllhedegi?hl=en)

**Balancer (research prototype, 2012)**
- Free Chrome extension by Sean Munson (University of Washington, 2012); analyzed a person's reading for a month, computed the political bias of that behaviour, displayed it, suggested sites from the other side, and continued monitoring; classified the lean of 10,000+ news sites and political blogs on a liberal–conservative spectrum — [UW News, Sept 27 2012](https://washington.edu/news/2012/09/27/browser-plugin-helps-people-balance-their-political-news-reading-habits)
- Acknowledged limit: only sees reading in that browser; misses mobile browsers, apps and paper — [UW News](https://washington.edu/news/2012/09/27/browser-plugin-helps-people-balance-their-political-news-reading-habits)
- A field-deployment paper (AAAI/ICWSM) reports a browser extension giving feedback on the political lean of users' *weekly* and *all-time* reading — [AAAI paper PDF](https://cdn.aaai.org/ojs/14429/14429-28-17947-1-2-20201228.pdf) (author list not confirmed in my search; widely attributed to Munson, Lee & Resnick 2013 — unverified)

**Media Cloud**
- Open-source, open-data news archive and analysis platform (origin Harvard Berkman Klein 2007; MIT Civic Media; now also Northeastern); re-engineered "Media Cloud 2.0" completed re-ingestion Sept 2025; ~2 billion stories indexed and ~6,000 active users of its analysis tool (Nov 2025); 167 academic papers have used it — [ICWSM: Media Cloud 2.0](https://ojs.aaai.org/index.php/ICWSM/article/view/42778); [Media Cloud blog](https://www.mediacloud.org/blog/analysis-academic-publications-using-media-cloud); [MIT Media Lab](https://www.media.mit.edu/projects/media-cloud/overview)
- Source counts differ: 25,000+ (homepage) vs 60,000+ (Northeastern) — [mediacloud.org](https://mediacloud.org/); [Northeastern](https://dataculture.northeastern.edu/projects/media-cloud.html)
- Media Cloud measures the news ecosystem (what outlets publish), not individual consumption.

### Inferences
- Computing a news-diet summary = join visited news URLs against a domain-rating table and aggregate (time- or visit-weighted). Ground News's averaging of three raters shows a defensible way to combine sources, but rating licensing is a real issue (CJR reporting); a personal extension should prefer openly licensed ratings or user-assigned labels.
- Source-level ratings ignore article-level variation (opinion vs news, topic). LLM or classifier-based article-level labeling would be a differentiator but less transparent.
- Media Cloud could be a source of outlet metadata/collections (e.g., country/collection lists) rather than a consumption tracker.
- Balancer's design (passive monitoring → weekly/all-time lean feedback → nudges) is almost exactly the proposed product, restricted to politics; it is a key prior to cite.

### Gaps
- No primary sources found on generic "Bias Detector"-style extensions (e.g., Media Bias/Fact Check extension, "Bias Detector") — their methods and user numbers are unverified.
- Exact weighting in Ground News My News Bias (by visits vs time; story-level vs source-level) not documented in sources found.
- NewsGuard's 2026 consumer extension pricing/status not confirmed.

## Research tools that log browsing (Web Historian, Mozilla Rally, similar)

### Takeaway
Academic web-tracking tools (Web Historian, Mozilla Rally) established the browser-extension method for collecting real-world browsing data with consent and showing participants their own visualizations. Rally appears defunct (its domain now 301-redirects to mozilla.org), and Web Historian survives as a Chrome "Education Edition".

### Cited Findings
- **Web Historian** (Ericka Menchen-Trevino, American University): open-source extension letting researchers collect participants' browsing history; presented at iConference 2016; chosen over proxy logging (e.g., Roxy) because HTTPS on major sites breaks proxy-based logging — [Web Historian about](https://webhistorian.github.io/about.html); [iConference paper PDF](https://ideals.illinois.edu/items/91600/bitstreams/238290/data.pdf)
- Participant-facing visualizations: 30 days of websites visited as circles sized by visit count, and a network view of transitions between domains — [iConference paper](https://ideals.illinois.edu/items/91600/bitstreams/238290/data.pdf); [webhistorian.github.io](https://webhistorian.github.io)
- Available as "Web Historian – Education Edition" on the Chrome Web Store ("see your web browsing patterns using interactive visualizations"); a "Community Edition" listing also exists with source on GitHub — [Chrome Web Store](https://chromewebstore.google.com/detail/web-historian-education-e/chpcblajbmmlbhecpnnadmjmlbhkloji); [Community Edition](https://chrome.google.com/webstore/detail/web-historian-community-e/iimboanbiamnjdempegekgpegbhfblhj/reviews)
- **Mozilla Rally**: privacy-first data-donation platform for Firefox desktop users (US, 19+), with Princeton CITP; studies included a partnership with The Markup on Facebook's tracking ("Facebook Pixel Hunt"); unenrolling stops collection and deletes data — [Mozilla blog: Rally launch](https://blog.mozilla.org/?p=66493); [Mozilla × The Markup](https://blog.mozilla.org/en/mozilla/news/mozilla-themarkup-partner-rally-facebook-tracking-data-collection/); [About Mozilla Rally (SUMO)](https://support.mozilla.org/en-US/kb/about-mozilla-rally/revision/219108); [Princeton Alumni Weekly](https://paw.princeton.edu/article/mozilla-and-princeton-center-ask-internet-users-donate-their-data)
- rally.mozilla.org now returns 301 to www.mozilla.org (checked Dec 2026), and the SUMO article is marked no longer maintained — direct fetch of [rally.mozilla.org](https://rally.mozilla.org/); [SUMO](https://support.mozilla.org/he/kb/about-mozilla-rally)

### Inferences
- Rally is effectively discontinued (domain redirect), but I could not find the official sunset announcement/date.
- Research tools prioritize consent, data minimization and participant-visible dashboards; their visualizations (domain bubbles, transition networks) are a precedent for the weekly-summary UI.
- History-API-based collection (Web Historian) gives visits but not dwell time; Rally-style studies used content scripts for attention, which is the approach needed for "was it read".

### Gaps
- Official Mozilla Rally shutdown date not found (background knowledge suggests it wound down around 2023 — unverified).
- Rally's attention/engagement measurement specifics (it reportedly had an "attention" / page-engagement collection module — unverified) not confirmed.
- Other academic trackers (e.g., Robinson/Guess-style panels, "WebTrack", RDS/"PDS" data-donation tools) not researched.

## Distraction/attention tools that also measure (one sec, Freedom, Cold Turkey, StayFocusd, News Feed Eradicator, Unhook, Intently)

### Takeaway
Blockers mostly treat measurement as secondary: Cold Turkey offers local per-site/app time and block-count statistics; one sec reports intervention outcomes (claims ~57% usage reduction). None produces a content-level or diet-style summary. Coverage of Freedom, StayFocusd, News Feed Eradicator, Unhook and Intently was not achieved in this research.

### Cited Findings
- **Cold Turkey Blocker**: optional statistics feature shows how many times things were blocked and how long you used certain websites/applications; settings and statistics stored locally ("We can't access them, even if we try"); one-time $35 license plus limited free version — [Cold Turkey user guide](https://getcoldturkey.com/support/user-guide); [getcoldturkey.com](https://getcoldturkey.com/); [AlternativeTo](https://alternativeto.net/software/cold-turkey/about)
- **one sec**: delays (rather than blocks) opening of distracting apps/sites with a breathing intervention; App Store listing claims app usage drops 57% on average (vendor claim); ~1.7M iOS installs and ~90.6K MAU per third-party AppGoblin estimates — [AppGoblin](https://appgoblin.info/apps/1532875441/trends); [Similarweb](https://www.similarweb.com/app/apple/1532875441/)
- **Freedom**: cross-device (desktop + mobile) blocker; ~1.9M Android downloads per third-party tracker — [AppBrain](https://www.appbrain.com/app/freedom-app-website-blocker/to.freedom.android2); [AlternativeTo](https://www.alternativeto.net/software/macfreedom/about/)

### Inferences
- Blockers and the proposed tool sit at different points: they intervene at moment of access; a measure-only tool reports after the fact. one sec's "intention" prompt is a possible lightweight data source (self-reported intent vs actual dwell).
- Cold Turkey's local-only statistics show users accept/expect local storage for sensitive activity data.

### Gaps
- No sourced information on Freedom's reporting features, StayFocusd's time-tracking, News Feed Eradicator, Unhook (YouTube), or Intently. These are believed (background knowledge, unverified) to be pure modifiers/blockers with minimal or no reporting.

## LLM-powered tools (2023–2026) that summarize or classify browsing/reading

### Takeaway
AI browsers (Dia, Comet) and personal recorders (Rewind/Limitless) use browsing history as *context for chat*, not as a periodic consumption report — and the category has been volatile (Arc frozen May 2025, Browser Company sold to Atlassian Sept 2025, Rewind killed Dec 2025 after Meta acquisition). Small Chrome extensions (AI Summary Helper, History Analyst, Sutra) now offer LLM-generated daily/weekly recaps of browsing with on-device/BYO-key models; these are the closest technical analogs.

### Cited Findings
- **Arc / Dia (The Browser Company)**: Arc development stopped May 2025 to focus on Dia (AI browser); Atlassian agreed to acquire The Browser Company for $610M cash (announced Sept 4, 2025), expected to close in Atlassian's fiscal Q2 (ending Dec 2025) — [Atlassian blog](https://www.atlassian.com/blog/announcements/atlassian-acquires-the-browser-company); [TechCrunch](https://techcrunch.com/2025/09/04/atlassian-to-buy-arc-developer-the-browser-company-for-610m); [Engadget](https://www.engadget.com/big-tech/atlassian-is-buying-arc-maker-the-browser-company-for-610-million-145236236.html)
- Dia's opt-in "History" feature let the AI use the past 7 days of browsing history to tailor answers — [TechRepublic](https://www.techrepublic.com/article/news-arc-dia-the-browser-company/)
- Dia Memory: summaries created on company servers, stored on device, can be disabled; best-effort exclusion of sensitive sites (banking, health) from passive features — [Dia privacy](https://www.diabrowser.com/privacy); [itechguides](https://www.itechguides.com/is-dia-browser-private-and-safe-to-use-data-collection-and-ai-features-explained-2026/)
- Reported (unverified against official notes): Dia's Sept 2026 release phased out Memory and deleted Memory data, pulling context on demand from history instead — [VeePN blog](https://veepn.com/blog/ai-browser-privacy-comet-dia-and-others/)
- Security critiques: Akamai white paper flags memory poisoning/data exposure in Dia; commentators compared it to Microsoft Recall — [Akamai](https://akamai.com/resources/white-paper/dia-browser-risks-and-vulnerabilities); [Implicator](https://www.implicator.ai/a-browser-that-watches-everything-the-high-stakes-bet-behind-dia/)
- **Comet (Perplexity)**: AI browser that summarizes documents, does research and acts on pages; Dia's main rival — [SiliconANGLE](https://siliconangle.com/2025/09/04/atlassian-acquires-ai-browser-developer-browser-company-610m/)
- **Rewind / Limitless**: Meta acquired Limitless (formerly Rewind) on Dec 5, 2025; Pendant sales stopped; existing customers supported ≥1 year and moved to free Unlimited plan; Rewind desktop app's screen and audio capture disabled from Dec 19, 2025; export/delete tools provided — [TechCrunch](https://www.techcrunch.com/2025/12/05/meta-acquires-ai-device-startup-limitless/); [9to5Mac](https://9to5mac.com/2025/12/05/rewind-limitless-meta-acquisition/); [Neowin](https://www.neowin.net/news/meta-acquires-ai-startup-limitless-ending-sales-of-its-popular-pendant-wearable)
- **AI Summary Helper** (Chrome): daily recaps rolling up into weekly and monthly overviews written by the user's chosen AI, with claims linked to sources; analytics computed on-device; BYO API key or local Ollama — [Chrome Web Store](https://chromewebstore.google.com/detail/ai-summary-helper-openai/hldbejcjaedipeegjcinmhejdndchkmb)
- **History Analyst** (Chrome): weekly/monthly/yearly browsing-history review with charts, AI insights and a productivity score — [Chrome Web Store](https://chromewebstore.google.com/detail/history-analyst/jajeniihjddcaaohplihdjjokefpgaof)
- **Sutra** (Show HN, 2026): natural-language search/analysis of your own browsing history; local by default, Ollama or cloud model — [Hacker News](https://news.ycombinator.com/item?id=46589935)
- **hn-reader**: Chrome extension with AI summaries for HN and highlights that "learn what you actually read" — [GitHub](https://github.com/ejacky/hn-reader)

### Inferences
- The AI-browser approach (ambient history as assistant memory) raises privacy/security objections (Recall comparisons, memory poisoning) and appears to be retreating (Dia memory phase-out, Rewind shutdown). A tool that produces a bounded, user-visible weekly summary with local or BYO-key models fits current user expectations better.
- AI Summary Helper already implements "daily → weekly recap with source links, on-device analytics, BYO key/Ollama" — the closest direct competitor; differentiation must come from diet framing (categories, balance, depth/read-vs-skim, source quality), not from summarization per se.

### Gaps
- Comet's history/memory privacy model and any reading-report feature not sourced.
- User counts, launch dates and maintenance status of AI Summary Helper and History Analyst not verified (store listings only).
- Microsoft Recall (Windows) status not researched.

## Products explicitly branded "information diet" or "nutrition label" for content

### Takeaway
Explicit "information diet" products are few and small. InfoDiet (getinfodiet.app, Chrome, ©2026) is the most direct match: categorizes every site into 8 content categories, shows daily consumption and a Pro weekly "quality score" (educational vs entertainment ratio). "Nutrition label" branding is owned in the news space by NewsGuard (source-level labels), not by personal consumption tools.

### Cited Findings
- **InfoDiet**: Chrome extension that "quietly notices what you read, watch, and scroll"; 8 categories (News & Politics, Social Media, Entertainment, Educational, Shopping, Forums & Communities, Gaming, Other); free tier = automatic tracking + today's view; Pro $3/month (7-day trial) = per-category daily budgets with nudges (10-minute grace), weekly trend dashboard, a single "quality score" = weekly ratio of educational vs entertainment (example "72 — Nourishing week"), cross-device sync via account. Site does not explain categorization method or whether AI is used, nor what data leaves the device. Chrome only — [getinfodiet.app](https://www.getinfodiet.app/)
- **InfoPlatter**: open-source GitHub project with browser-extension code for information-diet tracking, last updated January 2026 — surfaced via [GitHub topic listing](https://github.com/topics/data-collection?l=javascript&o=asc&s=stars) (repo not inspected)
- **Browser Buddy**: reading app + extension pitched for managing an information diet (no infinite scroll/badges) — [bestaitoolfinder listing](https://bestaitoolfinder.com/browser-buddy-2/) (third-party listing, unverified)
- Clay Johnson's *The Information Diet* resources site lists only ad blockers / notification-hiding extensions, not trackers — [informationdiet.com tools](https://resources.informationdiet.com/tools.html)
- NewsGuard's "Nutrition Label" is a per-site credibility explainer, and its founders say it should not be read as an FDA-style endorsement — [Wikipedia: NewsGuard](https://en.wikipedia.org/wiki/NewsGuard)

### Inferences
- The name space ("InfoDiet") is taken by a live product; naming should avoid confusion.
- InfoDiet's model (domain → 8 coarse categories, single educational/entertainment ratio) is shallow: no reading depth, no topic diversity, no source quality/lean, no LLM summary — leaving room for a richer, privacy-explicit design.

### Gaps
- No Product Hunt or "Show HN" launch for an "information diet tracker" was found in searches (absence may reflect search limits).
- InfoDiet's privacy policy, user count, and maker were not available.

## Technical approaches: browser APIs and how "read" is decided

### Takeaway
Extensions combine (a) tab/window focus events and an idle timeout for time, (b) content scripts for scroll depth/visibility, and (c) domain lookup or article extraction for classification. Industry "engaged time" conventions (Parse.ly via Pew) count time only while the user scrolls/clicks/taps, pausing after 5.5 s of inactivity; sessions end after 30 min idle. No surveyed consumer tracker publishes an explicit "read" threshold.

### Cited Findings
- ActivityWatch web watcher records the active tab's URL and title and posts heartbeats to a local server; AFK uses OS last-input time with a 3-min default, and audible tabs count as active — [ActivityWatch FAQ](https://docs.activitywatch.net/en/latest/faq.html); [aw-watcher-web](https://github.com/ActivityWatch/aw-watcher-web)
- WakaTime-style heartbeats are merged into durations when within a timeout window — [WakaTime FAQ](https://wakatime.com/faq)
- Web Historian reads browser history (visits, transitions) via an extension; proxies fail under HTTPS — [iConference paper](https://ideals.illinois.edu/items/91600/bitstreams/238290/data.pdf)
- Pew/Parse.ly "engaged time": time scrolling, clicking or tapping; accumulation pauses after 5.5 s of no engagement; session expires after 30 min of inactivity; stories ≤100 words excluded because they distort the metric — [Pew Research Center](https://www.pewresearch.org/?p=88392)
- Scroll depth convention: top of article = 0%, bottom of article body (excluding footer) = 100% — [Optimizely support](https://support.optimizely.com/hc/en-us/articles/8187326572301-Measure-average-attention-time-engagement-rate-and-scroll-depth)
- Section-visibility approach: measure how long each content section is in the viewport, with screen-size-dependent thresholds — [Mapp docs](https://docs.mapp.com/docs/content-engagement-how-much-of-an-article-was-read)
- Extensions implementing reading heuristics: Scroll Depth Tracker (percent scrolled + remaining time from user's average reading speed); Page Engagement Analyzer (time, clicks, scroll distance, reading progress; untested, 0 users); ScrollSense (active vs background time) — [Scroll Depth Tracker](https://addons.mozilla.org/firefox/addon/scroll-depth-tracker/); [Page Engagement Analyzer](https://addons.mozilla.org/firefox/addon/page-engagement-analyzer/); [ScrollSense](https://chromewebstore.google.com/detail/hlemjdmlmgpciijiblhoebdhciamjhbc)
- Bias tools (Ground News Bias Checker, NewsGuard) inject labels via content scripts on news/search pages; users object to the broad host permissions this requires — [Ground News Bias Checker reviews](https://addons.mozilla.org/en-GB/firefox/addon/ground-news-bias-checker/reviews)

### Inferences
- A practical "read" classifier: active tab + window focused + page visible (Page Visibility API) + recent input within ~5–30 s, accumulated per page; combine with max scroll depth of the extracted article body and an expected reading time (word count from Readability-style extraction ÷ ~200–250 wpm) to label skim / partial / read. (Thresholds are design choices; no source prescribes them.)
- Chrome APIs implied: `tabs`, `windows` (focus), `idle` (`chrome.idle.queryState`/`onStateChanged`), `history` (backfill), `storage`/IndexedDB (local), content scripts with host permissions (scroll, visibility, text extraction). Using `activeTab`-style narrow permissions where possible addresses the permission complaints seen in reviews.
- Audio/video consumption (YouTube, podcasts) needs separate handling — ActivityWatch's "audible tab = not AFK" rule is a simple precedent.

### Gaps
- Did not verify which specific tools use Mozilla Readability (or similar) for article extraction; Omnivore/wallabag/Readwise use article parsers (background knowledge, unverified here).
- No published validation of dwell/scroll thresholds against actual comprehension was found (would belong to other researchers' empirical scope).

## Common gaps and complaints across the landscape

### Takeaway
Recurring complaints: cloud data collection and privacy (RescueTime, Dia), aggressive permissions and page breakage (bias extensions), paywalled core insights (NewsGuard, Ground News, InfoDiet Pro), service shutdowns with data loss (Pocket, Omnivore, Rewind, Rally), and inaccurate time from idle heuristics. Structurally, no tool combines passive capture of all reading, content-level classification, read-vs-skim detection, and a weekly diet summary in a local-first package.

### Cited Findings
- Privacy concerns about all activity data going to vendor servers (RescueTime) — [G2](https://www.g2.com/products/rescuetime/reviews_and_filters)
- Billing/trial complaints (RescueTime) — [Trustpilot](https://fr.trustpilot.com/review/www.rescuetime.com)
- Extension friction: login/cookie requirements, conflicts with uBlock/tracking protection, browser slowdowns (RescueTime Firefox) — [Firefox reviews](https://addons.mozilla.org/en-US/firefox/addon/rescuetime-for-firefox/reviews/?score=1)
- Bias overlay rendering on irrelevant sites, over-broad permissions, missing per-site disable (Ground News) — [Firefox reviews](https://addons.mozilla.org/en-GB/firefox/addon/ground-news-bias-checker/reviews)
- Paywalled extension (NewsGuard) — [Chrome Web Store](https://chrome.google.com/webstore/detail/newsguard/hcgajcpgaalgpeholhdooeddllhedegi?hl=en)
- Tracking accuracy is an estimate; input-based AFK misses passive engagement — [ActivityWatch FAQ](https://docs.activitywatch.net/en/latest/faq.html)
- Coverage gaps: browser-only tools miss mobile apps and offline reading (Balancer) — [UW News](https://washington.edu/news/2012/09/27/browser-plugin-helps-people-balance-their-political-news-reading-habits); Apple Screen Time reportedly misses Chrome — [Apple Community](https://discussions.apple.com/thread/251831372)
- Shutdown/data-loss events: Pocket (Jul 2025), Omnivore (Nov 2024), Rewind (Dec 2025), Arc frozen (May 2025) — [Mozilla](https://support.mozilla.org/en-US/kb/future-of-pocket); [TechCrunch Omnivore](https://techcrunch.com/2024/10/29/elevenlabs-has-hired-the-team-behind-omnivore-a-reader-app/); [9to5Mac Rewind](https://9to5mac.com/2025/12/05/rewind-limitless-meta-acquisition/); [Engadget Arc](https://www.engadget.com/big-tech/atlassian-is-buying-arc-maker-the-browser-company-for-610-million-145236236.html)
- Ratings licensing disputes underlying bias aggregation (Ground News/AllSides) — [CJR](https://www.cjr.org/analysis/the-business-of-balance-ground.news.php)

### Inferences
- Design opportunities: local-first storage with export; minimal and explained permissions; per-site/incognito exclusions; transparent "engaged time" definition; content-level (not just domain) categorization with user overrides (RescueTime-style); optional source-quality/lean overlays from openly licensed data; weekly summary generated locally or via BYO key; no shaming/blocking (InfoDiet's "gentle" positioning suggests demand).
- Single-number scores (RescueTime Pulse, InfoDiet quality score) are easy to communicate but encode value judgments (what counts as "productive"/"educational"); making weights user-editable mirrors RescueTime's override model.

### Gaps
- Reddit/HN complaint threads for most tools were not systematically reviewed within budget; complaints above come mainly from store reviews, G2 and Trustpilot and are anecdotal.
