// ─── Visit Analytics ──────────────────────────────────────────────────────────
// Records every real page navigation (never assets, socket.io, or API calls)
// with IP, geo (offline via geoip-lite), referrer, UTM source, device class,
// and language. Writes are fire-and-forget: analytics must never add latency
// or errors to a page load. Dashboard aggregations feed /admin/analytics.
// ──────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const geoip = require('geoip-lite');
const Visit = require('./models/Visit');
const { dbReady } = require('./db');

const BOT_RE = /bot|crawler|spider|crawling|facebookexternalhit|whatsapp|telegram|slackbot|discordbot|preview|curl|wget|python-requests|headless/i;
const SKIP_PREFIX = ['/socket.io', '/.well-known', '/api', '/admin', '/og/', '/images/', '/css/', '/assets/', '/fonts/'];

function classifyDevice(ua) {
  if (!ua) return 'unknown';
  if (BOT_RE.test(ua)) return 'bot';
  if (/ipad|tablet/i.test(ua)) return 'tablet';
  if (/mobile|android|iphone/i.test(ua)) return 'mobile';
  return 'desktop';
}

function clientIp(req) {
  // trust proxy is enabled, so req.ip already honors X-Forwarded-For;
  // Cloudflare's CF-Connecting-IP is the most reliable when present.
  return req.headers['cf-connecting-ip'] || req.ip || '';
}

// Read one cookie from the raw header (no cookie-parser dependency). Cookies are
// sent automatically on page navigations, so the client tags itself by writing
// uno_player (display name) and uno_pid (stats uid) — see setPlayerCookie() in main.js.
function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1).trim()) || null; }
      catch { return part.slice(eq + 1).trim() || null; }
    }
  }
  return null;
}

// ── Middleware: record the page view, never block the request ──
function middleware(req, res, next) {
  // Capture the FULL path before handing off. Express rewrites req.url/req.path
  // while a mounted sub-router runs (e.g. /api/progress/meta becomes /meta), and
  // the handlers are synchronous, so reading req.path after next() logged API
  // calls as page views of "/", "/meta", "/me", "/config", "/wallet".
  const p = ((req.originalUrl || req.url || '/').split('?')[0]) || '/';
  const method = req.method;
  next(); // respond first — tracking is entirely out-of-band

  try {
    if (method !== 'GET') return;
    if (SKIP_PREFIX.some(pre => p.startsWith(pre))) return;
    if (/\.[a-z0-9]{2,5}$/i.test(p) && p !== '/play') return; // static files (.js/.css/.png/…)
    if (!dbReady()) return;

    // Only count requests that actually served a page: 404s are scanner probes
    // (/etc/passwd, /.git/config, …), not visitors.
    res.once('finish', () => {
      if (res.statusCode >= 400) return;
      try {
        const ua = req.headers['user-agent'] || '';
        const ip = clientIp(req);
        const geo = ip ? geoip.lookup(ip) : null;
        const referer = req.headers.referer || '';
        const day = new Date().toISOString().slice(0, 10);
        const playerName = (readCookie(req, 'uno_player') || '').slice(0, 40) || null;
        const playerUid = (readCookie(req, 'uno_pid') || '').slice(0, 64) || null;

        Visit.create({
          path: p,
          ip,
          country: geo ? geo.country : null,
          region: geo ? geo.region : null,
          city: geo ? geo.city : null,
          playerName,
          playerUid,
          referer: referer.slice(0, 300),
          utmSource: (req.query.utm_source || '').toString().slice(0, 60) || null,
          userAgent: ua.slice(0, 300),
          device: classifyDevice(ua),
          language: (req.headers['accept-language'] || '').split(',')[0].slice(0, 12) || null,
          isBot: BOT_RE.test(ua),
          sessionKey: crypto.createHash('sha256').update(`${ip}|${ua}|${day}`).digest('hex').slice(0, 16),
        }).catch(() => { /* analytics never throws at the visitor */ });
      } catch { /* analytics never throws at the visitor */ }
    });
  } catch { /* ditto */ }
}

// ── Dashboard aggregations ──
async function getDashboard() {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const since = (days) => new Date(now - days * dayMs);
  const startOfToday = new Date(new Date().setHours(0, 0, 0, 0));
  const human = { isBot: false }; // headline numbers exclude crawlers

  const [
    visitsToday, visits7d, visits30d, visitsAll,
    uniqToday, uniq7d, uniq30d,
    botHits30d,
    topPages, topCountries, topCities, topReferrers, devices, daily, recent,
    botVisits, hourly, pathsByDevice, bounceRate,
  ] = await Promise.all([
    Visit.countDocuments({ ...human, ts: { $gte: startOfToday } }),
    Visit.countDocuments({ ...human, ts: { $gte: since(7) } }),
    Visit.countDocuments({ ...human, ts: { $gte: since(30) } }),
    Visit.countDocuments(human),
    Visit.distinct('sessionKey', { ...human, ts: { $gte: startOfToday } }).then(a => a.length),
    Visit.distinct('sessionKey', { ...human, ts: { $gte: since(7) } }).then(a => a.length),
    Visit.distinct('sessionKey', { ...human, ts: { $gte: since(30) } }).then(a => a.length),
    Visit.countDocuments({ isBot: true, ts: { $gte: since(30) } }),
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) } } },
      { $group: { _id: '$path', count: { $sum: 1 } } },
      { $sort: { count: -1 } }, { $limit: 20 },
    ]),
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) }, country: { $ne: null } } },
      { $group: { _id: '$country', count: { $sum: 1 } } },
      { $sort: { count: -1 } }, { $limit: 15 },
    ]),
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) }, city: { $nin: [null, ''] } } },
      { $group: { _id: { city: '$city', country: '$country' }, count: { $sum: 1 } } },
      { $sort: { count: -1 } }, { $limit: 15 },
    ]),
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) }, referer: { $nin: [null, ''] } } },
      // Group referrers by host so google.com/search?q=1 and ?q=2 collapse
      { $project: { host: { $arrayElemAt: [{ $split: [{ $arrayElemAt: [{ $split: ['$referer', '//'] }, 1] }, '/'] }, 0] } } },
      { $match: { host: { $nin: [null, '', 'playunofree.com', 'www.playunofree.com'] } } },
      { $group: { _id: '$host', count: { $sum: 1 } } },
      { $sort: { count: -1 } }, { $limit: 15 },
    ]),
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) } } },
      { $group: { _id: '$device', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(14) } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$ts' } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Visit.find(human).sort({ ts: -1 }).limit(500)
      .select('path ip country city device referer ts isBot playerName playerUid').lean(),
    // Also fetch bot visits separately
    Visit.find({ isBot: true }).sort({ ts: -1 }).limit(50)
      .select('path ip country city device referer ts isBot playerName playerUid').lean(),
    // Hourly breakdown for today
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: startOfToday } } },
      { $group: { _id: { $hour: '$ts' }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    // Top paths by device type
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) } } },
      { $group: { _id: { path: '$path', device: '$device' }, count: { $sum: 1 } } },
      { $sort: { count: -1 } }, { $limit: 30 },
    ]),
    // Simple bounce rate approximation: sessions with only 1 page view
    Visit.aggregate([
      { $match: { ...human, ts: { $gte: since(30) } } },
      { $group: { _id: '$sessionKey', pageViews: { $sum: 1 } } },
      { $group: {
        _id: null,
        totalSessions: { $sum: 1 },
        bouncedSessions: { $sum: { $cond: [{ $eq: ['$pageViews', 1] }, 1, 0] } }
      }},
    ]).then(result => result[0] || { totalSessions: 0, bouncedSessions: 0 }),
  ]);

  return {
    totals: {
      visitsToday, visits7d, visits30d, visitsAll,
      uniqToday, uniq7d, uniq30d, botHits30d,
      bounceRate: bounceRate.totalSessions > 0
        ? Math.round((bounceRate.bouncedSessions / bounceRate.totalSessions) * 100)
        : 0
    },
    topPages, topCountries, topCities, topReferrers, devices, daily, recent,
    hourly, pathsByDevice,
    botVisits: botVisits || [],
  };
}

module.exports = { middleware, getDashboard };
