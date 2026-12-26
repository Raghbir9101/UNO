// ─── Main Entry Point ─────────────────────────────────────────────────────────
// Lobby flow, socket connection, and event wiring between server ↔ Game engine.
// ──────────────────────────────────────────────────────────────────────────────

(function () {
  'use strict';

  const socket = io({
    transports: ['websocket', 'polling'],  // WebSocket first — nginx confirmed 101
    upgrade: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 10000,
  });

  // ── Splash screen: app-style boot ──────────────────────────────────────────
  // Shown instantly by the HTML; progress advances on real milestones (assets
  // loaded → server connected) and never traps the player if the server is
  // unreachable (5s failsafe — the reconnect overlay takes over from there).
  const $splash = document.getElementById('splash');
  const $splashFill = document.getElementById('splash-fill');
  const $splashStatus = document.getElementById('splash-status');
  const _splashT0 = performance.now();
  let _splashHidden = false;

  function splashStep(pct, msg) {
    if (_splashHidden || !$splash) return;
    if ($splashFill) $splashFill.style.width = pct + '%';
    if ($splashStatus && msg) $splashStatus.textContent = msg;
  }

  function hideSplash() {
    if (_splashHidden || !$splash) return;
    _splashHidden = true;
    // Keep the splash up long enough to feel intentional, not glitchy
    const wait = Math.max(0, 1100 - (performance.now() - _splashT0));
    setTimeout(() => {
      if ($splashFill) $splashFill.style.width = '100%';
      if ($splashStatus) $splashStatus.textContent = 'Ready!';
      setTimeout(() => {
        $splash.classList.add('splash-hide');
        setTimeout(() => $splash.remove(), 600);
      }, 250);
    }, wait);
  }

  splashStep(35, 'Loading game assets…');
  window.addEventListener('load', () => splashStep(70, 'Connecting to server…'));
  socket.on('connect', hideSplash);
  setTimeout(hideSplash, 5000); // failsafe: never block the UI on a bad network

  // Debug: Log connection info
  socket.io.on('open', () => {
    console.log('[Socket.IO] Connected via:', socket.io.engine.transport.name);
  });

  socket.io.engine.on('upgrade', (transport) => {
    console.log('[Socket.IO] Upgraded to:', transport.name);
  });

  // ── Session state ──────────────────────────────────────────────────────────
  let myPlayerId = null;
  let myNickname = null;
  let currentRoomCode = null;
  let hostId = null;
  let isHost = false;
  let players = [];
  let _autoDrawTimer = null;     // pending auto-draw timeout
  let _eliminatedThisGame = false; // I was eliminated — spectating until restart
  let _finishedThisGame = false;   // Play-for-Places: I placed — watching the rest

  // Placement display helpers (Play-for-Places)
  const ordinal = (n) => {
    if (!n) return '';
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  };
  const placeMedal = (n) => (n === 1 ? '🥇' : n === 2 ? '🥈' : n === 3 ? '🥉' : '🏅');
  let _lastServerSeq = 0;        // last server-issued room_updated seq; rejects stale events
  let _winnerFallbackTimer = null; // shows winner from game_state if player_won was missed

  // Every room keeps its own updateSeq starting at 0, so the stale-event guard
  // has to be zeroed whenever we change rooms — otherwise a leftover high seq
  // from the previous room silently drops the new room's room_updated events,
  // leaving the player list empty, hostId null (no host controls) and the
  // settings panel showing defaults. Call this on every room entry and exit.
  function resetRoomState() {
    currentRoomCode = null;
    myPlayerId = null;
    hostId = null;
    isHost = false;
    players = [];
    _lastServerSeq = 0;
    // Voice is per-room — a live mic must never follow you to another table
    if (window.Voice) Voice.leave();
  }

  // ── Ping measurement ───────────────────────────────────────────────────────
  let _pingLatency = null;
  let _pingInterval = null;
  let _pingTimestamp = null;

  // ── Connection state ───────────────────────────────────────────────────────
  let _connectionState = 'connected';
  let _reconnectAttempts = 0;
  let _lastSlowToast = 0;

  // ── Draw animation sync ────────────────────────────────────────────────────
  // When a multi-card draw happens, we reveal cards one-by-one in sync with
  // the fly animation instead of applying the full hand/count instantly.
  const CARD_FLY_MS = 440; // ms a single card takes to fly (must match DRAW_FLIGHT_MS in game.js)
  const CARD_STAGGER = 140; // ms between staggered cards (visible gap for +card draws)
  // When a draw is forced by another player's +card, hold the draw animation so
  // the +card is first seen flying to the discard pile (otherwise both happen
  // at once and the penalty cards appear to arrive out of nowhere).
  const FORCED_DRAW_DELAY_MS = 700;
  const DEAL_STAGGER_MS = 120; // launch gap for the opening deal (flights overlap)
  let _pendingSelfDrawDelay = 0; // set by player_drew, consumed by hand_updated
  // Set when the server plays a card for us because we went idle. The next
  // hand update that drops exactly one card launches it to the pile.
  let _afkSelfPlay = false;
  let _afkSelfTimer = null;
  // Self draws: the new cards stay out of the fan until each flyer lands.
  // hand_updated often arrives before player_drew (voluntary draw) or after it
  // (+card). Either order reveals on land, never as a pop.
  let _drawAnim = null; // { baseIds, landed, expected, hand }
  let _incomingHand = null;
  let _bufferedHand = null;          // full hand stored while incremental reveal runs
  let _handAnimating = false;         // true while self draw animation is in progress
  const _drawAnimPlayers = new Set(); // playerIds currently mid draw-animation (for others)
  const _pendingCardCounts = new Map(); // playerId → latest server cardCount received while protected

  // ── Deal animation ──────────────────────────────────────────────────────
  let _dealInProgress = false;  // true during initial round-robin deal
  let _bufferedDealHand = null;   // hand received during deal — revealed card-by-card

  // Shared helper: map opponent index → screen side
  // oppIdx is 0-based among opponents (0 = next player clockwise)
  // oppCount = total number of opponents
  // MUST stay in sync with the nLeft/nRight/nTop split in renderer.js drawOpponents()
  function computeSide(oppIdx, oppCount) {
    let nLeft = 0, nRight = 0;
    if (oppCount === 1) { nLeft = 0; nRight = 0; }
    else if (oppCount === 2) { nLeft = 0; nRight = 0; }
    else if (oppCount === 3) { nLeft = 1; nRight = 1; }
    else if (oppCount === 4) { nLeft = 1; nRight = 1; }
    else if (oppCount === 5) { nLeft = 1; nRight = 1; }
    else if (oppCount === 6) { nLeft = 2; nRight = 2; }
    else if (oppCount <= 9) { nLeft = Math.floor(oppCount / 3); nRight = Math.floor(oppCount / 3); }
    else if (oppCount <= 12) { nLeft = Math.ceil(oppCount / 3); nRight = Math.floor(oppCount / 3); }
    else { nLeft = Math.round(oppCount / 3); nRight = Math.round(oppCount / 3); }
    // leftOps  = opps.slice(0, nLeft)           → indices 0 .. nLeft-1
    // topOps   = opps.slice(nLeft, n-nRight)    → indices nLeft .. n-nRight-1
    // rightOps = opps.slice(n-nRight)           → indices n-nRight .. n-1
    if (oppIdx < nLeft) return 'left';
    if (oppIdx >= oppCount - nRight) return 'right';
    return 'top';
  }

  // ── DOM refs ───────────────────────────────────────────────────────────────
  const $lobby = document.getElementById('lobby');
  const $waitingRoom = document.getElementById('waiting-room');
  const $gameScreen = document.getElementById('game-screen');
  const $browseScreen = document.getElementById('browse-screen');
  const $nickname = document.getElementById('nickname');
  const $roomCode = document.getElementById('room-code');
  const $btnCreate = document.getElementById('btn-create');
  const $btnJoin = document.getElementById('btn-join');
  const $btnBrowse = document.getElementById('btn-browse');
  const $btnBackToLobby = document.getElementById('btn-back-to-lobby');
  const $btnRefreshRooms = document.getElementById('btn-refresh-rooms');
  const $roomsList = document.getElementById('rooms-list');
  const $privateRoomToggle = document.getElementById('private-room-toggle');
  const $btnStart = document.getElementById('btn-start');
  const $btnLeave = document.getElementById('btn-leave');
  const $displayCode = document.getElementById('display-code');
  const $playerList = document.getElementById('player-list');
  const $playerCount = document.getElementById('player-count');
  const $hostSettings = document.getElementById('host-settings');
  const $canvas = document.getElementById('game-canvas');
  const $toastContainer = document.getElementById('toast-container');
  const $createSection = document.getElementById('create-section');
  const $btnManagePlayers = document.getElementById('btn-manage-players');
  const $manageModal = document.getElementById('manage-players-modal');
  const $btnCloseManage = document.getElementById('btn-close-manage');
  const $managePlayerList = document.getElementById('manage-player-list');
  const $btnVoice = document.getElementById('btn-voice');

  // ── Pre-fill nickname from last session ───────────────────────────────────
  const _savedNick = localStorage.getItem('uno_nickname');
  if (_savedNick) $nickname.value = _savedNick;

  // ── Anonymous stats identity — powers the leaderboard without signup ──────
  let myUid = localStorage.getItem('uno_uid');
  if (!myUid || !/^[\w-]{8,64}$/.test(myUid)) {
    myUid = crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '')
      : Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('uno_uid', myUid);
  }

  // ── Tag page visits with the player's identity (for the admin dashboard) ──
  // Page navigations carry no auth token, so we mirror the display name + uid
  // into cookies the analytics middleware reads. Named guests and signed-in
  // accounts are both covered; a purely anonymous first-timer stays untagged.
  function setPlayerCookie() {
    // Read the saved display name — handleAuthSuccess() writes the account
    // username here on sign-in, so this covers guests and members alike.
    const name = (localStorage.getItem('uno_nickname') || '').trim();
    const maxAge = 180 * 24 * 60 * 60; // match the Visit TTL
    const opts = `; path=/; max-age=${maxAge}; SameSite=Lax`;
    if (name) document.cookie = 'uno_player=' + encodeURIComponent(name.slice(0, 40)) + opts;
    if (myUid) document.cookie = 'uno_pid=' + encodeURIComponent(myUid) + opts;
  }
  setPlayerCookie();

  // ── Game settings: one place to sync server settings → UI + game engine ───
  // The full mode/rules registry lives in shared/game-modes.js (window.GameModes)
  let roomSettings = GameModes.normalizeSettings(null);

  function applySettings(settings) {
    roomSettings = GameModes.normalizeSettings(settings);
    Game.state.settings = { ...roomSettings };
    renderSettingsPanel();
  }

  // ── Settings panel: rendered entirely from the shared rules registry ──────
  // Everyone sees the panel; only the host gets live controls.
  const $modeSelector = document.getElementById('mode-selector');
  const $modeTagline = document.getElementById('mode-tagline');
  const $rulesContainer = document.getElementById('rules-container');
  const _openRuleDescs = new Set(); // keep ⓘ expansions open across re-renders

  function renderSettingsPanel() {
    if (!$modeSelector) return;
    const s = roomSettings;

    // — Mode cards —
    $modeSelector.innerHTML = '';
    for (const modeId of GameModes.MODE_ORDER) {
      const m = GameModes.MODES[modeId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mode-card' + (s.mode === modeId ? ' mode-card--active' : '');
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(s.mode === modeId));
      btn.disabled = !isHost;
      btn.innerHTML = `<span class="mode-card-icon">${m.icon}</span><span class="mode-card-name">${m.name}</span>`;
      btn.addEventListener('click', () => {
        if (!isHost || !currentRoomCode || s.mode === modeId) return;
        socket.emit('set_mode', { roomCode: currentRoomCode, mode: modeId });
      });
      $modeSelector.appendChild(btn);
    }
    $modeTagline.textContent = (GameModes.MODES[s.mode] || {}).tagline || '';

    // — Rule rows, grouped —
    $rulesContainer.innerHTML = '';
    for (const [groupId, group] of Object.entries(GameModes.GROUPS)) {
      const rows = Object.entries(GameModes.RULES).filter(([key, def]) => {
        if (def.group !== groupId) return false;
        // Rules the mode locks OFF are noise — hide them entirely
        if (def.type === 'bool' && GameModes.isLocked(s.mode, key) && !s[key]) return false;
        // Dependent rules (e.g. elimination limit) hide until their parent is on
        if (def.showIf && !s[def.showIf]) return false;
        return true;
      });
      if (rows.length === 0) continue;

      const heading = document.createElement('h4');
      heading.className = 'rules-group-title';
      heading.textContent = `${group.icon} ${group.label}`;
      $rulesContainer.appendChild(heading);

      for (const [key, def] of rows) {
        const locked = GameModes.isLocked(s.mode, key);
        const row = document.createElement('div');
        row.className = 'rule-row';

        const label = document.createElement('div');
        label.className = 'rule-label';
        const ruleMark = def.icon === '🔄' ? ico('ico-swap') : def.icon;
        label.innerHTML = `<span class="rule-name">${ruleMark} ${def.label}</span>`;
        const info = document.createElement('button');
        info.type = 'button';
        info.className = 'rule-info-btn';
        info.setAttribute('aria-label', `About ${def.label}`);
        info.textContent = 'i';
        label.appendChild(info);
        row.appendChild(label);

        let control;
        if (locked) {
          control = document.createElement('span');
          control.className = 'rule-locked-chip';
          control.textContent = def.type === 'bool' ? '✓ Always on' : (s[key] + (def.unit || ''));
          control.title = 'Fixed by the selected game mode';
        } else if (def.type === 'bool') {
          control = document.createElement('label');
          control.className = 'toggle-switch';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = !!s[key];
          input.disabled = !isHost;
          input.addEventListener('change', () => {
            if (!isHost || !currentRoomCode) return;
            socket.emit('set_rule', { roomCode: currentRoomCode, rule: key, value: input.checked });
          });
          const slider = document.createElement('span');
          slider.className = 'toggle-slider';
          control.append(input, slider);
        } else {
          control = document.createElement('div');
          control.className = 'rule-stepper';
          const dec = document.createElement('button');
          dec.type = 'button'; dec.className = 'stepper-btn'; dec.textContent = '−';
          const val = document.createElement('span');
          val.className = 'stepper-value'; val.textContent = s[key] + (def.unit || '');
          const inc = document.createElement('button');
          inc.type = 'button'; inc.className = 'stepper-btn'; inc.textContent = '+';
          dec.disabled = !isHost || s[key] <= def.min;
          inc.disabled = !isHost || s[key] >= def.max;
          const bump = (dir) => {
            if (!isHost || !currentRoomCode) return;
            socket.emit('set_rule', { roomCode: currentRoomCode, rule: key, value: s[key] + dir * (def.step || 1) });
          };
          dec.addEventListener('click', () => bump(-1));
          inc.addEventListener('click', () => bump(1));
          control.append(dec, val, inc);
        }
        row.appendChild(control);
        $rulesContainer.appendChild(row);

        const desc = document.createElement('p');
        desc.className = 'rule-desc';
        desc.textContent = def.desc;
        desc.hidden = !_openRuleDescs.has(key);
        info.classList.toggle('active', _openRuleDescs.has(key));
        info.setAttribute('aria-expanded', String(_openRuleDescs.has(key)));
        info.addEventListener('click', () => {
          const show = desc.hidden;
          desc.hidden = !show;
          if (show) _openRuleDescs.add(key); else _openRuleDescs.delete(key);
          info.classList.toggle('active', show);
          info.setAttribute('aria-expanded', String(show));
        });
        $rulesContainer.appendChild(desc);
      }
    }
  }

  // ── Invite Link: pre-fill room code if ?room=CODE in URL ──────────────────
  const _urlParams = new URLSearchParams(window.location.search);
  const _inviteCode = (_urlParams.get('room') || '').toUpperCase().trim();
  const _urlPlayerId = _urlParams.get('playerId');
  const _urlNickname = _urlParams.get('nickname');

  if (_inviteCode && _urlPlayerId && _urlNickname) {
    // history.replaceState keeps room/playerId/nickname in the URL, so this runs
    // on every refresh. Merge instead of overwrite: blowing the stored session
    // away here would drop the spectator/God Mode flags the reconnect needs.
    let _prevSession = null;
    try { _prevSession = JSON.parse(sessionStorage.getItem('uno_session')); } catch { _prevSession = null; }
    const _sameSeat = _prevSession
      && _prevSession.roomCode === _inviteCode
      && _prevSession.playerId === _urlPlayerId;
    sessionStorage.setItem('uno_session', JSON.stringify({
      roomCode: _inviteCode,
      playerId: _urlPlayerId,
      nickname: _urlNickname,
      isSpectator: _sameSeat ? !!_prevSession.isSpectator : false,
      isGodMode: _sameSeat ? !!_prevSession.isGodMode : false,
    }));
  }

  if (_inviteCode) {
    // Invite arrivals came for ONE room — hide the quick-match hero and
    // divider so the join flow is the only path in view.
    const $hero = document.getElementById('btn-quick-match');
    if ($hero) $hero.style.display = 'none';
    const $div = document.querySelector('.lobby-divider');
    if ($div) $div.style.display = 'none';

    // With the new tab layout, hide just the tab switcher bar and force the
    // Join panel visible — the room code and Join button must always show.
    const $tabBar = document.querySelector('#create-section .tab-bar');
    if ($tabBar) $tabBar.style.display = 'none';
    if ($createSection) $createSection.classList.add('lobby-tabs--invite');

    const $panelCreate = document.getElementById('panel-create');
    const $panelJoin = document.getElementById('panel-join');
    if ($panelCreate) $panelCreate.classList.add('tab-panel--hidden');
    if ($panelJoin) $panelJoin.classList.remove('tab-panel--hidden');

    $roomCode.value = _inviteCode;
    $roomCode.setAttribute('readonly', 'readonly'); // code is fixed from link
    $nickname.placeholder = 'Enter your nickname to join';
    if (!_savedNick) $nickname.focus();
    if (!_urlPlayerId || !_urlNickname) {
      history.replaceState({}, '', window.location.pathname); // clean the URL
    }
  }
  const $btnFullscreen = document.getElementById('btn-fullscreen');

  // ── Fullscreen / Landscape Toggle ────────────────────────────────────────
  // iOS Safari has no usable Fullscreen API for the page — requestFullscreen
  // may exist but does nothing useful. Always use the CSS rotate fallback there.
  let _landscapeMode = false;
  const _isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function syncLandscapeChrome(on) {
    _landscapeMode = on;
    document.body.classList.toggle('landscape', on);
    $btnFullscreen.textContent = on ? '×' : '⛶';
    $btnFullscreen.title = on ? 'Exit Landscape' : 'Fullscreen / Landscape';
    applyLandscapeViewport(on);
    setTimeout(() => Game.resizeCanvas(), on ? 150 : 100);
  }

  // Size the rotated game box from the visible viewport (not 100vh), so the
  // Safari toolbars don't leave a black band under the table on iPhone.
  function applyLandscapeViewport(on) {
    if (!on) {
      document.documentElement.style.removeProperty('--land-w');
      document.documentElement.style.removeProperty('--land-h');
      return;
    }
    const vv = window.visualViewport;
    const phoneW = vv && vv.width ? vv.width : window.innerWidth;
    const phoneH = vv && vv.height ? vv.height : window.innerHeight;
    document.documentElement.style.setProperty('--land-w', phoneH + 'px');
    document.documentElement.style.setProperty('--land-h', phoneW + 'px');
  }

  function onLandscapeViewportChange() {
    if (!_landscapeMode) return;
    applyLandscapeViewport(true);
    Game.resizeCanvas();
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onLandscapeViewportChange);
    window.visualViewport.addEventListener('scroll', onLandscapeViewportChange);
  }
  window.addEventListener('orientationchange', () => {
    if (_landscapeMode) setTimeout(onLandscapeViewportChange, 250);
  });

  $btnFullscreen.addEventListener('click', () => {
    const supportsFS = !_isIOS && (document.documentElement.requestFullscreen ||
      document.documentElement.webkitRequestFullscreen);
    if (supportsFS && !_landscapeMode) {
      const el = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen;
      req.call(el).then(() => {
        if (screen.orientation && screen.orientation.lock) {
          screen.orientation.lock('landscape').catch(() => { });
        }
        // Native fullscreen already fills the screen — do not CSS-rotate
        _landscapeMode = true;
        document.body.classList.remove('landscape');
        applyLandscapeViewport(false);
        $btnFullscreen.textContent = '×';
        $btnFullscreen.title = 'Exit Fullscreen';
        setTimeout(() => Game.resizeCanvas(), 100);
      }).catch(() => {
        toggleLandscapeFallback();
      });
    } else if (_landscapeMode) {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        exit.call(document).catch(() => { });
      }
      syncLandscapeChrome(false);
    } else {
      toggleLandscapeFallback();
    }
  });

  function toggleLandscapeFallback() {
    syncLandscapeChrome(!_landscapeMode);
  }

  // Sync state when user exits fullscreen via Escape
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && _landscapeMode) syncLandscapeChrome(false);
  });
  document.addEventListener('webkitfullscreenchange', () => {
    if (!document.webkitFullscreenElement && _landscapeMode) syncLandscapeChrome(false);
  });

  // ── Screen Switching ───────────────────────────────────────────────────────
  function showScreen(screen) {
    [$lobby, $waitingRoom, $gameScreen, $browseScreen].forEach(s => s.classList.remove('active'));
    screen.classList.add('active');
    // The app bar lives on menu screens only — gameplay gets the full viewport
    document.body.classList.toggle('in-game', screen === $gameScreen);
    if (screen === $gameScreen) {
      setTimeout(() => Game.resizeCanvas(), 50);
    }
    renderVoiceUI();
    // Chat is available whenever you're seated in a room (waiting room or game).
    const inRoom = screen === $waitingRoom || screen === $gameScreen;
    const chatBtn = document.getElementById('btn-chat');
    if (chatBtn) chatBtn.hidden = !inRoom;
    if (!inRoom) {
      const cp = document.getElementById('chat-panel');
      if (cp) cp.hidden = true;
    }
  }

  // ── App Bar menu (☰) ───────────────────────────────────────────────────────
  const $btnAppMenu = document.getElementById('btn-app-menu');
  const $appMenu = document.getElementById('app-menu');
  $btnAppMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    $appMenu.hidden = !$appMenu.hidden;
    $btnAppMenu.setAttribute('aria-expanded', String(!$appMenu.hidden));
  });
  document.addEventListener('pointerdown', (e) => {
    if ($appMenu.hidden) return;
    if (e.target.closest('#app-menu') || e.target.closest('#btn-app-menu')) return;
    $appMenu.hidden = true;
    $btnAppMenu.setAttribute('aria-expanded', 'false');
  });

  // ── Session persistence ────────────────────────────────────────────────────
  // Spectator/god flags ride along so a page reload can re-announce them: the
  // in-memory Game.isGodMode is gone by the time the reconnect fires.
  function persistSession(roomCode, playerId, nickname) {
    sessionStorage.setItem('uno_session', JSON.stringify({
      roomCode,
      playerId,
      nickname,
      isSpectator: !!Game.isSpectator,
      isGodMode: !!Game.isGodMode,
    }));
  }

  // ── Toast Notifications ────────────────────────────────────────────────────
  function showToast(message, isError = false) {
    const toast = document.createElement('div');
    toast.className = 'toast' + (isError ? ' error' : '');
    toast.textContent = message;
    $toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
  }

  function showAfkToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast toast-afk';
    toast.innerHTML = `🤖 <strong>AFK Mode</strong> — ${message}`;
    $toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
  }

  // ── Avatars: profile photo when the player is signed in, else letter disc ──
  function makeAvatarEl(p, i) {
    const el = document.createElement('div');
    el.className = 'player-avatar';
    if (p.picture && p.picture.startsWith('emoji:')) {
      el.classList.add('player-avatar--emoji');
      el.textContent = p.picture.slice(6);
    } else if (p.picture) {
      const img = document.createElement('img');
      img.src = p.picture;
      img.alt = '';
      img.referrerPolicy = 'no-referrer'; // Google's CDN rejects some referrers
      el.appendChild(img);
    } else {
      el.style.background = getAvatarColor(i);
      el.textContent = p.isBot ? '🤖' : p.nickname.charAt(0).toUpperCase();
    }
    return el;
  }

  // ── Player List Rendering (drag-to-reorder) ────────────────────────────────
  let _dragSrcIndex = null;

  function renderPlayerList() {
    renderVoiceUI(); // seat changes decide who may talk
    $playerList.innerHTML = '';
    $playerCount.textContent = players.length;
    const amHost = myPlayerId === hostId;
    const N = players.length;

    players.forEach((p, i) => {
      const li = document.createElement('li');
      li.dataset.playerId = p.id;

      // Sequence number
      const seq = document.createElement('span');
      seq.className = 'seq-num';
      seq.textContent = i + 1;
      li.appendChild(seq);

      // Drag handle (host only)
      if (amHost) {
        const handle = document.createElement('span');
        handle.className = 'drag-handle';
        handle.textContent = '⠿⠿';
        handle.title = 'Drag to reorder turn order';
        li.appendChild(handle);

        li.draggable = true;
        li.addEventListener('dragstart', (e) => {
          _dragSrcIndex = i;
          li.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', i);
        });
        li.addEventListener('dragend', () => {
          _dragSrcIndex = null;
          li.classList.remove('dragging');
          document.querySelectorAll('#player-list li').forEach(el => el.classList.remove('drag-over'));
        });
        li.addEventListener('dragover', (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          document.querySelectorAll('#player-list li').forEach(el => el.classList.remove('drag-over'));
          if (_dragSrcIndex !== null && _dragSrcIndex !== i) li.classList.add('drag-over');
        });
        li.addEventListener('drop', (e) => {
          e.preventDefault();
          const src = parseInt(e.dataTransfer.getData('text/plain'), 10);
          if (isNaN(src) || src === i) return;
          const ids = players.map(pl => pl.id);
          const moved = ids.splice(src, 1)[0];
          ids.splice(i, 0, moved);
          socket.emit('reorder_players', { roomCode: currentRoomCode, order: ids });
        });

        // Touch events for mobile
        handle.addEventListener('touchstart', (e) => {
          e.preventDefault(); // Prevent page scroll
          _dragSrcIndex = i;
          li.classList.add('dragging');
        }, { passive: false });

        handle.addEventListener('touchmove', (e) => {
          if (_dragSrcIndex !== i) return;
          e.preventDefault();
          const touch = e.touches[0];
          const target = document.elementFromPoint(touch.clientX, touch.clientY);
          const targetLi = target ? target.closest('li[data-player-id]') : null;

          document.querySelectorAll('#player-list li').forEach(el => el.classList.remove('drag-over'));
          if (targetLi && targetLi !== li) {
            targetLi.classList.add('drag-over');
          }
        }, { passive: false });

        handle.addEventListener('touchend', (e) => {
          if (_dragSrcIndex !== i) return;
          li.classList.remove('dragging');

          const targetLi = document.querySelector('#player-list li.drag-over');
          document.querySelectorAll('#player-list li').forEach(el => el.classList.remove('drag-over'));
          _dragSrcIndex = null;

          if (targetLi) {
            const destId = targetLi.dataset.playerId;
            const destIndex = players.findIndex(p => p.id === destId);
            if (destIndex !== -1 && destIndex !== i) {
              const ids = players.map(pl => pl.id);
              const moved = ids.splice(i, 1)[0];
              ids.splice(destIndex, 0, moved);
              socket.emit('reorder_players', { roomCode: currentRoomCode, order: ids });
            }
          }
        });
      }

      // Avatar (profile photo for signed-in players)
      li.appendChild(makeAvatarEl(p, i));

      // Name
      const name = document.createElement('span');
      name.textContent = p.nickname;
      if (!p.connected) name.style.opacity = '0.4';
      li.appendChild(name);

      if (!p.isBot) li.appendChild(makeVoicePip(p.id));

      if (p.isBot) {
        const bot = document.createElement('span');
        bot.className = 'bot-badge';
        bot.textContent = 'BOT';
        li.appendChild(bot);
      }
      if (p.id === myPlayerId) {
        const you = document.createElement('span');
        you.className = 'you-badge';
        you.textContent = '(you)';
        li.appendChild(you);
      }
      if (p.id === hostId) {
        const host = document.createElement('span');
        host.className = 'host-badge';
        host.textContent = 'HOST';
        li.appendChild(host);
      } else if (amHost) {
        // Kick button for host
        const kickBtn = document.createElement('button');
        kickBtn.className = 'btn-kick';
        kickBtn.innerHTML = '✖';
        kickBtn.title = p.isBot ? 'Remove bot' : 'Kick player';
        kickBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          // Bots are removed without confirmation — it's a settings tweak, not a kick
          if (p.isBot || confirm(`Kick ${p.nickname}?`)) {
            socket.emit('kick_player', { roomCode: currentRoomCode, targetPlayerId: p.id });
          }
        });
        li.appendChild(kickBtn);
      }

      $playerList.appendChild(li);
    });

    updateVoicePips();

    if (amHost && N > 1) {
      const hint = document.createElement('p');
      hint.className = 'reorder-hint';
      hint.textContent = '⠿ Drag players to set turn order';
      $playerList.appendChild(hint);
    }

    isHost = amHost;
    // Everyone sees the mode + rules panel; only the host can change it
    $hostSettings.style.display = 'block';
    const $addBot = document.getElementById('btn-add-bot');
    if ($addBot) $addBot.style.display = isHost ? '' : 'none';
    renderSettingsPanel();
    if (isHost) {
      $btnStart.disabled = N < 2;
      $btnStart.textContent = N < 2 ? 'Waiting for players...' : `Start Game (${N} players)`;
    } else {
      $btnStart.disabled = true;
      $btnStart.textContent = 'Waiting for host to start...';
    }
  }


  // ── Lobby: Create Room ─────────────────────────────────────────────────────

  $btnCreate.addEventListener('click', () => {
    const nick = $nickname.value.trim();
    if (!nick) {
      showToast('Please enter a nickname', true);
      $nickname.focus();
      return;
    }

    const isPrivate = $privateRoomToggle?.checked || false;

    $btnCreate.disabled = true;
    socket.emit('create_room', { nickname: nick, isPrivate, uid: myUid, picture: myPicture() }, (res) => {
      $btnCreate.disabled = false;
      if (res.error) return showToast(res.error, true);

      resetRoomState(); // new room → new seq counter
      myPlayerId = res.playerId;
      myNickname = res.nickname;
      currentRoomCode = res.roomCode;
      hostId = res.hostId;
      isHost = myPlayerId === hostId;
      if (res.players) players = res.players;
      if (res.settings) applySettings(res.settings);
      renderPlayerList();

      // Persist session so refresh reconnects automatically
      sessionStorage.setItem('uno_session', JSON.stringify({
        roomCode: res.roomCode,
        playerId: res.playerId,
        nickname: res.nickname,
      }));
      // Remember name for next visit
      localStorage.setItem('uno_nickname', res.nickname);

      $displayCode.textContent = res.roomCode;
      // Push invite link into address bar so host can copy it easily
      history.replaceState({}, '', `?room=${res.roomCode}&playerId=${res.playerId}&nickname=${encodeURIComponent(res.nickname)}`);
      showScreen($waitingRoom);
    });
  });

  // ── Lobby: Play vs Bots (instant solo game — no second human needed) ──────
  const $btnPlayBots = document.getElementById('btn-play-bots');
  const QUICK_PLAY_BOTS = 3; // classic 4-player table

  $btnPlayBots.addEventListener('click', () => {
    const nick = $nickname.value.trim();
    if (!nick) {
      showToast('Please enter a nickname', true);
      $nickname.focus();
      return;
    }

    $btnPlayBots.disabled = true;
    socket.emit('create_room', { nickname: nick, isPrivate: true, uid: myUid, picture: myPicture() }, (res) => {
      if (res.error) {
        $btnPlayBots.disabled = false;
        return showToast(res.error, true);
      }

      resetRoomState(); // new room → new seq counter
      myPlayerId = res.playerId;
      myNickname = res.nickname;
      currentRoomCode = res.roomCode;

      sessionStorage.setItem('uno_session', JSON.stringify({
        roomCode: res.roomCode,
        playerId: res.playerId,
        nickname: res.nickname,
      }));
      localStorage.setItem('uno_nickname', res.nickname);

      $displayCode.textContent = res.roomCode;
      history.replaceState({}, '', `?room=${res.roomCode}&playerId=${res.playerId}&nickname=${encodeURIComponent(res.nickname)}`);
      showScreen($waitingRoom); // valid fallback state if bot setup fails midway
      showToast('Setting up your game...');

      // Add bots one by one, then start — game_started flips us to the game UI
      let added = 0;
      function addNextBot() {
        socket.emit('add_bot', { roomCode: currentRoomCode }, (botRes) => {
          if (botRes && botRes.error) {
            $btnPlayBots.disabled = false;
            return showToast(botRes.error, true);
          }
          added++;
          if (added < QUICK_PLAY_BOTS) return addNextBot();
          socket.emit('start_game', { roomCode: currentRoomCode }, (startRes) => {
            $btnPlayBots.disabled = false;
            if (startRes && startRes.error) showToast(startRes.error, true);
          });
        });
      }
      addNextBot();
    });
  });

  // ── Waiting Room: Add Bot (host only — button lives inside #host-settings) ─
  const $btnAddBot = document.getElementById('btn-add-bot');
  $btnAddBot.addEventListener('click', () => {
    $btnAddBot.disabled = true;
    socket.emit('add_bot', { roomCode: currentRoomCode }, (res) => {
      $btnAddBot.disabled = false;
      if (res && res.error) return showToast(res.error, true);
      showToast(`${res.nickname} joined the table`);
    });
  });

  // ── Waiting Room: Copy Invite Link ─────────────────────────────────
  const $btnCopyLink = document.getElementById('btn-copy-link');
  $btnCopyLink.addEventListener('click', () => {
    const url = `${location.origin}${location.pathname}?room=${currentRoomCode}`;
    navigator.clipboard.writeText(url).then(() => {
      // Scan-line shimmer across the room code — the "holo" share moment
      $displayCode.classList.remove('code-copied');
      void $displayCode.offsetWidth; // restart the animation on repeat copies
      $displayCode.classList.add('code-copied');
      $btnCopyLink.textContent = '✓ Link Copied!';
      $btnCopyLink.classList.add('copied');
      setTimeout(() => {
        $btnCopyLink.innerHTML = `${ico('ico-scroll')} Copy Invite Link`;
        $btnCopyLink.classList.remove('copied');
      }, 2500);
    }).catch(() => {
      // Fallback: show the URL as toast
      showToast(`Invite: ${url}`);
    });
  });

  // ── Waiting Room: Share on WhatsApp ────────────────────────────────
  const $btnShareWhatsApp = document.getElementById('btn-share-whatsapp');
  $btnShareWhatsApp.addEventListener('click', () => {
    const url = `${location.origin}${location.pathname}?room=${currentRoomCode}`;
    const text = `🃏 Join my UNO game! Room ${currentRoomCode} — tap to play: ${url}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  });


  // ── Lobby: Join Room ───────────────────────────────────────────────────────
  function handleJoinSuccess(res, code) {
    // A different room means the server's seq counter restarted at 0 — clear the
    // stale-event guard. Reconnects into the same room keep theirs.
    if (code !== currentRoomCode) resetRoomState();
    myPlayerId = res.playerId;
    myNickname = res.nickname;
    currentRoomCode = code;
    hostId = res.hostId;
    Game.isSpectator = res.isSpectator;
    Game.isGodMode = res.isGodMode;

    // Only apply callback players if no room_updated has arrived yet
    if (_lastServerSeq === 0) players = res.players;

    // Persist session so refresh reconnects automatically
    persistSession(code, res.playerId, res.nickname);
    // Remember name for next visit
    localStorage.setItem('uno_nickname', res.nickname);

    history.replaceState({}, '', `?room=${code}&playerId=${res.playerId}&nickname=${encodeURIComponent(res.nickname)}`);

    $displayCode.textContent = code;
    applySettings(res.settings);
    renderPlayerList();

    if (res.gameInProgress && (res.reconnected || res.isSpectator)) {
      showToast(res.isSpectator
        ? (res.isGodMode ? '👁 God Mode active — every hand is revealed' : 'Joined as Spectator')
        : 'Reconnected!');
      startGameUI();

      // Populate game players for spectators/reconnects using the guaranteed res.players from server
      const playerOrder = (res.players || players).map(p => ({ id: p.id, nickname: p.nickname, cardCount: p.cardCount || 7, picture: p.picture }));
      Game.setPlayers(playerOrder);
    } else {
      showScreen($waitingRoom);
    }
  }

  // ── Spectate / God Mode entry ──────────────────────────────────────────────
  // Used by the manual join (game already started) and the room browser's
  // Spectate button. A real modal rather than window.prompt(): browsers can
  // suppress prompts, and an empty prompt silently downgraded God Mode to a
  // plain spectator with no way to tell why.
  const $spectateModal = document.getElementById('spectate-modal');
  const $spectateGodPass = document.getElementById('spectate-god-pass');
  const $spectateError = document.getElementById('spectate-error');
  const $btnSpectateNormal = document.getElementById('btn-spectate-normal');
  const $btnSpectateGod = document.getElementById('btn-spectate-god');
  const $spectateTitle = document.getElementById('spectate-title');
  const $spectateHint = document.getElementById('spectate-hint');
  const $spectateDivider = document.getElementById('spectate-divider');
  const SPECTATE_HINT = "This table has already started. Watch this round — you'll be added to the player list when the host starts the next one.";
  let _spectateCtx = null; // { code, nick, onDone, upgrade }

  function closeSpectateModal(res) {
    $spectateModal.style.display = 'none';
    $spectateGodPass.value = '';
    $spectateError.hidden = true;
    const done = _spectateCtx?.onDone;
    _spectateCtx = null;
    if (done) done(res || null);
  }

  // opts.upgrade: already seated as a spectator, just unlocking God Mode.
  function spectateJoin(code, nick, onDone, opts = {}) {
    const upgrade = !!opts.upgrade;
    _spectateCtx = { code, nick, onDone, upgrade };
    $spectateTitle.textContent = upgrade ? '👁 Enter God Mode' : '👁 Game in progress';
    $spectateHint.textContent = upgrade
      ? 'Reveal every hand for this table. You stay a spectator — the players are never told.'
      : SPECTATE_HINT;
    $btnSpectateNormal.style.display = upgrade ? 'none' : '';
    $spectateDivider.style.display = upgrade ? 'none' : '';
    $spectateGodPass.value = '';
    $spectateError.hidden = true;
    $spectateModal.style.display = 'flex';
    $spectateGodPass.focus();
  }

  function submitSpectateJoin(godPassword) {
    if (!_spectateCtx) return;
    const { code, nick, upgrade } = _spectateCtx;
    $btnSpectateNormal.disabled = true;
    $btnSpectateGod.disabled = true;
    socket.emit('join_room', {
      roomCode: code,
      nickname: nick,
      // Reuse the seat when upgrading, otherwise the server mints a second one
      playerId: upgrade ? myPlayerId : null,
      spectator: true,
      godPassword,
      uid: myUid,
      picture: myPicture(),
    }, (spectateRes) => {
      $btnSpectateNormal.disabled = false;
      $btnSpectateGod.disabled = false;

      if (spectateRes?.error) {
        // Keep the dialog open so a mistyped password can be corrected
        $spectateError.textContent = spectateRes.error;
        $spectateError.hidden = false;
        return;
      }
      const res = spectateRes;
      closeSpectateModal(res);
      handleJoinSuccess(res, code);
      if (godPassword && !res.isGodMode) {
        showToast('God Mode was not granted — watching as a normal spectator', true);
      }
    });
  }

  document.getElementById('btn-close-spectate').addEventListener('click', () => closeSpectateModal(null));
  $btnSpectateNormal.addEventListener('click', () => submitSpectateJoin(''));
  $btnSpectateGod.addEventListener('click', () => {
    const pass = $spectateGodPass.value.trim();
    if (!pass) {
      $spectateError.textContent = 'Enter the God Mode password, or choose Watch as Spectator.';
      $spectateError.hidden = false;
      return;
    }
    submitSpectateJoin(pass);
  });
  $spectateGodPass.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $btnSpectateGod.click();
  });

  $btnJoin.addEventListener('click', () => {
    const nick = $nickname.value.trim();
    const code = $roomCode.value.trim().toUpperCase();

    if (!nick) { showToast('Please enter a nickname', true); return; }
    if (!code) { showToast('Please enter a room code', true); return; }

    $btnJoin.disabled = true;
    socket.emit('join_room', { roomCode: code, nickname: nick, playerId: null, uid: myUid, picture: myPicture() }, (res) => {
      $btnJoin.disabled = false;
      if (res.error) {
        if (res.canSpectate) {
          $btnJoin.disabled = true;
          spectateJoin(code, nick, () => { $btnJoin.disabled = false; });
          return;
        }
        return showToast(res.error, true);
      }
      handleJoinSuccess(res, code);
    });
  });

  // ── Lobby: Leave Room ──────────────────────────────────────────────────────
  $btnLeave.addEventListener('click', () => {
    if (!currentRoomCode) return;

    socket.emit('leave_room', { roomCode: currentRoomCode }, (res) => {
      if (res?.success) {
        resetRoomState();
        sessionStorage.removeItem('uno_session');
        history.replaceState({}, '', window.location.pathname);
        showScreen($lobby);
        showToast('Left the room');
      } else {
        showToast(res?.error || 'Could not leave room', true);
      }
    });
  });

  // ── Lobby: Start Game ──────────────────────────────────────────────────────
  $btnStart.addEventListener('click', () => {
    if (!isHost || !currentRoomCode) return;
    socket.emit('start_game', { roomCode: currentRoomCode }, (res) => {
      if (res?.error) showToast(res.error, true);
    });
  });

  // ── Lobby Tabs ─────────────────────────────────────────────────────────────
  const $tabCreate = document.getElementById('tab-create');
  const $tabJoin = document.getElementById('tab-join');
  const $panelCreate = document.getElementById('panel-create');
  const $panelJoin = document.getElementById('panel-join');

  function switchTab(active) {
    const isCreate = active === 'create';
    $tabCreate.classList.toggle('tab-btn--active', isCreate);
    $tabCreate.setAttribute('aria-selected', String(isCreate));
    $tabJoin.classList.toggle('tab-btn--active', !isCreate);
    $tabJoin.setAttribute('aria-selected', String(!isCreate));

    if (isCreate) {
      $panelCreate.classList.remove('tab-panel--hidden');
      $panelJoin.classList.add('tab-panel--hidden');
    } else {
      $panelJoin.classList.remove('tab-panel--hidden');
      $panelCreate.classList.add('tab-panel--hidden');
      $roomCode.focus();
    }
  }

  if ($tabCreate) $tabCreate.addEventListener('click', () => switchTab('create'));
  if ($tabJoin) $tabJoin.addEventListener('click', () => switchTab('join'));

  // ── Browse Rooms ───────────────────────────────────────────────────────────
  $btnBrowse.addEventListener('click', () => {
    showScreen($browseScreen);
    loadRoomsList();
  });

  $btnBackToLobby.addEventListener('click', () => {
    showScreen($lobby);
  });

  $btnRefreshRooms.addEventListener('click', () => {
    loadRoomsList();
    showToast('Refreshing rooms...');
  });

  function loadRoomsList() {
    $roomsList.innerHTML = '<p class="loading-text">Loading rooms...</p>';

    socket.emit('browse_rooms', (res) => {
      if (!res || !res.rooms) {
        $roomsList.innerHTML = '<p class="empty-text">Failed to load rooms</p>';
        return;
      }

      if (res.rooms.length === 0) {
        $roomsList.innerHTML = '<p class="empty-text">No public rooms available. Create one!</p>';
        return;
      }

      $roomsList.innerHTML = '';
      res.rooms.forEach(room => {
        const roomCard = document.createElement('div');
        roomCard.className = 'room-card';

        const roomInfo = document.createElement('div');
        roomInfo.className = 'room-info';

        const roomCode = document.createElement('div');
        roomCode.className = 'room-code-text';
        roomCode.textContent = room.code;

        const roomHost = document.createElement('div');
        roomHost.className = 'room-host';
        roomHost.textContent = room.hostNickname;

        const roomMeta = document.createElement('div');
        roomMeta.className = 'room-meta';

        // Game mode badge (from the shared registry)
        const modeDef = GameModes.MODES[room.mode];
        if (modeDef) {
          const roomMode = document.createElement('span');
          roomMode.className = `room-mode room-mode--${modeDef.id}`;
          roomMode.textContent = `${modeDef.icon} ${modeDef.name}`;
          roomMeta.appendChild(roomMode);
        }

        const roomPlayers = document.createElement('span');
        roomPlayers.className = 'room-players';
        roomPlayers.textContent = `${room.playerCount}/${room.maxPlayers}`;

        const roomStatus = document.createElement('span');
        roomStatus.className = `room-status ${room.status}`;
        roomStatus.textContent = room.status === 'lobby' ? 'Waiting' : 'In Game';

        roomMeta.appendChild(roomPlayers);
        roomMeta.appendChild(roomStatus);

        roomInfo.appendChild(roomCode);
        roomInfo.appendChild(roomHost);
        roomInfo.appendChild(roomMeta);

        const joinBtn = document.createElement('button');
        joinBtn.className = 'btn btn-join-room';
        joinBtn.textContent = room.status === 'lobby' ? 'Join' : 'Spectate';
        joinBtn.addEventListener('click', () => {
          const nick = $nickname.value.trim();
          if (!nick) {
            showToast('Please enter a nickname first', true);
            showScreen($lobby);
            $nickname.focus();
            return;
          }

          joinBtn.disabled = true;
          if (room.status === 'playing') {
            spectateJoin(room.code, nick, () => { joinBtn.disabled = false; });
            return;
          }
          socket.emit('join_room', { roomCode: room.code, nickname: nick, spectator: false, uid: myUid, picture: myPicture() }, (res) => {
            joinBtn.disabled = false;
            if (res.error) {
              showToast(res.error, true);
            } else {
              handleJoinSuccess(res, room.code);
            }
          });
        });

        roomCard.appendChild(roomInfo);
        roomCard.appendChild(joinBtn);
        $roomsList.appendChild(roomCard);
      });
    });
  }

  // ── Enter key for inputs ───────────────────────────────────────────────────
  $nickname.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    // Trigger whichever tab is active
    if ($tabCreate && $tabCreate.classList.contains('tab-btn--active')) {
      $btnCreate.click();
    } else {
      $btnJoin.click();
    }
  });
  $roomCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $btnJoin.click();
  });

  // Auto-uppercase room code input
  $roomCode.addEventListener('input', () => {
    $roomCode.value = $roomCode.value.toUpperCase();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Connection Management ─────────────────────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════

  function showReconnectOverlay() {
    const $overlay = document.getElementById('reconnect-overlay');
    if ($overlay) $overlay.style.display = 'flex';
  }

  function hideReconnectOverlay() {
    const $overlay = document.getElementById('reconnect-overlay');
    if ($overlay) $overlay.style.display = 'none';
  }

  function updateReconnectMessage(msg) {
    const $msg = document.getElementById('reconnect-message');
    if ($msg) $msg.textContent = msg;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Ping Monitoring ───────────────────────────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════

  let _pingIntervalDuration = 3000;

  function startPingMonitoring() {
    clearInterval(_pingInterval);

    function doPing() {
      // Skip ping measurement if tab is hidden (avoid inaccurate throttled results)
      if (document.hidden) return;

      _pingTimestamp = Date.now();
      socket.emit('ping_measure');

      // Warn about slow connection (max once per minute)
      if (_pingLatency > 500 && Date.now() - _lastSlowToast > 60000) {
        showToast('⚠ Slow connection detected');
        _lastSlowToast = Date.now();
      }
    }

    _pingInterval = setInterval(doPing, _pingIntervalDuration);
  }

  // Adjust ping frequency based on tab visibility to minimize throttling impact
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      console.log('[Ping] Tab hidden - reducing ping frequency');
      // Slow down ping when hidden (less wasted measurements)
      clearInterval(_pingInterval);
      _pingIntervalDuration = 10000; // 10 seconds when hidden
      startPingMonitoring();
      updatePingDisplay(); // Show "paused" immediately
    } else {
      console.log('[Ping] Tab visible - normal ping frequency');
      // Speed up ping when visible
      clearInterval(_pingInterval);
      _pingIntervalDuration = 3000; // 3 seconds when visible
      startPingMonitoring();
      updatePingDisplay(); // Restore display immediately
      // Immediately measure ping when tab becomes visible
      _pingTimestamp = Date.now();
      socket.emit('ping_measure');
    }
  });

  function updatePingDisplay() {
    const $ping = document.getElementById('ping-indicator');
    if (!$ping) return;

    const $pingMs = $ping.querySelector('.ping-ms');
    if (!$pingMs) return;

    // Show "paused" if tab is hidden
    if (document.hidden) {
      $pingMs.textContent = '⏸ paused';
      $ping.className = 'ping-indicator dimmed';
      return;
    }

    if (_pingLatency === null) {
      $pingMs.textContent = '-- ms';
      $ping.className = 'ping-indicator';
      return;
    }

    $pingMs.textContent = `${_pingLatency} ms`;

    // Realistic thresholds for a turn-based game
    if (_pingLatency < 150) {
      $ping.className = 'ping-indicator'; // Green - Excellent
    } else if (_pingLatency < 300) {
      $ping.className = 'ping-indicator yellow'; // Yellow - Good
    } else {
      $ping.className = 'ping-indicator red'; // Red - Poor
    }
  }

  socket.on('pong_measure', () => {
    if (_pingTimestamp) {
      const raw = Date.now() - _pingTimestamp;
      // Exponential moving average for smoother display (α = 0.3)
      _pingLatency = _pingLatency === null ? raw : Math.round(_pingLatency * 0.7 + raw * 0.3);

      // Debug log (remove in production)
      console.log(`[Ping] Raw: ${raw}ms | Smoothed: ${_pingLatency}ms | Transport: ${socket.io.engine?.transport?.name || 'unknown'}`);

      updatePingDisplay();
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Auto-reconnect on page refresh ────────────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════

  socket.on('connect', () => {
    const saved = (() => {
      try {
        return JSON.parse(sessionStorage.getItem('uno_session'));
      } catch {
        return null;
      }
    })();

    // Validate session data
    if (!saved || !saved.roomCode || !saved.nickname) {
      startPingMonitoring();
      return;
    }

    // Prevent duplicate reconnection if already in room
    if (currentRoomCode) {
      startPingMonitoring();
      return;
    }

    showReconnectOverlay();
    updateReconnectMessage('Rejoining your room...');

    // Attempt to re-join the saved room silently. The saved spectator/god flags
    // matter here: a page reload wipes Game.isGodMode, so without them a god
    // spectator whose seat had to be recreated would come back as a plain one.
    socket.emit('join_room', {
      roomCode: saved.roomCode,
      nickname: saved.nickname,
      playerId: saved.playerId,
      spectator: !!saved.isSpectator,
      godPassword: saved.isGodMode ? 'admin' : '',
      uid: myUid,
      picture: myPicture(),
    }, (res) => {
      hideReconnectOverlay();

      if (res.error) {
        sessionStorage.removeItem('uno_session');
        resetRoomState(); // room gone — don't carry its seq into the next one
        // Seat expired but the table is still running — offer to spectate
        // (this is also how a God Mode spectator gets back in after a restart).
        if (res.canSpectate) {
          showToast('Your seat expired — rejoin as a spectator', true);
          startPingMonitoring();
          spectateJoin(saved.roomCode, saved.nickname);
          return;
        }
        showToast(`Could not reconnect: ${res.error}`, true);
        showScreen($lobby);
        startPingMonitoring();
        return; // Room gone — show lobby
      }
      myPlayerId = res.playerId;
      myNickname = res.nickname;
      currentRoomCode = saved.roomCode;
      hostId = res.hostId;
      if (_lastServerSeq === 0) players = res.players;

      // The server is the authority on spectator/god status — a reload has no
      // in-memory flags left, and god_hands is already on its way.
      Game.isSpectator = !!res.isSpectator;
      Game.isGodMode = !!res.isGodMode;

      persistSession(saved.roomCode, res.playerId, res.nickname);

      history.replaceState({}, '', `?room=${saved.roomCode}&playerId=${res.playerId}&nickname=${encodeURIComponent(res.nickname)}`);

      $displayCode.textContent = saved.roomCode;
      applySettings(res.settings);

      if (res.gameInProgress && (res.reconnected || res.isSpectator)) {
        showToast(res.isSpectator
          ? (res.isGodMode ? '✓ Reconnected as God Mode Spectator' : '✓ Reconnected as Spectator')
          : '✓ Reconnected successfully!');
        // Build player list with known card counts (will be updated by game_state)
        const playerOrder = res.players.map(p => ({
          id: p.id, nickname: p.nickname, cardCount: 7, picture: p.picture,
        }));
        startGameUI();
        Game.setPlayers(playerOrder);
        Game.applyGodView(); // god_hands may already have landed
      } else {
        renderPlayerList();
        showScreen($waitingRoom);
      }

      startPingMonitoring();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Socket Event Handlers ──────────────────────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════

  socket.on('room_updated', (data) => {
    const seq = data.seq || 0;
    // Discard stale updates (can happen if events arrive out of order)
    if (seq > 0 && seq <= _lastServerSeq) return;
    _lastServerSeq = seq;
    players = data.players;      // exact order from server, no local mutation
    hostId = data.hostId;
    isHost = myPlayerId === hostId;
    if (data.settings) applySettings(data.settings);
    renderPlayerList();
    updateManagePlayersButton();
  });

  socket.on('player_kicked', (data) => {
    showToast(`${data.nickname} was kicked from the room`);
    // During an active game, prune the kicked player from the renderer immediately.
    // The server will follow up with game_state + room_updated to confirm,
    // but we act eagerly here so the canvas never shows a ghost player.
    if (data.playerId && Game.state?.players?.length) {
      const pruned = Game.state.players.filter(p => p.id !== data.playerId);
      if (pruned.length !== Game.state.players.length) {
        Game.setPlayers(pruned);
      }
    }
  });

  socket.on('player_left', (data) => {
    showToast(data.surrendered ? `🏳️ ${data.nickname} surrendered` : `${data.nickname} left the room`);
    // Surrendered mid-game: prune them from the canvas immediately so no
    // ghost seat remains (same eager prune as player_kicked).
    if (data.playerId && Game.state?.players?.length) {
      const pruned = Game.state.players.filter(p => p.id !== data.playerId);
      if (pruned.length !== Game.state.players.length) {
        Game.setPlayers(pruned);
      }
    }
  });

  socket.on('kicked_from_room', () => {
    showToast('You were kicked from the room', true);
    resetRoomState();
    history.replaceState({}, '', window.location.pathname); // clean the URL
    showScreen($lobby);
  });

  socket.on('game_started', (data) => {
    showToast('Game started!');
    if (data.settings) applySettings(data.settings);
    startGameUI();

    // All players start at 0 cards — deal animation fills them up
    const playerOrder = data.playerOrder.map(p => ({
      id: p.id,
      nickname: p.nickname,
      cardCount: 0,
      picture: p.picture,
    }));
    Game.setPlayers(playerOrder);
    // Strip cardCounts so updateGameState doesn't instantly set everyone to 7.
    // The deal animation increments counts one card at a time.
    Game.updateGameState({ ...data, cardCounts: null });


    // ── Round-robin deal animation (Four Colors style) ─────────
    // Deal cards one at a time: P1→P2→P3→P4→P1→P2→...
    // Each card uses flyCardToPlayer with an onLand callback that
    // increments the count and reveals the hand card on arrival.
    // Cards are dealt SEQUENTIALLY — each card waits for the previous
    // to land before the next launches, ensuring perfect sync.
    const CARDS_EACH = (data.settings && Number(data.settings.startingCards)) || 7;

    // Build deal order starting from local player
    const myIdx = playerOrder.findIndex(p => p.id === myPlayerId);
    const N = playerOrder.length;
    const dealOrder = []; // [{ id, toSelf }]
    for (let i = 0; i < N; i++) {
      const pi = (myIdx + i) % N;
      const p = playerOrder[pi];
      dealOrder.push({ id: p.id, toSelf: i === 0 });
    }

    _dealInProgress = true;
    // hand_updated arrives BEFORE game_started — _bufferedDealHand already has cards

    const totalCards = CARDS_EACH * N;

    // Overlapping deal: the next card launches while the previous is still in
    // the air. Each card still reveals itself only when it lands.
    function dealCard(seq) {
      if (seq >= totalCards) return;

      const playerSlot = seq % N;
      const dp = dealOrder[playerSlot];
      const isLastCard = seq === totalCards - 1;
      const dealt = Math.floor(seq / N);
      const selfIndex = dp.toSelf ? dealt : -1;

      Game.flyCardToPlayer({
        toSelf: dp.toSelf,
        targetPlayerId: dp.toSelf ? null : dp.id,
        handCount: dp.toSelf ? selfIndex + 1 : 0,
        handIndex: dp.toSelf ? selfIndex : -1,
        landCount: dp.toSelf ? 0 : dealt + 1,
        onLand: () => {
          const pl = Game.state.players.find(x => x.id === dp.id);
          if (pl) pl.cardCount++;

          if (dp.toSelf && _bufferedDealHand) {
            const slice = _bufferedDealHand.slice(0, selfIndex + 1);
            const newest = slice[selfIndex];
            if (newest) Game.primeHandCard(newest.id, selfIndex, slice.length);
            if (isLastCard) {
              Game.setHand(_bufferedDealHand);
              _bufferedDealHand = null;
              _dealInProgress = false;
            } else {
              Game.setHand(slice);
            }
          } else if (isLastCard) {
            if (_bufferedDealHand) {
              Game.setHand(_bufferedDealHand);
              _bufferedDealHand = null;
            }
            _dealInProgress = false;
          }
        },
      });

      if (!isLastCard) setTimeout(() => dealCard(seq + 1), DEAL_STAGGER_MS);
    }

    // Kick off the first card
    dealCard(0);
  });

  function flushDrawReveal() {
    const d = _drawAnim;
    if (!d || !d.hand) return;
    const fresh = d.hand.filter(c => !d.baseIds.has(c.id));
    const showFresh = fresh.slice(0, d.landed);
    const allow = new Set(d.baseIds);
    showFresh.forEach(c => allow.add(c.id));
    const ordered = d.hand.filter(c => allow.has(c.id));
    showFresh.forEach(c => {
      const idx = ordered.findIndex(x => x.id === c.id);
      if (idx !== -1) Game.primeHandCard(c.id, idx, ordered.length);
    });
    const done = d.landed >= fresh.length && d.landed >= d.expected;
    if (done) {
      Game.setHand(d.hand);
      _drawAnim = null;
      _incomingHand = null;
      _handAnimating = false;
    } else if (ordered.length !== Game.state.myHand.length) {
      Game.setHand(ordered);
      _handAnimating = true;
    }
  }

  socket.on('hand_updated', (data) => {
    // The server sends hand_updated BEFORE game_started, so _dealInProgress is
    // still false when this arrives for the initial deal. Detect this by checking
    // if the game canvas hasn't been initialized yet.
    if (!Game.state.active || _dealInProgress) {
      _bufferedDealHand = data.cards;
      return;
    }

    _pendingSelfDrawDelay = 0;
    const newCards = data.cards || [];
    const have = new Set(Game.state.myHand.map(c => c.id));
    const added = newCards.filter(c => !have.has(c.id)).length;

    // Idle auto-play: this hand update is the card leaving. Fly it off the
    // fan before the hand (and then the pile) updates, same as a tap.
    if (_afkSelfPlay) {
      const removed = Game.state.myHand.filter(c => c && !new Set(newCards.map(n => n.id)).has(c.id));
      if (removed.length === 1) {
        _afkSelfPlay = false;
        clearTimeout(_afkSelfTimer);
        Game.flyCardFromHand(removed[0]);
      }
    }

    if (added <= 0) {
      _drawAnim = null;
      _incomingHand = null;
      _handAnimating = false;
      Game.setHand(newCards);
      return;
    }

    // A draw is in flight, or player_drew is about to say so. Hold the new
    // cards out of the fan until each one lands. If nothing claims them within
    // a frame or two (god-mode gifts, reconnect), show them normally.
    _incomingHand = newCards;
    if (_drawAnim) {
      _drawAnim.hand = newCards;
      _drawAnim.expected = Math.max(_drawAnim.expected, added);
      flushDrawReveal();
      return;
    }
    setTimeout(() => {
      if (_incomingHand !== newCards) return;
      if (_drawAnim) {
        _drawAnim.hand = newCards;
        _drawAnim.expected = Math.max(_drawAnim.expected, newCards.filter(c => !_drawAnim.baseIds.has(c.id)).length);
        flushDrawReveal();
        return;
      }
      _incomingHand = null;
      Game.setHand(newCards);
    }, 40);
  });


  let _lastTurnPlayer = null; // for the "your turn" ding — ring once per turn change

  socket.on('game_state', (data) => {
    // Your-turn ding (skip while dealing and once the game is decided)
    if (!data.winner && !_dealInProgress &&
        data.currentPlayer === myPlayerId && _lastTurnPlayer !== myPlayerId) {
      Sound.play('turn');
    }
    _lastTurnPlayer = data.currentPlayer;

    // While deal animation is running, skip card count updates entirely —
    // the deal loop increments counts one-by-one in sync with the animations.
    if (data.cardCounts && Game.state.players.length > 0 && !_dealInProgress) {
      const updated = Game.state.players.map(p => {
        if (_drawAnimPlayers.has(p.id)) {
          // Protected — save for later
          _pendingCardCounts.set(p.id, data.cardCounts[p.id]);
          return { ...p, cardCount: p.cardCount };
        } else {
          return { ...p, cardCount: data.cardCounts[p.id] ?? p.cardCount };
        }
      });
      Game.setPlayers(updated);
    }
    // During deal, also strip cardCounts from updateGameState so the
    // direct player-count increments in the deal loop aren't overwritten.
    Game.updateGameState(_dealInProgress ? { ...data, cardCounts: null } : data);

    // Winner fallback: the live player_won event drives the normal win
    // sequence (confetti, then winner screen 600ms later). But that event is
    // transient — a client that was disconnected when the game ended (hidden
    // mobile tab while AFK auto-play finished their hand, refresh at game
    // end) never gets it, and used to rejoin a finished game as a frozen
    // table. game_state now carries `winner`, so honor it after a grace
    // period that lets the live sequence win the race when both arrive.
    if (data.winner && !Game.state.winner) {
      const wp = Game.state.players.find(p => p.id === data.winner) ||
                 players.find(p => p.id === data.winner);
      const wname = wp ? wp.nickname : 'Winner';
      clearTimeout(_winnerFallbackTimer);
      _winnerFallbackTimer = setTimeout(() => {
        if (!Game.state.winner) {
          Game.setWinner(data.winner, wname);
          showToast(`🎉 ${wname} wins!`);
        }
      }, 900);
    }

    // Turn countdown in the UI — duration comes from the room's turn timer rule
    if (data.currentPlayer && !data.winner) {
      Game.setTurnTimer(data.currentPlayer, (roomSettings.turnTimer || 30) * 1000);
    }

    // Pending draw stack aimed at me: I can answer it (stack/dodge card),
    // challenge the +4 (Wild Challenge rule), or I must draw. When I have no
    // playable answer and no challenge, auto-draw after the +N animation.
    clearTimeout(_autoDrawTimer);
    hideChallengeBar();
    if (data.pendingDraw > 0 && data.currentPlayer === myPlayerId && !Game.isSpectator && !data.winner) {
      const myHand = Game.state.myHand || [];
      const canRespond = myHand.some(c => Game.isCardPlayable(c));
      const canChallenge = !!(data.challenge && data.challenge.targetId === myPlayerId &&
        roomSettings.wildChallenge);
      if (canChallenge) {
        showChallengeBar(data.pendingDraw, canRespond);
      } else if (!canRespond) {
        _autoDrawTimer = setTimeout(() => {
          // Double-check it's still my turn with pending draw
          if (Game.state.pendingDraw > 0 && Game.state.currentPlayer === myPlayerId) {
            socket.emit('draw_card', { roomCode: currentRoomCode });
          }
        }, 1200); // wait for +N animation
      }
    }
  });

  // ── Wild Challenge prompt (target of a fresh +4 chooses: challenge or draw) ─
  let $challengeBar = null;
  function showChallengeBar(count, canStack) {
    hideChallengeBar();
    $challengeBar = document.createElement('div');
    $challengeBar.id = 'challenge-bar';
    $challengeBar.innerHTML = `
      <span class="challenge-text">+${count} played on you!${canStack ? ' Stack a card, draw, or…' : ''}</span>
      <div class="challenge-actions">
        <button type="button" class="btn btn-primary challenge-btn" id="btn-challenge">⚔️ Challenge</button>
        <button type="button" class="btn btn-outline challenge-btn" id="btn-accept-draw">Draw +${count}</button>
      </div>`;
    document.getElementById('game-screen').appendChild($challengeBar);
    document.getElementById('btn-challenge').addEventListener('click', () => {
      hideChallengeBar();
      socket.emit('challenge_wild4', { roomCode: currentRoomCode });
    });
    document.getElementById('btn-accept-draw').addEventListener('click', () => {
      hideChallengeBar();
      socket.emit('draw_card', { roomCode: currentRoomCode });
    });
  }
  function hideChallengeBar() {
    if ($challengeBar) { $challengeBar.remove(); $challengeBar = null; }
  }

  socket.on('card_effect', (data) => {
    const { cardType, chosenColor, playedBy } = data;
    Sound.play('card');

    // If another player played this card — including an idle auto-play —
    // animate it flying from their seat to the discard pile.
    if (playedBy && playedBy !== myPlayerId) {
      const myIdx = players.findIndex(pl => pl.id === myPlayerId);
      if (myIdx !== -1) {
        const n = players.length;
        const opps = [];
        for (let i = 1; i < n; i++) opps.push({ id: players[(myIdx + i) % n].id, oppIdx: i - 1 });
        const tgtOpp = opps.find(o => o.id === playedBy);
        if (tgtOpp) {
          const side = computeSide(tgtOpp.oppIdx, opps.length);
          // Hold the previous discard before game_state swaps the top card in.
          Game.armIncomingDiscard();
          Game.triggerAnimation('fly_opponent_card', { side, playerId: playedBy });
        }
      }
    }

    // Show label + flash effects. For OUR own play the card is still flying
    // to the pile (~700ms flight) — hold the effects until it visually lands
    // so the +N/skip/reverse callout doesn't fire while the card is mid-air.
    const effectDelay = playedBy === myPlayerId ? 460 : 0;
    setTimeout(() => {
      if (cardType === 'draw2') {
        Game.showDomAnim('anim-plus', '+2', 2000);
        Game.showDomAnim('anim-red-flash', '', 1000);
      } else if (cardType === 'wild4') {
        Game.showDomAnim('anim-plus', '+4', 2000);
        Game.showDomAnim('anim-red-flash', '', 1000);
      } else if (cardType === 'wild8') {
        Game.showDomAnim('anim-plus', '+8', 2000);
        Game.showDomAnim('anim-red-flash', '', 1000);
      } else if (cardType === 'reverse') {
        Game.triggerAnimation('reverse');
      } else if (cardType === 'skip') {
        Game.triggerAnimation('skip');
      } else if (cardType === 'wild') {
        Game.triggerAnimation('color_change', { color: chosenColor });
      } else if (cardType === 'swap') {
        Game.triggerAnimation('color_change', { color: chosenColor });
      } else if (playedBy !== myPlayerId) {
        // Own number-card ripple is fired by the flight's landing instead
        Game.triggerAnimation('card_played');
      }
      // Build the discard pile visual stack
      Game.triggerAnimation('discard_land');
    }, effectDelay);
  });


  // ── player_drew: THE only place card-fly animations happen ──────────────
  // Direction: toSelf = fly to bottom (your hand). !toSelf = fly to opponent area.
  socket.on('player_drew', (data) => {
    Sound.play('draw');
    const p = players.find(pl => pl.id === data.playerId);
    const name = p ? p.nickname : 'Player';
    if (data.playerId !== myPlayerId) {
      showToast(`${name} drew ${data.count} card${data.count === 1 ? '' : 's'}`);
    }

    const toSelf = data.playerId === myPlayerId;
    const pid = data.playerId;

    // Draw forced by another player's +card: hold the incoming-card animation
    // so the +card is seen landing on the discard pile first
    const startDelay = (data.causedBy && data.causedBy !== data.playerId) ? FORCED_DRAW_DELAY_MS : 0;
    if (toSelf) _pendingSelfDrawDelay = startDelay;

    const baseLen = Game.state.myHand.length;
    if (toSelf) {
      if (!_drawAnim) {
        _drawAnim = {
          baseIds: new Set(Game.state.myHand.map(c => c.id)),
          landed: 0,
          expected: data.count,
          hand: _incomingHand,
        };
      } else {
        _drawAnim.expected = Math.max(_drawAnim.expected, data.count);
      }
      _handAnimating = true;
    }

    // For opponents: protect their card count during animation
    if (!toSelf) {
      _drawAnimPlayers.add(pid);
    }
    const opp = !toSelf && Game.state.players.find(x => x.id === pid);
    const baseOpp = opp ? (opp.cardCount || 0) : 0;

    // Trigger fly animations staggered per card, with onLand callbacks
    for (let i = 0; i < data.count; i++) {
      const isLast = i === data.count - 1;

      setTimeout(() => {
        Game.flyCardToPlayer({
          toSelf,
          targetPlayerId: toSelf ? null : pid,
          handCount: toSelf ? baseLen + i + 1 : 0,
          handIndex: toSelf ? baseLen + i : -1,
          // The fan this card joins, including itself, so it ends on that card.
          landCount: toSelf ? 0 : baseOpp + i + 1,
          onLand: () => {
            if (toSelf && _drawAnim) {
              _drawAnim.landed++;
              flushDrawReveal();
            }
            if (!toSelf) {
              const pl = Game.state.players.find(x => x.id === pid);
              if (pl && !isLast) pl.cardCount = (pl.cardCount || 0) + 1;
              if (isLast) {
                _drawAnimPlayers.delete(pid);
                if (pl && _pendingCardCounts.has(pid)) {
                  pl.cardCount = _pendingCardCounts.get(pid);
                  _pendingCardCounts.delete(pid);
                } else if (pl) {
                  pl.cardCount = (pl.cardCount || 0) + 1;
                }
              }
            }
          },
        });
      }, startDelay + i * CARD_STAGGER);
    }

    // If this was MY normal draw (not forced), show Pass Turn button
    if (toSelf && data.mustPass) {
      Game.state.hasDrawnThisTurn = true;
    }

    if (data.count > 1) {
      if (startDelay > 0) {
        setTimeout(() => Game.triggerAnimation('draw_flash'), startDelay);
      } else {
        Game.triggerAnimation('draw_flash');
      }
    }
  });

  socket.on('god_hands', (hands) => {
    Game.godHands = hands;
    Game.applyGodView();
  });

  socket.on('turn_skipped', (data) => {
    const p = players.find(pl => pl.id === data.playerId);
    if (p) showToast(`${p.nickname}'s turn was skipped`);
    Game.triggerAnimation('skip');
  });

  socket.on('uno_trigger', () => {
    showToast('Press UNO! 🔴');
  });

  socket.on('afk_action', (data) => {
    const isMe = data.playerId === myPlayerId;
    if (isMe) {
      _afkSelfPlay = true;
      clearTimeout(_afkSelfTimer);
      _afkSelfTimer = setTimeout(() => { _afkSelfPlay = false; }, 1200);
    }
    showAfkToast(isMe ? 'You were AFK — auto-played!' : `${data.nickname} is AFK — auto-playing...`);
  });

  socket.on('uno_called', (data) => {
    const p = players.find(pl => pl.id === data.playerId);
    showToast(`${p ? p.nickname : 'Someone'} called UNO! 🔴`);
    Game.triggerAnimation('uno');
    Sound.play('uno');
  });

  socket.on('direction_changed', () => {
    Game.triggerAnimation('reverse');
  });

  socket.on('uno_caught', (data) => {
    // God mode gets the truthful ack separately — skip the attributed toast
    if (Game.isGodMode) return;
    const target = players.find(p => p.id === data.targetId);
    const catcher = players.find(p => p.id === data.catcherId);
    showToast(`${catcher?.nickname || 'Someone'} caught ${target?.nickname || 'a player'}! +${data.penaltyCount} cards`);
  });

  // ── Skip Dodge / Reverse Bounce: a draw stack was deflected ────────────────
  socket.on('stack_passed', (data) => {
    const verb = data.via === 'reverse' ? 'bounced' : 'dodged';
    showToast(`🛡️ ${data.nickname} ${verb} the stack — +${data.count} heads to ${data.targetNickname}!`);
  });

  // ── Elimination (No Mercy / elimination rule) ──────────────────────────────
  socket.on('player_eliminated', (data) => {
    Game.showDomAnim('anim-eliminated', `💀 ${data.nickname}`, 2200);
    Sound.play('draw');
    // Remove their seat from the canvas (same eager prune as kicks/surrenders)
    if (data.playerId && Game.state?.players?.length) {
      const pruned = Game.state.players.filter(p => p.id !== data.playerId);
      if (pruned.length !== Game.state.players.length) Game.setPlayers(pruned);
    }
    if (data.playerId === myPlayerId) {
      _eliminatedThisGame = true;
      Game.isSpectator = true;
      Game.state.isSpectator = true;
      hideChallengeBar();
      showToast('💀 You were eliminated — spectating until the round ends', true);
    } else {
      showToast(`💀 ${data.nickname} was eliminated!`);
    }
  });

  // ── Play-for-Places: a player emptied their hand and locked in a rank ───────
  socket.on('player_finished', (data) => {
    const medal = placeMedal(data.place);
    Game.showDomAnim('anim-levelup', `${medal} ${ordinal(data.place)}`, 2200);
    Sound.play('achievement');
    // Their seat leaves the canvas — the round continues without them
    if (data.playerId && Game.state?.players?.length) {
      const pruned = Game.state.players.filter(p => p.id !== data.playerId);
      if (pruned.length !== Game.state.players.length) Game.setPlayers(pruned);
    }
    if (data.playerId === myPlayerId) {
      // No cards left and never our turn again — we naturally watch the rest.
      // (Not flagged as a spectator, so the host can still hit Play Again.)
      _finishedThisGame = true;
      hideChallengeBar();
      clearTimeout(_autoDrawTimer);
      showToast(`${medal} You finished ${ordinal(data.place)}! Watching the rest…`);
    } else {
      showToast(`${medal} ${data.nickname} finished ${ordinal(data.place)}!`);
    }
  });

  // ── Wild Challenge verdict ─────────────────────────────────────────────────
  socket.on('challenge_result', (data) => {
    const msg = data.guilty
      ? `⚔️ ${data.challengerNickname} challenged ${data.offenderNickname} — GUILTY! ${data.offenderNickname} draws ${data.count}`
      : `⚔️ ${data.challengerNickname} challenged — the +4 was legal! ${data.challengerNickname} draws ${data.count}`;
    showToast(msg, !data.guilty && data.loserId === myPlayerId);
    Game.showDomAnim('anim-plus', `+${data.count}`, 2000);
  });

  socket.on('player_won', (data) => {
    hideChallengeBar();
    clearTimeout(_autoDrawTimer);
    // The winner's equipped victory effect first, then winner screen
    Game.triggerAnimation('winner', { fx: data.victoryFx });
    Sound.play('win');
    setTimeout(() => {
      Game.setWinner(data.playerId, data.nickname);
      showToast(`🎉 ${data.nickname} wins!`);
    }, 600);
  });

  socket.on('game_restarted', (data) => {
    hideChallengeBar();
    // Eliminated/finished players were only spectating that round — welcome back
    if (_eliminatedThisGame || _finishedThisGame) {
      _eliminatedThisGame = false;
      _finishedThisGame = false;
      Game.isSpectator = false;
    }
    // Normal spectators promoted into the player list for the next lobby
    if (data && data.promoted) {
      Game.isSpectator = false;
      Game.isGodMode = false;
      Game.godHands = null;
      Game.spectatingPlayerId = null;
      showToast('Joined the lobby — you can play the next round!');
    } else if (data && data.stillSpectating) {
      if (data.reason === 'room_full') {
        showToast('Room is full — still spectating', true);
      }
      // god_mode spectators stay as god spectators silently
    } else if (Game.isSpectator && !Game.isGodMode) {
      // Fallback if server didn't send a flag (shouldn't happen after promote)
      Game.isSpectator = false;
    }
    Game.resetGame();
    Game.destroy();
    _lastGameStats = null;
    $postgameModal.style.display = 'none';
    showScreen($waitingRoom);
    updateGodButtons();
    if (!(data && (data.promoted || data.stillSpectating))) {
      showToast('Game ended — back to lobby');
    }
  });

  socket.on('error', (data) => {
    showToast(data.message, true);
  });

  socket.on('disconnect', () => {
    _connectionState = 'reconnecting';
    _reconnectAttempts = 0;
    clearInterval(_pingInterval);
    _pingLatency = null;
    updatePingDisplay();
    showReconnectOverlay();
    showToast('Connection lost — reconnecting...', true);
  });

  // Socket.IO reconnection events
  socket.io.on('reconnect_attempt', (attempt) => {
    _reconnectAttempts = attempt;
    updateReconnectMessage(`Reconnect attempt ${attempt}...`);
  });

  socket.io.on('reconnect_failed', () => {
    updateReconnectMessage('Reconnection failed. Please refresh the page.');
  });

  socket.io.on('reconnect', () => {
    _connectionState = 'connected';
    hideReconnectOverlay();
  });

  // Mid-session reconnect (socket temporarily dropped)
  socket.on('connect', () => {
    if (!currentRoomCode || !myNickname) return; // handled by sessionStorage handler above
    socket.emit('join_room', { roomCode: currentRoomCode, nickname: myNickname, playerId: myPlayerId, spectator: Game.isSpectator, godPassword: Game.isGodMode ? 'admin' : '', uid: myUid, picture: myPicture() }, (res) => {
      if (res?.error) {
        resetRoomState(); // room gone — don't carry its seq into the next one
        sessionStorage.removeItem('uno_session');
        showScreen($lobby);
        showToast('Could not reconnect: ' + res.error, true);
        startPingMonitoring();
        return;
      }

      // Restore shared identity/room state from the server's response
      myPlayerId = res.playerId;
      hostId = res.hostId;
      isHost = myPlayerId === hostId;
      players = res.players;
      Game.isSpectator = !!res.isSpectator;
      Game.isGodMode = !!res.isGodMode;
      if (res.settings) applySettings(res.settings);
      persistSession(currentRoomCode, res.playerId, myNickname);

      // Only enter the game canvas when a game is actually running — otherwise a
      // lobby reconnect (e.g. right after creating a room) would open a blank
      // game page. Mirrors the gameInProgress gate in the other reconnect paths.
      if (res.gameInProgress && (res.reconnected || res.isSpectator)) {
        const playerOrder = players.map(p => ({ id: p.id, nickname: p.nickname, cardCount: 7, picture: p.picture }));
        showToast(res.isSpectator
          ? (res.isGodMode ? 'Reconnected as God Mode Spectator!' : 'Reconnected as Spectator!')
          : 'Reconnected!');
        startGameUI();
        Game.setPlayers(playerOrder);
        Game.applyGodView(); // god_hands may already have landed
      } else {
        // Reconnected into a lobby that hasn't started — back to the waiting room
        renderPlayerList();
        showScreen($waitingRoom);
      }
      startPingMonitoring();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Game UI Initialization ─────────────────────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════

  function startGameUI() {
    showScreen($gameScreen);
    Game.init($canvas, myPlayerId, hostId);

    // Wire game callbacks → socket emits
    Game.onPlayCard = (cardId, chosenColor, swapTargetId) => {
      socket.emit('play_card', { roomCode: currentRoomCode, cardId, chosenColor, swapTargetId });
    };

    // Seven-Zero: canvas hands a played 7 to the DOM target picker
    Game.onSevenSwap = (cardId) => openSevenSwapModal(cardId);

    // Wild Swap Hands: canvas hands off the card + chosen color to the picker,
    // then playSwapWithTarget finishes the play once a target is chosen
    Game.onSwapTarget = (cardId, chosenColor) =>
      openHandSwapModal((targetId) => Game.playSwapWithTarget(cardId, chosenColor, targetId));

    Game.onDrawCard = () => {
      socket.emit('draw_card', { roomCode: currentRoomCode });
    };

    Game.onPassTurn = () => {
      Game.state.hasDrawnThisTurn = false;
      socket.emit('pass_turn', { roomCode: currentRoomCode });
    };

    Game.onCallUno = () => {
      socket.emit('call_uno', { roomCode: currentRoomCode });
    };

    Game.onCatchUno = (targetPlayerId) => {
      socket.emit('catch_uno', { roomCode: currentRoomCode, targetPlayerId });
    };

    Game.onGodFine = () => {
      openGodFineModal();
    };

    Game.onRestartGame = () => {
      socket.emit('restart_game', { roomCode: currentRoomCode });
    };

    Game.onShowToast = showToast;
    updateManagePlayersButton();
    updateGodButtons();
    // After the table is up, ask once about the new UI (server update prompt)
    setTimeout(maybeShowNewUiPrompt, 900);
  }

  // ── Surrender (in-game leave; the rest of the table keeps playing) ────────
  const $btnSurrender = document.getElementById('btn-surrender');
  $btnSurrender.addEventListener('click', () => {
    if (!currentRoomCode) return;
    const msg = Game.isSpectator
      ? 'Stop spectating and leave the room?'
      : 'Surrender and leave the game? Your cards go back to the deck and the others keep playing.';
    if (!confirm(msg)) return;

    socket.emit('leave_room', { roomCode: currentRoomCode }, (res) => {
      if (res?.success) {
        Game.resetGame();
        Game.destroy();
        resetRoomState();
        sessionStorage.removeItem('uno_session');
        history.replaceState({}, '', window.location.pathname);
        showScreen($lobby);
        showToast(Game.isSpectator ? 'Left the room' : '🏳️ You surrendered');
      } else {
        showToast(res?.error || 'Could not leave the game', true);
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Accounts (optional sign-in; the game never requires it) ────────────────
  // An account is a portable pointer to the anonymous stats uid: signing in
  // adopts the account's uid so leaderboard stats follow the player across
  // devices, and the account's username becomes their reserved display name.
  // ═══════════════════════════════════════════════════════════════════════════
  const AUTH_API = '/api/auth';
  let authUser = null;
  let _authMode = 'login';
  let _googleReady = false;

  const $btnOpenAuth = document.getElementById('btn-open-auth');
  const $accountChip = document.getElementById('account-chip');
  const $accountName = document.getElementById('account-name');
  const $accountAvatar = document.getElementById('account-avatar');
  const $btnLogout = document.getElementById('btn-logout');
  const $authModal = document.getElementById('auth-modal');
  const $authTabLogin = document.getElementById('auth-tab-login');
  const $authTabRegister = document.getElementById('auth-tab-register');
  const $authForm = document.getElementById('auth-form');
  const $authEmail = document.getElementById('auth-email');
  const $authUsername = document.getElementById('auth-username');
  const $authUsernameGroup = document.getElementById('auth-username-group');
  const $authPassword = document.getElementById('auth-password');
  const $authError = document.getElementById('auth-error');
  const $authSubmit = document.getElementById('auth-submit');
  const $googleWrap = document.getElementById('google-signin-wrap');

  function setAuthUI() {
    if (authUser) {
      $btnOpenAuth.hidden = true;
      $accountChip.hidden = false;
      const isEmoji = authUser.picture && authUser.picture.startsWith('emoji:');
      $accountName.textContent = isEmoji
        ? `${authUser.picture.slice(6)} ${authUser.username}`
        : authUser.username;
      if (authUser.picture && !isEmoji) {
        $accountAvatar.src = authUser.picture;
        $accountAvatar.hidden = false;
      } else {
        $accountAvatar.hidden = true;
      }
    } else {
      $btnOpenAuth.hidden = false;
      $accountChip.hidden = true;
    }
  }

  function showAuthError(msg) {
    $authError.textContent = msg;
    $authError.hidden = false;
  }

  async function authApi(path, body) {
    const res = await fetch(AUTH_API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong — try again');
    return data;
  }

  function handleAuthSuccess(data) {
    localStorage.setItem('uno_token', data.token);
    authUser = data.user;
    // Adopt the account's stats identity — stats now follow the account
    if (authUser.uid && authUser.uid !== myUid) {
      myUid = authUser.uid;
      localStorage.setItem('uno_uid', myUid);
    }
    $nickname.value = authUser.username;
    localStorage.setItem('uno_nickname', authUser.username);
    setPlayerCookie(); // tag future page visits with the account name
    setAuthUI();
    $authModal.style.display = 'none';
    if (data.welcomeBonus) {
      Sound.play('achievement');
      showToast(`🎁 Welcome bonus: +${data.welcomeBonus} coins! Check today's deal in the store.`);
    } else {
      showToast(`✓ Signed in as ${authUser.username}`);
    }
    onSignedInChange();
  }

  // Rewards/store state follows the session: reload progress, and redeem a
  // friend code that arrived (via ?ref=) while the player was still a guest.
  function onSignedInChange() {
    refreshProgress();
    refreshFriends();
    const ref = localStorage.getItem('uno_pending_ref');
    if (authUser && ref) {
      localStorage.removeItem('uno_pending_ref');
      applyReferral(ref, true);
    }
  }

  function setAuthMode(mode) {
    _authMode = mode;
    const isLogin = mode === 'login';
    $authTabLogin.classList.toggle('tab-btn--active', isLogin);
    $authTabRegister.classList.toggle('tab-btn--active', !isLogin);
    $authUsernameGroup.hidden = isLogin;
    $authPassword.autocomplete = isLogin ? 'current-password' : 'new-password';
    $authSubmit.textContent = isLogin ? 'Sign In' : 'Create Account';
    $authError.hidden = true;
    document.getElementById('auth-title').textContent = isLogin ? 'Welcome back' : 'Create your account';
    document.getElementById('auth-pitch').classList.remove('auth-pitch--gate');
    document.getElementById('auth-pitch').textContent = isLogin
      ? 'Sign in to keep your wins and leaderboard rank.'
      : `🎁 Free account = +${(_guest && _guest.welcomeBonus) || 300} coins, daily rewards, a free spin every day, and the cosmetics store.`;
    document.getElementById('auth-forgot').hidden = !isLogin;
    // Focus the first field of the active mode
    setTimeout(() => (isLogin ? $authEmail : $authUsername).focus(), 50);
  }

  $authTabLogin.addEventListener('click', () => setAuthMode('login'));
  $authTabRegister.addEventListener('click', () => setAuthMode('register'));

  // Password visibility toggle
  document.getElementById('auth-eye').addEventListener('click', () => {
    const hidden = $authPassword.type === 'password';
    $authPassword.type = hidden ? 'text' : 'password';
    document.getElementById('auth-eye').textContent = hidden ? '🙈' : '👁';
  });

  $authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    $authError.hidden = true;
    $authSubmit.disabled = true;
    try {
      const body = {
        email: $authEmail.value.trim(),
        password: $authPassword.value,
        uid: myUid,
      };
      if (_authMode === 'register') body.username = $authUsername.value.trim();
      handleAuthSuccess(await authApi(_authMode === 'login' ? '/login' : '/register', body));
    } catch (err) {
      showAuthError(err.message);
    } finally {
      $authSubmit.disabled = false;
    }
  });

  // Google Sign-In: load Google Identity Services only when the modal opens,
  // and only if the server has a client id configured.
  function initGoogleSignIn() {
    if (_googleReady) return;
    _googleReady = true;
    fetch(AUTH_API + '/config')
      .then(r => r.json())
      .then(cfg => {
        if (!cfg.googleClientId) return; // not configured — email auth only
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = () => {
          window.google.accounts.id.initialize({
            client_id: cfg.googleClientId,
            callback: async (resp) => {
              try {
                handleAuthSuccess(await authApi('/google', { credential: resp.credential, uid: myUid, picture: null }));
              } catch (err) {
                showAuthError(err.message);
              }
            },
          });
          window.google.accounts.id.renderButton(
            document.getElementById('google-signin-btn'),
            { theme: 'filled_black', size: 'large', shape: 'pill', width: 280 }
          );
          $googleWrap.hidden = false;
        };
        document.head.appendChild(s);
      })
      .catch(() => {});
  }

  $btnOpenAuth.addEventListener('click', () => {
    setAuthMode('login');
    $authModal.style.display = 'flex';
    initGoogleSignIn();
  });

  document.getElementById('btn-close-auth').addEventListener('click', () => {
    $authModal.style.display = 'none';
  });

  $btnLogout.addEventListener('click', () => {
    localStorage.removeItem('uno_token');
    authUser = null;
    // Keep the current uid — this device keeps playing under the same identity
    setAuthUI();
    showToast('Signed out');
    $rewardsModal.style.display = 'none';
    $shopModal.style.display = 'none';
    onSignedInChange();
  });

  // Restore session on load
  (async () => {
    const token = localStorage.getItem('uno_token');
    if (!token) return;
    try {
      const res = await fetch(AUTH_API + '/me', { headers: { Authorization: 'Bearer ' + token } });
      if (!res.ok) throw new Error();
      const data = await res.json();
      authUser = data.user;
      if (authUser.uid && authUser.uid !== myUid) {
        myUid = authUser.uid;
        localStorage.setItem('uno_uid', myUid);
      }
      // Keep the reserved account name as the display name, and re-tag visits
      // with the (possibly adopted) account uid.
      localStorage.setItem('uno_nickname', authUser.username);
      setPlayerCookie();
      setAuthUI();
    } catch {
      localStorage.removeItem('uno_token'); // expired/invalid — quiet cleanup
    }
    onSignedInChange();
  })();

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Rewards: coins / XP / level / daily login / challenges ─────────────────
  // Keyed by the anonymous uid (same identity as the leaderboard) — no signup
  // needed. All grants are computed server-side; this only displays and claims.
  // ═══════════════════════════════════════════════════════════════════════════
  const PROGRESS_API = '/api/progress';
  let _progress = null; // signed-in progress view
  let _guest = null;    // signed-out teaser view (unclaimed coins, deal)
  let _dailyToastShown = false;

  // ── Cosmetics: apply equipped items to the live game ───────────────────────
  // Card palette mutates the shared CardColors object in place (the renderer
  // holds that reference), table/back/victory go through Cosmetics.setActive.
  // Equipped state is cached in localStorage so the theme is right from the
  // first frame, before /api/progress answers.
  function applyEquippedCosmetics(equipped) {
    const eq = equipped || {};
    try {
      const classic = Cosmetics.getItem('card-classic').palette;
      const themeItem = Cosmetics.getItem(eq.cardTheme);
      const pal = (themeItem && themeItem.palette) || classic;
      for (const [color, vals] of Object.entries(pal)) {
        if (CardColors[color]) Object.assign(CardColors[color], vals);
      }
      Cosmetics.setActive('tableTheme', eq.tableTheme);
      Cosmetics.setActive('cardBack', eq.cardBack);
      Cosmetics.setActive('victory', eq.victory);
      // Cosmetic avatar becomes my seat picture (works without an account)
      const av = Cosmetics.getItem(eq.avatar);
      if (av && av.emoji) localStorage.setItem('uno_avatar', 'emoji:' + av.emoji);
      else localStorage.removeItem('uno_avatar');
      localStorage.setItem('uno_equipped', JSON.stringify(eq));
    } catch { /* a broken cache must never block the game */ }
  }

  // My seat picture: equipped cosmetic avatar wins, then account photo/emoji
  function myPicture() {
    const cosmetic = localStorage.getItem('uno_avatar');
    if (cosmetic) return cosmetic;
    return (authUser && authUser.picture) || null;
  }

  // Boot: re-apply the cached equipped set instantly (server confirms later)
  try { applyEquippedCosmetics(JSON.parse(localStorage.getItem('uno_equipped') || '{}')); } catch { }

  const $progressChip = document.getElementById('progress-chip');
  const $chipCoins = document.getElementById('chip-coins');
  const $chipLevel = document.getElementById('chip-level');
  const $chipDailyDot = document.getElementById('chip-daily-dot');
  const $rewardsModal = document.getElementById('rewards-modal');
  const $btnClaimDaily = document.getElementById('btn-claim-daily');

  function renderProgressChip() {
    if (!_progress) return;
    $progressChip.hidden = false;
    $chipCoins.textContent = _progress.coins;
    $chipLevel.textContent = _progress.level;
    $chipDailyDot.hidden = !(_progress.login && _progress.login.canClaim);
  }

  async function refreshProgress() {
    try {
      if (!isSignedIn()) {
        _progress = null;
        $progressChip.hidden = true;
        applyEquippedCosmetics({});
        const res = await fetch(`${PROGRESS_API}/guest?uid=${encodeURIComponent(myUid)}`);
        if (res.ok) _guest = await res.json();
        renderLobbyRail();
        return;
      }
      const res = await fetch(PROGRESS_API, { headers: authHeaders() });
      if (!res.ok) return;
      _progress = await res.json();
      _guest = null;
      renderProgressChip();
      renderLobbyRail();
      applyEquippedCosmetics(_progress.equipped);
      if (!_dailyToastShown && _progress.login && _progress.login.canClaim) {
        _dailyToastShown = true;
        showToast('🎁 Daily reward available — tap your coins!');
      }
      if ($rewardsModal.style.display === 'flex') {
        renderRewardsModal();
        if (_rewardsSection === 'earn') renderEarnHub();
      }
      if ($shopModal && $shopModal.style.display === 'flex') showStoreSection(_storeSection);
    } catch { /* offline / server hiccup — the chip just stays stale */ }
  }

  function renderChallengeList($el, list) {
    $el.innerHTML = '';
    if (!list || list.length === 0) {
      $el.innerHTML = '<p class="empty-text">Check back soon!</p>';
      return;
    }
    for (const ch of list) {
      const row = document.createElement('div');
      row.className = 'challenge-row' + (ch.done ? ' challenge-row--done' : '');
      const pct = Math.min(100, Math.round((ch.progress / ch.target) * 100));
      row.innerHTML = `
        <span class="challenge-icon">${ch.icon}</span>
        <div class="challenge-body">
          <div class="challenge-top">
            <span class="challenge-desc">${ch.desc}</span>
            <span class="challenge-count">${ch.done ? '✓ Done' : `${ch.progress}/${ch.target}`}</span>
          </div>
          <div class="challenge-bar"><div class="challenge-fill" style="width:${pct}%"></div></div>
          <div class="challenge-rewards">
            <span class="reward-pill reward-pill--coins">${shopCoin()} ${ch.coins}</span>
            <span class="reward-pill reward-pill--xp">+${ch.xp} XP</span>
          </div>
        </div>`;
      $el.appendChild(row);
    }
  }

  function renderRewardsModal() {
    if (!_progress) return;
    const p = _progress;
    document.getElementById('rewards-level').textContent = p.level;
    document.getElementById('rewards-coins').textContent = p.coins;
    const pct = Math.min(100, Math.round((p.xp / p.xpToNext) * 100));
    document.getElementById('xp-fill').style.width = pct + '%';
    document.getElementById('xp-label').textContent = `${p.xp} / ${p.xpToNext} XP to level ${p.level + 1}`;
    // Level ring doubles as a radial XP meter
    const $ring = document.querySelector('.level-ring');
    if ($ring) $ring.style.setProperty('--ring-pct', pct + '%');

    // — Daily login calendar —
    const login = p.login;
    document.getElementById('login-streak').textContent =
      login.streak > 1 ? `🔥 ${login.streak}-day streak` : '';
    const $cal = document.getElementById('login-calendar');
    $cal.innerHTML = '';
    // Slot the next claim lands on (server-computed); when today is already
    // claimed, everything up to the last-claimed slot shows as done.
    const nextSlot = login.canClaim ? login.nextDay : (login.calendarDay % login.calendar.length) + 1;
    for (const day of login.calendar) {
      const cell = document.createElement('div');
      const claimed = login.canClaim ? day.day < nextSlot : day.day <= login.calendarDay;
      const isNext = login.canClaim && day.day === nextSlot;
      cell.className = 'cal-day' + (claimed ? ' cal-day--claimed' : '') + (isNext ? ' cal-day--next' : '');
      cell.innerHTML = `<span class="cal-num">Day ${day.day}</span><span class="cal-reward">${shopCoin()} ${day.coins}${day.xp ? `<br>+${day.xp}XP` : ''}</span>${claimed ? '<span class="cal-check">✓</span>' : ''}`;
      $cal.appendChild(cell);
    }
    $btnClaimDaily.disabled = !login.canClaim;
    $btnClaimDaily.textContent = login.canClaim ? "Claim Today's Reward" : '✓ Claimed — back tomorrow!';

    renderChallengeList(document.getElementById('daily-challenges'), p.daily);
    renderChallengeList(document.getElementById('weekly-challenges'), p.weekly);
  }

  // Rewards & store are account-only: guests get the sign-up pitch instead
  function openSignInGate(message) {
    setAuthMode('register');
    const pitch = document.getElementById('auth-pitch');
    pitch.textContent = message;
    pitch.classList.add('auth-pitch--gate');
    $authModal.style.display = 'flex';
    initGoogleSignIn();
  }
  function guestGatePitch(what) {
    const bonus = (_guest && _guest.welcomeBonus) || 300;
    const unclaimed = (_guest && _guest.coins) || 0;
    return `🔒 ${what} are for signed-in players. Create a free account to get +${bonus} coins instantly` +
      (unclaimed ? ` — plus the ${unclaimed} coins you've already won.` : '.');
  }

  function openRewards(section) {
    if (!isSignedIn()) return openSignInGate(guestGatePitch('Rewards'));
    $rewardsModal.style.display = 'flex';
    showRewardsSection(section || 'daily');
    renderRewardsModal();
    refreshProgress();
  }
  $progressChip.addEventListener('click', () => openRewards('daily'));

  document.getElementById('btn-close-rewards').addEventListener('click', () => {
    $rewardsModal.style.display = 'none';
  });

  async function claimDaily() {
    if (!_progress || !_progress.login.canClaim) return;
    $btnClaimDaily.disabled = true;
    try {
      const res = await fetch(`${PROGRESS_API}/claim-daily`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: '{}',
      });
      const data = await res.json();
      if (data.error) showToast(data.error, true);
      if (data.claimed) {
        Sound.play('achievement');
        showToast(`🎁 Day ${data.reward.day}: +${data.reward.coins} coins${data.reward.xp ? ` +${data.reward.xp} XP` : ''}!`);
      }
    } catch { showToast('Could not claim — try again', true); }
    refreshProgress();
  }
  $btnClaimDaily.addEventListener('click', claimDaily);

  // Initial load (a stored session refreshes once /me has restored it)
  if (!localStorage.getItem('uno_token')) refreshProgress();

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Shop: spend earned coins on cosmetics (registry-driven) ────────────────
  // ═══════════════════════════════════════════════════════════════════════════
  const $shopModal = document.getElementById('shop-modal');
  const $shopTabs = document.getElementById('shop-tabs');
  const $shopGrid = document.getElementById('shop-grid');
  const $shopCoins = document.getElementById('shop-coins');
  let _shopCat = 'cardTheme';

  function openShop(cat) {
    if (cat) _shopCat = cat;
    $shopModal.style.display = 'flex';
    showStoreSection('cosmetics');
    if (isSignedIn()) refreshProgress();
  }
  document.getElementById('btn-open-shop').addEventListener('click', () => openShop());

  document.getElementById('btn-close-shop').addEventListener('click', () => {
    $shopModal.style.display = 'none';
  });

  function shopSvg(body, size) {
    return `<svg class="shop-svg" viewBox="0 0 ${size || 64} ${size || 64}" aria-hidden="true">${body}</svg>`;
  }
  function ico(id) {
    return `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#${id}"/></svg>`;
  }
  function shopCoin() {
    return ico('ico-coin');
  }
  const SHOP_TAB_ICON = {
    cardTheme: shopSvg('<rect x="3" y="5" width="11" height="15" rx="2" fill="#ff3b5c" transform="rotate(-12 8 12)"/><rect x="10" y="4" width="11" height="15" rx="2" fill="#3d9dff" stroke="#0c1020" stroke-width="1"/>', 24),
    tableTheme: shopSvg('<ellipse cx="12" cy="13" rx="9" ry="6" fill="#145c38"/><ellipse cx="12" cy="13" rx="6" ry="3.4" fill="none" stroke="#7dffc4" stroke-width="1.4"/>', 24),
    cardBack: shopSvg('<rect x="6" y="3" width="12" height="18" rx="2" fill="#1a2238" stroke="#ffd23f" stroke-width="1.4"/><path d="M12 7.5l2.2 3.2L12 16.2 9.8 10.7z" fill="#ffd23f"/>', 24),
    avatar: shopSvg('<circle cx="12" cy="9" r="4" fill="#ffd23f"/><path d="M5 19c1.2-3.4 3.6-5 7-5s5.8 1.6 7 5" fill="#3d9dff"/>', 24),
    victory: shopSvg('<path d="M12 3l1.6 5.2H19l-4.3 3.2 1.6 5.1L12 13.6 7.7 16.5l1.6-5.1L5 8.2h5.4z" fill="#ffd23f"/>', 24),
  };
  const AVATAR_ART = {
    'avatar-dragon':  '<path d="M14 40c2-16 8-22 18-22s16 6 18 22c-6 4-12 6-18 6s-12-2-18-6z" fill="#ff4d6a"/><path d="M16 28l-8-10 10 6M48 28l8-10-10 6" fill="#ffd23f"/><circle cx="26" cy="36" r="2" fill="#1a0a10"/><circle cx="38" cy="36" r="2" fill="#1a0a10"/>',
    'avatar-ninja':   '<path d="M12 30h40v10H12z" fill="#1a1c24"/><circle cx="24" cy="34" r="3" fill="#7ce4ff"/><circle cx="40" cy="34" r="3" fill="#7ce4ff"/><path d="M22 22h20l-4 8H26z" fill="#2a2e3a"/>',
    'avatar-wizard':  '<path d="M32 8l14 28H18z" fill="#5b4dff"/><rect x="18" y="36" width="28" height="6" rx="2" fill="#ffd23f"/><circle cx="32" cy="22" r="3" fill="#fff"/>',
    'avatar-hero':    '<path d="M32 10l16 6v12c0 10-7 16-16 20-9-4-16-10-16-20V16z" fill="#3d9dff"/><path d="M32 18l4 8h8l-6 5 2 8-8-5-8 5 2-8-6-5h8z" fill="#ffd23f"/>',
    'avatar-alien':   '<ellipse cx="32" cy="34" rx="14" ry="16" fill="#3dff8a"/><circle cx="26" cy="32" r="4" fill="#06140c"/><circle cx="38" cy="32" r="4" fill="#06140c"/><path d="M24 14l-4-8M40 14l4-8" stroke="#3dff8a" stroke-width="3"/>',
    'avatar-shark':   '<path d="M8 36c10-2 18-10 28-10 8 0 14 4 20 8-8 2-16 8-24 8-10 0-18-2-24-6z" fill="#5ec8ff"/><path d="M28 26l6-12 2 12" fill="#8fd8ff"/><circle cx="40" cy="34" r="1.6" fill="#061018"/>',
    'avatar-pumpkin': '<ellipse cx="32" cy="36" rx="16" ry="14" fill="#ff7a1a"/><path d="M32 22v-8" stroke="#2e8a3a" stroke-width="3" stroke-linecap="round"/><path d="M24 34h6M34 34h6M26 40c4 3 8 3 12 0" stroke="#3a1404" stroke-width="2" stroke-linecap="round"/>',
    'avatar-rex':     '<path d="M14 40c2-14 10-20 20-18 6 1 12 6 16 4-2 8-4 12-10 16-8 4-18 2-26-2z" fill="#6adf4a"/><path d="M36 28l10-8v10" fill="#6adf4a"/><circle cx="28" cy="32" r="2" fill="#102008"/>',
    'avatar-robot':   '<rect x="16" y="18" width="32" height="26" rx="6" fill="#8aa0b8"/><rect x="22" y="24" width="8" height="6" rx="1" fill="#7ce4ff"/><rect x="34" y="24" width="8" height="6" rx="1" fill="#7ce4ff"/><path d="M32 12v6" stroke="#8aa0b8" stroke-width="3"/>',
    'avatar-cat':     '<circle cx="32" cy="36" r="14" fill="#f2b45a"/><path d="M18 30l4-14 8 8M46 30l-4-14-8 8" fill="#f2b45a"/><circle cx="26" cy="36" r="2" fill="#2a1608"/><circle cx="38" cy="36" r="2" fill="#2a1608"/>',
    'avatar-fox':     '<path d="M12 26l10 8 10-12 10 12 10-8-8 22H20z" fill="#ff7a3d"/><path d="M24 36h16l-8 8z" fill="#fff"/>',
    'avatar-panda':   '<circle cx="32" cy="34" r="14" fill="#f4f1ea"/><circle cx="20" cy="24" r="6" fill="#1c1c1c"/><circle cx="44" cy="24" r="6" fill="#1c1c1c"/><circle cx="26" cy="34" r="3" fill="#1c1c1c"/><circle cx="38" cy="34" r="3" fill="#1c1c1c"/>',
    'avatar-unicorn': '<path d="M18 42c2-12 8-18 14-18s12 6 14 18z" fill="#f4f1ff"/><path d="M30 24l2-14 6 12" fill="#ff7ad9"/><circle cx="26" cy="34" r="2" fill="#2a1840"/><circle cx="36" cy="34" r="2" fill="#2a1840"/>',
    'avatar-ghost':   '<path d="M16 36c0-12 7-20 16-20s16 8 16 20v12l-6-4-6 4-6-4-6 4-8-4z" fill="#e8f4ff"/><circle cx="26" cy="32" r="2.4" fill="#243044"/><circle cx="38" cy="32" r="2.4" fill="#243044"/>',
    'avatar-frog':    '<ellipse cx="32" cy="38" rx="16" ry="12" fill="#3dce4a"/><circle cx="22" cy="26" r="7" fill="#3dce4a"/><circle cx="42" cy="26" r="7" fill="#3dce4a"/><circle cx="22" cy="26" r="3" fill="#102408"/><circle cx="42" cy="26" r="3" fill="#102408"/>',
    'avatar-crown':   '<path d="M12 40h40l-4-18-10 8-6-12-6 12-10-8z" fill="#ffd23f"/><rect x="14" y="42" width="36" height="6" rx="2" fill="#e0a820"/>',
    'avatar-tiger':   '<circle cx="32" cy="34" r="14" fill="#f2a03a"/><path d="M20 28l6 2M38 28l6 2M24 22l4 4M36 22l-4 4" stroke="#3a220c" stroke-width="2"/><circle cx="26" cy="34" r="2" fill="#1a1008"/><circle cx="38" cy="34" r="2" fill="#1a1008"/>',
    'avatar-penguin': '<ellipse cx="32" cy="36" rx="14" ry="16" fill="#1c2430"/><ellipse cx="32" cy="40" rx="8" ry="10" fill="#f4f7fb"/><circle cx="26" cy="30" r="2" fill="#f4f7fb"/><circle cx="38" cy="30" r="2" fill="#f4f7fb"/>',
    'avatar-lion':    '<circle cx="32" cy="34" r="16" fill="#e8a020"/><circle cx="32" cy="36" r="9" fill="#f2c56a"/><circle cx="28" cy="34" r="1.6" fill="#3a2208"/><circle cx="36" cy="34" r="1.6" fill="#3a2208"/>',
    'avatar-owl':     '<ellipse cx="32" cy="36" rx="14" ry="16" fill="#6b5344"/><circle cx="26" cy="32" r="5" fill="#f4e2b0"/><circle cx="38" cy="32" r="5" fill="#f4e2b0"/><circle cx="26" cy="32" r="2" fill="#1a1008"/><circle cx="38" cy="32" r="2" fill="#1a1008"/>',
    'avatar-phoenix': '<path d="M32 46c-10-8-16-16-14-26 6 4 10 4 14 0 4 4 8 4 14 0 2 10-4 18-14 26z" fill="#ff5a2a"/><path d="M32 42c-4-6-6-10-4-16 3 3 5 3 8 0 2 6 0 10-4 16z" fill="#ffd23f"/>',
    'avatar-astro':   '<circle cx="32" cy="30" r="12" fill="#d8e2ee" stroke="#8aa0b8" stroke-width="3"/><rect x="18" y="40" width="28" height="10" rx="4" fill="#e8eef6"/><circle cx="32" cy="30" r="5" fill="#16324a"/>',
    'avatar-demon':   '<circle cx="32" cy="36" r="12" fill="#c43b55"/><path d="M18 28l-6-10 10 6M46 28l6-10-10 6" fill="#ffd23f"/><circle cx="27" cy="36" r="2" fill="#1a080c"/><circle cx="37" cy="36" r="2" fill="#1a080c"/>',
    'avatar-gem':     '<path d="M32 10l14 12-14 32L18 22z" fill="#7ad0ff"/><path d="M18 22h28L32 10z" fill="#d8f4ff"/><path d="M32 54L18 22h28z" fill="#3aa0e0" opacity="0.45"/>',
  };
  const VICTORY_ART = {
    confetti: '<rect x="14" y="16" width="6" height="10" rx="1" fill="#ff3b5c" transform="rotate(-20 17 21)"/><rect x="28" y="12" width="6" height="10" rx="1" fill="#ffd23f" transform="rotate(16 31 17)"/><rect x="40" y="22" width="6" height="10" rx="1" fill="#3d9dff" transform="rotate(8 43 27)"/><rect x="22" y="34" width="6" height="10" rx="1" fill="#2ee88a" transform="rotate(-8 25 39)"/><rect x="36" y="36" width="6" height="10" rx="1" fill="#b06bff" transform="rotate(24 39 41)"/>',
    fireworks: '<circle cx="32" cy="32" r="3" fill="#fff"/><path d="M32 8v10M32 46v10M8 32h10M46 32h10M14 14l7 7M43 43l7 7M50 14l-7 7M14 50l7-7" stroke="#ff5c8a" stroke-width="3" stroke-linecap="round"/>',
    goldburst: '<circle cx="24" cy="36" r="10" fill="#e0a820"/><circle cx="40" cy="34" r="10" fill="#ffd23f"/><circle cx="32" cy="24" r="10" fill="#ffe38a" stroke="#a67c00" stroke-width="1.5"/>',
    cardstorm: '<rect x="12" y="16" width="16" height="24" rx="2" fill="#ff3b5c" transform="rotate(-18 20 28)"/><rect x="24" y="14" width="16" height="24" rx="2" fill="#ffd23f"/><rect x="34" y="16" width="16" height="24" rx="2" fill="#3d9dff" transform="rotate(16 42 28)"/>',
    royale: '<path d="M10 42h44l-6-20-10 10-6-16-6 16-10-10z" fill="#ffd23f"/><rect x="12" y="44" width="40" height="6" rx="2" fill="#e0a820"/><circle cx="16" cy="20" r="2" fill="#fff"/><circle cx="32" cy="12" r="2" fill="#fff"/><circle cx="48" cy="20" r="2" fill="#fff"/>',
    aurora: '<path d="M8 40c8-16 14-16 22 0s14 16 26 0" stroke="#5fffd0" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M8 48c8-14 14-14 22 0s14 14 26 0" stroke="#8f7bff" stroke-width="4" fill="none" stroke-linecap="round"/>',
    meteor: '<path d="M10 46L40 16" stroke="#ffd23f" stroke-width="6" stroke-linecap="round"/><path d="M16 50L44 20" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity="0.8"/><path d="M44 10l2 8 8 2-8 2-2 8-2-8-8-2 8-2z" fill="#fff"/>',
    supernova: '<circle cx="32" cy="32" r="8" fill="#fff"/><path d="M32 6l3 14-3 4-3-4zM32 58l3-14-3-4-3 4zM6 32l14 3 4-3-4-3zM58 32l-14 3-4-3 4-3z" fill="#ff4fa0"/><circle cx="32" cy="32" r="4" fill="#ffe38a"/>',
  };

  function shopPreview(item) {
    if (item.cat === 'cardTheme') {
      const marks = ['7', '+2', '↺', '4'];
      const cards = ['red', 'yellow', 'green', 'blue'].map((c, i) => {
        const p = item.palette[c];
        return `<span class="shop-mini" style="background:${p.fill};color:${p.text}">${marks[i]}</span>`;
      }).join('');
      return `<div class="shop-fan">${cards}</div>`;
    }
    if (item.cat === 'tableTheme') {
      return `<div class="shop-felt" style="background:radial-gradient(circle at 50% 42%, ${item.table.base[0]}, ${item.table.base[2]})"><span class="shop-felt-ring" style="border-color:rgba(${item.table.ringRgb},0.9);box-shadow:0 0 14px rgba(${item.table.spotRgb},0.55), inset 0 0 12px rgba(${item.table.spotRgb},0.35)"></span></div>`;
    }
    if (item.cat === 'cardBack') {
      return `<div class="shop-back" style="background:linear-gradient(165deg,${item.back.top},${item.back.bottom})">${shopSvg('<rect x="18" y="10" width="28" height="44" rx="4" fill="none" stroke="rgba(255,255,255,0.55)" stroke-width="2"/><path d="M32 18l8 10-8 22-8-22z" fill="rgba(255,255,255,0.85)"/>')}</div>`;
    }
    if (item.cat === 'victory') {
      return `<div class="shop-art">${shopSvg(VICTORY_ART[item.fx] || VICTORY_ART.confetti)}</div>`;
    }
    return `<div class="shop-art">${shopSvg(AVATAR_ART[item.id] || AVATAR_ART['avatar-hero'])}</div>`;
  }

  function renderShopModal() {
    const inv = (_progress && _progress.inventory) || [];
    const eq = (_progress && _progress.equipped) || {};
    const coins = (_progress && _progress.coins) || 0;
    $shopCoins.textContent = coins;

    // — Category tabs —
    $shopTabs.innerHTML = '';
    for (const [cat, def] of Object.entries(Cosmetics.CATEGORIES)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'shop-tab' + (cat === _shopCat ? ' shop-tab--active' : '');
      b.innerHTML = `${SHOP_TAB_ICON[cat] || ''} ${def.label}`;
      b.addEventListener('click', () => { _shopCat = cat; renderShopModal(); });
      $shopTabs.appendChild(b);
    }

    // — Item cards (today's deal first) —
    $shopGrid.innerHTML = '';
    const items = Cosmetics.itemsByCategory(_shopCat)
      .sort((a, b) => (isDeal(b) ? 1 : 0) - (isDeal(a) ? 1 : 0));
    for (const item of items) {
      const owned = Cosmetics.owns(inv, item.id);
      const equipped = eq[_shopCat] === item.id || (!eq[_shopCat] && item.default);
      const rar = Cosmetics.RARITIES[item.rarity] || Cosmetics.RARITIES.starter;
      const deal = isDeal(item) && !owned;
      const price = itemPrice(item);

      const card = document.createElement('div');
      card.className = 'shop-item shop-item--' + (item.rarity || 'common')
        + (equipped ? ' shop-item--equipped' : '')
        + (deal ? ' shop-item--deal' : '');
      card.innerHTML = `
        <div class="shop-stage shop-stage--${item.rarity || 'common'}">
          ${deal ? `<span class="shop-deal-badge">-${_progress.deal.discountPct}%</span>` : ''}
          <span class="shop-rarity" style="color:${rar.color}">${rar.label}</span>
          ${shopPreview(item)}
        </div>
        <div class="shop-meta">
          <span class="shop-item-name">${escapeHtml(item.name)}</span>
          ${item.levelUnlock && !owned ? `<span class="shop-item-unlock">Free at level ${item.levelUnlock}</span>` : ''}
        </div>`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn shop-item-btn';
      if (equipped) {
        btn.innerHTML = shopSvg('<path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>', 24) + ' Equipped';
        btn.classList.add('shop-item-btn--equipped');
        btn.disabled = !!item.default;
        // Tapping an equipped (non-default) item takes it off → back to default
        if (!item.default) btn.addEventListener('click', () => equipCosmetic(_shopCat, null));
      } else if (owned) {
        btn.textContent = 'Equip';
        btn.classList.add('shop-item-btn--equip');
        btn.addEventListener('click', () => equipCosmetic(_shopCat, item.id));
      } else {
        btn.innerHTML = deal ? `<s>${item.price}</s>${shopCoin()} ${price}` : `${shopCoin()} ${price}`;
        btn.classList.add('shop-item-btn--buy');
        if (coins < price) btn.classList.add('shop-item-btn--poor');
        btn.addEventListener('click', () => buyCosmetic(item));
      }
      card.appendChild(btn);
      $shopGrid.appendChild(card);
    }
  }

  function isDeal(item) {
    return !!(_progress && _progress.deal && _progress.deal.itemId === item.id);
  }
  function itemPrice(item) {
    return isDeal(item) ? _progress.deal.price : item.price;
  }

  async function buyCosmetic(item) {
    if (!isSignedIn()) return openSignInGate(guestGatePitch('The store and cosmetics'));
    const price = itemPrice(item);
    if (_progress && _progress.coins < price) {
      showToast(`You need ${price - _progress.coins} more coins — claim your daily reward or spin the wheel!`, true);
      return openRewards('earn');
    }
    try {
      const res = await fetch(`${PROGRESS_API}/shop/buy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ itemId: item.id }),
      });
      const data = await res.json();
      if (data.error) return showToast(data.error, true);
      if (_progress) {
        _progress.coins = data.coins;
        _progress.inventory = data.inventory;
      }
      Sound.play('achievement');
      showToast(`🎉 ${item.name} is yours!`);
      renderProgressChip();
      renderLobbyRail();
      await equipCosmetic(item.cat, item.id); // wear it right away
    } catch { showToast('Purchase failed — try again', true); }
  }

  async function equipCosmetic(category, itemId) {
    try {
      const res = await fetch(`${PROGRESS_API}/shop/equip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ category, itemId }),
      });
      const data = await res.json();
      if (data.error) return showToast(data.error, true);
      if (_progress) _progress.equipped = data.equipped;
      applyEquippedCosmetics(data.equipped);
      renderShopModal();
    } catch { showToast('Could not equip — try again', true); }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Economy v2: Store sections, real-money checkout, Earn hub, Wheel,
  //    Referral, Gift, Wallet, and rewarded ads. Everything is server-
  //    authoritative — the client only displays and requests.
  // ═══════════════════════════════════════════════════════════════════════════
  function authHeaders() {
    const t = localStorage.getItem('uno_token');
    return t ? { Authorization: 'Bearer ' + t } : {};
  }
  function isSignedIn() { return !!(authUser && localStorage.getItem('uno_token')); }
  function fmtMoney(paise, currency) {
    const sym = currency === 'INR' ? '₹' : '$';
    return sym + (paise / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  // Client bootstrap: which ad/payment integrations are live on this server.
  let _econMeta = { ads: { enabled: false }, payments: { enabled: false } };
  // Coin-pack and VIP tabs only exist when real-money checkout is configured
  function syncStoreTabs() {
    const on = !!(_econMeta.payments && _econMeta.payments.enabled);
    $shopModal.querySelectorAll('[data-store="coins"], [data-store="vip"]').forEach(b => { b.hidden = !on; });
  }
  syncStoreTabs();
  (async () => {
    try {
      const r = await fetch(`${PROGRESS_API}/meta`);
      if (r.ok) _econMeta = await r.json();
    } catch { /* keep safe defaults */ }
    syncStoreTabs();
  })();

  // ── Store section switching ──
  let _storeSection = 'cosmetics';
  function showStoreSection(name) {
    _storeSection = name;
    $shopModal.querySelectorAll('.store-nav-btn').forEach(b =>
      b.classList.toggle('store-nav-btn--active', b.dataset.store === name));
    ['cosmetics', 'coins', 'vip', 'season'].forEach(s => {
      const el = document.getElementById('store-' + s);
      if (el) el.hidden = s !== name;
    });
    if (name === 'cosmetics') renderShopModal();
    else if (name === 'coins') renderCoinPacks();
    else if (name === 'vip') renderVip();
    else if (name === 'season') renderSeason();
  }
  $shopModal.querySelector('.store-nav').addEventListener('click', (e) => {
    const b = e.target.closest('.store-nav-btn');
    if (b) showStoreSection(b.dataset.store);
  });

  function renderCoinPacks() {
    const grid = document.getElementById('coin-pack-grid');
    const packs = (_progress && _progress.coinPacks) || (_econMeta.payments && _econMeta.payments.coinPacks) || [];
    const cur = (_progress && _progress.currency) || 'INR';
    grid.innerHTML = '';
    if (!_econMeta.payments.enabled) {
      grid.innerHTML = '<p class="wallet-empty">Real-money top-ups aren’t enabled on this server yet — earn coins free in the Rewards panel.</p>';
      return;
    }
    for (const p of packs) {
      const total = p.coins + (p.bonus || 0);
      const card = document.createElement('div');
      card.className = 'coinpack';
      card.innerHTML = `
        ${p.badge ? `<span class="coinpack-badge">${p.badge}</span>` : ''}
        <span class="coinpack-emoji">${shopCoin()}</span>
        <span class="coinpack-coins">${total.toLocaleString()}<small>${p.bonus ? `+${p.bonus} bonus` : '&nbsp;'}</small></span>
        <span class="coinpack-name">${p.name}</span>`;
      const btn = document.createElement('button');
      btn.className = 'btn btn-primary coinpack-btn';
      btn.textContent = fmtMoney(p.amount, cur);
      btn.addEventListener('click', () => buyWithMoney(p.id));
      card.appendChild(btn);
      grid.appendChild(card);
    }
  }

  function renderVip() {
    const status = document.getElementById('vip-status');
    const grid = document.getElementById('vip-grid');
    const vip = (_progress && _progress.vip) || { active: false };
    const packs = (_progress && _progress.vipPacks) || (_econMeta.payments && _econMeta.payments.vipPacks) || [];
    const cur = (_progress && _progress.currency) || 'INR';
    if (vip.active) {
      status.className = 'vip-status vip-status--active';
      const days = Math.max(0, Math.ceil((vip.expiresAt - Date.now()) / 86400000));
      status.innerHTML = `${ico('ico-crown')} VIP active — ${days} day${days === 1 ? '' : 's'} left · 2× coins · ad-free`;
    } else {
      status.className = 'vip-status';
      status.innerHTML = `${ico('ico-crown')} Go VIP — remove ads, earn 2× coins, unlock VIP season tiers.`;
    }
    grid.innerHTML = '';
    if (!_econMeta.payments.enabled) {
      grid.innerHTML = '<p class="wallet-empty" style="grid-column:1/-1">VIP isn’t enabled on this server yet.</p>';
      return;
    }
    for (const v of packs) {
      const card = document.createElement('div');
      card.className = 'vip-card';
      card.innerHTML = `
        ${v.badge ? `<span class="coinpack-badge">${v.badge}</span>` : ''}
        <div class="vip-card-name">${v.name}</div>
        <div class="vip-card-price">${fmtMoney(v.amount, cur)}</div>`;
      const btn = document.createElement('button');
      btn.className = 'btn btn-primary';
      btn.style.width = '100%';
      btn.textContent = 'Get';
      btn.addEventListener('click', () => buyWithMoney(v.id));
      card.appendChild(btn);
      grid.appendChild(card);
    }
  }

  function renderSeason() {
    const head = document.getElementById('season-head');
    const track = document.getElementById('season-track');
    const s = _progress && _progress.season;
    if (!s) { head.innerHTML = ''; track.innerHTML = ''; return; }
    const maxXp = s.tiers[s.tiers.length - 1].xp || 1;
    const pct = Math.min(100, Math.round((s.xp / maxXp) * 100));
    const ends = s.endsAt ? new Date(s.endsAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
    head.innerHTML = `
      <div class="season-head-title">${ico('ico-trophy')} ${esc(s.name)}</div>
      <div class="season-head-meta"><span>Tier ${s.currentTier} / ${s.tiers.length}</span><span>${s.xp} season XP</span></div>
      <div class="season-bar"><div class="season-bar-fill" style="width:${pct}%"></div></div>
      ${ends ? `<div class="season-head-meta" style="margin-top:8px"><span>${s.vip ? '👑 VIP active' : 'Play games to earn season XP'}</span><span>Ends ${ends}</span></div>` : ''}`;
    track.innerHTML = '';
    for (const t of s.tiers) {
      const row = document.createElement('div');
      row.className = 'season-tier' + (t.claimed ? ' season-tier--claimed' : (t.unlocked ? '' : ' season-tier--locked'));
      row.innerHTML = `
        <div class="season-tier-num">${t.tier}</div>
        <div class="season-tier-body">
          <div class="season-tier-reward">${shopCoin()} ${t.coins}${t.cosmetic ? ' + cosmetic' : ''}</div>
          <div class="season-tier-xp">${t.xp} XP${t.vipOnly ? ' · <span class="season-tier-vip">VIP only</span>' : ''}</div>
        </div>`;
      const btn = document.createElement('button');
      btn.className = 'btn';
      if (t.claimed) { btn.textContent = '✓'; btn.disabled = true; btn.classList.add('btn-outline'); }
      else if (t.claimable) { btn.textContent = 'Claim'; btn.classList.add('btn-primary'); btn.addEventListener('click', () => claimSeasonTier(t.tier)); }
      else { btn.innerHTML = (t.vipOnly && !s.vip) ? ico('ico-crown') : ico('ico-lock'); btn.disabled = true; btn.classList.add('btn-outline'); }
      row.appendChild(btn);
      track.appendChild(row);
    }
  }

  async function claimSeasonTier(tier) {
    try {
      const res = await fetch(`${PROGRESS_API}/season/claim`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ tier }),
      });
      const data = await res.json();
      if (data.error) return showToast(data.error, true);
      Sound.play('achievement');
      showToast(`🏆 Tier ${tier}: +${data.coins} coins${data.cosmetic ? ' + a cosmetic!' : '!'}`);
      await refreshProgress();
      renderSeason();
    } catch { showToast('Could not claim — try again', true); }
  }

  // ── Real-money checkout (Razorpay) ──
  let _rzpLoading = null;
  function loadRazorpay() {
    if (window.Razorpay) return Promise.resolve(true);
    if (_rzpLoading) return _rzpLoading;
    _rzpLoading = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
    return _rzpLoading;
  }

  async function buyWithMoney(sku) {
    if (!_econMeta.payments.enabled) return showToast('Payments are not enabled on this server yet', true);
    if (!isSignedIn()) {
      showToast('Please sign in to purchase — it keeps your coins safe', true);
      const a = document.getElementById('btn-open-auth'); if (a) a.click();
      return;
    }
    const ok = await loadRazorpay();
    if (!ok) return showToast('Could not load the payment window — check your connection', true);
    let order;
    try {
      const res = await fetch('/api/payments/create-order', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ sku }),
      });
      order = await res.json();
      if (!res.ok || order.error) return showToast(order.error || 'Could not start checkout', true);
    } catch { return showToast('Could not start checkout — try again', true); }

    const rzp = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: 'Playunofree',
      description: 'UNO Store',
      theme: { color: '#ff3b5c' },
      prefill: authUser ? { name: authUser.username, email: authUser.email } : {},
      handler: async (resp) => {
        try {
          const vr = await fetch('/api/payments/verify', {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify(resp),
          });
          const vd = await vr.json();
          if (vd.error) return showToast(vd.error, true);
          Sound.play('achievement');
          showToast(vd.kind === 'vip' ? '👑 VIP activated — ad-free & 2× coins!' : `🎉 ${vd.coins} coins added!`);
          await refreshProgress();
          showStoreSection(_storeSection);
        } catch { showToast('Payment received — refresh to see your coins', true); }
      },
    });
    rzp.open();
  }

  // ── Rewards modal: Daily / Earn / Wallet nav ──
  let _rewardsSection = 'daily';
  function showRewardsSection(name) {
    _rewardsSection = name;
    $rewardsModal.querySelectorAll('.rewards-nav-btn').forEach(b =>
      b.classList.toggle('rewards-nav-btn--active', b.dataset.rewards === name));
    ['daily', 'earn', 'wallet'].forEach(s => {
      const el = document.getElementById('rewards-' + s);
      if (el) el.hidden = s !== name;
    });
    if (name === 'earn') renderEarnHub();
    if (name === 'wallet') renderWallet();
  }
  $rewardsModal.querySelector('.store-nav').addEventListener('click', (e) => {
    const b = e.target.closest('.rewards-nav-btn');
    if (b) showRewardsSection(b.dataset.rewards);
  });

  function renderEarnHub() {
    const p = _progress; if (!p) return;
    const ad = p.adReward || {};
    const adSub = document.getElementById('ad-reward-sub');
    const btnAd = document.getElementById('btn-watch-ad');
    if (adSub) adSub.textContent = `+${ad.coins || 0} coins · ${ad.remaining != null ? ad.remaining : ad.cap || 0} left today`;
    if (btnAd) btnAd.disabled = (ad.remaining === 0);
    const spinSub = document.getElementById('spin-sub');
    if (spinSub && p.spin) spinSub.textContent = p.spin.freeAvailable ? '1 free spin ready!' : `${p.spin.adSpinsLeft} ad-spin${p.spin.adSpinsLeft === 1 ? '' : 's'} left`;
    const refSub = document.getElementById('refer-sub');
    if (refSub && p.referral) refSub.textContent = `Invite friends — ${p.referral.referredCount} joined so far`;
  }

  const REASON_META = {
    game: { icon: 'ico-cards', label: 'Game reward' },
    daily_login: { icon: 'ico-calendar', label: 'Daily login' },
    ad: { icon: 'ico-ad', label: 'Watched an ad' },
    spin: { icon: 'ico-wheel', label: 'Wheel spin' },
    gift_in: { icon: 'ico-gift', label: 'Gift received' },
    gift_out: { icon: 'ico-gift', label: 'Gift sent' },
    referral: { icon: 'ico-friends', label: 'Referral bonus' },
    shop_buy: { icon: 'ico-bag', label: 'Cosmetic purchase' },
    purchase: { icon: 'ico-coin', label: 'Coin pack' },
    level_unlock: { icon: 'ico-spark', label: 'Level up' },
    welcome: { icon: 'ico-gift', label: 'Welcome bonus' },
    season: { icon: 'ico-trophy', label: 'Season tier' },
    weekly_podium: { icon: 'ico-trophy', label: 'Weekly top 3' },
    admin: { icon: 'ico-scroll', label: 'Adjustment' },
  };
  function timeAgo(ts) {
    const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return s + 's ago';
    const m = Math.floor(s / 60); if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60); if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }
  async function renderWallet() {
    const list = document.getElementById('wallet-list');
    list.innerHTML = '<p class="wallet-empty">Loading…</p>';
    let entries = (_progress && _progress.wallet && _progress.wallet.recent) || [];
    try {
      const r = await fetch(`${PROGRESS_API}/wallet?limit=50`, { headers: authHeaders() });
      if (r.ok) { const d = await r.json(); entries = d.entries || entries; }
    } catch { /* fall back to local recent */ }
    if (!entries.length) { list.innerHTML = '<p class="wallet-empty">No transactions yet — play a game to earn coins!</p>'; return; }
    list.innerHTML = '';
    for (const e of entries) {
      const meta = REASON_META[e.r] || { icon: 'ico-coin', label: e.r };
      const row = document.createElement('div');
      row.className = 'wallet-row';
      row.innerHTML = `
        <span class="wallet-row-icon">${ico(meta.icon)}</span>
        <span class="wallet-row-label">${meta.label}<br><span class="wallet-row-when">${e.t ? timeAgo(e.t) : ''}</span></span>
        <span class="wallet-row-delta wallet-row-delta--${e.d >= 0 ? 'pos' : 'neg'}">${e.d >= 0 ? '+' : ''}${e.d}</span>`;
      list.appendChild(row);
    }
  }

  // ── Rewarded ads (Google Ad Manager rewarded; dev placeholder fallback) ──
  const $adOverlay = document.getElementById('ad-overlay');
  let _gptLoading = null;
  let _adActive = false;
  function loadGpt() {
    if (window.googletag && window.googletag.apiReady) return Promise.resolve(true);
    if (_gptLoading) return _gptLoading;
    _gptLoading = new Promise((resolve) => {
      window.googletag = window.googletag || { cmd: [] };
      const s = document.createElement('script');
      s.src = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js';
      s.async = true;
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
    return _gptLoading;
  }
  function showAdOverlay(title, placeholder) {
    document.getElementById('ad-overlay-title').textContent = title;
    document.getElementById('ad-placeholder').hidden = !placeholder;
    document.getElementById('ad-overlay-spinner').hidden = placeholder;
    $adOverlay.style.display = 'flex';
  }
  function hideAdOverlay() { _adActive = false; $adOverlay.style.display = 'none'; }
  function devPlaceholderAd(resolve) {
    showAdOverlay('Sample Ad', true);
    let n = 5;
    const numEl = document.getElementById('ad-countdown-num');
    numEl.textContent = n;
    _adActive = true;
    const tick = setInterval(() => {
      n--;
      if (numEl) numEl.textContent = Math.max(0, n);
      if (n <= 0) { clearInterval(tick); if (_adActive) { hideAdOverlay(); resolve(true); } }
    }, 1000);
    document.getElementById('btn-ad-cancel').onclick = () => { clearInterval(tick); hideAdOverlay(); resolve(false); };
  }
  // Resolves true if the user earned the reward.
  function showRewardedAd() {
    return new Promise(async (resolve) => {
      const ads = _econMeta.ads || {};
      if (!ads.enabled || !ads.network || !ads.rewardedUnit) return devPlaceholderAd(resolve);
      const ok = await loadGpt();
      if (!ok || !window.googletag) return devPlaceholderAd(resolve);
      showAdOverlay('Loading ad…', false);
      try {
        const googletag = window.googletag;
        googletag.cmd.push(() => {
          let granted = false;
          const slot = googletag.defineOutOfPageSlot(`/${ads.network}/${ads.rewardedUnit}`, googletag.enums.OutOfPageFormat.REWARDED);
          if (!slot) { hideAdOverlay(); return devPlaceholderAd(resolve); }
          slot.addService(googletag.pubads());
          googletag.pubads().addEventListener('rewardedSlotGranted', () => { granted = true; });
          googletag.pubads().addEventListener('rewardedSlotReady', (e) => { e.makeRewardedVisible(); });
          googletag.pubads().addEventListener('rewardedSlotClosed', () => { googletag.destroySlots([slot]); hideAdOverlay(); resolve(granted); });
          googletag.enableServices();
          googletag.display(slot);
        });
      } catch { hideAdOverlay(); devPlaceholderAd(resolve); }
    });
  }
  async function getAdNonce() {
    try {
      const r = await fetch(`${PROGRESS_API}/ad/start`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: '{}',
      });
      return (await r.json()).nonce;
    } catch { return null; }
  }
  async function watchAd() {
    // Check the cap/cooldown BEFORE playing — never make someone sit through an
    // ad the server will refuse to pay for.
    const ad = (_progress && _progress.adReward) || {};
    if (ad.remaining === 0) return showToast('Daily ad-reward limit reached — come back tomorrow', true);
    const waitS = Math.ceil(((ad.nextAt || 0) - Date.now()) / 1000);
    if (waitS > 0) return showToast(`Next ad reward in ${waitS}s`, true);
    const nonce = await getAdNonce();
    if (!nonce) return showToast('Could not load an ad — try again', true);
    const watched = await showRewardedAd();
    if (!watched) return;
    try {
      const r = await fetch(`${PROGRESS_API}/ad/claim`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ nonce }),
      });
      const d = await r.json();
      if (d.error) return showToast(d.error, true);
      Sound.play('achievement');
      showToast(`📺 +${d.coins} coins!`);
      await refreshProgress();
      renderEarnHub();
    } catch { showToast('Reward failed — try again', true); }
  }

  // ── Spin the wheel ──
  const $wheelModal = document.getElementById('wheel-modal');
  const $wheel = document.getElementById('wheel');
  const $wheelStatus = document.getElementById('wheel-status');
  let _wheelSpinning = false;
  let _wheelRotation = 0;
  const WHEEL_COLORS = ['#ff3b5c', '#ffd23f', '#2ee88a', '#3d9dff', '#bb86fc', '#ff8c42', '#2ee8c0', '#f15bb5'];
  function buildWheel(segments) {
    const n = segments.length, seg = 360 / n;
    const stops = segments.map((s, i) => `${WHEEL_COLORS[i % WHEEL_COLORS.length]} ${i * seg}deg ${(i + 1) * seg}deg`).join(', ');
    $wheel.style.background = `conic-gradient(${stops})`;
    $wheel.querySelectorAll('.wheel-seg-label').forEach(e => e.remove());
    segments.forEach((s, i) => {
      const label = document.createElement('div');
      label.className = 'wheel-seg-label';
      label.style.transform = `rotate(${i * seg + seg / 2}deg)`;
      label.textContent = s.label.replace(/ ?Coins/i, '').replace('JACKPOT ', '💰');
      $wheel.appendChild(label);
    });
  }
  function updateWheelButtons() {
    const s = _progress && _progress.spin; if (!s) return;
    const free = document.getElementById('btn-spin-free');
    const ad = document.getElementById('btn-spin-ad');
    free.disabled = !s.freeAvailable || _wheelSpinning;
    free.textContent = s.freeAvailable ? 'Free Spin' : 'Free spin used';
    ad.hidden = s.adSpinsLeft <= 0;
    ad.disabled = _wheelSpinning;
    ad.textContent = `📺 Watch an ad for a spin (${s.adSpinsLeft} left)`;
  }
  function openWheel() {
    if (!_progress || !_progress.spin) return;
    buildWheel(_progress.spin.segments);
    updateWheelButtons();
    $wheelStatus.className = 'wheel-status';
    $wheelStatus.textContent = _progress.spin.freeAvailable ? '1 free spin — good luck!' : 'Free spin used. Watch an ad for more!';
    $wheelModal.style.display = 'flex';
  }
  async function doSpin(viaAd) {
    if (_wheelSpinning) return;
    let nonce = null;
    if (viaAd) {
      nonce = await getAdNonce();
      if (!nonce) return showToast('Could not load an ad — try again', true);
      const watched = await showRewardedAd();
      if (!watched) return;
    }
    _wheelSpinning = true; updateWheelButtons();
    try {
      const r = await fetch(`${PROGRESS_API}/spin`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ viaAd, nonce }),
      });
      const d = await r.json();
      if (d.error) { _wheelSpinning = false; updateWheelButtons(); return showToast(d.error, true); }
      const segs = _progress.spin.segments, n = segs.length, seg = 360 / n;
      const idx = d.prize.index >= 0 ? d.prize.index : 0;
      const resting = 360 - (idx * seg + seg / 2); // segment center under the top pointer
      _wheelRotation = _wheelRotation - (_wheelRotation % 360) + 360 * 6 + resting;
      $wheel.style.transform = `rotate(${_wheelRotation}deg)`;
      setTimeout(async () => {
        _wheelSpinning = false;
        Sound.play('achievement');
        $wheelStatus.className = 'wheel-status wheel-status--win';
        $wheelStatus.textContent = d.prize.item ? `🎉 Won a cosmetic: ${d.prize.label}!` : `🎉 Won ${d.prize.coins} coins!`;
        showToast(d.prize.item ? '🎡 Won a cosmetic!' : `🎡 +${d.prize.coins} coins!`);
        await refreshProgress();
        updateWheelButtons();
      }, 4300);
    } catch { _wheelSpinning = false; updateWheelButtons(); showToast('Spin failed — try again', true); }
  }
  document.getElementById('btn-open-wheel').addEventListener('click', openWheel);
  document.getElementById('btn-spin-free').addEventListener('click', () => doSpin(false));
  document.getElementById('btn-spin-ad').addEventListener('click', () => doSpin(true));
  document.getElementById('btn-close-wheel').addEventListener('click', () => { if (!_wheelSpinning) $wheelModal.style.display = 'none'; });
  document.getElementById('btn-watch-ad').addEventListener('click', watchAd);

  // ── Refer & earn ──
  const $referModal = document.getElementById('refer-modal');
  function referLink(code) { return `${location.origin}/play?ref=${encodeURIComponent(code)}`; }
  function openRefer() {
    const ref = _progress && _progress.referral;
    if (!ref) return;
    document.getElementById('refer-code').textContent = ref.code || '—';
    document.getElementById('refer-lead').textContent =
      `Share your code. Your friend gets ${ref.refereeBonus} coins to start, and you get ${ref.referrerBonus} coins once they finish ${ref.unlockGames} games.`;
    document.getElementById('refer-stats').innerHTML = `
      <div class="refer-stat"><div class="refer-stat-num">${ref.referredCount}</div><div class="refer-stat-label">Invited</div></div>
      <div class="refer-stat"><div class="refer-stat-num">${ref.rewardedCount}</div><div class="refer-stat-label">Rewarded</div></div>
      <div class="refer-stat"><div class="refer-stat-num">${shopCoin()} ${ref.rewardedCount * ref.referrerBonus}</div><div class="refer-stat-label">Earned</div></div>`;
    const redeem = document.querySelector('.refer-redeem');
    if (redeem) redeem.style.display = ref.referredBy ? 'none' : '';
    $referModal.style.display = 'flex';
  }
  document.getElementById('btn-open-refer').addEventListener('click', openRefer);
  document.getElementById('btn-copy-refer').addEventListener('click', async () => {
    const ref = _progress && _progress.referral; if (!ref || !ref.code) return;
    try { await navigator.clipboard.writeText(referLink(ref.code)); showToast('🔗 Invite link copied!'); }
    catch { showToast(referLink(ref.code)); }
  });
  document.getElementById('btn-share-refer').addEventListener('click', () => {
    const ref = _progress && _progress.referral; if (!ref || !ref.code) return;
    const text = `🃏 Play UNO with me! Use code ${ref.code} and we both get free coins: ${referLink(ref.code)}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  });
  async function applyReferral(code, silent) {
    try {
      const r = await fetch(`${PROGRESS_API}/referral/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ code }),
      });
      const d = await r.json();
      if (d.success) {
        Sound.play('achievement');
        showToast(`🤝 Referral applied — +${d.bonus} coins!`);
        await refreshProgress();
        if ($referModal.style.display === 'flex') openRefer();
      } else if (!silent && d.error) {
        showToast(d.error, true);
      }
    } catch { if (!silent) showToast('Could not apply code — try again', true); }
  }
  document.getElementById('btn-apply-refer').addEventListener('click', () => {
    const code = (document.getElementById('refer-input').value || '').trim().toUpperCase();
    if (code) applyReferral(code, false);
  });
  document.getElementById('btn-close-refer').addEventListener('click', () => { $referModal.style.display = 'none'; });
  // A ?ref= code from an invite link is held until the player signs in
  // (referral bonuses are account-only), then redeemed by onSignedInChange().
  (function handleRefParam() {
    try {
      const ref = new URLSearchParams(location.search).get('ref');
      if (!ref || !/^[A-Za-z0-9]{4,12}$/.test(ref)) return;
      localStorage.setItem('uno_pending_ref', ref.toUpperCase());
      if (!localStorage.getItem('uno_token')) {
        setTimeout(() => showToast('🤝 Friend invite! Sign up free to claim your bonus coins.'), 1800);
      }
    } catch { /* ignore */ }
  })();

  // ── Gift coins ──
  const $giftModal = document.getElementById('gift-modal');
  function openGift() {
    if (!isSignedIn()) {
      showToast('Sign in to gift coins', true);
      const a = document.getElementById('btn-open-auth'); if (a) a.click();
      return;
    }
    document.getElementById('gift-error').hidden = true;
    $giftModal.style.display = 'flex';
  }
  document.getElementById('btn-open-gift').addEventListener('click', openGift);
  document.getElementById('btn-send-gift').addEventListener('click', async () => {
    const to = (document.getElementById('gift-to').value || '').trim();
    const amount = parseInt(document.getElementById('gift-amount').value, 10);
    const err = document.getElementById('gift-error');
    if (!to || !amount) { err.textContent = 'Enter a friend code/name and amount'; err.hidden = false; return; }
    try {
      const r = await fetch(`${PROGRESS_API}/gift`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ to, amount }),
      });
      const d = await r.json();
      if (d.error) { err.textContent = d.error; err.hidden = false; return; }
      Sound.play('achievement');
      showToast(`🎁 Sent ${d.amount} coins to ${d.to}!`);
      $giftModal.style.display = 'none';
      document.getElementById('gift-to').value = '';
      document.getElementById('gift-amount').value = '';
      await refreshProgress();
    } catch { err.textContent = 'Could not send — try again'; err.hidden = false; }
  });
  document.getElementById('btn-close-gift').addEventListener('click', () => { $giftModal.style.display = 'none'; });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Lobby rewards rail: player card, daily chest, today's deal, spin ───────
  // Signed in → live, actionable cards. Guest → the same cards locked, each
  // one a reason to create an account (welcome bonus + unclaimed coins).
  // ═══════════════════════════════════════════════════════════════════════════
  const $rail = document.getElementById('arcade-rail');
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n || 0).toLocaleString();

  function countdown(ts) {
    const s = Math.max(0, Math.floor((ts - Date.now()) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
  }

  function renderLobbyRail() {
    const p = _progress, g = _guest;
    if (!p && !g) { $rail.hidden = true; return; }
    $rail.hidden = false;
    const signed = !!p;
    const view = p || g;

    // — Player card —
    const pct = Math.min(100, Math.round((view.xp / view.xpToNext) * 100));
    const next = view.nextUnlock;
    const nextHtml = next
      ? `<div class="pc-next">Next unlock · Lv ${next.level}: <b>${esc(next.label)}</b>${next.coins ? ` + ${shopCoin()} ${fmt(next.coins)}` : ''}</div>`
      : '';
    const $pc = document.getElementById('player-card');
    if (signed) {
      const pic = myPicture();
      const face = pic && pic.startsWith('emoji:') ? pic.slice(6) : esc((authUser.username || 'P').charAt(0).toUpperCase());
      const streak = p.login && p.login.streak > 1 ? ` · 🔥 ${p.login.streak}-day streak` : '';
      $pc.innerHTML = `
        <div class="pc-top">
          <div class="pc-avatar" style="--pct:${pct}%">${face}<b class="pc-lv">${p.level}</b></div>
          <div class="pc-id"><span class="pc-name">${esc(authUser.username)}</span><span class="pc-rank">Level ${p.level}${streak}</span></div>
          <button class="pc-coins" type="button" data-act="shop" aria-label="Open store">${shopCoin()} ${fmt(p.coins)}</button>
        </div>
        <div class="pc-xp"><div class="pc-xp-fill" style="width:${pct}%"></div></div>
        ${nextHtml}`;
    } else {
      $pc.innerHTML = `
        <div class="pc-top">
          <div class="pc-avatar pc-avatar--guest">${ico('ico-user')}</div>
          <div class="pc-id"><span class="pc-name">Guest</span><span class="pc-rank">Your progress isn't saved</span></div>
        </div>
        ${g.coins > 0 ? `<div class="pc-unclaimed">${shopCoin()} <b>${fmt(g.coins)}</b> unclaimed coins from your matches</div>` : ''}
        <button class="btn rail-btn rail-btn--gold" type="button" data-act="signup">${ico('ico-gift')} Sign up free · +${fmt(g.welcomeBonus)} coins</button>
        <ul class="pc-perks">
          <li>${ico('ico-calendar')} Daily login rewards — up to ${shopCoin()} 300 a day</li>
          <li>${ico('ico-wheel')} A free spin every day — ${shopCoin()} 1,000 jackpot</li>
          <li>${ico('ico-bag')} ${Object.keys(Cosmetics.ITEMS).length}+ card themes, tables, avatars &amp; victory effects</li>
        </ul>`;
    }

    // — Daily chest —
    const $daily = document.getElementById('rail-daily');
    if (signed) {
      const L = p.login;
      const len = L.calendar.length;
      const slot = L.canClaim ? L.nextDay : (L.calendarDay % len) + 1;
      const reward = L.calendar[slot - 1];
      const done = L.canClaim ? slot - 1 : L.calendarDay;
      const bars = L.calendar.map(d =>
        `<span class="${d.day <= done ? 'on' : (L.canClaim && d.day === slot ? 'next' : '')}"></span>`).join('');
      $daily.className = 'rail-card rail-daily' + (L.canClaim ? ' is-ready' : '');
      $daily.innerHTML = `
        <div class="rail-head">Daily Reward <span class="rail-tag ${L.canClaim ? 'rail-tag--ready' : ''}">Day ${slot} / ${len}</span></div>
        <div class="rail-daily-row">
          <span class="rail-art">${ico('ico-gift')}</span>
          <div>
            <div class="rail-big">${shopCoin()} ${fmt(reward.coins)}${reward.xp ? ` <small>+${reward.xp} XP</small>` : ''}</div>
            <div class="rail-sub">${L.canClaim ? 'Your chest is ready — claim it!' : `Back tomorrow · <span data-ends="${p.deal.endsAt}">${countdown(p.deal.endsAt)}</span>`}</div>
          </div>
        </div>
        <div class="rail-streak">${bars}</div>
        ${L.canClaim ? '<button class="btn rail-btn rail-btn--gold" type="button" data-act="claim">Claim Reward</button>' : ''}`;
    } else {
      $daily.className = 'rail-card rail-daily rail-locked';
      $daily.innerHTML = `
        <span class="rail-lock">${ico('ico-lock')}</span>
        <div class="rail-head">Daily Reward</div>
        <div class="rail-daily-row">
          <span class="rail-art">${ico('ico-gift')}</span>
          <div><div class="rail-big">${shopCoin()} ${fmt(g.firstDailyCoins)} today</div>
          <div class="rail-sub">Log in 7 days in a row for a ${shopCoin()} 300 chest.</div></div>
        </div>
        <button class="btn rail-btn" type="button" data-act="signup">Sign in to claim</button>`;
    }

    // — Today's deal —
    const $deal = document.getElementById('rail-deal');
    const deal = view.deal;
    const item = deal && Cosmetics.getItem(deal.itemId);
    if (item) {
      const full = { id: deal.itemId, ...item };
      const rar = Cosmetics.RARITIES[item.rarity] || Cosmetics.RARITIES.common;
      const owned = signed && Cosmetics.owns(p.inventory, deal.itemId);
      const short = signed ? Math.max(0, deal.price - p.coins) : 0;
      let btn;
      if (!signed) btn = `<button class="btn rail-btn" type="button" data-act="signup">Sign in to grab it</button>`;
      else if (owned) btn = `<button class="btn rail-btn" type="button" disabled>✓ You own this</button>`;
      else if (short > 0) btn = `<button class="btn rail-btn" type="button" data-act="earn">Earn ${fmt(short)} more coins</button>`;
      else btn = `<button class="btn rail-btn rail-btn--gold" type="button" data-act="buy-deal">Buy for ${shopCoin()} ${fmt(deal.price)}</button>`;
      $deal.innerHTML = `
        <div class="rail-head">Today's Deal <span class="rail-tag rail-tag--hot">-${deal.discountPct}%</span></div>
        <div class="deal-row">
          ${shopPreview(full)}
          <div>
            <div class="deal-name">${esc(item.name)}</div>
            <div class="deal-rarity" style="color:${rar.color}">${rar.label} · ${Cosmetics.CATEGORIES[item.cat].label}</div>
            <div class="deal-price"><s>${shopCoin()} ${fmt(deal.original)}</s><b>${shopCoin()} ${fmt(deal.price)}</b></div>
            <div class="deal-timer">⏱ ends in <span data-ends="${deal.endsAt}">${countdown(deal.endsAt)}</span></div>
          </div>
        </div>
        ${btn}`;
    } else {
      $deal.innerHTML = '';
    }

    // — Spin —
    const $spin = document.getElementById('rail-spin');
    if (signed && p.spin) {
      const ready = p.spin.freeAvailable;
      $spin.className = 'rail-card rail-spin' + (ready ? ' is-ready' : '');
      $spin.innerHTML = `
        <div class="rail-head">Lucky Spin ${ready ? '<span class="rail-tag rail-tag--ready">FREE</span>' : ''}</div>
        <div class="spin-row">
          <div class="mini-wheel"></div>
          <div class="rail-sub">${ready ? `Your free spin is ready. Jackpot: <b>${shopCoin()} 1,000</b>` : `Free spin used today.${p.spin.adSpinsLeft ? ` ${p.spin.adSpinsLeft} bonus spin${p.spin.adSpinsLeft === 1 ? '' : 's'} left.` : ' Next one tomorrow.'}`}</div>
        </div>
        <button class="btn rail-btn ${ready ? 'rail-btn--gold' : ''}" type="button" data-act="spin">${ready ? 'Spin Now' : 'Open Wheel'}</button>`;
    } else if (!signed) {
      $spin.className = 'rail-card rail-spin rail-locked';
      $spin.innerHTML = `
        <span class="rail-lock">${ico('ico-lock')}</span>
        <div class="rail-head">Lucky Spin</div>
        <div class="spin-row"><div class="mini-wheel"></div>
          <div class="rail-sub">One free spin every day — win up to <b>${shopCoin()} 1,000</b> or a surprise avatar.</div></div>`;
    } else {
      $spin.innerHTML = '';
    }
  }

  $rail.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === 'signup') openSignInGate(guestGatePitch('Rewards and the store'));
    else if (act === 'shop') openShop();
    else if (act === 'claim') claimDaily();
    else if (act === 'earn') openRewards('earn');
    else if (act === 'spin') openWheel();
    else if (act === 'buy-deal' && _progress && _progress.deal) {
      const id = _progress.deal.itemId;
      buyCosmetic({ id, ...Cosmetics.getItem(id) });
    }
  });

  // Tick the countdowns without re-rendering the cards
  setInterval(() => {
    if (!document.getElementById('lobby').classList.contains('active')) return;
    let expired = false;
    $rail.querySelectorAll('[data-ends]').forEach(el => {
      const ts = Number(el.dataset.ends);
      if (ts <= Date.now()) expired = true;
      el.textContent = countdown(ts);
    });
    // New day → new deal / chest (throttled in case the refresh fails)
    if (expired && Date.now() - _railExpiredAt > 30000) { _railExpiredAt = Date.now(); refreshProgress(); }
  }, 1000);
  let _railExpiredAt = 0;

  // ── Live ticker: players online + tables in play ──
  // Real /api/live counts are a floor. Soft attract numbers are picked once
  // per page load / refresh so empty hours still look inviting — they do not
  // animate between refreshes.
  function liveAttractNumbers(realOnline, realPlaying) {
    const h = new Date().getHours();
    const peak = (h >= 18 && h <= 23) || (h >= 12 && h <= 15);
    const quiet = h >= 3 && h <= 8;
    const onlineBase = quiet ? 16 : (peak ? 42 : 28);
    const tablesBase = quiet ? 4 : (peak ? 14 : 8);
    return {
      online: Math.max(realOnline, onlineBase + Math.floor(Math.random() * 18)),
      playing: Math.max(realPlaying, tablesBase + Math.floor(Math.random() * 7)),
    };
  }

  function paintLiveTicker(online, playing) {
    const $on = document.getElementById('live-online');
    const $pl = document.getElementById('live-playing');
    const $tk = document.getElementById('live-ticker');
    if (!$on || !$pl || !$tk) return;
    $on.textContent = fmt(online);
    $pl.textContent = fmt(playing);
    $tk.hidden = false;
  }

  async function refreshLive() {
    let online = 0, playing = 0;
    try {
      const r = await fetch('/api/live');
      if (r.ok) {
        const d = await r.json();
        online = Math.max(0, Number(d.online) || 0);
        playing = Math.max(0, Number(d.playing) || 0);
      }
    } catch { /* fall through to attract numbers */ }
    const show = liveAttractNumbers(online, playing);
    paintLiveTicker(show.online, show.playing);
  }
  refreshLive(); // once per page load / hard refresh only

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Profile (open by tapping the account chip) ─────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════
  // Keep in sync with AVATAR_EMOJIS in server/avatars.js
  const AVATAR_EMOJIS = [
    '😀', '😎', '🤠', '🥳', '😈', '👻', '👽', '🤖',
    '🐱', '🐶', '🦊', '🐼', '🦁', '🐸', '🐙', '🦄',
    '🐯', '🐵', '🔥', '⚡', '🌟', '🎯', '🃏', '👑',
  ];

  const $profileModal = document.getElementById('profile-modal');
  const $profileUsername = document.getElementById('profile-username');
  const $profileEmail = document.getElementById('profile-email');
  const $profileGoogleBadge = document.getElementById('profile-google-badge');
  const $profilePreview = document.getElementById('profile-avatar-preview');
  const $avatarGrid = document.getElementById('avatar-grid');
  const $profileStats = document.getElementById('profile-stats');
  const $profileAchievements = document.getElementById('profile-achievements');
  const $profileError = document.getElementById('profile-error');
  const $btnSaveProfile = document.getElementById('btn-save-profile');

  // undefined = unchanged; null = default letter; 'google'; 'emoji:X'
  let _selectedAvatar;

  function renderProfilePreview(pictureVal) {
    $profilePreview.innerHTML = '';
    if (pictureVal && pictureVal.startsWith('emoji:')) {
      $profilePreview.textContent = pictureVal.slice(6);
    } else if (pictureVal) {
      const img = document.createElement('img');
      img.src = pictureVal;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      $profilePreview.appendChild(img);
    } else {
      $profilePreview.textContent = (authUser?.username || 'P').charAt(0).toUpperCase();
    }
  }

  function buildAvatarGrid() {
    $avatarGrid.innerHTML = '';
    const current = authUser.picture;

    const addOption = (value, contentEl, title) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'avatar-option';
      btn.title = title;
      btn.appendChild(contentEl);
      const isCurrent =
        (value === null && !current) ||
        (value === 'google' && current && current === authUser.googlePicture) ||
        (value === current);
      if (isCurrent && _selectedAvatar === undefined) btn.classList.add('selected');
      btn.addEventListener('click', () => {
        _selectedAvatar = value;
        $avatarGrid.querySelectorAll('.avatar-option').forEach(el => el.classList.remove('selected'));
        btn.classList.add('selected');
        renderProfilePreview(value === 'google' ? authUser.googlePicture : value);
      });
      $avatarGrid.appendChild(btn);
    };

    // Google photo (only when the account has one)
    if (authUser.googlePicture) {
      const img = document.createElement('img');
      img.src = authUser.googlePicture;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      addOption('google', img, 'Your Google photo');
    }
    // Default letter disc
    const letter = document.createElement('span');
    letter.textContent = (authUser.username || 'P').charAt(0).toUpperCase();
    addOption(null, letter, 'Default avatar');
    // Emoji set
    for (const e of AVATAR_EMOJIS) {
      const span = document.createElement('span');
      span.textContent = e;
      addOption(`emoji:${e}`, span, e);
    }
  }

  function renderProfileStats(data) {
    $profileStats.innerHTML = '';
    const s = data.stats;
    if (!s || s.gamesPlayed === 0) {
      $profileStats.innerHTML = '<span class="profile-muted">No games recorded yet — play one!</span>';
    } else {
      const winRate = s.gamesPlayed ? Math.round((s.wins / s.gamesPlayed) * 100) : 0;
      [['🏆', s.wins, 'Wins'], ['🎮', s.gamesPlayed, 'Games'], ['📈', winRate + '%', 'Win rate'], ['🌈', s.wildsPlayed, 'Wilds']]
        .forEach(([icon, val, label]) => {
          const tile = document.createElement('div');
          tile.className = 'profile-stat-tile';
          tile.innerHTML = `<span class="stat-icon">${icon}</span><span class="stat-val">${val}</span><span class="stat-label">${label}</span>`;
          $profileStats.appendChild(tile);
        });
    }

    $profileAchievements.innerHTML = '';
    const unlocked = new Set((s && s.achievements) || []);
    for (const [id, def] of Object.entries(data.achievementDefs || {})) {
      const chip = document.createElement('div');
      chip.className = 'achievement-chip' + (unlocked.has(id) ? '' : ' achievement-chip--locked');
      chip.textContent = `${def.emoji} ${def.title}`;
      chip.title = def.desc + (unlocked.has(id) ? ' — unlocked!' : ' — locked');
      $profileAchievements.appendChild(chip);
    }
  }

  async function openProfile() {
    if (!authUser) return;
    _selectedAvatar = undefined;
    $profileError.hidden = true;
    $profileUsername.value = authUser.username;
    $profileEmail.textContent = authUser.email;
    $profileGoogleBadge.hidden = !authUser.hasGoogle;
    renderProfilePreview(authUser.picture);
    buildAvatarGrid();
    $profileStats.innerHTML = '<span class="profile-muted">Loading…</span>';
    $profileAchievements.innerHTML = '';
    $profileModal.style.display = 'flex';

    try {
      const res = await fetch(AUTH_API + '/profile', {
        headers: { Authorization: 'Bearer ' + localStorage.getItem('uno_token') },
      });
      if (!res.ok) throw new Error();
      renderProfileStats(await res.json());
    } catch {
      $profileStats.innerHTML = '<span class="profile-muted">Could not load stats</span>';
    }
  }

  // The account chip opens the profile (except the sign-out button inside it)
  $accountChip.addEventListener('click', (e) => {
    if (e.target.closest('#btn-logout')) return;
    openProfile();
  });

  document.getElementById('btn-close-profile').addEventListener('click', () => {
    $profileModal.style.display = 'none';
  });

  $btnSaveProfile.addEventListener('click', async () => {
    const body = {};
    const name = $profileUsername.value.trim();
    if (name !== authUser.username) body.username = name;
    if (_selectedAvatar !== undefined) body.picture = _selectedAvatar;
    if (Object.keys(body).length === 0) {
      $profileModal.style.display = 'none';
      return;
    }

    $btnSaveProfile.disabled = true;
    $profileError.hidden = true;
    try {
      const res = await fetch(AUTH_API + '/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + localStorage.getItem('uno_token'),
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save — try again');

      authUser = data.user;
      setAuthUI();
      $nickname.value = authUser.username;
      localStorage.setItem('uno_nickname', authUser.username);
      $profileModal.style.display = 'none';
      showToast('✓ Profile updated');
    } catch (err) {
      $profileError.textContent = err.message;
      $profileError.hidden = false;
    } finally {
      $btnSaveProfile.disabled = false;
    }
  });

  // ── Quick Match: one tap into an open public game (or a fresh bot table) ──
  const $btnQuickMatch = document.getElementById('btn-quick-match');
  $btnQuickMatch.addEventListener('click', () => {
    const nick = $nickname.value.trim();
    if (!nick) {
      showToast('Please enter a nickname', true);
      $nickname.focus();
      return;
    }
    $btnQuickMatch.disabled = true;
    socket.emit('quick_match', { nickname: nick, uid: myUid, picture: myPicture() }, (res) => {
      $btnQuickMatch.disabled = false;
      if (res.error) return showToast(res.error, true);

      if (res.joined) {
        handleJoinSuccess(res, res.roomCode);
        showToast('⚡ Joined an open game!');
        return;
      }
      // Created a new public room pre-seated with bots
      myPlayerId = res.playerId;
      myNickname = res.nickname;
      currentRoomCode = res.roomCode;
      sessionStorage.setItem('uno_session', JSON.stringify({
        roomCode: res.roomCode, playerId: res.playerId, nickname: res.nickname,
      }));
      localStorage.setItem('uno_nickname', res.nickname);
      $displayCode.textContent = res.roomCode;
      history.replaceState({}, '', `?room=${res.roomCode}&playerId=${res.playerId}&nickname=${encodeURIComponent(res.nickname)}`);
      showScreen($waitingRoom);
      showToast('No open rooms — made you one with bots. Start now or wait for players!');
    });
  });

  // ── Seven-Zero Swap Picker ─────────────────────────────────────────────────
  const $sevenModal = document.getElementById('seven-swap-modal');
  const $sevenList = document.getElementById('seven-swap-list');
  document.getElementById('btn-close-seven-swap').addEventListener('click', () => {
    $sevenModal.style.display = 'none';
  });

  // Shared "swap hands with…" picker for both the Seven-Zero rule and the
  // Wild Swap Hands card. `onPick(targetId)` finishes the play.
  function openHandSwapModal(onPick) {
    $sevenList.innerHTML = '';
    const opponents = (Game.state.players || []).filter(p => p.id !== myPlayerId);
    if (!opponents.length) return;

    opponents.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'manage-player-item seven-swap-item';

      li.appendChild(makeAvatarEl(p, i));

      const name = document.createElement('span');
      name.className = 'manage-player-name';
      name.textContent = p.nickname;
      li.appendChild(name);

      const count = document.createElement('span');
      count.className = 'seven-swap-count';
      count.textContent = `${p.cardCount ?? '?'} cards`;
      li.appendChild(count);

      li.addEventListener('click', () => {
        $sevenModal.style.display = 'none';
        onPick(p.id);
      });
      $sevenList.appendChild(li);
    });
    $sevenModal.style.display = 'flex';
  }

  function openSevenSwapModal(cardId) {
    openHandSwapModal((targetId) => Game.playSevenWithSwap(cardId, targetId));
  }

  // ── God Mode: Fine picker ──────────────────────────────────────────────────
  const $godFineModal = document.getElementById('god-fine-modal');
  const $godFineList = document.getElementById('god-fine-list');
  document.getElementById('btn-close-god-fine').addEventListener('click', () => {
    $godFineModal.style.display = 'none';
  });

  function openGodFineModal() {
    if (!Game.isGodMode) return;
    $godFineList.innerHTML = '';
    const list = Game.state.players || [];
    if (!list.length) return showToast('No players to fine', true);

    list.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'manage-player-item seven-swap-item';
      li.appendChild(makeAvatarEl(p, i));

      const name = document.createElement('span');
      name.className = 'manage-player-name';
      name.textContent = p.nickname;
      li.appendChild(name);

      const unoEntry = (Game.state.unoState || {})[p.id];
      if (p.cardCount === 1 || (unoEntry && !unoEntry.called)) {
        const badge = document.createElement('span');
        badge.className = 'god-fine-uno-badge';
        badge.textContent = 'UNO';
        li.appendChild(badge);
      }

      const count = document.createElement('span');
      count.className = 'seven-swap-count';
      count.textContent = `${p.cardCount ?? '?'} cards`;
      li.appendChild(count);

      li.addEventListener('click', () => {
        $godFineModal.style.display = 'none';
        socket.emit('god_fine', { roomCode: currentRoomCode, targetPlayerId: p.id }, (res) => {
          if (res?.error) showToast(res.error, true);
        });
      });
      $godFineList.appendChild(li);
    });
    $godFineModal.style.display = 'flex';
  }

  socket.on('god_fine_ack', (data) => {
    showToast(`⚡ You fined ${data.targetNickname} (+${data.penaltyCount}) — blamed on ${data.blamedNickname}`);
  });

  // ── God Mode: Give card ────────────────────────────────────────────────────
  const $godGiveModal = document.getElementById('god-give-modal');
  const $godGivePlayerList = document.getElementById('god-give-player-list');
  const $godGiveStepPlayer = document.getElementById('god-give-step-player');
  const $godGiveStepCard = document.getElementById('god-give-step-card');
  const $godGiveTargetName = document.getElementById('god-give-target-name');
  const $btnGodGive = document.getElementById('btn-god-give');
  const $btnGodFine = document.getElementById('btn-god-fine');
  const $btnGodUnlock = document.getElementById('btn-god-unlock');
  let _godGiveTargetId = null;
  let _godGiveColor = 'red';

  document.getElementById('btn-close-god-give').addEventListener('click', () => {
    $godGiveModal.style.display = 'none';
  });
  document.getElementById('btn-god-give-back').addEventListener('click', () => {
    $godGiveStepCard.style.display = 'none';
    $godGiveStepPlayer.style.display = 'block';
  });

  function updateGodButtons() {
    const inGame = $gameScreen.classList.contains('active');
    const show = (el, on) => {
      if (!el) return;
      el.classList.toggle('visible', on);
      el.style.display = on ? 'flex' : 'none';
    };
    show($btnGodGive, Game.isGodMode && inGame);
    show($btnGodFine, Game.isGodMode && inGame);
    // Escape hatch for a spectator who skipped (or mistyped) the password: the
    // seat can be upgraded in place instead of leaving and re-joining.
    show($btnGodUnlock, inGame && Game.isSpectator && !Game.isGodMode);
    renderVoiceUI(); // unlocking God Mode also unlocks voice
  }

  function openGodGiveModal() {
    if (!Game.isGodMode) return;
    _godGiveTargetId = null;
    _godGiveColor = 'red';
    $godGiveStepCard.style.display = 'none';
    $godGiveStepPlayer.style.display = 'block';
    $godGivePlayerList.innerHTML = '';

    const list = Game.state.players || [];
    list.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'manage-player-item seven-swap-item';
      li.appendChild(makeAvatarEl(p, i));
      const name = document.createElement('span');
      name.className = 'manage-player-name';
      name.textContent = p.nickname;
      li.appendChild(name);
      const count = document.createElement('span');
      count.className = 'seven-swap-count';
      count.textContent = `${p.cardCount ?? '?'} cards`;
      li.appendChild(count);
      li.addEventListener('click', () => {
        _godGiveTargetId = p.id;
        $godGiveTargetName.textContent = p.nickname;
        $godGiveStepPlayer.style.display = 'none';
        $godGiveStepCard.style.display = 'block';
        renderGodGiveCardPicker();
      });
      $godGivePlayerList.appendChild(li);
    });
    $godGiveModal.style.display = 'flex';
  }

  function renderGodGiveCardPicker() {
    const $colors = document.getElementById('god-give-colors');
    const $types = document.getElementById('god-give-types');
    const $wilds = document.getElementById('god-give-wilds');
    $colors.innerHTML = '';
    $types.innerHTML = '';
    $wilds.innerHTML = '';

    ['red', 'blue', 'green', 'yellow'].forEach(c => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `god-give-chip color-${c}` + (_godGiveColor === c ? ' selected' : '');
      btn.textContent = c[0].toUpperCase();
      btn.title = c;
      btn.addEventListener('click', () => {
        _godGiveColor = c;
        renderGodGiveCardPicker();
      });
      $colors.appendChild(btn);
    });

    for (let n = 0; n <= 9; n++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `god-give-chip color-${_godGiveColor}`;
      btn.textContent = String(n);
      btn.addEventListener('click', () => emitGodGive(_godGiveColor, n));
      $types.appendChild(btn);
    }
    [['skip', '⊘'], ['reverse', '⇄'], ['draw2', '+2']].forEach(([type, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `god-give-chip color-${_godGiveColor}`;
      btn.textContent = label;
      btn.title = type;
      btn.addEventListener('click', () => emitGodGive(_godGiveColor, type));
      $types.appendChild(btn);
    });

    const wildOpts = [
      ['wild', 'Wild'],
      ['wild4', '+4'],
    ];
    if (Game.state.settings?.wildDraw8) wildOpts.push(['wild8', '+8']);
    if (Game.state.settings?.swapHands) wildOpts.push(['swap', 'swap']);
    wildOpts.forEach(([type, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'god-give-chip color-wild';
      if (type === 'swap') btn.innerHTML = ico('ico-swap');
      else btn.textContent = label;
      btn.addEventListener('click', () => emitGodGive('wild', type));
      $wilds.appendChild(btn);
    });
  }

  function emitGodGive(color, type) {
    if (!_godGiveTargetId || !currentRoomCode) return;
    socket.emit('god_give_card', {
      roomCode: currentRoomCode,
      targetPlayerId: _godGiveTargetId,
      color,
      type,
    }, (res) => {
      if (res?.error) showToast(res.error, true);
      // Keep modal open so god can deal several cards
    });
  }

  if ($btnGodGive) {
    $btnGodGive.addEventListener('click', () => openGodGiveModal());
  }
  if ($btnGodFine) {
    $btnGodFine.addEventListener('click', () => openGodFineModal());
  }
  if ($btnGodUnlock) {
    $btnGodUnlock.addEventListener('click', () => {
      if (!currentRoomCode || !Game.isSpectator) return;
      spectateJoin(currentRoomCode, myNickname, null, { upgrade: true });
    });
  }

  socket.on('god_give_ack', (data) => {
    const c = data.card;
    const label = c
      ? (c.color === 'wild' ? c.type : `${c.color} ${c.value}`)
      : 'card';
    showToast(`🃏 Gave ${label} to ${data.targetNickname}`);
  });

  // ── House Rule Events ──────────────────────────────────────────────────────
  socket.on('jumped_in', (data) => {
    if (data.playerId !== myPlayerId) showToast(`⚡ ${data.nickname} jumped in!`);
    Sound.play('card');
  });

  socket.on('hands_rotated', () => {
    showToast('Zero played — all hands rotate!');
    Sound.play('swap');
  });

  socket.on('hands_swapped', (data) => {
    const involvesMe = data.a === myPlayerId || data.b === myPlayerId;
    showToast(involvesMe
      ? 'Your hand was swapped!'
      : `${data.aNickname} and ${data.bNickname} swapped hands!`);
    Sound.play('swap');
  });

  // ── Sound Toggle ───────────────────────────────────────────────────────────
  const $btnSound = document.getElementById('btn-sound');
  function refreshSoundBtn() {
    $btnSound.innerHTML = ico(Sound.muted ? 'ico-mute' : 'ico-sound');
    $btnSound.classList.toggle('is-muted', Sound.muted);
    $btnSound.title = Sound.muted ? 'Unmute sounds' : 'Mute sounds';
  }
  refreshSoundBtn();
  $btnSound.addEventListener('click', () => {
    Sound.toggleMute();
    refreshSoundBtn();
    if (!Sound.muted) Sound.play('card');
  });

  // ── Voice Chat ─────────────────────────────────────────────────────────────
  // One voice channel per game room. Seated players get it, and so does a God
  // Mode spectator — they watch every hand, so they hear and talk too. A plain
  // spectator only watches, so the button never appears for them.
  function voiceEligible() {
    if (!currentRoomCode) return false;
    const inRoomScreen = $waitingRoom.classList.contains('active') ||
      $gameScreen.classList.contains('active');
    if (!inRoomScreen) return false;
    if (Game.isGodMode) return true;
    // Seat, not turn state: an eliminated player is still at the table and
    // still holds a seat server-side, so they keep talking.
    return players.some(p => p.id === myPlayerId);
  }

  // Mic indicator shown next to a name in the waiting room. The in-game seats
  // get the same four states painted straight onto the canvas.
  function voicePipLabel(state) {
    switch (state) {
      case 'muted': return 'In voice — mic muted';
      case 'live': return 'In voice — mic on';
      case 'speaking': return 'Talking';
      default: return 'Not in voice chat';
    }
  }

  function makeVoicePip(playerId) {
    const pip = document.createElement('span');
    pip.className = 'voice-pip';
    pip.dataset.voiceFor = playerId;
    return pip;
  }

  function updateVoicePips() {
    document.querySelectorAll('.voice-pip').forEach(pip => {
      const state = (window.Voice && Voice.statusFor)
        ? Voice.statusFor(pip.dataset.voiceFor)
        : 'off';
      pip.dataset.state = state;
      pip.textContent = state === 'off' ? '' : (state === 'muted' ? '🔇' : '🎙');
      pip.title = voicePipLabel(state);
    });
  }

  function renderVoiceUI() {
    if (!$btnVoice) return;

    updateVoicePips();

    const eligible = voiceEligible();
    $btnVoice.classList.toggle('visible', eligible);
    if (!eligible) return;

    const st = Voice.getState();
    const me = st.participants.find(p => p.isLocal);

    let icon = '🎧';
    let title = 'Join voice chat';
    if (st.status === 'connecting') {
      icon = '⏳';
      title = 'Connecting to voice…';
    } else if (st.status === 'connected') {
      if (st.audioBlocked) {
        icon = '🔈';
        title = 'Tap to enable voice audio';
      } else if (st.micDenied) {
        icon = '🚫';
        title = 'Microphone blocked in your browser — you can still listen';
      } else if (st.muted) {
        icon = '🔇';
        title = 'Unmute microphone';
      } else {
        icon = '🎙';
        title = 'Mute microphone';
      }
      title += ' · hold to leave voice';
    }

    $btnVoice.textContent = icon;
    $btnVoice.title = title;
    $btnVoice.setAttribute('aria-label', title);
    $btnVoice.disabled = st.status === 'connecting';
    $btnVoice.classList.toggle('voice-on', st.status === 'connected' && st.muted);
    $btnVoice.classList.toggle('voice-live', st.status === 'connected' && !st.muted);
    $btnVoice.classList.toggle('voice-speaking', !!me && me.speaking);
  }

  Voice.onChange(renderVoiceUI);

  // Hold the mic button to drop out of voice entirely. A stray long-press must
  // not also fire the mute toggle, so the click that follows is swallowed.
  let _voiceHoldTimer = null;
  let _voiceHeld = false;

  function startVoiceHold() {
    if (Voice.status !== 'connected') return;
    _voiceHeld = false;
    clearTimeout(_voiceHoldTimer);
    _voiceHoldTimer = setTimeout(async () => {
      _voiceHeld = true;
      await Voice.leave();
      showToast('Left voice chat');
    }, 600);
  }
  function cancelVoiceHold() { clearTimeout(_voiceHoldTimer); }

  $btnVoice.addEventListener('pointerdown', startVoiceHold);
  $btnVoice.addEventListener('pointerup', cancelVoiceHold);
  $btnVoice.addEventListener('pointerleave', cancelVoiceHold);
  $btnVoice.addEventListener('pointercancel', cancelVoiceHold);
  $btnVoice.addEventListener('contextmenu', e => e.preventDefault());

  $btnVoice.addEventListener('click', async () => {
    if (_voiceHeld) { _voiceHeld = false; return; }
    if (!voiceEligible() || Voice.status === 'connecting') return;

    if (Voice.status !== 'connected') {
      const res = await Voice.join(socket, currentRoomCode);
      if (!res.ok) return showToast(res.error, true);
      showToast(res.micDenied
        ? '🎧 In voice — mic is blocked, but you can hear everyone'
        : '🎧 Joined voice chat — tap again to unmute');
      return;
    }

    // Some browsers hold remote audio hostage until a gesture; this is one.
    if (Voice.getState().audioBlocked) await Voice.resumeAudio();

    const res = await Voice.toggleMute();
    if (!res.ok) {
      if (res.error) showToast(res.error, true);
      return;
    }
    showToast(Voice.muted ? '🔇 Microphone muted' : '🎙 Microphone live');
  });

  // ── Post-Game Stats Panel ──────────────────────────────────────────────────
  let _lastGameStats = null;
  const $postgameModal = document.getElementById('postgame-modal');
  const $postgameTitle = document.getElementById('postgame-title');
  const $postgameAchievements = document.getElementById('postgame-achievements');
  const $postgameTbody = document.querySelector('#postgame-table tbody');

  document.getElementById('btn-close-postgame').addEventListener('click', () => {
    $postgameModal.style.display = 'none';
  });

  // Sample result so the layout can be reviewed at /play?statsdemo=1.
  // A finished game replaces this through showPostgameModal.
  if (new URLSearchParams(location.search).has('statsdemo')) {
    $postgameModal.style.display = 'flex';
  }

  function formatDuration(ms) {
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  }

  function showPostgameModal(data) {
    const places = Array.isArray(data.standings) && data.standings.length > 0;
    $postgameTitle.textContent = places
      ? `🏁 ${data.winnerName} took 1st — ${formatDuration(data.durationMs)}`
      : `📊 ${data.winnerName} won in ${formatDuration(data.durationMs)}`;

    // — My match rewards (coins / XP / level-ups / completed challenges) —
    const $pgRewards = document.getElementById('postgame-rewards');
    $pgRewards.innerHTML = '';
    const mine = (data.players || []).find(p => p.playerId === myPlayerId);
    if (mine && mine.rewards) {
      const r = mine.rewards;
      const card = document.createElement('div');
      card.className = 'postgame-rewards-card';
      card.innerHTML =
        `<span class="pg-reward pg-coins">+${r.coins} 🪙</span>` +
        `<span class="pg-reward pg-xp">+${r.xp} XP</span>` +
        (r.levelUps || []).map(l =>
          `<span class="pg-reward pg-levelup">⬆️ Level ${l.level}${l.label ? ` — ${l.label}` : ''}</span>`).join('') +
        (r.challenges || []).map(c =>
          `<span class="pg-reward pg-challenge">${c.icon} ${c.desc} ✓ +${c.coins}🪙</span>`).join('');
      $pgRewards.appendChild(card);

      // Guests bank match coins on their device; nudge them to claim them
      if (!isSignedIn() && r.totalCoins > 0) {
        const nudge = document.createElement('div');
        nudge.className = 'pg-guest-nudge';
        nudge.innerHTML = `<span>🪙 <b>${r.totalCoins}</b> coins waiting — sign up to keep them and unlock the store.</span>`;
        const b = document.createElement('button');
        b.className = 'btn rail-btn rail-btn--gold';
        b.type = 'button';
        b.textContent = 'Claim';
        b.addEventListener('click', () => {
          $postgameModal.style.display = 'none';
          openSignInGate(guestGatePitch('Rewards and the store'));
        });
        nudge.appendChild(b);
        $pgRewards.appendChild(nudge);
      }

      if ((r.levelUps || []).length) {
        const top = r.levelUps[r.levelUps.length - 1];
        Game.showDomAnim('anim-levelup', `⬆️ LEVEL ${top.level}`, 2400);
        Sound.play('achievement');
        if (top.label) showToast(`🎉 Level ${top.level} unlocked: ${top.label}!`);
      }
    }

    $postgameAchievements.innerHTML = '';
    let mineUnlocked = false;
    for (const a of data.achievements || []) {
      const chip = document.createElement('div');
      chip.className = 'achievement-chip';
      chip.textContent = `${a.emoji} ${a.title} — ${a.nickname}`;
      $postgameAchievements.appendChild(chip);
      if (a.playerId === myPlayerId) mineUnlocked = true;
    }
    if (mineUnlocked) Sound.play('achievement');

    $postgameTbody.innerHTML = '';
    // Play-for-Places: order by finishing rank and show a medal. Otherwise the
    // single winner floats to the top.
    const rows = places
      ? [...(data.players || [])].sort((a, b) => (a.place || 99) - (b.place || 99))
      : [...(data.players || [])].sort((a, b) => (b.won ? 1 : 0) - (a.won ? 1 : 0));
    for (const p of rows) {
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      const prefix = places
        ? (p.place ? `${placeMedal(p.place)} ${ordinal(p.place)} ` : '')
        : (p.won ? '👑 ' : '');
      name.textContent = `${prefix}${p.nickname}${p.playerId === myPlayerId ? ' (you)' : ''}`;
      tr.appendChild(name);
      for (const v of [p.cardsPlayed, p.cardsDrawn, p.wildsPlayed, p.isBot ? '—' : (p.totalWins ?? '—')]) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      $postgameTbody.appendChild(tr);
    }

    const $fbForm = document.getElementById('postgame-feedback-form');
    const $fbStatus = document.getElementById('postgame-feedback-status');
    const $fbSend = document.getElementById('postgame-feedback-send');
    if ($fbForm) {
      $fbForm.reset();
      $fbSend.disabled = false;
      $fbStatus.textContent = '';
      $fbStatus.style.color = '';
    }

    $postgameModal.style.display = 'flex';
  }

  document.getElementById('postgame-feedback-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const $fbStatus = document.getElementById('postgame-feedback-status');
    const $fbSend = document.getElementById('postgame-feedback-send');
    const message = new FormData(e.target).get('message');
    const text = (message || '').toString().trim();
    if (text.length < 10) {
      $fbStatus.style.color = '#ff8a9a';
      $fbStatus.textContent = 'Write a little more (at least a short sentence).';
      return;
    }
    $fbSend.disabled = true;
    $fbStatus.style.color = '';
    $fbStatus.textContent = 'Sending…';
    try {
      const res = await fetch('/api/bug-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: myNickname || '',
          message: text,
          website: new FormData(e.target).get('website') || '',
          page: 'postgame',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        $fbStatus.style.color = '#7df2b8';
        $fbStatus.textContent = 'Thanks — we read every note.';
      } else {
        $fbSend.disabled = false;
        $fbStatus.style.color = '#ff8a9a';
        $fbStatus.textContent = data.error || 'Could not send. Try the contact page.';
      }
    } catch {
      $fbSend.disabled = false;
      $fbStatus.style.color = '#ff8a9a';
      $fbStatus.textContent = 'Network error — try again in a moment.';
    }
  });

  socket.on('game_over_stats', (data) => {
    _lastGameStats = data;
    // Grants were just applied server-side — pull the fresh chip numbers
    refreshProgress();
    // Let the confetti and winner banner land before the panel slides in
    setTimeout(() => {
      if (_lastGameStats === data && Game.state.winner) showPostgameModal(data);
    }, 1600);
  });

  document.getElementById('btn-share-result').addEventListener('click', () => {
    const d = _lastGameStats;
    if (!d) return;
    const won = d.winnerId === myPlayerId;
    const n = Math.max((d.players?.length || 2) - 1, 1);
    const text = won
      ? `🃏 I just WON a game of UNO against ${n} opponent${n > 1 ? 's' : ''} on Playunofree! Think you can beat me? ${location.origin}`
      : `🃏 Just played a game of UNO online — free, no signup, up to 20 players. Come play: ${location.origin}`;
    if (navigator.share) {
      navigator.share({ text }).catch(() => {});
    } else {
      navigator.clipboard?.writeText(text)
        .then(() => showToast('Result copied — paste it anywhere!'))
        .catch(() => showToast(text));
    }
  });

  // ── PWA: register the service worker (installable app + faster loads) ─────
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      // updateViaCache:'none' — the worker script itself must never come from
      // the HTTP cache, or a stale worker keeps serving stale ?v= assets.
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
    });
  }

  // ── PWA install: iPhone Safari cannot hide its bars in a tab. Home Screen
  // launch uses the standalone metas above and fills the phone. Android/Chrome
  // can install from the same banner via beforeinstallprompt.
  (function setupPwaInstall() {
    const INSTALL_DISMISS_KEY = 'uno-pwa-install-dismissed';
    const $banner = document.getElementById('pwa-install');
    const $bannerText = document.getElementById('pwa-install-text');
    const $btnInstall = document.getElementById('btn-pwa-install');
    const $btnDismiss = document.getElementById('btn-pwa-dismiss');
    const $menuInstall = document.getElementById('menu-install-app');
    const $iosModal = document.getElementById('pwa-ios-modal');
    const $btnCloseIos = document.getElementById('btn-close-pwa-ios');
    const $btnIosDone = document.getElementById('btn-pwa-ios-done');
    let deferredInstall = null;

    function isStandalone() {
      return window.navigator.standalone === true
        || document.documentElement.classList.contains('pwa-standalone')
        || (window.matchMedia && (
          window.matchMedia('(display-mode: standalone)').matches
          || window.matchMedia('(display-mode: fullscreen)').matches
        ));
    }

    function dismissed() {
      try { return localStorage.getItem(INSTALL_DISMISS_KEY) === '1'; }
      catch (_) { return false; }
    }

    function hideBanner() {
      if ($banner) $banner.hidden = true;
      document.documentElement.classList.remove('pwa-install-open');
    }

    function showBanner(kind) {
      if (!$banner || isStandalone()) return;
      if ($bannerText) {
        $bannerText.textContent = kind === 'ios'
          ? 'Add to Home Screen, then open UNO Free from there.'
          : 'Install the app to play without the browser bars.';
      }
      if ($btnInstall) $btnInstall.textContent = kind === 'ios' ? 'How' : 'Install';
      $banner.hidden = false;
      document.documentElement.classList.add('pwa-install-open');
      if ($menuInstall) $menuInstall.hidden = false;
    }

    function openIosHelp() {
      if ($iosModal) $iosModal.style.display = 'flex';
    }

    function closeIosHelp() {
      if ($iosModal) $iosModal.style.display = 'none';
    }

    async function promptInstall() {
      if (isStandalone()) return;
      if (_isIOS) {
        openIosHelp();
        return;
      }
      if (!deferredInstall) {
        showToast('Use your browser menu and choose Install app or Add to Home Screen.');
        return;
      }
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (_) { /* dismissed */ }
      deferredInstall = null;
      hideBanner();
    }

    if (isStandalone()) {
      document.documentElement.classList.add('pwa-standalone');
      hideBanner();
      if ($menuInstall) $menuInstall.hidden = true;
      return;
    }

    if ($menuInstall) $menuInstall.hidden = false;

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstall = event;
      // iPhone/iPad still need Add to Home Screen; Chromium's prompt is not
      // how those browsers install, even if a desktop emulator fires this.
      if (_isIOS) {
        if (!dismissed()) showBanner('ios');
        return;
      }
      if (!dismissed()) showBanner('android');
      else if ($menuInstall) $menuInstall.hidden = false;
    });

    window.addEventListener('appinstalled', () => {
      deferredInstall = null;
      hideBanner();
      if ($menuInstall) $menuInstall.hidden = true;
    });

    if ($btnInstall) $btnInstall.addEventListener('click', promptInstall);
    if ($menuInstall) $menuInstall.addEventListener('click', () => {
      $appMenu.hidden = true;
      $btnAppMenu.setAttribute('aria-expanded', 'false');
      promptInstall();
    });
    if ($btnDismiss) $btnDismiss.addEventListener('click', () => {
      hideBanner();
      try { localStorage.setItem(INSTALL_DISMISS_KEY, '1'); } catch (_) { /* private mode */ }
    });
    if ($btnCloseIos) $btnCloseIos.addEventListener('click', closeIosHelp);
    if ($btnIosDone) $btnIosDone.addEventListener('click', closeIosHelp);
    if ($iosModal) $iosModal.addEventListener('click', (event) => {
      if (event.target === $iosModal) closeIosHelp();
    });

    if (_isIOS && !dismissed()) showBanner('ios');
  })();

  // ── Quick Emotes (in-game reactions) ───────────────────────────────────────
  // Whitelisted reactions only — keep in sync with EMOTES in server/index.js.
  const EMOTES = [
    '👍', '👏', '😂', '😮',
    '🤯', '😭', '😡', '💀',
    '🎉', '🔥', '😎', '🫡',
    '🤔', '🙏', '🍀', '⏰',
  ];
  const EMOTE_COOLDOWN_MS = 1500; // matches server rate limit
  const $btnEmote = document.getElementById('btn-emote');
  const $emotePicker = document.getElementById('emote-picker');
  let _emoteCooldownTimer = null;

  EMOTES.forEach((emote) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emote-option';
    btn.textContent = emote;
    btn.setAttribute('aria-label', `React with ${emote}`);
    btn.addEventListener('click', () => {
      if (!currentRoomCode) return;
      socket.emit('send_emote', { roomCode: currentRoomCode, emote });
      $emotePicker.hidden = true;
      // Disable for the server's cooldown window so taps aren't silently dropped
      $btnEmote.disabled = true;
      clearTimeout(_emoteCooldownTimer);
      _emoteCooldownTimer = setTimeout(() => { $btnEmote.disabled = false; }, EMOTE_COOLDOWN_MS);
    });
    $emotePicker.appendChild(btn);
  });

  $btnEmote.addEventListener('click', () => {
    $emotePicker.hidden = !$emotePicker.hidden;
  });

  // Tapping anywhere else (including the canvas) closes the picker
  document.addEventListener('pointerdown', (e) => {
    if ($emotePicker.hidden) return;
    if (e.target.closest('#btn-emote') || e.target.closest('#emote-picker')) return;
    $emotePicker.hidden = true;
  });

  socket.on('emote', (data) => {
    Sound.play('emote');
    // In-game: bubble above the sender's seat. Waiting room: plain toast.
    if ($gameScreen.classList.contains('active') && Game.state.active) {
      Game.showEmoteBubble(data.playerId, data.emote);
    } else {
      showToast(`${data.nickname}: ${data.emote}`);
    }
  });

  // ── Room Chat (text + emoji; waiting room and in-game) ─────────────────────
  const $chatPanel = document.getElementById('chat-panel');
  const $chatBtn = document.getElementById('btn-chat');
  const $chatMessages = document.getElementById('chat-messages');
  const $chatInput = document.getElementById('chat-input');
  const $chatUnread = document.getElementById('chat-unread');
  const $chatEmojiPicker = document.getElementById('chat-emoji-picker');
  const CHAT_EMOJIS = ['😀','😂','😅','😍','😎','🤔','😮','😭','😡','🥳','😴','🤯','👍','👏','🙏','🔥','💯','🎉','❤️','💀','🃏','🎮','🍀','⏰','⚡','✨','🤝','🎁','🪙','🏆','👑','🤡','🫡','😇','🙈','🤞'];
  let _chatUnread = 0;
  let _chatLoadedRoom = null; // the room whose history is currently shown

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function appendChatMessage(m) {
    const empty = $chatMessages.querySelector('.chat-empty');
    if (empty) empty.remove();
    const row = document.createElement('div');
    const mine = m.playerId && myPlayerId && m.playerId === myPlayerId;
    row.className = 'chat-msg' + (mine ? ' chat-msg--me' : '');
    row.innerHTML = `<span class="chat-msg-name">${escapeHtml(m.nickname)}</span><span class="chat-msg-text">${escapeHtml(m.text)}</span>`;
    $chatMessages.appendChild(row);
    $chatMessages.scrollTop = $chatMessages.scrollHeight;
  }
  function setChatUnread(n) {
    _chatUnread = n;
    if ($chatUnread) { $chatUnread.hidden = n <= 0; $chatUnread.textContent = n > 9 ? '9+' : String(n); }
  }
  function openChat() {
    $chatPanel.hidden = false;
    setChatUnread(0);
    // Fresh room → reload its history (the server keeps a per-room buffer).
    if (_chatLoadedRoom !== currentRoomCode && currentRoomCode) {
      _chatLoadedRoom = currentRoomCode;
      socket.emit('chat_history', { roomCode: currentRoomCode }, (res) => {
        $chatMessages.innerHTML = '';
        const msgs = (res && res.messages) || [];
        if (!msgs.length) { $chatMessages.innerHTML = '<p class="chat-empty">No messages yet — say hi! 👋</p>'; return; }
        msgs.forEach(appendChatMessage);
      });
    }
    setTimeout(() => $chatInput.focus(), 50);
  }
  function sendChat() {
    const text = ($chatInput.value || '').trim();
    if (!text || !currentRoomCode) return;
    socket.emit('send_chat', { roomCode: currentRoomCode, text });
    $chatInput.value = '';
    $chatEmojiPicker.hidden = true;
  }
  if ($chatBtn) $chatBtn.addEventListener('click', () => { if ($chatPanel.hidden) openChat(); else $chatPanel.hidden = true; });
  document.getElementById('btn-close-chat').addEventListener('click', () => { $chatPanel.hidden = true; });
  document.getElementById('btn-chat-send').addEventListener('click', sendChat);
  $chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendChat(); } });
  // Emoji picker
  CHAT_EMOJIS.forEach((em) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = em;
    b.addEventListener('click', () => { $chatInput.value += em; $chatInput.focus(); });
    $chatEmojiPicker.appendChild(b);
  });
  document.getElementById('btn-chat-emoji').addEventListener('click', () => { $chatEmojiPicker.hidden = !$chatEmojiPicker.hidden; });

  socket.on('chat', (m) => {
    // Only render live if we're already showing this room's log; otherwise
    // openChat() will pull the full history (including this message).
    if (_chatLoadedRoom === currentRoomCode) appendChatMessage(m);
    const mine = m.playerId && myPlayerId && m.playerId === myPlayerId;
    if ($chatPanel.hidden && !mine) {
      setChatUnread(_chatUnread + 1);
      Sound.play('emote');
    }
  });

  // ── Manage Players Modal ───────────────────────────────────────────────────

  function updateManagePlayersButton() {
    if ($btnManagePlayers && isHost && $gameScreen.classList.contains('active')) {
      $btnManagePlayers.style.display = 'block';
    } else if ($btnManagePlayers) {
      $btnManagePlayers.style.display = 'none';
    }
    updateGodButtons();
  }

  function renderManagePlayerList() {
    $managePlayerList.innerHTML = '';

    // Build a quick set of which player IDs are in the active game
    // (game.js state.players has them in game-turn order)
    const gamePlayerIds = new Set((Game.state?.players || []).map(p => p.id));

    players.forEach(p => {
      const li = document.createElement('li');
      li.className = 'manage-player-item';

      li.appendChild(makeAvatarEl(p, 0));

      const infoWrap = document.createElement('div');
      infoWrap.className = 'manage-player-info';

      const name = document.createElement('span');
      name.className = 'manage-player-name';
      name.textContent = p.nickname;
      if (!p.connected) name.style.opacity = '0.45';
      infoWrap.appendChild(name);

      if (!p.connected) {
        const offTag = document.createElement('span');
        offTag.className = 'manage-player-status';
        offTag.textContent = 'Disconnected';
        infoWrap.appendChild(offTag);
      }
      li.appendChild(infoWrap);

      if (p.id === hostId) {
        const badge = document.createElement('span');
        badge.className = 'host-badge';
        badge.textContent = 'HOST';
        li.appendChild(badge);
      } else if (isHost) {
        // Host can kick any non-host player at any time
        const kickBtn = document.createElement('button');
        kickBtn.className = 'btn-kick';
        kickBtn.textContent = '✕ Kick';
        kickBtn.title = p.connected ? 'Kick this player from the game' : 'Remove disconnected player';
        kickBtn.addEventListener('click', () => {
          const msg = p.connected
            ? `Kick ${p.nickname} from the game? This cannot be undone.`
            : `Remove disconnected player ${p.nickname}?`;
          if (confirm(msg)) {
            socket.emit('kick_player', { roomCode: currentRoomCode, targetPlayerId: p.id });
            $manageModal.style.display = 'none';
          }
        });
        li.appendChild(kickBtn);
      }

      $managePlayerList.appendChild(li);
    });
  }

  if ($btnManagePlayers) {
    $btnManagePlayers.addEventListener('click', () => {
      renderManagePlayerList();
      $manageModal.style.display = 'flex';
    });
  }

  if ($btnCloseManage) {
    $btnCloseManage.addEventListener('click', () => {
      $manageModal.style.display = 'none';
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ── Appearance: table design (New / Original) + card style ─────────────────
  // Per-player local preference — no server changes needed.
  // ═══════════════════════════════════════════════════════════════════════════
  const $cardStyleModal = document.getElementById('card-style-modal');
  const $btnCardStyle = document.getElementById('btn-card-style');
  const $btnCloseCardStyle = document.getElementById('btn-close-card-style');

  function updateCardStyleUI() {
    if (!$cardStyleModal) return;
    const current = (typeof getCardVariant === 'function') ? getCardVariant() : 'holo';
    const design = Renderer.getDesign();
    $cardStyleModal.querySelectorAll('.card-style-option[data-variant]').forEach(opt => {
      opt.classList.toggle('card-style-option--active', opt.dataset.variant === current);
    });
    $cardStyleModal.querySelectorAll('.card-style-option[data-design]').forEach(opt => {
      opt.classList.toggle('card-style-option--active', opt.dataset.design === design);
    });
  }

  if ($btnCardStyle) {
    $btnCardStyle.addEventListener('click', () => {
      updateCardStyleUI();
      $cardStyleModal.style.display = 'flex';
    });
  }

  if ($btnCloseCardStyle) {
    $btnCloseCardStyle.addEventListener('click', () => {
      $cardStyleModal.style.display = 'none';
    });
  }

  if ($cardStyleModal) {
    const VARIANT_NAMES = { holo: 'Holo', classic: 'Classic UNO' };
    $cardStyleModal.querySelectorAll('.card-style-option[data-variant]').forEach(opt => {
      opt.addEventListener('click', () => {
        const variant = opt.dataset.variant;
        if (typeof setCardVariant === 'function') setCardVariant(variant);
        updateCardStyleUI();
        showToast(`🎴 ${VARIANT_NAMES[variant] || 'Holo'} cards activated!`);
        $cardStyleModal.style.display = 'none';
      });
    });
    $cardStyleModal.querySelectorAll('.card-style-option[data-design]').forEach(opt => {
      opt.addEventListener('click', () => {
        const design = opt.dataset.design;
        Renderer.setDesign(design);
        updateCardStyleUI();
        showToast(design === 'original' ? '🎨 Original table design' : '🎨 New table design activated!');
        $cardStyleModal.style.display = 'none';
      });
    });
  }

  // ── New UI prompt (shown once per server update to every player) ───────────
  // Bump UI_PROMPT_VERSION when you ship an update and want everyone to see
  // the "Try new UI / Old UI" popup again.
  const UI_PROMPT_VERSION = '2026-12-14-new-ui';
  const UI_PROMPT_KEY = 'uno_ui_prompt_seen';
  const $newUiPrompt = document.getElementById('new-ui-prompt-modal');
  const $btnTryNewUi = document.getElementById('btn-try-new-ui');
  const $btnKeepOldUi = document.getElementById('btn-keep-old-ui');

  function hasSeenUiPrompt() {
    try { return localStorage.getItem(UI_PROMPT_KEY) === UI_PROMPT_VERSION; }
    catch (e) { return true; }
  }
  function markUiPromptSeen() {
    try { localStorage.setItem(UI_PROMPT_KEY, UI_PROMPT_VERSION); } catch (e) { /* blocked */ }
  }
  function maybeShowNewUiPrompt() {
    if (!$newUiPrompt || hasSeenUiPrompt()) return;
    if (!$gameScreen.classList.contains('active')) return;
    $newUiPrompt.style.display = 'flex';
  }
  function chooseUiDesign(design) {
    if (typeof Renderer !== 'undefined' && Renderer.setDesign) Renderer.setDesign(design);
    markUiPromptSeen();
    if ($newUiPrompt) $newUiPrompt.style.display = 'none';
    if (typeof updateCardStyleUI === 'function') updateCardStyleUI();
    showToast(design === 'original' ? '🎨 Old UI selected' : '🎨 New UI activated — enjoy!');
  }
  if ($btnTryNewUi) $btnTryNewUi.addEventListener('click', () => chooseUiDesign('new'));
  if ($btnKeepOldUi) $btnKeepOldUi.addEventListener('click', () => chooseUiDesign('original'));

  // ── Friends: requests + ranks among people you added ──────────────────────
  const $friendsModal = document.getElementById('friends-modal');
  const $friendsBoard = document.getElementById('friends-board');
  const $friendsRequests = document.getElementById('friends-requests');
  const $friendsAdd = document.getElementById('friends-add');
  const $friendsError = document.getElementById('friends-error');
  const $friendsBadge = document.getElementById('friends-badge');
  const $menuFriends = document.getElementById('menu-friends');
  let _friends = { incoming: [], outgoing: [], board: [] };
  let _friendsTab = 'board';
  let _knownIncoming = null;

  function setFriendBadge(n) {
    if ($friendsBadge) {
      $friendsBadge.hidden = n <= 0;
      $friendsBadge.textContent = n > 9 ? '9+' : String(n);
    }
    const friendsLabel = document.getElementById('menu-friends-label');
    if (friendsLabel) friendsLabel.textContent = n > 0 ? `Friends (${n})` : 'Friends';
  }

  function friendRow(name, meta, buttons) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    const label = document.createElement('span');
    label.className = 'friend-row-name';
    label.textContent = name;
    row.appendChild(label);
    if (meta) {
      const m = document.createElement('span');
      m.className = 'friend-row-meta';
      m.textContent = meta;
      row.appendChild(m);
    }
    buttons.forEach(b => row.appendChild(b));
    return row;
  }

  function friendBtn(text, primary, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn' + (primary ? ' btn-primary' : ' btn-secondary');
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderFriends() {
    if (!$friendsBoard) return;
    const board = _friends.board || [];
    $friendsBoard.innerHTML = '';
    if (board.length < 2) {
      $friendsBoard.innerHTML = '<p class="store-lead">No friends yet. Search a player name and send a request.</p>';
    } else {
      board.forEach((p, i) => {
        const medal = i === 0 ? '🥇 ' : i === 1 ? '🥈 ' : i === 2 ? '🥉 ' : `${i + 1}. `;
        $friendsBoard.appendChild(friendRow(
          medal + p.name + (p.me ? ' (you)' : ''),
          `${p.wins} wins · ${p.weeklyWins} this week`,
          p.me ? [] : [friendBtn('Remove', false, () => friendAction('remove', p.name))],
        ));
      });
    }

    $friendsRequests.innerHTML = '';
    const incoming = _friends.incoming || [];
    const outgoing = _friends.outgoing || [];
    if (!incoming.length && !outgoing.length) {
      $friendsRequests.innerHTML = '<p class="store-lead">No pending requests.</p>';
    }
    incoming.forEach(name => {
      $friendsRequests.appendChild(friendRow(name, 'wants to be friends', [
        friendBtn('Accept', true, () => friendAction('accept', name)),
        friendBtn('Decline', false, () => friendAction('decline', name)),
      ]));
    });
    outgoing.forEach(name => {
      $friendsRequests.appendChild(friendRow(name, 'request sent', [
        friendBtn('Cancel', false, () => friendAction('cancel', name)),
      ]));
    });
  }

  function showFriendsTab(name) {
    _friendsTab = name;
    $friendsModal.querySelectorAll('[data-friends]').forEach(b => {
      b.classList.toggle('store-nav-btn--active', b.dataset.friends === name);
    });
    $friendsBoard.hidden = name !== 'board';
    $friendsRequests.hidden = name !== 'requests';
    $friendsAdd.hidden = name !== 'add';
  }

  async function refreshFriends() {
    if (!isSignedIn()) { setFriendBadge(0); _knownIncoming = null; return; }
    try {
      const res = await fetch('/api/friends', { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      const n = (data.incoming || []).length;
      if (_knownIncoming != null && n > _knownIncoming) showToast('🤝 New friend request');
      _knownIncoming = n;
      _friends = data;
      setFriendBadge(n);
      if ($friendsModal.style.display === 'flex') renderFriends();
    } catch { /* stay quiet — the button still opens the panel */ }
  }

  async function friendAction(action, username) {
    $friendsError.hidden = true;
    try {
      const res = await fetch('/api/friends', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ action, username }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        $friendsError.textContent = data.error || 'Could not do that';
        $friendsError.hidden = false;
        return;
      }
      if (action === 'request') showToast(`Request sent to ${username}`);
      if (action === 'accept') showToast(`You and ${username} are friends`);
      await refreshFriends();
      renderFriends();
    } catch {
      $friendsError.textContent = 'Could not reach the server';
      $friendsError.hidden = false;
    }
  }

  function openFriends() {
    if (!isSignedIn()) return openSignInGate('Sign in to add friends and see how you rank against them.');
    $appMenu.hidden = true;
    $friendsModal.style.display = 'flex';
    showFriendsTab(_friendsTab);
    refreshFriends().then(renderFriends);
  }

  document.getElementById('btn-open-friends').addEventListener('click', openFriends);
  $menuFriends.addEventListener('click', openFriends);
  document.getElementById('btn-close-friends').addEventListener('click', () => {
    $friendsModal.style.display = 'none';
  });
  $friendsModal.querySelector('.store-nav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-friends]');
    if (b) showFriendsTab(b.dataset.friends);
  });

  async function searchFriends() {
    const q = document.getElementById('friends-search').value.trim();
    const box = document.getElementById('friends-search-results');
    $friendsError.hidden = true;
    if (q.length < 2) {
      $friendsError.textContent = 'Type at least 2 letters';
      $friendsError.hidden = false;
      return;
    }
    box.innerHTML = '';
    try {
      const res = await fetch('/api/friends/search?q=' + encodeURIComponent(q), { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        $friendsError.textContent = data.error || 'Search failed';
        $friendsError.hidden = false;
        return;
      }
      if (!data.results.length) {
        box.innerHTML = '<p class="store-lead">No player with that name.</p>';
        return;
      }
      data.results.forEach(r => {
        const buttons = [];
        if (r.state === 'none') buttons.push(friendBtn('Add', true, () => friendAction('request', r.username)));
        else if (r.state === 'incoming') buttons.push(friendBtn('Accept', true, () => friendAction('accept', r.username)));
        else buttons.push(friendBtn(r.state === 'friend' ? 'Friends' : 'Sent', false, () => {}));
        if (r.state === 'friend' || r.state === 'outgoing') buttons[0].disabled = true;
        box.appendChild(friendRow(r.username, '', buttons));
      });
    } catch {
      $friendsError.textContent = 'Search failed';
      $friendsError.hidden = false;
    }
  }
  document.getElementById('btn-friends-search').addEventListener('click', searchFriends);
  document.getElementById('friends-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); searchFriends(); }
  });
  setInterval(() => {
    if (isSignedIn() && document.visibilityState === 'visible') refreshFriends();
  }, 45000);

  // ── Global chat (everyone on the site; room chat stays at the table) ──────
  const $globalChat = document.getElementById('global-chat');
  const $globalMessages = document.getElementById('global-chat-messages');
  const $globalInput = document.getElementById('global-chat-input');
  const $globalUnread = document.getElementById('global-chat-unread');
  const $menuGlobal = document.getElementById('menu-global-chat');
  let _globalReady = false;
  let _globalPending = [];
  let _globalUnread = 0;

  function myChatName() {
    if (authUser && authUser.username) return authUser.username;
    const nick = document.getElementById('nickname');
    return (nick && nick.value.trim()) || 'Player';
  }
  function setGlobalUnread(n) {
    _globalUnread = n;
    if ($globalUnread) {
      $globalUnread.hidden = n <= 0;
      $globalUnread.textContent = n > 9 ? '9+' : String(n);
    }
    const chatLabel = document.getElementById('menu-global-label');
    if (chatLabel) chatLabel.textContent = n > 0 ? `Global chat (${n > 9 ? '9+' : n})` : 'Global chat';
  }
  function appendGlobal(m) {
    const empty = $globalMessages.querySelector('.chat-empty');
    if (empty) empty.remove();
    const row = document.createElement('div');
    const mine = m.from && m.from === socket.id;
    row.className = 'chat-msg' + (mine ? ' chat-msg--me' : '');
    row.innerHTML = `<span class="chat-msg-name">${escapeHtml(m.nickname)}</span><span class="chat-msg-text">${escapeHtml(m.text)}</span>`;
    $globalMessages.appendChild(row);
    $globalMessages.scrollTop = $globalMessages.scrollHeight;
  }
  function renderGlobalHistory(messages) {
    $globalMessages.innerHTML = '';
    if (!messages.length) {
      $globalMessages.innerHTML = '<p class="chat-empty">No messages yet — say hi.</p>';
      return;
    }
    messages.forEach(appendGlobal);
  }
  function loadGlobalChat() {
    _globalReady = false;
    socket.emit('global_chat_history', (res) => {
      const messages = (res && res.messages) || [];
      _globalReady = true;
      renderGlobalHistory(messages);
      const seen = new Set(messages.map(m => m.ts + '|' + m.text));
      _globalPending.forEach(m => { if (!seen.has(m.ts + '|' + m.text)) appendGlobal(m); });
      _globalPending = [];
    });
  }
  function openGlobalChat() {
    $appMenu.hidden = true;
    $globalChat.hidden = false;
    setGlobalUnread(0);
    if (!_globalReady) loadGlobalChat();
    setTimeout(() => $globalInput.focus(), 50);
  }
  function sendGlobalChat() {
    const text = ($globalInput.value || '').trim();
    if (!text) return;
    socket.emit('send_global_chat', { text, nickname: myChatName() });
    $globalInput.value = '';
  }
  document.getElementById('btn-open-global-chat').addEventListener('click', () => {
    if ($globalChat.hidden) openGlobalChat(); else $globalChat.hidden = true;
  });
  $menuGlobal.addEventListener('click', openGlobalChat);
  document.getElementById('btn-close-global-chat').addEventListener('click', () => { $globalChat.hidden = true; });
  document.getElementById('btn-global-chat-send').addEventListener('click', sendGlobalChat);
  $globalInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendGlobalChat(); }
  });
  if (socket.connected) loadGlobalChat();
  socket.on('global_chat', (m) => {
    if (!_globalReady) { _globalPending.push(m); return; }
    appendGlobal(m);
    const mine = m.from && m.from === socket.id;
    if ($globalChat.hidden && !mine) setGlobalUnread(_globalUnread + 1);
  });
  socket.on('connect', loadGlobalChat);
})();
