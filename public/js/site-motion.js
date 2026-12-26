/* ═══════════════════════════════════════════════════════════════
   Playunofree — site motion engine ("Kinetic")
   One small dependency-free script for every marketing/content page:
   nav behaviour, scroll reveals, split-word headlines, count-ups,
   pointer tilt/spotlight, magnetic buttons, hero card fan + parallax,
   the 20-seat orbit, cursor light and scroll progress.
   Without JS, or with prefers-reduced-motion, everything renders in
   its final, static state (the `motion-ready` class is never added).
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var doc = document.documentElement;
  var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var FINE_POINTER = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  if (!REDUCED && 'IntersectionObserver' in window) doc.classList.add('motion-ready');
  var MOTION = doc.classList.contains('motion-ready');

  /* ── Navigation ─────────────────────────────────────────────── */
  (function nav() {
    var btn = $('#nav-hamburger');
    var menu = $('#nav-menu');
    var bar = $('#site-nav');
    if (btn && menu) {
      var setOpen = function (open) {
        menu.classList.toggle('nav-menu--open', open);
        btn.classList.toggle('is-active', open);
        btn.setAttribute('aria-expanded', String(open));
        document.body.style.overflow = open ? 'hidden' : '';
      };
      btn.addEventListener('click', function () { setOpen(!menu.classList.contains('nav-menu--open')); });
      $$('a', menu).forEach(function (a) { a.addEventListener('click', function () { setOpen(false); }); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
    }

    // Mark the current page's link
    var here = location.pathname.replace(/\/$/, '') || '/';
    $$('.nav-link').forEach(function (a) {
      var p = a.getAttribute('href');
      if (p === here || (p !== '/' && p !== '/play' && here.indexOf(p + '/') === 0)) a.setAttribute('aria-current', 'page');
    });

    // Sliding hover pill behind nav links (desktop)
    if (menu && FINE_POINTER) {
      var pill = document.createElement('span');
      pill.className = 'nav-pill';
      pill.setAttribute('aria-hidden', 'true');
      menu.insertBefore(pill, menu.firstChild);
      $$('.nav-link', menu).forEach(function (link) {
        link.addEventListener('mouseenter', function () {
          pill.style.width = link.offsetWidth + 'px';
          pill.style.transform = 'translateX(' + link.offsetLeft + 'px)';
          pill.style.opacity = '1';
        });
      });
      menu.addEventListener('mouseleave', function () { pill.style.opacity = '0'; });
    }

    // Scroll state + progress bar
    var progress = $('.scroll-progress');
    var ticking = false;
    var onScroll = function () {
      ticking = false;
      var y = window.scrollY;
      if (bar) bar.classList.toggle('nav-scrolled', y > 40);
      if (progress) {
        var max = document.documentElement.scrollHeight - window.innerHeight;
        progress.style.setProperty('--progress', max > 0 ? Math.min(y / max, 1).toFixed(4) : 0);
      }
    };
    window.addEventListener('scroll', function () {
      if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
    }, { passive: true });
    onScroll();
  })();

  /* ── Split-word headlines ───────────────────────────────────── */
  // Wraps every word in .split-word > span so CSS can rise them in.
  // Walks text nodes so links, <br>, <strong> and gradient spans survive.
  function splitWords(el) {
    if (el.classList.contains('is-split')) return;
    var idx = 0;
    var walk = function (node, inGradient) {
      Array.prototype.slice.call(node.childNodes).forEach(function (child) {
        if (child.nodeType === 3) {
          var parts = child.textContent.split(/(\s+)/);
          var frag = document.createDocumentFragment();
          parts.forEach(function (part) {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); return; }
            var outer = document.createElement('span');
            outer.className = 'split-word';
            var inner = document.createElement('span');
            inner.textContent = part;
            inner.style.setProperty('--wi', idx++);
            if (inGradient) inner.className = 'text-gradient';
            outer.appendChild(inner);
            frag.appendChild(outer);
          });
          node.replaceChild(frag, child);
        } else if (child.nodeType === 1 && child.tagName !== 'BR') {
          var isGrad = child.classList.contains('text-gradient');
          if (isGrad) {
            // Move the gradient onto each word so transforms don't break background-clip
            child.classList.remove('text-gradient');
            child.classList.add('text-gradient-host');
          }
          walk(child, inGradient || isGrad);
        }
      });
    };
    walk(el, false);
    el.classList.add('is-split');
  }

  /* ── Scroll reveal ──────────────────────────────────────────── */
  var revealIO = MOTION ? new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) {
        e.target.classList.add('is-in');
        revealIO.unobserve(e.target);
      }
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }) : null;

  function observe(el) { if (revealIO) revealIO.observe(el); else el.classList.add('is-in'); }

  if (MOTION) {
    // Headlines rise word by word
    $$('.hero-title, .section-title, .final-cta h2, .big-mp-text h2, .content-page h1').forEach(function (el) {
      splitWords(el);
      observe(el);
    });

    // Cards and blocks fade/blur up, staggered among siblings
    var REVEAL = [
      '.section-subtitle', '.section-kicker', '.hero-eyebrow', '.hero-subtitle', '.hero-ctas', '.hero-badges',
      '.proof-stat', '.feature-card', '.step', '.step-connector', '.mode-card', '.device-card', '.devices-stats',
      '.faq-item', '.blog-card', '.cta-banner', '.big-mp-eyebrow', '.big-mp-desc', '.big-mp-list li',
      '.big-mp-text > .btn', '.steps-cta', '.faq-more', '.final-cta p', '.final-cta .btn',
      '.home-article h3', '.content-page h2', '.content-page .page-subtitle', '.rules-table',
      '.author-box', '.footer-col', '.footer-brand', '.guides-more', '.marquee', '.card-404'
    ].join(',');
    $$(REVEAL).forEach(function (el) {
      if (el.hasAttribute('data-reveal')) return;
      el.setAttribute('data-reveal', '');
      // Stagger index = position among revealable siblings
      var i = 0, s = el.previousElementSibling;
      while (s && i < 8) { if (s.matches && s.matches(REVEAL)) i++; s = s.previousElementSibling; }
      el.style.setProperty('--ri', i);
      observe(el);
    });
    // Elements that opt in explicitly
    $$('[data-reveal]:not(.is-in)').forEach(observe);
  }

  /* ── Count-up numbers ───────────────────────────────────────── */
  function countUp(el) {
    var raw = el.textContent.trim();
    var m = raw.match(/^(\D*)(\d+)(\D*)$/);
    if (!m) return;
    var target = parseInt(m[2], 10);
    if (target === 0) return;
    var dur = 1400, t0 = null;
    el.textContent = m[1] + '0' + m[3];
    var step = function (t) {
      if (!t0) t0 = t;
      var p = Math.min((t - t0) / dur, 1);
      var eased = 1 - Math.pow(1 - p, 4);
      el.textContent = m[1] + Math.round(target * eased) + m[3];
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  if (MOTION) {
    var countIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { countUp(e.target); countIO.unobserve(e.target); }
      });
    }, { threshold: 0.6 });
    $$('.proof-number, .orbit-count, [data-count]').forEach(function (el) { countIO.observe(el); });
  }

  /* ── Pointer tilt + spotlight on glass cards ────────────────── */
  if (FINE_POINTER && !REDUCED) {
    $$('.feature-card, .mode-card, .device-card, .blog-card, .step, .proof-stat').forEach(function (card) {
      card.setAttribute('data-tilt', '');
      var raf = null;
      card.addEventListener('pointermove', function (e) {
        if (raf) return;
        raf = requestAnimationFrame(function () {
          raf = null;
          var r = card.getBoundingClientRect();
          var x = (e.clientX - r.left) / r.width;
          var y = (e.clientY - r.top) / r.height;
          card.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
          card.style.setProperty('--my', (y * 100).toFixed(1) + '%');
          card.style.setProperty('--rx', ((0.5 - y) * 7).toFixed(2) + 'deg');
          card.style.setProperty('--ry', ((x - 0.5) * 9).toFixed(2) + 'deg');
          card.classList.add('is-tilting');
        });
      });
      card.addEventListener('pointerleave', function () {
        card.classList.remove('is-tilting');
        card.style.setProperty('--rx', '0deg');
        card.style.setProperty('--ry', '0deg');
      });
    });

    /* Magnetic primary buttons */
    $$('.btn-hero, .nav-cta').forEach(function (btn) {
      btn.addEventListener('pointermove', function (e) {
        var r = btn.getBoundingClientRect();
        var dx = e.clientX - (r.left + r.width / 2);
        var dy = e.clientY - (r.top + r.height / 2);
        btn.style.transform = 'translate(' + (dx * 0.18).toFixed(1) + 'px,' + (dy * 0.3).toFixed(1) + 'px)';
      });
      btn.addEventListener('pointerleave', function () { btn.style.transform = ''; });
    });

    /* Ambient cursor light */
    var light = $('.cursor-light');
    if (light) {
      var lx = -999, ly = -999, cx = lx, cy = ly, lightRaf = null;
      var tick = function () {
        cx += (lx - cx) * 0.12; cy += (ly - cy) * 0.12;
        light.style.setProperty('--cx', cx.toFixed(1) + 'px');
        light.style.setProperty('--cy', cy.toFixed(1) + 'px');
        lightRaf = (Math.abs(lx - cx) + Math.abs(ly - cy) > 0.5) ? requestAnimationFrame(tick) : null;
      };
      window.addEventListener('pointermove', function (e) {
        if (cx === -999) { cx = e.clientX; cy = e.clientY; }
        lx = e.clientX; ly = e.clientY;
        if (!lightRaf) lightRaf = requestAnimationFrame(tick);
      }, { passive: true });
    }
  }

  /* ── Hero: deal the fan, parallax, card glare, idle "pick" ──── */
  (function hero() {
    var heroEl = $('#hero');
    var fan = $('.hero-fan');
    if (!heroEl || !fan) return;
    var inner = $('.hero-fan-inner', fan);
    var cards = $$('.uno-card', fan);

    if (!MOTION) { fan.classList.add('is-dealt'); return; }
    // Deal once fonts/layout settle so the first frame isn't janky
    setTimeout(function () { fan.classList.add('is-dealt'); }, 250);

    // Idle: lift one card at a time, like a player deciding
    var pickIdx = 0, pickTimer = null;
    var cycle = function () {
      cards.forEach(function (c) { c.classList.remove('is-picked'); });
      cards[pickIdx % cards.length].classList.add('is-picked');
      pickIdx++;
    };
    var startPick = function () { if (!pickTimer) pickTimer = setInterval(cycle, 1600); };
    var stopPick = function () { clearInterval(pickTimer); pickTimer = null; cards.forEach(function (c) { c.classList.remove('is-picked'); }); };
    setTimeout(startPick, 1600);
    fan.addEventListener('pointerenter', stopPick);
    fan.addEventListener('pointerleave', startPick);

    // Pause idle work when the hero is off screen
    new IntersectionObserver(function (entries) {
      entries[0].isIntersecting ? startPick() : stopPick();
    }).observe(heroEl);

    if (!FINE_POINTER) return;
    var floats = $$('.hero-float', heroEl);
    var raf = null;
    heroEl.addEventListener('pointermove', function (e) {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = null;
        var r = heroEl.getBoundingClientRect();
        var nx = (e.clientX - r.left) / r.width - 0.5;
        var ny = (e.clientY - r.top) / r.height - 0.5;
        if (inner) { inner.style.setProperty('--tx', nx.toFixed(3)); inner.style.setProperty('--ty', ny.toFixed(3)); }
        floats.forEach(function (f) { f.style.setProperty('--px', (-nx).toFixed(3)); f.style.setProperty('--py', (-ny).toFixed(3)); });
        cards.forEach(function (c) {
          var cr = c.getBoundingClientRect();
          c.style.setProperty('--gx', (((e.clientX - cr.left) / cr.width) * 100).toFixed(0) + '%');
          c.style.setProperty('--gy', (((e.clientY - cr.top) / cr.height) * 100).toFixed(0) + '%');
        });
      });
    });
    heroEl.addEventListener('pointerleave', function () {
      if (inner) { inner.style.setProperty('--tx', 0); inner.style.setProperty('--ty', 0); }
    });
  })();

  /* ── 20-seat orbit: seats pop in, turn indicator travels round ─ */
  (function orbit() {
    var o = $('.orbit');
    if (!o) return;
    var seats = $$('.orbit-seat', o);
    if (!MOTION) { o.classList.add('is-in'); return; }
    var turn = 0, timer = null;
    var io = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) {
        o.classList.add('is-in');
        if (!timer) timer = setInterval(function () {
          seats.forEach(function (s) { s.classList.remove('is-turn'); });
          seats[turn % seats.length].classList.add('is-turn');
          turn++;
        }, 650);
      } else if (timer) { clearInterval(timer); timer = null; }
    }, { threshold: 0.3 });
    io.observe(o);
  })();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(function () {});
    });
  }
})();
