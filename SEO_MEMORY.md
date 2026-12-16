# SEO Memory — playunofree.com

## Data access
- Live GSC (Markifact connector) needs OAuth sign-in by the user; not available as of 2026-12-16.
- Only data on file: `playunofree.com-Performance-on-Search-2026-09-09.zip` (last 24h export, tiny volume).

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
