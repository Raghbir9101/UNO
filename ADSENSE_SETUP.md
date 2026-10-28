# Google AdSense Setup Guide

## Current Implementation

The AdSense loader (`adsbygoogle.js`) is included only on server-rendered
**content** pages via `views/partials/head.ejs`: the homepage, rules and guide
pages, the blog, What's New, the FAQ, and the score calculator. Ads on those
pages are placed by **Auto ads**.

It is deliberately **not** loaded on:

| Page | Why |
|------|-----|
| `/play` (game SPA) | Google's own policy: do not put content ads on game interfaces. Reviewers who land here now see rules/controls HTML in `#play-about` instead of empty canvas + ads. Ownership meta stays. |
| `/leaderboard` | A list of nicknames. `noindex`. |
| `/uno-unblocked` | Legacy URL that targeted "unblocked games." `noindex`, no ads, removed from the sitemap. |
| `/contact`, `/privacy-policy`, `/terms`, `/cookie-policy` | Utility / legal. |
| `/forgot-password`, `/reset-password`, `/admin/analytics`, 404 | Utility pages, `noindex`. |

To keep the loader off any other server-rendered page, pass `noAds: true` to
`res.render()`.

The `google-adsense-account` meta tag stays on every page (including `/play`)
so site-ownership verification keeps working.

## Why the last review still failed

The 28 September cleanup (ads off `/play`, no ads on the leaderboard) was
**never deployed**. Production `/play` still served placeholder ad units
(`data-ad-slot="9876543210"` / `1234567890`) on the lobby and post-game
screens — exactly the "ads on screens without publisher content" pattern
AdSense flags as low-value content.

The blog also had not been updated since 4 September, which fails the
"ongoing curation" line in the rejection notice.

## Before requesting another review

1. **Deploy this branch to production.** Confirm on `https://playunofree.com/play`
   that there is **no** `adsbygoogle.js` script and **no** `<ins class="adsbygoogle">`.
2. Confirm `/whats-new` and the four October blog posts return 200.
3. Confirm `/uno-unblocked` has `<meta name="robots" content="noindex,follow">`.
4. Wait **at least 2–4 weeks** after deploy. Resubmitting the same week rarely
   passes; crawlers need to recrawl `/play` and the new articles.
5. Do not tick "I confirm I have fixed the issues" until those URLs match
   production, not just localhost.

## Adding Manual Ad Units Later (after approval)

Only do this once the site is approved:

1. In AdSense, go to **Ads → By ad unit → Display ads** and create a unit.
2. Paste the `<ins class="adsbygoogle" ...>` block with the **real**
   `data-ad-slot` ID into a **content** page, followed by
   `<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>`.
3. Never ship placeholder slot IDs.
4. Do not put content ads back on `/play`. If you later want rewarded /
   interstitial game ads, that is a different Google product (H5 Games Ads),
   not AdSense for content.
