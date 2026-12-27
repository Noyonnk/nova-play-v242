// NOVA PLAY — Multi-OTT Flagship Engine (v248)
// Live 1-tap FULL transformation across Netflix, JioHotstar, Amazon Prime Video, and Apple TV+
// Syncs: Brand logo wordmark, Hero CTA labels & mobile hero poster/backdrop, 16:9 vs 2:3 cards everywhere,
// JioHotstar Left Collapsible Sidebar, and Smart TV D-Pad Spatial Navigation

(function () {
  const STORAGE_KEY = 'nova_ott_theme_v1';
  const TV_MODE_KEY = 'nova_tv_mode_v1';
  const VALID_THEMES = ['netflix', 'hotstar', 'prime', 'appletv'];

  const THEME_META = {
    netflix: {
      id: 'netflix',
      name: 'Netflix',
      sub: 'Red Charcoal • Framed Hero • 2:3',
      dot: '#E50914',
      themeColor: '#141414',
      landscapeCards: false,
      playCta: 'Play',
      wordLeft: 'NOVA',
      wordRight: 'PLAY',
      suffix: ''
    },
    hotstar: {
      id: 'hotstar',
      name: 'JioHotstar',
      sub: 'Full-Bleed • Blue Rail • Studio Tiles',
      dot: '#1D84FF',
      themeColor: '#0F1014',
      landscapeCards: false,
      playCta: 'Watch Now',
      wordLeft: 'NOVA',
      wordRight: '★',
      suffix: ''
    },
    prime: {
      id: 'prime',
      name: 'Prime Video',
      sub: '16:9 Grid Everywhere • X-Ray Player',
      dot: '#00A8E1',
      themeColor: '#00050D',
      landscapeCards: true,
      playCta: 'Play',
      wordLeft: 'nova',
      wordRight: ' play',
      suffix: ''
    },
    appletv: {
      id: 'appletv',
      name: 'Apple TV+',
      sub: 'Obsidian 16:9 • Glass Capsule Player',
      dot: '#FFFFFF',
      themeColor: '#09090B',
      landscapeCards: true,
      playCta: 'Play',
      wordLeft: 'NOVA',
      wordRight: '',
      suffix: 'tv+'
    }
  };

  function resolveInitialTheme() {
    try {
      const u = new URL(window.location.href);
      const qTheme = (u.searchParams.get('theme') || '').trim().toLowerCase();
      if (VALID_THEMES.includes(qTheme)) {
        localStorage.setItem(STORAGE_KEY, qTheme);
        return qTheme;
      }
    } catch {}
    try {
      const saved = (localStorage.getItem(STORAGE_KEY) || '').trim().toLowerCase();
      if (VALID_THEMES.includes(saved)) return saved;
    } catch {}
    return 'netflix';
  }

  function syncBrandAndHeroCopy(themeId) {
    const meta = THEME_META[themeId] || THEME_META.netflix;
    // Update navbar wordmark to match active OTT identity
    document.querySelectorAll('.nova-text-reflex-red').forEach(el => {
      el.textContent = meta.wordLeft;
    });
    document.querySelectorAll('.nova-text-reflex-white').forEach(el => {
      el.textContent = meta.wordRight;
      let suf = el.parentElement?.querySelector('.ott-brand-suffix');
      if (!suf && el.parentElement) {
        suf = document.createElement('span');
        suf.className = 'ott-brand-suffix';
        el.parentElement.appendChild(suf);
      }
      if (suf) suf.textContent = meta.suffix || '';
    });

    // Update Hero Play CTA copy (Watch Now for JioHotstar, Play for others)
    document.querySelectorAll('.ott-hero-play-label').forEach(el => {
      el.textContent = meta.playCta;
    });
    const deskPlaySpan = document.querySelector('#heroPlayBtn span:last-child');
    if (deskPlaySpan && !deskPlaySpan.classList.contains('material-symbols-outlined')) {
      deskPlaySpan.textContent = meta.playCta;
    }

    // Swap mobile hero background between 2:3 vertical poster and 16:9 widescreen still (Prime Video)
    const mobHero = document.getElementById('heroMobilePoster');
    if (mobHero) {
      const pBg = mobHero.getAttribute('data-poster-bg');
      const bBg = mobHero.getAttribute('data-backdrop-bg');
      if (pBg || bBg) {
        const chosen = themeId === 'prime' ? (bBg || pBg) : (pBg || bBg);
        mobHero.style.backgroundImage = `url("${chosen}")`;
      }
    }
  }

  // Swap ALL card images between 2:3 poster (Netflix/Hotstar) and 16:9 widescreen backdrop (Prime/Apple TV+)
  function syncCardArtworkForTheme(themeId) {
    const useLandscape = Boolean(THEME_META[themeId]?.landscapeCards);
    document.querySelectorAll('img[data-poster-src][data-backdrop-src]').forEach(img => {
      const poster = img.getAttribute('data-poster-src') || '';
      const backdrop = img.getAttribute('data-backdrop-src') || '';
      const desired = useLandscape ? (backdrop || poster) : (poster || backdrop);
      if (poster && !img.dataset.ottFallbackBound) {
        img.dataset.ottFallbackBound = '1';
        img.addEventListener('error', () => {
          if (poster && img.getAttribute('src') !== poster) {
            img.setAttribute('src', poster);
          }
        });
      }
      if (desired && img.getAttribute('src') !== desired) {
        img.setAttribute('src', desired);
      }
    });
  }

  function applyTheme(themeId, persist = true) {
    const t = VALID_THEMES.includes(themeId) ? themeId : 'netflix';
    document.documentElement.dataset.ottTheme = t;
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, t); } catch {}
    }
    const meta = THEME_META[t];
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc && meta) tc.setAttribute('content', meta.themeColor);

    syncBrandAndHeroCopy(t);
    syncCardArtworkForTheme(t);
    syncSwitcherUI(t);
    if (typeof window.__novaSyncBottomPill === 'function') {
      requestAnimationFrame(() => window.__novaSyncBottomPill());
      setTimeout(() => window.__novaSyncBottomPill(), 120);
    }
    window.dispatchEvent(new CustomEvent('nova:ott-theme-change', { detail: { theme: t, meta } }));
    return t;
  }

  function syncSwitcherUI(themeId) {
    const meta = THEME_META[themeId] || THEME_META.netflix;
    const dot = document.getElementById('ottSwitcherDot');
    const lbl = document.getElementById('ottSwitcherLabel');
    if (dot) dot.style.background = meta.dot;
    if (lbl) lbl.textContent = meta.name;
    document.querySelectorAll('.ott-sw-opt[data-set-ott]').forEach(btn => {
      const isAct = btn.getAttribute('data-set-ott') === themeId;
      btn.classList.toggle('active', isAct);
      const chk = btn.querySelector('.ott-sw-check');
      if (chk) chk.style.opacity = isAct ? '1' : '0';
    });
  }

  function setTvMode(enabled) {
    const on = Boolean(enabled);
    document.documentElement.classList.toggle('ott-tv-mode', on);
    try { localStorage.setItem(TV_MODE_KEY, on ? '1' : '0'); } catch {}
    const tvBtn = document.getElementById('ottTvModeToggle');
    if (tvBtn) {
      tvBtn.textContent = on ? 'TV D-Pad Focus: ON' : 'TV D-Pad Focus: Auto';
      tvBtn.style.borderColor = on ? 'var(--ott-accent)' : 'rgba(255,255,255,0.14)';
    }
  }

  function mountHotstarSidebar() {
    if (document.getElementById('ottHotstarSidebar')) return;
    const path = (window.location.pathname || '/').toLowerCase();
    const isHome = path === '/' || path.endsWith('/index.html');
    const isLive = path.includes('livetv');
    const isActors = path.includes('actor');

    const aside = document.createElement('aside');
    aside.id = 'ottHotstarSidebar';
    aside.setAttribute('aria-label', 'JioHotstar Navigation');
    aside.innerHTML = `
      <a href="./" class="flex items-center gap-3 px-2.5 py-2 mb-5 no-underline">
        <span class="w-8 h-8 rounded-lg flex items-center justify-center font-black text-lg text-white shrink-0" style="background:linear-gradient(135deg,#1D84FF,#084CC2);box-shadow:0 0 16px rgba(29,132,255,0.5);">N</span>
        <span class="ott-hs-label font-extrabold text-base tracking-wider text-white">NOVA★</span>
      </a>
      <nav class="flex flex-col gap-1.5 w-full flex-1">
        <a href="./" class="ott-hs-item ${isHome ? 'active' : ''}" data-hs-action="home">
          <span class="material-symbols-outlined text-[22px] shrink-0">home</span>
          <span class="ott-hs-label">Home</span>
        </a>
        <button type="button" class="ott-hs-item" data-hs-action="search">
          <span class="material-symbols-outlined text-[22px] shrink-0">search</span>
          <span class="ott-hs-label">Search</span>
        </button>
        <button type="button" class="ott-hs-item" data-hs-action="series">
          <span class="material-symbols-outlined text-[22px] shrink-0">tv</span>
          <span class="ott-hs-label">TV Shows</span>
        </button>
        <button type="button" class="ott-hs-item" data-hs-action="movie">
          <span class="material-symbols-outlined text-[22px] shrink-0">movie</span>
          <span class="ott-hs-label">Movies</span>
        </button>
        <button type="button" class="ott-hs-item" data-hs-action="anime">
          <span class="material-symbols-outlined text-[22px] shrink-0">animation</span>
          <span class="ott-hs-label">Anime</span>
        </button>
        <a href="livetv" class="ott-hs-item ${isLive ? 'active' : ''}">
          <span class="material-symbols-outlined text-[22px] shrink-0">live_tv</span>
          <span class="ott-hs-label">Live TV</span>
        </a>
        <button type="button" class="ott-hs-item" data-hs-action="mylist">
          <span class="material-symbols-outlined text-[22px] shrink-0">bookmark</span>
          <span class="ott-hs-label">My Space</span>
        </button>
        <a href="actors" class="ott-hs-item ${isActors ? 'active' : ''}">
          <span class="material-symbols-outlined text-[22px] shrink-0">recent_actors</span>
          <span class="ott-hs-label">Actors</span>
        </a>
      </nav>
    `;

    aside.querySelectorAll('[data-hs-action]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const act = btn.getAttribute('data-hs-action');
        if (act === 'home') return;
        e.preventDefault();
        if (act === 'search') {
          const inp = document.getElementById('searchInput') || document.querySelector('input[name="q"]');
          if (inp) { inp.focus(); inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
          else window.location.href = './#searchInput';
        } else if (act === 'series' || act === 'movie') {
          const targetNav = document.querySelector(`[data-nav-main-type="${act}"]`);
          if (targetNav) targetNav.click();
          else window.location.href = './#library';
        } else if (act === 'anime') {
          const pill = document.querySelector('#categoryPills button[data-cat="Anime"]') ||
            Array.from(document.querySelectorAll('#categoryPills button')).find(b => /anime/i.test(b.textContent || ''));
          if (pill) { pill.click(); document.getElementById('library')?.scrollIntoView({ behavior: 'smooth' }); }
          else window.location.href = './?q=Anime';
        } else if (act === 'mylist') {
          const wl = document.getElementById('watchlistFilterBtn') || document.getElementById('desktopMyListNav');
          if (wl) wl.click();
          else window.location.href = './?watchlist=1';
        }
      });
    });

    document.body.appendChild(aside);
  }

  function mountOttSwitcher() {
    if (document.getElementById('ottThemeSwitcherWrap')) return;
    const wrap = document.createElement('div');
    wrap.id = 'ottThemeSwitcherWrap';
    wrap.innerHTML = `
      <div id="ottSwitcherMenu" hidden role="menu" aria-label="Choose OTT UI Style">
        <div class="flex items-center justify-between px-2 pb-2 mb-1.5 border-b border-white/10">
          <span class="text-[11px] font-extrabold uppercase tracking-wider text-white/75">Switch Full OTT UI</span>
          <button id="ottSwitcherClose" type="button" class="text-white/60 hover:text-white text-xs cursor-pointer bg-transparent border-0">✕</button>
        </div>
        <div class="flex flex-col gap-1">
          ${VALID_THEMES.map(id => {
            const m = THEME_META[id];
            return `
              <button type="button" class="ott-sw-opt" data-set-ott="${id}">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="w-3 h-3 rounded-full shrink-0 border border-white/30" style="background:${m.dot}"></span>
                  <span class="min-w-0">
                    <span class="block text-xs font-extrabold text-white leading-tight">${m.name}</span>
                    <span class="block text-[10px] text-white/60 leading-tight mt-0.5 truncate">${m.sub}</span>
                  </span>
                </span>
                <span class="ott-sw-check text-xs font-black text-white" style="opacity:0">✓</span>
              </button>
            `;
          }).join('')}
        </div>
        <div class="mt-2 pt-2 border-t border-white/10">
          <button id="ottTvModeToggle" type="button" class="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-white/85 bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 cursor-pointer transition-colors">
            TV D-Pad Focus: Auto
          </button>
        </div>
      </div>
      <button id="ottSwitcherTrigger" type="button" aria-label="Switch OTT Design Theme" title="Switch Full OTT UI & Player">
        <span id="ottSwitcherDot" class="w-2.5 h-2.5 rounded-full border border-white/40"></span>
        <span id="ottSwitcherLabel">Netflix</span>
        <span class="material-symbols-outlined text-[15px] opacity-80">tune</span>
      </button>
    `;

    document.body.appendChild(wrap);

    const trigger = document.getElementById('ottSwitcherTrigger');
    const menu = document.getElementById('ottSwitcherMenu');
    const closeBtn = document.getElementById('ottSwitcherClose');
    const tvToggle = document.getElementById('ottTvModeToggle');

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.hidden = true;
    });
    wrap.querySelectorAll('[data-set-ott]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applyTheme(btn.getAttribute('data-set-ott'));
        menu.hidden = true;
      });
    });
    tvToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = !document.documentElement.classList.contains('ott-tv-mode');
      setTvMode(next);
    });
    document.addEventListener('click', (e) => {
      if (!menu.hidden && !wrap.contains(e.target)) menu.hidden = true;
    });

    syncSwitcherUI(document.documentElement.dataset.ottTheme || 'netflix');
    try {
      if (localStorage.getItem(TV_MODE_KEY) === '1' || window.innerWidth >= 1600) {
        setTvMode(true);
      }
    } catch {}
  }

  // ==================== SMART TV / ANDROID TV D-PAD SPATIAL NAVIGATION ====================
  function setupTvSpatialNavigation() {
    const isFocusable = (el) => {
      if (!el || el.disabled || el.hidden) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 12 && rect.height > 12;
    };

    document.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.isContentEditable) return;
      const activeVideo = document.getElementById('novaInlineVideo');
      if (activeVideo && !activeVideo.hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !document.documentElement.classList.contains('ott-tv-mode')) {
        return;
      }
      const isTvLike = document.documentElement.classList.contains('ott-tv-mode') || window.innerWidth >= 1600 || /tv|smart-tv|googletv|android tv|tizen|webos|appletv|firetv/i.test(navigator.userAgent || '');
      if (!isTvLike) return;

      const candidates = Array.from(document.querySelectorAll('a[href], button:not([disabled]), [role="button"], select')).filter(isFocusable);
      if (!candidates.length) return;

      const cur = document.activeElement && isFocusable(document.activeElement) ? document.activeElement : null;
      if (!cur) {
        e.preventDefault();
        candidates[0].focus({ preventScroll: false });
        return;
      }

      const cr = cur.getBoundingClientRect();
      const cx = cr.left + cr.width / 2;
      const cy = cr.top + cr.height / 2;
      let best = null;
      let bestScore = Infinity;

      for (const el of candidates) {
        if (el === cur) continue;
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const dx = x - cx;
        const dy = y - cy;

        if (e.key === 'ArrowRight' && dx <= 12) continue;
        if (e.key === 'ArrowLeft' && dx >= -12) continue;
        if (e.key === 'ArrowDown' && dy <= 12) continue;
        if (e.key === 'ArrowUp' && dy >= -12) continue;

        const primary = (e.key === 'ArrowLeft' || e.key === 'ArrowRight') ? Math.abs(dx) : Math.abs(dy);
        const cross = (e.key === 'ArrowLeft' || e.key === 'ArrowRight') ? Math.abs(dy) : Math.abs(dx);
        const score = primary + cross * 2.4;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }

      if (best) {
        e.preventDefault();
        best.focus({ preventScroll: true });
        best.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    });
  }

  function observeDynamicCards() {
    let rafId = 0;
    const mo = new MutationObserver(() => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const t = document.documentElement.dataset.ottTheme || 'netflix';
        syncCardArtworkForTheme(t);
        const cta = THEME_META[t]?.playCta || 'Play';
        document.querySelectorAll('.ott-hero-play-label').forEach(el => {
          if (el.textContent !== cta) el.textContent = cta;
        });
      });
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  window.NovaOTT = {
    getTheme: () => document.documentElement.dataset.ottTheme || 'netflix',
    setTheme: (t) => applyTheme(t, true),
    themes: THEME_META,
    syncCards: () => syncCardArtworkForTheme(document.documentElement.dataset.ottTheme || 'netflix')
  };

  const initialTheme = resolveInitialTheme();
  document.documentElement.dataset.ottTheme = initialTheme;

  const boot = () => {
    applyTheme(initialTheme, false);
    mountHotstarSidebar();
    mountOttSwitcher();
    setupTvSpatialNavigation();
    observeDynamicCards();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
