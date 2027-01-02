# SEO Memory — playunofree.com

## Data access
- Live GSC via Markifact MCP (`gsc_get_report`, account `sc-domain:playunofree.com`) connected 2026-12-16. `gsc_list_sitemaps` needs a `site` param (not yet tried).
- Old export on file: `playunofree.com-Performance-on-Search-2026-09-09.zip` (last 24h export, tiny volume).

## GSC snapshot (24h to 2026-09-09)
9 clicks / 145 impressions (~6.2% CTR). Desktop pos 41, mobile pos 12. US 56 impr, AU 21.
Queries (position): how to play uno (41), play uno online with friends (50), uno online free multiplayer (55),
how many cards in an uno deck (35-38), uno card game rules (36), uno strategies (29), uno flip rules (40), 20 uno (12), uno unblock(ed) (10/51).
Pages: /multiplayer 59 impr pos 43; /blog/uno-rules-for-beginners 23 impr pos 40; /blog/what-uno-cards-mean 11 impr pos 40.

## Decisions / do not repeat
- /uno-unblocked is deliberately noindex (AdSense doorway-page risk). Leave as is.
- Site already has canonicals, robots.txt, sitemap.xml, JSON-LD, FAQ, 18 blog posts (single source: BLOG_POSTS in server/routes/seoPages.js).

## Changes
- 2026-12-16: /blog/what-uno-cards-mean retitled "How Many Cards Are in an UNO Deck? All 108 Cards Explained", new meta description, and intro opens with the question. Target: "how many cards in an uno deck" (pos 35-38). Commit: see git log.
  Check impact after ~4 weeks in GSC (page /blog/what-uno-cards-mean).

## Next actions
- User to authorize Markifact/GSC, then pull 28d vs prior 28d and re-evaluate (export is 3 months old).
- Candidates: /multiplayer (high impressions, pos 43) title/intro vs "play uno online with friends"; /blog/uno-rules-for-beginners vs "how to play uno"; add dateModified support to blog posts.

## Live GSC, 2026-12-16 (data to 12-15)
- 30d: 1,269 clicks / 17,654 impr / CTR 7.19% / pos 16.1 vs prior 30d 621 / 10,114 / 6.14% / 14.0 (+104% clicks, +75% impr).
- 7d (12-09..12-15): 547 clicks / 6,215 impr / 8.8% / pos 12.4 vs prior 7d 349 / 4,910 / 7.1% / 18.9.
- Brand: playunofree 126 clicks (pos 1). Core: "uno free" pos 6.9 (938 impr), "free uno" 6.6 (822), "uno online" pos 21.4 (715 impr, 81 clicks), "play uno free" pos 5.3 (48% CTR).
- /multiplayer: 1,610 impr, pos 44, CTR 3.2%. It ranks ~55-65 for "uno online with friends" (187 impr), "play uno online", "uno online multiplayer" instead of homepage. Only 3 inbound internal links before 12-16.
- /rules/stacking: 644 impr, pos 37, "uno stacking rules" pos 45. /blog/how-to-win-at-uno: 663 impr pos 24; "how to win uno every time" 144 impr pos 48.
- Blog pages with many impressions but ~0 CTR at pos 6-9 (card-counting 681, flip 529, what-uno-cards-mean 480): query breakdown mostly anonymized; likely zero-click/low-intent.

## Changes (cont.)
- 2026-12-16: internal links to /multiplayer with keyword anchors (homepage body, /how-to-play, blog/how-to-play-uno-online-with-friends). Target: "uno online with friends/multiplayer". Re-check /multiplayer position in ~3-4 weeks.

## Next actions (updated)
- Stacking page: add internal links w/ anchors "uno stacking rules" from /rules, /house-rules; consider FAQ schema.
- how-to-win-at-uno: target "how to win uno every time" (add section/H2), pos 48.
- Re-check what-uno-cards-mean retitle (480 impr, pos 8.4) after ~4 weeks.
- Run gsc_inspect_url on /multiplayer, /play, /rules/stacking; list sitemaps.

## Live GSC, 2026-12-20 (data to 12-18)
- 7d (12-12..12-18): 685 clicks / 6,938 impr / CTR 9.87% / pos 10.04 vs prior 7d 510 / 6,371 / 8.0% / 16.12 (+34% clicks, +8.9% impr).
- 28d (11-21..12-18): 1,623 clicks / 20,526 impr / 7.9% / pos 14.69 vs prior 28d 624 / 9,705 / 6.4% / 13.78 (+160% clicks, +111% impr).
- Homepage = 1,439 of 1,623 clicks. "play uno online with strangers" 69 clicks pos 3.2. "uno online" pos 22 (711 impr, 81 clicks).
- Still weak: /multiplayer pos 41.8 (1,617 impr, 3% CTR); /rules/stacking 842 impr pos 29.7 (CTR 0.2%); how-to-win-at-uno 708 impr pos 22; "how to win uno every time" pos 47 (148 impr); blog pages pos 6-9 with ~0 CTR (what-uno-cards-mean 509 impr pos 8.4, still 0 clicks after 12-16 retitle — too early to judge).

## Changes (cont. 2)
- 2026-12-20: how-to-win-at-uno retitled "How to Win at UNO Every Time: 12 Strategies That Work", new meta description, new H2 "Can you win UNO every time?" Target: "how to win uno every time" (pos 47). Re-check ~4 weeks.

## Next actions (2026-12-20)
- Stacking page already has many inbound links/title is question-style; CTR 0.2% at pos 30 is position-bound — consider adding FAQ schema, and wait.
- /multiplayer still pos 42: consider content depth/title rework next run if no movement by ~01-10.
- Run gsc_inspect_url on /multiplayer, /play, /rules/stacking; gsc_list_sitemaps (site param).

## Live GSC, 2026-12-21 (data to 12-19)
- 7d (12-13..12-19): 687 clicks / 7,220 impr / CTR 9.52% / pos 9.98 vs prior 529 / 6,523 / 8.11% / 15.05 (+29.9% clicks, +10.7% impr).
- 28d (11-22..12-19): 1,675 clicks / 21,317 impr / 7.86% / pos 14.49 vs prior 630 / 9,811 / 6.42% / 13.69 (+166% clicks, +117% impr).
- Homepage 622 of 687 clicks (7d). /multiplayer improved: pos 23.9 (300 impr, 11 clicks) vs ~42 last run. /rules/stacking 414 impr pos 16.2, 1 click. /blog/uno-two-player-rules-and-strategy 237 impr pos 16, 1 click. how-to-win-at-uno pos 19 (was 22); "how to win uno every time" pos 43.7 (was 47). what-uno-cards-mean still 0 clicks at pos 8.4.
- "uno online" pos 36 (99 impr, was 22); "play uno online" pos 18; "uno online with friends" pos 51.

## Changes (cont. 3)
- 2026-12-21: /rules/stacking got a visible "Stacking Rules FAQ" (4 Q&As) plus FAQPage JSON-LD (jsonLd is now an array: Article + FAQPage). Target: "can you stack +2/+4" queries (pos 16-45). Re-check ~4 weeks. Commit: see git log.

## Next actions (2026-12-21)
- Not yet done: gsc_inspect_url on /multiplayer, /play, /rules/stacking; gsc_list_sitemaps (site param).
- Two-player blog post (237 impr, pos 16, CTR 0.4%): consider title rework ("UNO 2 Player Rules").
- "uno online" fell to pos 36 — watch; consider homepage H1/intro tweaks if it keeps falling.

## Live GSC, 2026-12-22 (data to 12-20)
- 7d (12-14..12-20): 709 clicks / 7,469 impr / CTR 9.49% / pos 9.82 vs prior 548 / 6,721 / 8.15% / 13.88 (+29.4% clicks, +11.1% impr).
- 28d (11-23..12-20): 1,735 clicks / 22,085 impr / 7.86% / pos 14.23 vs prior 643 / 9,797 / 6.56% / 13.66 (+170% clicks, +125% impr).
- Homepage 645 of 709 clicks (7d). "play uno" 655 impr pos 4.7; "uno free" 452 pos 4.5; "free uno" pos 5.3.
- /rules/stacking 468 impr pos 14 (was 30), 2 clicks. /multiplayer pos 25 (was 42) but impr 502->306. how-to-win pos 19, "every time" pos 43.5.
- "uno online": daily impr peaked 156 on 12-09, now 3-33/day at pos 31-66 (7d pos 38, 90 impr vs 432). Looks like Google test ranking ending; homepage overall still up. Watch, no change yet.
- Indexing (inspect): /, /multiplayer, /play, /rules/stacking, two-player post all "Submitted and indexed", canonicals correct. Stacking last crawled 11-30. sitemap.xml: 37 URLs, 0 errors.

## Changes (cont. 4)
- 2026-12-22: two-player post retitled "UNO 2 Player Rules: How to Play With Two People", new description, new H2 "Can you play UNO with 2 people?", keyword link from /rules. Baseline 28d: 254 impr/7d, pos 15.7, CTR 0.4%. Re-check ~01-19.
- 2026-12-22: blog posts support `updated` (drives visible "Updated" date, Article dateModified, sitemap lastmod). Set it whenever a post is materially changed. /rules/stacking now has lastmod + dateModified 12-21.

## Next actions (2026-12-22)
- Confirm Google recrawled /rules/stacking (gsc_inspect_url) and check its FAQ effect.
- Watch "uno online" and /multiplayer; revisit /multiplayer content ~01-10.
- Avoid further title churn on recently retitled pages until their re-check dates.

## Live GSC, 2026-12-23 (data to 12-21)
- 7d (12-15..12-21): 727 clicks / 7,878 impr / CTR 9.23% / pos 9.77 vs prior 600 / 7,068 / 8.49% / 13.16 (+21% clicks, +11% impr).
- 28d (11-24..12-21): 1,821 clicks / 23,173 impr / 7.86% / pos 14.00 vs prior 647 / 9,821 / 6.59% / 13.60 (+181% clicks, +136% impr).
- Homepage 672 of 727 clicks, pos 7.65 (was 9.5). "play uno" 688 impr pos 4.3; "uno free" 79 clicks pos 4.3. "uno online" 6 clicks (was 45), pos 24.
- /rules/stacking 492 impr pos 13.4 (was 28), still not recrawled since 11-30, so FAQ not yet seen. /multiplayer 327 impr pos 28 (was 39).
- Sitemap: 37 URLs, 0 errors, last downloaded by Google 12-12.
- Index audit (inspect): "URL is unknown to Google": /blog/how-to-play-uno-online-with-friends, /blog/uno-scoring-explained (both published 12-11; 200, self-canonical, linked from homepage, so no code fault found). "Crawled - currently not indexed": /blog/when-to-play-wild-cards (crawled 10-15), /blog/why-online-uno-games-stall (crawled 12-22).

## Changes (cont. 5)
- 2026-12-23 (8bb1944): wild-card guide retitled "When to Play Wild and +4 Cards in UNO (Can You End on One?)", FAQ added (end on a wild/+4, verified against gameLogic.js). Links added to friends guide (from /20-player-uno), scoring guide (from score calculator, how-to-win), wild guide (from how-to-win). Re-check indexing of these three ~01-06.

## Next actions (2026-12-23)
- OWNER (manual, Search Console UI): Request Indexing for the friends guide, scoring guide and wild-card guide. Optionally approve a sitemap resubmit (gsc_submit_sitemap is a write; never run unattended).
- ~01-06: re-inspect the four unindexed URLs. ~01-10: revisit /multiplayer. No title churn on recently retitled pages before re-check dates.
- Game note: finishing on +2/+4 does not apply the draw penalty (official rules do). Owner's call; not an SEO change.

## Run 2026-12-24 (no GSC data)
- Markifact returned "Insufficient credits" on gsc_get_report, so no metrics, trends or URL inspection. Owner must add credits (markifact.com/app/pricing). Do not treat this date as a data point.
- Live health check: 37 sitemap URLs all 200, self-canonical, with meta description, valid JSON-LD, no duplicate titles; robots.txt fine. Only 404 link is Cloudflare's /cdn-cgi/l/email-protection (expected).
- No page changes (nothing due; wait for data). Re-check dates from 12-23 still apply.

## Run 2026-12-25 (no GSC data)
- Markifact still "Insufficient credits" (2nd day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, valid JSON-LD, no duplicate titles; robots.txt fine.
- No page changes (nothing due). Re-check dates still apply: ~01-06 unindexed URLs, ~01-10 /multiplayer, ~01-19 two-player post. The ~01-06 and ~01-10 checks need GSC credits.

## Run 2026-12-26 (no GSC data)
- Markifact still "Insufficient credits" (3rd day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, valid JSON-LD, no noindex, no duplicate titles; robots.txt fine.
- No page changes (nothing due). Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2026-12-27 (no GSC data)
- Markifact still "Insufficient credits" (4th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Release dc98022 (store, friends, weekly prizes, UNO grace can be 0ms) is live (sw uno-v104). Health check: 37 sitemap URLs all 200, self-canonical, meta description, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine.
- Fixed the homepage FAQ (visible + FAQPage schema) that still said UNO grace time starts at 100ms; it is now 0 to 1 second (server/routes/seoPages.js).
- Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2026-12-28 (no GSC data)
- Markifact still "Insufficient credits" (5th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine. No stale "100ms" grace claims left in views/routes.
- No page changes (nothing due). Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2026-12-29 (no GSC data)
- Markifact still "Insufficient credits" (6th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine. All have meta descriptions (/play's tag wraps onto two lines, so single-line regex checks miss it).
- No page changes (nothing due). Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2026-12-30 (no GSC data)
- Markifact still "Insufficient credits" (7th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine.
- No page changes (nothing due). Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2026-12-31 (no GSC data)
- Markifact still "Insufficient credits" (8th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine.
- No page changes (nothing due). Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2027-01-01 (no GSC data)
- Markifact still "Insufficient credits" (9th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine. No stale year text (2026 mentions are publish/changelog dates).
- Fixed sitemap lastmod for /whats-new (10-28 -> 12-11, matches the page's "Last updated").
- Possible content update: /whats-new does not mention the dc98022 release (store, friends, weekly prizes).
- Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.

## Run 2027-01-02 (no GSC data)
- Markifact still "Insufficient credits" (10th day running). Not a data point. Last real data: 2026-12-23 run (data to 12-21).
- Live health check: 37 sitemap URLs all 200, self-canonical, meta description, no noindex, no duplicate titles, JSON-LD parses; robots.txt fine.
- Added a 27 December 2026 entry to /whats-new (friends, global chat, weekly prize, new cosmetics, Home Screen fullscreen, 0 grace); updated its description, dateModified and sitemap lastmod.
- OWNER: payments are off on the live server (/api/progress/meta). If Razorpay is enabled, "coins are never bought" becomes false in /about, /whats-new and the homepage FAQ (seoPages.js) and must be edited first.
- Re-check dates still apply (~01-06, ~01-10, ~01-19); all need GSC credits.
