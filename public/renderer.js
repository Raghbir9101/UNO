const Renderer = (() => {
  const VW = 980, VH = 600;
  let s = 1;
  const font = "'Inter', sans-serif";
  const displayFont = "'Bricolage Grotesque', 'Inter', sans-serif";
  const dataFont = "'JetBrains Mono', 'Courier New', monospace";

  // Reduced-motion: freeze sheens/pulses to a pleasant static state
  const REDUCED = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;

  function updateScale(c) { s = Math.min(c.width / VW, c.height / VH); }

  function vs(v) { return v * s; }

  // ── Hand fan motion ─────────────────────────────────────────────────────────
  // Each card eases toward the slot the layout wants this frame, so plays,
  // draws, and deals close gaps instead of teleporting. A large x jump (a
  // finger-scroll) snaps, because a spring would drag the whole fan.
  const _handPoses = new Map();
  let _handFrameTs = 0;
  let _handFrameDt = 0.016;

  function beginHandFrame() {
    const now = performance.now();
    if (_handFrameTs) _handFrameDt = Math.min(0.05, (now - _handFrameTs) / 1000);
    _handFrameTs = now;
    return _handFrameDt;
  }

  function stepHandPose(id, target, dt) {
    let p = _handPoses.get(id);
    if (!p) {
      p = REDUCED
        ? { x: target.x, y: target.y, rot: target.rot, s: 1, a: 1 }
        : { x: target.x, y: target.y + Math.min(target.h * 0.22, 26), rot: target.rot, s: 0.82, a: 0 };
      _handPoses.set(id, p);
    }
    const k = REDUCED ? 1 : (1 - Math.exp(-dt * 16));
    const dx = target.x - p.x;
    if (Math.abs(dx) > 200) p.x = target.x;
    else p.x += dx * k;
    p.y += (target.y - p.y) * k;
    let dr = target.rot - p.rot;
    if (dr > Math.PI) dr -= Math.PI * 2;
    if (dr < -Math.PI) dr += Math.PI * 2;
    p.rot += dr * k;
    p.s += (1 - p.s) * k;
    p.a += (1 - p.a) * k;
    if (Math.abs(target.x - p.x) < 0.35) p.x = target.x;
    if (Math.abs(target.y - p.y) < 0.35) p.y = target.y;
    if (Math.abs(target.rot - p.rot) < 0.002) p.rot = target.rot;
    if (Math.abs(1 - p.s) < 0.004) p.s = 1;
    if (p.a > 0.992) p.a = 1;
    return p;
  }

  function pruneHandPoses(ids) {
    const keep = new Set(ids);
    for (const id of _handPoses.keys()) if (!keep.has(id)) _handPoses.delete(id);
  }

  function seedCardPose(id, pose) {
    if (!id) return;
    _handPoses.set(id, {
      x: pose.x, y: pose.y, rot: pose.rot || 0,
      s: pose.s == null ? 1.06 : pose.s,
      a: pose.a == null ? 1 : pose.a,
    });
  }

  function clearHandPoses() { _handPoses.clear(); }

  // Rising-edge intros for overlays that otherwise pop in at full size.
  const _chrome = { picker: false, win: false, turn: false, pickerAt: 0, winAt: 0, turnAt: 0 };
  function noteChrome(flags) {
    const now = performance.now();
    if (flags.picker && !_chrome.picker) _chrome.pickerAt = now;
    if (!flags.picker) _chrome.pickerAt = 0;
    if (flags.win && !_chrome.win) _chrome.winAt = now;
    if (flags.turn && !_chrome.turn) _chrome.turnAt = now;
    _chrome.picker = !!flags.picker;
    _chrome.win = !!flags.win;
    _chrome.turn = !!flags.turn;
  }
  function chromeScale(at, ms) {
    if (!at || REDUCED) return 1;
    const t = Math.min(1, (performance.now() - at) / ms);
    const c = 1.45;
    const u = t - 1;
    return 1 + u * u * ((c + 1) * u + c);
  }
  function chromeAlpha(at, ms) {
    if (!at || REDUCED) return 1;
    return Math.min(1, (performance.now() - at) / ms);
  }
  function applyChromeIntro(ctx, W, H, at) {
    const sc = chromeScale(at, 340);
    ctx.globalAlpha *= chromeAlpha(at, 160);
    ctx.translate(W / 2, H / 2);
    ctx.scale(sc, sc);
    ctx.translate(-W / 2, -H / 2);
  }

  // Deck dips when a card leaves it; count badges pop when a seat's total changes.
  let _deckBump = 0;
  function bumpDeck() { _deckBump = performance.now(); }
  function deckBumpScale() {
    if (!_deckBump || REDUCED) return 1;
    const t = (performance.now() - _deckBump) / 260;
    if (t >= 1) return 1;
    return 1 - Math.sin(t * Math.PI) * 0.055;
  }
  const _ccShown = new Map();
  const _ccAt = new Map();
  function countPop(id, cc) {
    const prev = _ccShown.get(id);
    if (prev !== undefined && prev !== cc) _ccAt.set(id, performance.now());
    _ccShown.set(id, cc);
    const t0 = _ccAt.get(id);
    if (!t0 || REDUCED) return 1;
    const t = (performance.now() - t0) / 300;
    if (t >= 1) return 1;
    return 1 + Math.sin(t * Math.PI) * 0.32;
  }

  /**
   * Shared center-table metrics for piles, diamonds, timer, and fly helpers.
   * Keeping one source of truth stops the draw-count / timer / god-bar overlaps.
   */
  function centerLayout(W, H) {
    const SW = W * 0.16, TH = H * 0.26, HH = H * 0.26;
    const CW = W - 2 * SW, CH = H - TH - HH;
    const CX = SW + CW / 2, CY = TH + CH / 2;
    const cw = Math.min(CW * 0.17, CH * 0.52, vs(90));
    const ch = cw * 1.45;
    const gap = Math.max(cw * 0.15, vs(12));
    const dx = CX - cw - gap;   // deck left edge
    const dcx = CX + gap;       // discard left edge
    const dy = CY - ch / 2;     // card top edge

    // Diamond size clamped so rotated squares stay inside the side margin
    let sideBtnSz = cw * 0.45;
    const maxLeft = dx - SW;           // room left of draw pile inside side margin
    const maxRight = (W - SW) - (dcx + cw);
    const maxBtn = Math.min(maxLeft, maxRight) / 0.707 - vs(12) / 0.707;
    if (Number.isFinite(maxBtn) && maxBtn > vs(18)) {
      sideBtnSz = Math.min(sideBtnSz, maxBtn);
    } else {
      sideBtnSz = Math.min(sideBtnSz, vs(28));
    }
    const halfD = sideBtnSz * 0.707;
    const btnClear = vs(12) + halfD;

    return {
      SW, TH, HH, CW, CH, CX, CY, cw, ch, gap, dx, dcx, dy,
      sideBtnSz,
      // Diamond centers clear of pile cards
      smCX: dx - btnClear,
      smCY: CY - vs(36),
      unoCX: dx - btnClear,
      unoCY: CY + vs(36),
      ciCX: dcx + cw + btnClear,
      ciCY: CY - vs(36),
      passCX: dcx + cw + btnClear,
      passCY: CY + vs(36),
      // One baseline under the piles; each label sits under its own pile
      countY: dy + ch + vs(16),
      dirY: dy + ch + vs(16),
    };
  }

  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  // '#rrggbb' + alpha → 'rgba(...)'
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // 0..1 oscillator; `ms` = half-period. REDUCED freezes it mid-swing.
  function osc(ms) { return REDUCED ? 0.5 : (Math.sin(Date.now() / ms) + 1) / 2; }

  // ── Button press feedback ──────────────────────────────────────────────────
  // game.js sets the currently-pressed button id + its animated scale each frame
  // (see Renderer.setPress); each on-canvas button wraps its draw in _pressWrap()
  // so a tap visibly pushes it in and springs back on release.
  let _press = { id: null, scale: 1 };
  function setPress(p) { _press = (p && p.id) ? p : { id: null, scale: 1 }; }
  function pressSc(id) { return _press.id === id ? _press.scale : 1; }
  // Opens a ctx.save() and scales everything drawn until the caller's matching
  // restore() about center (cx,cy). Inner drawing code is untouched — it keeps
  // using absolute coordinates. Always pair with exactly one ctx.restore().
  function _pressWrap(ctx, id, cx, cy) {
    ctx.save();
    const sc = pressSc(id);
    if (sc !== 1) { ctx.translate(cx, cy); ctx.scale(sc, sc); ctx.translate(-cx, -cy); }
  }

  // Seat scale by opponent count. 2 players (1 opponent) are the largest;
  // each added player shrinks the fan until a 20-player table.
  function seatScaleFor(n) {
    const t = Math.min(1, Math.max(0, (n - 1) / 18));
    return 1.85 - t * 1.05;
  }

  // Truncate a name ONLY if it doesn't fit in maxW pixels (ctx.font must be
  // set by the caller first). Full names show whenever there's room.
  function fitName(ctx, name, maxW) {
    if (ctx.measureText(name).width <= maxW) return name;
    let n = name;
    while (n.length > 1 && ctx.measureText(n + '…').width > maxW) n = n.slice(0, -1);
    return n + '…';
  }

  // Active table/card-back theme from the cosmetics registry (safe fallback
  // when the shared script hasn't loaded — e.g. very old cached shells)
  const _THEME_FALLBACK = {
    table: { base: ['#151129', '#0b0918', '#05040b'], grid: '#a39ccc', ringRgb: '155,92,255', spotRgb: '91,110,255' },
    back: { top: '#1a2237', bottom: '#0c1120', ring: ['255,59,92', '255,210,63', '46,232,138', '61,157,255'], label: 'PUF', labelColor: 'rgba(232,235,243,0.9)' },
  };
  function activeTheme() {
    return (typeof Cosmetics !== 'undefined' && Cosmetics.active) ? Cosmetics.active : _THEME_FALLBACK;
  }

  function drawBackground(ctx, W, H) {
    const t = REDUCED ? 0 : Date.now() / 1000;
    const TT = activeTheme().table;

    // 1. Themed base — a single pool of light on a dark table
    const g = ctx.createRadialGradient(W / 2, H * 0.42, 0, W / 2, H * 0.42, Math.max(W, H) * 0.75);
    g.addColorStop(0, TT.base[0]);
    g.addColorStop(0.55, TT.base[1]);
    g.addColorStop(1, TT.base[2]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 1b. Aurora — three soft pools of UNO-colored light drifting slowly
    //     across the table (same motion language as the site backdrop).
    //     Cheap: three radial fills per frame; frozen when REDUCED.
    const AUR = [
      ['255,61,90',  0.30, 0.25, 0.13, 0.11, 0.0],
      ['61,123,255', 0.72, 0.30, 0.11, 0.09, 2.1],
      ['155,92,255', 0.50, 0.78, 0.09, 0.13, 4.2],
    ];
    const R = Math.max(W, H) * 0.42;
    for (let i = 0; i < AUR.length; i++) {
      const a = AUR[i];
      const ax = W * (a[1] + Math.sin(t * a[3] + a[5]) * 0.16);
      const ay = H * (a[2] + Math.cos(t * a[4] + a[5]) * 0.12);
      const ag = ctx.createRadialGradient(ax, ay, 0, ax, ay, R);
      ag.addColorStop(0, `rgba(${a[0]},0.10)`);
      ag.addColorStop(1, `rgba(${a[0]},0)`);
      ctx.fillStyle = ag;
      ctx.fillRect(0, 0, W, H);
    }

    // 2. Projection grid — fine static lines (the holo surface)
    ctx.save();
    ctx.globalAlpha = 0.045;
    ctx.strokeStyle = TT.grid;
    ctx.lineWidth = vs(1);
    const grid = vs(52);
    ctx.beginPath();
    for (let gx = (W / 2) % grid; gx < W; gx += grid) { ctx.moveTo(gx, 0); ctx.lineTo(gx, H); }
    for (let gy = (H / 2) % grid; gy < H; gy += grid) { ctx.moveTo(0, gy); ctx.lineTo(W, gy); }
    ctx.stroke();
    ctx.restore();

    // 3. Projection rings radiating from the play area
    const _TH = H * 0.26, _HH = H * 0.26;
    const _CY = _TH + (H - _TH - _HH) / 2;
    ctx.save();
    ctx.strokeStyle = `rgba(${TT.ringRgb},0.06)`;
    ctx.lineWidth = vs(1);
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.ellipse(W / 2, _CY, vs(140) * i, vs(78) * i, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 4. Center spotlight with a very slow breath
    ctx.save();
    const spotSize = Math.max(W, H) * 0.45;
    const spot = ctx.createRadialGradient(W / 2, _CY, 0, W / 2, _CY, spotSize);
    spot.addColorStop(0, `rgba(${TT.spotRgb}, 0.10)`);
    spot.addColorStop(0.5, `rgba(${TT.spotRgb}, 0.03)`);
    spot.addColorStop(1, 'transparent');
    ctx.fillStyle = spot;
    ctx.globalAlpha = 0.8 + Math.sin(t * 0.8) * 0.2;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // ── Signature element: holo-foil sheen ─────────────────────────────────────
  // A slow diagonal light band sweeping across the card face, keyed to the
  // card's color. Caller must have clipped to the card silhouette already.
  const FOIL_MS = 5200;
  function _foilSheen(ctx, x, y, w, h, phase, colorHex) {
    const p = REDUCED ? 0.38 : (((Date.now() % FOIL_MS) / FOIL_MS) + phase) % 1;
    // Sweep range must overshoot far enough that the band's diagonal
    // projection is fully off-card at p=0 and p=1 — otherwise the loop
    // wrap visibly teleports the highlight (the gradient axis is steep,
    // so the band "reaches" much further than its x offset suggests).
    const bx = x + (-2.4 + p * 4.9) * w;
    const grad = ctx.createLinearGradient(bx, y, bx + w * 0.9, y + h);
    grad.addColorStop(0.3, 'rgba(255,255,255,0)');
    grad.addColorStop(0.42, 'rgba(255,255,255,0.055)');
    grad.addColorStop(0.5, hexA(colorHex, 0.11));
    grad.addColorStop(0.58, 'rgba(255,255,255,0.045)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
  }

  // ── Classic UNO card renderer ───────────────────────────────────────────────
  // Authentic UNO design: white border, large white diamond (rotated 45°),
  // inner colored diamond, bold center symbol, corner pips in colored ovals.

  function _drawOval(ctx, cx, cy, rx, ry, angle) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.restore();
  }

  // Draw a diamond (rhombus) path centered at (cx, cy) with half-widths (hw, hh)
  function _diamondPath(ctx, cx, cy, hw, hh) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - hh);      // top
    ctx.lineTo(cx + hw, cy);      // right
    ctx.lineTo(cx, cy + hh);      // bottom
    ctx.lineTo(cx - hw, cy);      // left
    ctx.closePath();
  }

  // Draw a reverse symbol (two curved arrows forming a loop)
  function _drawReverseSymbol(ctx, cx, cy, size, color, strokeColor) {
    const r = size * 0.38;
    const aw = size * 0.16; // arrowhead width
    const ah = size * 0.2;  // arrowhead height
    ctx.save();
    ctx.translate(cx, cy);
    ctx.lineWidth = size * 0.1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Top arrow (curves right-to-left)
    ctx.strokeStyle = strokeColor; ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI * 0.85, -Math.PI * 0.15);
    ctx.stroke();
    // Arrowhead at start
    const a1x = r * Math.cos(-Math.PI * 0.85), a1y = r * Math.sin(-Math.PI * 0.85);
    ctx.beginPath();
    ctx.moveTo(a1x - ah * 0.6, a1y - aw);
    ctx.lineTo(a1x + ah * 0.5, a1y);
    ctx.lineTo(a1x - ah * 0.6, a1y + aw);
    ctx.closePath(); ctx.fill();

    // Bottom arrow (curves left-to-right)
    ctx.beginPath();
    ctx.arc(0, 0, r, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
    // Arrowhead at start
    const a2x = r * Math.cos(Math.PI * 0.15), a2y = r * Math.sin(Math.PI * 0.15);
    ctx.beginPath();
    ctx.moveTo(a2x + ah * 0.6, a2y + aw);
    ctx.lineTo(a2x - ah * 0.5, a2y);
    ctx.lineTo(a2x + ah * 0.6, a2y - aw);
    ctx.closePath(); ctx.fill();

    ctx.restore();
  }

  // Draw a skip symbol (circle with diagonal line)
  function _drawSkipSymbol(ctx, cx, cy, size, color, strokeColor) {
    const r = size * 0.35;
    const lw = size * 0.1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.lineWidth = lw;
    ctx.strokeStyle = strokeColor;
    ctx.fillStyle = 'none';

    // Outer circle
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();

    // Diagonal line
    const dx = r * Math.cos(Math.PI * 0.25);
    const dy = r * Math.sin(Math.PI * 0.25);
    ctx.beginPath();
    ctx.moveTo(-dx, -dy);
    ctx.lineTo(dx, dy);
    ctx.stroke();

    ctx.restore();
  }

  // Small 4-color UNO circle logo (used on wild cards)
  function _unoCircle(ctx, cx, cy, r) {
    const colors = ['#ED1C24', '#FFDE00', '#0956BF', '#00A651'];
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, (i * Math.PI / 2) - Math.PI / 2, ((i + 1) * Math.PI / 2) - Math.PI / 2);
      ctx.closePath();
      ctx.fillStyle = colors[i];
      ctx.fill();
    }
    // White ring
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = r * 0.15; ctx.stroke();
  }

  // Two opposing arrows. The 🔄 character is a color emoji, so the canvas
  // paints a blue refresh tile and ignores the card's ink color.
  function drawSwapGlyph(ctx, cx, cy, size, color) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1.25, size * 0.1);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const y1 = -size * 0.16;
    const y2 = size * 0.16;
    const x0 = -size * 0.36;
    const x1 = size * 0.36;
    const head = size * 0.18;
    ctx.beginPath();
    ctx.moveTo(x0, y1);
    ctx.lineTo(x1 - head * 0.2, y1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - head, y1 - head * 0.62);
    ctx.lineTo(x1 - head, y1 + head * 0.62);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x1, y2);
    ctx.lineTo(x0 + head * 0.2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x0, y2);
    ctx.lineTo(x0 + head, y2 - head * 0.62);
    ctx.lineTo(x0 + head, y2 + head * 0.62);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawCardClassic(ctx, card, x, y, w, h, opts = {}) {
    const { selected, faceUp = true, playable = false } = opts;
    const rd = w * 0.12;
    ctx.save();
    if (selected) y -= vs(20);

    if (!faceUp) { _cardBackClassic(ctx, x, y, w, h); ctx.restore(); return; }

    const CC = (typeof ClassicCardColors !== 'undefined') ? ClassicCardColors : CardColors;
    const ci = isWildCard(card) ? CC.wild : (CC[card.color] || CC.wild);

    // Shadow + white base
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = vs(8);
    ctx.shadowOffsetY = vs(3);
    rr(ctx, x, y, w, h, rd); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.restore();

    // Color fill
    const m = w * 0.05;
    rr(ctx, x + m, y + m, w - m * 2, h - m * 2, rd * 0.7);
    ctx.fillStyle = ci.fill; ctx.fill();

    // Wild stripes
    if (isWildCard(card)) {
      ctx.save();
      rr(ctx, x + m, y + m, w - m * 2, h - m * 2, rd * 0.7); ctx.clip();
      const cols = ['#E53935', '#FDD835', '#43A047', '#1E88E5'];
      const sw = w * 0.35;
      for (let i = 0; i < 4; i++) {
        ctx.save(); ctx.fillStyle = cols[i]; ctx.globalAlpha = 0.55;
        ctx.translate(x + w * 0.1 + i * sw * 0.6, y + h / 2);
        ctx.rotate(0.45);
        ctx.fillRect(-sw / 2, -h, sw, h * 2.2);
        ctx.restore();
      }
      ctx.restore();
    }

    // White ellipse center
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.32, h * 0.28, -0.3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fill();
    ctx.restore();

    // Center mark. Swap is drawn; a color emoji would ignore the ink color.
    const ink = ci.text || '#fff';
    if (card.type === 'swap') {
      drawSwapGlyph(ctx, x + w / 2, y + h / 2, w * 0.5, ink);
    } else {
      const txt = getCardDisplayText(card);
      const fs = card.type === 'number' ? w * 0.5 : w * 0.38;
      ctx.fillStyle = ink;
      ctx.font = `900 ${fs}px ${font}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = isWildCard(card) ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.25)';
      ctx.shadowBlur = vs(4);
      ctx.fillText(txt, x + w / 2, y + h / 2);
      ctx.shadowBlur = 0;
    }

    // Corners
    const cs = w * 0.24;
    if (card.type === 'swap') {
      drawSwapGlyph(ctx, x + w * 0.22, y + h * 0.06 + cs * 0.45, cs, ink);
      ctx.save();
      ctx.translate(x + w * 0.78, y + h * 0.94);
      ctx.rotate(Math.PI);
      drawSwapGlyph(ctx, 0, cs * 0.45, cs, ink);
      ctx.restore();
    } else {
      const txt = getCardDisplayText(card);
      ctx.font = `800 ${cs}px ${font}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = ink;
      ctx.fillText(txt, x + w * 0.22, y + h * 0.06);
      ctx.save();
      ctx.translate(x + w * 0.78, y + h * 0.94);
      ctx.rotate(Math.PI);
      ctx.textBaseline = 'top';
      ctx.fillText(txt, 0, 0);
      ctx.restore();
    }

    // Border
    rr(ctx, x, y, w, h, rd);
    ctx.strokeStyle = selected ? '#FFD700' : 'rgba(255,255,255,0.2)';
    ctx.lineWidth = selected ? vs(3) : vs(1);
    ctx.stroke();

    if (selected) {
      ctx.save(); ctx.shadowColor = '#FFD700'; ctx.shadowBlur = vs(18);
      rr(ctx, x - vs(2), y - vs(2), w + vs(4), h + vs(4), rd + vs(2));
      ctx.strokeStyle = 'rgba(255,215,0,0.7)'; ctx.lineWidth = vs(2); ctx.stroke();
      ctx.restore();
    }

    // Playable glow
    if (playable && !selected) {
      const breathe = osc(318);
      ctx.save(); ctx.globalAlpha = 0.35 + breathe * 0.5;
      ctx.shadowColor = isWildCard(card) ? '#fff' : ci.fill; ctx.shadowBlur = vs(14);
      rr(ctx, x, y, w, h, rd);
      ctx.strokeStyle = isWildCard(card) ? '#fff' : ci.fill; ctx.lineWidth = vs(2.5); ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  function _cardBackClassic(ctx, x, y, w, h) {
    const rd = w * 0.12;
    const mini = w < vs(34);

    ctx.save();
    if (!mini) {
      ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = vs(6); ctx.shadowOffsetY = vs(2);
    }
    rr(ctx, x, y, w, h, rd); ctx.fillStyle = '#1b1b35'; ctx.fill();
    ctx.restore();

    // Crosshatch
    if (!mini) {
      ctx.save(); rr(ctx, x, y, w, h, rd); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = vs(1);
      for (let i = -h; i < w + h; i += vs(5)) {
        ctx.beginPath(); ctx.moveTo(x + i, y); ctx.lineTo(x + i - h, y + h); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + i, y); ctx.lineTo(x + i + h, y + h); ctx.stroke();
      }
      ctx.restore();
    }

    // Red border inset
    const bm = w * 0.1;
    rr(ctx, x + bm, y + bm, w - bm * 2, h - bm * 2, rd * 0.5);
    ctx.strokeStyle = '#D32F2F'; ctx.lineWidth = vs(2.5); ctx.stroke();

    // UNO text
    ctx.save(); ctx.translate(x + w / 2, y + h / 2); ctx.rotate(-0.25);
    ctx.fillStyle = '#FFCA28'; ctx.font = `900 ${w * 0.28}px ${font}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = vs(3);
    ctx.fillText('PUF', 0, 0);
    ctx.restore();

    rr(ctx, x, y, w, h, rd);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.lineWidth = vs(1); ctx.stroke();
  }


  function drawCard(ctx, card, x, y, w, h, opts = {}) {
    // Variant dispatch: classic renderer has its own full pipeline
    if (typeof getCardVariant === 'function' && getCardVariant() === 'classic') {
      return drawCardClassic(ctx, card, x, y, w, h, opts);
    }
    const { selected, faceUp = true, playable = false, foilPhase = 0 } = opts;
    const rd = w * 0.12;
    ctx.save();
    if (selected) y -= vs(20);

    if (!faceUp) { _cardBack(ctx, x, y, w, h); ctx.restore(); return; }

    const wild = isWildCard(card);
    const _CC = (typeof getActiveCardColors === 'function') ? getActiveCardColors() : CardColors;
    const ci = wild ? _CC.wild : (_CC[card.color] || _CC.wild);
    const accent = wild ? '#e8ebf3' : ci.fill;

    // Drop shadow onto the table
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = vs(8);
    ctx.shadowOffsetY = vs(3);
    rr(ctx, x, y, w, h, rd); ctx.fillStyle = '#0b0f1a'; ctx.fill();
    ctx.restore();

    // Obsidian slab body
    const body = ctx.createLinearGradient(x, y, x, y + h);
    body.addColorStop(0, '#1a2237');
    body.addColorStop(0.5, '#10162a');
    body.addColorStop(1, '#0a0e1c');
    rr(ctx, x, y, w, h, rd); ctx.fillStyle = body; ctx.fill();

    // Emissive energy core + foil sheen (clipped to the card)
    ctx.save();
    rr(ctx, x, y, w, h, rd); ctx.clip();
    if (wild) {
      // Four-corner prism glow
      const quads = [
        ['#ff3b5c', x + w * 0.22, y + h * 0.2], ['#ffd23f', x + w * 0.78, y + h * 0.2],
        ['#3d9dff', x + w * 0.22, y + h * 0.8], ['#2ee88a', x + w * 0.78, y + h * 0.8],
      ];
      for (const [qc, qx, qy] of quads) {
        const qg = ctx.createRadialGradient(qx, qy, 0, qx, qy, w * 0.6);
        qg.addColorStop(0, hexA(qc, 0.3));
        qg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = qg; ctx.fillRect(x, y, w, h);
      }
    } else {
      const core = ctx.createRadialGradient(x + w / 2, y + h * 0.48, 0, x + w / 2, y + h * 0.48, h * 0.62);
      core.addColorStop(0, hexA(ci.fill, 0.32));
      core.addColorStop(0.65, hexA(ci.fill, 0.1));
      core.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = core; ctx.fillRect(x, y, w, h);
    }
    _foilSheen(ctx, x, y, w, h, foilPhase, accent);
    ctx.restore();

    // Center symbol. Swap is stroked in the card ink; the 🔄 emoji draws
    // its own blue tile and cannot be recolored.
    const mark = wild ? '#fff' : ci.light;
    if (card.type === 'swap') {
      drawSwapGlyph(ctx, x + w / 2, y + h / 2, w * 0.52, mark);
    } else {
      const txt = getCardDisplayText(card);
      const fs = card.type === 'number' ? w * 0.52 : w * 0.4;
      ctx.fillStyle = mark;
      ctx.font = `700 ${fs}px ${displayFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(txt, x + w / 2, y + h / 2);
    }

    // Corner pips
    const cs = w * 0.2;
    const pip = wild ? 'rgba(232,235,243,0.85)' : hexA(ci.fill, 0.85);
    if (card.type === 'swap') {
      drawSwapGlyph(ctx, x + w * 0.2, y + h * 0.06 + cs * 0.45, cs, pip);
      ctx.save();
      ctx.translate(x + w * 0.8, y + h * 0.94);
      ctx.rotate(Math.PI);
      drawSwapGlyph(ctx, 0, cs * 0.45, cs, pip);
      ctx.restore();
    } else {
      const txt = getCardDisplayText(card);
      ctx.font = `700 ${cs}px ${displayFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = pip;
      ctx.fillText(txt, x + w * 0.2, y + h * 0.06);
      ctx.save();
      ctx.translate(x + w * 0.8, y + h * 0.94);
      ctx.rotate(Math.PI);
      ctx.textBaseline = 'top';
      ctx.fillText(txt, 0, 0);
      ctx.restore();
    }

    // Thin emissive border — wild gets the prism, colors get their own light
    if (wild) {
      const pg = ctx.createLinearGradient(x, y, x + w, y + h);
      pg.addColorStop(0, 'rgba(255,59,92,0.7)');
      pg.addColorStop(0.33, 'rgba(255,210,63,0.7)');
      pg.addColorStop(0.66, 'rgba(46,232,138,0.7)');
      pg.addColorStop(1, 'rgba(61,157,255,0.7)');
      rr(ctx, x, y, w, h, rd);
      ctx.strokeStyle = pg;
      ctx.lineWidth = vs(1.4);
      ctx.stroke();
    } else {
      rr(ctx, x, y, w, h, rd);
      ctx.strokeStyle = hexA(ci.fill, selected ? 0.9 : 0.4);
      ctx.lineWidth = selected ? vs(2) : vs(1.2);
      ctx.stroke();
    }

    // Breathing glow on playable cards (~2s cycle) — the "you can move" cue.
    // shadowBlur is spent here only: a handful of cards at most.
    if (playable && !selected) {
      const breathe = osc(318);
      ctx.save();
      ctx.globalAlpha = 0.3 + breathe * 0.5;
      ctx.shadowColor = accent; ctx.shadowBlur = vs(10);
      rr(ctx, x, y, w, h, rd);
      ctx.strokeStyle = accent;
      ctx.lineWidth = vs(1.6);
      ctx.stroke();
      ctx.restore();
    }

    if (selected) {
      ctx.save();
      ctx.shadowColor = '#ffd23f'; ctx.shadowBlur = vs(16);
      rr(ctx, x - vs(2), y - vs(2), w + vs(4), h + vs(4), rd + vs(2));
      ctx.strokeStyle = 'rgba(255,210,63,0.75)'; ctx.lineWidth = vs(2); ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  function _cardBack(ctx, x, y, w, h, forceMini) {
    if (typeof getCardVariant === 'function' && getCardVariant() === 'classic') {
      return _cardBackClassic(ctx, x, y, w, h);
    }
    const rd = w * 0.12;
    // Seat fans pass forceMini. A larger fan must not start drawing the
    // holo hatch and a shadow on every card, every frame.
    const mini = !!forceMini || w < vs(34);
    const BT = activeTheme().back;

    ctx.save();
    if (!mini) {
      ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = vs(6); ctx.shadowOffsetY = vs(2);
    }
    rr(ctx, x, y, w, h, rd);
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, BT.top);
    g.addColorStop(1, BT.bottom);
    ctx.fillStyle = g; ctx.fill();
    ctx.restore();

    if (!mini) {
      // Holo etch + sheen, clipped to the card
      ctx.save(); rr(ctx, x, y, w, h, rd); ctx.clip();
      ctx.strokeStyle = 'rgba(139,147,168,0.07)'; ctx.lineWidth = vs(1);
      for (let i = -h; i < w + h; i += vs(6)) {
        ctx.beginPath(); ctx.moveTo(x + i, y); ctx.lineTo(x + i - h, y + h); ctx.stroke();
      }
      _foilSheen(ctx, x, y, w, h, ((x * 7 + y * 13) % 97) / 97, '#8b93a8');
      ctx.restore();
    }

    // Themed inset ring — the deck's identity mark
    const m = w * 0.1;
    const pg = ctx.createLinearGradient(x + m, y + m, x + w - m, y + h - m);
    pg.addColorStop(0, `rgba(${BT.ring[0]},0.6)`);
    pg.addColorStop(0.33, `rgba(${BT.ring[1]},0.6)`);
    pg.addColorStop(0.66, `rgba(${BT.ring[2]},0.6)`);
    pg.addColorStop(1, `rgba(${BT.ring[3]},0.6)`);
    rr(ctx, x + m, y + m, w - m * 2, h - m * 2, rd * 0.5);
    ctx.strokeStyle = pg; ctx.lineWidth = vs(mini ? 1 : 1.5); ctx.stroke();

    ctx.save(); ctx.translate(x + w / 2, y + h / 2); ctx.rotate(-0.25);
    ctx.fillStyle = BT.labelColor; ctx.font = `700 ${w * 0.26}px ${displayFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(BT.label, 0, 0);
    ctx.restore();

    rr(ctx, x, y, w, h, rd);
    ctx.strokeStyle = 'rgba(139,147,168,0.22)'; ctx.lineWidth = vs(1); ctx.stroke();
  }

  // One bitmap per card size. Opponent fans blit this instead of repainting
  // a gradient, a label, and a shadow for every card every frame.
  const _seatBacks = new Map();
  function seatCardBack(w, h) {
    const BT = activeTheme().back;
    const variant = (typeof getCardVariant === 'function') ? getCardVariant() : '';
    const rw = Math.max(1, Math.round(w)), rh = Math.max(1, Math.round(h));
    const key = rw + 'x' + rh + ':' + variant + ':' + BT.top + ':' + BT.label;
    let c = _seatBacks.get(key);
    if (!c) {
      c = document.createElement('canvas');
      c.width = rw; c.height = rh;
      _cardBack(c.getContext('2d'), 0, 0, rw, rh, true);
      _seatBacks.set(key, c);
      if (_seatBacks.size > 6) _seatBacks.delete(_seatBacks.keys().next().value);
    }
    return c;
  }

  function classicHandGeom(W, H, count, scrollOff) {
    const SIDE_W = W * 0.16;
    const HAND_H = H * 0.26;
    const handW = W - 2 * SIDE_W;
    const cw = Math.min(handW * 0.13, HAND_H * 0.82, vs(72));
    const ch = cw * 1.45;
    const n = Math.max(count, 1);
    const maxOv = cw * 0.72;
    const ov = Math.min(maxOv, (handW - vs(24) - cw) / Math.max(n - 1, 1));
    const tw = cw + (n - 1) * ov;
    const sx = SIDE_W + Math.max(vs(8), (handW - tw) / 2) + (scrollOff || 0);
    const baseY = H - ch - vs(16);
    return { cw, ch, ov, sx, baseY };
  }

  function drawPlayerHand(ctx, cards, selIdx, scrollOff, W, H, flyingCardId, playableFlags) {
    if (!cards || !cards.length) { pruneHandPoses([]); return { cardRects: [] }; }
    const live = [];
    for (let i = 0; i < cards.length; i++) {
      if (flyingCardId && cards[i].id === flyingCardId) continue;
      live.push(i);
    }
    const g = classicHandGeom(W, H, live.length, scrollOff);
    const dt = beginHandFrame();
    const rects = [];
    const ids = [];
    for (let vi = 0; vi < live.length; vi++) {
      const i = live[vi];
      const playable = !!(playableFlags && playableFlags[i]);
      const bob = (playable && !REDUCED) ? Math.sin(performance.now() / 420 + i * 0.7) * vs(2.2) : 0;
      const pose = stepHandPose(cards[i].id, {
        x: g.sx + vi * g.ov,
        y: g.baseY - bob - (i === selIdx ? vs(16) : 0),
        rot: 0,
        h: g.ch,
      }, dt);
      ids.push(cards[i].id);
      ctx.save();
      ctx.globalAlpha = pose.a;
      const mx = pose.x + g.cw / 2, my = pose.y + g.ch / 2;
      ctx.translate(mx, my);
      ctx.scale(pose.s, pose.s);
      ctx.translate(-mx, -my);
      drawCard(ctx, cards[i], pose.x, pose.y, g.cw, g.ch, {
        selected: false,
        faceUp: true,
        playable,
        foilPhase: (i * 0.13) % 1,
      });
      ctx.restore();
      rects.push({ x: pose.x, y: pose.y, w: g.cw, h: g.ch, index: i, cardId: cards[i].id });
    }
    pruneHandPoses(ids);
    return { cardRects: rects, handY: g.baseY, cardW: g.cw, cardH: g.ch };
  }

  // Draws N card-back placeholders in the hand area (used during deal animation)
  function drawHandPlaceholders(ctx, count, W, H) {
    if (count <= 0) return;
    const SIDE_W = W * 0.16;
    const HAND_H = H * 0.26;
    const handW = W - 2 * SIDE_W;
    const cw = Math.min(handW * 0.13, HAND_H * 0.82, vs(72));
    const ch = cw * 1.45;
    const maxOv = cw * 0.72;
    const ov = Math.min(maxOv, (handW - vs(24) - cw) / Math.max(count - 1, 1));
    const tw = cw + (count - 1) * ov;
    const sx = SIDE_W + Math.max(vs(8), (handW - tw) / 2);
    const baseY = H - ch - vs(16);
    for (let i = 0; i < count; i++) {
      ctx.save(); ctx.globalAlpha = 0.55;
      _cardBack(ctx, sx + i * ov, baseY, cw, ch);
      ctx.restore();
    }
  }

  // ── Avatar photo cache ──────────────────────────────────────────────────────
  // Signed-in players have a Google profile photo (player.picture). Images load
  // async; until loaded the seat falls back to the color-dot avatar and the
  // photo simply appears on a later frame (canvas redraws every RAF).
  const _avatarImgs = {}; // playerId → { url, img, ok }

  function avatarImage(p) {
    if (!p || !p.picture || !p.picture.startsWith('https://')) return null;
    const cached = _avatarImgs[p.id];
    if (cached && cached.url === p.picture) return cached.ok ? cached.img : null;
    const img = new Image();
    img.referrerPolicy = 'no-referrer'; // Google's CDN rejects some referrers
    const entry = { url: p.picture, img, ok: false };
    img.onload = () => { entry.ok = true; };
    img.src = p.picture;
    _avatarImgs[p.id] = entry;
    return null;
  }

  // 'emoji:X' avatars are drawn as text — no image loading needed
  function avatarEmoji(p) {
    return (p && p.picture && p.picture.startsWith('emoji:')) ? p.picture.slice(6) : null;
  }

  // ── Voice mic pip ───────────────────────────────────────────────────────────
  // 'off' for anyone not in the voice channel, so tables that never use voice
  // look exactly as they did before.
  function voiceStatusFor(playerId) {
    return (window.Voice && window.Voice.statusFor) ? window.Voice.statusFor(playerId) : 'off';
  }

  // Mic badge drawn beside a seat avatar, built like the card-count badge so it
  // reads as part of the same seat furniture. Its footprint is a plain circle of
  // radius r in EVERY state — the speaking animation only changes colour and
  // glow, never size, so it can never grow into the avatar or the name.
  //   muted    → grey ring, grey mic, red slash
  //   live     → green ring, bright mic
  //   speaking → brighter green ring that pulses and glows
  function micPip(ctx, cx, cy, r, state) {
    if (!state || state === 'off') return;
    const isMuted = state === 'muted';
    const isTalking = state === 'speaking';
    const p = osc(220);

    ctx.save();

    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(5,7,13,0.9)'; ctx.fill();
    if (isTalking) { ctx.shadowColor = '#2ee88a'; ctx.shadowBlur = r * (0.7 + p * 0.9); }
    ctx.strokeStyle = isMuted
      ? 'rgba(139,147,168,0.55)'
      : (isTalking ? `rgba(46,232,138,${0.75 + p * 0.25})` : 'rgba(46,232,138,0.75)');
    ctx.lineWidth = Math.max(r * 0.16, 0.8);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Mic glyph, sized to sit inside the disc with margin to spare
    const h = r * 1.15;
    const capW = h * 0.38, capH = h * 0.52;
    const capTop = cy - h / 2;
    const cradleY = capTop + capH * 0.78;
    const cradleR = capW * 0.78;
    const ink = isMuted ? 'rgba(139,147,168,0.85)' : (isTalking ? '#eafff3' : '#7ff0b4');

    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(h * 0.11, 0.7);
    ctx.lineCap = 'round';

    rr(ctx, cx - capW / 2, capTop, capW, capH, capW / 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cradleY, cradleR, 0, Math.PI);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, cradleY + cradleR);
    ctx.lineTo(cx, cy + h / 2);
    ctx.stroke();

    if (isMuted) {
      ctx.strokeStyle = '#ff3b5c';
      ctx.lineWidth = Math.max(r * 0.17, 0.9);
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.52, cy + r * 0.52);
      ctx.lineTo(cx + r * 0.52, cy - r * 0.52);
      ctx.stroke();
    }
    ctx.restore();
  }

  // NOTE: getOpponentPositions() mirrors this function's seat geometry so fly
  // animations land on the exact drawn seats — change layout math in BOTH.
  function drawOpponents(ctx, players, myId, curPlayer, dir, W, H) {
    if (!players.length) return;

    // Rotate so opps[0] plays right after me
    const myIdx = players.findIndex(p => p.id === myId);
    let opps = [];
    if (myIdx === -1) {
        opps = [...players]; // Spectator: show everyone
    } else {
        for (let i = 1; i < players.length; i++) opps.push(players[(myIdx + i) % players.length]);
    }
    if (!opps.length) return;
    const n = opps.length;

    // Dynamic seat scale — cards use the full factor; chrome (avatars, fonts,
    // badges) uses a dampened one so text doesn't balloon at low player counts.
    const sf = seatScaleFor(n);
    const uiSf = 1 + (sf - 1) * 0.55;

    // ── Zone constants ────────────────────────────────────────────────────────
    const SIDE_W = W * 0.16;
    const TOP_H = H * 0.26;
    const HAND_H = H * 0.26;
    const CX = SIDE_W, CY = TOP_H;
    const CW = W - 2 * SIDE_W, CH = H - TOP_H - HAND_H;

    // ── Distribute opponents ──────────────────────────────────────────────────
    let nTop, nLeft, nRight;
    if (n === 1) { nTop = 1; nLeft = 0; nRight = 0; }
    else if (n === 2) { nTop = 2; nLeft = 0; nRight = 0; }
    else if (n === 3) { nTop = 1; nLeft = 1; nRight = 1; }
    else if (n === 4) { nTop = 2; nLeft = 1; nRight = 1; }
    else if (n === 5) { nTop = 3; nLeft = 1; nRight = 1; }
    else if (n === 6) { nTop = 2; nLeft = 2; nRight = 2; }
    else if (n <= 9) { nLeft = Math.floor(n / 3); nRight = Math.floor(n / 3); nTop = n - nLeft - nRight; }
    else if (n <= 12) { nLeft = Math.ceil(n / 3); nRight = Math.floor(n / 3); nTop = n - nLeft - nRight; }
    else { nLeft = Math.round(n / 3); nRight = Math.round(n / 3); nTop = n - nLeft - nRight; }

    const leftOps = opps.slice(0, nLeft);
    const rightOps = opps.slice(n - nRight);
    const topOps = opps.slice(nLeft, n - (nRight || 0));

    // Emissive seat colors (assigned by table position, stable per player)
    const COLORS = ['#ff3b5c', '#3d9dff', '#2ee88a', '#ffb03f', '#b06bff',
                    '#2ed3e8', '#ff5c9e', '#ff7a45', '#8f7bff', '#4fe0c2'];
    function pColor(p) { return COLORS[players.findIndex(pl => pl.id === p.id) % COLORS.length]; }

    const pulse = osc(300);
    // Active-turn ring: thin emissive gold outline around the seat's fan
    function glowBox(x, y, w, h) {
      ctx.save();
      ctx.strokeStyle = `rgba(255,210,63,${0.5 + pulse * 0.4})`;
      ctx.lineWidth = vs(1.5); ctx.shadowColor = '#ffd23f'; ctx.shadowBlur = vs(10);
      rr(ctx, x, y, w, h, vs(5)); ctx.stroke();
      ctx.restore();
    }
    // Card-count counter: dark glass core with an emissive ring; red at UNO
    function badge(bx, by, cc, pid) {
      ctx.save();
      const pop = countPop(pid, cc);
      ctx.translate(bx, by); ctx.scale(pop, pop); ctx.translate(-bx, -by);
      ctx.beginPath(); ctx.arc(bx, by, vs(9 * uiSf), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(5,7,13,0.85)'; ctx.fill();
      if (cc === 1) { ctx.shadowColor = '#ff3b5c'; ctx.shadowBlur = vs(7); }
      ctx.strokeStyle = cc === 1 ? '#ff3b5c' : 'rgba(139,147,168,0.5)';
      ctx.lineWidth = vs(1.4); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = cc === 1 ? '#ff8fa3' : '#e8ebf3';
      ctx.font = `700 ${vs(8 * uiSf)}px ${dataFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(cc, bx, by); ctx.restore();
    }
    function unoTag(x, y) {
      const p2 = osc(180);
      ctx.save();
      ctx.fillStyle = `rgba(255,59,92,${0.8 + p2 * 0.2})`;
      ctx.shadowColor = '#ff3b5c'; ctx.shadowBlur = vs(6);
      ctx.font = `700 ${vs(9 * uiSf)}px ${displayFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('UNO!', x, y); ctx.restore();
    }
    // Seat avatar: profile photo when the player has one (signed in with
    // Google), otherwise dark glass core with the color "player light" dot.
    // Both variants keep the emissive seat-color ring + gold active-turn ring.
    function seatAvatar(ax, ay, r, color, isCur, p) {
      const img = avatarImage(p);
      const emoji = img ? null : avatarEmoji(p);
      ctx.save();
      ctx.beginPath(); ctx.arc(ax, ay, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(11,15,26,0.82)'; ctx.fill();
      if (img) {
        ctx.save();
        ctx.beginPath(); ctx.arc(ax, ay, Math.max(r - vs(0.75), 1), 0, Math.PI * 2); ctx.clip();
        ctx.drawImage(img, ax - r, ay - r, r * 2, r * 2);
        ctx.restore();
      }
      ctx.strokeStyle = color; ctx.lineWidth = vs(1.5); ctx.stroke();
      if (isCur) {
        ctx.beginPath(); ctx.arc(ax, ay, r + vs(2), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,210,63,${0.5 + pulse * 0.4})`;
        ctx.lineWidth = vs(1); ctx.stroke();
      }
      if (emoji) {
        ctx.font = `${Math.round(r * 1.35)}px ${font}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(emoji, ax, ay + r * 0.05);
      } else if (!img) {
        // color dot at the core — the "player light"
        ctx.beginPath(); ctx.arc(ax, ay, r * 0.35, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
      }
      ctx.restore();
    }

    // ── TOP opponents ─────────────────────────────────────────────────────────
    // Adapt card size and count based on player density
    const maxCards = nTop >= 7 ? 3 : (nTop >= 5 ? 4 : (n <= 2 ? 7 : 5));
    const tcw = Math.min(CW / (Math.max(nTop, 1) * 4.0), TOP_H * 0.25 * sf, vs(24 * sf));
    const tch = tcw * 1.45;
    const topSlotW = nTop > 0 ? CW / nTop : CW;
    const nameRowH = vs(24 * uiSf);

    topOps.forEach((p, i) => {
      const isCur = p.id === curPlayer;
      const cc = p.cardCount || 0;
      const ms = Math.min(cc, maxCards);
      const ov = Math.min(tcw * 0.35, (topSlotW * 0.65 - tcw) / Math.max(ms - 1, 1));
      const fanW = tcw + Math.max(ms - 1, 0) * ov;
      const slotCX = CX + topSlotW * i + topSlotW / 2;
      const fx = slotCX - fanW / 2;
      const fy = vs(6);

      if (isCur && ms > 0) glowBox(fx - vs(3), fy - vs(3), fanW + vs(6), tch + vs(6));
      const topBack = seatCardBack(tcw, tch);
      for (let c = 0; c < ms; c++) ctx.drawImage(topBack, fx + c * ov, fy, tcw, tch);
      if (ms === 0) {
        ctx.save(); ctx.globalAlpha = 0.12;
        rr(ctx, slotCX - tcw / 2, fy, tcw, tch, vs(5));
        ctx.strokeStyle = '#e8ebf3'; ctx.lineWidth = vs(1); ctx.stroke(); ctx.restore();
      }

      // Name row below cards — glass chip behind avatar + name.
      // Name only truncates if it can't fit in the slot's actual width.
      const nameRowY = fy + tch + vs(4);
      const avR = vs(7 * uiSf);
      const vState = voiceStatusFor(p.id);
      const micR = vState === 'off' ? 0 : avR * 0.82;
      const micSpan = micR ? micR * 2 + vs(3) : 0;

      ctx.font = `600 ${vs(9 * uiSf)}px ${font}`;
      const nm = fitName(ctx, p.nickname, topSlotW / 2 - vs(12) - micSpan);
      const nmW = ctx.measureText(nm).width;

      // Row reads [mic][avatar][name] and is centered on the seat, so adding or
      // dropping the mic never nudges the name out from under the card fan.
      const padL = vs(5), padR = vs(8);
      const chipW = padL + micSpan + avR * 2 + vs(4) + nmW + padR;
      const chipX = slotCX - chipW / 2;
      const rowCY = nameRowY + avR;
      const micCX = chipX + padL + micR;
      const avCX = chipX + padL + micSpan + avR;

      ctx.save();
      rr(ctx, chipX, nameRowY - vs(2), chipW, avR * 2 + vs(4), vs(9));
      ctx.fillStyle = 'rgba(11,15,26,0.6)'; ctx.fill();
      ctx.strokeStyle = isCur ? `rgba(255,210,63,${0.35 + pulse * 0.25})` : 'rgba(139,147,168,0.18)';
      ctx.lineWidth = vs(1); ctx.stroke();
      ctx.restore();

      if (micR) micPip(ctx, micCX, rowCY, micR, vState);
      seatAvatar(avCX, rowCY, avR, pColor(p), isCur, p);

      ctx.fillStyle = isCur ? '#ffd23f' : '#e8ebf3';
      ctx.font = `600 ${vs(9 * uiSf)}px ${font}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(nm, avCX + avR + vs(4), rowCY);

      badge(fx + fanW + vs(3), fy + vs(3), cc, p.id);
      if (cc === 1) unoTag(slotCX, fy + tch + nameRowH + vs(3));
    });

    // ── SIDE helper ───────────────────────────────────────────────────────────
    const maxSideSlots = Math.max(nLeft, nRight);
    // Smaller cards when many players
    const scw = Math.min(SIDE_W * 0.42, CH / (Math.max(maxSideSlots, 1) * 1.3), vs(24 * sf));
    const sch = scw * 1.45;
    // Use extreme vertical space - extend into all available margins
    const sideAvailH = CH * 1.8; // Maximum extension for spacing

    function drawSide(p, isLeft, slotIdx, nSlots) {
      const isCur = p.id === curPlayer;
      const cc = p.cardCount || 0;
      // Show minimal cards to reduce height per player slot
      const maxCards = nSlots >= 5 ? 2 : 3;
      const ms = Math.min(cc, maxCards);
      const ov = Math.min(sch * 0.25, vs(3));
      const fanH = sch + Math.max(ms - 1, 0) * ov;
      const slotH = sideAvailH / nSlots;
      const startY = CY - (sideAvailH - CH) / 2; // Center the extended range
      const cy2 = startY + slotH * slotIdx + slotH / 2;
      const fx = isLeft ? SIDE_W / 2 - scw / 2 : W - SIDE_W / 2 - scw / 2;
      const fy = cy2 - fanH / 2;

      if (isCur && ms > 0) glowBox(fx - vs(3), fy - vs(3), scw + vs(6), fanH + vs(6));

      const sideBack = seatCardBack(scw, sch);
      for (let c = 0; c < ms; c++) ctx.drawImage(sideBack, fx, fy + c * ov, scw, sch);
      if (ms === 0) {
        ctx.save(); ctx.globalAlpha = 0.12;
        rr(ctx, fx, cy2 - sch / 2, scw, sch, vs(5));
        ctx.strokeStyle = '#e8ebf3'; ctx.lineWidth = vs(1); ctx.stroke(); ctx.restore();
      }

      // Name and avatar below cards - compact for many players
      const pileCX = fx + scw / 2;
      const nameY = fy + fanH + vs(3);
      const avR = vs(6 * uiSf);

      // Mic sits left of the avatar and the pair is centered in the column, so
      // the badge never rides on top of the avatar or the name beneath it.
      const vState = voiceStatusFor(p.id);
      const micR = vState === 'off' ? 0 : avR * 0.8;
      const micGap = micR ? vs(3) : 0;
      const groupW = micR * 2 + micGap + avR * 2;
      const groupX = pileCX - groupW / 2;
      const avCX = groupX + micR * 2 + micGap + avR;

      if (micR) micPip(ctx, groupX + micR, nameY + avR, micR, vState);
      seatAvatar(avCX, nameY + avR, avR, pColor(p), isCur, p);

      // Name below avatar — full width of the side column before truncating
      ctx.font = `600 ${vs(8 * uiSf)}px ${font}`;
      const nm = fitName(ctx, p.nickname, SIDE_W - vs(10));
      ctx.fillStyle = isCur ? '#ffd23f' : '#e8ebf3';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = vs(2);
      ctx.fillText(nm, pileCX, nameY + avR * 2 + vs(1));
      ctx.shadowBlur = 0;

      badge(isLeft ? fx + scw + vs(8 * uiSf) : fx - vs(8 * uiSf), cy2 - fanH / 2 + vs(4), cc, p.id);
      if (cc === 1) unoTag(pileCX, fy - vs(10));
    }

    // Draw left side bottom-to-top for correct clockwise flow
    leftOps.forEach((p, i) => drawSide(p, true, nLeft - 1 - i, nLeft));
    rightOps.forEach((p, i) => drawSide(p, false, i, nRight));
  }


  function drawPiles(ctx, discardTop, activeColor, drawCount, W, H) {
    const L = centerLayout(W, H);
    const { CX, CY, cw, ch, dx, dcx, dy, sideBtnSz, smCX, smCY, countY, dirY } = L;

    const rects = {};

    // ── Projection core: the holographic diamond the piles sit on ──
    ctx.save();
    ctx.translate(CX, CY);
    ctx.rotate(Math.PI / 4);
    const bgSize = cw * 1.8;
    ctx.fillStyle = 'rgba(19,26,43,0.35)';
    ctx.strokeStyle = 'rgba(139,147,168,0.18)';
    ctx.lineWidth = vs(1.5);
    rr(ctx, -bgSize / 2, -bgSize / 2, bgSize, bgSize, vs(16));
    ctx.fill(); ctx.stroke();
    // Inner prism trace
    const inSize = bgSize * 0.8;
    const ppg = ctx.createLinearGradient(-inSize / 2, -inSize / 2, inSize / 2, inSize / 2);
    ppg.addColorStop(0, 'rgba(255,59,92,0.12)');
    ppg.addColorStop(0.33, 'rgba(255,210,63,0.12)');
    ppg.addColorStop(0.66, 'rgba(46,232,138,0.12)');
    ppg.addColorStop(1, 'rgba(61,157,255,0.12)');
    ctx.strokeStyle = ppg;
    rr(ctx, -inSize / 2, -inSize / 2, inSize, inSize, vs(12));
    ctx.stroke();
    ctx.restore();

    // ── Special Mode (Top Left) — glass diamond, blue emissive edge ──
    ctx.save();
    ctx.translate(smCX, smCY);
    ctx.rotate(Math.PI / 4);
    ctx.shadowColor = '#3d9dff'; ctx.shadowBlur = vs(6);
    rr(ctx, -sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz, sideBtnSz, vs(6));
    ctx.fillStyle = 'rgba(61,157,255,0.12)'; ctx.fill();
    ctx.strokeStyle = 'rgba(61,157,255,0.55)'; ctx.lineWidth = vs(1.5); ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.fillStyle = '#cfe5ff'; ctx.font = `700 ${vs(8)}px ${displayFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = vs(2);
    ctx.fillText('SPECIAL', smCX, smCY - vs(5));
    ctx.fillText('MODE', smCX, smCY + vs(5));
    ctx.restore();

    // Deck (left) — dips as a card is pulled off
    _pressWrap(ctx, 'deck', dx + cw / 2, dy + ch / 2);
    const deckSc = deckBumpScale();
    ctx.save();
    ctx.translate(dx + cw / 2, dy + ch / 2);
    ctx.scale(deckSc, deckSc);
    ctx.translate(-(dx + cw / 2), -(dy + ch / 2));
    for (let i = 2; i >= 0; i--) _cardBack(ctx, dx + i * vs(1.5), dy - i * vs(1.5), cw, ch);
    ctx.restore();
    ctx.restore();
    rects.draw = { x: dx, y: dy, w: cw, h: ch };

    // Draw Deck Count — under the draw pile only
    ctx.save();
    ctx.beginPath();
    ctx.arc(dx + cw / 2, countY, vs(10), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(5,7,13,0.8)'; ctx.fill();
    ctx.strokeStyle = 'rgba(139,147,168,0.4)'; ctx.lineWidth = vs(1); ctx.stroke();
    ctx.fillStyle = '#e8ebf3'; ctx.font = `600 ${vs(9)}px ${dataFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(drawCount, dx + cw / 2, countY);
    ctx.restore();

    // Discard (right)
    if (discardTop) {
      const stack = (typeof Game !== 'undefined' && Game.discardStack) ? Game.discardStack : [];
      const depth = Math.min(stack.length, 4);
      for (let si = 0; si < depth - 1; si++) {
        const e = stack[si];
        ctx.save(); ctx.translate(dcx + cw / 2, dy + ch / 2);
        ctx.rotate((e.rot || 0) * Math.PI / 180);
        _cardBack(ctx, -cw / 2, -ch / 2, cw, ch); ctx.restore();
      }
      // Active color halo under the top discard — the table's "current light"
      if (activeColor && activeColor !== 'wild' && CardColors[activeColor]) {
        ctx.save();
        const halo = ctx.createRadialGradient(dcx + cw / 2, CY, cw * 0.2, dcx + cw / 2, CY, cw * 1.1);
        halo.addColorStop(0, hexA(CardColors[activeColor].fill, 0.22));
        halo.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(dcx - cw * 0.6, dy - cw * 0.4, cw * 2.2, ch + cw * 0.8);
        ctx.restore();
      }
      ctx.save(); ctx.translate(dcx + cw / 2, dy + ch / 2);
      drawCard(ctx, discardTop, -cw / 2, -ch / 2, cw, ch, { faceUp: true, foilPhase: 0.5 });
      ctx.restore();
    }
    rects.discard = { x: dcx, y: dy, w: cw, h: ch };

    // Direction arrow under the discard pile (same Y as count, different X)
    const _pulse = osc(500);
    ctx.save(); ctx.globalAlpha = 0.45 + _pulse * 0.25;
    ctx.fillStyle = '#e8ebf3'; ctx.font = `400 ${vs(20)}px ${font}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(dir_global === 1 ? '↻' : '↺', dcx + cw / 2, dirY);
    ctx.restore();

    return rects;
  }

  // Tracked externally
  let dir_global = 1;
  function drawDirectionArrow(ctx, dir) { dir_global = dir; }

  function drawActionButtons(ctx, state, W, H) {
    const L = centerLayout(W, H);
    const { CX, sideBtnSz, unoCX, unoCY, ciCX: cix, ciCY: ciy, passCX, passCY } = L;

    const rects = {};
    const hasDrawn = state.hasDrawnThisTurn || false;
    const pulse3 = osc(180);

    // ── UNO Button (Bottom Left 4-color Diamond) ──────────────────────────
    // A plain spectator can never call UNO, so the diamond is left out rather
    // than drawn dead. God Mode keeps it as the shortcut for fining a player.
    const showUno = !state.isSpectator || state.isGodMode;
    if (showUno) {
      _pressWrap(ctx, 'uno', unoCX, unoCY);
      ctx.save();
      ctx.translate(unoCX, unoCY);
      ctx.rotate(Math.PI / 4);
      ctx.beginPath();
      rr(ctx, -sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz, sideBtnSz, vs(6));
      ctx.clip();
      const gOp = state.unoHighlight ? 0.95 : 0.35;
      ctx.fillStyle = `rgba(46, 232, 138, ${gOp})`; ctx.fillRect(-sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz / 2, sideBtnSz / 2);
      ctx.fillStyle = `rgba(255, 59, 92, ${gOp})`; ctx.fillRect(0, -sideBtnSz / 2, sideBtnSz / 2, sideBtnSz / 2);
      ctx.fillStyle = `rgba(61, 157, 255, ${gOp})`; ctx.fillRect(0, 0, sideBtnSz / 2, sideBtnSz / 2);
      ctx.fillStyle = `rgba(255, 210, 63, ${gOp})`; ctx.fillRect(-sideBtnSz / 2, 0, sideBtnSz / 2, sideBtnSz / 2);
      rr(ctx, -sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz, sideBtnSz, vs(6));
      ctx.strokeStyle = state.unoHighlight ? 'rgba(255,255,255,0.9)' : 'rgba(5,7,13,0.7)';
      ctx.lineWidth = vs(3); ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(unoCX, unoCY);
      ctx.rotate(Math.PI / 4);
      if (state.unoHighlight) {
        ctx.shadowColor = '#fff'; ctx.shadowBlur = vs(10 + pulse3 * 10);
      } else {
        ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = vs(6);
      }
      rr(ctx, -sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz, sideBtnSz, vs(6));
      ctx.strokeStyle = 'rgba(5,7,13,0.8)'; ctx.lineWidth = vs(2); ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(unoCX, unoCY);
      ctx.fillStyle = state.unoHighlight ? '#fff' : 'rgba(255,255,255,0.6)';
      ctx.font = `700 ${vs(14)}px ${displayFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = vs(3);
      ctx.fillText(state.isGodMode ? 'FINE' : 'UNO!', 0, 0);
      ctx.restore();

      ctx.restore(); // close _pressWrap('uno')
      if (state.unoHighlight) {
        rects.uno = { x: unoCX - sideBtnSz / 2, y: unoCY - sideBtnSz / 2, w: sideBtnSz, h: sideBtnSz };
      }
    }

    // ── Color indicator (Top Right) — the active light source ─────────────
    if (state.activeColor && state.activeColor !== 'wild') {
      const ci = CardColors[state.activeColor];
      ctx.save();
      ctx.translate(cix, ciy);
      ctx.rotate(Math.PI / 4);
      ctx.shadowColor = ci.fill; ctx.shadowBlur = vs(10);
      rr(ctx, -sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz, sideBtnSz, vs(6));
      ctx.fillStyle = ci.fill; ctx.fill();
      const gl = ctx.createLinearGradient(-sideBtnSz / 2, -sideBtnSz / 2, sideBtnSz / 2, sideBtnSz / 2);
      gl.addColorStop(0, 'rgba(255,255,255,0.4)');
      gl.addColorStop(1, 'rgba(0,0,0,0.1)');
      ctx.fillStyle = gl; ctx.fill();
      ctx.strokeStyle = 'rgba(5,7,13,0.45)'; ctx.lineWidth = vs(2); ctx.stroke();
      ctx.restore();
    }

    // ── Pass/Draw Arrow Button (Bottom Right) ──────────────────────────
    // Spectators (God Mode included) never take a turn, so no pass control.
    if (!state.isSpectator) {
      _pressWrap(ctx, 'pass', passCX, passCY);
      ctx.save();
      ctx.translate(passCX, passCY);
      ctx.rotate(Math.PI / 4);
      const pSide = sideBtnSz;
      const pg = ctx.createLinearGradient(-pSide / 2, -pSide / 2, pSide / 2, pSide / 2);
      if (state.isMyTurn && hasDrawn) {
        ctx.shadowColor = '#3d9dff'; ctx.shadowBlur = vs(12);
        pg.addColorStop(0, '#5fb0ff'); pg.addColorStop(1, '#1d64c4');
      } else if (state.isMyTurn && state.pendingDraw > 0) {
        ctx.shadowColor = '#ff3b5c'; ctx.shadowBlur = vs(12 + pulse3 * 8);
        pg.addColorStop(0, `rgba(255,59,92,${0.7 + pulse3 * 0.25})`);
        pg.addColorStop(1, `rgba(140,10,35,${0.7 + pulse3 * 0.25})`);
      } else if (state.isMyTurn) {
        ctx.shadowColor = '#3d9dff'; ctx.shadowBlur = vs(12);
        pg.addColorStop(0, '#5fb0ff'); pg.addColorStop(1, '#1d64c4');
      } else {
        pg.addColorStop(0, 'rgba(232,235,243,0.07)');
        pg.addColorStop(1, 'rgba(232,235,243,0.03)');
      }
      ctx.fillStyle = pg;
      rr(ctx, -pSide / 2, -pSide / 2, pSide, pSide, vs(6));
      ctx.fill();
      ctx.strokeStyle = state.isMyTurn ? 'rgba(5,7,13,0.4)' : 'rgba(139,147,168,0.15)';
      ctx.lineWidth = vs(2); ctx.stroke();
      ctx.restore();

      // Icon — forced-draw count, else a chevron pointing the way play flows.
      ctx.save();
      ctx.fillStyle = state.isMyTurn ? '#fff' : 'rgba(232,235,243,0.25)';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = vs(3);
      if (state.pendingDraw > 0 && state.isMyTurn) {
        ctx.font = `700 ${vs(14)}px ${displayFont}`;
        ctx.fillText(`+${state.pendingDraw}`, passCX, passCY);
      } else {
        // Direction chevron pointing the way the turn passes: left when play is
        // clockwise (direction 1), right when counter-clockwise (-1). Drawn as a
        // vector, nudged toward its tip by ox so the arrowhead reads optically
        // centred in the diamond (a bare chevron is bounding-box centred but
        // leans back toward its tails).
        const dirSign = state.direction === -1 ? 1 : -1; // +1 → point right
        const hw = vs(6), hh = vs(7.5);
        const ox = dirSign * hw * 0.3;
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = vs(3.2);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(passCX + ox - dirSign * hw, passCY - hh);
        ctx.lineTo(passCX + ox + dirSign * hw, passCY);
        ctx.lineTo(passCX + ox - dirSign * hw, passCY + hh);
        ctx.stroke();
      }
      ctx.restore();
      ctx.restore(); // close _pressWrap('pass')
      rects.draw = { x: passCX - sideBtnSz / 2, y: passCY - sideBtnSz / 2, w: sideBtnSz, h: sideBtnSz };
    }

    // ── God Mode Controls — measured glass pill above the hand ─────────────
    if (state.isGodMode) {
      const HAND_H = H * 0.26;
      const handTopY = H - HAND_H - vs(4);
      const gmY = handTopY - vs(22);
      // Show the bar even before a seat resolves, or the arrows vanish and the
      // god has no way to pick whose hand to watch.
      const label = state.spectatingPlayerName
        ? `👁 God Mode: ${state.spectatingPlayerName}`
        : '👁 God Mode';

      ctx.save();
      ctx.font = `700 ${vs(13)}px ${displayFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(label).width;
      const ph = vs(26);
      const pw = tw + vs(28);
      const px = CX - pw / 2;
      const py = gmY - ph / 2;

      rr(ctx, px, py, pw, ph, vs(13));
      ctx.fillStyle = 'rgba(11,15,26,0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(139,147,168,0.35)';
      ctx.lineWidth = vs(1);
      ctx.stroke();

      ctx.fillStyle = '#fff';
      ctx.shadowColor = '#000'; ctx.shadowBlur = vs(3);
      ctx.fillText(label, CX, gmY);
      ctx.shadowBlur = 0;

      const arrW = vs(36);
      const arrH = vs(28);
      const gap = vs(8);
      const leftX = px - gap - arrW / 2;
      const rightX = px + pw + gap + arrW / 2;

      _pressWrap(ctx, 'god-left', leftX, gmY);
      ctx.beginPath(); rr(ctx, leftX - arrW / 2, gmY - arrH / 2, arrW, arrH, vs(5));
      ctx.fillStyle = 'rgba(5,7,13,0.6)'; ctx.fill();
      ctx.strokeStyle = 'rgba(139,147,168,0.3)'; ctx.lineWidth = vs(1); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillText('◀', leftX, gmY);
      ctx.restore();
      rects.godLeft = { x: leftX - arrW / 2, y: gmY - arrH / 2, w: arrW, h: arrH };

      _pressWrap(ctx, 'god-right', rightX, gmY);
      ctx.beginPath(); rr(ctx, rightX - arrW / 2, gmY - arrH / 2, arrW, arrH, vs(5));
      ctx.fillStyle = 'rgba(5,7,13,0.6)'; ctx.fill();
      ctx.strokeStyle = 'rgba(139,147,168,0.3)'; ctx.lineWidth = vs(1); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillText('▶', rightX, gmY);
      ctx.restore();
      rects.godRight = { x: rightX - arrW / 2, y: gmY - arrH / 2, w: arrW, h: arrH };
      ctx.restore();
    }

    return rects;
  }

  function drawTurnIndicator(ctx, isMyTurn, W, H, activeColor) {
    if (!isMyTurn) return;
    const pulse = osc(318); // ~2s emissive breath
    const HAND_H = H * 0.26;
    const handTopY = H - HAND_H - vs(4);
    const colHex = (activeColor && activeColor !== 'wild' && CardColors[activeColor])
      ? CardColors[activeColor].fill
      : '#e8ebf3';

    // ── Emissive line along the hand area's top edge, in the active color ──
    const glow = ctx.createLinearGradient(W * 0.1, 0, W * 0.9, 0);
    glow.addColorStop(0, 'transparent');
    glow.addColorStop(0.5, hexA(colHex, 0.4 + pulse * 0.3));
    glow.addColorStop(1, 'transparent');
    ctx.save();
    ctx.shadowColor = hexA(colHex, 0.5 + pulse * 0.4);
    ctx.shadowBlur = vs(10 + pulse * 6);
    ctx.fillStyle = glow;
    ctx.fillRect(0, handTopY, W, vs(2));
    ctx.restore();

    // ── "YOUR TURN" glass pill centered above the hand (same position/size) ──
    const label = 'YOUR TURN';
    const turnSc = chromeScale(_chrome.turnAt, 380);
    ctx.save();
    ctx.globalAlpha = chromeAlpha(_chrome.turnAt, 180);
    ctx.font = `700 ${vs(13)}px ${displayFont}`;
    const tw = ctx.measureText(label).width;
    const ph = vs(22), pw = tw + vs(24);
    const px = W / 2 - pw / 2;
    const py = handTopY - ph - vs(10);
    ctx.translate(W / 2, py + ph / 2);
    ctx.scale(turnSc, turnSc);
    ctx.translate(-W / 2, -(py + ph / 2));

    // Glass body
    rr(ctx, px, py, pw, ph, vs(11));
    ctx.fillStyle = 'rgba(11,15,26,0.82)';
    ctx.fill();

    // Emissive pulsing border in the active-turn color
    ctx.shadowColor = colHex;
    ctx.shadowBlur = vs(6 + pulse * 8);
    rr(ctx, px, py, pw, ph, vs(11));
    ctx.strokeStyle = hexA(colHex, 0.5 + pulse * 0.45);
    ctx.lineWidth = vs(1.3);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Label text
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, W / 2, py + ph / 2);
    ctx.restore();
  }


  function drawColorPicker(ctx, W, H) {
    ctx.fillStyle = 'rgba(5,7,13,0.85)'; ctx.fillRect(0, 0, W, H);
    ctx.save();
    applyChromeIntro(ctx, W, H, _chrome.pickerAt);

    // Title
    ctx.fillStyle = '#e8ebf3'; ctx.font = `700 ${vs(18)}px ${displayFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Pick a color', W / 2, H * 0.33);

    const sz = vs(60), gap = vs(12);
    const _ac = (typeof getActiveCardColors === 'function') ? getActiveCardColors() : CardColors;
    const cols = [
      { k: 'red', f: _ac.red.fill, l: 'Red' },
      { k: 'blue', f: _ac.blue.fill, l: 'Blue' },
      { k: 'green', f: _ac.green.fill, l: 'Green' },
      { k: 'yellow', f: _ac.yellow.fill, l: 'Yellow' },
    ];
    const tw = sz * 4 + gap * 3;
    const sx = (W - tw) / 2, sy = H * 0.40;
    const rects = [];

    cols.forEach((c, i) => {
      const bx = sx + i * (sz + gap);
      _pressWrap(ctx, 'color-' + i, bx + sz / 2, sy + sz / 2);
      ctx.save();
      ctx.shadowColor = c.f; ctx.shadowBlur = vs(14);
      rr(ctx, bx, sy, sz, sz, vs(14));
      const bg = ctx.createLinearGradient(bx, sy, bx, sy + sz);
      bg.addColorStop(0, c.f);
      bg.addColorStop(1, hexA(c.f, 0.75));
      ctx.fillStyle = bg; ctx.fill();
      rr(ctx, bx, sy, sz, sz, vs(14));
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = vs(1.5); ctx.stroke();
      ctx.restore();

      ctx.fillStyle = 'rgba(232,235,243,0.8)'; ctx.font = `600 ${vs(10)}px ${font}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(c.l, bx + sz / 2, sy + sz + vs(6));

      ctx.restore(); // close _pressWrap('color-'+i)
      rects.push({ x: bx, y: sy, w: sz, h: sz, color: c.k });
    });
    ctx.restore();
    return rects;
  }

  function drawWinScreen(ctx, name, isHost, W, H) {
    ctx.fillStyle = 'rgba(5,7,13,0.9)'; ctx.fillRect(0, 0, W, H);
    ctx.save();
    applyChromeIntro(ctx, W, H, _chrome.winAt);

    // Animated confetti
    const t = REDUCED ? 0 : Date.now() / 1000;
    ctx.save();
    for (let i = 0; i < 50; i++) {
      const seed = i * 137.5;
      const cx = (seed * 3.7 + t * 30 * ((i % 3) + 1)) % W;
      const cy = (seed * 2.3 + t * 50 * ((i % 2) + 1)) % (H * 0.7);
      const sz = vs(2 + (i % 4));
      ctx.fillStyle = ['#ff3b5c', '#ffd23f', '#2ee88a', '#3d9dff', '#b06bff', '#ff7a45'][i % 6];
      ctx.globalAlpha = 0.5 + Math.sin(t + i) * 0.3;
      ctx.fillRect(cx, cy, sz, sz * 0.6);
    }
    ctx.restore();

    ctx.save();
    ctx.shadowColor = '#ffd23f'; ctx.shadowBlur = vs(25);
    ctx.fillStyle = '#ffd23f'; ctx.font = `700 ${vs(32)}px ${displayFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('🎉 WINNER!', W / 2, H * 0.34);
    ctx.restore();

    ctx.fillStyle = '#fff'; ctx.font = `700 ${vs(22)}px ${displayFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(name, W / 2, H * 0.42);

    if (isHost) {
      const bw = vs(160), bh = vs(48), bx = W / 2 - bw / 2, by = H * 0.52;
      _pressWrap(ctx, 'play-again', W / 2, by + bh / 2);
      ctx.save(); ctx.shadowColor = '#ff3b5c'; ctx.shadowBlur = vs(14);
      rr(ctx, bx, by, bw, bh, vs(14));
      ctx.fillStyle = 'rgba(255,59,92,0.16)'; ctx.fill();
      rr(ctx, bx, by, bw, bh, vs(14));
      ctx.strokeStyle = 'rgba(255,59,92,0.75)'; ctx.lineWidth = vs(1.5); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `700 ${vs(16)}px ${displayFont}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowBlur = 0; ctx.fillText('Play Again', W / 2, by + bh / 2);
      ctx.restore();
      ctx.restore(); // close _pressWrap('play-again')
      ctx.restore(); // chrome intro
      return { playAgain: { x: bx, y: by, w: bw, h: bh } };
    }
    ctx.fillStyle = 'rgba(232,235,243,0.4)'; ctx.font = `500 ${vs(13)}px ${font}`;
    ctx.textAlign = 'center'; ctx.fillText('Waiting for host...', W / 2, H * 0.54);
    ctx.restore();
    return {};
  }

  function drawTurnTimer(ctx, turnTimer, myId, W, H) {
    if (!turnTimer) return;
    const { playerId, startTime, durationMs } = turnTimer;
    // Safeguard: validate startTime
    if (!startTime || startTime > Date.now()) return;
    const elapsed = Date.now() - startTime;
    const remaining = Math.max(0, durationMs - elapsed);
    const fraction = remaining / durationMs;
    const secs = Math.ceil(remaining / 1000);

    const L = centerLayout(W, H);
    const isMe = playerId === myId;
    const DANGER = fraction < 0.33;
    const color = DANGER
      ? hexA('#ff3b5c', REDUCED ? 0.9 : 0.75 + Math.sin(Date.now() / 150) * 0.25)
      : 'rgba(255,210,63,0.9)';

    // Position: exact center above the cards (same gap as piles)
    const timerX = L.CX;
    const timerY = L.dy - vs(26);
    const r = vs(14);
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + 2 * Math.PI * fraction;

    ctx.save();
    // Track — a faint glass ring
    ctx.beginPath(); ctx.arc(timerX, timerY, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(139,147,168,0.15)'; ctx.lineWidth = vs(2.5); ctx.stroke();
    // Arc — thin glowing sweep
    ctx.beginPath(); ctx.arc(timerX, timerY, r, startAngle, endAngle);
    ctx.strokeStyle = color; ctx.shadowColor = color; ctx.shadowBlur = vs(8);
    ctx.lineWidth = vs(2.5); ctx.lineCap = 'round'; ctx.stroke();
    // Secs — data face readout
    ctx.fillStyle = DANGER ? color : 'rgba(232,235,243,0.85)';
    ctx.font = `600 ${vs(10)}px ${dataFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowBlur = 0;
    ctx.fillText(secs + 's', timerX, timerY);
    ctx.restore();
  }

  // ── Layout helpers for animation system ──────────────────────────────────────
  // Pure computation — no drawing. These use the EXACT same formulas as the
  // drawing functions so flying cards always start/end at correct positions.

  /** Returns the deck (draw pile) center and card dimensions in canvas pixels. */
  function getDeckPosition(W, H) {
    const L = centerLayout(W, H);
    return {
      cx: L.dx + L.cw / 2,
      cy: L.CY,
      w: L.cw,
      h: L.ch,
    };
  }

  /** Returns the discard pile center and card dimensions in canvas pixels.
   *  MUST mirror drawPiles() exactly — fly animations land on this point. */
  function getDiscardPosition(W, H) {
    const L = centerLayout(W, H);
    return {
      cx: L.dcx + L.cw / 2,
      cy: L.CY,
      w: L.cw,
      h: L.ch,
    };
  }

  /** Returns the local player's hand area center and card dimensions. */
  function getHandTarget(W, H) {
    const SIDE_W = W * 0.16;
    const HAND_H = H * 0.26;
    const handW = W - 2 * SIDE_W;
    const cw = Math.min(handW * 0.13, HAND_H * 0.82, vs(72));
    const ch = cw * 1.45;
    return {
      cx: W / 2,
      cy: H - ch / 2 - vs(16),
      w: cw,
      h: ch,
      rotation: 0,
    };
  }

  /**
   * Returns an array of opponent position descriptors.
   * Each entry: { id, side: 'top'|'left'|'right', cx, cy, rotation }
   * Uses the exact same nLeft/nRight/nTop distribution as drawOpponents().
   */
  function getOpponentPositions(players, myId, W, H) {
    if (!players || !players.length) return [];
    const myIdx = players.findIndex(p => p.id === myId);
    let opps = [];
    if (myIdx === -1) {
      opps = [...players];
    } else {
      for (let i = 1; i < players.length; i++) opps.push(players[(myIdx + i) % players.length]);
    }
    if (!opps.length) return [];
    const n = opps.length;

    // Zone constants (same as drawOpponents)
    const SIDE_W = W * 0.16;
    const TOP_H = H * 0.26;
    const HAND_H = H * 0.26;
    const CX = SIDE_W, CY = TOP_H;
    const CW = W - 2 * SIDE_W, CH = H - TOP_H - HAND_H;

    // Distribution (same as drawOpponents)
    let nTop, nLeft, nRight;
    if (n === 1) { nTop = 1; nLeft = 0; nRight = 0; }
    else if (n === 2) { nTop = 2; nLeft = 0; nRight = 0; }
    else if (n === 3) { nTop = 1; nLeft = 1; nRight = 1; }
    else if (n === 4) { nTop = 2; nLeft = 1; nRight = 1; }
    else if (n === 5) { nTop = 3; nLeft = 1; nRight = 1; }
    else if (n === 6) { nTop = 2; nLeft = 2; nRight = 2; }
    else if (n <= 9) { nLeft = Math.floor(n / 3); nRight = Math.floor(n / 3); nTop = n - nLeft - nRight; }
    else if (n <= 12) { nLeft = Math.ceil(n / 3); nRight = Math.floor(n / 3); nTop = n - nLeft - nRight; }
    else { nLeft = Math.round(n / 3); nRight = Math.round(n / 3); nTop = n - nLeft - nRight; }

    const leftOps = opps.slice(0, nLeft);
    const rightOps = opps.slice(n - nRight);
    const topOps = opps.slice(nLeft, n - (nRight || 0));

    const results = [];

    // ── Seat geometry: MUST mirror drawOpponents exactly ──────────────────────
    // Fly animations land on these points; any drift from the drawn layout makes
    // cards visually arrive at a neighboring player's seat.

    // Dynamic seat scale — MUST match drawOpponents
    const sf = seatScaleFor(n);

    // Top row (same as drawOpponents: fan is centered on slotCX at fy = vs(6))
    const tcw = Math.min(CW / (Math.max(nTop, 1) * 4.0), TOP_H * 0.25 * sf, vs(24 * sf));
    const tch = tcw * 1.45;
    const topSlotW = nTop > 0 ? CW / nTop : CW;
    topOps.forEach((p, i) => {
      const slotCX = CX + topSlotW * i + topSlotW / 2;
      results.push({ id: p.id, side: 'top', cx: slotCX, cy: vs(6) + tch / 2, rotation: 180, w: tcw, h: tch });
    });

    // Side columns (same as drawOpponents drawSide: slots spread over CH * 1.8
    // centered on the middle zone, left column reversed bottom-to-top)
    const maxSideSlots = Math.max(nLeft, nRight);
    const scw = Math.min(SIDE_W * 0.42, CH / (Math.max(maxSideSlots, 1) * 1.3), vs(24 * sf));
    const sch = scw * 1.45;
    const sideAvailH = CH * 1.8;
    const startY = CY - (sideAvailH - CH) / 2;

    leftOps.forEach((p, i) => {
      const slotH = sideAvailH / nLeft;
      const slotIdx = nLeft - 1 - i; // Reverse: first player at bottom
      const cy = startY + slotH * slotIdx + slotH / 2;
      results.push({ id: p.id, side: 'left', cx: SIDE_W / 2, cy, rotation: -90, w: scw, h: sch });
    });

    rightOps.forEach((p, i) => {
      const slotH = sideAvailH / nRight;
      const cy = startY + slotH * i + slotH / 2;
      results.push({ id: p.id, side: 'right', cx: W - SIDE_W / 2, cy, rotation: 90, w: scw, h: sch });
    });

    return results;
  }

  // Where a card drawn by this opponent should finish: the rightmost card of
  // a stack of `cardCount`, upright, on the same pixels the seat draws.
  function classicOpponentDrawLand(players, myId, W, H, playerId, cardCount) {
    const seats = getOpponentPositions(players, myId, W, H);
    const seat = seats.find(s => s.id === playerId);
    if (!seat) return null;
    const n = seats.length;
    const count = Math.max(cardCount | 0, 1);
    if (seat.side === 'top') {
      const nTop = seats.filter(s => s.side === 'top').length;
      const maxCards = nTop >= 7 ? 3 : (nTop >= 5 ? 4 : (n <= 2 ? 7 : 5));
      const ms = Math.min(count, maxCards);
      const CW = W - 2 * (W * 0.16);
      const topSlotW = CW / Math.max(nTop, 1);
      const ov = Math.min(seat.w * 0.35, (topSlotW * 0.65 - seat.w) / Math.max(ms - 1, 1));
      const fanW = seat.w + (ms - 1) * ov;
      const left = seat.cx - fanW / 2 + (ms - 1) * ov;
      return { cx: left + seat.w / 2, cy: seat.cy, rot: 0, w: seat.w, h: seat.h };
    }
    const nSide = seats.filter(s => s.side === seat.side).length;
    const maxCards = nSide >= 5 ? 2 : 3;
    const ms = Math.min(count, maxCards);
    const ov = Math.min(seat.h * 0.25, vs(3));
    const fanH = seat.h + (ms - 1) * ov;
    return {
      cx: seat.cx,
      cy: seat.cy - fanH / 2 + (ms - 1) * ov + seat.h / 2,
      rot: 0, w: seat.w, h: seat.h,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ── "New" table design (New_UI mockups) ─────────────────────────────────────
  // Opt-in second design. Coordinates are the mockup's 1600×900 canvas scaled
  // by `u`; the original functions above are untouched and the public API
  // picks one set or the other. Each n* layout helper feeds both drawing and
  // the fly-animation targets, so cards always land where seats are drawn.
  // ═══════════════════════════════════════════════════════════════════════════
  const DESIGN_KEY = 'uno_table_design';
  let _design = 'new';
  try { if (localStorage.getItem(DESIGN_KEY) === 'original') _design = 'original'; } catch (e) { /* storage blocked */ }
  const isNew = () => _design === 'new';
  function getDesign() { return _design; }
  function _applyDesign() {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.classList.toggle('ui-new', isNew());
    if (isNew() && document.fonts && document.fonts.load) {
      ['600 16px Unbounded', '700 16px Unbounded', '600 16px Manrope', '700 16px Manrope', '800 16px Manrope']
        .forEach(f => document.fonts.load(f).catch(() => {}));
    }
  }
  function setDesign(d) {
    _design = d === 'original' ? 'original' : 'new';
    try { localStorage.setItem(DESIGN_KEY, _design); } catch (e) { /* storage blocked */ }
    _applyDesign();
  }
  if (typeof document !== 'undefined') {
    if (document.body) _applyDesign();
    else document.addEventListener('DOMContentLoaded', _applyDesign);
  }

  const N = {
    bg: '#0b0f1a', panel: '#141a29', back: '#161c2c', ink: '#eef1f7', muted: '#9aa6bb',
    num: '#7f8ba1', gold: '#ffc53d', red: '#d1343d',
  };
  const NUM_FONT = "'Unbounded', 'Bricolage Grotesque', sans-serif";
  const UI_FONT = "'Manrope', 'Inter', sans-serif";
  const N_FACES = {
    red:    { fill: '#d1343d', text: '#ffffff', darkInk: false },
    blue:   { fill: '#3358d4', text: '#ffffff', darkInk: false },
    yellow: { fill: '#ffc53d', text: '#1f1500', darkInk: true },
    green:  { fill: '#2f9e63', text: '#06200f', darkInk: true },
  };
  const N_EMBLEM = ['#d1343d', '#ffc53d', '#2f9e63', '#3358d4'];
  const N_DOTS = ['#f4a261', '#8ecae6', '#b5e48c', '#ffb4a2', '#cdb4db',
                  '#a0c4ff', '#ffd6a5', '#9bf6ff', '#caffbf', '#ffc6ff'];

  // Equipped cosmetics win over the mockup colors; the starter items don't
  function nIsDefault(cat) {
    if (typeof Cosmetics === 'undefined' || !Cosmetics.getItem) return true;
    if (cat === 'table') return Cosmetics.active.table === Cosmetics.getItem('table-obsidian').table;
    if (cat === 'back') return Cosmetics.active.back === Cosmetics.getItem('back-prism').back;
    return CardColors.red.fill === Cosmetics.getItem('card-classic').palette.red.fill;
  }
  function _isDarkHex(hex) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return false;
    const n = parseInt(hex.slice(1, 7), 16);
    return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 128;
  }
  function nFace(color) {
    if (nIsDefault('cards')) return N_FACES[color] || N_FACES.red;
    const c = CardColors[color] || CardColors.red;
    return { fill: c.fill, text: c.text, darkInk: _isDarkHex(c.text) };
  }
  function nActiveHex(activeColor) {
    return (activeColor && N_FACES[activeColor]) ? nFace(activeColor).fill : null;
  }
  function _tint(hex, k) {
    const n = parseInt(hex.slice(1), 16);
    const m = (v) => Math.round(v + (255 - v) * k);
    return `rgb(${m((n >> 16) & 255)},${m((n >> 8) & 255)},${m(n & 255)})`;
  }

  function nLayout(W, H) {
    const u = Math.min(W / 1600, H / 900);
    const CX = W / 2, CY = H * 400 / 900;
    return {
      u, CX, CY, cw: 112 * u, ch: 162 * u,
      deckX: CX - 134 * u, discX: CX + 22 * u, pileY: CY - 81 * u,
      leftX: CX - 192 * u, rightX: CX + 192 * u, upY: CY - 50 * u, dnY: CY + 50 * u,
      dia: 64 * u, hitBox: 98 * u,
      timerY: CY - 117 * u, chipY: CY + 109 * u, pillY: CY + 160 * u,
    };
  }

  function nDiamond(ctx, cx, cy, side, r, fill, stroke, lw) {
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(Math.PI / 4);
    rr(ctx, -side / 2, -side / 2, side, side, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.shadowColor = 'transparent'; ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
    ctx.restore();
  }

  // The four-color diamond from the mockup's card backs
  function nEmblem(ctx, cx, cy, side, r, cols, holeFill) {
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(Math.PI / 4);
    rr(ctx, -side / 2, -side / 2, side, side, r); ctx.clip();
    const h = side / 2;
    ctx.fillStyle = cols[0]; ctx.fillRect(0, -h, h, h);
    ctx.fillStyle = cols[1]; ctx.fillRect(0, 0, h, h);
    ctx.fillStyle = cols[2]; ctx.fillRect(-h, 0, h, h);
    ctx.fillStyle = cols[3]; ctx.fillRect(-h, -h, h, h);
    ctx.restore();
    if (holeFill) nDiamond(ctx, cx, cy, side * 0.37, side * 0.12, holeFill);
  }

  function nCardBack(ctx, x, y, w, h) {
    if (typeof getCardVariant === 'function' && getCardVariant() === 'classic') {
      return _cardBackClassic(ctx, x, y, w, h);
    }
    return _cardBack(ctx, x, y, w, h);
  }

  function nDrawCard(ctx, card, x, y, w, h, opts = {}) {
    if (typeof getCardVariant === 'function' && getCardVariant() === 'classic') {
      return drawCardClassic(ctx, card, x, y, w, h, opts);
    }
    return drawCard(ctx, card, x, y, w, h, opts);
  }

  // ── Background: dot grid + soft pool of light + table ellipse (cached) ─────
  let _nBg = null;
  function nDrawBackground(ctx, W, H) {
    const def = nIsDefault('table');
    const TT = activeTheme().table;
    const key = `${W}x${H}:${def ? 'd' : TT.base.join()}`;
    if (!_nBg || _nBg.key !== key) {
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const g = c.getContext('2d');
      const L = nLayout(W, H), u = L.u;
      const base = def ? N.bg : TT.base[1];
      g.fillStyle = base; g.fillRect(0, 0, W, H);
      g.save();
      g.translate(W / 2, H * 0.44); g.scale(1, 0.6);
      const rg = g.createRadialGradient(0, 0, 0, 0, 0, 1000 * u);
      rg.addColorStop(0, def ? '#151c2e' : TT.base[0]);
      rg.addColorStop(0.72, base);
      rg.addColorStop(1, base);
      g.fillStyle = rg; g.fillRect(-W, -H * 2, W * 2, H * 4);
      g.restore();

      const sp = 26 * u, dr = Math.max(u * 1.1, 0.6);
      g.fillStyle = 'rgba(255,255,255,.045)';
      g.beginPath();
      for (let yy = sp / 2; yy < H; yy += sp) {
        for (let xx = sp / 2; xx < W; xx += sp) { g.moveTo(xx + dr, yy); g.arc(xx, yy, dr, 0, Math.PI * 2); }
      }
      g.fill();

      g.beginPath();
      g.ellipse(L.CX, L.CY - 8 * u, 520 * u, 240 * u, 0, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,255,255,.018)'; g.fill();
      g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = 1.5 * u; g.stroke();
      _nBg = { key, c };
    }
    ctx.drawImage(_nBg.c, 0, 0);
  }

  // ── Seats ───────────────────────────────────────────────────────────────────
  function nSeats(players, myId, W, H) {
    if (!players || !players.length) return null;
    const myIdx = players.findIndex(p => p.id === myId);
    let opps = [];
    if (myIdx === -1) opps = [...players];
    else for (let i = 1; i < players.length; i++) opps.push(players[(myIdx + i) % players.length]);
    if (!opps.length) return null;
    const n = opps.length;

    let nTop, nLeft, nRight;
    if (n <= 2) { nTop = n; nLeft = 0; nRight = 0; }
    else if (n === 3) { nTop = 1; nLeft = 1; nRight = 1; }
    else if (n === 4) { nTop = 2; nLeft = 1; nRight = 1; }
    else if (n === 5) { nTop = 3; nLeft = 1; nRight = 1; }
    else if (n === 6) { nTop = 2; nLeft = 2; nRight = 2; }
    else if (n <= 9) { nLeft = Math.floor(n / 3); nRight = Math.floor(n / 3); nTop = n - nLeft - nRight; }
    else if (n <= 12) { nLeft = Math.ceil(n / 3); nRight = Math.floor(n / 3); nTop = n - nLeft - nRight; }
    else { nLeft = Math.round(n / 3); nRight = Math.round(n / 3); nTop = n - nLeft - nRight; }
    const leftOps = opps.slice(0, nLeft);
    const rightOps = opps.slice(n - nRight);
    const topOps = opps.slice(nLeft, n - nRight);

    const L = nLayout(W, H), u = L.u;
    const xL = W * 0.1, xR = W * 0.9;
    const nSide = Math.max(nLeft, nRight);
    // Room size, not just the seats we can see. 2 players → 0, 20 players → 1.
    const room = myIdx === -1 ? n : n + 1;
    const crowd = Math.min(1, Math.max(0, (Math.min(room, 20) - 2) / 18));
    // Steady shrink: ~70u at 2 players, ~61u at 4, ~47u at 8, ~21u at 20.
    // The fit loop below pulls it down further when the fans would collide.
    let cw = 70 * Math.pow(0.30, crowd) * u;
    const handTop = H - 216 * u;
    const measure = () => {
      const ch = cw * 1.46;
      const step = Math.max(2.5 * u, cw * 0.22);
      const maxFan = cw >= 52 * u ? 7 : cw >= 34 * u ? 5 : 4;
      const fanW = cw + Math.max(maxFan - 1, 0) * step;
      const chipH = Math.max(16 * u, Math.min(26 * u, cw * 0.44));
      const blockH = ch + chipH + 10 * u;
      // Extra for the fan's tilt and the count badge on the right edge.
      const footprint = fanW + cw * 0.32 + 18 * u;
      const topSpan = nSide > 0 ? W * 0.62 : W * 0.86;
      const topGap = nTop > 1 ? topSpan / (nTop - 1) : Infinity;
      // Same band the seats are actually placed in: under the top row, above the hand.
      const fanTopY = 18 * u;
      const gap = 8 * u;
      const yFirst = fanTopY + blockH + gap + blockH / 2;
      const yLast = handTop - 22 * u - blockH / 2;
      const sideGap = nSide > 1 ? (yLast - yFirst) / (nSide - 1) : Infinity;
      return { ch, step, maxFan, fanW, chipH, blockH, footprint, topGap, sideGap, yFirst, yLast, fanTopY };
    };
    let m = measure();
    let guard = 0;
    while (guard++ < 28 && cw > 15 * u && (m.topGap < m.footprint || m.sideGap < m.blockH * 0.98)) {
      cw *= 0.94;
      m = measure();
    }
    const big = cw >= 40 * u;
    const rotStep = big ? 5 : 4;
    const blockWTop = nTop <= 1 ? 230 * u : Math.max(m.footprint, 88 * u);
    const blockWSide = Math.min(W * 0.2, Math.max(cw * 2.8, 92 * u));
    const base = {
      cw, ch: m.ch, big, blockH: m.blockH, step: m.step, rotStep, maxFan: m.maxFan, chipH: m.chipH,
    };
    const mk = (p, side, cx, fanTop, blockW) => ({
      ...base, blockW, id: p.id, p, side, cx, fanTop, cy: fanTop + m.blockH / 2,
      num: opps.indexOf(p) + 1,
      color: N_DOTS[players.findIndex(pl => pl.id === p.id) % N_DOTS.length],
    });

    const seats = [];
    const topSpan = nSide > 0 ? W * 0.62 : W * 0.86;
    const spacing = nTop > 1
      ? Math.min(topSpan / (nTop - 1), Math.max(m.footprint * 1.12, 320 * u))
      : 0;
    topOps.forEach((p, i) => seats.push(mk(
      p, 'top', L.CX + (i - (nTop - 1) / 2) * spacing, m.fanTopY, blockWTop
    )));
    // One opponent on a side sits at mid-table. Several share the band
    // between the top row and the local hand.
    const sideY = (j, cnt) => {
      if (cnt <= 1) return H * 0.40;
      return m.yFirst + (j / (cnt - 1)) * (m.yLast - m.yFirst);
    };
    leftOps.forEach((p, i) => {
      const cy = sideY(nLeft - 1 - i, nLeft);
      seats.push(mk(p, 'left', xL, cy - m.blockH / 2, blockWSide));
    });
    rightOps.forEach((p, i) => {
      const cy = sideY(i, nRight);
      seats.push(mk(p, 'right', xR, cy - m.blockH / 2, blockWSide));
    });
    return { seats, opps, spectator: myIdx === -1, xL, xR, u };
  }

  function nNextPlayer(players, myId, curPlayer, dir) {
    const S = nSeats(players, myId, 1600, 900);
    if (!S) return null;
    const P = S.spectator ? S.opps.map(p => p.id) : [myId, ...S.opps.map(p => p.id)];
    const c = P.indexOf(curPlayer);
    if (c < 0) return null;
    return P[(c + (dir === -1 ? -1 : 1) + P.length) % P.length];
  }

  // Turn track behind the seats, with direction chevrons between neighbours.
  // The stretch from whoever is playing to the next player is drawn in gold.
  function nDrawTrack(ctx, S, curPlayer, dir, myId, W, H) {
    const u = S.u, xL = S.xL, xR = S.xR;
    const topY = 62 * u, R = 110 * u, bottomY = H - 40 * u;
    const leftLen = Math.max(bottomY - (topY + R), 0), arcLen = Math.PI * R / 2;
    const topLen = Math.max((xR - R) - (xL + R), 0);
    const total = leftLen * 2 + arcLen * 2 + topLen;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xL, bottomY); ctx.lineTo(xL, topY + R);
    ctx.arcTo(xL, topY, xL + R, topY, R);
    ctx.lineTo(xR - R, topY);
    ctx.arcTo(xR, topY, xR, topY + R, R);
    ctx.lineTo(xR, bottomY);
    ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.lineWidth = 1.5 * u; ctx.stroke();
    ctx.restore();

    function at(s) {
      if (s <= leftLen) return { x: xL, y: bottomY - s, a: -Math.PI / 2 };
      s -= leftLen;
      if (s <= arcLen) { const t = s / R; return { x: xL + R - R * Math.cos(t), y: topY + R - R * Math.sin(t), a: -Math.PI / 2 + t }; }
      s -= arcLen;
      if (s <= topLen) return { x: xL + R + s, y: topY, a: 0 };
      s -= topLen;
      if (s <= arcLen) { const t = s / R; return { x: xR - R + R * Math.sin(t), y: topY + R - R * Math.cos(t), a: t }; }
      s -= arcLen;
      return { x: xR, y: topY + R + s, a: Math.PI / 2 };
    }
    function sOf(seat) {
      if (seat.side === 'left') return bottomY - seat.cy;
      if (seat.side === 'top') return leftLen + arcLen + (seat.cx - (xL + R));
      return leftLen + arcLen * 2 + topLen + (seat.cy - (topY + R));
    }

    const ordered = S.opps.map(p => S.seats.find(se => se.id === p.id));
    const A = [0, ...ordered.map(sOf), total];
    const clear = ordered.map(se => (se.side === 'top' ? se.blockW : se.blockH) / 2 + 6 * u);
    const N2 = ordered.length;

    const gold = new Set();
    const P = S.spectator ? ordered.map(se => se.id) : [myId, ...ordered.map(se => se.id)];
    const m = P.length, c = P.indexOf(curPlayer);
    if (c >= 0) {
      const e = dir === -1 ? (c - 1 + m) % m : c;
      if (!S.spectator) gold.add(e);
      else if (e < m - 1) gold.add(e + 1);
      else { gold.add(N2); gold.add(0); }
    }

    ctx.save();
    ctx.lineWidth = 2 * u; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let k = 0; k <= N2; k++) {
      const start = A[k] + (k > 0 ? clear[k - 1] : 40 * u);
      const end = A[k + 1] - (k < N2 ? clear[k] : 40 * u);
      const span = end - start;
      const count = span > 0 ? Math.max(1, Math.min(3, Math.round(span / 150 / u))) : 1;
      ctx.strokeStyle = gold.has(k) ? N.gold : 'rgba(255,255,255,.24)';
      for (let j = 0; j < count; j++) {
        const s = span > 0 ? start + (j + 0.5) * span / count : (A[k] + A[k + 1]) / 2;
        const pt = at(Math.max(0, Math.min(total, s)));
        ctx.save();
        ctx.translate(pt.x, pt.y); ctx.rotate(pt.a + (dir === -1 ? Math.PI : 0));
        ctx.beginPath(); ctx.moveTo(-3.5 * u, -5 * u); ctx.lineTo(3 * u, 0); ctx.lineTo(-3.5 * u, 5 * u);
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  function nDrawOpponents(ctx, players, myId, curPlayer, dir, W, H) {
    const S = nSeats(players, myId, W, H);
    if (!S) return;
    nDrawTrack(ctx, S, curPlayer, dir, myId, W, H);
    const nextId = nNextPlayer(players, myId, curPlayer, dir);
    const u = S.u;
    const setLS = (v) => { if ('letterSpacing' in ctx) ctx.letterSpacing = v; };

    for (const se of S.seats) {
      const p = se.p;
      const isCur = p.id === curPlayer, isNext = p.id === nextId && !isCur;
      const cc = p.cardCount || 0;
      const k = Math.min(cc, se.maxFan);
      const fanW = se.cw + Math.max(k - 1, 0) * se.step;
      const fanL = se.cx - fanW / 2, fanT = se.fanTop;

      const back = seatCardBack(se.cw, se.ch);
      for (let c = 0; c < k; c++) {
        const ang = (c - (k - 1) / 2) * se.rotStep * Math.PI / 180;
        const left = fanL + c * se.step;
        ctx.save();
        ctx.translate(left + se.cw / 2, fanT + se.ch * 1.2); ctx.rotate(ang);
        ctx.drawImage(back, -se.cw / 2, -se.ch * 1.2, se.cw, se.ch);
        if (c === k - 1 && (isNext || isCur)) {
          rr(ctx, -se.cw / 2 - u, -se.ch * 1.2 - u, se.cw + 2 * u, se.ch + 2 * u, se.cw * 0.14);
          ctx.strokeStyle = isCur ? N.gold : N.ink; ctx.lineWidth = 2 * u; ctx.stroke();
        }
        ctx.restore();
      }
      if (k === 0) {
        rr(ctx, se.cx - se.cw / 2, fanT, se.cw, se.ch, se.cw * 0.125);
        ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 1.5 * u; ctx.stroke();
      }

      // Card count (or the red UNO pill at one card)
      const right = fanL + fanW;
      const pop = countPop(p.id, cc);
      // Chrome follows the card. A 20-player fan is about half a 4-player one.
      const su = Math.min(1.15, Math.max(0.55, se.cw / (48 * u))) * u;
      ctx.save();
      ctx.translate(right, fanT);
      ctx.scale(pop, pop);
      ctx.translate(-right, -fanT);
      if (cc === 1) {
        ctx.font = `700 ${10 * su}px ${NUM_FONT}`; setLS(`${0.4 * su}px`);
        const tw = ctx.measureText('UNO').width, pw = tw + 14 * su, ph = 22 * su;
        const px = right + 16 * su - pw, py = fanT - 8 * su;
        rr(ctx, px - 3 * su, py - 3 * su, pw + 6 * su, ph + 6 * su, ph / 2 + 3 * su); ctx.fillStyle = N.bg; ctx.fill();
        rr(ctx, px, py, pw, ph, ph / 2); ctx.fillStyle = N.red; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('UNO', px + pw / 2, py + ph / 2 + 0.5 * su);
        setLS('0px');
      } else {
        const bx = right, by = fanT + 2 * su, br = 11 * su;
        ctx.beginPath(); ctx.arc(bx, by, br + 3 * su, 0, Math.PI * 2); ctx.fillStyle = N.bg; ctx.fill();
        ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fillStyle = N.ink; ctx.fill();
        ctx.fillStyle = N.bg; ctx.font = `600 ${11 * su}px ${NUM_FONT}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(cc), bx, by + 0.5 * su);
      }
      ctx.restore();

      if (isNext) {
        ctx.font = `700 ${9 * su}px ${NUM_FONT}`; setLS(`${0.6 * su}px`);
        const tw = ctx.measureText('NEXT').width, tagW = tw + 12 * su, tagH = 14 * su;
        // Keep the tag on the outer side of the fan. If that would leave the
        // screen (left-edge seats), park it under the name instead.
        let tx = se.side === 'right' ? fanL + fanW + 6 * su : fanL - 6 * su - tagW;
        let ty = fanT + Math.min(se.ch * 0.2, 16 * su);
        if (tx < 2 * u || tx + tagW > W - 2 * u || tagW > fanW * 0.85) {
          tx = Math.max(2 * u, Math.min(W - tagW - 2 * u, se.cx - tagW / 2));
          ty = fanT + se.ch + (se.chipH || 26 * u) + 5 * su;
        }
        rr(ctx, tx, ty, tagW, tagH, 5 * su); ctx.fillStyle = N.ink; ctx.fill();
        ctx.fillStyle = N.bg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('NEXT', tx + tagW / 2, ty + tagH / 2 + 0.5 * su);
        setLS('0px');
      }

      // Name chip: [seat order] [colour dot] [name]
      const chipH = se.chipH || 26 * u, chipY = fanT + se.ch + 8 * u;
      const numStr = String(se.num);
      ctx.font = `600 ${10 * su}px ${NUM_FONT}`;
      const numW = ctx.measureText(numStr).width;
      const nameFs = Math.max(9 * u, Math.min(14 * u, se.cw * 0.28));
      const nameFont = `${isCur || isNext ? 700 : 600} ${nameFs}px ${UI_FONT}`;
      ctx.font = nameFont;
      const fixedW = 8 * su + numW + 6 * su + 8 * su + 6 * su + 11 * su;
      const nm = fitName(ctx, p.nickname || 'Player', se.blockW - fixedW);
      const chipW = fixedW + ctx.measureText(nm).width;
      const chipX = se.cx - chipW / 2;
      ctx.save();
      if (isCur) { ctx.shadowColor = 'rgba(255,197,61,.45)'; ctx.shadowBlur = (10 + osc(300) * 8) * u; }
      rr(ctx, chipX, chipY, chipW, chipH, chipH / 2);
      ctx.fillStyle = 'rgba(10,14,24,.9)'; ctx.fill();
      ctx.restore();
      rr(ctx, chipX, chipY, chipW, chipH, chipH / 2);
      ctx.strokeStyle = isCur ? N.gold : (isNext ? 'rgba(238,241,247,.9)' : 'rgba(255,255,255,.1)');
      ctx.lineWidth = Math.max(u, 0.8); ctx.stroke();
      let cx2 = chipX + 8 * su;
      const midY = chipY + chipH / 2;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = `600 ${10 * su}px ${NUM_FONT}`; ctx.fillStyle = N.num;
      ctx.fillText(numStr, cx2, midY + 0.5 * su);
      cx2 += numW + 6 * su;
      ctx.beginPath(); ctx.arc(cx2 + 4 * su, midY, 4 * su, 0, Math.PI * 2); ctx.fillStyle = se.color; ctx.fill();
      cx2 += 8 * su + 6 * su;
      ctx.font = nameFont;
      ctx.fillStyle = isCur ? N.gold : (isNext ? '#ffffff' : '#dde3ee');
      ctx.fillText(nm, cx2, midY + 0.5 * u);

      const vState = voiceStatusFor(p.id);
      if (vState !== 'off') micPip(ctx, chipX + chipW + 12 * u, midY, 9 * u, vState);
    }
  }

  // Visual center and angle of the rightmost card in a fan of `count` cards.
  // The card is rotated around the pivot under its bottom edge, so the center
  // is not the unrotated box. A draw lands on this point.
  function seatFanCard(se, count) {
    const k = Math.min(Math.max(count | 0, 0), se.maxFan);
    if (k <= 0) return { cx: se.cx, cy: se.fanTop + se.ch / 2, rot: 0, w: se.cw, h: se.ch };
    const c = k - 1;
    const ang = (c - (k - 1) / 2) * se.rotStep * Math.PI / 180;
    const fanW = se.cw + (k - 1) * se.step;
    const left = se.cx - fanW / 2 + c * se.step;
    const px = left + se.cw / 2;
    const py = se.fanTop + se.ch * 1.2;
    const vy = -se.ch * 0.7;
    return {
      cx: px - vy * Math.sin(ang),
      cy: py + vy * Math.cos(ang),
      rot: ang,
      w: se.cw,
      h: se.ch,
    };
  }

  // The rightmost card of a seat fan — where a played card should lift off.
  function seatFanTop(se) {
    const card = seatFanCard(se, (se.p && se.p.cardCount) || 0);
    return { cx: card.cx, cy: card.cy, rot: card.rot };
  }

  function nOpponentDrawLand(players, myId, W, H, playerId, cardCount) {
    const S = nSeats(players, myId, W, H);
    if (!S) return null;
    const se = S.seats.find(s => s.id === playerId);
    return se ? seatFanCard(se, cardCount) : null;
  }

  function nGetOpponentPositions(players, myId, W, H) {
    const S = nSeats(players, myId, W, H);
    if (!S) return [];
    const rot = { top: 180, left: -90, right: 90 };
    return S.seats.map(se => {
      const top = seatFanTop(se);
      return {
        id: se.id, side: se.side, cx: se.cx, cy: se.fanTop + se.ch / 2,
        rotation: rot[se.side], w: se.cw, h: se.ch,
        playCx: top.cx, playCy: top.cy, playRot: top.rot,
      };
    });
  }

  // ── Center: deck, discard, chips ────────────────────────────────────────────
  const _nArrowA = (typeof Path2D !== 'undefined') ? new Path2D('M21 12a9 9 0 1 1-3-6.7L21 8') : null;
  const _nArrowB = (typeof Path2D !== 'undefined') ? new Path2D('M21 3v5h-5') : null;
  const _nBolt = (typeof Path2D !== 'undefined') ? new Path2D('M13 2 3 14h9l-1 8 10-12h-9z') : null;
  function nIcon(ctx, paths, cx, cy, size, color, mirror) {
    if (!paths[0]) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale((mirror ? -1 : 1) * size / 24, size / 24);
    ctx.translate(-12, -12);
    ctx.strokeStyle = color; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const p of paths) ctx.stroke(p);
    ctx.restore();
  }

  function nDrawPiles(ctx, discardTop, activeColor, drawCount, W, H) {
    const L = nLayout(W, H), u = L.u;
    const rects = {};

    nDiamond(ctx, L.CX, L.CY, 192 * u, 22 * u, 'rgba(255,255,255,.015)', 'rgba(255,255,255,.09)', 1.5 * u);

    _pressWrap(ctx, 'deck', L.deckX + L.cw / 2, L.pileY + L.ch / 2);
    const deckSc = deckBumpScale();
    ctx.save();
    ctx.translate(L.deckX + L.cw / 2, L.pileY + L.ch / 2);
    ctx.scale(deckSc, deckSc);
    ctx.translate(-(L.deckX + L.cw / 2), -(L.pileY + L.ch / 2));
    ctx.save(); ctx.globalAlpha = 0.5; nCardBack(ctx, L.deckX - 6 * u, L.pileY - 6 * u, L.cw, L.ch); ctx.restore();
    ctx.save(); ctx.globalAlpha = 0.75; nCardBack(ctx, L.deckX - 3 * u, L.pileY - 3 * u, L.cw, L.ch); ctx.restore();
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 28 * u; ctx.shadowOffsetY = 16 * u;
    rr(ctx, L.deckX, L.pileY, L.cw, L.ch, L.cw * 0.13); ctx.fillStyle = N.back; ctx.fill();
    ctx.restore();
    nCardBack(ctx, L.deckX, L.pileY, L.cw, L.ch);
    ctx.restore();
    ctx.restore();
    rects.draw = { x: L.deckX, y: L.pileY, w: L.cw, h: L.ch };

    if (discardTop) {
      const stack = (typeof Game !== 'undefined' && Game.discardStack) ? Game.discardStack : [];
      const top = stack[stack.length - 1];
      const rot = ((top && typeof top.rot === 'number') ? top.rot : -4) * Math.PI / 180;
      const glow = nActiveHex(activeColor) || N.ink;
      ctx.save();
      ctx.translate(L.discX + L.cw / 2, L.CY); ctx.rotate(rot);
      ctx.save();
      ctx.shadowColor = hexA(glow, 0.3); ctx.shadowBlur = 44 * u;
      rr(ctx, -L.cw / 2, -L.ch / 2, L.cw, L.ch, L.cw * 0.13); ctx.fillStyle = N.back; ctx.fill();
      ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 28 * u; ctx.shadowOffsetY = 16 * u; ctx.fill();
      ctx.restore();
      nDrawCard(ctx, discardTop, -L.cw / 2, -L.ch / 2, L.cw, L.ch, { faceUp: true });
      rr(ctx, -L.cw / 2 - 1.5 * u, -L.ch / 2 - 1.5 * u, L.cw + 3 * u, L.ch + 3 * u, L.cw * 0.13 + 1.5 * u);
      ctx.strokeStyle = hexA(glow, 0.55); ctx.lineWidth = 3 * u; ctx.stroke();
      ctx.restore();
    }
    rects.discard = { x: L.discX, y: L.pileY, w: L.cw, h: L.ch };

    // "79 left" under the deck, direction arrow under the discard
    ctx.save();
    const numStr = String(drawCount ?? '');
    ctx.font = `600 ${11 * u}px ${NUM_FONT}`;
    const nw = ctx.measureText(numStr).width;
    ctx.font = `600 ${11 * u}px ${UI_FONT}`;
    const lw = ctx.measureText('left').width;
    const chipW = 22 * u + nw + 5 * u + lw, chipH = 26 * u;
    const chipX = L.deckX + L.cw / 2 - chipW / 2, chipY = L.chipY - chipH / 2;
    rr(ctx, chipX, chipY, chipW, chipH, chipH / 2);
    ctx.fillStyle = N.panel; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.lineWidth = Math.max(u, 0.8); ctx.stroke();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `600 ${11 * u}px ${NUM_FONT}`; ctx.fillStyle = N.ink;
    ctx.fillText(numStr, chipX + 11 * u, L.chipY + 0.5 * u);
    ctx.font = `600 ${11 * u}px ${UI_FONT}`; ctx.fillStyle = N.muted;
    ctx.fillText('left', chipX + 11 * u + nw + 5 * u, L.chipY + 0.5 * u);
    ctx.restore();
    nIcon(ctx, [_nArrowA, _nArrowB], L.discX + L.cw / 2, L.chipY, 22 * u, N.gold, dir_global === -1);
    return rects;
  }

  function nGetDeckPosition(W, H) {
    const L = nLayout(W, H);
    return { cx: L.deckX + L.cw / 2, cy: L.CY, w: L.cw, h: L.ch };
  }
  function nGetDiscardPosition(W, H) {
    const L = nLayout(W, H);
    return { cx: L.discX + L.cw / 2, cy: L.CY, w: L.cw, h: L.ch };
  }

  // ── Diamond buttons ─────────────────────────────────────────────────────────
  function nDrawActionButtons(ctx, state, W, H) {
    const L = nLayout(W, H), u = L.u, D = L.dia, dr = 12 * u;
    const rects = {};
    const shadow = () => { ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 22 * u; ctx.shadowOffsetY = 10 * u; };
    const box = (cx, cy) => ({ x: cx - L.hitBox / 2, y: cy - L.hitBox / 2, w: L.hitBox, h: L.hitBox });

    // Special mode (decorative, as in the original)
    ctx.save(); shadow();
    nDiamond(ctx, L.leftX, L.upY, D, dr, N.panel, 'rgba(255,255,255,.16)', Math.max(u, 0.8));
    ctx.restore();
    if (_nBolt) {
      ctx.save();
      ctx.translate(L.leftX - 7 * u, L.upY - 19 * u); ctx.scale(14 * u / 24, 14 * u / 24);
      ctx.strokeStyle = N.gold; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.stroke(_nBolt);
      ctx.restore();
    }
    ctx.fillStyle = N.ink; ctx.font = `800 ${10 * u}px ${UI_FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('SPECIAL', L.leftX, L.upY + 4 * u);
    ctx.fillText('MODE', L.leftX, L.upY + 15 * u);

    // UNO! — lit only while you can call it or catch someone who didn't.
    if (!state.isSpectator || state.isGodMode) {
      const hot = !!state.unoHighlight, pulse = hot ? osc(180) : 0;
      _pressWrap(ctx, 'uno', L.leftX, L.dnY);
      if (hot) {
        ctx.save();
        ctx.shadowColor = `rgba(255,255,255,${0.5 + pulse * 0.4})`;
        ctx.shadowBlur = (16 + pulse * 14) * u; ctx.shadowOffsetY = 0;
        nDiamond(ctx, L.leftX, L.dnY, D, dr, N.red);
        ctx.restore();
        nDiamond(ctx, L.leftX, L.dnY, D + 3 * u, dr + 1.5 * u, null,
          `rgba(255,255,255,${0.6 + pulse * 0.4})`, 3 * u);
        ctx.fillStyle = '#fff';
      } else {
        ctx.save(); ctx.globalAlpha = 0.55;
        nDiamond(ctx, L.leftX, L.dnY, D, dr, N.panel, 'rgba(255,255,255,.1)', Math.max(u, 0.8));
        ctx.restore();
        ctx.fillStyle = N.muted;
      }
      ctx.font = `700 ${14 * u}px ${NUM_FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(state.isGodMode ? 'FINE' : 'UNO!', L.leftX, L.dnY + u);
      ctx.restore();
      if (hot) rects.uno = box(L.leftX, L.dnY);
    }

    // Current colour
    const hex = nActiveHex(state.activeColor);
    if (hex) {
      ctx.save();
      ctx.shadowColor = hexA(hex, 0.45); ctx.shadowBlur = 32 * u;
      nDiamond(ctx, L.rightX, L.upY, D, dr, hex);
      ctx.restore();
      nDiamond(ctx, L.rightX, L.upY, D - 3 * u, dr, null, _tint(hex, 0.75), 3 * u);
    } else {
      ctx.save(); shadow();
      nDiamond(ctx, L.rightX, L.upY, D, dr, N.panel, 'rgba(255,255,255,.16)', Math.max(u, 0.8));
      ctx.restore();
      nEmblem(ctx, L.rightX, L.upY, D * 0.45, 5 * u, N_EMBLEM, N.panel);
    }

    // Pass / draw — shows the play direction until there's something to do
    if (!state.isSpectator) {
      const mine = state.isMyTurn;
      _pressWrap(ctx, 'pass', L.rightX, L.dnY);
      ctx.save(); shadow();
      if (mine && state.pendingDraw > 0) {
        const pulse = osc(180);
        ctx.shadowColor = hexA(N.red, 0.5 + pulse * 0.3); ctx.shadowBlur = (18 + pulse * 10) * u; ctx.shadowOffsetY = 0;
        nDiamond(ctx, L.rightX, L.dnY, D, dr, N.red);
        ctx.restore();
        ctx.fillStyle = '#fff'; ctx.font = `700 ${14 * u}px ${NUM_FONT}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(`+${state.pendingDraw}`, L.rightX, L.dnY + u);
      } else if (mine && state.hasDrawnThisTurn) {
        nDiamond(ctx, L.rightX, L.dnY, D, dr, N.gold);
        ctx.restore();
        ctx.fillStyle = '#1f1500'; ctx.font = `700 ${11 * u}px ${NUM_FONT}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('PASS', L.rightX, L.dnY + u);
      } else {
        nDiamond(ctx, L.rightX, L.dnY, D, dr, N.panel, 'rgba(255,255,255,.16)', Math.max(u, 0.8));
        ctx.restore();
        nIcon(ctx, [_nArrowA, _nArrowB], L.rightX, L.dnY, 22 * u, mine ? N.gold : 'rgba(238,241,247,.35)', state.direction === -1);
      }
      ctx.restore();
      rects.draw = box(L.rightX, L.dnY);
    }

    if (state.isGodMode) {
      const gmY = L.pillY;
      const label = state.spectatingPlayerName ? `God Mode: ${state.spectatingPlayerName}` : 'God Mode';
      ctx.save();
      ctx.font = `700 ${13 * u}px ${UI_FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const pw = ctx.measureText(label).width + 40 * u, ph = 40 * u;
      const px = L.CX - pw / 2;
      rr(ctx, px, gmY - ph / 2, pw, ph, ph / 2);
      ctx.fillStyle = N.panel; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = Math.max(u, 0.8); ctx.stroke();
      ctx.fillStyle = N.ink; ctx.fillText(label, L.CX, gmY + u);
      const bs = 40 * u, gap = 8 * u;
      for (const [id, bx, glyph, key] of [['god-left', px - gap - bs, '◀', 'godLeft'], ['god-right', px + pw + gap, '▶', 'godRight']]) {
        _pressWrap(ctx, id, bx + bs / 2, gmY);
        rr(ctx, bx, gmY - bs / 2, bs, bs, 14 * u);
        ctx.fillStyle = N.panel; ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.stroke();
        ctx.fillStyle = N.ink; ctx.font = `700 ${12 * u}px ${UI_FONT}`;
        ctx.fillText(glyph, bx + bs / 2, gmY + u);
        ctx.restore();
        rects[key] = { x: bx, y: gmY - bs / 2, w: bs, h: bs };
      }
      ctx.restore();
    }
    return rects;
  }

  function nDrawTurnIndicator(ctx, isMyTurn, W, H) {
    if (!isMyTurn) return;
    const L = nLayout(W, H), u = L.u;
    const turnSc = chromeScale(_chrome.turnAt, 380);
    ctx.save();
    ctx.globalAlpha = chromeAlpha(_chrome.turnAt, 180);
    ctx.translate(L.CX, L.pillY);
    ctx.scale(turnSc, turnSc);
    ctx.translate(-L.CX, -L.pillY);
    ctx.font = `700 ${14 * u}px ${NUM_FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${0.84 * u}px`;
    const label = 'YOUR TURN';
    const pw = ctx.measureText(label).width + 40 * u, ph = 40 * u;
    ctx.shadowColor = 'rgba(255,197,61,.22)'; ctx.shadowBlur = 26 * u; ctx.shadowOffsetY = 10 * u;
    rr(ctx, L.CX - pw / 2, L.pillY - ph / 2, pw, ph, ph / 2);
    ctx.fillStyle = N.gold; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#1f1500'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, L.CX, L.pillY + u);
    ctx.restore();
  }

  function nDrawTurnTimer(ctx, turnTimer, myId, W, H) {
    if (!turnTimer) return;
    const { startTime, durationMs } = turnTimer;
    if (!startTime || startTime > Date.now()) return;
    const remaining = Math.max(0, durationMs - (Date.now() - startTime));
    const fraction = remaining / durationMs;
    const L = nLayout(W, H), u = L.u;
    const color = fraction < 0.33
      ? hexA(N.red, REDUCED ? 1 : 0.8 + Math.sin(Date.now() / 150) * 0.2)
      : N.gold;
    const x = L.CX, y = L.timerY;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 18 * u; ctx.shadowOffsetY = 8 * u;
    ctx.beginPath(); ctx.arc(x, y, 32 * u, 0, Math.PI * 2); ctx.fillStyle = N.bg; ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(x, y, 28 * u, 0, Math.PI * 2); ctx.fillStyle = N.panel; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, 21 * u, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.lineWidth = 4 * u; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 21 * u, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fraction);
    ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.stroke();
    ctx.fillStyle = N.ink; ctx.font = `600 ${13 * u}px ${NUM_FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(Math.ceil(remaining / 1000) + 's', x, y + u);
  }

  // ── Hand: rotated fan; playable cards lift with a white ring ────────────────
  function nHand(W, H, n) {
    const L = nLayout(W, H), u = L.u;
    const cw = 116 * u, ch = 168 * u;
    const span = W * 0.62;
    const step = n > 1 ? Math.min(84 * u, (span - cw) / (n - 1)) : 0;
    const x0 = L.CX - (cw + Math.max(n - 1, 0) * step) / 2;
    const baseTop = H - 36 * u - ch;
    const dmax = Math.max((n - 1) / 2, 0.5);
    const at = (i) => {
      const d = i - (n - 1) / 2, ad = Math.abs(d);
      const deg = Math.sign(d) * Math.min(2.5 * ad, 7.5 * ad / dmax);
      const drop = Math.min(2 * u * d * d, 18 * u * (ad / dmax) * (ad / dmax));
      return { x: x0 + i * step, y: baseTop + drop, rot: deg * Math.PI / 180 };
    };
    return { u, cw, ch, at, baseTop };
  }

  function nDrawPlayerHand(ctx, cards, selIdx, scrollOff, W, H, flyingCardId, playableFlags) {
    if (!cards || !cards.length) { pruneHandPoses([]); return { cardRects: [] }; }
    const live = [];
    for (let i = 0; i < cards.length; i++) {
      if (flyingCardId && cards[i].id === flyingCardId) continue;
      live.push(i);
    }
    const M = nHand(W, H, live.length), u = M.u;
    const dt = beginHandFrame();
    const rects = [];
    const ids = [];
    for (let vi = 0; vi < live.length; vi++) {
      const i = live[vi];
      const pos = M.at(vi);
      const playable = !!(playableFlags && playableFlags[i]);
      const bob = (playable && !REDUCED) ? Math.sin(performance.now() / 420 + i * 0.7) * (2.4 * u) : 0;
      const x = pos.x + scrollOff;
      const y = pos.y - (playable ? 8 * u : 0) - bob;
      const pose = stepHandPose(cards[i].id, { x, y, rot: pos.rot, h: M.ch }, dt);
      const px = pose.x + M.cw / 2, py = pose.y + M.ch * 1.2;
      ids.push(cards[i].id);
      rects.push({ x: pose.x, y: pose.y, w: M.cw, h: M.ch, index: i, cardId: cards[i].id, rot: pose.rot, px, py });

      ctx.save();
      ctx.globalAlpha = pose.a;
      ctx.translate(px, py);
      ctx.rotate(pose.rot);
      ctx.scale(pose.s, pose.s);
      const lx = -M.cw / 2, ly = -M.ch * 1.2;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.4)';
      ctx.shadowBlur = 6 * u; ctx.shadowOffsetY = 5 * u;
      rr(ctx, lx, ly, M.cw, M.ch, M.cw * 0.13); ctx.fillStyle = N.back; ctx.fill();
      ctx.restore();
      nDrawCard(ctx, cards[i], lx, ly, M.cw, M.ch, { faceUp: true, selected: i === selIdx });
      if (playable) {
        const pulse = osc(318);
        rr(ctx, lx - 1.5 * u, ly - 1.5 * u, M.cw + 3 * u, M.ch + 3 * u, M.cw * 0.13 + 1.5 * u);
        ctx.strokeStyle = `rgba(238,241,247,${0.75 + pulse * 0.25})`; ctx.lineWidth = 3 * u; ctx.stroke();
      } else if (playableFlags) {
        rr(ctx, lx, ly, M.cw, M.ch, M.cw * 0.13);
        ctx.fillStyle = 'rgba(9,12,22,.58)'; ctx.fill();
      }
      ctx.restore();
    }
    pruneHandPoses(ids);
    return { cardRects: rects, handY: M.baseTop, cardW: M.cw, cardH: M.ch };
  }

  function nDrawHandPlaceholders(ctx, count, W, H) {
    if (count <= 0) return;
    const M = nHand(W, H, count);
    for (let i = 0; i < count; i++) {
      const pos = M.at(i);
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.translate(pos.x + M.cw / 2, pos.y + M.ch * 1.2); ctx.rotate(pos.rot);
      nCardBack(ctx, -M.cw / 2, -M.ch * 1.2, M.cw, M.ch);
      ctx.restore();
    }
  }

  function nGetHandTarget(W, H) {
    const M = nHand(W, H, 1);
    return { cx: W / 2, cy: M.baseTop + M.ch / 2, w: M.cw, h: M.ch, rotation: 0 };
  }

  /**
   * One card's layout slot in a hand of `count`, index `index`.
   * x/y are the unrotated top-left (what the hand drawer eases toward).
   * cx/cy are the card center AFTER the fan pivot rotation, which is where a
   * DOM flyer with a center transform-origin should land.
   */
  function getHandSlot(W, H, count, index, scrollOff) {
    const n = Math.max(1, count | 0);
    const i = Math.max(0, Math.min(n - 1, index | 0));
    const scroll = scrollOff || 0;
    let x, y, w, h, rot;
    if (isNew()) {
      const M = nHand(W, H, n);
      const pos = M.at(i);
      x = pos.x + scroll;
      y = pos.y;
      w = M.cw; h = M.ch; rot = pos.rot;
    } else {
      const g = classicHandGeom(W, H, n, scroll);
      x = g.sx + i * g.ov;
      y = g.baseY;
      w = g.cw; h = g.ch; rot = 0;
    }
    const px = x + w / 2;
    const py = y + h * 1.2;
    const vy = (y + h / 2) - py;
    const c = Math.cos(rot), sn = Math.sin(rot);
    return { x, y, w, h, rot, cx: px - vy * sn, cy: py + vy * c };
  }

  // ── Overlays ────────────────────────────────────────────────────────────────
  function nPanel(ctx, x, y, w, h, u) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 40 * u; ctx.shadowOffsetY = 16 * u;
    rr(ctx, x, y, w, h, 24 * u); ctx.fillStyle = N.panel; ctx.fill();
    ctx.restore();
    rr(ctx, x, y, w, h, 24 * u);
    ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.lineWidth = Math.max(u, 0.8); ctx.stroke();
  }

  function nDrawColorPicker(ctx, W, H) {
    const L = nLayout(W, H), u = L.u;
    ctx.fillStyle = 'rgba(11,15,26,.82)'; ctx.fillRect(0, 0, W, H);
    ctx.save();
    applyChromeIntro(ctx, W, H, _chrome.pickerAt);
    const sz = 96 * u, gap = 16 * u, tw = sz * 4 + gap * 3;
    const pw = tw + 64 * u, ph = sz + 140 * u;
    const px = L.CX - pw / 2, py = H / 2 - ph / 2;
    nPanel(ctx, px, py, pw, ph, u);
    ctx.fillStyle = N.ink; ctx.font = `700 ${18 * u}px ${NUM_FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Pick a colour', L.CX, py + 40 * u);
    const cols = [['red', 'Red'], ['blue', 'Blue'], ['green', 'Green'], ['yellow', 'Yellow']];
    const sx = L.CX - tw / 2, sy = py + 72 * u;
    const rects = [];
    cols.forEach(([k, label], i) => {
      const f = nFace(k), bx = sx + i * (sz + gap);
      _pressWrap(ctx, 'color-' + i, bx + sz / 2, sy + sz / 2);
      ctx.save();
      ctx.shadowColor = hexA(f.fill, 0.4); ctx.shadowBlur = 24 * u;
      rr(ctx, bx, sy, sz, sz, 18 * u); ctx.fillStyle = f.fill; ctx.fill();
      ctx.restore();
      nDiamond(ctx, bx + sz / 2, sy + sz / 2, sz * 0.48, 8 * u, f.darkInk ? 'rgba(0,0,0,.09)' : 'rgba(0,0,0,.16)');
      ctx.fillStyle = N.muted; ctx.font = `700 ${12 * u}px ${UI_FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(label, bx + sz / 2, sy + sz + 10 * u);
      ctx.restore();
      rects.push({ x: bx, y: sy, w: sz, h: sz, color: k });
    });
    ctx.restore();
    return rects;
  }

  function nDrawWinScreen(ctx, name, isHost, W, H) {
    const L = nLayout(W, H), u = L.u;
    ctx.fillStyle = 'rgba(11,15,26,.85)'; ctx.fillRect(0, 0, W, H);
    ctx.save();
    applyChromeIntro(ctx, W, H, _chrome.winAt);
    const t = REDUCED ? 0 : Date.now() / 1000;
    ctx.save();
    const conf = [N_FACES.red.fill, N_FACES.yellow.fill, N_FACES.green.fill, N_FACES.blue.fill];
    for (let i = 0; i < 50; i++) {
      const seed = i * 137.5;
      const cx = (seed * 3.7 + t * 30 * ((i % 3) + 1)) % W;
      const cy = (seed * 2.3 + t * 50 * ((i % 2) + 1)) % H;
      const s = (6 + (i % 4) * 2) * u;
      ctx.globalAlpha = 0.5 + Math.sin(t + i) * 0.3;
      nDiamond(ctx, cx, cy, s, s * 0.2, conf[i % 4]);
    }
    ctx.restore();

    const pw = 440 * u, ph = (isHost ? 270 : 230) * u;
    const px = L.CX - pw / 2, py = H / 2 - ph / 2;
    nPanel(ctx, px, py, pw, ph, u);
    nEmblem(ctx, L.CX, py + 56 * u, 46 * u, 8 * u, N_EMBLEM, N.panel);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${11 * u}px ${NUM_FONT}`; ctx.fillStyle = N.gold;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${1.6 * u}px`;
    ctx.fillText('WINNER', L.CX, py + 110 * u);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.font = `700 ${28 * u}px ${NUM_FONT}`; ctx.fillStyle = N.ink;
    ctx.fillText(fitName(ctx, name || '', pw - 48 * u), L.CX, py + 148 * u);

    if (isHost) {
      const bw = 200 * u, bh = 48 * u, bx = L.CX - bw / 2, by = py + ph - bh - 28 * u;
      _pressWrap(ctx, 'play-again', L.CX, by + bh / 2);
      ctx.save();
      ctx.shadowColor = 'rgba(255,197,61,.25)'; ctx.shadowBlur = 26 * u; ctx.shadowOffsetY = 10 * u;
      rr(ctx, bx, by, bw, bh, bh / 2); ctx.fillStyle = N.gold; ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#1f1500'; ctx.font = `700 ${14 * u}px ${NUM_FONT}`;
      ctx.fillText('Play again', L.CX, by + bh / 2 + u);
      ctx.restore();
      ctx.restore();
      return { playAgain: { x: bx, y: by, w: bw, h: bh } };
    }
    ctx.fillStyle = N.muted; ctx.font = `600 ${13 * u}px ${UI_FONT}`;
    ctx.fillText('Waiting for host…', L.CX, py + ph - 40 * u);
    ctx.restore();
    return {};
  }

  const pick = (orig, next) => (...a) => (isNew() ? next : orig)(...a);

  return {
    font, updateScale, vs, setPress, getDesign, setDesign,
    drawCard: pick(drawCard, nDrawCard),
    drawCardBack: pick(_cardBack, nCardBack),
    drawBackground: pick(drawBackground, nDrawBackground),
    drawPlayerHand: pick(drawPlayerHand, nDrawPlayerHand),
    drawHandPlaceholders: pick(drawHandPlaceholders, nDrawHandPlaceholders),
    drawOpponents: pick(drawOpponents, nDrawOpponents),
    drawPiles: pick(drawPiles, nDrawPiles),
    drawDirectionArrow,
    drawActionButtons: pick(drawActionButtons, nDrawActionButtons),
    drawColorPicker: pick(drawColorPicker, nDrawColorPicker),
    drawWinScreen: pick(drawWinScreen, nDrawWinScreen),
    drawTurnIndicator: pick(drawTurnIndicator, nDrawTurnIndicator),
    drawTurnTimer: pick(drawTurnTimer, nDrawTurnTimer),
    getDeckPosition: pick(getDeckPosition, nGetDeckPosition),
    getDiscardPosition: pick(getDiscardPosition, nGetDiscardPosition),
    getOpponentPositions: pick(getOpponentPositions, nGetOpponentPositions),
    opponentDrawLand: pick(classicOpponentDrawLand, nOpponentDrawLand),
    getHandTarget: pick(getHandTarget, nGetHandTarget),
    getHandSlot, seedCardPose, clearHandPoses, noteChrome, bumpDeck,
  };
})();
