# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Now:** one person, the author, who builds and runs it on their own Cloudflare account. Comfortable with technical detail, has no patience for chrome, jargon or busywork.
- **Next:** people who self-host it from the open-source repo. They should understand every page with no explanation from the author.
- Job: see honestly where their attention went this week (what they chose, what feeds served them, what they actually read) and adjust their own goals, without being lectured.
- Usage pattern (assumed from the PRD, the product is still being built): the weekly report is read properly once a week, on laptop or phone; the extension popup is glanced at during the day; Sources, Goals and Settings are visited occasionally to correct or adjust things.

## Product Purpose

Rot Report measures, never blocks, what its owner reads and scrolls on the web (X, Instagram, Hacker News and any other site) across desktop and phone, and turns it into a weekly picture of their information diet. Success: the owner reads the weekly report, recognises their week in it, and changes something because they chose to.

## Positioning

- Measures instead of blocking. Blocking is Quiet Feed's job (a separate project).
- Separates what you went looking for ("chosen") from what feeds and algorithms put in front of you ("served"), and counts feed posts actually seen, not just pages opened.
- Self-hosted: the data lives in the owner's own Cloudflare account and leaves it only to be sorted: by Cloudflare's model in that same account by default, or by the AI service whose key they add.

## Operating Context

- Surfaces: server-rendered dashboard at the owner's own host (Week, Sources, Goals, Search, Health, Devices, Settings, Your data, Pair); browser extension popup and settings page (Brave desktop, Brave Nightly on Android); weekly email; MCP for agents.
- Signed in through Cloudflare Access. One user per deployment.

## Capabilities and Constraints

- Server-rendered HTML from a Cloudflare Worker (`apps/server/src/dashboard.ts`), vanilla CSS and a small inline script under a strict nonce CSP. No front-end framework or UI library.
- Extension pages (`apps/extension/entrypoints/popup`, `options`, `public/page.css`) share the dashboard's look.
- Fonts are self-hosted woff2 (Archivo, Source Serif 4); no system fonts, no font CDN.
- Light and dark themes, Auto by default.
- Terms: chosen, served, ads/suggested, read in full, partly read, checks, focus stretches, sources, valued / low value tags, categories, topics, goals (targets), coverage.
- Must work at phone widths with 44 px touch targets.

## Brand Commitments

- Name: Rot Report. The name is the joke.
- Voice: dry, with a wink. Neutral and factual, allowed a little dry wit in headings and empty states. Never judging: no "junk" labels, compares only with the owner's own baseline.
- The weekly report's "Attention Facts" label (a nutrition-facts style panel) is an established, liked element.

## Evidence on Hand

- Real product data: demo and worst-case seeds in `apps/server/scripts/seed-demo.mjs` and `seed-worst.mjs` (served by `npm run break-ui` at http://localhost:8790/app).
- PRD: `docs/PRD.md` (its last section lists the decisions).
- No testimonials, users or metrics beyond the author. Do not invent any.

## Product Principles

1. Describe, don't preach. Compare only with the owner's own usual.
2. The owner decides what is valuable. Tags, topics and goals are theirs; AI labels are suggestions they can correct.
3. Show coverage. Every share says how much could be classified.
4. The data belongs to the owner: self-hosted, exportable, deletable.
5. Nobody types syntax. Settings are asked in human terms (minutes, not milliseconds), only everyday choices are up front, the rest sits under Advanced, settings live where they are used, and every change saves where it is made.

## Accessibility & Inclusion

WCAG 2.1 AA contrast in both themes (checked by `apps/server/scripts/contrast.mjs`), visible keyboard focus, reduced motion respected, 44 px touch targets on coarse pointers.
