// ─── Friends (/api/friends) ───────────────────────────────────────────────────
// Signed-in only. Requests, accepts, and the friends leaderboard. Usernames
// are the handle players type; storage is User ids. Wins come from statsStore.
// ──────────────────────────────────────────────────────────────────────────────

const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { requireAuth, requireDb } = require('./auth');
const statsStore = require('../statsStore');

const MAX_FRIENDS = 100;
const MAX_OUTGOING = 30;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function idStr(id) {
  return id ? String(id) : '';
}

function list(user, key) {
  if (!Array.isArray(user[key])) user.set(key, []);
  return user[key];
}

function hasFriend(user, id) {
  return list(user, 'friends').some(x => idStr(x) === idStr(id));
}

function hasRequest(user, key, field, id) {
  return list(user, key).some(r => idStr(r[field]) === idStr(id));
}

async function findByUsername(username) {
  const name = String(username || '').trim().slice(0, 16);
  if (name.length < 2) return null;
  return User.findOne({ username: new RegExp('^' + escapeRe(name) + '$', 'i') });
}

async function namesFor(ids) {
  if (!ids.length) return [];
  const users = await User.find({ _id: { $in: ids } }).select('username').lean();
  const byId = new Map(users.map(u => [String(u._id), u.username]));
  return ids.map(id => byId.get(idStr(id))).filter(Boolean);
}

function statRow(name, uid, me) {
  const s = uid ? statsStore.peek(uid) : null;
  const week = statsStore.currentWeek();
  const weekly = s && s.weekly && s.weekly.week === week ? s.weekly : null;
  return {
    name,
    me: !!me,
    wins: s ? (s.wins || 0) : 0,
    gamesPlayed: s ? (s.gamesPlayed || 0) : 0,
    weeklyWins: weekly ? (weekly.wins || 0) : 0,
  };
}

async function leaderboardRows(user) {
  const ids = list(user, 'friends');
  const friends = ids.length
    ? await User.find({ _id: { $in: ids } }).select('username uid').lean()
    : [];
  const rows = [statRow(user.username, user.uid, true)];
  for (const f of friends) rows.push(statRow(f.username, f.uid, false));
  rows.sort((a, b) => b.wins - a.wins || a.gamesPlayed - b.gamesPlayed || a.name.localeCompare(b.name));
  return rows;
}

router.get('/', requireDb, requireAuth, async (req, res) => {
  try {
    const me = req.user;
    const [incoming, outgoing, board] = await Promise.all([
      namesFor(list(me, 'requestsIn').map(r => r.from)),
      namesFor(list(me, 'requestsOut').map(r => r.to)),
      leaderboardRows(me),
    ]);
    res.json({ success: true, incoming, outgoing, board });
  } catch (err) {
    console.error('[friends] list failed:', err.message);
    res.status(500).json({ error: 'Could not load friends' });
  }
});

router.get('/leaderboard', requireDb, requireAuth, async (req, res) => {
  try {
    res.json({ success: true, rows: await leaderboardRows(req.user) });
  } catch (err) {
    console.error('[friends] leaderboard failed:', err.message);
    res.status(500).json({ error: 'Could not load the friends leaderboard' });
  }
});

router.get('/search', requireDb, requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 16);
    if (q.length < 2) return res.json({ success: true, results: [] });
    const me = req.user;
    const users = await User.find({
      username: new RegExp('^' + escapeRe(q), 'i'),
      _id: { $ne: me._id },
    }).select('username').limit(8).lean();
    const friendIds = new Set(list(me, 'friends').map(idStr));
    const outIds = new Set(list(me, 'requestsOut').map(r => idStr(r.to)));
    const inIds = new Set(list(me, 'requestsIn').map(r => idStr(r.from)));
    res.json({
      success: true,
      results: users.map(u => ({
        username: u.username,
        state: friendIds.has(String(u._id)) ? 'friend'
          : outIds.has(String(u._id)) ? 'outgoing'
          : inIds.has(String(u._id)) ? 'incoming'
          : 'none',
      })),
    });
  } catch (err) {
    console.error('[friends] search failed:', err.message);
    res.status(500).json({ error: 'Search failed' });
  }
});

router.post('/', requireDb, requireAuth, async (req, res) => {
  try {
    const action = String((req.body && req.body.action) || '');
    const me = req.user;
    const target = await findByUsername(req.body && req.body.username);
    if (!target) return res.status(404).json({ error: 'No player with that name' });
    if (idStr(target._id) === idStr(me._id)) {
      return res.status(400).json({ error: 'That one is you' });
    }

    if (action === 'request') {
      if (hasFriend(me, target._id)) return res.status(400).json({ error: 'You are already friends' });
      if (hasRequest(me, 'requestsOut', 'to', target._id)) {
        return res.status(400).json({ error: 'Request already sent' });
      }
      // They already asked you — accept instead of leaving two requests.
      if (hasRequest(me, 'requestsIn', 'from', target._id)) {
        req.body.action = 'accept';
      } else {
        if (list(me, 'friends').length >= MAX_FRIENDS || list(target, 'friends').length >= MAX_FRIENDS) {
          return res.status(400).json({ error: 'Friend list is full' });
        }
        if (list(me, 'requestsOut').length >= MAX_OUTGOING) {
          return res.status(400).json({ error: 'Too many pending requests' });
        }
        list(me, 'requestsOut').push({ to: target._id, at: new Date() });
        list(target, 'requestsIn').push({ from: me._id, at: new Date() });
        await me.save();
        await target.save();
        return res.json({ success: true, state: 'outgoing' });
      }
    }

    if (req.body.action === 'accept') {
      if (!hasRequest(me, 'requestsIn', 'from', target._id)) {
        return res.status(400).json({ error: 'No request from that player' });
      }
      if (list(me, 'friends').length >= MAX_FRIENDS || list(target, 'friends').length >= MAX_FRIENDS) {
        return res.status(400).json({ error: 'Friend list is full' });
      }
      if (!hasFriend(me, target._id)) list(me, 'friends').push(target._id);
      if (!hasFriend(target, me._id)) list(target, 'friends').push(me._id);
      me.requestsIn = list(me, 'requestsIn').filter(r => idStr(r.from) !== idStr(target._id));
      target.requestsOut = list(target, 'requestsOut').filter(r => idStr(r.to) !== idStr(me._id));
      me.requestsOut = list(me, 'requestsOut').filter(r => idStr(r.to) !== idStr(target._id));
      target.requestsIn = list(target, 'requestsIn').filter(r => idStr(r.from) !== idStr(me._id));
      await me.save();
      await target.save();
      return res.json({ success: true, state: 'friend' });
    }

    if (action === 'decline' || action === 'cancel') {
      me.requestsIn = list(me, 'requestsIn').filter(r => idStr(r.from) !== idStr(target._id));
      me.requestsOut = list(me, 'requestsOut').filter(r => idStr(r.to) !== idStr(target._id));
      target.requestsOut = list(target, 'requestsOut').filter(r => idStr(r.to) !== idStr(me._id));
      target.requestsIn = list(target, 'requestsIn').filter(r => idStr(r.from) !== idStr(me._id));
      await me.save();
      await target.save();
      return res.json({ success: true });
    }

    if (action === 'remove') {
      me.friends = list(me, 'friends').filter(id => idStr(id) !== idStr(target._id));
      target.friends = list(target, 'friends').filter(id => idStr(id) !== idStr(me._id));
      await me.save();
      await target.save();
      return res.json({ success: true });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('[friends] update failed:', err.message);
    res.status(500).json({ error: 'Could not update friends' });
  }
});

module.exports = router;
