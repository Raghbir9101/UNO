// ─── Progress / Economy API ───────────────────────────────────────────────────
// Coins / XP / level / daily login / challenges / store / wheel / referrals /
// gifting / season. Rewards and the store are for signed-in players only: every
// route below except /meta and /guest requires a verified account, and the uid
// always comes from that account — never from the request body. Guests still
// bank coins from matches on their anonymous uid; those are merged into the
// account on sign-in (cloudSync.mergeLocalInto).
// All grants are computed server-side by the rewards engine; the client only
// displays and requests. Real-money purchases live in routes/payments.js.
// ──────────────────────────────────────────────────────────────────────────────

const express = require('express');
const router = express.Router();
const rewardsEngine = require('../rewards/engine');
const cloudSync = require('../cloudSync');
const config = require('../rewards/config');
const { requireAuth, requireDb } = require('./auth');

const UID_RE = /^[\w-]{8,64}$/;

function cleanUid(uid) {
  return (typeof uid === 'string' && UID_RE.test(uid)) ? uid : null;
}

// Signed-in gate: sets req.uid to the account's progress identity
const signedIn = [requireDb, requireAuth, (req, res, next) => {
  const uid = cleanUid(req.user && req.user.uid);
  if (!uid) return res.status(400).json({ error: 'Your account has no progress yet — play a game first' });
  req.uid = uid;
  next();
}];

// Client bootstrap: which ad/payment integrations are live on this server.
// No uid needed; the client caches it. When GAM/Razorpay aren't configured the
// client shows a safe dev placeholder (ads) / hides real-money tiles (payments).
router.get('/meta', (req, res) => {
  res.json({
    success: true,
    ads: {
      enabled: !!(process.env.GAM_NETWORK_CODE && process.env.GAM_REWARDED_AD_UNIT),
      network: process.env.GAM_NETWORK_CODE || null,
      rewardedUnit: process.env.GAM_REWARDED_AD_UNIT || null,
    },
    payments: {
      enabled: !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
      keyId: process.env.RAZORPAY_KEY_ID || null,
      currency: config.CURRENCY,
      coinPacks: config.COIN_PACKS,
      vipPacks: config.VIP_PASS,
    },
  });
});

// Signed-out lobby teasers: unclaimed match coins, level, today's deal.
router.get('/guest', (req, res) => {
  res.json({ success: true, ...rewardsEngine.guestView(cleanUid(req.query.uid)) });
});

// Full progress view: chip data + rewards modal + store + wheel + referral in
// one call. Hydrate-on-miss first so a balance that only lives in Mongo (after
// a redeploy or on a fresh server) is restored before we read it.
router.get('/', signedIn, async (req, res) => {
  try { await cloudSync.ensureHydrated(req.uid); } catch { /* non-fatal */ }
  res.json({ success: true, ...rewardsEngine.getProgressView(req.uid) });
});

// Claim today's login reward (idempotent per IST day)
router.post('/claim-daily', signedIn, (req, res) => {
  res.json({ success: true, ...rewardsEngine.claimDailyLogin(req.uid, req.user.username) });
});

// ── Shop: buy a cosmetic with earned coins ──
router.post('/shop/buy', signedIn, (req, res) => {
  const result = rewardsEngine.buyItem(req.uid, String(req.body.itemId || ''));
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

// ── Shop: equip an owned item (itemId null/absent = back to default) ──
router.post('/shop/equip', signedIn, (req, res) => {
  const result = rewardsEngine.equipItem(req.uid, String(req.body.category || ''), req.body.itemId || null);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

// ── Rewarded ads: start (issue a single-use nonce) then claim ──
router.post('/ad/start', signedIn, (req, res) => {
  res.json({ success: true, nonce: rewardsEngine.issueAdNonce(req.uid) });
});

router.post('/ad/claim', signedIn, (req, res) => {
  const result = rewardsEngine.claimAdReward(req.uid, String(req.body.nonce || ''));
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

// ── Spin the wheel (free once/day; extra spins require an ad nonce) ──
router.post('/spin', signedIn, (req, res) => {
  const viaAd = !!(req.body && req.body.viaAd);
  const result = rewardsEngine.spinWheel(req.uid, viaAd, String((req.body && req.body.nonce) || ''));
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

// ── Referrals: attribute a new player to a code ──
router.post('/referral/apply', signedIn, (req, res) => {
  const code = String((req.body && req.body.code) || '').trim().toUpperCase().slice(0, 12);
  const result = rewardsEngine.attributeReferral(req.uid, code);
  if (result.error && !result.already) return res.status(400).json(result);
  res.json(result);
});

// ── Season pass: claim a tier reward ──
router.post('/season/claim', signedIn, (req, res) => {
  const tier = parseInt((req.body && req.body.tier), 10);
  const result = rewardsEngine.claimSeasonTier(req.uid, tier);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

// ── Wallet: recent transaction history ──
router.get('/wallet', signedIn, async (req, res) => {
  try { await cloudSync.ensureHydrated(req.uid); } catch { /* non-fatal */ }
  const limit = Math.min(parseInt(req.query.limit, 10) || 40, 100);
  res.json({ success: true, ...(await rewardsEngine.getWallet(req.uid, limit)) });
});

// ── Gifting: send coins to another player (anti-abuse caps in the engine) ──
router.post('/gift', signedIn, (req, res) => {
  const to = String((req.body && req.body.to) || '').trim().slice(0, 32);
  const amount = parseInt((req.body && req.body.amount), 10);
  const result = rewardsEngine.giftCoins(req.uid, to, amount);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

module.exports = router;
