// ─── Analytics API Routes ─────────────────────────────────────────────────────
// RESTful endpoints for filtered analytics data with pagination and search.
// Powers the enhanced admin dashboard's interactive filters.
// ──────────────────────────────────────────────────────────────────────────────

const express = require('express');
const router = express.Router();
const Visit = require('../models/Visit');
const User = require('../models/User');
const GameHistory = require('../models/GameHistory');
const CoinLedger = require('../models/CoinLedger');
const Payment = require('../models/Payment');


// Middleware: verify admin key
function requireAdminKey(req, res, next) {
  const key = process.env.ADMIN_KEY;
  const provided = req.query.key || req.headers['x-admin-key'];
  if (!key || provided !== key) {
    return res.status(404).json({ error: 'Not found' });
  }
  next();
}

router.use(requireAdminKey);

// GET /api/analytics/visits - Paginated visits with filters
router.get('/visits', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 25;
    const skip = (page - 1) * limit;

    // Build filter query
    const filter = { isBot: false };

    // Time range filter
    const timeRange = req.query.timeRange || '7d';
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    if (timeRange === 'today') {
      filter.ts = { $gte: new Date(new Date().setHours(0, 0, 0, 0)) };
    } else if (timeRange === '7d') {
      filter.ts = { $gte: new Date(now - 7 * dayMs) };
    } else if (timeRange === '30d') {
      filter.ts = { $gte: new Date(now - 30 * dayMs) };
    } else if (timeRange === '90d') {
      filter.ts = { $gte: new Date(now - 90 * dayMs) };
    }

    // Device filter
    if (req.query.device && req.query.device !== 'all') {
      filter.device = req.query.device;
    }

    // Country filter
    if (req.query.country && req.query.country !== 'all') {
      filter.country = req.query.country;
    }

    // Path search
    if (req.query.pathSearch) {
      filter.path = { $regex: req.query.pathSearch, $options: 'i' };
    }

    const [visits, total] = await Promise.all([
      Visit.find(filter)
        .sort({ ts: -1 })
        .skip(skip)
        .limit(limit)
        .select('path ip country city device referer ts playerName playerUid')
        .lean(),
      Visit.countDocuments(filter),
    ]);

    res.json({
      visits,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    console.error('[analytics-api] visits failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// GET /api/analytics/summary - Aggregate stats for current filters
router.get('/summary', async (req, res) => {
  try {
    const filter = { isBot: false };

    // Time range
    const timeRange = req.query.timeRange || '7d';
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    if (timeRange === 'today') {
      filter.ts = { $gte: new Date(new Date().setHours(0, 0, 0, 0)) };
    } else if (timeRange === '7d') {
      filter.ts = { $gte: new Date(now - 7 * dayMs) };
    } else if (timeRange === '30d') {
      filter.ts = { $gte: new Date(now - 30 * dayMs) };
    } else if (timeRange === '90d') {
      filter.ts = { $gte: new Date(now - 90 * dayMs) };
    }

    // Device filter
    if (req.query.device && req.query.device !== 'all') {
      filter.device = req.query.device;
    }

    // Country filter
    if (req.query.country && req.query.country !== 'all') {
      filter.country = req.query.country;
    }

    const [totalVisits, uniqueVisitors, topPages, topCountries, devices] = await Promise.all([
      Visit.countDocuments(filter),
      Visit.distinct('sessionKey', filter).then(a => a.length),
      Visit.aggregate([
        { $match: filter },
        { $group: { _id: '$path', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),
      Visit.aggregate([
        { $match: { ...filter, country: { $ne: null } } },
        { $group: { _id: '$country', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),
      Visit.aggregate([
        { $match: filter },
        { $group: { _id: '$device', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
    ]);

    res.json({
      totalVisits,
      uniqueVisitors,
      topPages,
      topCountries,
      devices,
    });
  } catch (err) {
    console.error('[analytics-api] summary failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// GET /api/analytics/timeseries - Daily/hourly breakdown
router.get('/timeseries', async (req, res) => {
  try {
    const filter = { isBot: false };
    const granularity = req.query.granularity || 'daily'; // 'hourly' or 'daily'
    const days = parseInt(req.query.days) || 14;

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    filter.ts = { $gte: new Date(now - days * dayMs) };

    // Device/country filters
    if (req.query.device && req.query.device !== 'all') {
      filter.device = req.query.device;
    }
    if (req.query.country && req.query.country !== 'all') {
      filter.country = req.query.country;
    }

    const format = granularity === 'hourly' ? '%Y-%m-%d %H:00' : '%Y-%m-%d';

    const data = await Visit.aggregate([
      { $match: filter },
      { $group: {
        _id: { $dateToString: { format, date: '$ts' } },
        count: { $sum: 1 },
        uniqueVisitors: { $addToSet: '$sessionKey' },
      }},
      { $project: {
        _id: 1,
        count: 1,
        uniqueVisitors: { $size: '$uniqueVisitors' },
      }},
      { $sort: { _id: 1 } },
    ]);

    res.json({ data, granularity });
  } catch (err) {
    console.error('[analytics-api] timeseries failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// GET /api/analytics/geo - Geographic breakdown with lat/lng for map
router.get('/geo', async (req, res) => {
  try {
    const filter = { isBot: false };

    // Time range
    const timeRange = req.query.timeRange || '30d';
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    if (timeRange === '7d') {
      filter.ts = { $gte: new Date(now - 7 * dayMs) };
    } else if (timeRange === '30d') {
      filter.ts = { $gte: new Date(now - 30 * dayMs) };
    } else if (timeRange === '90d') {
      filter.ts = { $gte: new Date(now - 90 * dayMs) };
    }

    const countries = await Visit.aggregate([
      { $match: { ...filter, country: { $ne: null } } },
      { $group: {
        _id: { country: '$country', city: '$city' },
        count: { $sum: 1 },
      }},
      { $sort: { count: -1 } },
      { $limit: 50 },
    ]);

    res.json({ countries });
  } catch (err) {
    console.error('[analytics-api] geo failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// GET /api/analytics/paths - Path performance with metrics
router.get('/paths', async (req, res) => {
  try {
    const filter = { isBot: false };
    const timeRange = req.query.timeRange || '30d';
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    if (timeRange === '7d') {
      filter.ts = { $gte: new Date(now - 7 * dayMs) };
    } else if (timeRange === '30d') {
      filter.ts = { $gte: new Date(now - 30 * dayMs) };
    }

    const paths = await Visit.aggregate([
      { $match: filter },
      { $group: {
        _id: '$path',
        visits: { $sum: 1 },
        uniqueVisitors: { $addToSet: '$sessionKey' },
        devices: { $addToSet: '$device' },
      }},
      { $project: {
        path: '$_id',
        visits: 1,
        uniqueVisitors: { $size: '$uniqueVisitors' },
        deviceCount: { $size: '$devices' },
      }},
      { $sort: { visits: -1 } },
      { $limit: 20 },
    ]);

    res.json({ paths });
  } catch (err) {
    console.error('[analytics-api] paths failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// ─── Shared helpers for the admin dashboard sections ─────────────────────────
const DAY = 24 * 60 * 60 * 1000;
const esc = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clampInt = (v, d, min, max) => Math.min(max, Math.max(min, parseInt(v, 10) || d));
function sinceFor(range) {
  if (range === 'today') return new Date(new Date().setHours(0, 0, 0, 0));
  const days = { '7d': 7, '30d': 30, '90d': 90 }[range];
  return days ? new Date(Date.now() - days * DAY) : null;
}

// GET /api/analytics/games — every finished game, filterable + paginated
router.get('/games', async (req, res) => {
  try {
    const q = req.query;
    const page = clampInt(q.page, 1, 1, 1e6);
    const limit = clampInt(q.limit, 25, 5, 100);
    const match = {};
    const since = sinceFor(q.range || 'all');
    if (since) match.ts = { $gte: since };
    if (q.visibility === 'private') match.isPrivate = true;
    if (q.visibility === 'public') match.isPrivate = false;
    if (q.winner === 'human') match.winnerIsBot = false;
    if (q.winner === 'bot') match.winnerIsBot = true;
    if (q.bots === 'yes') match.botCount = { $gt: 0 };
    if (q.bots === 'no') match.botCount = 0;
    const rules = String(q.rules || '').split(',').filter(Boolean);
    if (rules.length) match.rules = { $all: rules };
    if (q.noRules === '1') match.rules = { $size: 0 };
    if (q.search) {
      const rx = new RegExp(esc(String(q.search).trim()), 'i');
      match.$or = [{ roomCode: rx }, { winnerName: rx }, { 'players.nickname': rx }];
    }
    const minP = parseInt(q.minPlayers, 10), maxP = parseInt(q.maxPlayers, 10);
    const minM = parseFloat(q.minMinutes), maxM = parseFloat(q.maxMinutes);
    const post = {};
    if (minP) post.$gte = minP;
    if (maxP) post.$lte = maxP;
    const dur = {};
    if (minM) dur.$gte = minM * 60000;
    if (maxM) dur.$lte = maxM * 60000;

    const sortMap = {
      newest: { ts: -1 }, oldest: { ts: 1 },
      longest: { durationMs: -1 }, shortest: { durationMs: 1 },
      players: { playerCount: -1, ts: -1 },
    };
    const pipe = [{ $match: match },
      { $addFields: { playerCount: { $add: ['$humanCount', '$botCount'] } } }];
    const post2 = {};
    if (Object.keys(post).length) post2.playerCount = post;
    if (Object.keys(dur).length) post2.durationMs = dur;
    if (Object.keys(post2).length) pipe.push({ $match: post2 });

    const [out] = await GameHistory.aggregate([...pipe, { $facet: {
      rows: [{ $sort: sortMap[q.sort] || sortMap.newest }, { $skip: (page - 1) * limit }, { $limit: limit }],
      stats: [{ $group: {
        _id: null, total: { $sum: 1 }, avgDuration: { $avg: '$durationMs' },
        avgPlayers: { $avg: '$playerCount' }, maxPlayers: { $max: '$playerCount' },
        humanWins: { $sum: { $cond: ['$winnerIsBot', 0, 1] } },
        botWins: { $sum: { $cond: ['$winnerIsBot', 1, 0] } },
        privateGames: { $sum: { $cond: ['$isPrivate', 1, 0] } },
        withBots: { $sum: { $cond: [{ $gt: ['$botCount', 0] }, 1, 0] } },
        totalMs: { $sum: '$durationMs' },
      } }],
      rules: [{ $unwind: '$rules' }, { $group: { _id: '$rules', count: { $sum: 1 } } }, { $sort: { count: -1 } }],
      topWinners: [{ $match: { winnerIsBot: false } },
        { $group: { _id: '$winnerName', wins: { $sum: 1 } } }, { $sort: { wins: -1 } }, { $limit: 5 }],
      perDay: [{ $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$ts' } }, count: { $sum: 1 } } },
        { $sort: { _id: -1 } }, { $limit: 30 }, { $sort: { _id: 1 } }],
    } }]);
    const st = (out.stats && out.stats[0]) || { total: 0 };
    res.json({
      games: out.rows, stats: st, rules: out.rules, topWinners: out.topWinners, perDay: out.perDay,
      pagination: { page, limit, total: st.total, totalPages: Math.max(1, Math.ceil(st.total / limit)) },
    });
  } catch (err) {
    console.error('[analytics-api] games failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// Users joined with their progression (coins/XP/level/VIP) + lifetime stats
function userPipeline(q) {
  const now = Date.now();
  const match = {};
  if (q.search) {
    const rx = new RegExp(esc(String(q.search).trim()), 'i');
    match.$or = [{ username: rx }, { email: rx }, { uid: rx }];
  }
  if (q.provider === 'google') match.googleId = { $exists: true, $ne: null };
  if (q.provider === 'password') match.$and = [{ $or: [{ googleId: { $exists: false } }, { googleId: null }] }];
  const joined = sinceFor(q.joined || 'all');
  if (joined) match.createdAt = { $gte: joined };
  const active = sinceFor(q.active || 'all');
  if (active) match.lastLoginAt = { $gte: active };

  const post = {};
  if (q.vip === 'yes') post.isVip = true;
  if (q.vip === 'no') post.isVip = false;
  if (q.hasProgress === 'yes') post.hasProgress = true;
  if (q.hasProgress === 'no') post.hasProgress = false;
  if (parseInt(q.minCoins, 10)) post.coins = { $gte: parseInt(q.minCoins, 10) };
  if (parseInt(q.minLevel, 10)) post.level = { $gte: parseInt(q.minLevel, 10) };
  if (parseInt(q.minGames, 10)) post.games = { $gte: parseInt(q.minGames, 10) };

  const pipe = [
    { $match: match },
    { $lookup: { from: 'playerprogresses', localField: 'uid', foreignField: 'uid', as: 'pp' } },
    { $addFields: { pp: { $arrayElemAt: ['$pp', 0] } } },
    { $addFields: {
      hasProgress: { $cond: [{ $ifNull: ['$pp', false] }, true, false] },
      coins: { $ifNull: ['$pp.progress.coins', 0] },
      level: { $ifNull: ['$pp.progress.level', 1] },
      xp: { $ifNull: ['$pp.progress.xp', 0] },
      streak: { $ifNull: ['$pp.progress.streak', 0] },
      seasonXp: { $ifNull: ['$pp.progress.season.xp', 0] },
      isVip: { $and: [{ $eq: [{ $ifNull: ['$pp.progress.vip.active', false] }, true] },
        { $gt: [{ $ifNull: ['$pp.progress.vip.expiresAt', 0] }, now] }] },
      vipExpires: { $ifNull: ['$pp.progress.vip.expiresAt', 0] },
      games: { $ifNull: ['$pp.stats.gamesPlayed', '$gamesPlayed'] },
      wins: { $ifNull: ['$pp.stats.wins', '$wins'] },
      achievements: { $size: { $ifNull: ['$pp.stats.achievements', []] } },
      items: { $size: { $ifNull: ['$pp.progress.inventory', []] } },
      referrals: { $size: { $ifNull: ['$pp.progress.referral.referredUids', []] } },
      lastSeen: { $ifNull: ['$pp.stats.lastSeen', null] },
      progressUpdated: '$pp.updatedAt',
    } },
  ];
  if (Object.keys(post).length) pipe.push({ $match: post });
  return pipe;
}

// GET /api/analytics/users — registered accounts with coins & progress
router.get('/users', async (req, res) => {
  try {
    const q = req.query;
    const page = clampInt(q.page, 1, 1, 1e6);
    const limit = clampInt(q.limit, 25, 5, 100);
    const sortMap = {
      newest: { createdAt: -1 }, oldest: { createdAt: 1 }, login: { lastLoginAt: -1 },
      coins: { coins: -1 }, level: { level: -1, xp: -1 }, wins: { wins: -1 },
      games: { games: -1 }, achievements: { achievements: -1 }, name: { username: 1 },
    };
    const [out] = await User.aggregate([...userPipeline(q), { $facet: {
      rows: [
        { $sort: { ...(sortMap[q.sort] || sortMap.newest), _id: -1 } },
        { $skip: (page - 1) * limit }, { $limit: limit },
        { $project: { password: 0, resetTokenHash: 0, resetTokenExpires: 0, pp: 0, googlePicture: 0 } },
      ],
      stats: [{ $group: { _id: null, total: { $sum: 1 }, coins: { $sum: '$coins' }, vip: { $sum: { $cond: ['$isVip', 1, 0] } },
        avgLevel: { $avg: '$level' }, games: { $sum: '$games' }, wins: { $sum: '$wins' } } }],
    } }]);
    const st = (out.stats && out.stats[0]) || { total: 0 };
    res.json({ users: out.rows, stats: st,
      pagination: { page, limit, total: st.total, totalPages: Math.max(1, Math.ceil(st.total / limit)) } });
  } catch (err) {
    console.error('[analytics-api] users failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// GET /api/analytics/users/:id — full profile: progress, stats, ledger, payments
router.get('/users/:id', async (req, res) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(400).json({ error: 'Bad id' });
    const user = await User.findById(req.params.id).select('-password -resetTokenHash -resetTokenExpires').lean();
    if (!user) return res.status(404).json({ error: 'Not found' });
    const PlayerProgress = require('../models/PlayerProgress');
    const [pp, ledger, payments, earnedSpent] = await Promise.all([
      user.uid ? PlayerProgress.findOne({ uid: user.uid }).lean() : null,
      user.uid ? CoinLedger.find({ uid: user.uid }).sort({ createdAt: -1 }).limit(50).lean() : [],
      user.uid ? Payment.find({ uid: user.uid }).sort({ createdAt: -1 }).limit(20).lean() : [],
      user.uid ? CoinLedger.aggregate([{ $match: { uid: user.uid } },
        { $group: { _id: { $cond: [{ $gt: ['$delta', 0] }, 'earned', 'spent'] }, total: { $sum: '$delta' }, n: { $sum: 1 } } }]) : [],
    ]);
    res.json({ user, progress: pp && pp.progress, stats: pp && pp.stats, ledger, payments, earnedSpent,
      progressUpdated: pp && pp.updatedAt });
  } catch (err) {
    console.error('[analytics-api] user detail failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

// GET /api/analytics/economy — coins in circulation, flows by reason, revenue
router.get('/economy', async (req, res) => {
  try {
    const PlayerProgress = require('../models/PlayerProgress');
    const days = clampInt(req.query.days, 30, 1, 365);
    const since = new Date(Date.now() - days * DAY);
    const [supply, flows, daily, payments, signups, top] = await Promise.all([
      PlayerProgress.aggregate([{ $group: { _id: null, players: { $sum: 1 },
        coins: { $sum: { $ifNull: ['$progress.coins', 0] } }, avg: { $avg: { $ifNull: ['$progress.coins', 0] } },
        max: { $max: { $ifNull: ['$progress.coins', 0] } }, avgLevel: { $avg: { $ifNull: ['$progress.level', 1] } } } }]),
      CoinLedger.aggregate([{ $match: { createdAt: { $gte: since } } },
        { $group: { _id: '$reason', earned: { $sum: { $cond: [{ $gt: ['$delta', 0] }, '$delta', 0] } },
          spent: { $sum: { $cond: [{ $lt: ['$delta', 0] }, '$delta', 0] } }, n: { $sum: 1 } } },
        { $sort: { earned: -1 } }]),
      CoinLedger.aggregate([{ $match: { createdAt: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          earned: { $sum: { $cond: [{ $gt: ['$delta', 0] }, '$delta', 0] } },
          spent: { $sum: { $cond: [{ $lt: ['$delta', 0] }, '$delta', 0] } } } }, { $sort: { _id: 1 } }]),
      Payment.aggregate([{ $match: { status: 'paid' } },
        { $group: { _id: '$sku', n: { $sum: 1 }, amount: { $sum: '$amount' }, last: { $max: '$createdAt' } } }, { $sort: { amount: -1 } }]),
      User.aggregate([{ $match: { createdAt: { $gte: new Date(Date.now() - 30 * DAY) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
      PlayerProgress.find({ 'progress.coins': { $gt: 0 } }).sort({ 'progress.coins': -1 }).limit(10)
        .select('uid name progress.coins progress.level').lean(),
    ]);
    const users = await User.countDocuments();
    res.json({ days, supply: supply[0] || {}, flows, daily, payments, signups, top, users,
      usersNew7d: await User.countDocuments({ createdAt: { $gte: new Date(Date.now() - 7 * DAY) } }),
      usersActive7d: await User.countDocuments({ lastLoginAt: { $gte: new Date(Date.now() - 7 * DAY) } }) });
  } catch (err) {
    console.error('[analytics-api] economy failed:', err.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

module.exports = router;
