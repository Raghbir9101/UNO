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
