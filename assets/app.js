import { supabase, fetchAllRows } from './supabase.js?v=v246';
window.__novaAppLoaded = true;

function novaSlugify(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'title';
}
const watchUrlFor = (v) => `/watch/${novaSlugify(v?.title || v?.id || 'title')}`;
const actorUrlFor = (a) => `/actor/${novaSlugify(a?.name || a?.id || 'actor')}`;

const $ = id => document.getElementById(id);

const grid = $('videoGrid');
const search = $('searchInput');
const filter = $('categoryFilter');
const empty = $('emptyState');
const sortSelect = $('sortSelect');
const categoryPills = $('categoryPills');
const movieSubPills = $('movieSubPills');
const paginationBar = $('paginationBar');

let videos = [];
let slugToVideoMap = new Map();
const prewarmedWatchKeys = new Map(); // `${mediaType}:${tmdbId}:${s}:${e}` -> ts
let heroPrewarmTimer = null;

function rebuildSlugVideoIndex() {
  slugToVideoMap = new Map();
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    if (!v) continue;
    const s = novaSlugify(v.title || v.id || '');
    if (s && !slugToVideoMap.has(s)) {
      slugToVideoMap.set(s, v);
    }
  }
}

function decodeVirtualIdLocal(rawId) {
  const n = Number(rawId);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 20000000) return { mediaType: 'tv', tmdbId: n - 20000000 };
  if (n >= 10000000) return { mediaType: 'movie', tmdbId: n - 10000000 };
  return { mediaType: 'movie', tmdbId: n };
}

function buildWatchHandoffPayload(v) {
  if (!v) return null;
  const decoded = v.tmdb_id && v.media_type
    ? { mediaType: v.media_type === 'tv' ? 'tv' : 'movie', tmdbId: Number(v.tmdb_id) }
    : decodeVirtualIdLocal(v.id);
  if (!decoded || !(decoded.tmdbId > 0)) return null;

  let s = 1;
  let e = 1;
  if (decoded.mediaType === 'tv' && v.id) {
    try {
      const mem = JSON.parse(localStorage.getItem(`nova_ep_resume_${v.id}`) || 'null');
      if (mem?.s >= 1) s = Number(mem.s);
      if (mem?.e >= 1) e = Number(mem.e);
    } catch {}
  }

  const catLow = String(v.category || '').toLowerCase();
  const isAnime = /\banime\b/.test(catLow);
  const isAnimation = isAnime || /animation|cartoon/.test(catLow);
  let origLang = '';
  if (/\bbollywood\b|\bbollywood hindi\b/.test(catLow)) origLang = 'hi';
  else if (/\bbangla\b|\bbengali\b/.test(catLow)) origLang = 'bn';
  else if (/\bhollywood\b|\benglish \(hollywood\)/.test(catLow)) origLang = 'en';

  return {
    slug: novaSlugify(v.title || v.id || ''),
    virtualId: Number(v.id || 0),
    mediaType: decoded.mediaType,
    tmdbId: decoded.tmdbId,
    s,
    e,
    title: String(v.title || '').slice(0, 120),
    year: String(getVideoYear(v) || '').slice(0, 8),
    origLang,
    isAnime,
    isAnimation,
    ts: Date.now()
  };
}

function saveQuickWatchHandoff(v) {
  try {
    const payload = buildWatchHandoffPayload(v);
    if (!payload) return null;
    sessionStorage.setItem('nova_quick_watch_handoff', JSON.stringify(payload));
    return payload;
  } catch {
    return null;
  }
}

function prewarmTitleForWatch(v) {
  try {
    if (!v || v.is_temporarily_down || v.is_coming_soon) return;
    if (navigator.connection && navigator.connection.saveData) return;
    const payload = buildWatchHandoffPayload(v);
    if (!payload) return;
    const key = `${payload.mediaType}:${payload.tmdbId}:${payload.s}:${payload.e}`;
    const prevTs = prewarmedWatchKeys.get(key) || 0;
    if (Date.now() - prevTs < 4 * 60 * 1000) return;
    prewarmedWatchKeys.set(key, Date.now());
    if (prewarmedWatchKeys.size > 60) {
      const oldest = prewarmedWatchKeys.keys().next().value;
      if (oldest) prewarmedWatchKeys.delete(oldest);
    }

    const qs = new URLSearchParams({
      type: payload.mediaType,
      id: String(payload.tmdbId),
      s: String(payload.s),
      e: String(payload.e)
    });
    if (payload.title) qs.set('title', payload.title);
    if (payload.year) qs.set('year', payload.year);
    if (payload.origLang) qs.set('origLang', payload.origLang);
    if (payload.isAnime) qs.set('isAnime', '1');
    if (payload.isAnimation) qs.set('isAnimation', '1');

    fetch(`/api/prewarm-stream?${qs.toString()}`, { keepalive: true }).catch(() => {});
  } catch {}
}

let actorsList = [];
let videoActorsMap = new Map();
let seriesVideoIds = new Set();
let seriesStreamVideoIds = new Set();
let mainSectionType = 'all'; // 'all' (Latest Released default) | 'movie' | 'series'
let selectedMovieSubCat = 'all'; // 'all' (ALL default) or one of MOVIE_SUB_CATEGORIES
let slideIndex = 0;
let heroTimer = null;
let heroTouchStart = 0;
let comingTimer = null;
let viewMode = 'grid'; // 'grid' | 'list'
let watchlistOnly = false;
let currentPage = 1;
const PAGE_SIZE = 24;

const SECTION_MARKERS = ['Movies', 'Movie', 'TV Web Series', 'Web Series', 'Series'];
const MOVIE_SUB_CATEGORIES = [
  'DC, Marvel or Superhero',
  'Oscar Winning Movies',
  'Bollywood Hindi',
  'Bangla',
  'English (Hollywood)',
  'Tamil',
  'Telugu',
  'Malayalam',
  'Kannada',
  'Korean',
  'Japanese & Chinese',
  'Turkish',
  'Spanish',
  'Dual Audio',
  'Hindi Dubbed',
  'HEVC Collection',
  'Tv & Web Series',
  'Pakistani Movies',
  'TV Show',
  'Others'
];
const PROTECTED_COMMA_CAT = 'DC, Marvel or Superhero';
const PROTECTED_PLACEHOLDER = '__DC_MARVEL_SUPERHERO__';

function parseVideoTokens(rawCat) {
  return String(rawCat || '')
    .replace(/DC,\s*Marvel or Superhero(?:\s*\.\.\.)?/gi, PROTECTED_PLACEHOLDER)
    .split(',')
    .map(s => s.trim().replace(new RegExp(PROTECTED_PLACEHOLDER, 'g'), PROTECTED_COMMA_CAT))
    .filter(Boolean);
}

function parseVideoGenres(rawCat) {
  return parseVideoTokens(rawCat).filter(
    c => !SECTION_MARKERS.some(m => m.toLowerCase() === c.toLowerCase()) && !/^(year|quality|uploader):/i.test(c)
  );
}

function getVideoYear(v) {
  const tokens = parseVideoTokens(v?.category);
  const yrToken = tokens.find(t => /^year:\d{4}$/i.test(t));
  if (yrToken) return yrToken.split(':')[1];
  const m = String(v?.title || '').match(/\b(19\d{2}|20\d{2})\b/);
  if (m) return m[1];
  return getYearFromDate(v?.created_at);
}

function getVideoQuality(v) {
  const tokens = parseVideoTokens(v?.category);
  const qToken = tokens.find(t => /^quality:/i.test(t));
  if (qToken) {
    const val = qToken.slice(8).trim().toLowerCase();
    if (val === '720p') return '720p';
    if (val === '1080p') return '1080p';
    if (val === '2k' || val === '2k qhd' || val === '1440p') return '2K QHD';
    return '4K UHD';
  }
  return '4K UHD';
}

function formatVideoGenres(rawCat, fallback = 'Cinema') {
  const genres = parseVideoGenres(rawCat);
  return genres.length ? genres.join(' • ') : fallback;
}

function getVideoMainType(v) {
  const tokens = parseVideoTokens(v?.category).map(t => t.toLowerCase());
  if (tokens.includes('tv web series') || tokens.includes('web series') || tokens.includes('series')) {
    return 'series';
  }
  if (tokens.includes('movies') || tokens.includes('movie')) {
    return 'movie';
  }
  return seriesVideoIds.has(String(v?.id)) ? 'series' : 'movie';
}

function hasVideoStream(v) {
  if (!v) return false;
  if ((v.stream_url || '').trim()) return true;
  if (seriesStreamVideoIds.has(String(v.id))) return true;
  return false;
}

function isVideo18Plus(v) {
  return parseVideoGenres(v?.category).some(c => c.toLowerCase() === '18+');
}

function isActor18Plus(a) {
  return parseVideoTokens(a?.category).some(c => c.toLowerCase() === '18+');
}

function getFilteredActorsForSearch(rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return [];
  const unlocked = is18Unlocked();
  if (q.includes('18+') && !unlocked) return [];
  return actorsList.filter(a => {
    if (isActor18Plus(a) && !unlocked) return false;
    const hay = `${a.name || ''} ${a.category || ''} ${a.biography || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function videoHasCategory(v, targetCat) {
  if (!targetCat || targetCat === 'all') return true;
  const target = String(targetCat).trim().toLowerCase();
  const genres = parseVideoGenres(v?.category).map(c => c.toLowerCase());
  if (genres.includes(target)) return true;
  if (target === 'animation & cartoon movies' && genres.some(g => g === 'animation' || g.includes('animation') || g.includes('cartoon'))) return true;
  if (target === 'hollywood' && genres.includes('english (hollywood)')) return true;
  if (target === 'bollywood' && genres.includes('bollywood hindi')) return true;
  return false;
}

function videoHasMovieSubCategory(v, subCat) {
  if (!subCat || subCat === 'all') return true;
  const target = String(subCat).trim().toLowerCase();
  const tokens = parseVideoTokens(v?.category).map(c => c.toLowerCase());
  if (tokens.includes(target)) return true;
  if (target === 'english (hollywood)' && (tokens.includes('hollywood') || tokens.includes('english'))) return true;
  if (target === 'bollywood hindi' && (tokens.includes('bollywood') || tokens.includes('hindi'))) return true;
  if (target === 'bangla' && (tokens.includes('bangla') || tokens.includes('bengali'))) return true;
  if (target === 'dc, marvel or superhero' && tokens.some(t => t.includes('superhero') || t.includes('marvel') || t === 'dc')) return true;
  if (target === 'tv & web series' && (tokens.includes('tv web series') || tokens.includes('web series') || tokens.includes('series'))) return true;
  return false;
}

function updateMainSectionTabsUI() {
  const container = $('mainSectionTabs');
  if (container) {
    container.querySelectorAll('[data-main-type]').forEach(btn => {
      const type = btn.dataset.mainType;
      const active = !watchlistOnly && mainSectionType === type;
      btn.className = active
        ? 'flex items-center gap-1.5 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-md bg-primary-container text-white font-headline-md text-xs sm:text-[13px] font-bold cyan-glow transition-all'
        : 'flex items-center gap-1.5 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-md bg-surface-container-high hover:bg-surface-bright text-white border border-white/10 font-headline-md text-xs sm:text-[13px] font-bold transition-all';
    });
  }

  // Sync Clean Glass Floating Capsule Mobile Bottom Navigation Bar active state
  const bottomNav = $('netflixMobileBottomNav');
  if (bottomNav) {
    bottomNav.querySelectorAll('[data-bottom-nav]').forEach(btn => {
      const bType = btn.getAttribute('data-bottom-nav');
      const isAct = !watchlistOnly && mainSectionType === bType;
      btn.setAttribute('data-pill-active', isAct ? '1' : '0');
      btn.className = isAct
        ? 'h-11 px-5 rounded-full text-white flex items-center justify-center transition-colors duration-200'
        : 'h-11 px-4 rounded-full text-white/80 hover:text-white flex items-center justify-center transition-colors duration-200';
      const icon = btn.querySelector('.material-symbols-outlined');
      if (icon) {
        icon.className = 'material-symbols-outlined text-[24px] text-white';
        icon.style.fontVariationSettings = `'FILL' ${isAct ? 1 : 0}`;
      }
    });
    const wlBotBtn = $('mobileBottomWatchlistBtn');
    if (wlBotBtn) {
      wlBotBtn.setAttribute('data-pill-active', watchlistOnly ? '1' : '0');
      wlBotBtn.className = watchlistOnly
        ? 'h-11 px-4 rounded-full flex items-center justify-center transition-colors duration-200'
        : 'h-11 px-2.5 rounded-full flex items-center justify-center transition-colors duration-200';
    }
    if (typeof window.__novaSyncBottomPill === 'function') {
      requestAnimationFrame(() => window.__novaSyncBottomPill());
    }
  }

  // Show Movie Sub-Categories slider bar ONLY when Movies is selected (placed BEFORE All Categories)
  if (movieSubPills) {
    movieSubPills.hidden = watchlistOnly || mainSectionType !== 'movie';
  }

  // Show All Categories bar ONLY when Movies or TV / Web Series is selected
  if (categoryPills) {
    categoryPills.hidden = watchlistOnly || mainSectionType === 'all';
  }

  // Update counts on the main section buttons
  const unlocked = is18Unlocked();
  const visibleVideos = videos.filter(v => (!isVideo18Plus(v) || unlocked) && !v.is_coming_soon && v.is_verified_playable !== false);
  const movieCount = visibleVideos.filter(v => getVideoMainType(v) === 'movie').length;
  const seriesCount = visibleVideos.filter(v => getVideoMainType(v) === 'series').length;
  if ($('countBadgeAll')) $('countBadgeAll').textContent = String(visibleVideos.length);
  if ($('countBadgeMovies')) $('countBadgeMovies').textContent = String(movieCount);
  if ($('countBadgeSeries')) $('countBadgeSeries').textContent = String(seriesCount);
}

const read = k => {
  try { return JSON.parse(localStorage.getItem(k) || '[]'); }
  catch { return []; }
};
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const history = () => read('nova_history').map(String);
const favorites = () => read('nova_favorites').map(String);

function toggleFavorite(id) {
  const sid = String(id);
  const current = favorites();
  const next = current.includes(sid) ? current.filter(x => x !== sid) : [sid, ...current];
  write('nova_favorites', next);
  return next.includes(sid);
}

if ($('year')) $('year').textContent = new Date().getFullYear();

// Mobile menu drawer
const side = $('sideNav');
const overlay = $('mobileOverlay');
function closeMenu() {
  if (side) side.classList.add('hidden');
  if (overlay) overlay.classList.add('hidden');
}
if ($('menuBtn')) {
  $('menuBtn').addEventListener('click', () => {
    if (side) side.classList.toggle('hidden');
    if (overlay) overlay.classList.toggle('hidden');
  });
}
if (overlay) overlay.addEventListener('click', closeMenu);
if (side) side.querySelectorAll('a').forEach(a => a.addEventListener('click', closeMenu));

const categoryNames = [
  'Anime',
  'Animation & Cartoon Movies',
  'Action',
  'Adventure',
  'Biography',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Psychological',
  'Romance',
  'Sci-Fi',
  'Thriller',
  'Sports',
  'War',
  'Western',
  'Bollywood',
  'Hollywood',
  '18+'
];

function is18Unlocked() {
  return sessionStorage.getItem('nova_18plus_unlocked') === 'yes';
}

function splitHeroTitle(rawTitle) {
  const t = (rawTitle || 'NOVA PLAY FEATURED').trim();
  if (t.includes(':')) {
    const idx = t.indexOf(':');
    return [t.slice(0, idx + 1).trim(), t.slice(idx + 1).trim()];
  }
  if (t.includes(' - ')) {
    const idx = t.indexOf(' - ');
    return [t.slice(0, idx).trim(), t.slice(idx + 3).trim()];
  }
  const words = t.split(/\s+/);
  if (words.length <= 2) return [words[0] || t, words.slice(1).join(' ')];
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
}

function getBadgeText(v) {
  if (v.is_coming_soon) return 'COMING SOON';
  const b = v.badge === 'CUSTOM' ? String(v.custom_badge || '').trim() : String(v.badge || '').trim();
  if (b && b !== 'none' && b !== 'NO_BADGE') return b;
  return null;
}

function getMatchScoreText(v) {
  const seedStr = `${v?.id ?? ''}-${v?.title || ''}`;
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const scores = [89, 91, 92, 93, 94, 95, 96, 97, 98, 99];
  const pct = scores[Math.abs(h) % scores.length];
  return `${pct}% Match`;
}

function getYearFromDate(dateStr) {
  if (!dateStr) return new Date().getFullYear();
  const d = new Date(dateStr);
  return Number.isNaN(d.getTime()) ? new Date().getFullYear() : d.getFullYear();
}

// Render Movie Sub-Categories Slider Pills (Netflix Pill Style)
function renderMovieSubPills() {
  if (!movieSubPills) return;
  movieSubPills.innerHTML = '';

  const makeSubPill = (label, value) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = !watchlistOnly && selectedMovieSubCat === value;
    btn.className = isActive
      ? 'bg-primary-container text-white text-[11px] font-label-md px-3.5 py-1.5 rounded-full font-bold cyan-glow whitespace-nowrap transition-all shrink-0'
      : 'bg-surface-container-high hover:bg-surface-bright text-on-surface-variant hover:text-white border border-white/10 text-[11px] font-label-md px-3.5 py-1.5 rounded-full transition-all whitespace-nowrap shrink-0';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      watchlistOnly = false;
      updateWatchlistBtnUI();
      selectedMovieSubCat = value;
      currentPage = 1;
      renderMovieSubPills();
      render();
    });
    return btn;
  };

  movieSubPills.append(makeSubPill('ALL MOVIES', 'all'));
  MOVIE_SUB_CATEGORIES.forEach(sub => {
    movieSubPills.append(makeSubPill(sub, sub));
  });
}

// Render Category Pills Filter (Netflix Genre Pills)
function renderCategoryPills() {
  if (!categoryPills) return;
  const activeCat = filter ? filter.value : 'all';
  const unlocked = is18Unlocked();
  categoryPills.innerHTML = '';

  const makePill = (label, value) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = !watchlistOnly && activeCat === value;
    btn.className = isActive
      ? 'bg-white text-black text-[11px] font-label-md px-3.5 py-1.5 rounded-full font-bold shadow whitespace-nowrap transition-all'
      : 'bg-surface-container-high hover:bg-surface-bright text-on-surface-variant hover:text-white border border-white/10 text-[11px] font-label-md px-3.5 py-1.5 rounded-full transition-all whitespace-nowrap';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      watchlistOnly = false;
      updateWatchlistBtnUI();
      filter.value = value;
      currentPage = 1;
      renderCategoryPills();
      render();
    });
    return btn;
  };

  categoryPills.append(makePill('All Genres', 'all'));

  categoryNames.filter(c => c !== '18+').forEach(cat => {
    categoryPills.append(makePill(cat, cat));
  });

  // 18+ Restricted Category Pill
  const vaultPill = document.createElement('button');
  vaultPill.type = 'button';
  const isVaultActive = !watchlistOnly && activeCat === '18+';
  vaultPill.className = isVaultActive
    ? 'bg-primary-container text-white text-[11px] font-label-md px-3.5 py-1.5 rounded-full font-bold whitespace-nowrap flex items-center gap-1 transition-all'
    : 'bg-primary-container/20 hover:bg-primary-container/35 text-primary border border-primary-container/40 text-[11px] font-label-md px-3.5 py-1.5 rounded-full transition-all whitespace-nowrap flex items-center gap-1';
  vaultPill.innerHTML = `
    <span class="material-symbols-outlined text-xs">${unlocked ? 'lock_open' : 'lock'}</span>
    <span>18+ ${unlocked ? 'Unlocked' : 'Vault'}</span>
  `;
  vaultPill.addEventListener('click', () => {
    if (!is18Unlocked()) {
      openPin();
      return;
    }
    watchlistOnly = false;
    updateWatchlistBtnUI();
    filter.value = '18+';
    currentPage = 1;
    renderCategoryPills();
    render();
  });
  categoryPills.append(vaultPill);
}

function updateWatchlistBtnUI() {
  const btn = $('watchlistFilterBtn');
  if (btn) {
    const cube = btn.querySelector('div');
    if (cube) {
      cube.className = watchlistOnly
        ? 'w-8 h-8 rounded bg-white text-[#E50914] flex items-center justify-center shadow-lg ring-2 ring-[#E50914] transition-all'
        : 'w-8 h-8 rounded bg-gradient-to-br from-[#E50914] to-[#99050d] flex items-center justify-center text-white shadow border border-white/20 group-hover:ring-2 group-hover:ring-white transition-all';
    }
  }
  const deskNav = $('desktopMyListNav');
  if (deskNav) {
    deskNav.className = watchlistOnly
      ? 'text-[#E50914] font-bold transition-colors cursor-pointer'
      : 'text-[#e5e5e5] hover:text-[#b3b3b3] transition-colors cursor-pointer';
  }
}

// Render Compact Netflix Shelf Poster Card for Horizontal Carousel Rows
function createShelfPosterCard(v) {
  const detailsHref = watchUrlFor(v);
  const badgeText = getBadgeText(v);
  const matchText = getMatchScoreText(v);
  const year = getVideoYear(v);
  const qualityTag = getVideoQuality(v);
  const isFav = favorites().includes(String(v.id));
  const streamReady = hasVideoStream(v);
  const isTempDown = Boolean(v.is_temporarily_down);

  const item = document.createElement('div');
  item.className = 'group nf-card ott-shelf-card relative w-28 sm:w-36 md:w-40 lg:w-44 shrink-0 snap-start flex flex-col select-none transition-transform duration-200';

  const posterWrap = document.createElement('div');
  posterWrap.className = 'ott-card-frame relative aspect-[2/3] w-full rounded-md overflow-hidden bg-[#181818] border border-white/10 shadow-md';

  const link = document.createElement('a');
  link.href = detailsHref;
  link.className = 'block w-full h-full relative';

  const posterSrc = v.thumbnail_url || '';
  const backdropSrc = v.backdrop_url || posterSrc;
  const activeOtt = window.NovaOTT?.getTheme?.() || 'netflix';
  const useLandscapeNow = activeOtt === 'prime' || activeOtt === 'appletv';
  const initialImgSrc = useLandscapeNow ? (backdropSrc || posterSrc) : (posterSrc || backdropSrc);

  if (initialImgSrc) {
    const img = document.createElement('img');
    img.src = initialImgSrc;
    if (posterSrc) img.setAttribute('data-poster-src', posterSrc);
    if (backdropSrc) img.setAttribute('data-backdrop-src', backdropSrc);
    img.alt = v.title || '';
    img.loading = 'lazy';
    img.className = `w-full h-full object-cover group-hover:scale-105 transition-transform duration-500${isTempDown ? ' opacity-65' : ''}`;
    img.onerror = () => {
      if (posterSrc && img.src !== posterSrc) { img.src = posterSrc; return; }
      img.remove();
    };
    link.append(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#242424] to-[#0a0a0a] text-[#E50914] p-2 text-center';
    ph.innerHTML = '<span class="material-symbols-outlined text-2xl mb-1">movie</span><span class="text-[9px] font-black tracking-widest uppercase text-white">NOVA PLAY</span>';
    link.append(ph);
  }

  const grad = document.createElement('div');
  grad.className = 'absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent opacity-90 pointer-events-none';
  link.append(grad);

  if (isTempDown) {
    const downOverlay = document.createElement('div');
    downOverlay.className = 'absolute inset-x-1.5 top-1/2 -translate-y-1/2 z-20 flex items-center justify-center pointer-events-none';
    downOverlay.innerHTML = `
      <span class="inline-flex items-center justify-center gap-1 max-w-full px-2 py-0.5 sm:py-1 rounded bg-black/90 border border-amber-400/85 text-amber-300 text-[7.5px] sm:text-[9px] font-black uppercase tracking-wide shadow-[0_4px_14px_rgba(0,0,0,0.95)] backdrop-blur-sm">
        <span class="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
        <span class="truncate">Temporary Down</span>
      </span>
    `;
    link.append(downOverlay);
  }

  // Hover Play Overlay
  const hoverOverlay = document.createElement('div');
  hoverOverlay.className = 'absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200 bg-black/40 pointer-events-none';
  hoverOverlay.innerHTML = `
    <div class="w-10 h-10 rounded-full bg-[#E50914] text-white flex items-center justify-center shadow-xl transform scale-90 group-hover:scale-100 transition-transform">
      <span class="material-symbols-outlined text-2xl" style="font-variation-settings: 'FILL' 1;">${streamReady ? 'play_arrow' : 'download'}</span>
    </div>
  `;
  link.append(hoverOverlay);
  posterWrap.append(link);

  // Top Bar: Brand "N" + Badge + My List Button
  const topBar = document.createElement('div');
  topBar.className = 'ott-card-top-badges absolute top-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1 z-10 pointer-events-none';
  topBar.innerHTML = `
    <div class="flex items-center gap-1 min-w-0">
      <span class="ott-netflix-n-mark w-4 h-4 rounded-[2px] bg-[#E50914] text-white font-netflix-display text-[11px] flex items-center justify-center shadow leading-none shrink-0">N</span>
      ${badgeText ? `<span class="bg-[#E50914] text-white text-[7.5px] sm:text-[8px] px-1.5 py-0.5 rounded-[2px] font-extrabold uppercase tracking-wide shadow whitespace-nowrap truncate leading-none">${badgeText.replace(/[<>&]/g, '')}</span>` : ''}
    </div>
  `;

  const bmBtn = document.createElement('button');
  bmBtn.type = 'button';
  bmBtn.title = isFav ? 'Remove from My List' : 'Add to My List';
  bmBtn.className = isFav
    ? 'w-6 h-6 rounded-full bg-[#E50914] text-white flex items-center justify-center shadow pointer-events-auto shrink-0'
    : 'w-6 h-6 rounded-full bg-black/70 hover:bg-white hover:text-black text-white border border-white/25 flex items-center justify-center transition-colors pointer-events-auto shrink-0';
  bmBtn.innerHTML = `<span class="material-symbols-outlined text-[13px]">${isFav ? 'check' : 'add'}</span>`;
  bmBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const nowFav = toggleFavorite(v.id);
    bmBtn.className = nowFav
      ? 'w-6 h-6 rounded-full bg-[#E50914] text-white flex items-center justify-center shadow pointer-events-auto shrink-0'
      : 'w-6 h-6 rounded-full bg-black/70 hover:bg-white hover:text-black text-white border border-white/25 flex items-center justify-center transition-colors pointer-events-auto shrink-0';
    bmBtn.innerHTML = `<span class="material-symbols-outlined text-[13px]">${nowFav ? 'check' : 'add'}</span>`;
  });
  topBar.append(bmBtn);
  posterWrap.append(topBar);

  // Bottom Match + Quality Bar
  const bottomBar = document.createElement('div');
  bottomBar.className = 'ott-card-bottom-badges absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1 z-10 pointer-events-none';
  bottomBar.innerHTML = isTempDown
    ? `
      <span class="bg-amber-500/90 text-black text-[7.5px] font-black px-1.5 py-0.5 rounded-[2px] uppercase whitespace-nowrap">TEMP DOWN</span>
      <span class="bg-black/80 text-[8px] font-bold text-white px-1 py-0.5 rounded-[2px] border border-white/25 whitespace-nowrap">${qualityTag}</span>
    `
    : `
      <span class="ott-match-badge bg-black/80 text-[8px] font-extrabold text-[#46d369] px-1.5 py-0.5 rounded-[2px] whitespace-nowrap">${matchText}</span>
      <span class="bg-black/80 text-[8px] font-bold text-white px-1 py-0.5 rounded-[2px] border border-white/25 whitespace-nowrap">${qualityTag}</span>
    `;
  posterWrap.append(bottomBar);

  const caption = document.createElement('a');
  caption.href = detailsHref;
  caption.className = 'mt-1.5 block no-underline';
  caption.innerHTML = `
    <h3 class="text-[11px] sm:text-xs font-bold text-white/95 group-hover:text-[#E50914] transition-colors truncate">${(v.title || 'Untitled').replace(/[<>&]/g, '')}</h3>
    <p class="text-[10px] text-[#808080] truncate">${year} • ${formatVideoGenres(v.category, 'Cinema').replace(/[<>&]/g, '')}</p>
    <span class="ott-prime-included"><span class="material-symbols-outlined text-[12px]">check_circle</span>Included with NOVA</span>
  `;

  item.append(posterWrap, caption);
  return item;
}

// Render Netflix Top 10 Ranked Poster Card (Giant Outlined Rank Number 1-10 + 2:3 Poster)
function createTop10Card(v, rank) {
  const detailsHref = watchUrlFor(v);
  const qualityTag = getVideoQuality(v);
  const compactQuality = /4k/i.test(qualityTag) ? '4K' : (/1080|hd/i.test(qualityTag) ? 'HD' : qualityTag);
  const matchText = getMatchScoreText(v);
  const compactMatch = matchText.replace(/\s*Match$/i, '');
  const isTempDown = Boolean(v.is_temporarily_down);

  const wrap = document.createElement('a');
  wrap.href = detailsHref;
  wrap.className = 'group nf-top10-card relative flex items-end shrink-0 snap-start select-none no-underline pr-1 sm:pr-2 pt-2';

  const rankNum = document.createElement('span');
  rankNum.className = 'nf-top10-num text-[105px] sm:text-[135px] md:text-[160px] select-none pointer-events-none z-0 -mr-4 sm:-mr-5 pl-1 transition-all duration-300';
  rankNum.textContent = String(rank);

  const posterBox = document.createElement('div');
  posterBox.className = 'ott-top10-frame relative z-10 w-24 sm:w-28 md:w-32 lg:w-36 aspect-[2/3] rounded-md overflow-hidden bg-[#181818] border border-white/15 shadow-[0_12px_30px_rgba(0,0,0,0.9)] group-hover:scale-105 group-hover:border-[#E50914] transition-all duration-300';

  const t10Poster = v.thumbnail_url || '';
  const t10Back = v.backdrop_url || t10Poster;
  const activeOtt = window.NovaOTT?.getTheme?.() || 'netflix';
  const t10Init = (activeOtt === 'prime' || activeOtt === 'appletv') ? (t10Back || t10Poster) : (t10Poster || t10Back);

  posterBox.innerHTML = `
    ${t10Init
      ? `<img src="${t10Init.replaceAll('"', '&quot;')}" data-poster-src="${t10Poster.replaceAll('"', '&quot;')}" data-backdrop-src="${t10Back.replaceAll('"', '&quot;')}" alt="" loading="lazy" class="w-full h-full object-cover${isTempDown ? ' opacity-65' : ''}">`
      : `<div class="w-full h-full flex items-center justify-center text-xs font-black text-[#E50914]">NOVA</div>`
    }
    <div class="absolute inset-0 bg-gradient-to-t from-black/95 via-black/25 to-black/20"></div>
    ${isTempDown ? `
      <div class="absolute inset-x-1 top-1/2 -translate-y-1/2 z-20 flex items-center justify-center pointer-events-none">
        <span class="inline-flex items-center justify-center gap-1 max-w-full px-1.5 py-0.5 rounded bg-black/90 border border-amber-400/85 text-amber-300 text-[7px] sm:text-[8px] font-black uppercase tracking-wide shadow-lg">
          <span class="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
          <span class="truncate">Temporary Down</span>
        </span>
      </div>
    ` : ''}
    <span class="ott-netflix-n-mark absolute top-1.5 left-1.5 w-4 h-4 rounded-[2px] bg-[#E50914] text-white font-netflix-display text-[11px] flex items-center justify-center shadow leading-none">N</span>
    <span class="ott-top10-badge absolute top-1.5 right-1.5 bg-[#E50914] text-white text-[7px] font-black px-1.5 py-0.5 rounded-[2px] uppercase tracking-wider shadow whitespace-nowrap">TOP 10</span>
    <div class="absolute bottom-1.5 left-1.5 right-1.5">
      <p class="text-[10px] sm:text-[11px] font-bold text-white truncate drop-shadow">${(v.title || 'Untitled').replace(/[<>&]/g, '')}</p>
      <div class="flex items-center justify-between gap-1 text-[8px] font-extrabold mt-0.5 leading-none">
        <span class="ott-match-badge ${isTempDown ? 'text-amber-400' : 'text-[#46d369]'} whitespace-nowrap">${isTempDown ? 'DOWN' : `${compactMatch} Match`}</span>
        <span class="text-white/95 border border-white/30 bg-black/60 px-1 py-0.5 rounded-[2px] whitespace-nowrap">${compactQuality}</span>
      </div>
    </div>
  `;

  wrap.append(rankNum, posterBox);
  return wrap;
}

// Render All Authentic Netflix Horizontal Carousel Rows
function renderNetflixRows() {
  const container = $('netflixRowsContainer');
  if (!container) return;
  container.innerHTML = '';

  const unlocked = is18Unlocked();
  const pool = videos.filter(v => (!isVideo18Plus(v) || unlocked) && !v.is_coming_soon && v.is_verified_playable !== false);
  if (!pool.length) return;

  // 0. JIOHOTSTAR STUDIO / CATEGORY TILES ROW (Visible automatically in JioHotstar OTT Mode)
  const studioRow = document.createElement('section');
  studioRow.id = 'ottHotstarStudioRow';
  studioRow.className = 'px-4 sm:px-6 md:px-12';
  studioRow.innerHTML = `
    <div class="grid grid-cols-3 sm:grid-cols-6 gap-2 sm:gap-3">
      <button type="button" data-studio-tile="bollywood" class="ott-studio-tile">
        <span class="material-symbols-outlined text-xl sm:text-2xl text-[#38BDF8]">theaters</span>
        <span class="text-[10.5px] sm:text-xs font-extrabold uppercase tracking-wider text-white">Bollywood</span>
      </button>
      <button type="button" data-studio-tile="hollywood" class="ott-studio-tile">
        <span class="material-symbols-outlined text-xl sm:text-2xl text-[#60A5FA]">star</span>
        <span class="text-[10.5px] sm:text-xs font-extrabold uppercase tracking-wider text-white">Hollywood</span>
      </button>
      <button type="button" data-studio-tile="south" class="ott-studio-tile">
        <span class="material-symbols-outlined text-xl sm:text-2xl text-[#FBBF24]">local_fire_department</span>
        <span class="text-[10.5px] sm:text-xs font-extrabold uppercase tracking-wider text-white">South</span>
      </button>
      <button type="button" data-studio-tile="anime" class="ott-studio-tile">
        <span class="material-symbols-outlined text-xl sm:text-2xl text-[#34D399]">animation</span>
        <span class="text-[10.5px] sm:text-xs font-extrabold uppercase tracking-wider text-white">Anime</span>
      </button>
      <button type="button" data-studio-tile="series" class="ott-studio-tile">
        <span class="material-symbols-outlined text-xl sm:text-2xl text-[#A78BFA]">tv</span>
        <span class="text-[10.5px] sm:text-xs font-extrabold uppercase tracking-wider text-white">TV Shows</span>
      </button>
      <a href="livetv" class="ott-studio-tile no-underline">
        <span class="material-symbols-outlined text-xl sm:text-2xl text-[#38BDF8]">live_tv</span>
        <span class="text-[10.5px] sm:text-xs font-extrabold uppercase tracking-wider text-white">Live TV</span>
      </a>
    </div>
  `;
  studioRow.querySelectorAll('[data-studio-tile]').forEach(btn => {
    btn.addEventListener('click', () => {
      const k = btn.getAttribute('data-studio-tile');
      if (k === 'bollywood') {
        mainSectionType = 'movie';
        selectedMovieSubCat = 'Bollywood Hindi';
        updateMainSectionTabsUI();
        renderMovieSubPills();
        render();
      } else if (k === 'hollywood') {
        mainSectionType = 'movie';
        selectedMovieSubCat = 'English (Hollywood)';
        updateMainSectionTabsUI();
        renderMovieSubPills();
        render();
      } else if (k === 'south') {
        mainSectionType = 'movie';
        selectedMovieSubCat = 'Tamil';
        updateMainSectionTabsUI();
        renderMovieSubPills();
        render();
      } else if (k === 'anime') {
        if (filter) filter.value = 'Anime';
        renderCategoryPills();
        switchMainSection('all', false);
      } else if (k === 'series') {
        switchMainSection('series', false);
      }
      if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
    });
  });
  container.append(studioRow);

  // 1. TOP 10 ON NOVA PLAY TODAY (prioritize currently live playable titles)
  const activePool = pool.filter(v => !v.is_temporarily_down);
  const top10Source = activePool.length >= 10 ? activePool : pool;
  const top10List = top10Source
    .slice()
    .sort((a, b) => {
      const featDiff = Number(!!b.is_featured) - Number(!!a.is_featured);
      if (featDiff !== 0) return featDiff;
      return Number(b.views_count || 0) - Number(a.views_count || 0);
    })
    .slice(0, 10);

  if (top10List.length > 0) {
    const top10Section = document.createElement('section');
    top10Section.className = 'px-4 sm:px-6 md:px-12 nf-row-group relative';
    top10Section.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <div class="flex items-center gap-2.5">
          <span class="bg-[#E50914] text-white font-netflix-display text-xs sm:text-sm px-2 py-0.5 rounded-[2px] tracking-wider shadow">TOP 10</span>
          <h2 class="text-base sm:text-lg md:text-xl font-bold text-white tracking-tight">Top 10 on NOVA PLAY Today</h2>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-row-prev class="w-7 h-7 rounded-full bg-black/75 border border-white/15 text-white flex items-center justify-center hover:bg-[#E50914] transition-all">
            <span class="material-symbols-outlined text-sm">chevron_left</span>
          </button>
          <button type="button" data-row-next class="w-7 h-7 rounded-full bg-black/75 border border-white/15 text-white flex items-center justify-center hover:bg-[#E50914] transition-all">
            <span class="material-symbols-outlined text-sm">chevron_right</span>
          </button>
        </div>
      </div>
      <div data-row-track class="flex items-end overflow-x-auto scroll-smooth snap-x snap-mandatory gap-2 sm:gap-3 py-2 no-scrollbar"></div>
    `;
    const track = top10Section.querySelector('[data-row-track]');
    top10List.forEach((v, idx) => track.append(createTop10Card(v, idx + 1)));
    top10Section.querySelector('[data-row-prev]').addEventListener('click', () => track.scrollBy({ left: -520, behavior: 'smooth' }));
    top10Section.querySelector('[data-row-next]').addEventListener('click', () => track.scrollBy({ left: 520, behavior: 'smooth' }));
    container.append(top10Section);
  }

  // Helper to build standard Netflix horizontal row
  const appendStandardRow = (title, subtitleBadge, items, onExploreClick) => {
    if (!items || !items.length) return;
    const sec = document.createElement('section');
    sec.className = 'px-4 sm:px-6 md:px-12 nf-row-group relative';
    sec.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <button type="button" data-row-explore class="group/title flex items-center gap-2 text-left">
          <h2 class="text-base sm:text-lg md:text-xl font-bold text-[#e5e5e5] group-hover/title:text-white tracking-tight">${title}</h2>
          ${subtitleBadge ? `<span class="text-[10px] font-extrabold text-[#E50914] bg-[#E50914]/15 border border-[#E50914]/30 px-2 py-0.5 rounded-sm uppercase tracking-wider">${subtitleBadge}</span>` : ''}
          <span class="text-xs font-bold text-[#E50914] opacity-0 group-hover/title:opacity-100 transition-opacity flex items-center">Explore All <span class="material-symbols-outlined text-sm">chevron_right</span></span>
        </button>
        <div class="flex items-center gap-1.5">
          <button type="button" data-row-prev class="w-7 h-7 rounded-full bg-black/75 border border-white/15 text-white flex items-center justify-center hover:bg-[#E50914] transition-all">
            <span class="material-symbols-outlined text-sm">chevron_left</span>
          </button>
          <button type="button" data-row-next class="w-7 h-7 rounded-full bg-black/75 border border-white/15 text-white flex items-center justify-center hover:bg-[#E50914] transition-all">
            <span class="material-symbols-outlined text-sm">chevron_right</span>
          </button>
        </div>
      </div>
      <div data-row-track class="flex items-start overflow-x-auto scroll-smooth snap-x snap-mandatory gap-2.5 sm:gap-3.5 py-1.5 no-scrollbar"></div>
    `;
    const track = sec.querySelector('[data-row-track]');
    items.slice(0, 18).forEach(v => track.append(createShelfPosterCard(v)));
    sec.querySelector('[data-row-prev]').addEventListener('click', () => track.scrollBy({ left: -560, behavior: 'smooth' }));
    sec.querySelector('[data-row-next]').addEventListener('click', () => track.scrollBy({ left: 560, behavior: 'smooth' }));
    if (onExploreClick) {
      sec.querySelector('[data-row-explore]').addEventListener('click', onExploreClick);
    }
    container.append(sec);
  };

  // 2. Trending Now
  const trending = pool.slice().sort((a, b) => Number(b.views_count || 0) - Number(a.views_count || 0)).slice(0, 18);
  appendStandardRow('Trending Now', 'HOT', trending, () => {
    if (sortSelect) sortSelect.value = 'popular';
    switchMainSection('all', true);
  });

  // 3. Newly Added Blockbusters
  const newestMovies = pool.filter(v => getVideoMainType(v) === 'movie').slice(0, 18);
  appendStandardRow('Newly Added Movies', '4K HDR', newestMovies, () => switchMainSection('movie', true));

  // 4. Binge-Worthy TV Shows & Web Series
  const seriesList = pool.filter(v => getVideoMainType(v) === 'series').slice(0, 18);
  appendStandardRow('Binge-Worthy TV Shows & Web Series', 'SERIES', seriesList, () => switchMainSection('series', true));

  // 5. Bollywood & Hindi Dubbed Hits
  const bollywoodList = pool.filter(v =>
    videoHasCategory(v, 'Bollywood') ||
    videoHasMovieSubCategory(v, 'Bollywood Hindi') ||
    videoHasMovieSubCategory(v, 'Hindi Dubbed') ||
    videoHasMovieSubCategory(v, 'Dual Audio')
  ).slice(0, 18);
  appendStandardRow('Bollywood & Hindi Dubbed Hits', null, bollywoodList, () => {
    mainSectionType = 'movie';
    selectedMovieSubCat = 'Bollywood Hindi';
    updateMainSectionTabsUI();
    renderMovieSubPills();
    render();
    if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
  });

  // 6. Hollywood & Action Blockbusters
  const hollywoodList = pool.filter(v =>
    videoHasCategory(v, 'Hollywood') ||
    videoHasCategory(v, 'Action') ||
    videoHasCategory(v, 'Sci-Fi') ||
    videoHasMovieSubCategory(v, 'English (Hollywood)') ||
    videoHasMovieSubCategory(v, 'DC, Marvel or Superhero')
  ).slice(0, 18);
  appendStandardRow('Hollywood & Sci-Fi Action', null, hollywoodList, () => {
    mainSectionType = 'movie';
    selectedMovieSubCat = 'English (Hollywood)';
    updateMainSectionTabsUI();
    renderMovieSubPills();
    render();
    if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
  });

  // 7. South Indian & Regional Blockbusters
  const southList = pool.filter(v =>
    videoHasMovieSubCategory(v, 'Tamil') ||
    videoHasMovieSubCategory(v, 'Telugu') ||
    videoHasMovieSubCategory(v, 'Malayalam') ||
    videoHasMovieSubCategory(v, 'Kannada')
  ).slice(0, 18);
  appendStandardRow('South Indian Action & Thriller Hits', null, southList, () => {
    mainSectionType = 'movie';
    selectedMovieSubCat = 'Tamil';
    updateMainSectionTabsUI();
    renderMovieSubPills();
    render();
    if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
  });

  // 8. Anime & Animation Collection
  const animeList = pool.filter(v =>
    videoHasCategory(v, 'Anime') ||
    videoHasCategory(v, 'Animation & Cartoon Movies') ||
    videoHasMovieSubCategory(v, 'Japanese & Chinese') ||
    videoHasMovieSubCategory(v, 'Korean')
  ).slice(0, 18);
  appendStandardRow('Anime, Korean & Asian Cinema', null, animeList, () => {
    if (filter) filter.value = 'Anime';
    renderCategoryPills();
    render();
    if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
  });
}

// Render Netflix 2:3 Poster Card (or List Card)
function card(v) {
  const detailsHref = watchUrlFor(v);
  const badgeText = getBadgeText(v);
  const matchText = getMatchScoreText(v);
  const year = getVideoYear(v);
  const qualityTag = getVideoQuality(v);
  const isFav = favorites().includes(String(v.id));
  const mainType = getVideoMainType(v);
  const genreDisplay = formatVideoGenres(v.category, mainType === 'series' ? 'TV Series' : 'Movie');
  const sectionTag = mainType === 'series' ? 'SERIES' : 'FILM';
  const isTempDown = Boolean(v.is_temporarily_down);

  if (viewMode === 'list') {
    const row = document.createElement('article');
    row.className = 'group relative bg-[#181818] rounded-md border border-white/10 overflow-hidden poster-glow flex items-center gap-3.5 p-2.5';
    row.innerHTML = `
      <a href="${detailsHref}" class="relative w-20 aspect-[2/3] rounded overflow-hidden bg-surface-container shrink-0">
        ${v.thumbnail_url
          ? `<img src="${v.thumbnail_url.replaceAll('"', '&quot;')}" alt="" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500${isTempDown ? ' opacity-65' : ''}">`
          : `<div class="w-full h-full flex items-center justify-center text-[10px] text-primary-container font-black">NOVA</div>`
        }
        ${isTempDown ? `<span class="absolute inset-x-0.5 bottom-1 text-center bg-black/85 border border-amber-400/80 text-amber-300 text-[7px] font-black uppercase rounded px-1 py-0.5">TEMP DOWN</span>` : ''}
      </a>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5 mb-1">
          ${isTempDown
            ? `<span class="bg-amber-500/90 text-black text-[9px] px-1.5 py-0.5 rounded-sm font-black uppercase">Temporary Down</span>`
            : `<span class="text-[#46d369] text-[10px] font-bold">${matchText}</span>`
          }
          ${badgeText ? `<span class="bg-primary-container text-white text-[9px] px-1.5 py-0.5 rounded-sm font-extrabold uppercase">${badgeText}</span>` : ''}
          <span class="border border-white/30 text-white text-[9px] px-1 py-0.2 rounded-sm font-bold uppercase">${qualityTag}</span>
          <span class="text-[10px] text-on-surface-variant">${year}</span>
        </div>
        <a href="${detailsHref}" class="block">
          <h3 class="text-sm font-bold text-white group-hover:text-primary transition-colors truncate">${v.title || 'Untitled'}</h3>
        </a>
        <p class="text-xs text-on-surface-variant line-clamp-1 mt-0.5">${v.description || genreDisplay || `${qualityTag} Stream`}</p>
        <div class="flex items-center justify-between text-[11px] text-outline mt-2">
          <span class="truncate pr-2">${genreDisplay}</span>
          <a href="${hasVideoStream(v) ? `${detailsHref}#preview-player` : detailsHref}" class="px-2.5 py-1 rounded ${isTempDown ? 'bg-amber-500/20 border border-amber-400/60 text-amber-300' : 'bg-white text-black hover:bg-primary-container hover:text-white'} font-bold text-[10px] transition-colors shrink-0">${isTempDown ? 'Temporary Down' : (hasVideoStream(v) ? '▶ Play' : '⬇ Download')}</a>
        </div>
      </div>
    `;
    return row;
  }

  const el = document.createElement('div');
  el.className = 'ott-grid-card group relative bg-[#181818] rounded-md border border-white/10 overflow-hidden poster-glow flex flex-col';

  const posterWrap = document.createElement('div');
  posterWrap.className = 'ott-card-frame relative aspect-[2/3] w-full overflow-hidden bg-[#101010]';

  const linkOverlay = document.createElement('a');
  linkOverlay.href = detailsHref;
  linkOverlay.className = 'block w-full h-full relative';

  const posterSrc = v.thumbnail_url || '';
  const backdropSrc = v.backdrop_url || posterSrc;
  const activeOtt = window.NovaOTT?.getTheme?.() || 'netflix';
  const useLandscapeNow = activeOtt === 'prime' || activeOtt === 'appletv';
  const initialSrc = useLandscapeNow ? (backdropSrc || posterSrc) : (posterSrc || backdropSrc);

  if (initialSrc) {
    const img = document.createElement('img');
    img.src = initialSrc;
    if (posterSrc) img.setAttribute('data-poster-src', posterSrc);
    if (backdropSrc) img.setAttribute('data-backdrop-src', backdropSrc);
    img.alt = v.title || '';
    img.loading = 'lazy';
    img.className = `w-full h-full object-cover group-hover:scale-105 transition-transform duration-500${isTempDown ? ' opacity-65' : ''}`;
    img.onerror = () => {
      if (posterSrc && img.src !== posterSrc) { img.src = posterSrc; return; }
      img.remove();
    };
    linkOverlay.append(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#222222] to-[#0a0a0a] text-primary-container p-3 text-center';
    ph.innerHTML = '<span class="material-symbols-outlined text-3xl mb-1">movie</span><span class="text-[10px] font-black tracking-widest uppercase text-white">NOVA PLAY</span>';
    linkOverlay.append(ph);
  }

  const grad = document.createElement('div');
  grad.className = 'absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent opacity-90 pointer-events-none';
  linkOverlay.append(grad);

  if (isTempDown) {
    const downOverlay = document.createElement('div');
    downOverlay.className = 'absolute inset-x-1.5 top-1/2 -translate-y-1/2 z-20 flex items-center justify-center pointer-events-none';
    downOverlay.innerHTML = `
      <span class="inline-flex items-center justify-center gap-1.5 max-w-full px-2 py-1 rounded bg-black/90 border border-amber-400/85 text-amber-300 text-[8px] sm:text-[9.5px] font-black uppercase tracking-wide shadow-[0_4px_16px_rgba(0,0,0,0.95)] backdrop-blur-sm">
        <span class="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
        <span class="truncate">Temporary Down</span>
      </span>
    `;
    linkOverlay.append(downOverlay);
  }

  // Center Hover Play Icon
  const hoverPlay = document.createElement('div');
  hoverPlay.className = 'absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200 bg-black/35 pointer-events-none';
  hoverPlay.innerHTML = `
    <div class="w-10 h-10 rounded-full bg-primary-container/95 text-white flex items-center justify-center shadow-xl transform scale-90 group-hover:scale-100 transition-transform">
      <span class="material-symbols-outlined text-2xl" style="font-variation-settings: 'FILL' 1;">${hasVideoStream(v) ? 'play_arrow' : 'download'}</span>
    </div>
  `;
  linkOverlay.append(hoverPlay);
  posterWrap.append(linkOverlay);

  // Top Bar: Brand "N" + Ribbon Badge + My List Bookmark Button
  const topBar = document.createElement('div');
  topBar.className = 'ott-card-top-badges absolute top-1.5 left-1.5 right-1.5 flex items-center justify-between z-10 pointer-events-none';

  const leftCluster = document.createElement('div');
  leftCluster.className = 'flex items-center gap-1';

  const nMark = document.createElement('span');
  nMark.className = 'ott-netflix-n-mark w-4 h-4 rounded-[2px] bg-primary-container text-white font-headline-md font-black text-[9px] flex items-center justify-center shadow';
  nMark.textContent = 'N';
  leftCluster.append(nMark);

  if (badgeText) {
    const leftBadge = document.createElement('span');
    leftBadge.className = v.is_coming_soon
      ? 'bg-amber-600/95 text-white text-[8px] sm:text-[9px] px-1.5 py-0.5 rounded-[2px] font-extrabold uppercase tracking-wider shadow'
      : 'bg-primary-container text-white text-[8px] sm:text-[9px] px-1.5 py-0.5 rounded-[2px] font-extrabold uppercase tracking-wider shadow';
    leftBadge.textContent = badgeText;
    leftCluster.append(leftBadge);
  }

  const bmBtn = document.createElement('button');
  bmBtn.type = 'button';
  bmBtn.title = isFav ? 'Remove from My List' : 'Add to My List';
  bmBtn.className = isFav
    ? 'w-6 h-6 rounded-full bg-primary-container text-white flex items-center justify-center shadow transition-colors pointer-events-auto'
    : 'w-6 h-6 rounded-full bg-black/70 hover:bg-white hover:text-black flex items-center justify-center text-white border border-white/25 transition-colors pointer-events-auto';
  bmBtn.innerHTML = `<span class="material-symbols-outlined text-[13px]" style="font-variation-settings: 'FILL' ${isFav ? 1 : 0};">${isFav ? 'check' : 'add'}</span>`;
  bmBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const nowFav = toggleFavorite(v.id);
    bmBtn.className = nowFav
      ? 'w-6 h-6 rounded-full bg-primary-container text-white flex items-center justify-center shadow transition-colors pointer-events-auto'
      : 'w-6 h-6 rounded-full bg-black/70 hover:bg-white hover:text-black flex items-center justify-center text-white border border-white/25 transition-colors pointer-events-auto';
    bmBtn.innerHTML = `<span class="material-symbols-outlined text-[13px]" style="font-variation-settings: 'FILL' ${nowFav ? 1 : 0};">${nowFav ? 'check' : 'add'}</span>`;
    if (watchlistOnly) render();
  });

  topBar.append(leftCluster, bmBtn);
  posterWrap.append(topBar);

  // Bottom Technical Pills inside Poster
  const bottomPills = document.createElement('div');
  bottomPills.className = 'ott-card-bottom-badges absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1 z-10 pointer-events-none';
  bottomPills.innerHTML = isTempDown
    ? `
      <span class="bg-amber-500/90 text-black text-[7.5px] font-black px-1.5 py-0.5 rounded-[2px] uppercase">TEMP DOWN</span>
      <span class="bg-black/80 text-[8px] font-bold text-white px-1 py-0.5 rounded-[2px] border border-white/25 uppercase">${qualityTag}</span>
    `
    : `
      <span class="ott-match-badge bg-black/80 text-[8px] font-extrabold text-[#46d369] px-1.5 py-0.5 rounded-[2px] border border-white/10">${v.is_coming_soon ? 'COMING SOON' : matchText}</span>
      <span class="bg-black/80 text-[8px] font-bold text-white px-1 py-0.5 rounded-[2px] border border-white/25 uppercase">${qualityTag}</span>
    `;
  posterWrap.append(bottomPills);

  // Card Footer Info
  const info = document.createElement('a');
  info.href = detailsHref;
  info.className = 'p-2 sm:p-2.5 block bg-[#181818]';
  info.innerHTML = `
    <h3 class="text-[11.5px] sm:text-xs font-bold text-white group-hover:text-primary transition-colors truncate">${v.title || 'Untitled'}</h3>
    <div class="flex items-center justify-between text-[10px] text-on-surface-variant mt-0.5">
      <span class="truncate pr-1">${genreDisplay}</span>
      <span class="shrink-0 font-semibold text-white/75">${year}</span>
    </div>
    <span class="ott-prime-included"><span class="material-symbols-outlined text-[12px]">check_circle</span>Included with NOVA</span>
  `;

  el.append(posterWrap, info);
  return el;
}

function getFilteredVideos() {
  const q = (search ? search.value : '').trim().toLowerCase();
  const cat = filter ? filter.value : 'all';
  const unlocked = is18Unlocked();
  const favSet = new Set(favorites());

  const filtered = videos.filter(v => {
    if (isVideo18Plus(v) && !unlocked) return false;
    if (q) {
      if (q.includes('18+') && !unlocked) return false;
      const hay = `${v.title || ''} ${v.description || ''} ${v.category || ''} ${v.badge || ''} ${v.custom_badge || ''}`.toLowerCase();
      return hay.includes(q);
    }
    if (watchlistOnly) {
      if (!favSet.has(String(v.id))) return false;
    } else {
      if (v.is_coming_soon || v.is_verified_playable === false) return false;
      if (mainSectionType !== 'all' && getVideoMainType(v) !== mainSectionType) return false;
      if (mainSectionType === 'movie' && selectedMovieSubCat !== 'all' && !videoHasMovieSubCategory(v, selectedMovieSubCat)) return false;
      if (cat !== 'all' && !videoHasCategory(v, cat)) return false;
    }
    return true;
  });

  const sortMode = sortSelect ? sortSelect.value : 'newest';
  if (sortMode === 'popular') {
    filtered.sort((a, b) => Number(b.views_count || 0) - Number(a.views_count || 0));
  } else if (sortMode === 'title') {
    filtered.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  } else {
    filtered.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  }
  return filtered;
}

function renderSearchDropdown() {
  const dropdown = $('searchDropdown');
  if (!dropdown || !search) return;
  const rawQ = search.value.trim();
  const q = rawQ.toLowerCase();
  if (!q) {
    dropdown.hidden = true;
    dropdown.innerHTML = '';
    return;
  }

  const matches = getFilteredVideos().slice(0, 8);
  const totalFound = matches.length;

  dropdown.innerHTML = '';
  dropdown.hidden = false;

  const header = document.createElement('div');
  header.className = 'px-3.5 py-2 border-b border-white/10 flex items-center justify-between text-[11px] text-on-surface-variant bg-[#181818]';
  header.innerHTML = `<span>Results for <strong class="text-white">"${rawQ.replace(/[<>&"]/g, '')}"</strong></span><span>${totalFound} found</span>`;
  dropdown.append(header);

  if (!totalFound) {
    const emptyRow = document.createElement('div');
    emptyRow.className = 'p-4 text-center text-xs text-on-surface-variant';
    emptyRow.textContent = 'No matching Movies or TV Shows found.';
    dropdown.append(emptyRow);
    return;
  }

  if (matches.length > 0) {
    const videoHeader = document.createElement('div');
    videoHeader.className = 'px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white/80 bg-[#0a0a0a] border-b border-white/10 flex items-center gap-1.5';
    videoHeader.innerHTML = '<span class="material-symbols-outlined text-[13px] text-primary-container">movie</span><span>Movies &amp; TV Series</span>';
    dropdown.append(videoHeader);

    matches.forEach(v => {
      const row = document.createElement('a');
      const streamReady = hasVideoStream(v);
      const isTempDown = Boolean(v.is_temporarily_down);
      row.href = `${watchUrlFor(v)}${streamReady ? '#preview-player' : ''}`;
      row.className = 'flex items-center gap-3 px-3.5 py-2.5 bg-[#141414] hover:bg-[#242424] border-b border-white/10 last:border-none transition-colors no-underline group';
      const year = getVideoYear(v);
      const mType = getVideoMainType(v) === 'series' ? 'SERIES' : 'MOVIE';
      const qTag = getVideoQuality(v);
      const genres = formatVideoGenres(v.category, mType);
      row.innerHTML = `
        <div class="w-10 h-14 rounded overflow-hidden bg-surface-container shrink-0 border border-white/10">
          ${v.thumbnail_url
            ? `<img src="${v.thumbnail_url.replaceAll('"', '&quot;')}" alt="" class="w-full h-full object-cover${isTempDown ? ' opacity-65' : ''}">`
            : `<div class="w-full h-full flex items-center justify-center text-[9px] text-primary-container font-bold">NOVA</div>`
          }
        </div>
        <div class="min-w-0 flex-1">
          <h4 class="text-xs font-bold text-white group-hover:text-primary transition-colors truncate">${(v.title || 'Untitled').replace(/[<>&]/g, '')}</h4>
          <p class="text-[10px] text-on-surface-variant truncate mt-0.5">${genres.replace(/[<>&]/g, '')} • ${year}</p>
          <div class="flex items-center gap-1.5 mt-1">
            <span class="px-1.5 py-0.5 rounded-sm bg-white/10 text-[9px] font-bold text-white uppercase">${mType}</span>
            <span class="px-1.5 py-0.5 rounded-sm border border-white/25 text-[9px] font-bold text-white uppercase">${qTag}</span>
            ${isTempDown
              ? `<span class="px-1.5 py-0.5 rounded-sm bg-amber-500/90 text-[9px] font-black text-black uppercase">Temporary Down</span>`
              : `<span class="px-1.5 py-0.5 rounded-sm bg-primary-container text-[9px] font-bold text-white uppercase">${streamReady ? '▶ Play' : '⬇ Download'}</span>`
            }
          </div>
        </div>
      `;
      dropdown.append(row);
    });
  }
}

function syncCatalogFromStore(allVideos, allSeasons = [], refreshRows = false) {
  if (Array.isArray(allSeasons) && allSeasons.length) {
    seriesVideoIds = new Set(allSeasons.map(r => String(r.video_id)).filter(Boolean));
    seriesStreamVideoIds = new Set(
      allSeasons
        .filter(r => (r.nova_series_episodes || []).some(ep => (ep.stream_url || '').trim()))
        .map(r => String(r.video_id))
        .filter(Boolean)
    );
  }
  if (Array.isArray(allVideos) && allVideos.length) {
    videos = allVideos
      .map(v => ({ ...v, is_featured: !!v.is_featured }))
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    rebuildSlugVideoIndex();
  }
  const rawQuery = (search ? search.value : '').trim();
  const isSearching = rawQuery.length > 0;
  updateMainSectionTabsUI();
  if (refreshRows && !isSearching && !watchlistOnly) {
    renderNetflixRows();
  }
  render();
}

function renderPagination(totalItems) {
  if (!paginationBar) return;
  paginationBar.innerHTML = '';
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  if (totalItems <= PAGE_SIZE) {
    paginationBar.hidden = true;
    return;
  }
  paginationBar.hidden = false;

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.disabled = currentPage <= 1;
  prevBtn.className = 'flex items-center gap-1 px-3.5 py-2 rounded-md bg-surface-container-low border border-white/15 text-on-surface-variant hover:text-white hover:border-white/40 disabled:opacity-40 transition-all text-xs font-bold';
  prevBtn.innerHTML = '<span class="material-symbols-outlined text-sm">chevron_left</span> Prev';
  prevBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      render();
      if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
    }
  });
  paginationBar.append(prevBtn);

  const pagesToShow = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) {
      pagesToShow.push(p);
    } else if (pagesToShow[pagesToShow.length - 1] !== '...') {
      pagesToShow.push('...');
    }
  }

  pagesToShow.forEach(item => {
    if (item === '...') {
      const dots = document.createElement('span');
      dots.className = 'text-outline px-2';
      dots.textContent = '...';
      paginationBar.append(dots);
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = item === currentPage
        ? 'w-9 h-9 rounded-md bg-primary-container text-white font-bold cyan-glow flex items-center justify-center text-xs'
        : 'w-9 h-9 rounded-md bg-surface-container-low border border-white/15 text-on-surface-variant hover:text-white hover:border-white/40 transition-all flex items-center justify-center text-xs font-semibold';
      btn.textContent = String(item);
      btn.addEventListener('click', () => {
        currentPage = item;
        render();
        if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
      });
      paginationBar.append(btn);
    }
  });

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.disabled = currentPage >= totalPages;
  nextBtn.className = 'flex items-center gap-1 px-3.5 py-2 rounded-md bg-surface-container-low border border-white/15 text-on-surface-variant hover:text-white hover:border-white/40 disabled:opacity-40 transition-all text-xs font-bold';
  nextBtn.innerHTML = 'Next <span class="material-symbols-outlined text-sm">chevron_right</span>';
  nextBtn.addEventListener('click', () => {
    if (currentPage < totalPages) {
      currentPage++;
      render();
      if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
    }
  });
  paginationBar.append(nextBtn);
}

function render() {
  if (!grid) return;
  updateMainSectionTabsUI();
  const rawQuery = (search ? search.value : '').trim();
  const isSearching = rawQuery.length > 0;
  const hideHeroAndRows = isSearching || watchlistOnly;

  // When searching or viewing My List, bring #library results right to the top of the screen
  const heroEl = $('homeHero');
  const shelvesWrap = $('netflixShelvesWrapper');
  const comingEl = $('comingSoonSection');
  const historyEl = $('historySection');
  const libEl = $('library');
  if (hideHeroAndRows) {
    if (heroEl) heroEl.hidden = true;
    if (shelvesWrap) shelvesWrap.hidden = true;
    if (libEl) libEl.className = 'px-4 sm:px-6 md:px-12 pt-28 pb-10';
  } else {
    if (heroEl) heroEl.hidden = homepageSettings.sections?.featured === false;
    if (shelvesWrap) shelvesWrap.hidden = false;
    if (libEl) libEl.className = 'px-4 sm:px-6 md:px-12 pt-6 pb-10 border-t border-white/10 mt-4';
    if (comingEl && homepageSettings.sections?.coming !== false && $('comingGrid')?.children.length) {
      comingEl.hidden = false;
    }
    renderHistory();
  }

  const list = getFilteredVideos();
  const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const searchActorsSection = $('searchActorsSection');
  if (searchActorsSection) searchActorsSection.hidden = true;

  if (viewMode === 'list') {
    grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5';
  } else {
    grid.className = 'grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-6 gap-2.5 sm:gap-3.5 md:gap-4';
  }

  const headingTitle = $('libraryHeadingTitle');
  const headingSub = $('libraryHeadingSub');
  if (headingTitle && headingSub) {
    const sectionPrefix = mainSectionType === 'movie'
      ? 'Movies'
      : (mainSectionType === 'series' ? 'TV Shows & Web Series' : 'Trending & Latest Releases');

    if (isSearching) {
      headingTitle.textContent = `Search Results: "${rawQuery}"`;
      headingSub.textContent = `Found ${list.length} matching title${list.length === 1 ? '' : 's'} on NOVA PLAY`;
    } else if (watchlistOnly) {
      headingTitle.textContent = 'My List (Saved Watchlist)';
      headingSub.textContent = 'Your personal bookmarked movies and series';
    } else if (mainSectionType === 'movie' && selectedMovieSubCat !== 'all') {
      headingTitle.textContent = `Movies — ${selectedMovieSubCat}`;
      headingSub.textContent = `Browsing ${selectedMovieSubCat} movies in 4K UHD & Full HD`;
    } else if (filter && filter.value !== 'all') {
      headingTitle.textContent = `${sectionPrefix} — ${filter.value}`;
      headingSub.textContent = `Browsing ${filter.value} titles on NOVA PLAY`;
    } else if (mainSectionType === 'movie') {
      headingTitle.textContent = 'Blockbuster Movies';
      headingSub.textContent = 'Full-length feature movies ready for instant playback & direct download';
    } else if (mainSectionType === 'series') {
      headingTitle.textContent = 'TV Shows & Web Series';
      headingSub.textContent = 'Complete seasons, episode packs & original series';
    } else {
      headingTitle.textContent = 'Trending & Latest Releases';
      headingSub.textContent = 'Mastered in 4K UHD & Full HD — stream instantly or download directly';
    }
  }

  const startIdx = (currentPage - 1) * PAGE_SIZE;
  const pageItems = list.slice(startIdx, startIdx + PAGE_SIZE);

  grid.innerHTML = '';
  pageItems.forEach(v => grid.append(card(v)));

  if ($('totalCount')) {
    if (list.length === 0) {
      $('totalCount').textContent = 'Showing 0 titles';
    } else {
      $('totalCount').textContent = `Showing ${startIdx + 1}-${startIdx + pageItems.length} of ${list.length} titles`;
    }
  }

  if (empty) empty.hidden = list.length !== 0;
  renderPagination(list.length);
}

// Render Netflix Continue Watching Row (with REAL synced playback progress bar & time left)
function renderHistory() {
  const section = $('historySection');
  const historyGrid = $('historyGrid');
  if (!section || !historyGrid) return;

  const unlocked = is18Unlocked();
  const watched = history()
    .map(id => videos.find(v => String(v.id) === id))
    .filter(v => v && (!isVideo18Plus(v) || unlocked));

  const hideHistory = homepageSettings.sections?.history === false || !watched.length;
  section.hidden = hideHistory;

  document.querySelectorAll('a[href="#historySection"]').forEach(link => {
    link.hidden = homepageSettings.sections?.history === false;
  });

  let progressMap = {};
  try { progressMap = JSON.parse(localStorage.getItem('nova_watch_progress_map_v1') || '{}') || {}; } catch {}

  historyGrid.innerHTML = '';
  watched.forEach((v) => {
    const detailsHref = `${watchUrlFor(v)}#preview-player`;
    const rec = progressMap[String(v.id)] || null;
    const hasRealProg = Boolean(rec && Number(rec.dur) > 30 && Number(rec.cur) > 0);
    const progressPct = hasRealProg
      ? Math.max(3, Math.min(99, Number(rec.pct) || Math.round((Number(rec.cur) / Number(rec.dur)) * 100)))
      : 4;
    const remMins = hasRealProg ? Math.max(1, Math.ceil((Number(rec.dur) - Number(rec.cur)) / 60)) : 0;
    const isSeriesRec = getVideoMainType(v) === 'series' || rec?.mediaType === 'tv';
    const progressLabel = hasRealProg
      ? (isSeriesRec && rec?.s && rec?.e ? `S${rec.s}:E${rec.e} • ${remMins}m left` : `${remMins}m left`)
      : formatVideoGenres(v.category, 'Feature');

    const cardEl = document.createElement('div');
    cardEl.className = 'group bg-[#181818] rounded-md border border-white/10 overflow-hidden hover:border-primary-container transition-all duration-300 w-36 sm:w-44 shrink-0 snap-start flex flex-col';

    cardEl.innerHTML = `
      <a href="${detailsHref}" class="relative aspect-video w-full overflow-hidden bg-surface-container block">
        ${(v.backdrop_url || v.thumbnail_url)
          ? `<img src="${(v.backdrop_url || v.thumbnail_url).replaceAll('"', '&quot;')}" alt="" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500">`
          : `<div class="w-full h-full flex items-center justify-center text-[9px] text-primary-container font-bold">NOVA</div>`
        }
        <div class="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-transparent"></div>
        <div class="absolute inset-0 flex items-center justify-center opacity-90 group-hover:opacity-100 transition-opacity bg-black/25">
          <div class="w-8 h-8 rounded-full bg-black/75 border-2 border-white text-white group-hover:bg-primary-container group-hover:border-primary-container flex items-center justify-center transition-colors">
            <span class="material-symbols-outlined text-[18px] pl-[1px]" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
          </div>
        </div>
        ${hasRealProg ? `<span class="absolute bottom-2 right-1.5 px-1.5 py-0.5 rounded-sm bg-black/85 border border-white/15 text-[8.5px] font-extrabold text-white/95 tabular-nums">${progressPct}%</span>` : ''}
        <div class="absolute bottom-0 left-0 w-full h-1 bg-white/25">
          <div class="h-full bg-primary-container transition-[width] duration-300" style="width: ${progressPct}%;"></div>
        </div>
      </a>
      <div class="p-2 flex items-start justify-between flex-1 gap-1 bg-[#181818]">
        <a href="${detailsHref}" class="min-w-0 flex-1">
          <h3 class="text-xs font-bold text-white group-hover:text-primary transition-colors truncate">${(v.title || 'Untitled').replace(/[<>&]/g, '')}</h3>
          <p class="text-[10px] text-on-surface-variant truncate">${progressLabel.replace(/[<>&]/g, '')}</p>
        </a>
        <button type="button" data-remove-history="${v.id}" aria-label="Remove from history" title="Remove from row" class="text-outline hover:text-white transition-colors shrink-0">
          <span class="material-symbols-outlined text-sm">close</span>
        </button>
      </div>
    `;

    const rmBtn = cardEl.querySelector('[data-remove-history]');
    if (rmBtn) {
      rmBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const next = history().filter(id => id !== String(v.id));
        write('nova_history', next);
        try {
          const curMap = JSON.parse(localStorage.getItem('nova_watch_progress_map_v1') || '{}') || {};
          delete curMap[String(v.id)];
          localStorage.setItem('nova_watch_progress_map_v1', JSON.stringify(curMap));
        } catch {}
        renderHistory();
      });
    }

    historyGrid.append(cardEl);
  });
}

// Render Billboard Hero Section (Adapts structurally for Netflix, JioHotstar, Prime Video & Apple TV+)
function renderFeatured() {
  let list = videos.filter(v => v.is_featured && !isVideo18Plus(v) && !v.is_temporarily_down).slice(0, 8);
  if (!list.length) {
    list = videos.filter(v => !isVideo18Plus(v) && !v.is_coming_soon && !v.is_temporarily_down).slice(0, 8);
  }
  if (!list.length) {
    list = videos.filter(v => !isVideo18Plus(v) && !v.is_coming_soon).slice(0, 8);
  }
  const heroSection = $('homeHero');
  const heroBg = $('heroBg');
  const heroBadges = $('heroBadges');
  const heroEyebrow = $('heroEyebrow');
  const heroTitle = $('heroTitle');
  const heroDesc = $('heroDesc');
  const heroPlayBtn = $('heroPlayBtn');
  const heroWatchlistBtn = $('heroWatchlistBtn');
  const heroMoreBtn = $('heroMoreBtn');
  const heroMaturityRightBadge = $('heroMaturityRightBadge');
  const nav = $('heroSliderNav');
  const switchers = $('heroQuickSwitchers');

  // Mobile Hero Elements
  const heroMobilePoster = $('heroMobilePoster');
  const heroMobileEyebrow = $('heroMobileEyebrow');
  const heroMobileTitle = $('heroMobileTitle');
  const heroMobileTags = $('heroMobileTags');
  const heroMobilePlayBtn = $('heroMobilePlayBtn');
  const heroMobileListBtn = $('heroMobileListBtn');

  if (heroTimer) {
    clearInterval(heroTimer);
    heroTimer = null;
  }

  if (!list.length) {
    if (heroSection && videos.length > 0) heroSection.hidden = true;
    if (nav) nav.hidden = true;
    if (switchers) switchers.hidden = true;
    return;
  }
  const isCurrentlySearching = Boolean(search && search.value.trim().length > 0);
  if (heroSection && homepageSettings.sections?.featured !== false && !isCurrentlySearching && !watchlistOnly) {
    heroSection.hidden = false;
  }
  if ($('heroSlider')) $('heroSlider').classList.remove('opacity-0');
  if ($('heroMobileContent')) $('heroMobileContent').classList.remove('opacity-0');
  if ($('heroMobilePrev')) $('heroMobilePrev').hidden = list.length < 2;
  if ($('heroMobileNext')) $('heroMobileNext').hidden = list.length < 2;

  slideIndex = ((slideIndex % list.length) + list.length) % list.length;
  const v = list[slideIndex];
  const detailsHref = watchUrlFor(v);
  const isSeries = getVideoMainType(v) === 'series';
  const mType = isSeries ? 'SERIES' : 'FILM';
  const customTag = getBadgeText(v);
  const matchText = getMatchScoreText(v);
  const qTag = getVideoQuality(v);
  const yr = getVideoYear(v);
  const streamReady = hasVideoStream(v);

  if (v.thumbnail_url || v.backdrop_url) {
    const deskBg = (v.backdrop_url || v.thumbnail_url).replaceAll('"', '%22');
    const mobBg = (v.thumbnail_url || v.backdrop_url).replaceAll('"', '%22');
    if (heroBg) heroBg.style.backgroundImage = `url("${deskBg}")`;
    if (heroMobilePoster) {
      heroMobilePoster.setAttribute('data-poster-bg', mobBg);
      heroMobilePoster.setAttribute('data-backdrop-bg', deskBg);
      const activeOtt = window.NovaOTT?.getTheme?.() || 'netflix';
      heroMobilePoster.style.backgroundImage = `url("${activeOtt === 'prime' ? deskBg : mobBg}")`;
    }
  }

  const activeOttThemeId = window.NovaOTT?.getTheme?.() || 'netflix';
  const ottPlayCta = window.NovaOTT?.themes?.[activeOttThemeId]?.playCta || 'Play';

  if (heroBadges) {
    heroBadges.innerHTML = `
      <span class="inline-flex items-center gap-1 bg-[#E50914] text-white text-[10px] font-black px-2 py-0.5 rounded-[2px] uppercase tracking-wider shadow">${customTag || 'TOP 10'}</span>
      <span class="text-sm font-extrabold text-white">#${slideIndex + 1} in ${isSeries ? 'TV Shows' : 'Movies'} Today</span>
      <span class="ott-match-badge text-[#46d369] text-sm font-extrabold ml-1">${matchText}</span>
      <span class="text-white/90 text-xs font-bold">${yr}</span>
      <span class="border border-white/40 text-white text-[10px] uppercase px-1.5 py-0.5 rounded-[2px] font-bold">${qTag}</span>
    `;
  }

  if (heroEyebrow) {
    heroEyebrow.textContent = `${mType} • ${formatVideoGenres(v.category, 'ORIGINAL').toUpperCase()}`;
  }

  if (heroTitle) {
    const [part1, part2] = splitHeroTitle(v.title || 'Featured Movie');
    heroTitle.innerHTML = '';
    const s1 = document.createElement('span');
    s1.textContent = part1 + (part2 ? ' ' : '');
    heroTitle.append(s1);
    if (part2) {
      const s2 = document.createElement('span');
      s2.className = 'text-[#E50914]';
      s2.textContent = part2;
      heroTitle.append(s2);
    }
  }

  if (heroDesc) {
    heroDesc.textContent = v.description || 'Stream in crystal-clear 4K HDR or download directly to your device from the NOVA PLAY high-speed vault.';
  }

  if (heroPlayBtn) {
    if (streamReady) {
      heroPlayBtn.href = `${detailsHref}#preview-player`;
      heroPlayBtn.innerHTML = `<span class="material-symbols-outlined text-[24px]" style="font-variation-settings: 'FILL' 1;">play_arrow</span><span class="ott-hero-play-label">${ottPlayCta}</span>`;
    } else {
      heroPlayBtn.href = detailsHref;
      heroPlayBtn.innerHTML = `<span class="material-symbols-outlined text-[22px]" style="font-variation-settings: 'FILL' 1;">download</span><span>Download</span>`;
    }
  }
  if (heroMoreBtn) heroMoreBtn.href = detailsHref;

  if (heroMaturityRightBadge) {
    heroMaturityRightBadge.textContent = `${isVideo18Plus(v) ? '18+' : 'TV-MA'} • ${qTag}`;
  }

  // Populate Mobile Framed Poster Card
  if (heroMobileEyebrow) {
    heroMobileEyebrow.textContent = mType;
  }
  if (heroMobileTitle) {
    heroMobileTitle.textContent = v.title || 'Featured Title';
  }
  if (heroMobileTags) {
    const rawGenres = parseVideoGenres(v.category);
    const firstGenre = (rawGenres[0] || '').replace(/\s*\([^)]*\)/g, '').trim();
    const pills = [
      `<span class="ott-match-badge text-[#46d369] font-extrabold whitespace-nowrap">${matchText}</span>`,
      `<span class="whitespace-nowrap">${yr}</span>`,
      `<span class="border border-white/30 px-1 py-0.5 rounded-[2px] text-[10px] font-bold leading-none whitespace-nowrap">${qTag}</span>`,
      ...(firstGenre ? [`<span class="whitespace-nowrap">${firstGenre.replace(/[<>&]/g, '')}</span>`] : [])
    ];
    heroMobileTags.innerHTML = pills.join('<span class="ott-hero-dot text-[#E50914]">•</span>');
  }
  if (heroMobilePlayBtn) {
    heroMobilePlayBtn.href = streamReady ? `${detailsHref}#preview-player` : detailsHref;
    heroMobilePlayBtn.innerHTML = `
      <span class="material-symbols-outlined text-[20px]" style="font-variation-settings: 'FILL' 1;">${streamReady ? 'play_arrow' : 'download'}</span>
      <span class="${streamReady ? 'ott-hero-play-label' : ''}">${streamReady ? ottPlayCta : 'Download'}</span>
    `;
  }

  const syncHeroFavButtons = () => {
    const fav = favorites().includes(String(v.id));
    if (heroWatchlistBtn) {
      heroWatchlistBtn.innerHTML = `<span class="material-symbols-outlined text-xl">${fav ? 'check' : 'add'}</span>`;
      heroWatchlistBtn.title = fav ? 'In My List' : 'Add to My List';
    }
    if (heroMobileListBtn) {
      heroMobileListBtn.innerHTML = `
        <span class="material-symbols-outlined text-[19px]">${fav ? 'check' : 'add'}</span>
        <span class="ott-hero-list-label">${fav ? 'In My List' : 'My List'}</span>
      `;
    }
  };
  syncHeroFavButtons();

  const onHeroToggleFav = () => {
    toggleFavorite(v.id);
    syncHeroFavButtons();
    renderNetflixRows();
    render();
  };
  if (heroWatchlistBtn) heroWatchlistBtn.onclick = onHeroToggleFav;
  if (heroMobileListBtn) heroMobileListBtn.onclick = onHeroToggleFav;

  if (nav) nav.hidden = list.length < 2;

  if (switchers) {
    switchers.hidden = true;
  }

  clearTimeout(heroPrewarmTimer);
  if (v && !v.is_temporarily_down && !v.is_coming_soon) {
    heroPrewarmTimer = setTimeout(() => prewarmTitleForWatch(v), 600);
  }

  if (list.length > 1) startHeroTimer();
}

function getHeroListLength() {
  const feat = videos.filter(v => v.is_featured && !isVideo18Plus(v)).slice(0, 8);
  if (feat.length) return feat.length;
  return videos.filter(v => !isVideo18Plus(v) && !v.is_coming_soon).slice(0, 8).length;
}

function startHeroTimer() {
  if (heroTimer) clearInterval(heroTimer);
  const n = getHeroListLength();
  if (n > 1) heroTimer = setInterval(() => moveSlide(1), 5500);
}

function moveSlide(delta) {
  const n = getHeroListLength();
  if (n > 1) {
    slideIndex = (slideIndex + delta + n) % n;
    renderFeatured();
  }
}

if ($('heroPrev')) $('heroPrev').addEventListener('click', () => { moveSlide(-1); startHeroTimer(); });
if ($('heroNext')) $('heroNext').addEventListener('click', () => { moveSlide(1); startHeroTimer(); });
if ($('heroMobilePrev')) $('heroMobilePrev').addEventListener('click', () => { moveSlide(-1); startHeroTimer(); });
if ($('heroMobileNext')) $('heroMobileNext').addEventListener('click', () => { moveSlide(1); startHeroTimer(); });

const heroEl = $('homeHero');
if (heroEl) {
  heroEl.addEventListener('touchstart', e => { heroTouchStart = e.changedTouches[0].clientX; }, { passive: true });
  heroEl.addEventListener('touchend', e => {
    const dx = e.changedTouches[0].clientX - heroTouchStart;
    if (Math.abs(dx) > 45) {
      moveSlide(dx < 0 ? 1 : -1);
      startHeroTimer();
    }
  }, { passive: true });
}

// Upcoming Premiere & Live Countdown Section
function computeCountdown(releaseDateStr) {
  const target = new Date(releaseDateStr + 'T00:00:00');
  const diff = target.getTime() - Date.now();
  if (Number.isNaN(target.getTime()) || diff <= 0) {
    return { days: '00', hours: '00', mins: '00', secs: '00' };
  }
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const mins = Math.floor((diff / (1000 * 60)) % 60);
  const secs = Math.floor((diff / 1000) % 60);
  const pad = n => String(n).padStart(2, '0');
  return { days: pad(days), hours: pad(hours), mins: pad(mins), secs: pad(secs) };
}

async function loadComingSoon() {
  const section = $('comingSoonSection');
  const root = $('comingGrid');
  if (!section || !root) return;
  if (homepageSettings.sections?.coming === false) {
    section.hidden = true;
    return;
  }
  try {
    const { data, error } = await supabase
      .from('nova_coming_soon')
      .select('id,title,poster_url,release_date,description')
      .order('release_date', { ascending: true });
    if (error) throw error;

    const comingRows = (data || []).map(x => ({
      id: x.id,
      videoId: null,
      title: x.title || 'Upcoming Release',
      poster_url: x.poster_url || '',
      release_date: x.release_date || '',
      description: x.description || ''
    }));

    const seenTitles = new Set(comingRows.map(x => x.title.trim().toLowerCase()));
    videos.filter(v => v.is_coming_soon && !isVideo18Plus(v)).forEach(v => {
      const key = (v.title || '').trim().toLowerCase();
      if (!seenTitles.has(key)) {
        seenTitles.add(key);
        comingRows.push({
          id: `v-${v.id}`,
          videoId: v.id,
          title: v.title || 'Upcoming Release',
          poster_url: v.thumbnail_url || '',
          release_date: '',
          created_at: v.created_at,
          description: v.description || ''
        });
      }
    });

    root.innerHTML = '';
    if (!comingRows.length) {
      section.hidden = true;
      return;
    }

    const fallbackPoster = 'https://lh3.googleusercontent.com/aida-public/AB6AXuDgpDFz7Ofb7v5-GsYpVvGsVuq6K4MIeEcvDcmCZkDG7lTKAvh4gf51XdowiM5O2wl_mrbhENtzRokqvZW4Ti2D0ZCVN5L9EiEBlzDPyx7D0xOz-PrgyZmj1YBLjpxmSnAs_SGWl62Fn9CL5Xi8MuZVI5ejzz_8xA_9qiM1lFMkWmI0-d869smtYiPfdi5oxgqsSFdvsIJ6GvPp5737xZOlR-EHtDdvnD1-jnWqsXQ';

    comingRows.forEach(item => {
      const hasDate = !!item.release_date;
      const parsed = hasDate ? new Date(item.release_date + 'T00:00:00') : null;
      const validDate = parsed && !Number.isNaN(parsed.getTime());
      const yearLabel = validDate
        ? String(parsed.getFullYear())
        : String(getYearFromDate(item.created_at));
      const shortDateBadge = validDate
        ? parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()
        : 'SOON';
      const subLabel = validDate
        ? `${yearLabel} • ${parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
        : yearLabel;
      const cd = hasDate ? computeCountdown(item.release_date) : null;
      const posterImg = (item.poster_url || fallbackPoster).replaceAll('"', '&quot;');

      const cardEl = document.createElement(item.videoId ? 'a' : 'div');
      if (item.videoId) {
        cardEl.href = `details?id=${encodeURIComponent(item.videoId)}`;
      }
      cardEl.className = 'group w-28 sm:w-32 md:w-36 shrink-0 snap-start flex flex-col cursor-pointer select-none no-underline';
      if (hasDate) cardEl.dataset.releaseDate = item.release_date;

      cardEl.innerHTML = `
        <div class="relative aspect-[2/3] w-full rounded-md overflow-hidden bg-[#181818] border border-white/10 shadow-md group-hover:border-primary-container poster-glow transition-all duration-300">
          <img src="${posterImg}" alt="${(item.title || '').replaceAll('"', '&quot;')}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500">
          <div class="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-black/25 pointer-events-none"></div>
          <span class="absolute top-1.5 left-1.5 bg-primary-container text-white text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded-sm tracking-wider leading-none shadow">
            ${shortDateBadge}
          </span>
          ${cd ? `
            <div class="absolute bottom-1.5 left-1.5 right-1.5 bg-black/90 backdrop-blur-md border border-white/15 rounded-sm px-1.5 py-1 flex items-center justify-between text-[8px] font-bold text-white leading-tight">
              <span class="text-primary-container uppercase tracking-wider text-[7px] font-extrabold">IN</span>
              <span><b data-cd-days>${cd.days}</b>d <b data-cd-hours>${cd.hours}</b>h <b data-cd-mins>${cd.mins}</b>m <b data-cd-secs class="text-primary">${cd.secs}</b>s</span>
            </div>
          ` : ''}
        </div>
        <h3 class="text-xs font-bold text-white group-hover:text-primary transition-colors truncate mt-1.5 leading-tight">${item.title || 'Upcoming Premiere'}</h3>
        <p class="text-[10px] text-on-surface-variant mt-0.5 truncate leading-none">${subLabel}</p>
      `;

      const img = cardEl.querySelector('img');
      if (img) img.onerror = () => { img.src = fallbackPoster; };

      root.append(cardEl);
    });

    section.hidden = false;

    if (comingTimer) clearInterval(comingTimer);
    comingTimer = setInterval(() => {
      root.querySelectorAll('[data-release-date]').forEach(el => {
        const cd = computeCountdown(el.dataset.releaseDate);
        const dEl = el.querySelector('[data-cd-days]');
        const hEl = el.querySelector('[data-cd-hours]');
        const mEl = el.querySelector('[data-cd-mins]');
        const sEl = el.querySelector('[data-cd-secs]');
        if (dEl) dEl.textContent = cd.days;
        if (hEl) hEl.textContent = cd.hours;
        if (mEl) mEl.textContent = cd.mins;
        if (sEl) sEl.textContent = cd.secs;
      });
    }, 1000);
  } catch (err) {
    console.error('Coming Soon load failed:', err);
    section.hidden = true;
  }
}

// Public homepage controls: maintenance mode, popup announcement and section visibility/order
let homepageSettings = {
  maintenance: false,
  maintenance_message: '',
  sections: { featured: true, coming: true, history: true },
  order: ['featured', 'history', 'library', 'coming']
};
let popupSettings = { enabled: false, title: '', body: '', button: 'Got it', link: '' };
const ADMIN_EMAIL = 'noyon.me2022@gmail.com';

async function fetchSiteControls() {
  try {
    const { data, error } = await supabase.from('nova_site_settings').select('key,value').in('key', ['homepage', 'popup']);
    if (error) throw error;
    for (const row of (data || [])) {
      if (row.key === 'homepage') {
        homepageSettings = {
          ...homepageSettings,
          ...(row.value || {}),
          sections: { ...homepageSettings.sections, ...(row.value?.sections || {}) }
        };
      }
      if (row.key === 'popup') {
        popupSettings = { ...popupSettings, ...(row.value || {}) };
      }
    }
  } catch (err) {
    console.warn('NOVA site controls could not be loaded:', err.message || err);
  }
}

async function applyMaintenanceMode() {
  // Handled globally by maintenance.js (which shows the Netflix Maintenance Screen to all visitors,
  // and shows an "Admin: Preview Live Site" dismiss button when signed in as Admin).
}

function applyHomepageLayout() {
  const hero = $('homeHero');
  const shelvesWrap = $('netflixShelvesWrapper');
  const coming = $('comingSoonSection');
  const library = $('library');
  const historySection = $('historySection');
  if (hero) hero.hidden = homepageSettings.sections?.featured === false;
  if (coming && homepageSettings.sections?.coming === false) coming.hidden = true;
  if (historySection && homepageSettings.sections?.history === false) historySection.hidden = true;
}

function showAnnouncement() {
  if (homepageSettings.maintenance || !popupSettings.enabled || sessionStorage.getItem('nova_popup_dismissed') === 'yes') return;
  const modalEl = document.createElement('div');
  modalEl.className = 'announcement-modal';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');

  const panel = document.createElement('section');
  panel.className = 'announcement-panel';

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'absolute top-4 right-4 w-8 h-8 rounded-md bg-white/10 text-on-surface-variant hover:text-white flex items-center justify-center';
  close.setAttribute('aria-label', 'Close');
  close.textContent = '×';

  const title = document.createElement('h2');
  title.className = 'text-xl font-headline-md font-bold text-white mb-2';
  title.textContent = popupSettings.title || 'Announcement';

  const body = document.createElement('p');
  body.className = 'text-sm text-on-surface-variant mb-6 whitespace-pre-line';
  body.textContent = popupSettings.body || '';

  const actions = document.createElement('div');
  actions.className = 'flex justify-end';

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'px-6 py-2.5 rounded-md bg-primary-container hover:bg-[#f6121d] text-white text-xs font-bold cyan-glow';
  dismiss.textContent = popupSettings.button || 'Got it';

  const dismissPopup = () => {
    sessionStorage.setItem('nova_popup_dismissed', 'yes');
    modalEl.remove();
  };
  dismiss.addEventListener('click', () => {
    dismissPopup();
    if (popupSettings.link) window.open(popupSettings.link, '_blank', 'noopener,noreferrer');
  });
  close.addEventListener('click', dismissPopup);
  modalEl.addEventListener('click', e => { if (e.target === modalEl) dismissPopup(); });

  actions.append(dismiss);
  panel.append(close, title, body, actions);
  modalEl.append(panel);
  document.body.append(modalEl);
}

// 18+ PIN Modal Verification
const modal = $('pinModal');
const pinInput = $('pinInput');

function openPin() {
  if (!modal) return;
  modal.hidden = false;
  modal.classList.remove('hidden');
  if (pinInput) {
    pinInput.value = '';
    setTimeout(() => pinInput.focus(), 50);
  }
  if ($('pinMessage')) $('pinMessage').textContent = '';
}

function closePin() {
  if (!modal) return;
  modal.hidden = true;
  modal.classList.add('hidden');
}

if ($('pinClose')) $('pinClose').addEventListener('click', closePin);
if (modal) modal.addEventListener('click', e => { if (e.target === modal) closePin(); });

function unlock18() {
  sessionStorage.setItem('nova_18plus_unlocked', 'yes');
  if (filter) filter.value = '18+';
  watchlistOnly = false;
  currentPage = 1;
  updateWatchlistBtnUI();
  renderCategoryPills();
  renderSearchDropdown();
  renderNotifyDropdown();
  updateNotifyDot();
  renderNetflixRows();
  render();
  renderHistory();
  closePin();
  if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
}

if ($('pinForm')) {
  $('pinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pin = (pinInput ? pinInput.value : '').trim();
    if (!/^[0-9]{4,8}$/.test(pin)) {
      if ($('pinMessage')) $('pinMessage').textContent = 'Enter a 4–8 digit PIN.';
      return;
    }
    const btn = $('pinForm').querySelector('button[type="submit"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'VERIFYING…';
    }
    const { data, error } = await supabase.rpc('verify_18plus_pin', { p_pin: pin });
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'UNLOCK 18+ VAULT';
    }
    if (error) {
      if ($('pinMessage')) $('pinMessage').textContent = 'PIN verification is not configured. Ask admin to run the 18+ SQL.';
      return;
    }
    if (data === true) {
      unlock18();
    } else {
      if ($('pinMessage')) $('pinMessage').textContent = 'Incorrect PIN. Try again.';
      if (pinInput) {
        pinInput.value = '';
        pinInput.focus();
      }
    }
  });
}

// New Arrivals Notification Bell Dropdown
function getNewArrivals() {
  const unlocked = is18Unlocked();
  return videos
    .filter(v => (!isVideo18Plus(v) || unlocked))
    .slice()
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
    .slice(0, 8);
}

function formatArrivalTime(dateStr) {
  if (!dateStr) return 'New Release';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return 'New Release';
  const diffMs = Date.now() - d.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return 'Just Added';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function updateNotifyDot() {
  const dot = $('notifyDot');
  if (!dot) return;
  const list = getNewArrivals();
  if (!list.length) {
    dot.hidden = true;
    return;
  }
  const latestId = String(list[0].id);
  const seenId = localStorage.getItem('nova_last_seen_arrival_id');
  dot.hidden = seenId === latestId;
}

function renderNotifyDropdown() {
  const dropdown = $('notifyDropdown');
  if (!dropdown) return;
  const arrivals = getNewArrivals();

  dropdown.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'px-4 py-2.5 border-b border-white/10 flex items-center justify-between bg-[#181818]';
  header.innerHTML = `
    <div class="flex items-center gap-1.5">
      <span class="material-symbols-outlined text-primary-container text-base" style="font-variation-settings: 'FILL' 1;">notifications_active</span>
      <span class="text-xs font-headline-md font-bold text-white uppercase tracking-wider">New Arrivals</span>
    </div>
    <span class="px-2 py-0.5 rounded bg-primary-container text-[10px] font-bold text-white">${arrivals.length} New</span>
  `;
  dropdown.append(header);

  if (!arrivals.length) {
    const emptyRow = document.createElement('div');
    emptyRow.className = 'p-5 text-center text-xs text-on-surface-variant';
    emptyRow.textContent = 'No new Movies or Series uploaded yet.';
    dropdown.append(emptyRow);
    return;
  }

  arrivals.forEach((v, idx) => {
    const row = document.createElement('a');
    const streamReady = hasVideoStream(v);
    row.href = `${watchUrlFor(v)}${streamReady ? '#preview-player' : ''}`;
    row.className = 'flex items-center gap-3 px-3.5 py-2.5 bg-[#141414] hover:bg-[#242424] border-b border-white/10 last:border-none transition-colors no-underline group';
    const mType = getVideoMainType(v) === 'series' ? 'SERIES' : 'MOVIE';
    const qTag = getVideoQuality(v);
    const yr = getVideoYear(v);
    const genres = formatVideoGenres(v.category, mType);
    const timeLabel = formatArrivalTime(v.created_at);

    row.innerHTML = `
      <div class="relative w-11 h-14 rounded overflow-hidden bg-surface-container shrink-0 border border-white/10">
        ${v.thumbnail_url
          ? `<img src="${v.thumbnail_url.replaceAll('"', '&quot;')}" alt="" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300">`
          : `<div class="w-full h-full flex items-center justify-center text-[9px] text-primary-container font-bold">NOVA</div>`
        }
        ${idx < 2 ? `<span class="absolute top-0.5 left-0.5 bg-primary-container text-white text-[7px] font-extrabold px-1 rounded-sm uppercase">NEW</span>` : ''}
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-center justify-between gap-2">
          <h4 class="text-xs font-bold text-white group-hover:text-primary transition-colors truncate">${(v.title || 'Untitled').replace(/[<>&]/g, '')}</h4>
          <span class="text-[9px] text-on-surface-variant font-medium shrink-0">${timeLabel}</span>
        </div>
        <p class="text-[10px] text-on-surface-variant truncate mt-0.5">${genres.replace(/[<>&]/g, '')} • ${yr}</p>
        <div class="flex items-center gap-1.5 mt-1">
          <span class="px-1.5 py-0.5 rounded-sm bg-white/10 text-[9px] font-bold text-white uppercase">${mType}</span>
          <span class="px-1.5 py-0.5 rounded-sm border border-white/25 text-[9px] font-bold text-white uppercase">${qTag}</span>
          <span class="px-1.5 py-0.5 rounded-sm bg-primary-container text-[9px] font-bold text-white uppercase">${streamReady ? '▶ Play' : '⬇ Download'}</span>
        </div>
      </div>
    `;
    dropdown.append(row);
  });
}

if ($('notifyBellBtn')) {
  $('notifyBellBtn').addEventListener('click', e => {
    e.stopPropagation();
    const dropdown = $('notifyDropdown');
    if (!dropdown) return;
    if ($('searchDropdown')) $('searchDropdown').hidden = true;
    const willOpen = dropdown.hidden;
    if (willOpen) {
      renderNotifyDropdown();
      dropdown.hidden = false;
      const arrivals = getNewArrivals();
      if (arrivals.length) {
        localStorage.setItem('nova_last_seen_arrival_id', String(arrivals[0].id));
        updateNotifyDot();
      }
    } else {
      dropdown.hidden = true;
    }
  });
}

// Filters, Search, Sort, View Toggle, Watchlist Events
if (search) {
  let liveTmdbSearchTimer = null;
  const onSearchChange = () => {
    currentPage = 1;
    if ($('notifyDropdown')) $('notifyDropdown').hidden = true;
    renderSearchDropdown();
    render();
    const qVal = search.value.trim();
    clearTimeout(liveTmdbSearchTimer);
    if (qVal.length >= 2 && typeof window.__novaHydrateTmdbSearch === 'function') {
      liveTmdbSearchTimer = setTimeout(async () => {
        try {
          const res = await window.__novaHydrateTmdbSearch(qVal);
          if (res && Array.isArray(res.allVideos)) {
            videos = res.allVideos;
            rebuildSlugVideoIndex();
            if (search.value.trim() === qVal) {
              renderSearchDropdown();
              render();
            }
          }
        } catch {}
      }, 260);
    }
  };
  search.addEventListener('input', onSearchChange);
  search.addEventListener('search', onSearchChange);
  search.addEventListener('focus', () => {
    if ($('notifyDropdown')) $('notifyDropdown').hidden = true;
    if (search.value.trim()) renderSearchDropdown();
  });
  search.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if ($('searchDropdown')) $('searchDropdown').hidden = true;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if ($('searchDropdown')) $('searchDropdown').hidden = true;
      render();
      if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
    }
  });
}

document.addEventListener('click', e => {
  const wrap = $('searchWrap');
  const dropdown = $('searchDropdown');
  if (dropdown && !dropdown.hidden && wrap && !wrap.contains(e.target)) {
    dropdown.hidden = true;
  }
  const nWrap = $('notifyWrap');
  const nDropdown = $('notifyDropdown');
  if (nDropdown && !nDropdown.hidden && nWrap && !nWrap.contains(e.target)) {
    nDropdown.hidden = true;
  }
});

if (filter) {
  filter.addEventListener('change', () => {
    if (filter.value === '18+' && !is18Unlocked()) {
      filter.value = 'all';
      openPin();
      return;
    }
    currentPage = 1;
    renderCategoryPills();
    render();
  });
}

if (sortSelect) {
  sortSelect.addEventListener('change', () => {
    currentPage = 1;
    render();
  });
}

if ($('gridViewBtn') && $('listViewBtn')) {
  $('gridViewBtn').addEventListener('click', () => {
    viewMode = 'grid';
    $('gridViewBtn').className = 'p-1 rounded bg-primary-container text-white transition-colors';
    $('listViewBtn').className = 'p-1 rounded text-on-surface-variant hover:text-white transition-colors';
    render();
  });
  $('listViewBtn').addEventListener('click', () => {
    viewMode = 'list';
    $('listViewBtn').className = 'p-1 rounded bg-primary-container text-white transition-colors';
    $('gridViewBtn').className = 'p-1 rounded text-on-surface-variant hover:text-white transition-colors';
    render();
  });
}

const toggleWatchlistView = () => {
  watchlistOnly = !watchlistOnly;
  currentPage = 1;
  updateWatchlistBtnUI();
  updateMainSectionTabsUI();
  renderMovieSubPills();
  renderCategoryPills();
  render();
  if (watchlistOnly && $('library')) {
    $('library').scrollIntoView({ behavior: 'smooth' });
  }
};

if ($('watchlistFilterBtn')) {
  $('watchlistFilterBtn').addEventListener('click', toggleWatchlistView);
}
if ($('mobileBottomWatchlistBtn')) {
  $('mobileBottomWatchlistBtn').addEventListener('click', toggleWatchlistView);
}
if ($('mobileBottomNotifyBtn')) {
  $('mobileBottomNotifyBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const bell = $('notifyBellBtn');
    if (bell) bell.click();
  });
}
if ($('desktopMyListNav')) {
  $('desktopMyListNav').addEventListener('click', e => {
    e.preventDefault();
    toggleWatchlistView();
  });
}
if ($('mobileCategoriesJumpBtn')) {
  $('mobileCategoriesJumpBtn').addEventListener('click', () => {
    if (categoryPills) categoryPills.hidden = false;
    if ($('library')) $('library').scrollIntoView({ behavior: 'smooth' });
  });
}

const resetAllFilters = () => {
  if (search) search.value = '';
  if ($('searchDropdown')) $('searchDropdown').hidden = true;
  if (filter) filter.value = 'all';
  mainSectionType = 'all';
  selectedMovieSubCat = 'all';
  watchlistOnly = false;
  currentPage = 1;
  updateWatchlistBtnUI();
  updateMainSectionTabsUI();
  renderMovieSubPills();
  renderCategoryPills();
  render();
};

if ($('resetFiltersBtn')) $('resetFiltersBtn').addEventListener('click', resetAllFilters);
if ($('resetFiltersTopBtn')) $('resetFiltersTopBtn').addEventListener('click', resetAllFilters);
if ($('homeLogoLink')) {
  $('homeLogoLink').addEventListener('click', e => {
    e.preventDefault();
    resetAllFilters();
    if (location.search || location.hash) {
      window.history.replaceState(null, '', location.pathname);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

const switchMainSection = (targetType, scrollLib = false) => {
  mainSectionType = targetType || 'all';
  selectedMovieSubCat = 'all';
  if (mainSectionType === 'all' && filter) {
    filter.value = 'all';
  }
  watchlistOnly = false;
  currentPage = 1;
  updateWatchlistBtnUI();
  updateMainSectionTabsUI();
  renderMovieSubPills();
  renderCategoryPills();
  render();
  if (scrollLib && $('library')) {
    $('library').scrollIntoView({ behavior: 'smooth' });
  }
};

// Wire up Homepage Main Options: Latest Released, Movies & TV / Web Series
if ($('mainSectionTabs')) {
  $('mainSectionTabs').querySelectorAll('[data-main-type]').forEach(btn => {
    btn.addEventListener('click', () => switchMainSection(btn.dataset.mainType || 'all', false));
  });
}

document.querySelectorAll('[data-nav-main-type]').forEach(link => {
  link.addEventListener('click', () => {
    const targetType = link.getAttribute('data-nav-main-type');
    if (targetType) switchMainSection(targetType, true);
  });
});

if ($('netflixMobileBottomNav')) {
  $('netflixMobileBottomNav').querySelectorAll('[data-bottom-nav]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetType = btn.getAttribute('data-bottom-nav') || 'all';
      switchMainSection(targetType, targetType !== 'all');
      if (targetType === 'all') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });
}

if ($('clearHistory')) {
  $('clearHistory').addEventListener('click', () => {
    write('nova_history', []);
    renderHistory();
  });
}

async function load(attempt = 0) {
  renderMovieSubPills();
  renderCategoryPills();

  let result, seasonsRes, actorsRes, actorMoviesRes;
  try {
    [, result, seasonsRes, actorsRes, actorMoviesRes] = await Promise.all([
      fetchSiteControls(),
      fetchAllRows(() =>
        supabase
          .from('videos')
          .select('id,title,category,description,thumbnail_url,created_at,is_featured,views_count,visibility,badge,custom_badge,stream_url,terabox_url,drive_file_id,is_coming_soon')
          .eq('visibility', 'visible')
          .order('created_at', { ascending: false })
      ),
      fetchAllRows(() =>
        supabase
          .from('nova_series_seasons')
          .select('video_id, season_number, created_at, nova_series_episodes(stream_url)')
      ),
      fetchAllRows(() =>
        supabase
          .from('nova_actors')
          .select('id,name,photo_url,biography,gender,category')
          .order('name', { ascending: true })
      ),
      fetchAllRows(() =>
        supabase
          .from('nova_actor_movies')
          .select('actor_id,video_id')
      )
    ]);
  } catch (err) {
    console.warn('Catalog load attempt failed:', attempt, err);
    if (attempt < 2) {
      setTimeout(() => load(attempt + 1), 900);
      return;
    }
    result = { data: null, error: err };
    seasonsRes = { data: null, error: err };
    actorsRes = { data: null, error: err };
    actorMoviesRes = { data: null, error: err };
  }

  if (result?.error && attempt < 2) {
    setTimeout(() => load(attempt + 1), 900);
    return;
  }

  applyHomepageLayout();
  applyMaintenanceMode();
  showAnnouncement();

  if (!actorsRes.error && actorsRes.data) {
    actorsList = actorsRes.data;
    const actorById = new Map(actorsList.map(a => [String(a.id), a]));
    videoActorsMap = new Map();
    if (!actorMoviesRes.error && actorMoviesRes.data) {
      actorMoviesRes.data.forEach(row => {
        const vid = String(row.video_id || '');
        const act = actorById.get(String(row.actor_id || ''));
        if (vid && act) {
          if (!videoActorsMap.has(vid)) videoActorsMap.set(vid, []);
          videoActorsMap.get(vid).push(act);
        }
      });
    }
  }

  const latestSeasonAtByVideo = new Map();
  const seasonCountByVideo = new Map();
  if (!seasonsRes.error && seasonsRes.data) {
    seriesVideoIds = new Set(seasonsRes.data.map(r => String(r.video_id)).filter(Boolean));
    seriesStreamVideoIds = new Set(
      seasonsRes.data
        .filter(r => (r.nova_series_episodes || []).some(ep => (ep.stream_url || '').trim()))
        .map(r => String(r.video_id))
        .filter(Boolean)
    );
    seasonsRes.data.forEach(r => {
      const vid = String(r.video_id || '');
      if (!vid) return;
      seasonCountByVideo.set(vid, (seasonCountByVideo.get(vid) || 0) + 1);
      if (r.created_at) {
        const ts = new Date(r.created_at).getTime();
        const prev = latestSeasonAtByVideo.get(vid) || 0;
        if (Number.isFinite(ts) && ts > prev) {
          latestSeasonAtByVideo.set(vid, ts);
        }
      }
    });
  }

  if (result.error) {
    console.error('Public video query failed:', result.error);
    if (grid) {
      grid.innerHTML = '<div class="col-span-full rounded-xl bg-surface-container p-8 text-center text-error">Could not load the library. Please refresh later.</div>';
    }
    return;
  }

  videos = (result.data || []).map(v => {
    const vid = String(v.id);
    const vTs = v.created_at ? new Date(v.created_at).getTime() : 0;
    const sTs = latestSeasonAtByVideo.get(vid) || 0;
    const effectiveCreatedAt = (sTs > vTs && (seasonCountByVideo.get(vid) || 0) > 1)
      ? new Date(sTs).toISOString()
      : v.created_at;
    return {
      ...v,
      created_at: effectiveCreatedAt,
      is_featured: !!v.is_featured
    };
  }).sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  rebuildSlugVideoIndex();

  if (filter) {
    const old = filter.value;
    filter.innerHTML = '<option value="all">All categories</option>';
    categoryNames.forEach(c => {
      const o = document.createElement('option');
      o.value = c;
      o.textContent = c;
      filter.append(o);
    });
    filter.value = [...filter.options].some(o => o.value === old) ? old : 'all';
  }

  const urlQ = new URLSearchParams(location.search).get('q');
  if (urlQ && search) {
    search.value = urlQ.trim();
  }

  updateMainSectionTabsUI();
  renderMovieSubPills();
  renderCategoryPills();
  renderFeatured();
  renderNetflixRows();
  renderHistory();
  render();
  updateNotifyDot();
  if (typeof window.__novaHidePageLoader === 'function') {
    requestAnimationFrame(() => window.__novaHidePageLoader());
  }
  if (urlQ && search && search.value.trim()) {
    renderSearchDropdown();
  }
  loadComingSoon();

  if (typeof window.__novaExpandCatalogInBackground === 'function') {
    window.__novaExpandCatalogInBackground((allVids, allSeasons, meta) => {
      syncCatalogFromStore(allVids, allSeasons, true, meta);
    });
  }
}

// ==================== INSTANT POSTER TOUCH / HOVER / CLICK STREAM PRE-WARM + NETFLIX TRAILER PREVIEW ====================
// 1) Fires /api/prewarm-stream on finger-down / 120ms mouse hover so the watch page gets a hot stream + pre-cached segment immediately!
// 2) On Desktop mouse hover (520ms) or Mobile long-press (430ms), pops up a Netflix-style Trailer Preview Card with muted auto-play YouTube trailer, Unmute, Play, My List & Share!
function lookupVideoFromWatchTarget(target) {
  const link = target?.closest?.('a[href*="/watch/"]');
  if (!link) return null;
  const href = link.getAttribute('href') || '';
  const m = href.match(/\/watch\/([^/?#]+)/);
  if (!m) return null;
  let slug = '';
  try { slug = decodeURIComponent(m[1]).toLowerCase(); } catch { slug = m[1].toLowerCase(); }
  return slugToVideoMap.get(slug) || videos.find((v) => novaSlugify(v?.title || v?.id || '') === slug) || null;
}

function isPreviewEligibleCardLink(link) {
  if (!link) return false;
  if (link.closest('header, nav, footer, #homeHero, #heroSection, #novaHoverPreviewCard')) return false;
  return Boolean(link.closest('.nf-card, #videoGrid, #grid, #netflixRowsContainer, #historyGrid, #historyRow, #comingGrid, #comingSoonGrid'));
}

function escPreviewHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const homeTrailerKeyCache = new Map(); // `${mediaType}:${tmdbId}` -> { key, name }
let homeToastTimer = null;
function showHomeToast(msg, iconName = 'check_circle') {
  let toast = document.getElementById('novaHomeToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'novaHomeToast';
    toast.className = 'fixed bottom-20 md:bottom-7 left-1/2 -translate-x-1/2 z-[9600] px-4 py-2.5 rounded-full bg-[#141414]/95 border border-white/20 text-white text-xs font-bold shadow-2xl backdrop-blur-xl flex items-center gap-2 pointer-events-none transition-all duration-200';
    toast.style.opacity = '0';
    document.body.appendChild(toast);
  }
  toast.innerHTML = `<span class="material-symbols-outlined text-base text-[#E50914]">${escPreviewHtml(iconName)}</span><span>${escPreviewHtml(msg)}</span>`;
  toast.style.opacity = '1';
  clearTimeout(homeToastTimer);
  homeToastTimer = setTimeout(() => {
    if (toast) toast.style.opacity = '0';
  }, 2400);
}

async function shareTitleUrl(v) {
  if (!v) return;
  const fullUrl = `${window.location.origin}${watchUrlFor(v)}`;
  const shareTitle = `${v.title || 'NOVA PLAY'} — Watch Free 4K HDR | NOVA PLAY`;
  const shareText = `Watch ${v.title || 'this title'} in 4K HDR (${v.has_hindi ? 'Hindi & English Dual Audio' : 'HD'}) free on NOVA PLAY:`;
  try {
    if (navigator.share) {
      await navigator.share({ title: shareTitle, text: shareText, url: fullUrl });
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(fullUrl);
    showHomeToast('Share link copied! Ready for WhatsApp & Telegram', 'share');
  } catch {
    showHomeToast(fullUrl, 'link');
  }
}

async function fetchTrailerKeyForVideo(v) {
  const decoded = decodeVirtualIdLocal(v?.id);
  const mediaType = v?.media_type === 'tv' || decoded?.mediaType === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(v?.tmdb_id || decoded?.tmdbId || 0);
  if (!tmdbId) return { key: '', name: '' };
  const cKey = `${mediaType}:${tmdbId}`;
  if (homeTrailerKeyCache.has(cKey)) return homeTrailerKeyCache.get(cKey);
  try {
    const r = await fetch(`/api/trailer?type=${mediaType}&id=${tmdbId}`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return { key: '', name: '' };
    const data = await r.json();
    const out = { key: String(data?.key || ''), name: String(data?.name || '') };
    homeTrailerKeyCache.set(cKey, out);
    if (homeTrailerKeyCache.size > 150) {
      const oldest = homeTrailerKeyCache.keys().next().value;
      if (oldest) homeTrailerKeyCache.delete(oldest);
    }
    return out;
  } catch {
    return { key: '', name: '' };
  }
}

let previewBackdropEl = null;
let previewCardEl = null;
let previewOpenTimer = null;
let previewCloseTimer = null;
let activePreviewToken = 0;
let activePreviewVideo = null;
let activePreviewAnchor = null;
let activePreviewMode = 'desktop'; // 'desktop' | 'mobile'
let activePreviewMuted = true;
let suppressNextWatchClickTs = 0;

function ensurePreviewOverlayNodes() {
  if (!previewBackdropEl) {
    previewBackdropEl = document.createElement('div');
    previewBackdropEl.id = 'novaHoverPreviewBackdrop';
    previewBackdropEl.hidden = true;
    previewBackdropEl.className = 'fixed inset-0 z-[9490] bg-black/75 backdrop-blur-sm transition-opacity duration-200';
    previewBackdropEl.addEventListener('click', () => closeHoverPreview(true));
    document.body.appendChild(previewBackdropEl);
  }
  if (!previewCardEl) {
    previewCardEl = document.createElement('div');
    previewCardEl.id = 'novaHoverPreviewCard';
    previewCardEl.hidden = true;
    previewCardEl.className = 'fixed z-[9500] rounded-xl overflow-hidden bg-[#181818] border border-white/15 shadow-[0_24px_64px_rgba(0,0,0,0.95)] text-white select-none';
    previewCardEl.addEventListener('pointerenter', () => {
      clearTimeout(previewCloseTimer);
    });
    previewCardEl.addEventListener('pointerleave', () => {
      if (activePreviewMode === 'desktop') {
        scheduleCloseHoverPreview(160);
      }
    });
    document.body.appendChild(previewCardEl);
  }
}

function closeHoverPreview(immediate = false) {
  clearTimeout(previewOpenTimer);
  clearTimeout(previewCloseTimer);
  activePreviewToken++;
  activePreviewVideo = null;
  activePreviewAnchor = null;
  if (previewBackdropEl) previewBackdropEl.hidden = true;
  if (previewCardEl) {
    previewCardEl.hidden = true;
    previewCardEl.classList.remove('nova-preview-visible');
    previewCardEl.innerHTML = '';
  }
  if (immediate) {
    document.body.style.overflow = '';
  }
}

function scheduleCloseHoverPreview(delayMs = 160) {
  clearTimeout(previewCloseTimer);
  previewCloseTimer = setTimeout(() => {
    closeHoverPreview(true);
  }, delayMs);
}

function openHoverPreview(v, anchorEl, mode = 'desktop') {
  if (!v) return;
  ensurePreviewOverlayNodes();
  clearTimeout(previewCloseTimer);
  const myToken = ++activePreviewToken;
  activePreviewVideo = v;
  activePreviewAnchor = anchorEl;
  activePreviewMode = mode;
  activePreviewMuted = true;

  // Also pre-warm the real movie/series stream while the user previews the trailer!
  prewarmTitleForWatch(v);

  const watchHref = watchUrlFor(v);
  const backdrop = v.backdrop_url || v.thumbnail_url || '';
  const year = getVideoYear(v);
  const matchText = getMatchScoreText(v);
  const qualityTag = getVideoQuality(v);
  const mainType = getVideoMainType(v);
  const genres = formatVideoGenres(v.category, mainType === 'series' ? 'TV Series' : 'Movie');
  const ratingVal = Number(v.vote_average || 0);
  const ratingBadge = ratingVal > 0 ? `★ ${ratingVal.toFixed(1)}` : '';
  const isFav = favorites().includes(String(v.id));
  const isTempDown = Boolean(v.is_temporarily_down);
  const desc = String(v.description || 'Stream free in 4K HDR on NOVA PLAY with Dual Audio & Subtitles.');

  const isMobile = mode === 'mobile';
  const cardWidth = isMobile ? Math.min(Math.round(window.innerWidth * 0.92), 360) : 324;
  previewCardEl.style.width = `${cardWidth}px`;

  if (isMobile) {
    previewBackdropEl.hidden = false;
    previewCardEl.style.left = '0';
    previewCardEl.style.right = '0';
    previewCardEl.style.top = '0';
    previewCardEl.style.bottom = '0';
    previewCardEl.style.margin = 'auto';
    previewCardEl.style.height = 'fit-content';
    previewCardEl.style.maxHeight = '86dvh';
    previewCardEl.style.overflowY = 'auto';
    previewCardEl.style.transform = '';
    document.body.style.overflow = 'hidden';
  } else {
    previewBackdropEl.hidden = true;
    previewCardEl.style.right = 'auto';
    previewCardEl.style.bottom = 'auto';
    previewCardEl.style.margin = '0';
    previewCardEl.style.height = 'auto';
    previewCardEl.style.maxHeight = 'none';
    previewCardEl.style.overflowY = 'visible';
    previewCardEl.style.transform = '';
    const rect = anchorEl?.getBoundingClientRect?.() || { left: window.innerWidth / 2 - 80, top: window.innerHeight / 2 - 120, width: 160, height: 240 };
    const estH = 345;
    let left = Math.round(rect.left + (rect.width / 2) - (cardWidth / 2));
    let top = Math.round(rect.top + (rect.height / 2) - (estH / 2));
    left = Math.max(12, Math.min(window.innerWidth - cardWidth - 12, left));
    top = Math.max(72, Math.min(window.innerHeight - estH - 12, top));
    previewCardEl.style.left = `${left}px`;
    previewCardEl.style.top = `${top}px`;
  }

  previewCardEl.innerHTML = `
    <div class="relative w-full aspect-video bg-black overflow-hidden">
      ${backdrop ? `<img id="novaPreviewBackdropImg" src="${escPreviewHtml(backdrop)}" alt="${escPreviewHtml(v.title || '')}" class="w-full h-full object-cover nova-preview-kenburns">` : ''}
      <div id="novaPreviewTrailerSlot" class="absolute inset-0 overflow-hidden pointer-events-none"></div>
      <div class="absolute inset-0 bg-gradient-to-t from-[#181818] via-black/15 to-black/45 pointer-events-none"></div>

      <div class="absolute top-2.5 left-2.5 z-20 flex items-center gap-1.5 pointer-events-none">
        <span class="w-4 h-4 rounded-[2px] bg-[#E50914] text-white font-netflix-display text-[11px] flex items-center justify-center shadow leading-none">N</span>
        <span id="novaPreviewModePill" class="px-1.5 py-0.5 rounded bg-black/75 border border-white/20 text-[9px] font-extrabold uppercase tracking-wider text-white/90 backdrop-blur-md">PREVIEW</span>
        ${isTempDown ? `<span class="px-1.5 py-0.5 rounded bg-black/85 border border-amber-400/80 text-amber-300 text-[9px] font-black uppercase tracking-wide">• TEMP DOWN</span>` : ''}
      </div>

      <button id="novaPreviewCloseBtn" type="button" aria-label="Close Preview" class="absolute top-2 right-2 z-30 w-7 h-7 rounded-full bg-black/70 hover:bg-[#E50914] border border-white/25 text-white flex items-center justify-center transition-colors cursor-pointer ${isMobile ? '' : 'opacity-80 hover:opacity-100'}">
        <span class="material-symbols-outlined text-[16px]">close</span>
      </button>

      <button id="novaPreviewMuteBtn" type="button" hidden aria-label="Toggle Trailer Sound" class="absolute bottom-2.5 right-2.5 z-30 w-8 h-8 rounded-full bg-black/70 hover:bg-white hover:text-black border border-white/35 text-white flex items-center justify-center transition-colors cursor-pointer backdrop-blur-md shadow-lg">
        <span id="novaPreviewMuteIcon" class="material-symbols-outlined text-[17px]">volume_off</span>
      </button>
    </div>

    <div class="p-3.5 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <a id="novaPreviewPlayBtn" href="${escPreviewHtml(watchHref)}" class="${isMobile ? 'px-4 h-9 rounded-md' : 'w-9 h-9 rounded-full'} bg-white hover:bg-white/85 text-black font-extrabold text-xs flex items-center justify-center gap-1 shadow-lg transition-all no-underline">
            <span class="material-symbols-outlined text-[20px]" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
            ${isMobile ? '<span>Play Now</span>' : ''}
          </a>
          <button id="novaPreviewFavBtn" type="button" title="${isFav ? 'Remove from My List' : 'Add to My List'}" class="w-9 h-9 rounded-full ${isFav ? 'bg-[#E50914] border-[#E50914]' : 'bg-white/10 hover:bg-white/20 border-white/30'} border text-white flex items-center justify-center transition-all cursor-pointer">
            <span id="novaPreviewFavIcon" class="material-symbols-outlined text-[18px]">${isFav ? 'check' : 'add'}</span>
          </button>
          <button id="novaPreviewShareBtn" type="button" title="Share Title" class="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 border border-white/30 text-white flex items-center justify-center transition-all cursor-pointer">
            <span class="material-symbols-outlined text-[17px]">share</span>
          </button>
        </div>

        <a id="novaPreviewInfoBtn" href="${escPreviewHtml(watchHref)}" title="More Details" class="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 border border-white/30 text-white flex items-center justify-center transition-all no-underline">
          <span class="material-symbols-outlined text-[19px]">chevron_right</span>
        </a>
      </div>

      <div>
        <h3 class="text-sm font-extrabold text-white truncate">${escPreviewHtml(v.title || 'Untitled')}</h3>
        <div class="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
          <span class="text-[#46d369]">${escPreviewHtml(matchText)}</span>
          ${year ? `<span class="text-white/75">${escPreviewHtml(year)}</span>` : ''}
          <span class="px-1.5 py-0.5 rounded-[3px] border border-white/25 text-[9px] text-white/90 uppercase">${escPreviewHtml(qualityTag)}</span>
          ${ratingBadge ? `<span class="text-amber-300">${escPreviewHtml(ratingBadge)}</span>` : ''}
          ${v.has_hindi ? `<span class="px-1.5 py-0.5 rounded-[3px] bg-[#E50914]/25 border border-[#E50914]/50 text-[9px] text-white font-extrabold">Hindi • Eng</span>` : ''}
        </div>
      </div>

      <p class="text-[11px] text-white/70 font-semibold truncate">${escPreviewHtml(genres)}</p>
      <p class="text-[11.5px] leading-snug text-white/80 line-clamp-2">${escPreviewHtml(desc)}</p>
    </div>
  `;

  previewCardEl.hidden = false;
  previewCardEl.classList.remove('nova-preview-visible');
  void previewCardEl.offsetWidth;
  previewCardEl.classList.add('nova-preview-visible');

  previewCardEl.querySelector('#novaPreviewCloseBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeHoverPreview(true);
  });

  const handleGoWatch = () => {
    saveQuickWatchHandoff(v);
    prewarmTitleForWatch(v);
    closeHoverPreview(true);
  };
  previewCardEl.querySelector('#novaPreviewPlayBtn')?.addEventListener('click', handleGoWatch);
  previewCardEl.querySelector('#novaPreviewInfoBtn')?.addEventListener('click', handleGoWatch);

  const favBtn = previewCardEl.querySelector('#novaPreviewFavBtn');
  const favIcon = previewCardEl.querySelector('#novaPreviewFavIcon');
  favBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const nowFav = toggleFavorite(v.id);
    if (favIcon) favIcon.textContent = nowFav ? 'check' : 'add';
    favBtn.title = nowFav ? 'Remove from My List' : 'Add to My List';
    favBtn.className = `w-9 h-9 rounded-full ${nowFav ? 'bg-[#E50914] border-[#E50914]' : 'bg-white/10 hover:bg-white/20 border-white/30'} border text-white flex items-center justify-center transition-all cursor-pointer`;
    showHomeToast(nowFav ? `Added "${v.title}" to My List` : `Removed "${v.title}" from My List`, nowFav ? 'bookmark_added' : 'bookmark_remove');
    if (watchlistOnly) render();
  });

  previewCardEl.querySelector('#novaPreviewShareBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    shareTitleUrl(v);
  });

  // Async load auto-playing muted YouTube trailer
  fetchTrailerKeyForVideo(v).then(({ key }) => {
    if (myToken !== activePreviewToken || !key || !previewCardEl || previewCardEl.hidden) return;
    const slot = previewCardEl.querySelector('#novaPreviewTrailerSlot');
    const pill = previewCardEl.querySelector('#novaPreviewModePill');
    const muteBtn = previewCardEl.querySelector('#novaPreviewMuteBtn');
    const muteIcon = previewCardEl.querySelector('#novaPreviewMuteIcon');
    if (!slot) return;

    const embedSrc = `https://www.youtube.com/embed/${encodeURIComponent(key)}?autoplay=1&mute=1&controls=0&modestbranding=1&rel=0&playsinline=1&enablejsapi=1&loop=1&playlist=${encodeURIComponent(key)}&iv_load_policy=3`;
    const iframe = document.createElement('iframe');
    iframe.src = embedSrc;
    iframe.title = `${v.title || 'Trailer'} Preview`;
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.className = 'w-full h-full border-0 pointer-events-none scale-[1.28] opacity-0 transition-opacity duration-500';
    iframe.addEventListener('load', () => {
      if (myToken !== activePreviewToken) return;
      iframe.style.opacity = '1';
      if (pill) {
        pill.textContent = 'TRAILER';
        pill.className = 'px-1.5 py-0.5 rounded bg-[#E50914] text-[9px] font-extrabold uppercase tracking-wider text-white shadow';
      }
      if (muteBtn) muteBtn.hidden = false;
    });
    slot.innerHTML = '';
    slot.appendChild(iframe);

    muteBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activePreviewMuted = !activePreviewMuted;
      if (muteIcon) muteIcon.textContent = activePreviewMuted ? 'volume_off' : 'volume_up';
      try {
        iframe.contentWindow?.postMessage(
          JSON.stringify({ event: 'command', func: activePreviewMuted ? 'mute' : 'unMute', args: [] }),
          '*'
        );
      } catch {}
    });
  });
}

let hoverPrewarmTimer = null;
let lastHoverLink = null;

document.addEventListener('pointerover', (e) => {
  try {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const link = e.target?.closest?.('a[href*="/watch/"]');
    if (!link || link === lastHoverLink) return;
    lastHoverLink = link;
    clearTimeout(hoverPrewarmTimer);
    clearTimeout(previewOpenTimer);
    const v = lookupVideoFromWatchTarget(link);
    if (!v) return;
    if (!v.is_temporarily_down && !v.is_coming_soon) {
      hoverPrewarmTimer = setTimeout(() => {
        prewarmTitleForWatch(v);
      }, 120);
    }
    if (isPreviewEligibleCardLink(link) && window.innerWidth >= 768) {
      previewOpenTimer = setTimeout(() => {
        if (lastHoverLink === link) {
          openHoverPreview(v, link, 'desktop');
        }
      }, 520);
    }
  } catch {}
}, { capture: true, passive: true });

document.addEventListener('pointerout', (e) => {
  try {
    if (lastHoverLink && !lastHoverLink.contains(e.relatedTarget)) {
      clearTimeout(hoverPrewarmTimer);
      clearTimeout(previewOpenTimer);
      const movingIntoPreview = previewCardEl && !previewCardEl.hidden && previewCardEl.contains(e.relatedTarget);
      if (activePreviewMode === 'desktop' && activePreviewAnchor === lastHoverLink && !movingIntoPreview) {
        scheduleCloseHoverPreview(160);
      }
      lastHoverLink = null;
    }
  } catch {}
}, { capture: true, passive: true });

// Mobile Long-Press (430ms hold without scrolling) -> Netflix Mobile Trailer Preview Sheet!
let longPressTimer = null;
let lpStartX = 0;
let lpStartY = 0;
let lpActiveLink = null;

function cancelLongPress() {
  clearTimeout(longPressTimer);
  longPressTimer = null;
  lpActiveLink = null;
}

function startLongPress(link, v, clientX, clientY) {
  if (!link || !v || !isPreviewEligibleCardLink(link)) return;
  if (lpActiveLink === link && longPressTimer) return;
  lpStartX = clientX;
  lpStartY = clientY;
  lpActiveLink = link;
  clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    if (lpActiveLink !== link) return;
    longPressTimer = null;
    suppressNextWatchClickTs = Date.now();
    try { navigator.vibrate?.(18); } catch {}
    openHoverPreview(v, link, 'mobile');
  }, 430);
}

document.addEventListener('touchstart', (e) => {
  try {
    if (e.touches.length !== 1) {
      cancelLongPress();
      return;
    }
    const link = e.target?.closest?.('a[href*="/watch/"]');
    const v = lookupVideoFromWatchTarget(link);
    if (v) {
      saveQuickWatchHandoff(v);
      prewarmTitleForWatch(v);
    }
    startLongPress(link, v, e.touches[0].clientX, e.touches[0].clientY);
  } catch {}
}, { capture: true, passive: true });

document.addEventListener('touchmove', (e) => {
  if (!longPressTimer || e.touches.length !== 1) return;
  const dx = e.touches[0].clientX - lpStartX;
  const dy = e.touches[0].clientY - lpStartY;
  if (Math.hypot(dx, dy) > 10) cancelLongPress();
}, { capture: true, passive: true });

['touchend', 'touchcancel'].forEach((ev) => {
  document.addEventListener(ev, cancelLongPress, { capture: true, passive: true });
});

document.addEventListener('contextmenu', (e) => {
  const link = e.target?.closest?.('a[href*="/watch/"]');
  if (link && isPreviewEligibleCardLink(link) && (Date.now() - suppressNextWatchClickTs < 1200 || (previewCardEl && !previewCardEl.hidden))) {
    e.preventDefault();
  }
}, { capture: true });

document.addEventListener('click', (e) => {
  if (Date.now() - suppressNextWatchClickTs < 700) {
    const link = e.target?.closest?.('a[href*="/watch/"]');
    if (link && !link.closest('#novaHoverPreviewCard')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }
  const v = lookupVideoFromWatchTarget(e.target);
  if (v) {
    saveQuickWatchHandoff(v);
    prewarmTitleForWatch(v);
  }
}, { capture: true });

document.addEventListener('pointerdown', (e) => {
  try {
    if (e.button !== undefined && e.button !== 0) return;
    const link = e.target?.closest?.('a[href*="/watch/"]');
    const v = lookupVideoFromWatchTarget(link);
    if (v) {
      saveQuickWatchHandoff(v);
      prewarmTitleForWatch(v);
    }
    if (link && v && (e.pointerType !== 'mouse' || window.innerWidth < 768)) {
      startLongPress(link, v, e.clientX, e.clientY);
    }
  } catch {}
}, { capture: true, passive: true });

document.addEventListener('pointermove', (e) => {
  if (!longPressTimer) return;
  const dx = e.clientX - lpStartX;
  const dy = e.clientY - lpStartY;
  if (Math.hypot(dx, dy) > 10) cancelLongPress();
}, { capture: true, passive: true });

['pointerup', 'pointercancel'].forEach((ev) => {
  document.addEventListener(ev, cancelLongPress, { capture: true, passive: true });
});

window.addEventListener('scroll', () => {
  if (activePreviewMode === 'desktop' && previewCardEl && !previewCardEl.hidden) {
    closeHoverPreview(true);
  }
}, { passive: true });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && previewCardEl && !previewCardEl.hidden) {
    closeHoverPreview(true);
  }
});

load();