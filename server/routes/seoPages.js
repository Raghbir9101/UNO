// ─── SEO Pages Router ─────────────────────────────────────────────────────────
// Server-rendered HTML pages for SEO. The game SPA at /play is served as a
// static file (public/index.html). Everything else gets EJS-rendered pages
// with proper meta tags, structured data, and content.
// ──────────────────────────────────────────────────────────────────────────────

const express = require('express');
const router = express.Router();

const SITE_NAME = 'Play UNO Free';

// ── Helper: render a page with standard SEO defaults ──
// baseUrl is already in res.locals from the middleware in index.js; fallback
// for tests/standalone use
function renderPage(res, view, overrides = {}) {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  const defaults = {
    siteName: SITE_NAME,
    baseUrl: base,
    ogImage: `${base}/images/og-image.jpg?v=4`,
    ogType: 'website',
  };
  res.render(view, { ...defaults, ...overrides });
}

// ── Homepage ──
router.get('/', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'homepage', {
    latestPosts: [...BLOG_POSTS].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3),
    title: 'Play UNO Online Free — Multiplayer UNO With Friends',
    description: 'Play UNO online free with friends or strangers — Classic, No Mercy, and custom house rules. No download, no sign-up. Private rooms, up to 20 players. 100% free forever.',
    canonical: `${base}/`,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebSite",
        "name": SITE_NAME,
        "url": base,
        "description": "Free browser-based multiplayer UNO card game"
      },
      {
        "@context": "https://schema.org",
        "@type": "Organization",
        "name": SITE_NAME,
        "url": base,
        "logo": `${base}/images/icon-512.png`,
        "sameAs": ["https://www.instagram.com/playunofree/"]
      },
      {
        "@context": "https://schema.org",
        "@type": "VideoGame",
        "name": SITE_NAME,
        "description": "Play UNO free online with up to 20 players in your browser. No download, no signup. Always free.",
        "genre": ["Card Game", "Multiplayer", "Party Game", "Free Game"],
        "gamePlatform": ["Web Browser", "Mobile Browser"],
        "numberOfPlayers": { "@type": "QuantitativeValue", "minValue": 2, "maxValue": 20 },
        "playMode": ["MultiPlayer"],
        "applicationCategory": "Game",
        "offers": { "@type": "Offer", "price": "0", "priceCurrency": "USD", "availability": "https://schema.org/InStock" },
        "operatingSystem": "Any (Web Browser)",
        "url": `${base}/play`,
        "isAccessibleForFree": true
      },
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "name": "How many players can play UNO online?", "acceptedAnswer": { "@type": "Answer", "text": "Up to 20 players can play in a single room." } },
          { "@type": "Question", "name": "Do I need to download anything?", "acceptedAnswer": { "@type": "Answer", "text": "No. The game runs entirely in your web browser." } },
          { "@type": "Question", "name": "Is Playunofree really free?", "acceptedAnswer": { "@type": "Answer", "text": "Yes, 100% free forever. No signup, no credit card, no hidden costs." } },
          { "@type": "Question", "name": "Can I play on my phone?", "acceptedAnswer": { "@type": "Answer", "text": "Yes! Full touch support on iOS and Android." } },
        ]
      }
    ],
  });
});

// ── Rules ──
router.get('/rules', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'rules', {
    title: 'UNO Rules — Complete Guide to Playing UNO Free Online',
    description: 'Learn how to play UNO free with our complete rules guide. Card types, special cards, stacking, UNO calling, and winning — everything explained.',
    canonical: `${base}/rules`,
    jsonLd: {
      "@context": "https://schema.org", "@type": "Article",
      "headline": "UNO Rules — Complete Guide",
      "description": "Complete guide to UNO rules including all card types, special cards, and gameplay mechanics.",
      "author": { "@type": "Organization", "name": SITE_NAME },
      "publisher": { "@type": "Organization", "name": SITE_NAME },
      "datePublished": "2026-06-28",
      "mainEntityOfPage": `${base}/rules`
    },
  });
});

// ── How to Play ──
router.get('/how-to-play', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'how-to-play', {
    title: 'How to Play UNO Free Online — Step-by-Step Guide',
    description: 'Learn how to play UNO free online with friends in 7 easy steps. Create a room, invite friends, and start playing. No download, always free.',
    canonical: `${base}/how-to-play`,
  });
});

// ── FAQ ──
// Single source of truth for the visible FAQ list AND the FAQPage schema.
// Answers may contain HTML links (rendered on-page, stripped for JSON-LD).
const FAQS = [
  { q: 'How many players can play UNO online?', a: 'Up to 20 players can play in a single room. This makes it perfect for large groups, parties, and classrooms. Games with 11+ players automatically use two decks.' },
  { q: 'Is Playunofree really free?', a: 'Yes, 100% free forever! There is no signup, no credit card, no paywalls, and nothing is ever locked behind a purchase. A few unobtrusive ads keep the servers running — the game itself stays completely free.' },
  { q: 'Do I need to download anything?', a: 'No. The game runs entirely in your web browser. It works on Chrome, Firefox, Safari, Edge, and most modern browsers.' },
  { q: 'Can I play on my phone?', a: 'Yes! The game has full touch support on both iOS and Android. The interface adapts automatically to your screen size.' },
  { q: 'Can I play on a tablet or iPad?', a: 'Absolutely. Tablets provide a great UNO experience with more screen space for cards and player information.' },
  { q: 'How do I create a room?', a: 'Go to the <a href="/play">Play page</a>, enter a nickname, and click "Create New Room." You\'ll receive a room code to share with friends.' },
  { q: 'How do I join a room?', a: 'Enter the room code shared by the host, or click "Browse Public Rooms" to find open games.' },
  { q: 'How do I invite friends?', a: 'After creating a room, click "Copy Invite Link" and send it via WhatsApp, Discord, text, or any messaging app. Friends join in one click.' },
  { q: 'What is a private room?', a: 'A private room can only be joined with the room code or invite link. It won\'t appear in the public room browser.' },
  { q: 'What is a public room?', a: 'A public room appears in the "Browse Public Rooms" list, allowing anyone to join.' },
  { q: 'What are the UNO rules?', a: 'Standard UNO rules apply. Match cards by color, number, or symbol. Wild cards can be played anytime. <a href="/rules">Read the full rules →</a>' },
  { q: 'What game modes are there?', a: 'Three: Classic (official rules), No Mercy (stacking, Wild +8s, and elimination at 25 cards), and Custom (the host toggles every house rule individually). <a href="/game-modes">Compare the modes →</a>' },
  { q: 'What is UNO No Mercy?', a: 'The brutal way to play: every kind of stacking is on, Wild +8 and Shuffle Hands cards join the deck, illegal +4s can be challenged, and collecting 25 cards eliminates you. Last player standing wins. <a href="/uno-no-mercy">Full No Mercy guide →</a>' },
  { q: 'Can you stack cards in UNO?', a: 'Officially no — but it\'s the world\'s favorite house rule, and it\'s built in here. Stack +2 on +2, +4 on +4, or mix them, and even deflect piles with Skip Dodge and Reverse Bounce. <a href="/rules/stacking">Stacking rules explained →</a>' },
  { q: 'Do you support custom house rules?', a: 'Yes — pick Custom mode and toggle each rule: stacking, Seven-Zero, Jump-In, Draw to Match, Force Play, Wild Challenge, Play for Places, elimination, starting hand size, turn timer, and more. <a href="/house-rules">Every house rule explained →</a>' },
  { q: 'What is the Wild Draw 8 card?', a: 'A custom card exclusive to our game. It works like a Wild Draw 4 but forces the next player to draw 8 cards. There are 2 per deck, and the host can toggle them on or off.' },
  { q: 'What is Play for Places?', a: 'A house rule where the first player out takes 1st place, but the round keeps going so everyone earns a final rank — 2nd, 3rd, and beyond. Nobody sits out after one lucky card.' },
  { q: 'How does UNO calling work?', a: 'When you have 1 card left, you must press the UNO button. Other players get a chance to catch you after a short grace period (the host can set it from 100ms to 1 second). Get caught and you draw 2 penalty cards.' },
  { q: 'What happens if I disconnect?', a: 'You\'ll automatically reconnect within seconds. Your cards are preserved on the server. If you\'re away too long, the auto-play system will play for you.' },
  { q: 'What is auto-play?', a: 'If a player is idle for the length of the turn timer, the game automatically plays a valid card for them or draws and passes, so one AFK player never freezes the table.' },
  { q: 'Can I watch a game without playing?', a: 'Yes! If a game is in progress, you can join as a spectator and watch without affecting the game.' },
  { q: 'Is there a time limit per turn?', a: 'Yes — 30 seconds by default, and the host can set it anywhere from 15 to 90 seconds. A visual timer shows the remaining time, then auto-play kicks in.' },
  { q: 'Can the host kick players?', a: 'Yes. The host can remove any player from the room at any time, both in the lobby and during the game.' },
  { q: 'What are coins and levels?', a: 'You earn coins and XP by playing and winning — plus daily login rewards, achievements, and daily/weekly challenges. Spend coins on cosmetics like card themes, table styles, and victory effects. Coins can never be bought with real money, and cosmetics never affect gameplay.' },
  { q: 'Do I need an account?', a: 'No — you can play and even earn rewards without one. Signing in (email or Google) is optional and saves your stats, coins, and cosmetics across devices.' },
  { q: 'Is it safe for kids?', a: 'It is designed to be family-friendly. In-game chat is text-only and profanity-filtered (no image or link sharing), quick emoji reactions are available, accounts are optional, and no personal data is needed to play.' },
  { q: 'How many cards are in the deck?', a: 'The classic deck has 108 cards: 76 number cards, 24 action cards (Skip, Reverse, Draw Two), and 8 wild cards. Optional Wild +8 and Shuffle Hands cards add more, and games with 11+ players use a double deck.' },
  { q: 'Can I play UNO solo?', a: 'Yes! Tap "Play vs Bots" for an instant game against computer players, or add bots to any room. Bots play every mode — including No Mercy.' },
  { q: 'Is this affiliated with Mattel?', a: 'No. This is an independent fan-made project. UNO® is a registered trademark of Mattel, Inc.' },
];

const stripHtml = (s) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

router.get('/faq', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'faq', {
    title: 'Play UNO Free FAQ — Frequently Asked Questions',
    description: 'Answers to common questions about Play UNO Free. Players, rules, devices, rooms, and why it\'s 100% free forever.',
    canonical: `${base}/faq`,
    faqs: FAQS,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": FAQS.map(f => ({
        "@type": "Question",
        "name": f.q,
        "acceptedAnswer": { "@type": "Answer", "text": stripHtml(f.a) }
      }))
    },
  });
});

// ── Game Modes ──
router.get('/game-modes', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'game-modes', {
    title: 'UNO Game Modes — Classic, No Mercy & Custom Rules | Play Free',
    description: 'Three free ways to play UNO online: Classic official rules, brutal No Mercy with stacking and elimination, or Custom mode with every house rule. 2-20 players.',
    canonical: `${base}/game-modes`,
    jsonLd: {
      "@context": "https://schema.org", "@type": "Article",
      "headline": "UNO Game Modes — Classic, No Mercy & Custom",
      "description": "How the three UNO game modes work and when to pick each: Classic official rules, No Mercy one-tap chaos, and Custom mode with every house rule as an individual switch.",
      "author": { "@type": "Organization", "name": SITE_NAME },
      "publisher": { "@type": "Organization", "name": SITE_NAME },
      "datePublished": "2026-07-18",
      "dateModified": "2026-09-04",
      "mainEntityOfPage": `${base}/game-modes`
    },
  });
});

// ── UNO No Mercy (landing page for the "uno no mercy online" query cluster) ──
router.get('/uno-no-mercy', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'uno-no-mercy', {
    title: 'Play UNO No Mercy Online Free — Stacking, Wild +8s & Elimination',
    description: 'Play UNO No Mercy style online for free: unlimited stacking, Wild +8 cards, shuffle hands, and elimination at 25 cards. Last player standing wins. No download, 2-20 players.',
    canonical: `${base}/uno-no-mercy`,
    jsonLd: [
      {
        "@context": "https://schema.org", "@type": "Article",
        "headline": "Play UNO No Mercy Online — Free Browser Game",
        "description": "How to play the No Mercy style of UNO online for free: stacking rules, Wild +8, Shuffle Hands, Wild Challenge, and elimination at 25 cards.",
        "author": { "@type": "Organization", "name": SITE_NAME },
        "publisher": { "@type": "Organization", "name": SITE_NAME },
        "datePublished": "2026-07-18",
        "mainEntityOfPage": `${base}/uno-no-mercy`
      },
      {
        "@context": "https://schema.org", "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "name": "Is UNO No Mercy free to play online?", "acceptedAnswer": { "@type": "Answer", "text": "Yes — completely free, forever. No download, no signup. It runs in any browser on phone, tablet, or computer." } },
          { "@type": "Question", "name": "How many players can join a No Mercy game?", "acceptedAnswer": { "@type": "Answer", "text": "2 to 20 players in one room. Big tables mean more stacking chains and more eliminations." } },
          { "@type": "Question", "name": "What happens when a player is eliminated?", "acceptedAnswer": { "@type": "Answer", "text": "At 25 cards they are out: their cards return to the deck and they watch the rest of the round. They rejoin automatically next round." } },
          { "@type": "Question", "name": "Can I play No Mercy with bots?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Add bots from the room lobby — they stack, challenge, and get eliminated just like human players." } },
        ]
      }
    ],
  });
});

// ── Stacking Rules (deep-dive; also the target of FAQ/rules internal links) ──
router.get('/rules/stacking', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'stacking', {
    title: 'Can You Stack +2 and +4 in UNO? Stacking Rules Explained',
    description: 'Can you stack a +2 on a +2 or a +4 on a +2? Not in the official rules, but almost every table does. How each stacking house rule works, and play with stacking free online.',
    canonical: `${base}/rules/stacking`,
    jsonLd: [{
      "@context": "https://schema.org", "@type": "Article",
      "headline": "UNO Stacking Rules — The Complete Guide",
      "description": "Official UNO stacking rules vs the popular house rule: +2 stacking, +4 stacking, mixed stacking, Skip Dodge, and Reverse Bounce explained.",
      "author": { "@type": "Organization", "name": SITE_NAME },
      "publisher": { "@type": "Organization", "name": SITE_NAME },
      "datePublished": "2026-07-18",
      "dateModified": "2026-12-21",
      "mainEntityOfPage": `${base}/rules/stacking`
    }, {
      "@context": "https://schema.org", "@type": "FAQPage",
      "mainEntity": [
        { "@type": "Question", "name": "Can you stack +2 on +2 in UNO?", "acceptedAnswer": { "@type": "Answer", "text": "Not in the official rules. Officially you draw the 2 cards and lose your turn. Stacking +2 on +2 is a popular house rule, and you can switch it on in a Custom room on PlayUnoFree." } },
        { "@type": "Question", "name": "Can you stack a +4 on a +2 in UNO?", "acceptedAnswer": { "@type": "Answer", "text": "Only if your table plays with mixed stacking, which is a house rule. The official rules allow no stacking at all. Our Mixed Stacking toggle lets every draw card answer every other draw card." } },
        { "@type": "Question", "name": "How do you stop a stack in UNO?", "acceptedAnswer": { "@type": "Answer", "text": "If you cannot stack, you draw the whole pile and lose your turn. With Skip Dodge on, a matching-color Skip passes the pile on; with Reverse Bounce, a matching-color Reverse sends it back." } },
        { "@type": "Question", "name": "Is stacking allowed in UNO No Mercy?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Stacking of every kind is always on in No Mercy, and collecting 25 cards eliminates you." } }
      ]
    }],
  });
});

// ── House Rules (Seven-Zero, Jump-In, Force Play, and friends) ──
router.get('/house-rules', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'house-rules', {
    title: 'UNO House Rules — Seven-Zero, Jump-In, Stacking & More',
    description: 'Every popular UNO house rule explained: the 7-0 rule, Jump-In, stacking, Draw to Match, Force Play, and Wild Challenge — and how to play each one online for free.',
    canonical: `${base}/house-rules`,
    jsonLd: {
      "@context": "https://schema.org", "@type": "Article",
      "headline": "UNO House Rules — Every Popular Variant Explained",
      "description": "The Seven-Zero rule, Jump-In, stacking, Draw to Match, Force Play, Wild Challenge, Play for Places, and elimination — what each UNO house rule does.",
      "author": { "@type": "Organization", "name": SITE_NAME },
      "publisher": { "@type": "Organization", "name": SITE_NAME },
      "datePublished": "2026-07-18",
      "mainEntityOfPage": `${base}/house-rules`
    },
  });
});

// ── 20-Player UNO ──
router.get('/20-player-uno', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, '20-player-uno', {
    title: '20-Player UNO — Play UNO With More Than 4 Players Online',
    description: 'Need UNO for more than 4 players? Play free online with up to 20 players in one room. Double decks, auto-play, spectator mode — perfect for big groups.',
    canonical: `${base}/20-player-uno`,
    jsonLd: [
      {
        "@context": "https://schema.org", "@type": "Article",
        "headline": "20-Player UNO — Play UNO With More Than 4 Players Online",
        "description": "How large-group UNO works online: how many players can play, the automatic double deck for 11+ players, host controls, and how to create a 20-player game.",
        "author": { "@type": "Organization", "name": SITE_NAME },
        "publisher": { "@type": "Organization", "name": SITE_NAME },
        "datePublished": "2026-07-12",
        "dateModified": "2026-09-20",
        "mainEntityOfPage": `${base}/20-player-uno`
      },
      {
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        "itemListElement": [
          { "@type": "ListItem", "position": 1, "name": "Home", "item": `${base}/` },
          { "@type": "ListItem", "position": 2, "name": "20-Player UNO", "item": `${base}/20-player-uno` }
        ]
      },
      {
        "@context": "https://schema.org", "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "name": "How many players can play UNO?", "acceptedAnswer": { "@type": "Answer", "text": "The physical UNO box supports 2 to 10 players, and most online versions cap you at 4. Playunofree supports up to 20 players in a single real-time room." } },
          { "@type": "Question", "name": "Can you play UNO with more than 4 players online?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. While most online UNO games stop at 4 players, Playunofree lets up to 20 people share one live table, with the layout reshaping itself as more players join." } },
          { "@type": "Question", "name": "How do I create a 20-player UNO game?", "acceptedAnswer": { "@type": "Answer", "text": "Open the game, enter a nickname and create a room, then share the room code or invite link with up to 19 other people. When everyone has joined, the host starts the game." } },
          { "@type": "Question", "name": "How does the deck work with so many players?", "acceptedAnswer": { "@type": "Answer", "text": "Games of 11 or more players automatically use a double deck of 220 cards, and the engine reshuffles the discard pile so the draw pile never runs dry mid-game." } },
        ]
      }
    ],
  });
});

// ── Multiplayer ──
router.get('/multiplayer', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'multiplayer', {
    title: 'Play UNO With Friends Online — Free Rooms and Invite Links',
    description: 'Play UNO with friends online: create a private room, send one invite link, and play together on any device. Or join a public table with strangers. Up to 20 players, free.',
    canonical: `${base}/multiplayer`,
    jsonLd: [
      {
        "@context": "https://schema.org", "@type": "Article",
        "headline": "Multiplayer UNO Online — Play With Friends or Strangers",
        "description": "How real-time multiplayer UNO works online: private rooms, public rooms, invite links, host controls, and playing across devices with 2 to 20 players.",
        "author": { "@type": "Organization", "name": SITE_NAME },
        "publisher": { "@type": "Organization", "name": SITE_NAME },
        "datePublished": "2026-07-05",
        "dateModified": "2026-08-27",
        "mainEntityOfPage": `${base}/multiplayer`
      },
      {
        "@context": "https://schema.org", "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "name": "How many people can play UNO online together?", "acceptedAnswer": { "@type": "Answer", "text": "Up to 20 players in one room — far more than the usual 4-player cap. Tables of 11 or more automatically switch to a double deck so there are always enough cards." } },
          { "@type": "Question", "name": "Can I play UNO online with friends for free?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Creating a room, sharing the link, and playing with friends is completely free with no signup. The game is funded by a few unobtrusive ads, never paywalls." } },
          { "@type": "Question", "name": "Do my friends need to make an account?", "acceptedAnswer": { "@type": "Answer", "text": "No. Anyone can join with just a nickname. A free account is optional and only saves stats, coins, and cosmetics across devices." } },
          { "@type": "Question", "name": "Can we play if we're in different countries?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. As long as everyone has an internet connection and the invite link, distance doesn't matter — the server keeps every player perfectly in sync." } },
        ]
      }
    ],
  });
});

// ── UNO Unblocked (kept for existing links; noindex — "unblocked games"
//     doorway pages are a common AdSense low-value-content flag) ──
router.get('/uno-unblocked', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'uno-unblocked', {
    title: 'Play UNO in Your Browser — No Download',
    description: 'Play UNO in your browser with no download or install. Works on Chromebooks, phones, and laptops. Free, no signup.',
    canonical: `${base}/uno-unblocked`,
    extraHead: '<meta name="robots" content="noindex,follow">',
    noAds: true,
  });
});

// ── What's New (dated changelog — ongoing-curation signal for reviewers) ──
router.get('/whats-new', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'whats-new', {
    title: "What's New in Play UNO Free — Changelog",
    description: 'Recent updates to Play UNO Free: voice chat, 20-player rooms, house rules, cosmetics, and the strategy guides we publish alongside the game.',
    canonical: `${base}/whats-new`,
    jsonLd: {
      "@context": "https://schema.org", "@type": "Article",
      "headline": "What's New in Play UNO Free",
      "description": "Dated changelog of game features and editorial updates.",
      "author": { "@type": "Organization", "name": SITE_NAME },
      "publisher": { "@type": "Organization", "name": SITE_NAME },
      "datePublished": "2026-08-09",
      "dateModified": "2026-10-28",
      "mainEntityOfPage": `${base}/whats-new`
    },
  });
});

// ── Blog ──
// Single source of truth for the blog: the index grid, the per-article routes,
// the sitemap entries, and each post's Article structured data are all driven
// from this one array. To publish a new post: add an entry here and create the
// matching view at views/blog/<slug>.ejs. `date` is ISO (YYYY-MM-DD).
const BLOG_POSTS = [
  {
    slug: 'how-to-play-uno-online-with-friends',
    title: 'How to Play UNO Online With Friends: Create a Room and Invite Your Group',
    description: 'A step-by-step guide to hosting a free online UNO game: create a private room, share the invite link, pick a mode, add bots, and keep a big group moving.',
    category: 'Guides',
    readTime: '6 min read',
    date: '2026-12-11',
    excerpt: 'From the first click to the first card: how to build a private table, share the link, choose Classic or No Mercy, and keep a mixed group of phones and laptops in one game.',
  },
  {
    slug: 'uno-scoring-explained',
    title: 'UNO Scoring Explained: Points, Target Scores and Match Variations',
    description: 'How official UNO scoring works: card values, a worked example, the 500-point target, shorter and longer matches, and variations that change how the game feels.',
    category: 'Rules',
    readTime: '6 min read',
    date: '2026-12-11',
    excerpt: 'One round is a game. A scored match is a contest. Card values, a worked example, the 500-point target, and the variations worth trying at your table.',
  },
  {
    slug: 'play-for-places-vs-elimination',
    title: 'Play for Places vs Elimination: Which House Rule Fits Your Table?',
    description: 'Two ways to keep a big UNO table engaged after the first player goes out. When Play for Places shines, when elimination is better, and how we run both online.',
    category: 'House Rules',
    readTime: '8 min read',
    date: '2026-10-28',
    excerpt: 'First-out-wins is fine for four people. At ten or twenty, half the table sits around watching. Here is how Play for Places and elimination change the last ten minutes of a round — and which one we actually use.',
  },
  {
    slug: 'why-online-uno-games-stall',
    title: 'Why Online UNO Games Stall — and How We Stop Them',
    description: 'Disconnected phones, AFK players, and empty draw piles kill online UNO. How auto-play, reconnection, turn timers, and a double deck keep a live table moving.',
    category: 'Product',
    readTime: '8 min read',
    date: '2026-10-22',
    excerpt: 'The unglamorous half of an online card game is keeping it from freezing. This is the engineering behind reconnect, auto-play, and why a 20-player room does not run out of cards.',
  },
  {
    slug: 'voice-chat-in-online-uno',
    title: 'Voice Chat in Online UNO: How It Works and When to Use It',
    description: 'Optional per-room voice chat for Play UNO Free: who can join, how mute works, why spectators stay out, and when a mic actually makes the table better.',
    category: 'Product',
    readTime: '7 min read',
    date: '2026-10-15',
    excerpt: 'Text chat is fine. Hearing someone yell UNO is better. Here is how room voice chat works in the browser, who it includes, and how to leave it without leaving the game.',
  },
  {
    slug: 'hosting-uno-for-a-classroom',
    title: 'How to Host UNO for a Classroom (or Any Group of 10–20)',
    description: 'A practical hosting guide for teachers, youth groups, and party hosts: private rooms, timers, bots as spares, No Mercy vs Classic, and what actually goes wrong with a huge table.',
    category: 'Multiplayer',
    readTime: '9 min read',
    date: '2026-10-08',
    excerpt: 'A 20-player UNO game is a different job from a kitchen-table four. This is the checklist we use: room setup, rules that keep it brisk, and the failure modes you can avoid in the first minute.',
  },
  {
    slug: 'how-to-win-at-uno',
    title: 'How to Win at UNO Every Time: 12 Strategies That Work',
    description: 'Can you win UNO every time? Not quite, but these 12 tactics tilt the odds: hand management, when to hold Wilds, counting colors, the UNO call, and reading the table.',
    category: 'Strategy',
    readTime: '9 min read',
    date: '2026-07-22',
    updated: '2026-12-20',
    excerpt: 'UNO looks like luck, but the same players keep winning. Here are twelve concrete tactics — from wild-card timing to counting colors — that turn a coin-flip into an edge.',
  },
  {
    slug: 'uno-no-mercy-strategy',
    title: 'UNO No Mercy Strategy: How to Survive Stacking and Elimination',
    description: 'A complete strategy guide to UNO No Mercy: managing stack wars, hoarding +2s and +4s, dodging elimination at 25 cards, and using Wild +8 and Shuffle Hands to win.',
    category: 'Strategy',
    readTime: '10 min read',
    date: '2026-07-25',
    excerpt: 'No Mercy rewards a completely different instinct than Classic. Stacking, Wild +8s, and elimination at 25 cards mean survival beats speed. Here is how to outlast everyone.',
  },
  {
    slug: 'uno-house-rules-ranked',
    title: 'Every UNO House Rule, Ranked From Worst to Best',
    description: 'Seven-Zero, Jump-In, stacking, Draw to Match, Force Play, Wild Challenge and more — every popular UNO house rule ranked by how much fun it actually adds to the game.',
    category: 'House Rules',
    readTime: '8 min read',
    date: '2026-07-28',
    excerpt: 'Some house rules make UNO unforgettable. Others just make games drag. We rank the most popular variants by how much chaos and fun they add per minute.',
  },
  {
    slug: 'uno-card-counting-and-odds',
    title: 'UNO Card Counting: The 108-Card Deck and Your Odds',
    description: 'Every card in the 108-card UNO deck, how many of each color and type, and the odds of drawing what you need. Simple counting habits that win more games.',
    category: 'Strategy',
    readTime: '9 min read',
    date: '2026-07-30',
    excerpt: 'The 108-card deck is completely knowable. Understanding what is left — and the real odds of drawing it — is the closest thing UNO has to a cheat code.',
  },
  {
    slug: 'best-uno-variants-for-big-groups',
    title: '8 Ways to Play UNO With Big Groups (5 to 20 Players)',
    description: 'Standard UNO drags with big groups. These eight formats and house-rule combinations keep 5, 10, or even 20 players engaged — including tips for double decks and teams.',
    category: 'Multiplayer',
    readTime: '8 min read',
    date: '2026-08-01',
    excerpt: 'Four players is easy. Fifteen is a different game. Here are eight formats — teams, elimination, speed rounds — that keep a huge table from grinding to a halt.',
  },
  {
    slug: 'uno-two-player-rules-and-strategy',
    title: 'UNO 2 Player Rules: How to Play With Two People',
    description: 'Yes, you can play UNO with 2 people. Deal 7 cards each, Reverse works like a Skip, and after a +2 or +4 you go again. Full two-player rules, strategy and free 1v1.',
    category: 'Rules',
    readTime: '7 min read',
    date: '2026-08-03',
    updated: '2026-12-22',
    excerpt: 'Two-player UNO is a duel, not a party. Reverse becomes Skip, bluffing disappears, and card counting gets brutally precise. Here is how to win one on one.',
  },
  {
    slug: 'common-uno-mistakes',
    title: '10 Common UNO Mistakes (and How to Stop Making Them)',
    description: 'From dumping high cards too early to forgetting to call UNO, these ten mistakes quietly cost you games. Learn to spot and fix each one, then play free online.',
    category: 'Strategy',
    readTime: '7 min read',
    date: '2026-08-05',
    excerpt: 'Most losses are self-inflicted. These ten habits — hoarding the wrong cards, blowing your +4 early, tunnel-visioning on your own hand — are fixable today.',
  },
  {
    slug: 'when-to-play-wild-cards',
    title: 'When to Play Wild and +4 Cards in UNO (Can You End on One?)',
    description: 'When to hold or play your UNO Wild and +4, how bluffing and challenges work, and whether you can end the game on a Wild Draw Four.',
    category: 'Strategy',
    readTime: '7 min read',
    date: '2026-08-07',
    updated: '2026-12-23',
    excerpt: 'A Wild Draw Four can swing a whole game — or be dead weight you played three turns too early. Here is a clear framework for when to hold and when to strike.',
  },
  {
    slug: 'uno-rules-for-beginners',
    title: 'UNO Rules for Beginners: How to Play Your First Game',
    description: 'New to UNO? This beginner-friendly guide walks you through setup, your turn, every card type, calling UNO, and winning — everything you need to play your first game with confidence.',
    category: 'Rules',
    readTime: '8 min read',
    date: '2026-08-28',
    excerpt: 'Never played UNO before, or teaching someone who hasn\'t? This is the friendliest possible walkthrough — from dealing the first hand to shouting "UNO" — with nothing assumed.',
  },
  {
    slug: 'what-uno-cards-mean',
    title: 'How Many Cards Are in an UNO Deck? All 108 Cards Explained',
    description: 'An UNO deck has 108 cards. See the full breakdown: 76 number cards, 8 Skips, 8 Reverses, 8 Draw Twos, 4 Wilds and 4 Wild Draw Fours, and what each card does.',
    category: 'Rules',
    readTime: '8 min read',
    date: '2026-08-31',
    updated: '2026-12-16',
    excerpt: 'The UNO deck has exactly 108 cards, and knowing what each one does — and how many exist — is the quiet foundation of every good decision you make at the table.',
  },
  {
    slug: 'history-of-uno',
    title: 'The History of UNO: From a Barbershop Table to a Billion Games',
    description: 'The story of UNO: how a barber invented it in 1971 to settle a family argument, sold it from his shop, and watched it grow into one of the best-selling card games on Earth.',
    category: 'Culture',
    readTime: '9 min read',
    date: '2026-09-02',
    excerpt: 'UNO began as a homemade deck a barber used to settle a rules argument with his son. Fifty years later it has sold hundreds of millions of copies. Here is how it happened.',
  },
  {
    slug: 'uno-flip-explained',
    title: 'UNO Flip Rules Explained: How the Double-Sided Deck Works',
    description: 'UNO Flip turns the whole deck double-sided, with a Light side and a brutal Dark side. Here is how the Flip card, Dark-side Draw Five and Skip Everyone, and the strategy all work.',
    category: 'Variants',
    readTime: '7 min read',
    date: '2026-09-04',
    excerpt: 'UNO Flip takes the game you know and gives every card a dark side. One Flip card swaps the entire deck to a nastier ruleset mid-game — here is how it all works.',
  },
];

const blogBySlug = new Map(BLOG_POSTS.map(p => [p.slug, p]));

// Blog index (grid of real articles, newest first)
router.get('/blog', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  const posts = [...BLOG_POSTS].sort((a, b) => b.date.localeCompare(a.date));
  renderPage(res, 'blog', {
    title: 'Play UNO Free Blog — Tips, Strategies & Guides',
    description: 'Original UNO strategy guides, house-rule breakdowns, and tips for winning more games. Learn to play better, then jump into a free online game.',
    canonical: `${base}/blog`,
    posts,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Blog",
      "name": "Play UNO Free Blog",
      "url": `${base}/blog`,
      "description": "UNO strategy guides, house-rule breakdowns, and tips.",
      "blogPost": posts.map(p => ({
        "@type": "BlogPosting",
        "headline": p.title,
        "description": p.description,
        "datePublished": p.date,
        "url": `${base}/blog/${p.slug}`,
        "author": { "@type": "Organization", "name": SITE_NAME },
      })),
    },
  });
});

// Individual blog article: /blog/<slug> → views/blog/<slug>.ejs
router.get('/blog/:slug', (req, res, next) => {
  const post = blogBySlug.get(req.params.slug);
  if (!post) return next(); // fall through to the 404 handler in index.js
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  const url = `${base}/blog/${post.slug}`;
  renderPage(res, `blog/${post.slug}`, {
    title: `${post.title} | Play UNO Free`,
    description: post.description,
    canonical: url,
    ogType: 'article',
    post,
    // "Read next" strip: the three most recent OTHER posts
    related: BLOG_POSTS.filter(p => p.slug !== post.slug)
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3),
    jsonLd: [
      {
        "@context": "https://schema.org", "@type": "Article",
        "headline": post.title,
        "description": post.description,
        "author": { "@type": "Organization", "name": SITE_NAME },
        "publisher": {
          "@type": "Organization", "name": SITE_NAME,
          "logo": { "@type": "ImageObject", "url": `${base}/images/icon-512.png` },
        },
        "datePublished": post.date,
        "dateModified": post.updated || post.date,
        "mainEntityOfPage": url,
        "articleSection": post.category,
      },
      {
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        "itemListElement": [
          { "@type": "ListItem", "position": 1, "name": "Home", "item": base },
          { "@type": "ListItem", "position": 2, "name": "Blog", "item": `${base}/blog` },
          { "@type": "ListItem", "position": 3, "name": post.title, "item": url },
        ],
      },
    ],
  });
});

// ── UNO Score Calculator (original interactive tool) ──
router.get('/uno-score-calculator', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  const url = `${base}/uno-score-calculator`;
  renderPage(res, 'uno-score-calculator', {
    title: 'UNO Score Calculator — Track Points & Play to 500 (Free)',
    description: 'Free UNO score calculator: add players, log each round, and play to 500. Supports official and "golf" scoring, shows a running total and the winner, plus a printable UNO score sheet.',
    canonical: url,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": "UNO Score Calculator",
        "url": url,
        "applicationCategory": "GameApplication",
        "operatingSystem": "Any (Web Browser)",
        "browserRequirements": "Requires JavaScript",
        "description": "Interactive UNO score keeper that tallies each round, tracks running totals, and declares the winner at 500 points. Includes a printable score sheet.",
        "offers": { "@type": "Offer", "price": "0", "priceCurrency": "USD" },
        "isAccessibleForFree": true,
        "publisher": { "@type": "Organization", "name": SITE_NAME },
      },
      {
        "@context": "https://schema.org",
        "@type": "HowTo",
        "name": "How to keep score in UNO",
        "description": "Score an UNO match to 500 points using the official rules.",
        "step": [
          { "@type": "HowToStep", "name": "Win the round", "text": "A round ends when one player plays their last card. Everyone else keeps the cards left in their hand." },
          { "@type": "HowToStep", "name": "Total the leftover cards", "text": "Number cards score their face value, action cards score 20 each, and Wild and Wild Draw Four score 50 each." },
          { "@type": "HowToStep", "name": "Score the winner", "text": "The player who went out scores the combined value of all the cards still in the other players' hands." },
          { "@type": "HowToStep", "name": "Play to 500", "text": "Add each round to the running total. The first player to reach 500 points wins the match." },
        ],
      },
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "name": "How many points do you play to in UNO?", "acceptedAnswer": { "@type": "Answer", "text": "The official target is 500 points. The first player to reach 500 across multiple rounds wins the match. Many groups shorten this to 200 or 300." } },
          { "@type": "Question", "name": "How much is a Wild card worth in UNO?", "acceptedAnswer": { "@type": "Answer", "text": "Both the Wild and the Wild Draw Four are worth 50 points each — the highest of any card." } },
          { "@type": "Question", "name": "Who adds up the points at the end of a round?", "acceptedAnswer": { "@type": "Answer", "text": "In the standard rules the round winner totals the value of the cards left in everyone else's hands and adds that to their score. In golf scoring, each player totals their own remaining cards." } },
        ],
      },
    ],
  });
});

// ── About ──
router.get('/about', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'about', {
    title: 'About Play UNO Free — The Best Free Browser-Based UNO Game',
    description: 'Learn about Play UNO Free, the 100% free browser-based multiplayer UNO game supporting up to 20 players.',
    canonical: `${base}/about`,
  });
});

// ── Contact ──
router.get('/contact', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'contact', {
    title: 'Contact Us — Play UNO Free',
    description: 'Get in touch with the Play UNO Free team. Report bugs, request features, or send business inquiries.',
    canonical: `${base}/contact`,
    noAds: true,
  });
});

// ── Privacy Policy ──
router.get('/privacy-policy', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'privacy-policy', {
    title: 'Privacy Policy — Play UNO Free',
    description: 'Play UNO Free privacy policy. Learn about data collection, cookies, and your rights.',
    canonical: `${base}/privacy-policy`,
    noAds: true,
  });
});

// ── Terms ──
router.get('/terms', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'terms', {
    title: 'Terms of Service — Play UNO Free',
    description: 'Play UNO Free terms of service. User conduct, intellectual property, and liability.',
    canonical: `${base}/terms`,
    noAds: true,
  });
});

// ── Cookie Policy ──
router.get('/cookie-policy', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  renderPage(res, 'cookie-policy', {
    title: 'Cookie Policy — Play UNO Free',
    description: 'Play UNO Free cookie policy. Essential, analytics, and advertising cookies explained.',
    canonical: `${base}/cookie-policy`,
    noAds: true,
  });
});

// ── ads.txt (Authorized Digital Sellers) ─────────────────────────────────────
// Declares Google as an authorized seller of this site's ad inventory; the
// publisher ID matches the AdSense loader in views/partials/head.ejs and
// public/index.html.
router.get('/ads.txt', (req, res) => {
  res.type('text/plain');
  res.send('google.com, pub-5274802993197394, DIRECT, f08c47fec0942fa0\n');
});

// ── robots.txt ──
router.get('/robots.txt', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  res.type('text/plain');
  res.send(`User-agent: *
Allow: /
Disallow: /play?room=*
Disallow: /api/

Sitemap: ${base}/sitemap.xml`);
});

// ── sitemap.xml ──
router.get('/sitemap.xml', (req, res) => {
  const base = res.locals.baseUrl || process.env.BASE_URL || 'https://playunofree.com';
  const pages = [
    { url: '/', changefreq: 'weekly', priority: '1.0' },
    { url: '/play', changefreq: 'monthly', priority: '0.9' },
    { url: '/rules', changefreq: 'monthly', priority: '0.8' },
    { url: '/how-to-play', changefreq: 'monthly', priority: '0.8' },
    { url: '/uno-no-mercy', changefreq: 'monthly', priority: '0.8' },
    { url: '/rules/stacking', changefreq: 'monthly', priority: '0.7', lastmod: '2026-12-21' },
    { url: '/house-rules', changefreq: 'monthly', priority: '0.7' },
    { url: '/game-modes', changefreq: 'monthly', priority: '0.7' },
    { url: '/uno-score-calculator', changefreq: 'monthly', priority: '0.7' },
    { url: '/faq', changefreq: 'monthly', priority: '0.7' },
    { url: '/20-player-uno', changefreq: 'monthly', priority: '0.7' },
    { url: '/multiplayer', changefreq: 'monthly', priority: '0.7' },
    { url: '/whats-new', changefreq: 'weekly', priority: '0.6', lastmod: '2026-10-28' },
    { url: '/blog', changefreq: 'weekly', priority: '0.7' },
    ...BLOG_POSTS.map(p => ({ url: `/blog/${p.slug}`, changefreq: 'monthly', priority: '0.6', lastmod: p.updated || p.date })),
    { url: '/about', changefreq: 'yearly', priority: '0.5' },
    { url: '/contact', changefreq: 'yearly', priority: '0.4' },
    { url: '/privacy-policy', changefreq: 'yearly', priority: '0.3' },
    { url: '/terms', changefreq: 'yearly', priority: '0.3' },
    { url: '/cookie-policy', changefreq: 'yearly', priority: '0.3' },
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map(p => `  <url>
    <loc>${base}${p.url}</loc>${p.lastmod ? `\n    <lastmod>${p.lastmod}</lastmod>` : ''}
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`).join('\n')}
</urlset>`;

  res.type('application/xml');
  res.send(xml);
});

// ── manifest.json ──
router.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Play UNO Free — Multiplayer Card Game',
    short_name: 'UNO Free',
    description: 'Play UNO free with up to 20 friends in your browser',
    start_url: '/play',
    display: 'standalone',
    background_color: '#05070d',
    theme_color: '#05070d',
    orientation: 'any',
    icons: [
      { src: '/images/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/images/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  });
});

module.exports = router;
