const Game = (() => {
  let canvas, ctx, animFrameId = null, resizeTimeout = null;

  // ── Action in-flight guard ──────────────────────────────────────────────────
  // Prevents rapid taps on mobile (slow network) from firing duplicate actions.
  // Set to true when any game action is sent; cleared when server confirms via
  // game_state or a short safety timeout elapses.
  let _actionInFlight = false;
  let _actionTimeout  = null;

  function lockAction() {
    _actionInFlight = true;
    clearTimeout(_actionTimeout);
    // Safety valve: auto-unlock after 3s in case server never responds
    _actionTimeout = setTimeout(() => { _actionInFlight = false; }, 3000);
  }

  function unlockAction() {
    _actionInFlight = false;
    clearTimeout(_actionTimeout);
  }

  // ── UNO call guard ─────────────────────────────────────────────────────────
  // Separate from _actionInFlight: calling UNO doesn't block draws/plays,
  // but we still can't let it fire multiple times per hand.
  let _unoCalled = false;  // true once the player has tapped "UNO" this hand

  const state = {
    active: false, myId: null, hostId: null,
    viewId: null,             // seat we render from (god mode may differ from myId)
    players: [], myHand: [],
    discardTop: null, activeColor: null,
    currentPlayer: null, direction: 1,
    drawPileCount: 0, pendingDraw: 0, pendingDrawType: null,
    unoState: {},
    selectedCardIndex: -1, scrollOffset: 0,
    showColorPicker: false, pendingWildCardId: null,
    unoHighlight: false,
    winner: null, winnerName: null,
    hasDrawnThisTurn: false,  // true after drawing → shows Pass button
    turnTimer: null,          // { playerId, startTime, durationMs }
    settings: {},             // room house rules (stacking, jumpIn, sevenZero, drawToMatch)
    isSpectator: false,
    isGodMode: false,
    spectatingPlayerName: null,
  };

  let _flyingCardId    = null;  // card hidden from canvas while it flies
  let _prevDiscardTop  = null;  // shown on the pile while a played card is in flight
  let _oppHold         = false; // opponent play: keep the previous top until their card lands
  let _landRot         = null;  // degrees the new-UI top card will sit at; matched by the flyer

  let hitRegions = { cardRects: [], pileRects: {}, buttonRects: {}, colorRects: [], winRects: {} };
  let touchStartX = 0, scrollStartOffset = 0, isDragging = false, dragDist = 0;

  // ── Button press feedback ────────────────────────────────────────────────────
  // Tactile scale-down on tap/click for the on-canvas buttons. The pressed
  // button's id + timing lives here; the renderer reads the current animated
  // scale each frame via Renderer.setPress(). Springs back on release.
  const PRESS_DOWN = 0.9;    // held scale while the pointer is down
  const PRESS_MS   = 240;    // spring-back duration after release (includes a small overshoot)
  let _press = { id: null, downAt: 0, upAt: 0 };
  function pressButton(id) { _press = { id, downAt: performance.now(), upAt: 0 }; }
  function releaseButton() { if (_press.id && !_press.upAt) _press.upAt = performance.now(); }
  function cancelPress()   { _press = { id: null, downAt: 0, upAt: 0 }; }

  // Current {id, scale} for the frame; retires the press once the spring ends.
  function currentPress() {
    if (!_press.id) return { id: null, scale: 1 };
    if (!_press.upAt) return { id: _press.id, scale: PRESS_DOWN };   // held down
    const t = (performance.now() - _press.upAt) / PRESS_MS;
    if (t >= 1) { _press = { id: null, downAt: 0, upAt: 0 }; return { id: null, scale: 1 }; }
    const c = 1.7, u = t - 1;
    const e = 1 + u * u * ((c + 1) * u + c); // easeOutBack — settles a touch past 1, then back
    return { id: _press.id, scale: PRESS_DOWN + (1 - PRESS_DOWN) * e };
  }

  // Which on-canvas button (if any) is under (x,y), using the last frame's rects.
  function buttonAt(x, y) {
    const b = hitRegions.buttonRects || {};
    if (state.showColorPicker) {
      const cr = hitRegions.colorRects || [];
      for (let i = 0; i < cr.length; i++) if (hit(x, y, cr[i])) return 'color-' + i;
      return null; // picker is modal — nothing behind it is pressable
    }
    if (state.winner) return hit(x, y, hitRegions.winRects?.playAgain) ? 'play-again' : null;
    if (hit(x, y, b.uno)) return 'uno';
    if (hit(x, y, b.draw)) return 'pass';
    if (hit(x, y, b.godLeft)) return 'god-left';
    if (hit(x, y, b.godRight)) return 'god-right';
    if (hit(x, y, hitRegions.pileRects?.draw)) return 'deck';
    return null;
  }

  // ── DOM Animation System ──
  let animOverlay = null;
  function showDomAnim(className, innerHTML, duration) {
    if (!animOverlay) animOverlay = document.getElementById('anim-overlay');
    if (!animOverlay) { console.error('[ANIM] Overlay not found!'); return; }
    const el = document.createElement('div');
    el.className = 'anim-el ' + className;
    if (innerHTML) el.innerHTML = innerHTML;
    // Callouts belong on the discard pile, not a fixed percentage of the window.
    const anchored = /anim-(card-played|skip|reverse-spin|reverse-label|plus|uno-burst|color-ring|eliminated)/.test(className);
    if (anchored && canvas && typeof Renderer !== 'undefined' && Renderer.getDiscardPosition) {
      const cRect = canvas.getBoundingClientRect();
      const d = Renderer.getDiscardPosition(canvas.width, canvas.height);
      const x = cRect.left + d.cx * (cRect.width / canvas.width);
      const y = cRect.top + d.cy * (cRect.height / canvas.height);
      const drop = className.indexOf('anim-reverse-label') !== -1 ? 46 : 0;
      el.classList.add('anim-anchored');
      el.style.left = x + 'px';
      el.style.top = (y + drop) + 'px';
      el.style.margin = '0';
    }
    animOverlay.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, duration + 200);
  }

  function init(canvasEl, playerId, hostId) {
    canvas = canvasEl; ctx = canvas.getContext('2d');
    state.myId = playerId; state.viewId = playerId; state.hostId = hostId; state.active = true;
    resizeCanvas();
    animOverlay = document.getElementById('anim-overlay');
    canvas.addEventListener('pointerdown', onDown, { passive: false });
    canvas.addEventListener('pointermove', onMove, { passive: false });
    canvas.addEventListener('pointerup', onUp, { passive: false });
    canvas.addEventListener('pointercancel', onUp, { passive: false });
    window.addEventListener('resize', debResize);
    window.addEventListener('orientationchange', () => setTimeout(resizeCanvas, 200));
    requestAnimationFrame(loop);
  }

  function destroy() {
    state.active = false;
    if (animFrameId) cancelAnimationFrame(animFrameId);
    window.removeEventListener('resize', debResize);
  }

  function resizeCanvas() {
    // Prefer visualViewport on iOS Safari — 100vh/innerHeight can include
    // chrome the user can't see, which leaves a black gap in landscape mode.
    const vv = window.visualViewport;
    let vpW = vv && vv.width ? vv.width : window.innerWidth;
    let vpH = vv && vv.height ? vv.height : window.innerHeight;

    // The CSS landscape fallback rotates #game-screen 90°, so the canvas must
    // fill the rotated box (phone height × phone width), not the portrait viewport.
    if (typeof document !== 'undefined' && document.body.classList.contains('landscape')) {
      const swapped = vpW;
      vpW = vpH;
      vpH = swapped;
    }

    // Cap the backing-store resolution at 2× CSS pixels. Modern phones report
    // devicePixelRatio 3–3.5, which makes the canvas ~2.25× larger (in pixels)
    // than a 2× canvas for no perceptible sharpness gain on cards — every frame
    // then has to clear and repaint millions of extra pixels. Capping here is
    // the single biggest mobile win and is visually invisible.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // Fill the full viewport — renderer scales content to fit inside
    canvas.width  = Math.round(vpW * dpr);
    canvas.height = Math.round(vpH * dpr);
    canvas.style.width  = vpW + 'px';
    canvas.style.height = vpH + 'px';
    canvas.style.left   = '0px';
    canvas.style.top    = '0px';
    canvas.style.position = 'absolute';

    Renderer.updateScale(canvas);
  }
  function debResize() { clearTimeout(resizeTimeout); resizeTimeout = setTimeout(resizeCanvas, 150); }

  // ── Frame pacing ────────────────────────────────────────────────────────────
  // On touch / mobile devices, cap the canvas repaint rate. The ambient
  // animations (foil sheen, breathing glows, pulsing rings) are slow sweeps that
  // look essentially identical at 40fps but cost far less on mobile GPUs — and on
  // 120Hz phones this stops us from repainting the whole scene 120×/second.
  // Desktop keeps the uncapped rate (0 = no cap). The card-fly animations run on
  // their own separate RAF loops, so this throttle never touches their smoothness.
  const _isTouch = (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches)
    || (typeof window !== 'undefined' && 'ontouchstart' in window);
  const _frameInterval = _isTouch ? 1000 / 40 : 0;
  let _lastFrameTs = 0;

  // The UNO button is live only when pressing it does something:
  // you still owe a call, or someone else can be caught. God mode uses it to fine.
  function unoActionAvailable() {
    if (Game.isGodMode) return true;
    if (Game.isSpectator) return false;
    if (state.myHand.length === 1 && !_unoCalled) {
      const mine = state.unoState[state.myId];
      if (!mine || !mine.called) return true;
    }
    for (const [pid, entry] of Object.entries(state.unoState)) {
      if (pid !== state.myId && entry && !entry.called) return true;
    }
    return false;
  }

  function loop(ts) {
    if (!state.active) return;
    animFrameId = requestAnimationFrame(loop);
    // Skip this frame if we're pacing and not enough time has passed. Keeping the
    // RAF chain alive (scheduled above) means a render throw can't kill the loop.
    if (_frameInterval && ts - _lastFrameTs < _frameInterval) return;
    _lastFrameTs = ts || 0;
    state.unoHighlight = unoActionAvailable();
    try { render(); } catch(err) { console.error('Render error:', err); }
  }

  function render() {
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    Renderer.setPress(currentPress()); // tactile press-scale for on-canvas buttons
    if (Renderer.noteChrome) {
      Renderer.noteChrome({
        picker: state.showColorPicker,
        win: !!state.winner,
        turn: !Game.isSpectator && state.currentPlayer === state.myId && !state.winner,
      });
    }
    Renderer.drawBackground(ctx, W, H);

    if (state.winner) {
      hitRegions.winRects = Renderer.drawWinScreen(ctx, state.winnerName, state.myId === state.hostId, W, H);
      return;
    }

    // Opponents — viewId is the seat we're looking from (god mode cycles this)
    const viewId = state.viewId || state.myId;
    const oppData = state.players.map(p => ({ id: p.id, nickname: p.nickname, cardCount: p.cardCount, picture: p.picture }));
    Renderer.drawOpponents(ctx, oppData, viewId, state.currentPlayer, state.direction, W, H);

    // Direction
    Renderer.drawDirectionArrow(ctx, state.direction, W, H);

    // Piles — while our played card is still flying, keep drawing the card it
    // is landing ON, so the new top doesn't pop in before the flight arrives
    let discardToDraw = state.discardTop;
    const coverOwnPlay = _flyingCardId && state.discardTop && state.discardTop.id === _flyingCardId;
    if (coverOwnPlay || _oppHold) discardToDraw = _prevDiscardTop || state.discardTop;
    hitRegions.pileRects = Renderer.drawPiles(ctx, discardToDraw, state.activeColor, state.drawPileCount, W, H);

    // Turn indicator — never for spectators (frees the band for the god bar)
    const isMyTurn = !Game.isSpectator && state.currentPlayer === state.myId;
    Renderer.drawTurnIndicator(ctx, isMyTurn, W, H, state.activeColor);

    // Buttons
    hitRegions.buttonRects = Renderer.drawActionButtons(ctx, {
      isMyTurn, pendingDraw: state.pendingDraw, unoHighlight: state.unoHighlight,
      activeColor: state.activeColor, hasDrawnThisTurn: state.hasDrawnThisTurn,
      isSpectator: Game.isSpectator, isGodMode: Game.isGodMode,
      spectatingPlayerName: state.spectatingPlayerName, players: state.players,
      direction: state.direction
    }, W, H);

    // Hand — skip the card currently in-flight; playable cards breathe
    const playableFlags = (isMyTurn && !state.showColorPicker && !Game.isSpectator)
      ? state.myHand.map(clientIsPlayable)
      : null;
    const hr = Renderer.drawPlayerHand(ctx, state.myHand, -1, state.scrollOffset, W, H, _flyingCardId, playableFlags);
    hitRegions.cardRects = hr.cardRects || [];

    // Color picker overlay
    if (state.showColorPicker) {
      hitRegions.colorRects = Renderer.drawColorPicker(ctx, W, H);
    }

    // Turn countdown timer — always use real myId so spectators never get "your turn" style
    if (!state.winner) {
      Renderer.drawTurnTimer(ctx, state.turnTimer, state.myId, W, H);
    }
  }

  // ── Input ──
  function xy(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) };
  }
  function hit(px, py, r) {
    if (!r) return false;
    if (r.rot) {
      // Rects with `rot` are drawn rotated about (px, py); un-rotate the point
      const c = Math.cos(-r.rot), s = Math.sin(-r.rot), dx = px - r.px, dy = py - r.py;
      px = r.px + dx * c - dy * s;
      py = r.py + dx * s + dy * c;
    }
    return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  }

  function onDown(e) {
    e.preventDefault();
    const { x, y } = xy(e);
    touchStartX = x; scrollStartOffset = state.scrollOffset;
    isDragging = false; dragDist = 0;
    const id = buttonAt(x, y);      // tactile press feedback if a button was hit
    if (id) pressButton(id);
  }

  function onMove(e) {
    e.preventDefault();
    const { x } = xy(e);
    dragDist = Math.abs(x - touchStartX);
    if (dragDist > Renderer.vs(8)) {
      if (_press.id) cancelPress();  // became a hand-scroll — don't leave a button stuck pressed
      isDragging = true;
      state.scrollOffset = scrollStartOffset + (x - touchStartX);
      // Clamp
      const cw = Math.min(canvas.width * 0.16, Renderer.vs(60));
      const ov = Math.min(cw * 0.72, (canvas.width - Renderer.vs(24) - cw) / Math.max(state.myHand.length - 1, 1));
      const tw = cw + (state.myHand.length - 1) * ov;
      const mx = Math.max(0, tw - canvas.width + Renderer.vs(24));
      state.scrollOffset = Math.max(-mx, Math.min(0, state.scrollOffset));
    }
  }

  function onUp(e) {
    e.preventDefault();
    releaseButton();   // start the spring-back for whatever button was pressed
    if (isDragging) { isDragging = false; return; }
    const { x, y } = xy(e);

    // Color picker
    if (state.showColorPicker && hitRegions.colorRects) {
      for (const cr of hitRegions.colorRects) {
        if (hit(x, y, cr)) {
          state.showColorPicker = false;
          const wildCardId = state.pendingWildCardId;
          state.pendingWildCardId = null; state.selectedCardIndex = -1;
          // Wild Swap Hands: color chosen, now pick who to swap hands with.
          // The play is finished by playSwapWithTarget once a target is picked
          // (skipped when it's the winning card — no one left to swap with).
          const wildCard = state.myHand.find(c => c.id === wildCardId);
          if (wildCard && wildCard.type === 'swap' && state.myHand.length > 1) {
            Game.onSwapTarget?.(wildCardId, cr.color);
            return;
          }
          const flyRect = (hitRegions.cardRects || []).find(r => r.cardId === wildCardId);
          if (flyRect && wildCard) flyCardToDiscard(flyRect, wildCard);
          if (!_actionInFlight) {
            lockAction();
            Game.onPlayCard?.(wildCardId, cr.color);
          }
          return;
        }
      }
      state.showColorPicker = false; state.pendingWildCardId = null; return;
    }

    // Win screen
    if (state.winner && hit(x, y, hitRegions.winRects?.playAgain) && !Game.isSpectator) { Game.onRestartGame?.(); return; }

    // God mode controls
    if (Game.isGodMode && hitRegions.buttonRects) {
       if (hit(x, y, hitRegions.buttonRects.godLeft)) {
           resolveSpectatingPlayer();
           const idx = state.players.findIndex(p => p.id === Game.spectatingPlayerId);
           if (state.players.length > 0) {
               const prevIdx = ((idx === -1 ? 0 : idx) - 1 + state.players.length) % state.players.length;
               Game.spectatingPlayerId = state.players[prevIdx].id;
               applyGodView();
               return;
           }
       }
       if (hit(x, y, hitRegions.buttonRects.godRight)) {
           resolveSpectatingPlayer();
           const idx = state.players.findIndex(p => p.id === Game.spectatingPlayerId);
           if (state.players.length > 0) {
               const nextIdx = ((idx === -1 ? 0 : idx) + 1) % state.players.length;
               Game.spectatingPlayerId = state.players[nextIdx].id;
               applyGodView();
               return;
           }
       }
    }

    // God mode: UNO button opens the fine-any-player picker
    if (Game.isGodMode && hit(x, y, hitRegions.buttonRects?.uno)) {
      state.unoClickTime = Date.now();
      Game.onGodFine?.();
      return;
    }

    if (Game.isSpectator) return; // Spectators cannot interact with the game itself

    // UNO button
    if (hit(x, y, hitRegions.buttonRects?.uno)) {
      state.unoClickTime = Date.now();

      // ── Call UNO (self): player just got to 1 card ──
      // Guard with _unoCalled so fast taps only emit once.
      // unoState may not have arrived yet (network lag), so we check hand length.
      if (state.myHand.length === 1 && !_unoCalled) {
        const myUno = state.unoState[state.myId];
        if (!myUno || !myUno.called) {
          _unoCalled = true; // optimistic lock — cleared by server confirmation
          Game.onCallUno?.();
          return;
        }
      }

      // ── Catch UNO (another player): debounced via _actionInFlight ──
      if (!_actionInFlight) {
        for (const [pid, u] of Object.entries(state.unoState)) {
          if (pid !== state.myId && !u.called) { lockAction(); Game.onCatchUno?.(pid); break; }
        }
      }
      return;
    }

    // Clicking the draw pile itself → always draw (never pass)
    // Animation is handled by the server's player_drew event — do NOT call
    // flyCardFromDeck here or you'll get a duplicate animation.
    if (hit(x, y, hitRegions.pileRects?.draw)) {
      if (state.currentPlayer === state.myId && !state.hasDrawnThisTurn && state.pendingDraw === 0 && !_actionInFlight) {
        state.hasDrawnThisTurn = true; // optimistic lock — prevents second tap before server responds
        lockAction();
        Game.onDrawCard?.();
      }
      return;
    }

    // Clicking the diamond pass/draw button
    if (hit(x, y, hitRegions.buttonRects?.draw)) {
      if (state.currentPlayer === state.myId && !_actionInFlight) {
        if (state.hasDrawnThisTurn) {
          // Already drew — pass turn
          lockAction();
          Game.onPassTurn?.();
        } else if (state.pendingDraw > 0) {
          // Forced draw from +2/+4/+8 — must draw
          state.hasDrawnThisTurn = true; // optimistic lock
          lockAction();
          Game.onDrawCard?.();
        } else {
          // Normal draw — draw one card first, then player can pass
          state.hasDrawnThisTurn = true; // optimistic lock
          lockAction();
          Game.onDrawCard?.();
        }
      }
      return;
    }

    // Cards — single tap to play immediately
    for (let i = hitRegions.cardRects.length - 1; i >= 0; i--) {
      const cr = hitRegions.cardRects[i];
      if (hit(x, y, cr)) {
        tryPlayCard(cr.index);
        return;
      }
    }
  }

  // ── Shared flight ────────────────────────────────────────────────────────────
  // One curve from start to rest: easeOutQuart along the line, a sine arc that
  // is zero at both ends, and a mid-flight scale breath that lands at 1:1.
  const REDUCE_MOTION = (typeof matchMedia === 'function')
    && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PLAY_FLIGHT_MS = 520;
  const DRAW_FLIGHT_MS = 440;

  function easeOutQuart(p) { return 1 - Math.pow(1 - p, 4); }

  function arcSample(p, dx, dy, rot, arc, s0, s1) {
    const e = easeOutQuart(Math.min(1, Math.max(0, p)));
    const lift = Math.sin(Math.min(1, Math.max(0, p)) * Math.PI);
    return {
      x: dx * e,
      y: dy * e + arc * lift,
      rot: rot * e,
      s: s0 + (s1 - s0) * e + 0.07 * lift,
    };
  }

  function applyFlyTransform(el, f) {
    el.style.transform =
      `translate(${f.x.toFixed(2)}px,${f.y.toFixed(2)}px) rotate(${f.rot.toFixed(2)}deg) scale(${f.s.toFixed(4)})`;
  }

  function runFly(el, ms, sample, onDone) {
    if (REDUCE_MOTION) {
      applyFlyTransform(el, sample(1));
      onDone();
      return;
    }
    const t0 = performance.now();
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      applyFlyTransform(el, sample(1));
      onDone();
    }
    function frame(now) {
      if (done) return;
      const p = Math.min(1, (now - t0) / ms);
      applyFlyTransform(el, sample(p));
      if (p < 1) requestAnimationFrame(frame);
      else finish();
    }
    requestAnimationFrame(frame);
    setTimeout(finish, ms + 80);
  }

  // Degrees the landing card will wear. New UI rotates the top discard card;
  // the flyer uses the same angle so the crossfade doesn't twist.
  function previewLandRot() {
    if (!Renderer.getDesign || Renderer.getDesign() !== 'new') return 0;
    if (_landRot == null) _landRot = Math.random() * 10 - 5;
    return _landRot;
  }

  // Where a hand card actually sits after the fan pivot, so the flyer
  // starts on those pixels instead of the unrotated layout box.
  function cardFlightOrigin(rect) {
    const rot = rect.rot || 0;
    const w = rect.w, h = rect.h;
    let cx = rect.x + w / 2;
    let cy = rect.y + h / 2;
    if (rect.px != null && rect.py != null && rot) {
      const vy = cy - rect.py;
      cx = rect.px - vy * Math.sin(rot);
      cy = rect.py + vy * Math.cos(rot);
    }
    return { x: cx - w / 2, y: cy - h / 2, rotDeg: rot * 180 / Math.PI };
  }

  function mountFlyer(snap, left, top, screenW, screenH, radius, z) {
    snap.className = 'anim-el';
    snap.style.cssText = `position:absolute;left:${left}px;top:${top}px;` +
      `width:${screenW}px;height:${screenH}px;border-radius:${radius}px;` +
      `transform:translate(0,0) scale(1);opacity:1;z-index:${z};` +
      `transform-origin:50% 50%;will-change:transform,opacity;pointer-events:none;`;
    animOverlay.appendChild(snap);
    return snap;
  }

  // ── Card Play: the real card pixels travel to the discard pile ──────────────
  function flyCardToDiscard(cardRect, card) {
    if (!animOverlay || !canvas || !cardRect) return;

    const canvasRect = canvas.getBoundingClientRect();
    const scaleX = canvasRect.width  / canvas.width;
    const scaleY = canvasRect.height / canvas.height;

    const origin = cardFlightOrigin(cardRect);
    const startLeft = canvasRect.left + origin.x * scaleX;
    const startTop  = canvasRect.top  + origin.y * scaleY;
    const screenW   = cardRect.w * scaleX;
    const screenH   = cardRect.h * scaleY;

    const snap = document.createElement('canvas');
    snap.width  = Math.max(1, Math.round(cardRect.w));
    snap.height = Math.max(1, Math.round(cardRect.h));
    Renderer.drawCard(snap.getContext('2d'), card, 0, 0, snap.width, snap.height, { faceUp: true });

    _flyingCardId = card ? card.id : null;

    const flyEl = mountFlyer(snap, startLeft, startTop, screenW, screenH,
      Math.round(cardRect.w * 0.12 * scaleX), 620);
    const trailColor = (card && typeof CardColors !== 'undefined' && CardColors[card.color])
      ? CardColors[card.color].fill
      : 'rgba(232,235,243,0.8)';
    flyEl.style.boxShadow = `0 10px 24px rgba(0,0,0,0.35), 0 0 18px ${trailColor}`;

    const W = canvas.width, H = canvas.height;
    const discard = Renderer.getDiscardPosition(W, H);
    const targetCX = canvasRect.left + discard.cx * scaleX;
    const targetCY = canvasRect.top  + discard.cy * scaleY;
    const dx = (targetCX - screenW / 2) - startLeft;
    const dy = (targetCY - screenH / 2) - startTop;
    const endScale = discard.w / cardRect.w;
    const landRot = previewLandRot();
    const fromRot = origin.rotDeg;
    const arc = -Math.min(86, Math.max(36, Math.hypot(dx, dy) * 0.16));
    applyFlyTransform(flyEl, { x: 0, y: 0, rot: fromRot, s: 1 });

    runFly(flyEl, PLAY_FLIGHT_MS, (p) => {
      const f = arcSample(p, dx, dy, landRot - fromRot, arc, 1, endScale);
      return { x: f.x, y: f.y, rot: fromRot + f.rot, s: f.s };
    }, () => {
      if (card && state.discardTop && state.discardTop.id === card.id) {
        showDomAnim('anim-card-played', '', 700);
      }
      _flyingCardId = null;
      flyEl.style.transition = 'opacity 90ms linear';
      flyEl.style.opacity = '0';
      setTimeout(() => { if (flyEl.parentNode) flyEl.parentNode.removeChild(flyEl); }, 100);
    });
  }

  // Client-side playability check (mirrors server isPlayable in gameLogic.js)
  function clientIsPlayable(card) {
    const s = state.settings || {};
    if (state.pendingDraw > 0) {
      // Stacking matrix: same-family stacks need their flag, cross-family
      // stacks need Mixed Stacking, Skip/Reverse dodge needs a color match.
      const t = state.pendingDrawType; // 'draw2' | 'wild4' | 'wild8'
      const isWildDraw = (ty) => ty === 'wild4' || ty === 'wild8';
      if (card.type === 'draw2') return t === 'draw2' ? !!s.stackDraw2 : !!s.stackMix;
      if (isWildDraw(card.type)) return isWildDraw(t) ? !!s.stackDraw4 : !!s.stackMix;
      if (card.type === 'skip') return !!s.stackSkip && card.color === state.activeColor;
      if (card.type === 'reverse') return !!s.stackReverse && card.color === state.activeColor;
      return false;
    }
    if (card.color === 'wild') return true;
    if (card.color === state.activeColor) return true;
    const top = state.discardTop;
    if (!top) return true;
    if (card.type === 'number' && top.type === 'number' && card.value === top.value) return true;
    if (card.type !== 'number' && card.type === top.type) return true;
    return false;
  }

  // Jump-in rule: only an EXACT copy of the top card (mirrors server isExactMatch)
  function clientIsExactMatch(card) {
    const top = state.discardTop;
    if (!top || card.color === 'wild' || top.color === 'wild') return false;
    if (card.color !== top.color) return false;
    if (card.type === 'number') return top.type === 'number' && card.value === top.value;
    return card.type === top.type;
  }

  function tryPlayCard(idx) {
    const card = state.myHand[idx]; if (!card) return;
    const rules = state.settings || {};

    if (state.currentPlayer !== state.myId) {
      // Jump-in: identical card may be slammed out of turn
      const canJumpIn = rules.jumpIn && state.pendingDraw === 0 && clientIsExactMatch(card);
      if (!canJumpIn) { Game.onShowToast?.('Not your turn', true); return; }
    }
    if (_actionInFlight) return; // debounce: discard rapid duplicate taps

    // Client-side validation — skip animation and show toast for invalid cards
    if (!clientIsPlayable(card)) {
      Game.onShowToast?.('Cannot play that card', true);
      return;
    }

    // Every wild-family card (wild, +4, +8, swap) needs a color choice
    if (card.color === 'wild') {
      state.showColorPicker = true; state.pendingWildCardId = card.id; return;
    }

    // Seven-Zero: playing a 7 (not as the winning card) needs a swap target —
    // hand off to the DOM picker; playSevenWithSwap finishes the play.
    if (rules.sevenZero && card.type === 'number' && card.value === 7 && state.myHand.length > 1) {
      Game.onSevenSwap?.(card.id);
      return;
    }

    // Snapshot + fly the real card — must happen BEFORE hand state changes
    const cr = hitRegions.cardRects.find(r => r.index === idx);
    if (cr) flyCardToDiscard(cr, card);
    lockAction();
    Game.onPlayCard?.(card.id, null);
  }

  // Called by the seven-swap modal once a target is chosen
  function playSevenWithSwap(cardId, swapTargetId) {
    const idx = state.myHand.findIndex(c => c.id === cardId);
    if (idx === -1 || _actionInFlight) return;
    const card = state.myHand[idx];
    const cr = hitRegions.cardRects.find(r => r.cardId === cardId);
    if (cr) flyCardToDiscard(cr, card);
    lockAction();
    Game.onPlayCard?.(cardId, null, swapTargetId);
  }

  // Called by the swap-target modal once a color + target are chosen for a
  // Wild Swap Hands card
  function playSwapWithTarget(cardId, chosenColor, swapTargetId) {
    const idx = state.myHand.findIndex(c => c.id === cardId);
    if (idx === -1 || _actionInFlight) return;
    const card = state.myHand[idx];
    const cr = hitRegions.cardRects.find(r => r.cardId === cardId);
    if (cr) flyCardToDiscard(cr, card);
    lockAction();
    Game.onPlayCard?.(cardId, chosenColor, swapTargetId);
  }

  // Public API
  function setPlayers(p) {
    state.players = p;
    if (Game.isGodMode) resolveSpectatingPlayer();
  }

  /** Keep Game.spectatingPlayerId pointing at a live player, or clear it. */
  function resolveSpectatingPlayer() {
    if (!state.players || state.players.length === 0) {
      Game.spectatingPlayerId = null;
      return;
    }
    const stillThere = state.players.some(p => p.id === Game.spectatingPlayerId);
    if (!stillThere) {
      Game.spectatingPlayerId = state.players[0].id;
    }
  }

  /**
   * Recompute the god-mode / spectator view of the hand without touching myId.
   * Safe to call from updateGameState and from the god_hands socket handler.
   */
  function applyGodView() {
    state.isSpectator = !!Game.isSpectator;
    state.isGodMode = !!Game.isGodMode;
    if (Game.isGodMode && Game.godHands) {
      resolveSpectatingPlayer();
      if (Game.spectatingPlayerId) {
        state.viewId = Game.spectatingPlayerId;
        state.myHand = Game.godHands[Game.spectatingPlayerId] || [];
        const p = state.players.find(pl => pl.id === Game.spectatingPlayerId);
        state.spectatingPlayerName = p ? p.nickname : 'Unknown';
      } else {
        state.viewId = state.myId;
        state.myHand = [];
        state.spectatingPlayerName = null;
      }
    } else if (Game.isSpectator) {
      state.viewId = state.myId;
      state.myHand = [];
      state.spectatingPlayerName = null;
    } else {
      state.viewId = state.myId;
      state.spectatingPlayerName = null;
    }
  }

  function setHand(c) {
    state.myHand = c || [];
    if (state.selectedCardIndex >= state.myHand.length) state.selectedCardIndex = -1;
  }

  // An idle player's own card never got a click, so launch it from the hand
  // the same way a tap would. Call this before the hand drops that card.
  function flyCardFromHand(card) {
    if (!card || !canvas) return;
    const live = (hitRegions.cardRects || []).find(r => r.cardId === card.id);
    if (live) { flyCardToDiscard(live, card); return; }
    const idx = state.myHand.findIndex(c => c.id === card.id);
    if (idx === -1 || !Renderer.getHandSlot) return;
    const slot = Renderer.getHandSlot(canvas.width, canvas.height, state.myHand.length, idx, state.scrollOffset);
    flyCardToDiscard({
      x: slot.x, y: slot.y, w: slot.w, h: slot.h, rot: slot.rot || 0,
      px: slot.x + slot.w / 2, py: slot.y + slot.h * 1.2,
    }, card);
  }

  // Place a card that just flew in so the fan eases a scale settle instead of popping.
  function primeHandCard(cardId, index, count) {
    if (!canvas || !Renderer.seedCardPose || !Renderer.getHandSlot || !cardId) return;
    const slot = Renderer.getHandSlot(canvas.width, canvas.height, count, index, state.scrollOffset);
    Renderer.seedCardPose(cardId, { x: slot.x, y: slot.y, rot: slot.rot, s: 1, a: 1 });
  }

  function updateGameState(gs) {
    const discardChanged = gs.discardTop?.id !== state.discardTop?.id;
    const playerChanged  = gs.currentPlayer !== state.currentPlayer;
    if (discardChanged) _prevDiscardTop = state.discardTop; // pile shows this while our card flies
    state.discardTop = gs.discardTop; state.activeColor = gs.activeColor;
    state.currentPlayer = gs.currentPlayer; state.direction = gs.direction;
    state.drawPileCount = gs.drawPileCount;
    state.pendingDraw = gs.pendingDraw || 0;
    state.pendingDrawType = gs.pendingDrawType || null;
    state.unoState = gs.unoState || {};
    // When the turn moves on, the new player hasn't drawn yet
    if (playerChanged) {
      state.hasDrawnThisTurn = false;
      _unoCalled = false; // new turn — reset UNO call guard
    }
    // If server confirms our UNO was registered, also clear the guard
    const myUnoEntry = (gs.unoState || {})[state.myId];
    if (myUnoEntry && myUnoEntry.called) _unoCalled = false;
    // Server confirmed state — safe to unlock the action guard
    unlockAction();
    if (gs.cardCounts) for (const p of state.players) {
      if (gs.cardCounts[p.id] !== undefined) p.cardCount = gs.cardCounts[p.id];
    }
    
    state.isSpectator = Game.isSpectator;
    state.isGodMode = Game.isGodMode;
    applyGodView();

    if (discardChanged) {
      // Our own play: the ripple fires when the flight lands, not on server-confirm
      const isOurFlight = _flyingCardId && gs.discardTop && gs.discardTop.id === _flyingCardId;
      if (!isOurFlight) showDomAnim('anim-card-played', '', 900);
    }
  }

  function setWinner(id, name) { state.winner = id; state.winnerName = name; }
  function resetGame() {
    Object.assign(state, {
      winner: null, winnerName: null, myHand: [], selectedCardIndex: -1,
      scrollOffset: 0, showColorPicker: false, pendingDraw: 0, pendingDrawType: null,
      unoState: {}, hasDrawnThisTurn: false,
    });
    _flyingCardId = null;
    _oppHold = false;
    _landRot = null;
    if (Renderer.clearHandPoses) Renderer.clearHandPoses();
    unlockAction();  // clear any stale lock from the previous round
    _unoCalled = false; // clear UNO call guard for next game
    if (animOverlay) animOverlay.innerHTML = '';
  }

  // ── Unified card flight: deck → any player ───────────────────────────────────
  // opts: { toSelf, targetPlayerId, handCount, handIndex, onLand }
  // handCount/handIndex land the card on the exact fan slot it will occupy.
  function flyCardToPlayer(opts = {}) {
    if (!animOverlay || !canvas) { opts.onLand?.(); return; }
    const { toSelf = true, targetPlayerId = null, onLand = null } = opts;

    const W = canvas.width, H = canvas.height;
    const cRect  = canvas.getBoundingClientRect();
    const scaleX = cRect.width  / W;
    const scaleY = cRect.height / H;

    const deck = Renderer.getDeckPosition(W, H);
    const startL = cRect.left + (deck.cx - deck.w / 2) * scaleX;
    const startT = cRect.top  + (deck.cy - deck.h / 2) * scaleY;
    const screenW = deck.w * scaleX;
    const screenH = deck.h * scaleY;

    let targetCX, targetCY, targetRot = 0, targetScale = 1;
    const flyToHand = toSelf || (Game.isGodMode && targetPlayerId && targetPlayerId === (state.viewId || Game.spectatingPlayerId));
    if (flyToHand && Renderer.getHandSlot && opts.handCount > 0 && opts.handIndex >= 0) {
      const slot = Renderer.getHandSlot(W, H, opts.handCount, opts.handIndex, state.scrollOffset);
      targetCX = cRect.left + slot.cx * scaleX;
      targetCY = cRect.top  + slot.cy * scaleY;
      targetRot = (slot.rot || 0) * 180 / Math.PI;
      targetScale = slot.w / deck.w;
    } else if (flyToHand) {
      const hand = Renderer.getHandTarget(W, H);
      targetCX = cRect.left + hand.cx * scaleX;
      targetCY = cRect.top  + hand.cy * scaleY;
      targetScale = hand.w / deck.w;
    } else {
      // Land on the rightmost card of the fan this draw will leave behind,
      // at that card's angle. The old target was the seat center spun to
      // 90° or 180°, so the card never met the fan.
      const viewId = state.viewId || state.myId;
      let land = null;
      if (Renderer.opponentDrawLand && opts.landCount > 0) {
        land = Renderer.opponentDrawLand(state.players, viewId, W, H, targetPlayerId, opts.landCount);
      }
      if (!land) {
        const found = Renderer.getOpponentPositions(state.players, viewId, W, H)
          .find(o => o.id === targetPlayerId);
        if (found && found.playCx != null) {
          land = { cx: found.playCx, cy: found.playCy, rot: found.playRot || 0, w: found.w, h: found.h };
        } else if (found) {
          land = {
            cx: found.cx, cy: found.cy,
            rot: (found.rotation || 0) * Math.PI / 180,
            w: found.w, h: found.h,
          };
        }
      }
      if (land) {
        targetCX = cRect.left + land.cx * scaleX;
        targetCY = cRect.top  + land.cy * scaleY;
        targetRot = (land.rot || 0) * 180 / Math.PI;
        targetScale = land.w / deck.w;
      } else {
        targetCX = cRect.left + cRect.width * 0.5;
        targetCY = cRect.top  + cRect.height * 0.1;
        targetRot = 0;
        targetScale = 0.4;
      }
    }

    const snap = document.createElement('canvas');
    snap.width  = Math.max(1, Math.round(deck.w));
    snap.height = Math.max(1, Math.round(deck.h));
    Renderer.drawCard(snap.getContext('2d'), null, 0, 0, snap.width, snap.height, { faceUp: false });
    mountFlyer(snap, startL, startT, screenW, screenH, snap.width * 0.12 * scaleX, 900);
    if (Renderer.bumpDeck) Renderer.bumpDeck();

    const dx = (targetCX - screenW / 2) - startL;
    const dy = (targetCY - screenH / 2) - startT;
    const arc = flyToHand ? -42 : -28;

    applyFlyTransform(snap, { x: 0, y: 0, rot: 0, s: 1 });
    runFly(snap, DRAW_FLIGHT_MS, (p) => arcSample(p, dx, dy, targetRot, arc, 1, targetScale), () => {
      onLand?.();
      // Hold two frames so the canvas card is already drawn in the same pixels.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (snap.parentNode) snap.parentNode.removeChild(snap);
      }));
    });
  }

  // ── Quick Emote: speech bubble anchored to the sender's seat ────────────────
  // Uses the same Renderer layout helpers as flyCardToPlayer so the bubble
  // appears exactly above the drawn seat (or above your own hand).
  function showEmoteBubble(playerId, emote) {
    if (!animOverlay || !canvas) return;
    const W = canvas.width, H = canvas.height;
    const cRect  = canvas.getBoundingClientRect();
    const scaleX = cRect.width  / W;
    const scaleY = cRect.height / H;

    let cx, cy, below = false;
    if (playerId === state.myId && !Game.isGodMode) {
      const hand = Renderer.getHandTarget(W, H);
      cx = hand.cx;
      cy = hand.cy - H * 0.10; // sit clear of the hand fan
    } else if (Game.isGodMode && playerId === (state.viewId || Game.spectatingPlayerId)) {
      // God mode: the watched player's hand is at the bottom
      const hand = Renderer.getHandTarget(W, H);
      cx = hand.cx;
      cy = hand.cy - H * 0.10;
    } else {
      const slot = Renderer.getOpponentPositions(state.players, state.viewId || state.myId, W, H)
        .find(o => o.id === playerId);
      if (slot) {
        cx = slot.cx; cy = slot.cy;
        // Top-row seats hug the top edge — a bubble drawn above them clips off
        // screen, so drop it below the seat instead.
        below = slot.side === 'top';
      } else {
        cx = W * 0.5; cy = H * 0.12; below = true; // spectator sender — top center
      }
    }

    const el = document.createElement('div');
    el.className = 'anim-el emote-bubble' + (below ? ' emote-bubble--below' : '');
    el.textContent = emote;
    const screenX = cRect.left + cx * scaleX;
    el.style.top  = (cRect.top + cy * scaleY) + 'px';
    animOverlay.appendChild(el);

    // Clamp horizontally so seats near the left/right edge don't overflow the
    // viewport. offsetWidth forces layout, so the width is known synchronously.
    const half = el.offsetWidth / 2;
    const minX = cRect.left + half + 4;
    const maxX = cRect.left + cRect.width - half - 4;
    el.style.left = Math.max(minX, Math.min(maxX, screenX)) + 'px';

    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 2600);
  }

  // Animate a card-back flying FROM an opponent's seat TO the discard pile.
  // playerId locates the exact seat via getOpponentPositions; side is only a
  // fallback for the rare case the player isn't in the layout (just left, etc.)
  function armIncomingDiscard() { _oppHold = true; }

  function flyCardFromOpponentToDiscard(side, playerId) {
    if (!animOverlay || !canvas) { _oppHold = false; return; }
    _oppHold = true;
    // Lock the pile tilt now. discard_land and the flight are both deferred,
    // and whichever runs first has to use the same angle.
    previewLandRot();
    // Capture the top card of the fan before game_state drops the count.
    let origin = null;
    if (Renderer.getOpponentPositions) {
      const slot = Renderer.getOpponentPositions(
        state.players, state.viewId || state.myId, canvas.width, canvas.height
      ).find(o => o.id === playerId);
      if (slot && slot.playCx != null) {
        origin = { cx: slot.playCx, cy: slot.playCy, rot: slot.playRot || 0, w: slot.w };
      }
    }
    // game_state (with the new top card) is delivered in the same turn, just
    // after card_effect. Snapshot on the next frame so the flyer is the real face.
    requestAnimationFrame(() => startOpponentFlight(side, playerId, origin));
  }

  function startOpponentFlight(side, playerId, origin) {
    if (!animOverlay || !canvas) { _oppHold = false; return; }

    const cRect  = canvas.getBoundingClientRect();
    const scaleX = cRect.width  / canvas.width;
    const scaleY = cRect.height / canvas.height;
    const W = canvas.width, H = canvas.height;

    const discard = Renderer.getDiscardPosition(W, H);
    const screenW = discard.w * scaleX;
    const screenH = discard.h * scaleY;
    const tgtCX = cRect.left + discard.cx * scaleX;
    const tgtCY = cRect.top  + discard.cy * scaleY;

    let srcCX = null, srcCY = null, fromRot = 0, startScale = 0.45;
    const slot = origin ? null : Renderer.getOpponentPositions(state.players, state.viewId || state.myId, W, H)
      .find(o => o.id === playerId);
    if (origin) {
      srcCX = cRect.left + origin.cx * scaleX;
      srcCY = cRect.top  + origin.cy * scaleY;
      fromRot = (origin.rot || 0) * 180 / Math.PI;
      startScale = origin.w / discard.w;
    } else if (slot) {
      srcCX = cRect.left + slot.cx * scaleX;
      srcCY = cRect.top  + slot.cy * scaleY;
      startScale = slot.w / discard.w;
    } else if (side === 'left') {
      srcCX = cRect.left + cRect.width * 0.08;
      srcCY = cRect.top  + cRect.height * 0.45;
    } else if (side === 'right') {
      srcCX = cRect.left + cRect.width * 0.92;
      srcCY = cRect.top  + cRect.height * 0.45;
    } else {
      srcCX = cRect.left + cRect.width * 0.50;
      srcCY = cRect.top  + cRect.height * 0.10;
    }

    const startL = srcCX - screenW / 2;
    const startT = srcCY - screenH / 2;
    const dx = (tgtCX - screenW / 2) - startL;
    const dy = (tgtCY - screenH / 2) - startT;
    const landRot = previewLandRot();

    const face = state.discardTop;
    const snap = document.createElement('canvas');
    snap.width  = Math.max(1, Math.round(discard.w));
    snap.height = Math.max(1, Math.round(discard.h));
    Renderer.drawCard(snap.getContext('2d'), face || null, 0, 0, snap.width, snap.height, { faceUp: !!face });
    mountFlyer(snap, startL, startT, screenW, screenH, snap.width * 0.12 * scaleX, 615);
    applyFlyTransform(snap, { x: 0, y: 0, rot: fromRot, s: startScale });

    const arc = -Math.min(92, Math.max(40, Math.hypot(dx, dy) * 0.18));
    runFly(snap, 560, (p) => {
      const f = arcSample(p, dx, dy, landRot - fromRot, arc, startScale, 1);
      return { x: f.x, y: f.y, rot: fromRot + f.rot, s: f.s };
    }, () => {
      _oppHold = false;
      snap.style.transition = 'opacity 80ms linear';
      snap.style.opacity = '0';
      setTimeout(() => { if (snap.parentNode) snap.parentNode.removeChild(snap); }, 90);
    });
  }

  // Managed by Renderer.drawPiles — we track discardStack with rotations/offsets
  const discardStack = []; // Array of { rot, ox, oy }
  function addDiscardEntry() {
    const rot = (Renderer.getDesign && Renderer.getDesign() === 'new')
      ? (_landRot != null ? _landRot : (Math.random() * 10 - 5))
      : (Math.random() * 8 - 4);
    _landRot = null;
    discardStack.push({
      rot,
      ox: (Math.random() * 4 - 2),
      oy: (Math.random() * 4 - 2),
    });
    if (discardStack.length > 8) discardStack.shift();
  }

  // ── Feature 6: Better UNO animation ──
  function triggerUnoAnim() {
    showDomAnim('anim-uno-burst', 'UNO!', 1400);
  }

  // ── Feature 7: Reverse animation ──
  function triggerReverseAnim() {
    showDomAnim('anim-reverse-spin', '↻', 1800);
    showDomAnim('anim-reverse-label', 'REVERSE', 1800);
  }

  // ── Feature 8: Color change effect ──
  function triggerColorChangeAnim(color) {
    // Expanding colored ring from discard pile
    const el = document.createElement('div');
    el.className = 'anim-el anim-color-ring';
    const colorMap = { red: '#E53935', blue: '#1E88E5', green: '#43A047', yellow: '#FDD835' };
    el.style.setProperty('--ring-color', colorMap[color] || '#fff');
    if (animOverlay) animOverlay.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 1400);

    // Table flash
    showDomAnim('anim-color-flash anim-color-flash--' + (color || 'wild'), '', 1200);
  }

  // ── Victory FX (cosmetics): the winner's equipped effect plays for everyone ──

  function triggerVictoryFx(fx) {
    switch (fx) {
      case 'fireworks': triggerFireworks(); break;
      case 'goldburst': triggerGoldBurst(); break;
      case 'cardstorm': triggerCardStorm(); break;
      case 'royale':
        showDomAnim('fx-crown', '👑', 2200);
        triggerGoldBurst();
        setTimeout(triggerWinnerConfetti, 500);
        break;
      case 'aurora': triggerAurora(); break;
      case 'meteor': triggerMeteor(); break;
      case 'supernova': triggerSupernova(); break;
      default: triggerWinnerConfetti();
    }
  }

  // Radial particle burst helper (fireworks / gold)
  function sparkBurst(cx, cy, colors, count, dist, gravity) {
    if (!animOverlay) return;
    for (let i = 0; i < count; i++) {
      const bit = document.createElement('div');
      bit.className = 'anim-el fx-spark';
      const color = colors[i % colors.length];
      bit.style.left = cx + 'px';
      bit.style.top = cy + 'px';
      bit.style.background = color;
      bit.style.boxShadow = `0 0 8px ${color}`;
      animOverlay.appendChild(bit);
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.25;
      const d = dist * (0.55 + Math.random() * 0.45);
      const dx = Math.cos(ang) * d;
      const dy = Math.sin(ang) * d + gravity;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        bit.style.transition = 'transform 950ms cubic-bezier(0.16,1,0.3,1), opacity 950ms ease';
        bit.style.transform = `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px) scale(${(0.4 + Math.random() * 0.6).toFixed(2)})`;
        bit.style.opacity = '0';
      }));
      setTimeout(() => { if (bit.parentNode) bit.parentNode.removeChild(bit); }, 1050);
    }
  }

  function triggerFireworks() {
    const palettes = [
      ['#ff3b5c', '#ff8fa3', '#fff'], ['#ffd23f', '#ffe37e', '#fff'],
      ['#2ee88a', '#7df2b8', '#fff'], ['#3d9dff', '#8ec4ff', '#fff'],
      ['#b06bff', '#d8c4ff', '#fff'],
    ];
    for (let b = 0; b < 6; b++) {
      setTimeout(() => {
        const cx = (0.18 + Math.random() * 0.64) * window.innerWidth;
        const cy = (0.12 + Math.random() * 0.4) * window.innerHeight;
        sparkBurst(cx, cy, palettes[b % palettes.length], 26, 130, 36);
      }, b * 330);
    }
  }

  function triggerAurora() {
    const colors = ['#5fffd0', '#7aa8ff', '#c9a1ff', '#e8fff8'];
    for (let b = 0; b < 5; b++) {
      setTimeout(() => {
        sparkBurst(window.innerWidth * (0.16 + b * 0.16), window.innerHeight * 0.22, colors, 16, 80, -50);
      }, b * 160);
    }
  }

  function triggerMeteor() {
    if (!animOverlay) return;
    for (let i = 0; i < 14; i++) {
      setTimeout(() => {
        if (!animOverlay) return;
        const bit = document.createElement('div');
        bit.className = 'anim-el fx-meteor';
        bit.style.left = (8 + Math.random() * 80) + 'vw';
        bit.style.top = (-10 - Math.random() * 20) + 'vh';
        animOverlay.appendChild(bit);
        const dx = 80 + Math.random() * 140;
        const dy = window.innerHeight * (0.7 + Math.random() * 0.35);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          bit.style.transition = 'transform 700ms linear, opacity 700ms ease';
          bit.style.transform = `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px) rotate(28deg)`;
          bit.style.opacity = '0';
        }));
        setTimeout(() => { if (bit.parentNode) bit.parentNode.removeChild(bit); }, 800);
      }, i * 70);
    }
  }

  function triggerSupernova() {
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight * 0.4;
    sparkBurst(cx, cy, ['#fff', '#ffe38a', '#ff4fa0', '#5ee1ff'], 64, 280, 10);
    setTimeout(() => sparkBurst(cx, cy, ['#b06bff', '#fff', '#ffd23f'], 36, 160, 30), 220);
    setTimeout(triggerWinnerConfetti, 400);
  }

  function triggerGoldBurst() {
    showDomAnim('fx-gold-flash', '', 1300);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight * 0.42;
    sparkBurst(cx, cy, ['#ffd23f', '#ffe37e', '#c9a17a', '#fff3c2'], 44, 190, 70);
    setTimeout(() => sparkBurst(cx, cy, ['#ffd23f', '#ffe37e'], 30, 140, 60), 350);
  }

  // Mini themed card-backs exploding outward from the table center
  function triggerCardStorm() {
    if (!animOverlay || typeof Renderer === 'undefined') return;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight * 0.42;
    for (let i = 0; i < 22; i++) {
      const snap = document.createElement('canvas');
      snap.width = 36; snap.height = 50;
      Renderer.drawCard(snap.getContext('2d'), null, 0, 0, 36, 50, { faceUp: false });
      snap.className = 'anim-el fx-mini-card';
      snap.style.left = cx + 'px';
      snap.style.top = cy + 'px';
      animOverlay.appendChild(snap);
      const ang = (i / 22) * Math.PI * 2 + Math.random() * 0.3;
      const d = 120 + Math.random() * 180;
      const dx = Math.cos(ang) * d;
      const dy = Math.sin(ang) * d + 60;
      const rot = (Math.random() * 720 - 360).toFixed(0);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        snap.style.transition = 'transform 1100ms cubic-bezier(0.16,1,0.3,1), opacity 1100ms ease';
        snap.style.transform = `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px) rotate(${rot}deg)`;
        snap.style.opacity = '0';
      }));
      setTimeout(() => { if (snap.parentNode) snap.parentNode.removeChild(snap); }, 1200);
    }
  }

  // ── Feature 9: Winner confetti via DOM ──
  function triggerWinnerConfetti() {
    if (!animOverlay) return;
    const colors = ['#E53935', '#FDD835', '#43A047', '#1E88E5', '#AB47BC', '#FF9800', '#fff'];
    for (let i = 0; i < 80; i++) {
      setTimeout(() => {
        const bit = document.createElement('div');
        bit.className = 'anim-el anim-confetti-bit';
        bit.style.left    = Math.random() * 100 + 'vw';
        bit.style.top     = '-10px';
        bit.style.background = colors[Math.floor(Math.random() * colors.length)];
        bit.style.width   = (6 + Math.random() * 8) + 'px';
        bit.style.height  = (4 + Math.random() * 6) + 'px';
        bit.style.transform = `rotate(${Math.random() * 360}deg)`;
        bit.style.borderRadius = Math.random() > 0.5 ? '50%' : '2px';
        const dur   = 1200 + Math.random() * 1000;
        const endX  = (Math.random() * 200 - 100);
        const delay = Math.random() * 400;
        bit.style.animation = `confettiFall ${dur}ms ${delay}ms cubic-bezier(0.25,0.46,0.45,0.94) forwards`;
        bit.style.setProperty('--cx', endX + 'px');
        if (animOverlay) animOverlay.appendChild(bit);
        setTimeout(() => { if (bit.parentNode) bit.parentNode.removeChild(bit); }, dur + delay + 200);
      }, i * 25);
    }
  }

  function triggerAnimation(type, data) {
    if (type === 'card_played') {
      showDomAnim('anim-card-played', '', 900);
    }
    if (type === 'skip') {
      showDomAnim('anim-skip', '⊘', 1800);
    }
    if (type === 'reverse') {
      triggerReverseAnim();
    }
    if (type === 'draw_flash') {
      showDomAnim('anim-red-flash', '', 1000);
    }
    if (type === 'uno') {
      triggerUnoAnim();
    }
    if (type === 'color_change') {
      const col = (data && data.color) || null;
      triggerColorChangeAnim(col);
    }
    // fly_card: card fly from deck using new unified system
    if (type === 'fly_card') {
      const toSelf          = data?.toSelf !== undefined ? data.toSelf : true;
      const targetPlayerId  = data?.targetPlayerId || null;
      const onLand          = data?.onLand || null;
      flyCardToPlayer({ toSelf, targetPlayerId, onLand });
    }
    // fly_opponent_card: opponent played a card — animate it to the discard pile
    if (type === 'fly_opponent_card') {
      const side = (data && data.side) || 'top';
      flyCardFromOpponentToDiscard(side, data && data.playerId);
    }
    if (type === 'winner') {
      triggerVictoryFx(data && data.fx);
    }
    if (type === 'discard_land') {
      addDiscardEntry();
    }
  }

  function setTurnTimer(playerId, durationMs) {
    // ALWAYS reset startTime to fix stuck timer bug
    state.turnTimer = { playerId, startTime: Date.now(), durationMs };
  }

  return {
    init, destroy, state, setPlayers, setHand, updateGameState,
    setWinner, resetGame, triggerAnimation, resizeCanvas, discardStack, showDomAnim,
    setTurnTimer, flyCardToPlayer, showEmoteBubble, playSevenWithSwap, playSwapWithTarget,
    primeHandCard, flyCardFromHand, armIncomingDiscard,
    applyGodView, resolveSpectatingPlayer,
    isCardPlayable: clientIsPlayable,
    onPlayCard: null, onDrawCard: null, onPassTurn: null, onCallUno: null,
    onCatchUno: null, onRestartGame: null, onShowToast: null, onSevenSwap: null,
    onSwapTarget: null, onGodFine: null, onGodGiveCard: null,
  };
})();
