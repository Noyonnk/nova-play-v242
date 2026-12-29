// NOVA PLAY AUTO-STREAM (v158 Custom Player Only Edition) — 100% Native NOVA PLAY HTML5 Custom Player (Zero External Ad Iframes)
import {
  tmdbFetch,
  tmdbToNovaVideoRow,
  tmdbPersonToActorRow,
  FMHY_SERVERS,
  resolveNovaCustomStream,
  clearStreamCacheForTitle,
  getNextVerifiedBackupBundle,
  getAllVerifiedBundles,
  onVerifiedBundleAdded,
  subscribeStreamSwitchEvents,
  fetchOpenSubtitlesForTitle,
  formatSubLangLabel,
  IMG,
  novaSlugify,
  encodeVirtualId,
  decodeVirtualId,
  lookupVirtualIdBySlug
} from './tmdb.js?v=v262';
import { supabase } from './supabase.js?v=v262';

const $ = id => document.getElementById(id);
const root = $('detailContent');
if ($('year')) $('year').textContent = new Date().getFullYear();

if ($('menuBtn') && $('mainNav')) {
  $('menuBtn').addEventListener('click', () => {
    const nav = $('mainNav');
    nav.hidden = !nav.hidden;
  });
}

const read = (k) => {
  try { return JSON.parse(localStorage.getItem(k) || '[]'); }
  catch { return []; }
};
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

function escapeHTML(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function srtToVttText(rawText) {
  const txt = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!txt) return 'WEBVTT\n\n';
  if (/^WEBVTT/i.test(txt)) return txt;
  const converted = txt
    .replace(/^\d+\s*\n(?=\d{1,2}:\d{2}:\d{2}[,.]\d{3})/gm, '')
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}

function parseVttTimestamp(raw) {
  const clean = String(raw || '').trim().replace(',', '.').split(/\s+/)[0];
  const parts = clean.split(':').map(Number);
  if (parts.some(Number.isNaN)) return NaN;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return NaN;
}

function parseVttCues(rawText) {
  const vtt = srtToVttText(rawText);
  const blocks = vtt.split(/\n{2,}/);
  const cues = [];
  for (const blk of blocks) {
    const lines = blk.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const arrowIdx = lines.findIndex(l => l.includes('-->'));
    if (arrowIdx < 0) continue;
    const [startRaw, endRaw] = lines[arrowIdx].split('-->');
    const start = parseVttTimestamp(startRaw);
    const end = parseVttTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const bodyLines = lines.slice(arrowIdx + 1)
      .map(l => l.replace(/\{\\[^}]+\}/g, '').replace(/<\/?[^>]+>/g, '').trim())
      .filter(Boolean);
    if (!bodyLines.length) continue;
    cues.push({ start, end, text: bodyLines.join('\n') });
  }
  return cues;
}

function showError(message) {
  if (!root) return;
  if (typeof window.__novaHidePageLoader === 'function') window.__novaHidePageLoader();
  root.innerHTML = `
    <div class="max-w-7xl mx-auto px-6 md:px-12 pt-16 pb-24">
      <div class="glass-surface rounded-2xl p-10 max-w-lg mx-auto text-center border border-white/10 glow-cyan-subtle">
        <span class="material-symbols-outlined text-[48px] text-error mb-3">error</span>
        <h2 class="text-headline-md font-headline-md text-white font-bold mb-2">Release Unavailable</h2>
        <p class="text-body-md font-body-md text-on-surface-variant mb-6">${escapeHTML(message)}</p>
        <a href="./#library" class="inline-flex items-center gap-2 px-6 py-3 rounded bg-[#E50914] text-white font-label-md text-label-md font-bold glow-cyan-btn transition-all no-underline">
          <span class="material-symbols-outlined text-[18px]">arrow_back</span>
          <span>Back to NOVA PLAY Home</span>
        </a>
      </div>
    </div>`;
}

function makeSimilarCard(vRow, idx = 0) {
  const card = document.createElement('a');
  card.href = `/watch/${novaSlugify(vRow.title)}`;
  card.className = 'group relative rounded-md overflow-hidden bg-[#181818] border border-white/10 hover:border-[#E50914] transition-all duration-300 block no-underline';
  const yr = (vRow.category.match(/year:(\d{4})/) || [])[1] || '2026';
  const badgeVal = vRow.custom_badge || '4K UHD';
  const matches = ['98% Match', '96% Match', '99% Match', '95% Match', '97% Match'];
  const matchText = matches[idx % matches.length];
  const genres = vRow.category
    .split(',')
    .map(s => s.trim())
    .filter(c => !['Movies', 'TV Web Series', 'Tv & Web Series'].includes(c) && !/^(year|quality):/i.test(c))
    .slice(0, 2)
    .join(' • ') || 'Cinema';

  card.innerHTML = `
    <div class="aspect-[2/3] w-full relative overflow-hidden bg-[#101010]">
      ${vRow.thumbnail_url
        ? `<img alt="${escapeHTML(vRow.title)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" loading="lazy" src="${escapeHTML(vRow.thumbnail_url)}"/>`
        : `<div class="w-full h-full flex items-center justify-center text-[#E50914] font-black text-xl">NOVA</div>`
      }
      <div class="absolute inset-0 bg-gradient-to-t from-black/90 via-transparent to-transparent opacity-85"></div>
      <div class="absolute top-1.5 left-1.5 flex items-center gap-1">
        <span class="w-4 h-4 rounded-[2px] bg-[#E50914] text-white font-black text-[9px] flex items-center justify-center">N</span>
        <span class="px-1.5 py-0.5 rounded-[2px] bg-black/80 text-[9px] font-badge-sm text-white font-bold uppercase border border-white/20">${escapeHTML(badgeVal)}</span>
      </div>
      <div class="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-[2px] bg-black/80 text-[#46d369] text-[9px] font-extrabold">
        ${matchText}
      </div>
    </div>
    <div class="p-2.5 bg-[#181818]">
      <h3 class="text-xs font-bold text-white group-hover:text-[#ff1f2d] truncate transition-colors">${escapeHTML(vRow.title)}</h3>
      <p class="text-[10px] text-on-surface-variant mt-0.5 truncate">${escapeHTML(yr)} • ${escapeHTML(genres)}</p>
    </div>`;

  // Pre-warm recommended "More Like This" cards on tap/click too
  const prewarmSimilar = () => {
    try {
      if (!vRow?.tmdb_id) return;
      const mType = vRow.media_type === 'tv' ? 'tv' : 'movie';
      const catLow = String(vRow.category || '').toLowerCase();
      const isAnime = /\banime\b/.test(catLow);
      const isAnimation = isAnime || /animation|cartoon/.test(catLow);
      const handoff = {
        slug: novaSlugify(vRow.title),
        virtualId: Number(vRow.id || 0),
        mediaType: mType,
        tmdbId: Number(vRow.tmdb_id),
        s: 1,
        e: 1,
        title: String(vRow.title || '').slice(0, 120),
        year: String(yr || '').slice(0, 8),
        origLang: '',
        isAnime,
        isAnimation,
        ts: Date.now()
      };
      sessionStorage.setItem('nova_quick_watch_handoff', JSON.stringify(handoff));
      const qs = new URLSearchParams({ type: mType, id: String(vRow.tmdb_id), s: '1', e: '1', title: handoff.title, year: handoff.year });
      if (isAnime) qs.set('isAnime', '1');
      if (isAnimation) qs.set('isAnimation', '1');
      fetch(`/api/prewarm-stream?${qs.toString()}`, { keepalive: true }).catch(() => {});
    } catch {}
  };
  card.addEventListener('pointerdown', prewarmSimilar, { passive: true });
  card.addEventListener('touchstart', prewarmSimilar, { passive: true });
  return card;
}

function readQuickWatchHandoff(expectedSlug = '') {
  try {
    const raw = sessionStorage.getItem('nova_quick_watch_handoff');
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !(Number(data.tmdbId) > 0)) return null;
    if (Date.now() - Number(data.ts || 0) > 45 * 1000) return null;
    if (expectedSlug && data.slug && String(data.slug).toLowerCase() !== String(expectedSlug).toLowerCase()) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function resolveTargetMedia() {
  const params = new URLSearchParams(location.search);
  const explicitType = params.get('type');
  const rawId = params.get('id');

  if (rawId && /^\d+$/.test(rawId)) {
    const n = Number(rawId);
    if (explicitType === 'tv' || explicitType === 'movie') {
      return { mediaType: explicitType, tmdbId: n >= 10000000 ? decodeVirtualId(n).tmdbId : n, handoff: null };
    }
    if (n >= 10000000) return { ...decodeVirtualId(n), handoff: null };
    return { mediaType: 'movie', tmdbId: n, handoff: null };
  }

  const watchMatch = (location.pathname || '').match(/^\/watch\/([^/]+)\/?$/i);
  const slug = watchMatch ? decodeURIComponent(watchMatch[1]).toLowerCase() : '';
  if (slug) {
    // Instant 0ms handoff from homepage / search / recommendation poster click
    const handoff = readQuickWatchHandoff(slug);
    if (handoff) {
      return {
        mediaType: handoff.mediaType === 'tv' ? 'tv' : 'movie',
        tmdbId: Number(handoff.tmdbId),
        handoff
      };
    }

    const mappedVid = lookupVirtualIdBySlug(slug);
    if (mappedVid) return { ...decodeVirtualId(mappedVid), handoff: null };

    const queryWords = slug.replace(/-/g, ' ').trim();
    const sRes = await tmdbFetch('/search/multi', { query: queryWords, page: 1, include_adult: 'false' });
    const mediaHits = (sRes.results || []).filter(r => r.media_type === 'movie' || r.media_type === 'tv');
    const exactHit = mediaHits.find(r => novaSlugify(r.title || r.name || '') === slug);
    const partialHit = exactHit || mediaHits.find(r => novaSlugify(r.title || r.name || '').startsWith(slug)) || mediaHits[0];
    if (partialHit) return { mediaType: partialHit.media_type, tmdbId: Number(partialHit.id), handoff: null };

    const { data: listRows } = await supabase.from('videos').select('id,title');
    const exact = (listRows || []).find(v => novaSlugify(v.title) === slug);
    const partial = exact || (listRows || []).find(v => novaSlugify(v.title).startsWith(slug));
    if (partial) return { ...decodeVirtualId(partial.id), handoff: null };
  }

  return null;
}

async function load() {
  let resolved;
  try {
    resolved = await resolveTargetMedia();
  } catch (e) {
    console.error(e);
  }

  if (!resolved || !resolved.tmdbId) {
    showError('Title not found. Please browse or search from NOVA PLAY Home.');
    return;
  }

  const { mediaType, tmdbId, handoff } = resolved;
  const virtualId = encodeVirtualId(mediaType, tmdbId);

  // ==================== 0ms PARALLEL STREAM PRE-FETCH (RUNS ALONGSIDE TMDB METADATA) ====================
  const earlyParams = new URLSearchParams(location.search);
  const epMemKey = `nova_ep_resume_${virtualId}`;
  let savedEpMem = null;
  try { savedEpMem = JSON.parse(localStorage.getItem(epMemKey) || 'null'); } catch {}

  const earlyS = Math.max(1, Number(earlyParams.get('s') || savedEpMem?.s || handoff?.s || 1) || 1);
  const earlyE = mediaType === 'tv'
    ? Math.max(1, Number(earlyParams.get('e') || savedEpMem?.e || handoff?.e || 1) || 1)
    : 1;
  const earlyMeta = {
    title: handoff?.title || '',
    year: handoff?.year || '',
    origLang: handoff?.origLang || '',
    isAnime: Boolean(handoff?.isAnime),
    isAnimation: Boolean(handoff?.isAnimation)
  };
  let earlyStreamPromise = resolveNovaCustomStream('auto', mediaType, tmdbId, earlyS, earlyE, earlyMeta);
  earlyStreamPromise.catch(() => {});

  let details;
  try {
    details = await tmdbFetch(`/${mediaType}/${tmdbId}`, {
      append_to_response: 'credits,videos,recommendations,similar,external_ids'
    });
  } catch (err) {
    console.error(err);
    showError('Could not load title metadata from TMDB. Please refresh.');
    return;
  }

  const imdbId = details.imdb_id || details.external_ids?.imdb_id || '';
  const vRow = tmdbToNovaVideoRow(details, mediaType);
  const title = details.title || details.name || 'Untitled';
  const cleanSlugPath = `/watch/${novaSlugify(title)}`;
  if (location.pathname !== cleanSlugPath && !location.search.includes('s=')) {
    try { history.replaceState(null, '', cleanSlugPath + (location.hash || '')); } catch {}
  }

  document.title = `${title.toUpperCase()} — NOVA PLAY`;

  const hist = read('nova_history').map(String).filter(x => x !== String(virtualId));
  write('nova_history', [String(virtualId), ...hist].slice(0, 30));

  const params = earlyParams;
  const validSeasons = mediaType === 'tv'
    ? (details.seasons || []).filter(s => s.season_number >= 1 && (s.episode_count || 0) > 0)
    : [];
  const hasSeasons = mediaType === 'tv' && validSeasons.length > 0;
  const totalEpisodes = Number(details.number_of_episodes || validSeasons.reduce((a, s) => a + (s.episode_count || 0), 0));

  let activeSeason = Number(params.get('s') || savedEpMem?.s || (validSeasons[0]?.season_number ?? 1));
  let activeEpisode = Number(params.get('e') || savedEpMem?.e || 1);
  if (!Number.isFinite(activeSeason) || activeSeason < 1) activeSeason = 1;
  if (!Number.isFinite(activeEpisode) || activeEpisode < 1) activeEpisode = 1;

  // Always start every video on Server 1 (NOVA Custom 1 Smart Auto Pre-Verified Engine)
  // so a pre-verified working source ALWAYS plays first instead of starting on a stale/broken server from localStorage!
  let activeServerIdx = 0;
  let adShieldMode = localStorage.getItem('nova_ad_shield_v3') || 'off';
  let isPlayingLive = true;
  let trailerMode = false;

  const ytVideos = (details.videos?.results || []).filter(v => v.site === 'YouTube' && v.key);
  const trailer = ytVideos.find(v => v.type === 'Trailer' && v.official) || ytVideos.find(v => v.type === 'Trailer') || ytVideos[0] || null;

  const rawReleaseDate = details.release_date || details.first_air_date || '';
  const releaseYear = (rawReleaseDate || '2026').slice(0, 4);
  const isFutureRelease = Boolean(rawReleaseDate && !Number.isNaN(new Date(rawReleaseDate).getTime()) && new Date(rawReleaseDate) > new Date());
  const badgeValue = vRow?.custom_badge || '4K UHD';
  const matchPct = details.vote_average ? Math.min(99, Math.max(88, Math.round(details.vote_average * 10))) : 98;
  const genresText = (details.genres || []).map(g => g.name).join(' • ') || (hasSeasons ? 'Web Series' : 'Cinema');
  const backdropUrl = IMG.original(details.backdrop_path || details.poster_path);
  const previewStillUrl = IMG.backdrop(details.backdrop_path || details.poster_path, 'w1280');

  let titleMain = title;
  let titleSub = '';
  if (titleMain.includes(':')) {
    const parts = titleMain.split(':');
    titleMain = parts[0] + ':';
    titleSub = parts.slice(1).join(':').trim();
  } else {
    const words = titleMain.trim().split(/\s+/);
    if (words.length > 1) {
      const half = Math.ceil(words.length / 2);
      titleMain = words.slice(0, half).join(' ');
      titleSub = words.slice(half).join(' ');
    }
  }

  const castRaw = (details.credits?.cast || []).slice(0, 12);
  const actors = castRaw.map(c => tmdbPersonToActorRow(c)).filter(Boolean);

  const actorStripHTML = actors.length
    ? actors.slice(0, 6).map(actor => `
        <a href="/actor/${novaSlugify(actor.name)}" class="inline-flex items-center gap-1.5 pl-1 pr-2.5 py-0.5 rounded-full bg-white/[0.08] hover:bg-white/[0.16] border border-white/15 hover:border-[#E50914]/70 text-white transition-all no-underline group">
          <span class="w-6 h-6 rounded-full overflow-hidden bg-[#262626] border border-white/25 shrink-0 flex items-center justify-center">
            ${actor.photo_url
              ? `<img src="${escapeHTML(actor.photo_url)}" alt="${escapeHTML(actor.name)}" loading="lazy" class="w-full h-full object-cover object-top group-hover:scale-105 transition-transform"/>`
              : `<span class="material-symbols-outlined text-[14px] text-white/60">person</span>`
            }
          </span>
          <span class="text-xs font-semibold text-white group-hover:text-[#ff4d57] transition-colors">${escapeHTML(actor.name)}</span>
        </a>
      `).join('')
    : `<a href="actors" class="text-white hover:text-[#E50914] hover:underline transition-colors no-underline font-medium">NOVA PLAY Featured Cast</a>`;

  const fullCastGridHTML = castRaw.length
    ? castRaw.map(c => {
        const photo = IMG.profile(c.profile_path, 'w185');
        return `
          <a href="/actor/${novaSlugify(c.name)}" class="group flex items-center gap-3 p-3 rounded-md bg-[#181818] hover:bg-[#222222] border border-white/10 hover:border-[#E50914] transition-all no-underline">
            <div class="w-12 h-12 rounded-full overflow-hidden bg-[#262626] shrink-0 border border-white/15">
              ${photo
                ? `<img alt="${escapeHTML(c.name)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform" src="${escapeHTML(photo)}"/>`
                : `<div class="w-12 h-12 flex items-center justify-center text-[#E50914] font-bold">${escapeHTML((c.name || 'A')[0])}</div>`
              }
            </div>
            <div class="min-w-0">
              <h4 class="text-xs sm:text-sm font-bold text-white group-hover:text-[#E50914] truncate transition-colors">${escapeHTML(c.name)}</h4>
              <p class="text-[11px] text-[#808080] truncate">${escapeHTML(c.character ? `as ${c.character}` : (c.gender === 1 ? 'Featured Actress' : 'Featured Actor'))}</p>
            </div>
          </a>`;
      }).join('')
    : '';

  root.innerHTML = `
    <!-- ==================== 1. NOVA PLAY v158 TOP WIDESCREEN 16:9 CINEMA STAGE & CUSTOM HTML5 PLAYER ==================== -->
    <section id="preview-player" class="relative w-full bg-[#0a0a0a] border-b border-white/10">
      <!-- Ambient Widescreen Backdrop Glow (Desktop Only) -->
      <div class="hidden md:block absolute inset-0 overflow-hidden pointer-events-none opacity-30">
        <div class="w-full h-full bg-cover bg-center blur-3xl scale-110" style="background-image: url('${escapeHTML(backdropUrl)}')"></div>
        <div class="absolute inset-0 bg-gradient-to-t from-[#141414] via-[#141414]/60 to-black/80"></div>
      </div>

      <div class="relative z-10 max-w-6xl mx-auto px-0 sm:px-4 md:px-8 pt-0 sm:pt-3 pb-0 sm:pb-4">
        <!-- Clean Top Bar Above Player (Back + Player Status) -->
        <div class="flex flex-wrap items-center justify-between gap-2 px-3.5 sm:px-0 py-2">
          <a href="./" class="inline-flex items-center gap-1.5 text-xs font-bold text-[#e5e5e5] hover:text-white transition-colors no-underline">
            <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
            <span>Back to NOVA PLAY Home</span>
          </a>

          <div class="hidden sm:flex items-center gap-1.5 text-[10px] font-bold text-white bg-[#E50914]/20 border border-[#E50914]/50 px-2.5 py-1 rounded-sm">
            <span class="inline-block w-2 h-2 rounded-full bg-[#E50914] animate-pulse shrink-0"></span>
            <span id="playerStatusBadge">4K ULTRA HD</span>
          </div>
        </div>

        <!-- True 16:9 Netflix Widescreen Cinema Stage -->
        <div id="playerFrameWrap" class="relative w-full aspect-video sm:rounded-lg overflow-hidden bg-black sm:border border-white/15 shadow-[0_20px_60px_rgba(0,0,0,0.95)] group select-none">
          <!-- Authentic NOVA PLAY Inline HTML5 Video Element -->
          <video id="novaInlineVideo" crossorigin="anonymous" referrerpolicy="no-referrer" class="absolute inset-0 w-full h-full object-contain bg-black z-10 cursor-pointer transition-transform duration-200" hidden playsinline webkit-playsinline preload="auto"></video>

          <!-- Top-Left Branded NOVAPLAY Watermark Inside Custom Player (Auto-hides with controls) -->
          <div id="novaPlayerTopBrand" hidden class="absolute top-3 left-3.5 sm:top-4 sm:left-5 z-30 flex items-center gap-2 pointer-events-none transition-opacity duration-300 max-w-[48%] sm:max-w-[55%]">
            <span class="w-5 h-5 sm:w-6 sm:h-6 rounded-[3px] bg-[#E50914] text-white font-novaplay-display text-sm sm:text-base flex items-center justify-center shadow-[0_0_14px_rgba(229,9,20,0.75)] shrink-0">N</span>
            <span id="novaPlayerTopTitle" class="text-[11px] sm:text-xs font-extrabold tracking-wider text-white/95 uppercase drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)] truncate">
              ${escapeHTML(title)}${hasSeasons ? ` • S${activeSeason}:E${activeEpisode}` : ''}
            </span>
          </div>

          <!-- Top-Right Player Quick Actions (Episodes Drawer, Screen Fit/Fill/Zoom, PiP, Screen Lock) -->
          <div id="novaPlayerTopActions" hidden style="z-index: 35;" class="absolute top-2.5 right-2.5 sm:top-3.5 sm:right-4 z-30 flex items-center gap-1 sm:gap-1.5 transition-opacity duration-300">
            ${hasSeasons ? `
              <button id="topEpisodesBtn" type="button" class="flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-md bg-black/65 hover:bg-[#E50914] backdrop-blur-md border border-white/20 text-white text-[10px] sm:text-[11px] font-bold transition-all cursor-pointer shadow-lg" title="Episodes (In-Player)">
                <span class="material-symbols-outlined text-[16px]">video_library</span>
                <span class="hidden sm:inline">Episodes</span>
              </button>
            ` : ''}
            <button id="topAspectBtn" type="button" class="flex items-center gap-1 px-1.5 py-1 sm:px-2 sm:py-1 rounded-md bg-black/65 hover:bg-[#E50914] backdrop-blur-md border border-white/20 text-white text-[10px] font-bold transition-all cursor-pointer shadow-lg" title="Screen Fit / Fill / Zoom">
              <span class="material-symbols-outlined text-[16px]">aspect_ratio</span>
              <span id="topAspectLabel" class="hidden sm:inline">Fit</span>
            </button>
            <button id="topNativeFsBtn" type="button" hidden class="flex items-center gap-1 px-1.5 py-1 sm:px-2 sm:py-1 rounded-md bg-black/65 hover:bg-[#E50914] backdrop-blur-md border border-white/20 text-white text-[10px] font-bold transition-all cursor-pointer shadow-lg" title="Pure Fullscreen (Hide iOS Top Bar)">
              <span class="material-symbols-outlined text-[16px]">open_in_full</span>
              <span class="hidden sm:inline">Pure FS</span>
            </button>
            <button id="topPipBtn" type="button" class="flex items-center justify-center p-1 sm:p-1.5 rounded-md bg-black/65 hover:bg-[#E50914] backdrop-blur-md border border-white/20 text-white transition-all cursor-pointer shadow-lg" title="Picture-in-Picture">
              <span class="material-symbols-outlined text-[16px]">picture_in_picture_alt</span>
            </button>
            <button id="topLockBtn" type="button" class="flex items-center justify-center p-1 sm:p-1.5 rounded-md bg-black/65 hover:bg-[#E50914] backdrop-blur-md border border-white/20 text-white transition-all cursor-pointer shadow-lg" title="Lock Screen (Prevent Accidental Touches)">
              <span class="material-symbols-outlined text-[16px]">lock_open</span>
            </button>
          </div>

          <!-- Screen Lock Overlay (Blocks Accidental Touches While Locked) -->
          <div id="novaLockOverlay" hidden style="z-index: 50;" class="absolute inset-0 z-50 cursor-pointer flex items-end justify-center pb-6 sm:pb-8">
            <button id="novaUnlockPillBtn" type="button" class="flex items-center gap-2 px-4 py-2 rounded-full bg-black/85 hover:bg-[#E50914] border border-white/35 text-white text-xs font-extrabold shadow-2xl backdrop-blur-md transition-all cursor-pointer">
              <span class="material-symbols-outlined text-base text-[#E50914]">lock</span>
              <span>Screen Locked • Tap to Unlock</span>
            </button>
          </div>

          <!-- Press & Hold 2x Speed Pill (YouTube / Netflix Style) -->
          <div id="novaHold2xBadge" hidden style="z-index: 40;" class="absolute top-12 sm:top-14 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1 rounded-full bg-black/85 border border-[#E50914] text-white text-xs font-extrabold flex items-center gap-1.5 pointer-events-none shadow-2xl animate-pulse">
            <span class="material-symbols-outlined text-base text-[#E50914]">fast_forward</span>
            <span>2x Speed</span>
          </div>

          <!-- Skip Intro Floating Pill (TV Series & Anime) -->
          <button id="novaSkipIntroBtn" type="button" hidden style="z-index: 35;" class="absolute right-3 sm:right-5 bottom-16 sm:bottom-20 z-30 flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-black/85 hover:bg-white hover:text-black border border-white/80 text-white text-xs font-extrabold tracking-wide shadow-2xl backdrop-blur-md transition-all cursor-pointer">
            <span id="novaSkipIntroLabel">Skip Intro</span>
            <span class="material-symbols-outlined text-base">skip_next</span>
          </button>

          <!-- Netflix Auto-Play Next Episode Countdown Card -->
          <div id="novaUpNextCard" hidden style="z-index: 45;" class="absolute right-3 sm:right-5 bottom-16 sm:bottom-20 z-40 w-60 sm:w-72 rounded-lg bg-[#141414]/95 border border-white/25 shadow-[0_12px_40px_rgba(0,0,0,0.95)] backdrop-blur-xl overflow-hidden text-white">
            <div class="flex items-center gap-2.5 p-2.5">
              <div class="relative w-20 sm:w-24 aspect-video rounded overflow-hidden bg-black shrink-0 border border-white/15">
                <img id="novaUpNextThumb" src="" alt="" class="w-full h-full object-cover"/>
                <div class="absolute inset-0 bg-black/35 flex items-center justify-center">
                  <span class="material-symbols-outlined text-white text-xl" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
                </div>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-1">
                  <span id="novaUpNextTag" class="text-[9.5px] font-black uppercase tracking-wider text-[#E50914]">UP NEXT</span>
                  <span id="novaUpNextSec" class="text-[10px] font-extrabold text-white/85 tabular-nums">10s</span>
                </div>
                <p id="novaUpNextTitle" class="text-xs font-bold text-white truncate mt-0.5">Next Episode</p>
                <div class="flex items-center gap-1.5 mt-2">
                  <button id="novaUpNextPlayBtn" type="button" class="flex-1 py-1 px-2 rounded bg-white hover:bg-white/85 text-black text-[10.5px] font-extrabold flex items-center justify-center gap-1 cursor-pointer transition-colors">
                    <span class="material-symbols-outlined text-sm" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
                    <span>Play Now</span>
                  </button>
                  <button id="novaUpNextCancelBtn" type="button" class="py-1 px-2 rounded bg-white/15 hover:bg-white/25 text-white text-[10.5px] font-bold cursor-pointer transition-colors">Cancel</button>
                </div>
              </div>
            </div>
            <div class="w-full h-1 bg-white/15">
              <div id="novaUpNextProgress" class="h-full bg-[#E50914] transition-[width] duration-300" style="width: 100%;"></div>
            </div>
          </div>

          <!-- In-Player Episodes Slide-Over Drawer (Works Inside Fullscreen!) -->
          ${hasSeasons ? `
            <div id="novaInPlayerEpDrawer" hidden class="absolute top-1.5 bottom-1.5 right-1.5 sm:top-2.5 sm:bottom-2.5 sm:right-2.5 z-50 w-[70%] sm:w-[300px] max-w-[calc(100%-12px)] rounded-xl bg-[#141414]/[0.96] backdrop-blur-2xl border border-white/15 shadow-[0_14px_36px_rgba(0,0,0,0.9)] flex flex-col text-white overflow-hidden">
              <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-white/10 shrink-0">
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="text-[11px] font-extrabold uppercase tracking-wider text-white/90 shrink-0">Episodes</span>
                  <div id="drawerSeasonTabs" class="flex items-center gap-1 overflow-x-auto no-scrollbar"></div>
                </div>
                <button id="closeEpDrawerBtn" type="button" class="w-6 h-6 rounded-full bg-white/10 hover:bg-[#E50914] flex items-center justify-center text-white cursor-pointer transition-colors shrink-0" aria-label="Close Episodes">
                  <span class="material-symbols-outlined text-[15px]">close</span>
                </button>
              </div>
              <div id="drawerEpisodesList" class="flex-1 overflow-y-auto overscroll-contain p-1.5 flex flex-col gap-1"></div>
            </div>
          ` : ''}

          <!-- Cloud Backup Embed / Trailer Iframe Host (Only shown for Cloud Backup servers or YouTube Trailer) -->
          <div id="novaStreamIframeHost" class="absolute inset-0 w-full h-full z-20 bg-black" hidden></div>

          <!-- Left / Right 10s Seek Ripple Waves (YouTube/Netflix Cascading Chevrons) -->
          <div id="seekRippleLeft" class="nova-seek-ripple is-left">
            <div class="nova-seek-chevrons">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
            </div>
            <span id="seekRippleLeftText" class="nova-seek-label">10 seconds</span>
          </div>
          <div id="seekRippleRight" class="nova-seek-ripple is-right">
            <div class="nova-seek-chevrons">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
            </div>
            <span id="seekRippleRightText" class="nova-seek-label">10 seconds</span>
          </div>

          <!-- Mobile Gesture HUD (Brightness / Volume Swipe Indicator) -->
          <div id="novaGestureHud" hidden class="absolute top-5 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1.5 rounded-full bg-black/85 border border-[#E50914]/60 text-white text-xs font-extrabold flex items-center gap-2 pointer-events-none shadow-2xl">
            <span id="novaGestureHudIcon" class="material-symbols-outlined text-base text-[#E50914]">volume_up</span>
            <span id="novaGestureHudText">100%</span>
          </div>

          <!-- NOVA Smart Multi-Server Switcher & Minimal Rebuffer Overlay -->
          <div id="novaStreamLoadingOverlay" class="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/75 backdrop-blur-md px-3 pointer-events-none transition-opacity duration-300" hidden>
            <!-- Mode A: Sleek Cinema Obsidian Glass Multi-Server Switcher Card -->
            <div id="novaServerScannerCard" class="w-full max-w-[335px] sm:max-w-[385px] rounded-2xl px-3.5 py-3 sm:px-5 sm:py-4 text-white">
              <!-- Top Router Bar -->
              <div class="flex items-center justify-between gap-2 mb-2.5">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span id="novaScannerDot" class="w-2 h-2 rounded-full bg-[#E50914] shadow-[0_0_10px_#E50914] animate-pulse shrink-0"></span>
                  <span class="text-[9.5px] sm:text-[10px] font-black tracking-[0.2em] text-white/90 uppercase truncate">NOVA <span class="text-white/45 font-bold">SWITCHER</span></span>
                </div>
                <span id="novaScannerStep" class="px-2 py-0.5 rounded-full bg-white/[0.08] border border-white/10 text-[9.5px] sm:text-[10px] font-extrabold tracking-wider text-white/85 uppercase shrink-0 tabular-nums">1 / 5</span>
              </div>

              <!-- Center Active Server Switch Stage -->
              <div id="novaScannerActiveBox" class="flex items-center gap-3 py-1">
                <div id="novaScannerRadarWrap" class="relative w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white/[0.04] flex items-center justify-center shrink-0">
                  <span id="novaScannerSonar" class="nova-sonar-ring absolute inset-0 rounded-full border border-[#E50914]/50"></span>
                  <span id="novaScannerOrbitOuter" class="nova-radar-outer absolute inset-0 rounded-full border-2 border-transparent border-t-[#E50914] border-r-[#E50914]/40"></span>
                  <span id="novaScannerOrbitInner" class="nova-radar-inner absolute inset-[4px] rounded-full border-[1.5px] border-transparent border-b-white/65 border-l-white/25"></span>
                  <span id="novaScannerIcon" class="material-symbols-outlined text-[18px] sm:text-[20px] text-white relative z-10" style="font-variation-settings: 'FILL' 1;">bolt</span>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span id="novaScannerName" class="text-[16px] sm:text-[18px] font-novaplay-display tracking-wider text-white uppercase leading-none truncate">NOVA PRIME</span>
                    <span id="novaScannerSpec" class="px-1.5 py-0.5 rounded-md bg-white/[0.07] border border-white/10 text-[8.5px] sm:text-[9.5px] font-bold text-white/75 uppercase tracking-wide shrink-0">4K • Direct</span>
                  </div>
                  <div class="mt-1 flex items-center gap-1.5">
                    <span id="novaScannerStateBadge" class="inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-semibold tracking-wide text-white/80">
                      <span>Connecting fastest server…</span>
                    </span>
                  </div>
                </div>
              </div>

              <!-- Razor-Thin Luminous Progress Rail -->
              <div class="relative h-[3px] w-full rounded-full bg-white/10 overflow-hidden mt-2.5 mb-2.5">
                <div id="novaScannerBarFill" class="absolute inset-y-0 left-0 w-[18%] rounded-full bg-gradient-to-r from-[#b80710] via-[#E50914] to-[#ff6b73] shadow-[0_0_10px_rgba(229,9,20,0.65)] transition-all duration-300"></div>
                <div id="novaScannerBeam" class="nova-scan-beam absolute inset-y-0 left-0 w-[38%] bg-gradient-to-r from-transparent via-white/75 to-transparent"></div>
              </div>

              <!-- Single-Row Precision 5-Node Server Stepper (Never wraps awkwardly!) -->
              <div id="novaScannerTrail" class="grid grid-cols-5 gap-1"></div>

              <!-- Subtle Context Line -->
              <p id="novaScannerSubline" class="mt-2 text-[9.5px] text-white/45 font-medium tracking-wide truncate">Auto-selecting fastest ad-free 4K stream…</p>
            </div>

            <!-- Mode B: Ultra-Minimal Mid-Playback Seek / Rebuffer Glass Pill -->
            <div id="novaMiniRebufferPill" hidden class="flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-[#101014]/[0.90] backdrop-blur-xl border border-white/15 shadow-[0_10px_30px_rgba(0,0,0,0.85)]">
              <div class="relative w-5 h-5 flex items-center justify-center shrink-0">
                <span class="nova-radar-outer absolute inset-0 rounded-full border-2 border-[#E50914]/25 border-t-[#E50914]"></span>
              </div>
              <span id="novaStreamLoadingText" class="text-[11px] sm:text-xs font-extrabold text-white tracking-wider uppercase">Buffering...</span>
            </div>
          </div>

          <!-- Custom Player Unavailable / Coming Soon Overlay (100% Native, Zero External Ad Iframes) -->
          <div id="novaStreamErrorOverlay" class="absolute inset-0 z-40 flex flex-col items-center justify-center bg-black/85 backdrop-blur-sm px-5 text-center" hidden>
            <span id="novaStreamErrorIcon" class="material-symbols-outlined text-4xl sm:text-5xl text-[#E50914] mb-2">movie_off</span>
            <h3 id="novaStreamErrorTitle" class="text-sm sm:text-lg font-extrabold text-white tracking-wide mb-1">Custom Stream Unavailable</h3>
            <p id="novaStreamErrorMsg" class="text-[11px] sm:text-xs text-[#b3b3b3] max-w-md mb-4">No direct ad-free stream found on the custom engines right now.</p>
            <div class="flex flex-wrap items-center justify-center gap-2">
              <button id="novaErrorRetryBtn" type="button" class="px-4 py-1.5 rounded bg-[#E50914] hover:bg-[#ff1f2d] text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all">
                <span class="material-symbols-outlined text-sm">refresh</span>
                <span>Retry</span>
              </button>
              ${trailer ? `
                <button id="novaErrorTrailerBtn" type="button" class="px-4 py-1.5 rounded bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all">
                  <span class="material-symbols-outlined text-sm">smart_display</span>
                  <span>Watch Official Trailer</span>
                </button>
              ` : ''}
            </div>
          </div>

          <!-- Custom Netflix-Style Subtitle Overlay (100% iPhone, Android, Desktop & Fullscreen Compatible) -->
          <div id="novaSubtitleCaptionBox" hidden class="absolute left-3 right-3 sm:left-10 sm:right-10 bottom-12 sm:bottom-16 z-20 flex justify-center pointer-events-none transition-[bottom] duration-200">
            <span id="novaSubtitleCaptionText" dir="auto" class="inline-block max-w-[90%] text-center font-semibold tracking-[0.01em] leading-[1.32] text-white px-2 py-0.5 rounded text-sm sm:text-lg whitespace-pre-line" style="text-shadow: 0 2px 4px rgba(0,0,0,0.95), 0 0 10px rgba(0,0,0,0.85), 1px 1px 1.5px rgba(0,0,0,0.95), -1px -1px 1.5px rgba(0,0,0,0.95);"></span>
          </div>

          <!-- Compact Netflix 2-Column Audio & Subtitles Popover -->
          <div id="novaAudioSubsModal" hidden>
            <div class="flex items-center justify-between pb-1.5 mb-1.5 border-b border-white/10 shrink-0">
              <span class="text-[11px] sm:text-xs font-extrabold tracking-wide text-white/95">Audio &amp; Subtitles</span>
              <div class="flex items-center gap-1">
                <button id="ottModalSubStyleBtn" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] font-bold text-white/90 cursor-pointer" title="Subtitle Appearance &amp; Upload">Aa</button>
                <button id="closeAudioSubsModalBtn" type="button" class="w-5 h-5 rounded-full bg-white/10 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer" aria-label="Close Audio and Subtitles">
                  <span class="material-symbols-outlined text-[14px]">close</span>
                </button>
              </div>
            </div>
            <div class="grid grid-cols-[0.82fr_1.18fr] gap-2 sm:gap-3.5 flex-1 min-h-0 overflow-hidden">
              <div class="flex flex-col min-h-0">
                <div class="text-[10px] font-bold uppercase tracking-wider text-white/50 mb-1 px-1.5">Audio</div>
                <div id="ottModalAudioList" class="flex-1 overflow-y-auto overscroll-contain pr-0.5 flex flex-col gap-0.5"></div>
              </div>
              <div class="flex flex-col min-h-0 border-l border-white/10 pl-2 sm:pl-3">
                <div class="text-[10px] font-bold uppercase tracking-wider text-white/50 mb-1 px-1.5">Subtitles</div>
                <div id="ottModalSubsList" class="flex-1 overflow-y-auto overscroll-contain pr-0.5 flex flex-col gap-0.5"></div>
              </div>
            </div>
          </div>

          <!-- Tap-to-Play Overlay (Shown when mobile/iOS blocks unmuted autoplay on initial load) -->
          <div id="novaTapToPlayOverlay" class="absolute inset-0 z-20 flex items-center justify-center bg-black/30 cursor-pointer" hidden>
            <button id="novaTapToPlayBtn" type="button" class="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[#E50914]/95 hover:bg-[#E50914] text-white flex items-center justify-center glow-cyan-btn border-2 border-white/85 shadow-2xl active:scale-95 transition-transform cursor-pointer" aria-label="Tap to Play">
              <span class="material-symbols-outlined text-[34px] sm:text-[42px] pl-0.5" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
            </button>
          </div>

          <!-- Video Preview Still Frame (Kept visible above blank video until frame 1 actually plays) -->
          <img id="playerPreviewImg" alt="${escapeHTML(title)}" class="absolute inset-0 w-full h-full object-cover z-[15] pointer-events-none" src="${escapeHTML(previewStillUrl)}"/>

          <!-- Center Netflix Play Overlay + Widescreen Billboard Preview Vignette -->
          <div id="playerCenterOverlay" class="absolute inset-0 z-[18] flex items-center justify-center bg-gradient-to-t from-[#141414] via-black/35 to-black/30 group-hover:via-black/20 transition-all cursor-pointer">
            <div class="absolute top-3 left-3 sm:top-5 sm:left-6 flex items-center gap-2 pointer-events-none">
              <span class="ott-netflix-n-mark w-5 h-5 sm:w-6 sm:h-6 rounded-[2px] bg-[#E50914] text-white font-novaplay-display text-sm sm:text-base flex items-center justify-center shadow">N</span>
              <span class="text-[10px] sm:text-xs font-bold tracking-[0.25em] text-white/90 uppercase drop-shadow">${hasSeasons ? 'SERIES' : 'FILM'}</span>
            </div>

            <div class="absolute top-3 right-0 sm:top-5 bg-black/65 backdrop-blur-md border-l-2 border-white/80 py-1 pl-2.5 pr-4 sm:pr-6 text-[10px] sm:text-xs font-bold text-white tracking-wider uppercase pointer-events-none">
              TV-MA • ${escapeHTML(badgeValue)}
            </div>

            <button id="centerPlayBtn" type="button" class="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[#E50914]/95 hover:bg-[#E50914] text-white flex items-center justify-center glow-cyan-btn transform group-hover:scale-110 active:scale-95 transition-all duration-300 border-2 border-white/80 shadow-2xl">
              <span class="material-symbols-outlined text-[34px] sm:text-[42px] pl-0.5" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
            </button>

            <div class="hidden sm:block absolute bottom-20 left-6 right-6 pointer-events-none">
              <p class="text-2xl md:text-4xl font-novaplay-display tracking-wide text-white uppercase drop-shadow-[0_4px_18px_rgba(0,0,0,0.95)] leading-none">
                ${escapeHTML(title)}
              </p>
              <p id="stageSubPrompt" class="text-xs text-white/80 font-semibold mt-1 drop-shadow">
                ${hasSeasons ? `Click Play to stream Season ${activeSeason} • Episode ${activeEpisode} in NOVA PLAY Custom Player` : 'Click Play to start instant 4K HDR streaming in NOVA PLAY Custom Player'}
              </p>
            </div>
          </div>

          <!-- ==================== AUTHENTIC NOVA PLAY CUSTOM PLAYER CONTROL BAR ==================== -->
          <div id="novaCustomControlBar" hidden class="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-2.5 py-2 sm:p-4 md:p-5 flex flex-col gap-2 sm:gap-2.5 z-40">
            <!-- Netflix Crimson Seekbar -->
            <div id="playerSeekTrack" class="relative w-full h-1.5 hover:h-2.5 bg-white/25 rounded-full cursor-pointer overflow-visible group/seek transition-all touch-none select-none before:content-[''] before:absolute before:-inset-y-3.5 before:inset-x-0">
              <div id="playerBufferedFill" class="absolute inset-y-0 left-0 bg-white/35 w-[0%] rounded-full pointer-events-none"></div>
              <div id="playerSeekTooltip" hidden class="absolute -top-9 -translate-x-1/2 px-2 py-0.5 rounded bg-black/95 border border-white/20 text-[11px] font-bold text-white tabular-nums pointer-events-none whitespace-nowrap shadow-lg z-40">00:00</div>
              <div id="playerSeekFill" class="h-full bg-[#E50914] w-[0%] relative rounded-full pointer-events-none">
                <span id="playerSeekThumb" class="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-3.5 h-3.5 bg-[#E50914] ring-2 ring-white rounded-full shadow-md scale-100 transition-transform pointer-events-none"></span>
              </div>
            </div>

            <!-- Bottom Row Controls -->
            <div class="flex items-center justify-between gap-1.5 sm:gap-2 text-white text-body-sm font-body-sm w-full min-w-0">
              <div class="flex items-center gap-1.5 sm:gap-3.5 min-w-0 shrink">
                <button id="barPlayBtn" type="button" class="hover:text-[#E50914] transition-colors shrink-0 flex items-center justify-center cursor-pointer" title="Play / Pause (Space)">
                  <span id="barPlayIcon" class="material-symbols-outlined text-[22px] sm:text-[26px]" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
                </button>
                <button id="barRewBtn" type="button" class="hover:text-[#E50914] transition-colors shrink-0 flex items-center justify-center cursor-pointer" title="Rewind 10s (←)">
                  <span class="material-symbols-outlined text-[19px] sm:text-[22px]">replay_10</span>
                </button>
                <button id="barFwdBtn" type="button" class="hover:text-[#E50914] transition-colors shrink-0 flex items-center justify-center cursor-pointer" title="Forward 10s (→)">
                  <span class="material-symbols-outlined text-[19px] sm:text-[22px]">forward_10</span>
                </button>

                <!-- Vertical Volume Popup (Desktop/Tablet; Mobile uses hardware volume & fullscreen swipe) -->
                <div class="relative hidden sm:flex items-center justify-center shrink-0">
                  <button id="barMuteBtn" type="button" class="hover:text-[#E50914] transition-colors flex items-center justify-center p-1 cursor-pointer" title="Volume">
                    <span id="barMuteIcon" class="material-symbols-outlined text-xl sm:text-[22px]">volume_up</span>
                  </button>
                  <div id="barVolPopup" hidden class="absolute bottom-10 sm:bottom-11 left-1/2 -translate-x-1/2 w-9 py-2.5 px-1.5 rounded-lg bg-[#141414]/[0.97] backdrop-blur-2xl border border-white/15 shadow-2xl z-50 flex flex-col items-center gap-1.5 select-none">
                    <span id="barVolPctLabel" class="text-[10px] font-bold text-white leading-none">100%</span>
                    <div id="barVolTrack" class="w-2 h-16 sm:h-24 bg-white/20 rounded-full relative cursor-pointer touch-none flex flex-col justify-end overflow-hidden">
                      <div id="barVolFill" class="w-full bg-[#E50914] h-[100%] rounded-full"></div>
                    </div>
                  </div>
                </div>

                <span id="barTimecode" class="text-white/95 text-[10.5px] sm:text-xs font-bold tabular-nums whitespace-nowrap shrink-0">00:00 / 00:00</span>
              </div>

              <!-- Right Controls Cluster (Audio + Subtitles + Settings Gear + Fullscreen) -->
              <div class="flex items-center gap-1 sm:gap-2 text-white shrink-0">
                <span id="barEnginePill" class="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#E50914]/20 border border-[#E50914]/50 text-[10px] font-extrabold text-white uppercase tracking-wider">
                  NOVA 4K
                </span>

                <button id="barAudioQuickBtn" type="button" class="relative flex items-center justify-center gap-1 px-1.5 py-1 sm:px-2 sm:py-1.5 rounded-md bg-white/10 hover:bg-[#E50914] border border-white/15 text-white transition-all cursor-pointer" title="Audio Language">
                  <span class="material-symbols-outlined text-[16px] sm:text-[19px]">graphic_eq</span>
                  <span id="barAudioQuickText" class="inline text-[10px] sm:text-[10.5px] font-bold max-w-[52px] sm:max-w-[68px] truncate">Audio</span>
                  <span id="barAudioMultiDot" hidden class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#46d369] ring-1 ring-black"></span>
                </button>

                <button id="barSubQuickBtn" type="button" class="flex items-center justify-center p-1 sm:p-1.5 rounded-md bg-white/10 hover:bg-[#E50914] border border-white/15 text-white transition-all cursor-pointer" title="Subtitles / CC">
                  <span class="material-symbols-outlined text-[18px] sm:text-[19px]">closed_caption</span>
                </button>

                <div class="relative">
                  <button id="barSettingsBtn" type="button" class="flex items-center justify-center p-1 sm:p-1.5 rounded-md bg-white/10 hover:bg-[#E50914] border border-white/15 text-white transition-all cursor-pointer" title="Player Settings (Audio, Quality, Subtitles, Speed)">
                    <span class="material-symbols-outlined text-[18px] sm:text-[20px]">settings</span>
                  </button>

                  <div id="barSettingsMenu" hidden class="absolute bottom-9 sm:bottom-11 right-0 w-56 sm:w-68 max-h-[146px] sm:max-h-[320px] overflow-y-auto overscroll-contain rounded-lg bg-[#141414]/[0.97] backdrop-blur-2xl border border-white/15 shadow-2xl p-1.5 sm:p-2 z-50 text-white select-none">
                    <!-- Main Settings Page -->
                    <div id="settingsPageMain" class="flex flex-col gap-0.5 sm:gap-1">
                      <div class="hidden sm:flex px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-white/70 border-b border-white/10 items-center justify-between">
                        <span>⚙️ NOVA Player Settings</span>
                      </div>
                      <button id="settingsNavAudio" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">graphic_eq</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Audio</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="barAudioLabel" class="truncate max-w-[96px]">Original</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                      <button id="settingsNavQuality" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">hd</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Quality</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="settingsQualitySummary">Auto</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                      <button id="settingsNavSubs" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">subtitles</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Subtitles</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="settingsSubsSummary" class="truncate max-w-[96px]">Off</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                      <button id="settingsNavSpeed" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">speed</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Speed</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="settingsSpeedSummary">1.0x</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                      <button id="settingsNavAspect" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">aspect_ratio</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Screen Fit</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="settingsAspectSummary">Fit</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                      <button id="settingsNavBoost" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">campaign</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Volume Boost</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="settingsBoostSummary">100%</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                      <button id="settingsNavSleep" type="button" class="flex items-center justify-between w-full px-2 py-1 sm:px-2.5 sm:py-2 rounded-md hover:bg-white/10 transition-colors text-left cursor-pointer">
                        <div class="flex items-center gap-2">
                          <span class="material-symbols-outlined text-base text-[#E50914]">bedtime</span>
                          <span class="text-[11.5px] sm:text-xs font-semibold">Sleep Timer</span>
                        </div>
                        <div class="flex items-center gap-1 text-[11.5px] sm:text-xs text-white font-bold">
                          <span id="settingsSleepSummary">Off</span>
                          <span class="material-symbols-outlined text-sm">chevron_right</span>
                        </div>
                      </button>
                    </div>

                    <!-- Audio Subpage -->
                    <div id="settingsPageAudio" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Audio Language</span>
                      </button>
                      <div id="barAudioOptionsList" class="flex flex-col gap-0.5"></div>
                    </div>

                    <!-- Quality Subpage -->
                    <div id="settingsPageQuality" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Streaming Quality</span>
                      </button>
                      <div id="barQualityMenu" class="flex flex-col gap-0.5"></div>
                    </div>

                    <!-- Subtitles Subpage -->
                    <div id="settingsPageSubs" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Subtitles / CC</span>
                      </button>
                      <div class="flex flex-col gap-1 px-1.5 py-1 sm:py-1.5 mb-1 rounded bg-white/[0.06] border border-white/10 text-[10px]">
                        <div class="flex items-center justify-between gap-1">
                          <div class="flex items-center gap-0.5">
                            <span class="text-white/60 mr-0.5">Size</span>
                            <button type="button" data-sub-size="sm" class="sub-size-btn px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer">S</button>
                            <button type="button" data-sub-size="md" class="sub-size-btn px-1.5 py-0.5 rounded bg-[#E50914] font-bold cursor-pointer">M</button>
                            <button type="button" data-sub-size="lg" class="sub-size-btn px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer">L</button>
                          </div>
                          <div class="flex items-center gap-0.5">
                            <button id="subDelayMinusBtn" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer" title="Subtitles 0.5s earlier">-0.5</button>
                            <button id="subDelayResetBtn" type="button" class="px-1 py-0.5 rounded bg-black/50 text-white/90 font-mono text-[9.5px] cursor-pointer" title="Reset sync">0s</button>
                            <button id="subDelayPlusBtn" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer" title="Subtitles 0.5s later">+0.5</button>
                          </div>
                        </div>
                        <div class="flex items-center justify-between gap-1 pt-1 border-t border-white/10">
                          <div class="flex items-center gap-1">
                            <span class="text-white/60">Color</span>
                            <button type="button" data-sub-color="#ffffff" class="sub-color-btn w-4 h-4 rounded-full bg-white ring-2 ring-[#E50914] cursor-pointer" title="White"></button>
                            <button type="button" data-sub-color="#fde047" class="sub-color-btn w-4 h-4 rounded-full bg-[#fde047] ring-1 ring-white/30 cursor-pointer" title="Yellow"></button>
                            <button type="button" data-sub-color="#67e8f9" class="sub-color-btn w-4 h-4 rounded-full bg-[#67e8f9] ring-1 ring-white/30 cursor-pointer" title="Cyan"></button>
                            <button type="button" data-sub-color="#86efac" class="sub-color-btn w-4 h-4 rounded-full bg-[#86efac] ring-1 ring-white/30 cursor-pointer" title="Green"></button>
                          </div>
                          <div class="flex items-center gap-0.5">
                            <button type="button" data-sub-bg="dark" class="sub-bg-btn px-1.5 py-0.5 rounded bg-[#E50914] font-bold cursor-pointer" title="Dark Box">Bg</button>
                            <button type="button" data-sub-bg="soft" class="sub-bg-btn px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer" title="Soft Box">50%</button>
                            <button type="button" data-sub-bg="none" class="sub-bg-btn px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer" title="No Background">0%</button>
                          </div>
                        </div>
                        <div class="flex items-center justify-between gap-1 pt-1 border-t border-white/10">
                          <div class="flex items-center gap-0.5">
                            <span class="text-white/60 mr-0.5">Pos</span>
                            <button type="button" data-sub-pos="bottom" class="sub-pos-btn px-1.5 py-0.5 rounded bg-[#E50914] font-bold cursor-pointer">Bot</button>
                            <button type="button" data-sub-pos="raised" class="sub-pos-btn px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer">Mid</button>
                            <button type="button" data-sub-pos="top" class="sub-pos-btn px-1.5 py-0.5 rounded bg-white/10 hover:bg-[#E50914] font-bold cursor-pointer">Top</button>
                          </div>
                          <button id="customSubUploadBtn" type="button" class="flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/15 hover:bg-[#E50914] text-white font-bold cursor-pointer transition-colors" title="Upload your own .srt or .vtt file">
                            <span class="material-symbols-outlined text-[13px]">upload_file</span>
                            <span>Load .srt</span>
                          </button>
                          <input id="customSubFileInput" type="file" accept=".srt,.vtt,text/vtt,text/plain" class="hidden"/>
                        </div>
                      </div>
                      <div id="barSubsOptionsList" class="flex flex-col gap-0.5"></div>
                    </div>

                    <!-- Speed Subpage -->
                    <div id="settingsPageSpeed" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Playback Speed</span>
                      </button>
                      <div id="barSpeedOptionsList" class="flex flex-col gap-0.5">
                        <button type="button" data-speed-val="0.75" class="speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>0.75x (Slow)</span>
                          <span class="s-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-speed-val="1" class="speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>1.0x (Normal)</span>
                          <span class="s-check material-symbols-outlined text-sm">check</span>
                        </button>
                        <button type="button" data-speed-val="1.25" class="speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>1.25x</span>
                          <span class="s-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-speed-val="1.5" class="speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>1.5x (Fast)</span>
                          <span class="s-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-speed-val="2" class="speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>2.0x (Super Fast)</span>
                          <span class="s-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                      </div>
                    </div>

                    <!-- Screen Fit / Aspect Ratio Subpage -->
                    <div id="settingsPageAspect" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Screen Fit / Zoom</span>
                      </button>
                      <div id="barAspectOptionsList" class="flex flex-col gap-0.5">
                        <button type="button" data-aspect-val="fit" class="aspect-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>Fit (Original Ratio)</span>
                          <span class="a-check material-symbols-outlined text-sm">check</span>
                        </button>
                        <button type="button" data-aspect-val="fill" class="aspect-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>Fill (Full Screen Crop)</span>
                          <span class="a-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-aspect-val="zoom" class="aspect-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>Zoom (128% Cinema)</span>
                          <span class="a-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                      </div>
                    </div>

                    <!-- Volume Boost Subpage -->
                    <div id="settingsPageBoost" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Volume Booster</span>
                      </button>
                      <div id="barBoostOptionsList" class="flex flex-col gap-0.5">
                        <button type="button" data-boost-val="100" class="boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>100% (Normal)</span>
                          <span class="b-check material-symbols-outlined text-sm">check</span>
                        </button>
                        <button type="button" data-boost-val="125" class="boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>125% (+Boost)</span>
                          <span class="b-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-boost-val="150" class="boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>150% (Loud)</span>
                          <span class="b-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-boost-val="175" class="boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>175% (Extra Loud)</span>
                          <span class="b-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-boost-val="200" class="boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>200% (Max Boost)</span>
                          <span class="b-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                      </div>
                    </div>

                    <!-- Sleep Timer Subpage -->
                    <div id="settingsPageSleep" hidden class="flex flex-col gap-0.5">
                      <button type="button" data-settings-back="1" class="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white hover:bg-white/10 rounded-md border-b border-white/10 mb-0.5 cursor-pointer text-left">
                        <span class="material-symbols-outlined text-base text-[#E50914]">arrow_back</span>
                        <span>Sleep Timer</span>
                      </button>
                      <div id="barSleepOptionsList" class="flex flex-col gap-0.5">
                        <button type="button" data-sleep-val="off" class="sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>Off</span>
                          <span class="sl-check material-symbols-outlined text-sm">check</span>
                        </button>
                        <button type="button" data-sleep-val="15" class="sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>15 Minutes</span>
                          <span class="sl-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-sleep-val="30" class="sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>30 Minutes</span>
                          <span class="sl-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-sleep-val="45" class="sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>45 Minutes</span>
                          <span class="sl-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        <button type="button" data-sleep-val="60" class="sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                          <span>60 Minutes</span>
                          <span class="sl-check material-symbols-outlined text-sm hidden">check</span>
                        </button>
                        ${hasSeasons ? `
                          <button type="button" data-sleep-val="end" class="sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer">
                            <span>End of Episode</span>
                            <span class="sl-check material-symbols-outlined text-sm hidden">check</span>
                          </button>
                        ` : ''}
                      </div>
                    </div>
                  </div>
                </div>

                <button id="barFullBtn" type="button" class="hover:text-[#E50914] text-white transition-colors shrink-0 flex items-center justify-center p-1 cursor-pointer" title="Fullscreen (F)">
                  <span id="barFullIcon" class="material-symbols-outlined text-[20px] sm:text-[22px]">fullscreen</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        ${hasSeasons ? `
          <!-- Quick Prev / Next Episode Bar for TV Series & Anime -->
          <div class="px-3.5 sm:px-0 pt-1 flex items-center justify-between gap-2">
            <button id="prevEpStageBtn" type="button" class="px-3 py-1.5 rounded bg-[#181818] hover:bg-[#262626] border border-white/15 text-xs font-bold text-white flex items-center gap-1 transition-all cursor-pointer">
              <span class="material-symbols-outlined text-sm">skip_previous</span>
              <span>Prev Episode</span>
            </button>
            <span id="activeEpStageLabel" class="text-xs font-extrabold text-white uppercase tracking-wider">
              Season ${activeSeason} • Episode ${activeEpisode}
            </span>
            <button id="nextEpStageBtn" type="button" class="px-3 py-1.5 rounded bg-[#181818] hover:bg-[#262626] border border-white/15 text-xs font-bold text-white flex items-center gap-1 transition-all cursor-pointer">
              <span>Next Episode</span>
              <span class="material-symbols-outlined text-sm">skip_next</span>
            </button>
          </div>
        ` : ''}
      </div>
    </section>

    <!-- ==================== 2. NETFLIX TITLE METADATA & SIDE-BY-SIDE PRIMARY CTAS ==================== -->
    <section class="max-w-6xl mx-auto px-4 sm:px-6 md:px-8 pt-5 pb-6">
      <div class="mb-3">
        <div class="flex items-center gap-2 mb-1">
          <span class="w-4 h-4 rounded-[2px] bg-[#E50914] text-white font-novaplay-display text-xs flex items-center justify-center shadow">N</span>
          <span class="text-[11px] font-bold tracking-[0.25em] text-[#b3b3b3] uppercase">${hasSeasons ? 'SERIES' : 'FILM'}</span>
        </div>
        <h1 class="text-2xl sm:text-4xl md:text-5xl font-novaplay-display tracking-wide text-white uppercase leading-none">
          ${escapeHTML(titleMain)} ${titleSub ? `<span class="text-[#E50914]">${escapeHTML(titleSub)}</span>` : ''}
        </h1>
      </div>

      <div class="flex flex-wrap items-center gap-2 sm:gap-2.5 mb-3 text-xs">
        <span class="ott-match-badge font-extrabold text-[#46d369] text-sm">${matchPct}% Match</span>
        <span class="text-white/90 font-bold">${escapeHTML(releaseYear)}</span>
        <span class="px-1.5 py-0.5 rounded-[2px] bg-white/15 border border-white/25 text-[10px] font-bold text-white">TV-MA</span>
        ${hasSeasons
          ? `<span class="text-white/90 font-semibold">${validSeasons.length} Season${validSeasons.length > 1 ? 's' : ''} (${totalEpisodes} Episodes)</span>`
          : `<span class="text-white/80 font-semibold">${details.runtime ? `${Math.floor(details.runtime / 60)}h ${details.runtime % 60}m` : 'Feature Film'}</span>`
        }
        <span id="detailQualityBadge" class="px-1.5 py-0.5 rounded-[2px] border border-white/40 text-[10px] font-extrabold text-white uppercase leading-none">${escapeHTML(/dual/i.test(badgeValue) ? '4K UHD' : badgeValue)}</span>
        <span class="px-1.5 py-0.5 rounded-[2px] border border-white/30 text-[10px] font-bold text-white/90 leading-none">HDR</span>
        <span id="detailPlayerAudioBadge" class="px-2 py-0.5 rounded-[2px] bg-[#E50914]/20 border border-[#E50914]/40 text-white text-[10px] font-bold leading-none">NOVA Custom Player • 4K HDR</span>
      </div>

      <div class="flex items-center gap-2 mb-4">
        <span class="inline-flex flex-col items-center justify-center w-6 h-6 rounded-[2px] bg-[#E50914] text-white font-novaplay-display text-[9px] leading-none font-black shadow">
          <span>TOP</span><span>10</span>
        </span>
        <span class="text-xs sm:text-sm font-extrabold text-white">Trending in ${hasSeasons ? 'TV Shows' : 'Movies'} on NOVA PLAY Today • ★ ${details.vote_average ? Number(details.vote_average).toFixed(1) : '8.7'} IMDb/TMDB</span>
      </div>

      <div class="flex flex-wrap items-center gap-2 sm:gap-3 mb-2">
        <a id="watchPreviewBtn" href="#preview-player" class="flex-1 sm:flex-initial sm:min-w-[180px] py-2.5 px-5 rounded bg-white hover:bg-white/85 text-black font-extrabold text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg transition-all no-underline whitespace-nowrap leading-none">
          <span class="material-symbols-outlined text-[20px] sm:text-[22px]" style="font-variation-settings: 'FILL' 1;">play_arrow</span>
          <span id="primaryPlayBtnLabel">${hasSeasons ? `Play S${activeSeason}:E${activeEpisode}` : 'Play Movie'}</span>
        </a>

        ${trailer ? `
          <button id="heroTrailerBtn" type="button" class="flex-1 sm:flex-initial sm:min-w-[180px] py-2.5 px-5 rounded bg-[#E50914] hover:bg-[#f6121d] text-white glow-cyan-btn font-extrabold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all whitespace-nowrap cursor-pointer leading-none">
            <span class="material-symbols-outlined text-[20px] sm:text-[22px]" style="font-variation-settings: 'FILL' 1;">smart_display</span>
            <span>Official Trailer</span>
          </button>
        ` : ''}

        ${hasSeasons ? `
          <a href="#seasons-hub" class="py-2.5 px-5 rounded bg-[#262626] hover:bg-[#333333] border border-white/15 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all no-underline whitespace-nowrap leading-none">
            <span class="material-symbols-outlined text-[18px]">video_library</span>
            <span>All Episodes</span>
          </a>
        ` : ''}

        <button id="shareTitleBtn" type="button" class="py-2.5 px-4 rounded bg-[#262626] hover:bg-[#333333] border border-white/15 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all whitespace-nowrap cursor-pointer leading-none" title="Share link with rich poster preview">
          <span class="material-symbols-outlined text-[18px]">share</span>
          <span id="shareTitleBtnText">Share</span>
        </button>
      </div>
    </section>

    <!-- ==================== 3. RED-TOP-BORDER CONTENT TABS BAR ==================== -->
    <div class="max-w-6xl mx-auto px-4 sm:px-6 md:px-8 border-t border-white/15">
      <div id="netflixDetailTabs" class="flex items-center gap-6 sm:gap-8 overflow-x-auto no-scrollbar">
        ${hasSeasons ? `
          <button type="button" data-nf-tab="episodes" class="py-3.5 text-xs sm:text-sm font-extrabold uppercase tracking-wider text-white border-t-4 border-[#E50914] whitespace-nowrap transition-all">
            Episodes (${totalEpisodes})
          </button>
        ` : ''}
        <button type="button" data-nf-tab="similar" class="py-3.5 text-xs sm:text-sm font-extrabold uppercase tracking-wider ${!hasSeasons ? 'text-white border-t-4 border-[#E50914]' : 'text-[#808080] hover:text-white border-t-4 border-transparent'} whitespace-nowrap transition-all">
          More Like This
        </button>
        <button type="button" data-nf-tab="cast" class="py-3.5 text-xs sm:text-sm font-extrabold uppercase tracking-wider text-[#808080] hover:text-white border-t-4 border-transparent whitespace-nowrap transition-all">
          Cast &amp; Details
        </button>
      </div>
    </div>

    <!-- ==================== 4A. SEASONS & EPISODES HUB ==================== -->
    <section id="seasons-hub" class="py-5 max-w-6xl mx-auto px-4 sm:px-6 md:px-8" ${hasSeasons ? '' : 'hidden'}>
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-3 pb-2.5 border-b border-white/10">
          <div id="seasonTabsHost" class="flex items-center gap-2 min-w-0"></div>
          <span id="seasonsHubTitle" class="text-xs font-bold text-[#a3a3a3] shrink-0">Episodes</span>
        </div>

        <div id="episodeRangeHost" hidden class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1"></div>

        <div id="episodesGridHost" class="flex flex-col divide-y divide-white/[0.08]"></div>
      </div>
    </section>

    <!-- ==================== 4B. TWO-COLUMN SYNOPSIS, MY LIST/RATE/SHARE & CAST/GENRES METADATA SPLIT ==================== -->
    <section class="max-w-6xl mx-auto px-4 sm:px-6 md:px-8 py-6 border-t border-white/10">
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div class="lg:col-span-8 space-y-5">
          <p class="text-sm sm:text-[15px] text-white/90 leading-relaxed">
            ${escapeHTML(details.overview || 'Stream this release in crystal-clear 4K Ultra HD inside the NOVA PLAY Custom HTML5 Player.')}
          </p>

          <div class="flex items-center gap-7 sm:gap-10 pt-1">
            <button id="heroFavBtn" type="button" class="flex flex-col items-center gap-1 text-[#b3b3b3] hover:text-white transition-colors group">
              <span class="w-10 h-10 rounded-full bg-[#222222] group-hover:bg-white/15 border border-white/15 flex items-center justify-center text-white">
                <span id="heroFavIcon" class="material-symbols-outlined text-xl">add</span>
              </span>
              <span id="heroFavLabel" class="text-[11px] font-semibold">My List</span>
            </button>

            <button id="heroLikeBtn" type="button" class="flex flex-col items-center gap-1 text-[#b3b3b3] hover:text-white transition-colors group">
              <span class="w-10 h-10 rounded-full bg-[#222222] group-hover:bg-white/15 border border-white/15 flex items-center justify-center text-white">
                <span id="heroLikeIcon" class="material-symbols-outlined text-xl">thumb_up</span>
              </span>
              <span id="heroLikeLabel" class="text-[11px] font-semibold">Rate</span>
            </button>

            <button id="heroShareBtn" type="button" class="flex flex-col items-center gap-1 text-[#b3b3b3] hover:text-white transition-colors group">
              <span class="w-10 h-10 rounded-full bg-[#222222] group-hover:bg-white/15 border border-white/15 flex items-center justify-center text-white">
                <span class="material-symbols-outlined text-xl">share</span>
              </span>
              <span id="heroShareLabel" class="text-[11px] font-semibold">Share</span>
            </button>
          </div>
        </div>

        <div class="lg:col-span-4 space-y-2.5 text-xs sm:text-[13px] border-t lg:border-t-0 lg:border-l border-white/10 pt-4 lg:pt-0 lg:pl-6">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[#808080] mr-0.5">Cast:</span>
            ${actorStripHTML}
          </div>
          <div>
            <span class="text-[#808080]">Genres: </span>
            <span class="text-white font-medium">${escapeHTML(genresText)}</span>
          </div>
          <div>
            <span class="text-[#808080]">This ${hasSeasons ? 'show' : 'movie'} is: </span>
            <span class="text-white font-medium">Exciting, ${escapeHTML(/dual/i.test(badgeValue) ? '4K UHD' : badgeValue)} Digital Master, Dolby Atmos</span>
          </div>
          <div>
            <span class="text-[#808080]">Audio &amp; Subtitles: </span>
            <span id="detailMetaAudioText" class="text-white font-medium">Auto-Detecting Audio • Multi-Sub CC</span>
          </div>
        </div>
      </div>
    </section>

    <!-- ==================== 4C. MORE LIKE THIS / CURATED RECOMMENDATIONS ==================== -->
    <section id="similarSection" class="py-6 max-w-6xl mx-auto px-4 sm:px-6 md:px-8">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base sm:text-lg font-bold text-white">More Like This</h2>
        <a class="text-xs font-bold text-[#b3b3b3] hover:text-white flex items-center gap-1 no-underline" href="./#library">
          <span>Explore All</span>
          <span class="material-symbols-outlined text-sm">chevron_right</span>
        </a>
      </div>
      <div id="similarGrid" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3"></div>
    </section>

    <!-- ==================== 4D. CAST & TECHNICAL DETAILS SECTION ==================== -->
    <section id="castDetailsSection" class="py-6 max-w-6xl mx-auto px-4 sm:px-6 md:px-8 border-t border-white/10">
      <h2 class="text-base sm:text-lg font-bold text-white mb-4">About <span class="text-[#E50914]">${escapeHTML(title)}</span></h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 mb-6">
        ${fullCastGridHTML}
      </div>
      <div class="rounded-lg bg-[#181818] border border-white/10 p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
        <div>
          <span class="text-[#808080] block mb-0.5">Release Year</span>
          <strong class="text-white font-bold">${escapeHTML(releaseYear)}</strong>
        </div>
        <div>
          <span class="text-[#808080] block mb-0.5">Master Quality</span>
          <strong class="text-white font-bold">${escapeHTML(/dual/i.test(badgeValue) ? '4K UHD' : badgeValue)} • HDR10</strong>
        </div>
        <div>
          <span class="text-[#808080] block mb-0.5">Streaming Player</span>
          <strong class="text-white font-bold">NOVA PLAY Custom HTML5 Engine</strong>
        </div>
        <div>
          <span class="text-[#808080] block mb-0.5">Sound &amp; Subtitles</span>
          <strong id="detailSpecAudioText" class="text-white font-bold">HD Audio • Multi-Sub</strong>
        </div>
      </div>
    </section>
  `;

  if (typeof window.__novaHidePageLoader === 'function') {
    requestAnimationFrame(() => window.__novaHidePageLoader());
  }

  // ==================== NOVA PLAY CUSTOM HTML5 VIDEO PLAYER + 18-SERVER CONTROLLER ====================
  const playerFrameWrap = $('playerFrameWrap');
  const videoEl = $('novaInlineVideo');
  const customControlBar = $('novaCustomControlBar');
  const topBrandEl = $('novaPlayerTopBrand');
  const topTitleEl = $('novaPlayerTopTitle');
  const topActionsEl = $('novaPlayerTopActions');
  const audioSubsModal = $('novaAudioSubsModal');
  const topEpisodesBtn = $('topEpisodesBtn');
  const topAspectBtn = $('topAspectBtn');
  const topAspectLabel = $('topAspectLabel');
  const topPipBtn = $('topPipBtn');
  const topLockBtn = $('topLockBtn');
  const lockOverlay = $('novaLockOverlay');
  const unlockPillBtn = $('novaUnlockPillBtn');
  const hold2xBadge = $('novaHold2xBadge');
  const skipIntroBtn = $('novaSkipIntroBtn');
  const skipIntroLabel = $('novaSkipIntroLabel');
  const upNextCard = $('novaUpNextCard');
  const upNextThumb = $('novaUpNextThumb');
  const upNextTag = $('novaUpNextTag');
  const upNextSec = $('novaUpNextSec');
  const upNextTitle = $('novaUpNextTitle');
  const upNextProgress = $('novaUpNextProgress');
  const upNextPlayBtn = $('novaUpNextPlayBtn');
  const upNextCancelBtn = $('novaUpNextCancelBtn');
  const epDrawerEl = $('novaInPlayerEpDrawer');
  const iframeHost = $('novaStreamIframeHost');
  const previewImg = $('playerPreviewImg');
  const centerOverlay = $('playerCenterOverlay');
  const loadingOverlay = $('novaStreamLoadingOverlay');
  const loadingText = $('novaStreamLoadingText');
  const serverStrip = $('fmhyServerStrip');
  const statusBadge = $('playerStatusBadge');
  const adShieldText = $('adShieldText');
  const barEnginePill = $('barEnginePill');

  const seekTrack = $('playerSeekTrack');
  const seekFill = $('playerSeekFill');
  const bufferedFill = $('playerBufferedFill');
  const seekTooltip = $('playerSeekTooltip');
  const barPlayBtn = $('barPlayBtn');
  const barPlayIcon = $('barPlayIcon');
  const barRewBtn = $('barRewBtn');
  const barFwdBtn = $('barFwdBtn');
  const barMuteBtn = $('barMuteBtn');
  const barMuteIcon = $('barMuteIcon');
  const barVolPopup = $('barVolPopup');
  const barVolTrack = $('barVolTrack');
  const barVolFill = $('barVolFill');
  const barVolPctLabel = $('barVolPctLabel');
  const barTimecode = $('barTimecode');
  const barAudioQuickBtn = $('barAudioQuickBtn');
  const barAudioQuickText = $('barAudioQuickText');
  const barAudioMultiDot = $('barAudioMultiDot');
  const barSubQuickBtn = $('barSubQuickBtn');
  const barSettingsBtn = $('barSettingsBtn');
  const barSettingsMenu = $('barSettingsMenu');
  const barFullBtn = $('barFullBtn');
  const barFullIcon = $('barFullIcon');
  const subCaptionBox = $('novaSubtitleCaptionBox');
  const subCaptionText = $('novaSubtitleCaptionText');

  let loadedSeasonEpisodes = [];
  const seasonEpisodesCache = new Map(); // seasonNumber -> Episode[]
  let activeHlsInstance = null;
  let activeStreamToken = 0;
  let activeResolvedBundle = null;
  let activeSourceIndex = 0;
  let activeBlobTrackUrls = [];
  let controlsHideTimer = null;
  let isDraggingSeek = false;
  let currentBrightnessPct = 100;
  let gestureHudTimer = null;
  let unsubscribeBundleWatcher = null;
  let playbackWatchdogTimer = null;
  let isUserManuallyPaused = false;
  let isPlayerLocked = false;
  let unlockPillHideTimer = null;
  let activeAspectMode = localStorage.getItem('nova_aspect_mode_v1') || 'fit';
  let activeVolumeBoostPct = 100;
  let boostAudioCtx = null;
  let boostGainNode = null;
  let boostSourceAttached = false;
  let sleepTimerMode = 'off'; // 'off' | '15' | '30' | '45' | '60' | 'end'
  let sleepTimerDeadline = 0;
  let sleepTimerInterval = null;
  let isHold2xActive = false;
  let suppressNextVideoClick = false;
  let lastControlsVisible = true;
  let skipIntroDismissedKey = '';
  let upNextPrewarmedKey = '';
  let upNextCanceledKey = '';
  let upNextCountdownTimer = null;
  let upNextTarget = null;
  let switchToEpisodeFn = null;
  let syncPrevNextStageButtonsFn = null;
  let syncAudioSubsModalColumnsFn = null;
  let refreshInPlayerDrawerFn = null;
  let hasPlayedCurrentMount = false;
  let selectedQualityVal = '-1';
  let activeHlsMirrorSubIdx = -1;

  // Custom Subtitle Engine State (works on iPhone Safari, Android, Desktop, Fullscreen)
  const loadedSubCuesCache = new Map(); // url -> { cues, vtt }
  const customUploadedSubs = []; // { key, label, lang, url, badge, cues, vtt }
  let activeSubKey = 'off';
  let activeSubLabel = 'Off';
  let activeSubCues = [];
  let activeSubDelaySec = 0;
  let activeSubSize = localStorage.getItem('nova_sub_size_v1') || 'md';
  let savedSubStyle = {};
  try { savedSubStyle = JSON.parse(localStorage.getItem('nova_sub_style_v2') || '{}') || {}; } catch {}
  let activeSubColor = savedSubStyle.color || '#ffffff';
  let activeSubBg = savedSubStyle.bg || 'none'; // Netflix default: 'none' (boxless crisp drop-shadow) | 'soft' | 'dark'
  let activeSubPos = savedSubStyle.pos || 'bottom'; // 'bottom' | 'raised' | 'top'
  let activeSubCatalog = []; // merged list of { key, label, lang, url, source, isHlsNative, hlsIdx, hlsUrl }
  let lastSubEpisodeKey = '';

  const showPlayerToast = (text, icon = 'subtitles') => {
    const hud = $('novaGestureHud');
    const iconEl = $('novaGestureHudIcon');
    const txtEl = $('novaGestureHudText');
    if (!hud) return;
    if (iconEl) iconEl.textContent = icon;
    if (txtEl) txtEl.textContent = text;
    hud.hidden = false;
    clearTimeout(gestureHudTimer);
    gestureHudTimer = setTimeout(() => { hud.hidden = true; }, 1600);
  };

  const persistSubStyle = () => {
    try {
      localStorage.setItem('nova_sub_style_v2', JSON.stringify({
        color: activeSubColor,
        bg: activeSubBg,
        pos: activeSubPos
      }));
    } catch {}
  };

  const applySubtitleFontSize = (sizeKey) => {
    activeSubSize = ['sm', 'md', 'lg'].includes(sizeKey) ? sizeKey : 'md';
    try { localStorage.setItem('nova_sub_size_v1', activeSubSize); } catch {}
    if (subCaptionText) {
      subCaptionText.classList.remove('text-xs', 'sm:text-sm', 'text-sm', 'sm:text-lg', 'text-base', 'sm:text-2xl');
      if (activeSubSize === 'sm') subCaptionText.classList.add('text-xs', 'sm:text-sm');
      else if (activeSubSize === 'lg') subCaptionText.classList.add('text-base', 'sm:text-2xl');
      else subCaptionText.classList.add('text-sm', 'sm:text-lg');
    }
    document.querySelectorAll('.sub-size-btn').forEach(btn => {
      const active = btn.getAttribute('data-sub-size') === activeSubSize;
      btn.classList.toggle('bg-[#E50914]', active);
      btn.classList.toggle('bg-white/10', !active);
    });
  };

  const applySubtitleStyle = () => {
    if (subCaptionText) {
      subCaptionText.style.color = activeSubColor;
      if (activeSubBg === 'none') {
        subCaptionText.style.backgroundColor = 'transparent';
        subCaptionText.style.backdropFilter = 'none';
        subCaptionText.style.boxShadow = 'none';
        subCaptionText.style.textShadow = '0 2px 4px rgba(0,0,0,0.95), 0 0 10px rgba(0,0,0,0.85), 1px 1px 1.5px rgba(0,0,0,0.95), -1px -1px 1.5px rgba(0,0,0,0.95)';
      } else if (activeSubBg === 'soft') {
        subCaptionText.style.backgroundColor = 'rgba(0,0,0,0.45)';
        subCaptionText.style.backdropFilter = 'blur(2px)';
        subCaptionText.style.boxShadow = '0 2px 10px rgba(0,0,0,0.6)';
        subCaptionText.style.textShadow = '0 1px 3px rgba(0,0,0,0.95)';
      } else {
        subCaptionText.style.backgroundColor = 'rgba(0,0,0,0.8)';
        subCaptionText.style.backdropFilter = 'blur(2px)';
        subCaptionText.style.boxShadow = '0 2px 12px rgba(0,0,0,0.85)';
        subCaptionText.style.textShadow = '0 1px 3px rgba(0,0,0,0.95)';
      }
    }
    document.querySelectorAll('.sub-color-btn').forEach(btn => {
      const active = (btn.getAttribute('data-sub-color') || '').toLowerCase() === activeSubColor.toLowerCase();
      btn.classList.toggle('ring-2', active);
      btn.classList.toggle('ring-[#E50914]', active);
      btn.classList.toggle('ring-1', !active);
      btn.classList.toggle('ring-white/30', !active);
    });
    document.querySelectorAll('.sub-bg-btn').forEach(btn => {
      const active = btn.getAttribute('data-sub-bg') === activeSubBg;
      btn.classList.toggle('bg-[#E50914]', active);
      btn.classList.toggle('bg-white/10', !active);
    });
    document.querySelectorAll('.sub-pos-btn').forEach(btn => {
      const active = btn.getAttribute('data-sub-pos') === activeSubPos;
      btn.classList.toggle('bg-[#E50914]', active);
      btn.classList.toggle('bg-white/10', !active);
    });
    syncCaptionBottomOffset(lastControlsVisible);
  };

  const updateCustomSubtitleDisplay = () => {
    if (!subCaptionBox || !subCaptionText || !videoEl || videoEl.hidden || activeSubKey === 'off') {
      if (subCaptionBox) subCaptionBox.hidden = true;
      return;
    }
    if (activeSubCues.length > 0) {
      const t = Number(videoEl.currentTime || 0) - activeSubDelaySec;
      const matched = [];
      for (let i = 0; i < activeSubCues.length; i++) {
        const c = activeSubCues[i];
        if (t >= c.start && t <= c.end) {
          matched.push(c.text);
        } else if (c.start > t + 2) {
          break;
        }
      }
      if (matched.length) {
        subCaptionText.textContent = matched.join('\n');
        subCaptionBox.hidden = false;
      } else {
        subCaptionBox.hidden = true;
      }
      return;
    }

    // Fallback mirror for multi-hundred-segment chunked HLS subtitle tracks
    if (activeHlsMirrorSubIdx >= 0 && videoEl.textTracks?.length) {
      const lines = [];
      for (let i = 0; i < videoEl.textTracks.length; i++) {
        const tr = videoEl.textTracks[i];
        if (tr.mode === 'disabled') continue;
        const active = tr.activeCues;
        if (active && active.length) {
          for (let j = 0; j < active.length; j++) {
            const raw = String(active[j]?.text || '').replace(/<\/?[^>]+>/g, '').trim();
            if (raw && !lines.includes(raw)) lines.push(raw);
          }
        }
      }
      if (lines.length) {
        subCaptionText.textContent = lines.join('\n');
        subCaptionBox.hidden = false;
      } else {
        subCaptionBox.hidden = true;
      }
      return;
    }

    subCaptionBox.hidden = true;
  };

  const syncCaptionBottomOffset = (controlsVisible) => {
    lastControlsVisible = Boolean(controlsVisible);
    if (!subCaptionBox) return;
    subCaptionBox.classList.remove('bottom-14', 'sm:bottom-16', 'bottom-3', 'sm:bottom-6', 'bottom-24', 'sm:bottom-28', 'top-12', 'sm:top-14');
    if (activeSubPos === 'top') {
      subCaptionBox.classList.add('top-12', 'sm:top-14');
    } else if (activeSubPos === 'raised') {
      subCaptionBox.classList.add('bottom-24', 'sm:bottom-28');
    } else if (controlsVisible) {
      subCaptionBox.classList.add('bottom-14', 'sm:bottom-16');
    } else {
      subCaptionBox.classList.add('bottom-3', 'sm:bottom-6');
    }
  };

  applySubtitleFontSize(activeSubSize);
  applySubtitleStyle();

  const isIOSDevice = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;

  const getWatchPosKey = () => `nova_watch_pos_${virtualId}_s${activeSeason}_e${activeEpisode}`;
  const getSavedResumeTime = () => {
    const raw = Number(localStorage.getItem(getWatchPosKey()) || 0);
    if (Number.isFinite(raw) && raw > 5) return raw;
    try {
      const map = JSON.parse(localStorage.getItem('nova_watch_progress_map_v1') || '{}');
      const rec = map[String(virtualId)];
      if (rec && Number(rec.cur) > 5 && (!hasSeasons || (Number(rec.s) === activeSeason && Number(rec.e) === activeEpisode))) {
        return Number(rec.cur);
      }
    } catch {}
    return 0;
  };
  let lastSavedPosTs = 0;
  const saveCurrentResumeTime = (force = false) => {
    if (!videoEl || videoEl.hidden) return;
    const now = Date.now();
    if (!force && now - lastSavedPosTs < 2500) return;
    lastSavedPosTs = now;
    const cur = Number(videoEl.currentTime || 0);
    const dur = Number(videoEl.duration || 0);
    if (cur > 5 && (!dur || cur < dur - 15)) {
      try { localStorage.setItem(getWatchPosKey(), String(Math.floor(cur))); } catch {}
    }
    if (cur > 3 && dur > 30 && Number.isFinite(dur)) {
      try {
        const rawMap = JSON.parse(localStorage.getItem('nova_watch_progress_map_v1') || '{}');
        const pct = Math.max(2, Math.min(99, Math.round((cur / dur) * 100)));
        rawMap[String(virtualId)] = {
          cur: Math.floor(cur),
          dur: Math.floor(dur),
          pct,
          s: hasSeasons ? activeSeason : 1,
          e: hasSeasons ? activeEpisode : 1,
          mediaType,
          updatedAt: now
        };
        const entries = Object.entries(rawMap)
          .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
          .slice(0, 45);
        localStorage.setItem('nova_watch_progress_map_v1', JSON.stringify(Object.fromEntries(entries)));
      } catch {}
    }
  };
  window.addEventListener('pagehide', () => saveCurrentResumeTime(true));

  if (playerFrameWrap) {
    playerFrameWrap.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  const errorOverlay = $('novaStreamErrorOverlay');
  const errorIcon = $('novaStreamErrorIcon');
  const errorTitleEl = $('novaStreamErrorTitle');
  const errorMsgEl = $('novaStreamErrorMsg');
  const tapToPlayOverlay = $('novaTapToPlayOverlay');

  const hideTapToPlay = () => {
    if (tapToPlayOverlay) tapToPlayOverlay.hidden = true;
  };

  const showTapToPlay = () => {
    if (tapToPlayOverlay && videoEl && !videoEl.hidden && videoEl.paused) {
      tapToPlayOverlay.hidden = false;
    }
  };

  const stopPlaybackWatchdog = () => {
    if (playbackWatchdogTimer) {
      clearInterval(playbackWatchdogTimer);
      playbackWatchdogTimer = null;
    }
  };

  // Automatically jump past non-zero PTS start offsets or tiny buffer holes that cause infinite "Buffering..." freezes
  const snapToBufferedStart = (forceNudge = false) => {
    if (!videoEl || videoEl.hidden || !videoEl.buffered || videoEl.buffered.length === 0) return false;
    try {
      const cur = Number(videoEl.currentTime || 0);
      const dur = Number(videoEl.duration || 0);
      for (let i = 0; i < videoEl.buffered.length; i++) {
        const bStart = videoEl.buffered.start(i);
        const bEnd = videoEl.buffered.end(i);
        if (cur >= bStart - 0.04 && cur < bEnd - 0.15) {
          if (forceNudge) {
            const target = Math.min(bEnd - 0.05, cur + 0.15);
            if (target > cur + 0.02) {
              videoEl.currentTime = target;
              return true;
            }
          }
          return false;
        }
      }
      const firstStart = videoEl.buffered.start(0);
      if (cur < firstStart && (firstStart - cur) < 8) {
        videoEl.currentTime = firstStart + 0.05;
        return true;
      }
      for (let i = 0; i < videoEl.buffered.length; i++) {
        const bStart = videoEl.buffered.start(i);
        if (bStart > cur && (bStart - cur) < 8) {
          videoEl.currentTime = bStart + 0.05;
          return true;
        }
      }
      if (forceNudge && (!dur || cur + 0.2 < dur)) {
        videoEl.currentTime = cur + 0.15;
        return true;
      }
    } catch {}
    return false;
  };

  if (tapToPlayOverlay) {
    tapToPlayOverlay.addEventListener('click', (e) => {
      e.stopPropagation();
      isUserManuallyPaused = false;
      hideTapToPlay();
      if (videoEl && !videoEl.hidden) {
        snapToBufferedStart(false);
        if (activeHlsInstance) {
          try { activeHlsInstance.startLoad(); } catch {}
        }
        if (videoEl.readyState < 3) showPlayerLoading('Buffering...', { mode: 'rebuffer' });
        videoEl.play().catch(() => {
          hidePlayerLoading();
          showTapToPlay();
        });
      }
    });
  }

  const hidePlayerError = () => {
    if (errorOverlay) errorOverlay.hidden = true;
  };

  const showPlayerError = (heading, msg, icon = 'movie_off') => {
    hidePlayerLoading();
    hideTapToPlay();
    if (errorIcon) errorIcon.textContent = icon;
    if (errorTitleEl) errorTitleEl.textContent = heading;
    if (errorMsgEl) errorMsgEl.textContent = msg;
    if (errorOverlay) errorOverlay.hidden = false;
  };

  // ==================== NOVA SMART MULTI-SERVER SWITCHER HUD ====================
  const NOVA_SERVER_NODES = {
    turso:     { name: 'NOVA PRIME',    short: 'PRIME',    spec: '4K Vault • Direct',  icon: 'bolt',         color: '#E50914' },
    vegaplay:  { name: 'NOVA VEGA',     short: 'VEGA',     spec: 'Hindi • EN 4K',      icon: 'language',     color: '#E50914' },
    vidrock:   { name: 'NOVA ORION',    short: 'ORION',    spec: 'Ultra 4K • CDN',     icon: 'bolt',         color: '#06b6d4' },
    castle:    { name: 'NOVA TITAN',    short: 'TITAN',    spec: 'Hindi • HD Master',  icon: 'shield',       color: '#f59e0b' },
    beta:      { name: 'NOVA HYPERION', short: 'HYPERION', spec: '4K UHD • HDR10',     icon: 'high_quality', color: '#a855f7' },
    lamda:     { name: 'NOVA APEX',     short: 'APEX',     spec: 'Direct HLS Edge',    icon: 'router',       color: '#38bdf8' },
    delta:     { name: 'NOVA PHOENIX',  short: 'PHOENIX',  spec: 'Dual Audio • HD',    icon: 'graphic_eq',   color: '#f43f5e' },
    gama:      { name: 'NOVA HELIOS',   short: 'HELIOS',   spec: 'Cinema Direct',      icon: 'movie_filter', color: '#fb923c' },
    anikage:   { name: 'NOVA NEBULA',   short: 'NEBULA',   spec: 'Anime 1080p • HD',   icon: 'auto_awesome', color: '#818cf8' },
    anime:     { name: 'NOVA SAKURA',   short: 'SAKURA',   spec: 'Anime Fast Edge',    icon: 'stream',       color: '#ec4899' },
    animesalt: { name: 'NOVA ZENITH',   short: 'ZENITH',   spec: 'Anime Hindi Dub',    icon: 'translate',    color: '#14b8a6' },
    moviebox:  { name: 'NOVA PULSE',    short: 'PULSE',    spec: 'Asia Direct Edge',   icon: 'public',       color: '#10b981' }
  };

  const getServerNodeMeta = (provKey) => {
    const k = String(provKey || '').toLowerCase();
    return NOVA_SERVER_NODES[k] || { name: 'NOVA EDGE', short: 'EDGE', spec: '4K Direct HLS', icon: 'dns', color: '#E50914' };
  };

  const shuffleList = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const scannerCardEl = $('novaServerScannerCard');
  const scannerDotEl = $('novaScannerDot');
  const scannerStepEl = $('novaScannerStep');
  const scannerActiveBoxEl = $('novaScannerActiveBox');
  const scannerSonarEl = $('novaScannerSonar');
  const scannerOrbitOuterEl = $('novaScannerOrbitOuter');
  const scannerOrbitInnerEl = $('novaScannerOrbitInner');
  const scannerIconEl = $('novaScannerIcon');
  const scannerNameEl = $('novaScannerName');
  const scannerSpecEl = $('novaScannerSpec');
  const scannerStateBadgeEl = $('novaScannerStateBadge');
  const scannerBarFillEl = $('novaScannerBarFill');
  const scannerBeamEl = $('novaScannerBeam');
  const scannerTrailEl = $('novaScannerTrail');
  const scannerSublineEl = $('novaScannerSubline');
  const miniRebufferPillEl = $('novaMiniRebufferPill');

  let activeMatchedServerName = '';
  let switcherState = {
    mode: 'hidden', // 'hidden' | 'scanner' | 'rebuffer'
    locked: false,
    queue: [],
    statusMap: new Map(), // prov -> 'pending' | 'testing' | 'failed' | 'matched'
    activeIdx: 0,
    cycleTimer: null,
    switchDelayTimer: null,
    subline: ''
  };

  const clearSwitcherTimers = () => {
    if (switcherState.cycleTimer) { clearTimeout(switcherState.cycleTimer); switcherState.cycleTimer = null; }
    if (switcherState.switchDelayTimer) { clearTimeout(switcherState.switchDelayTimer); switcherState.switchDelayTimer = null; }
  };

  const renderScannerTrail = () => {
    if (!scannerTrailEl) return;
    const html = switcherState.queue.slice(0, 5).map((prov) => {
      const m = getServerNodeMeta(prov);
      const st = switcherState.statusMap.get(prov) || 'pending';
      if (st === 'matched') {
        return `<div class="nova-trail-pill flex items-center justify-center gap-0.5 px-1 py-1 rounded-lg bg-[#46d369]/15 border border-[#46d369]/65 text-[#46d369] text-[8.5px] sm:text-[9px] font-black tracking-wide uppercase shadow-[0_0_10px_rgba(70,211,105,0.28)] min-w-0"><span class="shrink-0">✓</span><span class="truncate">${escapeHTML(m.short)}</span></div>`;
      }
      if (st === 'failed') {
        return `<div class="nova-trail-pill flex items-center justify-center gap-0.5 px-1 py-1 rounded-lg bg-white/[0.025] border border-white/[0.06] text-white/30 text-[8.5px] sm:text-[9px] font-semibold tracking-wide uppercase line-through min-w-0"><span class="truncate">${escapeHTML(m.short)}</span></div>`;
      }
      if (st === 'testing') {
        return `<div class="nova-trail-pill flex items-center justify-center gap-1 px-1 py-1 rounded-lg bg-[#E50914]/20 border border-[#E50914]/70 text-white text-[8.5px] sm:text-[9px] font-black tracking-wide uppercase shadow-[0_0_12px_rgba(229,9,20,0.32)] min-w-0"><span class="w-1.5 h-1.5 rounded-full bg-[#E50914] animate-pulse shrink-0"></span><span class="truncate">${escapeHTML(m.short)}</span></div>`;
      }
      return `<div class="nova-trail-pill flex items-center justify-center gap-0.5 px-1 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-white/45 text-[8.5px] sm:text-[9px] font-semibold tracking-wide uppercase min-w-0"><span class="truncate">${escapeHTML(m.short)}</span></div>`;
    }).join('');
    scannerTrailEl.innerHTML = html;
  };

  const renderScannerActiveNode = (prov, phase = 'testing', customBadge = '', customSub = '') => {
    const m = getServerNodeMeta(prov);
    if (scannerCardEl) {
      scannerCardEl.classList.remove('is-matched', 'is-failed', 'nova-node-fail', 'nova-node-match');
      if (phase === 'matched') scannerCardEl.classList.add('is-matched', 'nova-node-match');
      else if (phase === 'failed') scannerCardEl.classList.add('is-failed', 'nova-node-fail');
    }
    if (scannerActiveBoxEl && phase === 'testing') {
      scannerActiveBoxEl.classList.remove('nova-node-enter');
      void scannerActiveBoxEl.offsetWidth;
      scannerActiveBoxEl.classList.add('nova-node-enter');
    }
    if (scannerNameEl) scannerNameEl.textContent = m.name;
    if (scannerSpecEl) {
      scannerSpecEl.textContent = m.spec;
      scannerSpecEl.style.borderColor = phase === 'matched' ? 'rgba(70,211,105,0.4)' : 'rgba(255,255,255,0.12)';
      scannerSpecEl.style.color = phase === 'matched' ? '#86efac' : 'rgba(255,255,255,0.75)';
    }
    if (scannerIconEl) {
      scannerIconEl.textContent = phase === 'matched' ? 'check_circle' : phase === 'failed' ? 'sync' : m.icon;
      scannerIconEl.style.color = phase === 'matched' ? '#46d369' : phase === 'failed' ? '#fca5a5' : '#ffffff';
    }
    const accent = '#E50914';
    if (scannerDotEl) {
      scannerDotEl.style.backgroundColor = phase === 'matched' ? '#46d369' : phase === 'failed' ? '#f87171' : accent;
      scannerDotEl.style.boxShadow = phase === 'matched' ? '0 0 10px #46d369' : `0 0 10px ${accent}`;
    }
    if (scannerSonarEl) {
      scannerSonarEl.style.borderColor = phase === 'matched' ? 'rgba(70,211,105,0.65)' : phase === 'failed' ? 'rgba(248,113,113,0.45)' : 'rgba(229,9,20,0.48)';
    }
    if (scannerOrbitOuterEl) {
      scannerOrbitOuterEl.style.borderTopColor = phase === 'matched' ? '#46d369' : phase === 'failed' ? '#f87171' : accent;
      scannerOrbitOuterEl.style.borderRightColor = phase === 'matched' ? 'rgba(70,211,105,0.45)' : 'rgba(229,9,20,0.35)';
      scannerOrbitOuterEl.style.animationPlayState = phase === 'matched' ? 'paused' : 'running';
    }
    if (scannerOrbitInnerEl) {
      scannerOrbitInnerEl.style.borderBottomColor = phase === 'matched' ? '#46d369' : 'rgba(255,255,255,0.65)';
      scannerOrbitInnerEl.style.animationPlayState = phase === 'matched' ? 'paused' : 'running';
    }
    if (scannerStateBadgeEl) {
      const cleanStatus = (raw, fallback) => {
        const t = String(raw || '').trim();
        if (!t) return fallback;
        if (/CHECKING STREAM HASH|MATCHING STREAM HASH/i.test(t)) return 'Connecting fastest stream…';
        if (/NO MATCH|SERVER DROPPED/i.test(t)) return 'Switching to next server…';
        if (/MATCHED|STREAM LOCKED/i.test(t)) return 'Connected • Starting playback…';
        return t;
      };
      if (phase === 'matched') {
        scannerStateBadgeEl.className = 'inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-bold tracking-wide text-[#46d369]';
        scannerStateBadgeEl.textContent = cleanStatus(customBadge, 'Connected • Starting playback…');
      } else if (phase === 'failed') {
        scannerStateBadgeEl.className = 'inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-semibold tracking-wide text-red-300/90';
        scannerStateBadgeEl.textContent = cleanStatus(customBadge, 'Switching to next server…');
      } else {
        scannerStateBadgeEl.className = 'inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-semibold tracking-wide text-white/80';
        scannerStateBadgeEl.textContent = cleanStatus(customBadge, 'Connecting fastest stream…');
      }
    }
    if (scannerStepEl) {
      if (phase === 'matched') {
        scannerStepEl.textContent = '✓ READY';
        scannerStepEl.className = 'px-2 py-0.5 rounded-full bg-[#46d369]/18 border border-[#46d369]/55 text-[9.5px] sm:text-[10px] font-black tracking-wider text-[#46d369] uppercase shrink-0';
      } else {
        const idxPos = Math.max(1, switcherState.queue.indexOf(prov) + 1);
        scannerStepEl.textContent = `${idxPos} / ${switcherState.queue.length}`;
        scannerStepEl.className = 'px-2 py-0.5 rounded-full bg-white/[0.08] border border-white/10 text-[9.5px] sm:text-[10px] font-extrabold tracking-wider text-white/85 uppercase shrink-0 tabular-nums';
      }
    }
    if (scannerBarFillEl) {
      if (phase === 'matched') {
        scannerBarFillEl.style.width = '100%';
        scannerBarFillEl.style.background = 'linear-gradient(90deg, #16a34a, #46d369, #a7f3d0)';
        scannerBarFillEl.style.boxShadow = '0 0 12px rgba(70,211,105,0.65)';
      } else {
        const doneCount = Array.from(switcherState.statusMap.values()).filter(v => v === 'failed').length;
        const pct = Math.min(90, Math.max(18, Math.round(((doneCount + 0.65) / Math.max(1, switcherState.queue.length)) * 100)));
        scannerBarFillEl.style.width = `${pct}%`;
        scannerBarFillEl.style.background = phase === 'failed'
          ? 'linear-gradient(90deg, #b91c1c, #f87171)'
          : 'linear-gradient(90deg, #b80710, #E50914, #ff6b73)';
        scannerBarFillEl.style.boxShadow = '0 0 10px rgba(229,9,20,0.6)';
      }
    }
    if (scannerBeamEl) scannerBeamEl.hidden = phase === 'matched';
    if (scannerSublineEl) {
      scannerSublineEl.textContent = customSub || switcherState.subline || 'Auto-matching fastest ad-free 4K server node...';
    }
    renderScannerTrail();
  };

  const scheduleNextRandomizedSwitch = () => {
    clearSwitcherTimers();
    if (switcherState.locked || switcherState.mode !== 'scanner') return;
    const holdMs = 620 + Math.floor(Math.random() * 240);
    switcherState.cycleTimer = setTimeout(() => {
      if (switcherState.locked || switcherState.mode !== 'scanner') return;
      const curProv = switcherState.queue[switcherState.activeIdx];
      if (!curProv) return;
      // Show brief crisp "NO MATCH • SWITCHING" crimson flash before moving to next server
      switcherState.statusMap.set(curProv, 'failed');
      renderScannerActiveNode(curProv, 'failed', '✕ NO MATCH • SWITCHING...', `No hash on ${getServerNodeMeta(curProv).name} — trying next server...`);

      switcherState.switchDelayTimer = setTimeout(() => {
        if (switcherState.locked || switcherState.mode !== 'scanner') return;
        let nextIdx = switcherState.queue.findIndex((p, i) => i > switcherState.activeIdx && switcherState.statusMap.get(p) === 'pending');
        if (nextIdx < 0) {
          nextIdx = switcherState.queue.findIndex((p) => switcherState.statusMap.get(p) === 'pending');
        }
        if (nextIdx < 0) {
          // Completed a full randomized sweep while slow upstream is still resolving -> pull a fresh backup node!
          const extraPool = shuffleList(['delta', 'gama', 'moviebox', 'vegaplay', 'vidrock', 'castle', 'beta', 'lamda'])
            .filter(p => !switcherState.queue.includes(p));
          if (extraPool.length) {
            const added = extraPool[0];
            switcherState.queue = [...switcherState.queue.slice(-4), added];
            switcherState.statusMap.set(added, 'testing');
            switcherState.activeIdx = switcherState.queue.length - 1;
            renderScannerActiveNode(added, 'testing', 'SWITCHING BACKUP NODE...', `Connecting ${getServerNodeMeta(added).name}...`);
          } else {
            // Reset sweep smoothly for extended cold-start retries
            switcherState.queue = shuffleList(switcherState.queue);
            switcherState.statusMap.clear();
            switcherState.queue.forEach(p => switcherState.statusMap.set(p, 'pending'));
            switcherState.activeIdx = 0;
            const p0 = switcherState.queue[0];
            switcherState.statusMap.set(p0, 'testing');
            renderScannerActiveNode(p0, 'testing', 'DEEP SCANNING CLUSTER...', `Re-checking ${getServerNodeMeta(p0).name}...`);
          }
          scheduleNextRandomizedSwitch();
          return;
        }
        switcherState.activeIdx = nextIdx;
        const nextProv = switcherState.queue[nextIdx];
        switcherState.statusMap.set(nextProv, 'testing');
        const nextMeta = getServerNodeMeta(nextProv);
        renderScannerActiveNode(nextProv, 'testing', 'CHECKING STREAM HASH...', `Switched to ${nextMeta.name} (${nextMeta.spec})...`);
        scheduleNextRandomizedSwitch();
      }, 250);
    }, holdMs);
  };

  const startServerSwitcher = (subline = '', { isFailover = false, failedProvider = '' } = {}) => {
    clearSwitcherTimers();
    hidePlayerError();
    hideTapToPlay();
    switcherState.mode = 'scanner';
    switcherState.locked = false;
    switcherState.subline = subline || (hasSeasons
      ? `Scanning servers for Season ${activeSeason} • Episode ${activeEpisode}...`
      : 'Scanning randomized NOVA 4K server nodes...');

    const basePool = (isAnimeTitle || isAnimationTitle)
      ? ['vegaplay', 'vidrock', 'anikage', 'anime', 'castle', 'beta', 'lamda']
      : ['turso', 'vidrock', 'castle', 'vegaplay', 'beta', 'lamda', 'moviebox'];

    const shuffled = shuffleList(basePool.filter(p => p !== failedProvider)).slice(0, failedProvider ? 4 : 5);
    const queue = failedProvider ? [failedProvider, ...shuffled] : shuffled;
    switcherState.queue = queue;
    switcherState.statusMap = new Map();
    queue.forEach(p => switcherState.statusMap.set(p, 'pending'));

    if (scannerCardEl) scannerCardEl.hidden = false;
    if (miniRebufferPillEl) miniRebufferPillEl.hidden = true;
    if (loadingOverlay) {
      loadingOverlay.hidden = false;
      loadingOverlay.style.opacity = '1';
    }

    if (failedProvider && isFailover) {
      switcherState.activeIdx = 0;
      switcherState.statusMap.set(failedProvider, 'failed');
      renderScannerActiveNode(
        failedProvider,
        'failed',
        '✕ SERVER DROPPED • SWITCHING',
        `${getServerNodeMeta(failedProvider).name} failed — switching to backup node...`
      );
      switcherState.switchDelayTimer = setTimeout(() => {
        if (switcherState.locked || switcherState.mode !== 'scanner') return;
        switcherState.activeIdx = 1;
        const pNext = switcherState.queue[1] || switcherState.queue[0];
        switcherState.statusMap.set(pNext, 'testing');
        renderScannerActiveNode(pNext, 'testing', 'CONNECTING BACKUP...', `Trying ${getServerNodeMeta(pNext).name}...`);
        scheduleNextRandomizedSwitch();
      }, 320);
    } else {
      switcherState.activeIdx = 0;
      const pFirst = switcherState.queue[0];
      switcherState.statusMap.set(pFirst, 'testing');
      renderScannerActiveNode(pFirst, 'testing', 'MATCHING STREAM HASH...', `Probing ${getServerNodeMeta(pFirst).name} (${getServerNodeMeta(pFirst).spec})...`);
      scheduleNextRandomizedSwitch();
    }
  };

  let activeMatchedServerShort = 'NOVA';
  const syncEnginePillLabel = (audioLabel = '') => {
    if (!barEnginePill) return;
    const raw = String(audioLabel || '').trim().toLowerCase();
    let tag = '4K';
    if (/hindi|\bhi\b/.test(raw)) tag = 'HINDI';
    else if (/english|\ben\b/.test(raw)) tag = 'ENGLISH';
    else if (!raw && activeResolvedBundle?.hasHindi) tag = 'HINDI';
    barEnginePill.textContent = `${activeMatchedServerShort || 'NOVA'} • ${tag}`;
  };

  const lockMatchedServerNode = (provider, bundle = null, realFailedProviders = []) => {
    clearSwitcherTimers();
    const prov = String(provider || bundle?.provider || 'vidrock').toLowerCase();
    const meta = getServerNodeMeta(prov);
    activeMatchedServerName = meta.name;
    activeMatchedServerShort = meta.short || 'NOVA';
    syncEnginePillLabel(bundle?.hasHindi ? 'Hindi' : '');

    // If overlay is hidden and video is already playing, don't flash overlay needlessly
    if (!loadingOverlay) return;
    switcherState.mode = 'scanner';
    switcherState.locked = true;

    // Ensure queue includes real failed providers + winning provider cleanly
    if (!switcherState.queue.length) {
      const fillers = shuffleList(['vegaplay', 'vidrock', 'castle', 'beta', 'lamda']).filter(p => p !== prov).slice(0, 4);
      switcherState.queue = [...fillers.slice(0, 2), prov, ...fillers.slice(2)];
      switcherState.statusMap = new Map();
      switcherState.queue.forEach(p => switcherState.statusMap.set(p, 'pending'));
    }
    if (Array.isArray(realFailedProviders)) {
      realFailedProviders.forEach(fp => {
        if (fp && fp !== prov) {
          if (!switcherState.queue.includes(fp) && switcherState.queue.length < 6) {
            switcherState.queue.unshift(fp);
          }
          switcherState.statusMap.set(fp, 'failed');
        }
      });
    }
    if (!switcherState.queue.includes(prov)) {
      switcherState.queue = [...switcherState.queue.slice(0, 4), prov];
    }
    // Any previously "testing" other node becomes failed cleanly
    for (const [k, v] of switcherState.statusMap.entries()) {
      if (k !== prov && v === 'testing') switcherState.statusMap.set(k, 'failed');
    }
    switcherState.statusMap.set(prov, 'matched');
    switcherState.activeIdx = switcherState.queue.indexOf(prov);

    if (scannerCardEl) scannerCardEl.hidden = false;
    if (miniRebufferPillEl) miniRebufferPillEl.hidden = true;
    loadingOverlay.hidden = false;
    loadingOverlay.style.opacity = '1';

    const matchBadge = bundle?.hasHindi
      ? '✓ MATCHED • HINDI AUDIO LOCKED'
      : '✓ MATCHED • 4K STREAM LOCKED';
    const matchSub = `Connected to ${meta.name} (${meta.spec}) • Starting playback...`;
    renderScannerActiveNode(prov, 'matched', matchBadge, matchSub);
  };

  // Subscribe to REAL provider switch/fail/match events emitted by assets/tmdb.js!
  subscribeStreamSwitchEvents((evt) => {
    if (!evt) return;
    const expectedKey = `${mediaType}:${tmdbId}:${activeSeason}:${activeEpisode}`;
    if (evt.titleKey && evt.titleKey !== expectedKey) return;
    if (switcherState.mode !== 'scanner' || switcherState.locked) return;

    if (evt.type === 'fail' && evt.provider) {
      if (switcherState.queue.includes(evt.provider)) {
        switcherState.statusMap.set(evt.provider, 'failed');
        renderScannerTrail();
      }
    } else if (evt.type === 'match' && evt.provider) {
      lockMatchedServerNode(evt.provider, evt.bundle, evt.failedProviders || []);
    }
  });

  const showPlayerLoading = (msg = 'Loading NOVA Custom Stream...', opts = {}) => {
    hidePlayerError();
    hideTapToPlay();
    const mode = opts?.mode || (/buffering/i.test(String(msg || '')) ? 'rebuffer' : 'scanner');
    if (mode === 'rebuffer') {
      // Mid-playback seek / network rebuffer: keep ultra-minimal sleek glass pill!
      // Never replace the active or green-locked scanner card before frame 1 has actually played!
      if (switcherState.mode === 'scanner' && (!switcherState.locked || !hasPlayedCurrentMount)) return;
      clearSwitcherTimers();
      switcherState.mode = 'rebuffer';
      if (scannerCardEl) scannerCardEl.hidden = true;
      if (miniRebufferPillEl) miniRebufferPillEl.hidden = false;
      if (loadingText) {
        loadingText.textContent = activeMatchedServerName ? `${activeMatchedServerName} • Buffering` : msg;
      }
      if (loadingOverlay) {
        loadingOverlay.hidden = false;
        loadingOverlay.style.opacity = '1';
      }
      return;
    }
    // Scanner mode: if already locked on the matched server waiting for first video frame, just update subline
    if (switcherState.mode === 'scanner' && switcherState.locked && !opts?.forceRestart) {
      if (scannerSublineEl && msg) scannerSublineEl.textContent = msg;
      if (loadingOverlay) {
        loadingOverlay.hidden = false;
        loadingOverlay.style.opacity = '1';
      }
      return;
    }
    startServerSwitcher(msg, opts);
  };

  const hidePlayerLoading = () => {
    clearSwitcherTimers();
    switcherState.mode = 'hidden';
    switcherState.locked = false;
    if (!loadingOverlay || loadingOverlay.hidden) return;
    loadingOverlay.style.opacity = '0';
    setTimeout(() => {
      if (loadingOverlay && loadingOverlay.style.opacity === '0') loadingOverlay.hidden = true;
    }, 280);
  };

  let nativeAudioTrackCleanup = null;

  const destroyActiveHlsAndTracks = () => {
    stopPlaybackWatchdog();
    isUserManuallyPaused = false;
    if (nativeAudioTrackCleanup) {
      try { nativeAudioTrackCleanup(); } catch {}
      nativeAudioTrackCleanup = null;
    }
    if (activeHlsInstance) {
      try { activeHlsInstance.destroy(); } catch {}
      activeHlsInstance = null;
    }
    if (videoEl) {
      try { videoEl.pause(); } catch {}
      videoEl.querySelectorAll('track').forEach(tr => tr.remove());
      videoEl.removeAttribute('src');
      try { videoEl.load(); } catch {}
    }
    if (subCaptionBox) subCaptionBox.hidden = true;
    activeBlobTrackUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch {} });
    activeBlobTrackUrls = [];
  };

  // ==================== CONTROLS AUTO-HIDE, LOCK, ASPECT, PIP, BOOST, SLEEP, SKIP & UP NEXT ====================
  const showControlsTemporarily = () => {
    if (isPlayerLocked) return;
    if (!customControlBar || customControlBar.hidden) return;
    customControlBar.classList.remove('nova-controls-auto-hidden');
    syncCaptionBottomOffset(true);
    if (topBrandEl) topBrandEl.style.opacity = '1';
    if (topActionsEl) {
      topActionsEl.style.opacity = '1';
      topActionsEl.style.pointerEvents = 'auto';
    }
    if (playerFrameWrap) playerFrameWrap.classList.remove('nova-cursor-hidden');
    clearTimeout(controlsHideTimer);
    const anyOverlayOpen = (epDrawerEl && !epDrawerEl.hidden) || (audioSubsModal && !audioSubsModal.hidden);
    if (videoEl && !videoEl.paused && !anyOverlayOpen && (!barSettingsMenu || barSettingsMenu.hidden) && (!barVolPopup || barVolPopup.hidden)) {
      controlsHideTimer = setTimeout(() => {
        const stillClosed = (!epDrawerEl || epDrawerEl.hidden) && (!audioSubsModal || audioSubsModal.hidden) && (!barSettingsMenu || barSettingsMenu.hidden) && (!barVolPopup || barVolPopup.hidden);
        if (videoEl && !videoEl.paused && stillClosed && !isPlayerLocked) {
          customControlBar.classList.add('nova-controls-auto-hidden');
          syncCaptionBottomOffset(false);
          if (topBrandEl) topBrandEl.style.opacity = '0';
          if (topActionsEl) {
            topActionsEl.style.opacity = '0';
            topActionsEl.style.pointerEvents = 'none';
          }
          if (playerFrameWrap) playerFrameWrap.classList.add('nova-cursor-hidden');
        }
      }, 2800);
    }
  };

  const hideControlsImmediately = () => {
    if (isPlayerLocked) return;
    if (!customControlBar || customControlBar.hidden) return;
    if (videoEl && videoEl.paused) return;
    clearTimeout(controlsHideTimer);
    customControlBar.classList.add('nova-controls-auto-hidden');
    syncCaptionBottomOffset(false);
    if (topBrandEl) topBrandEl.style.opacity = '0';
    if (topActionsEl) {
      topActionsEl.style.opacity = '0';
      topActionsEl.style.pointerEvents = 'none';
    }
    if (playerFrameWrap) playerFrameWrap.classList.add('nova-cursor-hidden');
  };

  // 1. SCREEN LOCK (Prevent Accidental Touches in Fullscreen / Mobile)
  const revealUnlockPillTemporarily = () => {
    if (!unlockPillBtn) return;
    unlockPillBtn.style.opacity = '1';
    unlockPillBtn.style.pointerEvents = 'auto';
    clearTimeout(unlockPillHideTimer);
    unlockPillHideTimer = setTimeout(() => {
      if (isPlayerLocked && unlockPillBtn) {
        unlockPillBtn.style.opacity = '0';
        unlockPillBtn.style.pointerEvents = 'none';
      }
    }, 3200);
  };

  const setPlayerLocked = (locked) => {
    isPlayerLocked = Boolean(locked);
    if (isPlayerLocked) {
      if (barSettingsMenu) barSettingsMenu.hidden = true;
      if (barVolPopup) barVolPopup.hidden = true;
      if (epDrawerEl) epDrawerEl.hidden = true;
      if (audioSubsModal) audioSubsModal.hidden = true;
      if (customControlBar) customControlBar.classList.add('nova-controls-auto-hidden');
      if (topBrandEl) topBrandEl.style.opacity = '0';
      if (topActionsEl) {
        topActionsEl.style.opacity = '0';
        topActionsEl.style.pointerEvents = 'none';
      }
      if (skipIntroBtn) skipIntroBtn.hidden = true;
      syncCaptionBottomOffset(false);
      if (lockOverlay) lockOverlay.hidden = false;
      revealUnlockPillTemporarily();
    } else {
      clearTimeout(unlockPillHideTimer);
      if (lockOverlay) lockOverlay.hidden = true;
      showControlsTemporarily();
      showPlayerToast('Screen Unlocked', 'lock_open');
    }
  };

  if (topLockBtn) {
    topLockBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setPlayerLocked(true);
    });
  }
  if (lockOverlay) {
    lockOverlay.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target === unlockPillBtn || unlockPillBtn?.contains(e.target)) return;
      revealUnlockPillTemporarily();
    });
  }
  if (unlockPillBtn) {
    unlockPillBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setPlayerLocked(false);
    });
  }

  // 2. ASPECT RATIO / ZOOM FIT (Fit / Fill / 128% Zoom + 2-Finger Pinch-to-Zoom)
  const ASPECT_LABELS = { fit: 'Fit', fill: 'Fill', zoom: 'Zoom' };
  const applyAspectMode = (mode, announce = false) => {
    activeAspectMode = ['fit', 'fill', 'zoom'].includes(mode) ? mode : 'fit';
    try { localStorage.setItem('nova_aspect_mode_v1', activeAspectMode); } catch {}
    if (videoEl) {
      videoEl.classList.remove('object-contain', 'object-cover');
      if (activeAspectMode === 'fill') {
        videoEl.classList.add('object-cover');
        videoEl.style.objectFit = 'cover';
        videoEl.style.transform = '';
      } else if (activeAspectMode === 'zoom') {
        videoEl.classList.add('object-cover');
        videoEl.style.objectFit = 'cover';
        videoEl.style.transform = 'scale(1.28)';
      } else {
        videoEl.classList.add('object-contain');
        videoEl.style.objectFit = 'contain';
        videoEl.style.transform = '';
      }
    }
    const shortLbl = ASPECT_LABELS[activeAspectMode] || 'Fit';
    if (topAspectLabel) topAspectLabel.textContent = shortLbl;
    if ($('settingsAspectSummary')) $('settingsAspectSummary').textContent = shortLbl;
    $('barAspectOptionsList')?.querySelectorAll('[data-aspect-val]').forEach(b => {
      const act = b.getAttribute('data-aspect-val') === activeAspectMode;
      b.className = act
        ? 'aspect-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer'
        : 'aspect-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer';
      b.querySelector('.a-check')?.classList.toggle('hidden', !act);
    });
    if (announce) {
      const msg = activeAspectMode === 'fill'
        ? 'Screen: Fill (Edge-to-Edge)'
        : activeAspectMode === 'zoom'
          ? 'Screen: Zoom (128%)'
          : 'Screen: Fit (Original)';
      showPlayerToast(msg, 'aspect_ratio');
    }
  };
  applyAspectMode(activeAspectMode, false);

  if (topAspectBtn) {
    topAspectBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const order = ['fit', 'fill', 'zoom'];
      const next = order[(order.indexOf(activeAspectMode) + 1) % order.length];
      applyAspectMode(next, true);
      showControlsTemporarily();
    });
  }
  $('barAspectOptionsList')?.querySelectorAll('[data-aspect-val]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyAspectMode(btn.getAttribute('data-aspect-val') || 'fit', true);
      if (barSettingsMenu) barSettingsMenu.hidden = true;
    });
  });

  // 3. PICTURE-IN-PICTURE (PiP) MINI PLAYER (Chrome / Edge / Android + iOS/macOS Safari)
  const canUseStandardPiP = Boolean(document.pictureInPictureEnabled && videoEl && typeof videoEl.requestPictureInPicture === 'function');
  const canUseWebkitPiP = Boolean(videoEl && typeof videoEl.webkitSetPresentationMode === 'function' && (!videoEl.webkitSupportsPresentationMode || videoEl.webkitSupportsPresentationMode('picture-in-picture')));
  if (topPipBtn && !canUseStandardPiP && !canUseWebkitPiP) {
    topPipBtn.hidden = true;
  }
  const togglePlayerPiP = async () => {
    if (!videoEl || videoEl.hidden) return;
    try {
      if (canUseStandardPiP) {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          await videoEl.requestPictureInPicture();
          showPlayerToast('Mini Player (PiP) Active', 'picture_in_picture_alt');
        }
        return;
      }
      if (canUseWebkitPiP) {
        const nextMode = videoEl.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
        videoEl.webkitSetPresentationMode(nextMode);
        if (nextMode === 'picture-in-picture') showPlayerToast('Mini Player (PiP) Active', 'picture_in_picture_alt');
      }
    } catch {
      showPlayerToast('PiP unavailable on this video', 'picture_in_picture_alt');
    }
  };
  if (topPipBtn) {
    topPipBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePlayerPiP();
    });
  }

  // 4. VOLUME BOOSTER (100% -> 200% Lazy Web Audio API Gain + Limiter Compressor)
  const applyVolumeBoostPct = async (pct) => {
    const targetPct = Math.max(100, Math.min(200, Number(pct) || 100));
    if (targetPct > 100 && !boostSourceAttached && videoEl) {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) throw new Error('WebAudio unsupported');
        boostAudioCtx = new AudioCtx();
        const srcNode = boostAudioCtx.createMediaElementSource(videoEl);
        const comp = boostAudioCtx.createDynamicsCompressor();
        comp.threshold.value = -10;
        comp.knee.value = 18;
        comp.ratio.value = 6;
        comp.attack.value = 0.005;
        comp.release.value = 0.15;
        boostGainNode = boostAudioCtx.createGain();
        boostGainNode.gain.value = targetPct / 100;
        srcNode.connect(boostGainNode);
        boostGainNode.connect(comp);
        comp.connect(boostAudioCtx.destination);
        boostSourceAttached = true;
      } catch (err) {
        console.warn('[NOVA Audio Boost] Fallback:', err);
        showPlayerToast('Boost unsupported on this browser', 'campaign');
        return;
      }
    }
    if (boostAudioCtx && boostAudioCtx.state === 'suspended') {
      try { await boostAudioCtx.resume(); } catch {}
    }
    if (boostGainNode) {
      try { boostGainNode.gain.setTargetAtTime(targetPct / 100, boostAudioCtx.currentTime, 0.03); } catch {
        boostGainNode.gain.value = targetPct / 100;
      }
    }
    activeVolumeBoostPct = targetPct;
    if ($('settingsBoostSummary')) $('settingsBoostSummary').textContent = `${targetPct}%`;
    $('barBoostOptionsList')?.querySelectorAll('[data-boost-val]').forEach(b => {
      const act = Number(b.getAttribute('data-boost-val')) === targetPct;
      b.className = act
        ? 'boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer'
        : 'boost-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer';
      b.querySelector('.b-check')?.classList.toggle('hidden', !act);
    });
    showPlayerToast(targetPct > 100 ? `Volume Boost: ${targetPct}%` : 'Volume Boost: Off (100%)', 'campaign');
  };
  $('barBoostOptionsList')?.querySelectorAll('[data-boost-val]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyVolumeBoostPct(Number(btn.getAttribute('data-boost-val') || 100));
      if (barSettingsMenu) barSettingsMenu.hidden = true;
    });
  });

  // 5. SLEEP TIMER (15 / 30 / 45 / 60 min or End of Episode)
  const syncSleepTimerUI = () => {
    const sum = $('settingsSleepSummary');
    if (sum) {
      if (sleepTimerMode === 'off') sum.textContent = 'Off';
      else if (sleepTimerMode === 'end') sum.textContent = 'End Ep';
      else {
        const minsLeft = Math.max(1, Math.ceil((sleepTimerDeadline - Date.now()) / 60000));
        sum.textContent = `${minsLeft}m`;
      }
    }
    $('barSleepOptionsList')?.querySelectorAll('[data-sleep-val]').forEach(b => {
      const act = String(b.getAttribute('data-sleep-val')) === String(sleepTimerMode);
      b.className = act
        ? 'sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer'
        : 'sleep-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer';
      b.querySelector('.sl-check')?.classList.toggle('hidden', !act);
    });
  };
  const triggerSleepPauseNow = () => {
    sleepTimerMode = 'off';
    sleepTimerDeadline = 0;
    if (sleepTimerInterval) { clearInterval(sleepTimerInterval); sleepTimerInterval = null; }
    syncSleepTimerUI();
    if (videoEl && !videoEl.paused) {
      isUserManuallyPaused = true;
      try { videoEl.pause(); } catch {}
    }
    showPlayerToast('Sleep Timer: Playback Paused', 'bedtime');
  };
  const setSleepTimer = (val) => {
    if (sleepTimerInterval) { clearInterval(sleepTimerInterval); sleepTimerInterval = null; }
    sleepTimerMode = String(val || 'off');
    sleepTimerDeadline = 0;
    if (sleepTimerMode === 'off') {
      syncSleepTimerUI();
      showPlayerToast('Sleep Timer: Off', 'bedtime');
      return;
    }
    if (sleepTimerMode === 'end') {
      syncSleepTimerUI();
      showPlayerToast('Sleep Timer: End of Episode', 'bedtime');
      return;
    }
    const mins = Number(sleepTimerMode);
    if (mins > 0) {
      sleepTimerDeadline = Date.now() + mins * 60 * 1000;
      syncSleepTimerUI();
      showPlayerToast(`Sleep Timer: ${mins} min`, 'bedtime');
      sleepTimerInterval = setInterval(() => {
        if (Date.now() >= sleepTimerDeadline) {
          triggerSleepPauseNow();
        } else {
          syncSleepTimerUI();
        }
      }, 15000);
    }
  };
  $('barSleepOptionsList')?.querySelectorAll('[data-sleep-val]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setSleepTimer(btn.getAttribute('data-sleep-val') || 'off');
      if (barSettingsMenu) barSettingsMenu.hidden = true;
    });
  });

  // 6. SKIP INTRO (+85s Anime / +30s TV Series) + NETFLIX AUTO-NEXT EPISODE COUNTDOWN & PRE-WARM
  const computePrevEpisodeInfo = () => {
    if (!hasSeasons) return null;
    const curEps = seasonEpisodesCache.get(activeSeason) || loadedSeasonEpisodes || [];
    const curIdx = curEps.findIndex(ep => Number(ep.episode_number) === Number(activeEpisode));
    if (curIdx > 0) {
      const prevEp = curEps[curIdx - 1];
      return { season: activeSeason, episode: Number(prevEp.episode_number) };
    }
    if (activeEpisode > 1) {
      return { season: activeSeason, episode: activeEpisode - 1 };
    }
    const curSeasonIdx = validSeasons.findIndex(s => Number(s.season_number) === Number(activeSeason));
    if (curSeasonIdx > 0) {
      const prevSeasonObj = validSeasons[curSeasonIdx - 1];
      const prevSeasonNum = Number(prevSeasonObj.season_number);
      const cachedPrev = seasonEpisodesCache.get(prevSeasonNum);
      const lastEp = cachedPrev && cachedPrev.length
        ? Number(cachedPrev[cachedPrev.length - 1].episode_number)
        : Math.max(1, Number(prevSeasonObj.episode_count || 1));
      return { season: prevSeasonNum, episode: lastEp };
    }
    return null;
  };

  const computeNextEpisodeInfo = () => {
    if (!hasSeasons) return null;
    const curEps = seasonEpisodesCache.get(activeSeason) || loadedSeasonEpisodes || [];
    const nextInSeason = curEps.find(ep => Number(ep.episode_number) === activeEpisode + 1);
    if (nextInSeason) {
      return {
        season: activeSeason,
        episode: activeEpisode + 1,
        title: nextInSeason.name || `Episode ${activeEpisode + 1}`,
        still: IMG.still(nextInSeason.still_path, 'w500') || previewStillUrl
      };
    }
    const curSeasonIdx = validSeasons.findIndex(s => Number(s.season_number) === Number(activeSeason));
    if (curSeasonIdx >= 0 && curSeasonIdx + 1 < validSeasons.length) {
      const nextSeasonObj = validSeasons[curSeasonIdx + 1];
      return {
        season: Number(nextSeasonObj.season_number),
        episode: 1,
        title: `${nextSeasonObj.name || `Season ${nextSeasonObj.season_number}`} • Episode 1`,
        still: previewStillUrl
      };
    }
    return null;
  };

  const hideUpNextCard = () => {
    if (upNextCountdownTimer) { clearInterval(upNextCountdownTimer); upNextCountdownTimer = null; }
    if (upNextCard) upNextCard.hidden = true;
    upNextTarget = null;
  };

  const playUpNextNow = () => {
    const tgt = upNextTarget || computeNextEpisodeInfo();
    hideUpNextCard();
    if (!tgt || !switchToEpisodeFn) return;
    switchToEpisodeFn(tgt.season, tgt.episode);
  };

  if (upNextPlayBtn) {
    upNextPlayBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      playUpNextNow();
    });
  }
  if (upNextCancelBtn) {
    upNextCancelBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      upNextCanceledKey = `${activeSeason}:${activeEpisode}`;
      hideUpNextCard();
    });
  }

  const updateUpNextAndSkipIntro = (cur, dur) => {
    if (!hasSeasons || trailerMode || !videoEl || videoEl.hidden || isPlayerLocked) {
      if (skipIntroBtn) skipIntroBtn.hidden = true;
      return;
    }
    const epTagKey = `${activeSeason}:${activeEpisode}`;
    // Skip Intro floating pill (visible 5s..270s unless already clicked for this episode)
    if (skipIntroBtn) {
      const showSkip = cur >= 5 && cur <= 270 && skipIntroDismissedKey !== epTagKey && (!upNextCard || upNextCard.hidden);
      if (showSkip) {
        const jumpSec = isAnimeTitle ? 85 : 30;
        if (skipIntroLabel) skipIntroLabel.textContent = `Skip Intro (+${jumpSec}s)`;
        skipIntroBtn.hidden = false;
      } else {
        skipIntroBtn.hidden = true;
      }
    }

    if (!(dur > 60) || !Number.isFinite(dur)) return;
    const rem = dur - cur;

    // Background pre-warm next episode 45s before credits finish!
    if (rem <= 45 && rem > 1 && upNextPrewarmedKey !== epTagKey) {
      const nextInfo = computeNextEpisodeInfo();
      if (nextInfo) {
        upNextPrewarmedKey = epTagKey;
        const qs = new URLSearchParams({
          type: 'tv',
          id: String(tmdbId),
          s: String(nextInfo.season),
          e: String(nextInfo.episode),
          title: String(title || '').slice(0, 120),
          year: String(releaseYear || '').slice(0, 8),
          origLang: origMovieLang || ''
        });
        if (isAnimeTitle) qs.set('isAnime', '1');
        if (isAnimationTitle) qs.set('isAnimation', '1');
        fetch(`/api/prewarm-stream?${qs.toString()}`).catch(() => {});
      }
    }

    // Netflix Auto-Play Next Episode Card when <= 15s remaining (skip if Sleep Timer = End of Episode!)
    if (rem <= 15 && rem > 0.2 && sleepTimerMode !== 'end' && upNextCanceledKey !== epTagKey) {
      const nextInfo = computeNextEpisodeInfo();
      if (nextInfo && upNextCard) {
        upNextTarget = nextInfo;
        if (upNextThumb && upNextThumb.src !== nextInfo.still) upNextThumb.src = nextInfo.still;
        if (upNextTag) upNextTag.textContent = `UP NEXT • S${nextInfo.season}:E${nextInfo.episode}`;
        if (upNextTitle) upNextTitle.textContent = nextInfo.title;
        if (upNextSec) upNextSec.textContent = `${Math.max(1, Math.ceil(rem))}s`;
        if (upNextProgress) upNextProgress.style.width = `${Math.max(0, Math.min(100, (rem / 15) * 100))}%`;
        upNextCard.hidden = false;
      }
    } else if (rem > 16 && upNextCard && !upNextCard.hidden) {
      hideUpNextCard();
    }
  };

  if (skipIntroBtn) {
    skipIntroBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const jumpSec = isAnimeTitle ? 85 : 30;
      skipIntroDismissedKey = `${activeSeason}:${activeEpisode}`;
      skipIntroBtn.hidden = true;
      seekBySeconds(jumpSec);
      showPlayerToast(`Skipped Intro (+${jumpSec}s)`, 'skip_next');
    });
  }

  if (playerFrameWrap) {
    let lastTouchEventTs = 0;
    playerFrameWrap.addEventListener('touchstart', (e) => {
      lastTouchEventTs = Date.now();
      if (e.target === videoEl) return;
      showControlsTemporarily();
    }, { passive: true });
    playerFrameWrap.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') lastTouchEventTs = Date.now();
      if (e.target === videoEl) return;
      showControlsTemporarily();
    }, { passive: true });
    playerFrameWrap.addEventListener('mousemove', () => {
      if (Date.now() - lastTouchEventTs < 800) return;
      showControlsTemporarily();
    }, { passive: true });
    playerFrameWrap.addEventListener('mouseleave', () => {
      const modalsClosed = (!barSettingsMenu || barSettingsMenu.hidden) && (!epDrawerEl || epDrawerEl.hidden) && (!audioSubsModal || audioSubsModal.hidden);
      if (videoEl && !videoEl.paused && customControlBar && !customControlBar.hidden && modalsClosed) {
        customControlBar.classList.add('nova-controls-auto-hidden');
        if (topBrandEl) topBrandEl.style.opacity = '0';
        if (topActionsEl) {
          topActionsEl.style.opacity = '0';
          topActionsEl.style.pointerEvents = 'none';
        }
      }
    });
  }

  const isPlayerInFullscreenMode = () => {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    return Boolean(
      fsEl === playerFrameWrap ||
      (fsEl && playerFrameWrap && fsEl.contains(playerFrameWrap)) ||
      playerFrameWrap?.classList.contains('nova-rotated-landscape') ||
      playerFrameWrap?.classList.contains('nova-fullscreen-flat')
    );
  };

  const syncFullscreenIcon = () => {
    if (barFullIcon) {
      barFullIcon.textContent = isPlayerInFullscreenMode() ? 'fullscreen_exit' : 'fullscreen';
    }
  };

  let savedFsScrollY = 0;

  const syncCssFullscreenViewport = () => {
    if (!playerFrameWrap) return;
    const isRotated = playerFrameWrap.classList.contains('nova-rotated-landscape');
    const isFlat = playerFrameWrap.classList.contains('nova-fullscreen-flat');
    if (!isRotated && !isFlat) return;
    const isStandalonePwa = Boolean(
      window.navigator.standalone === true ||
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches
    );
    const isIOSPhone = /iPhone|iPod/i.test(navigator.userAgent || '');
    const vv = window.visualViewport;
    let vw = Math.round(vv ? vv.width : window.innerWidth);
    let vh = Math.round(vv ? vv.height : window.innerHeight);
    let offTop = Math.round(vv ? vv.offsetTop : 0);
    let offLeft = Math.round(vv ? vv.offsetLeft : 0);
    if (isStandalonePwa) {
      // On iOS standalone PWA (viewport-fit=cover), visualViewport.height often excludes
      // the bottom home-indicator safe area (~34-44px), causing a clipped black gap even in Fill/Zoom.
      const docW = Math.round(document.documentElement?.clientWidth || 0);
      const docH = Math.round(document.documentElement?.clientHeight || 0);
      vw = Math.max(vw, Math.round(window.innerWidth || 0), docW);
      vh = Math.max(vh, Math.round(window.innerHeight || 0), docH);
      if (isIOSPhone && window.screen?.width && window.screen?.height) {
        const sMin = Math.min(window.screen.width, window.screen.height);
        const sMax = Math.max(window.screen.width, window.screen.height);
        if (vh >= vw) {
          vw = Math.max(vw, sMin);
          vh = Math.max(vh, sMax);
        } else {
          vw = Math.max(vw, sMax);
          vh = Math.max(vh, sMin);
        }
      }
      offTop = 0;
      offLeft = 0;
    }
    playerFrameWrap.style.setProperty('--nova-fs-w', `${vw}px`);
    playerFrameWrap.style.setProperty('--nova-fs-h', `${vh}px`);
    playerFrameWrap.style.setProperty('--nova-fs-top', `${offTop}px`);
    playerFrameWrap.style.setProperty('--nova-fs-left', `${offLeft}px`);
    if (vw >= vh) {
      playerFrameWrap.classList.remove('nova-rotated-landscape');
      playerFrameWrap.classList.add('nova-fullscreen-flat');
    } else {
      playerFrameWrap.classList.remove('nova-fullscreen-flat');
      playerFrameWrap.classList.add('nova-rotated-landscape');
    }
  };

  // iOS Pure Fullscreen button (uses Apple native AVPlayer fullscreen to hide time/wifi/battery status bar)
  const topNativeFsBtn = $('topNativeFsBtn');
  const canUseIOSNativeFs = Boolean(
    videoEl &&
    typeof videoEl.webkitEnterFullscreen === 'function' &&
    (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
  );
  if (topNativeFsBtn && canUseIOSNativeFs) {
    topNativeFsBtn.hidden = false;
    topNativeFsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!videoEl || videoEl.hidden) return;
      try {
        if (playerFrameWrap?.classList.contains('nova-rotated-landscape') || playerFrameWrap?.classList.contains('nova-fullscreen-flat')) {
          exitCssFullscreenState();
        }
        videoEl.webkitEnterFullscreen();
      } catch {
        showPlayerToast('Native Fullscreen unavailable on this video', 'open_in_full');
      }
    });
  }

  const exitCssFullscreenState = () => {
    if (!playerFrameWrap) return;
    playerFrameWrap.classList.remove('nova-rotated-landscape', 'nova-fullscreen-flat');
    playerFrameWrap.style.removeProperty('--nova-fs-w');
    playerFrameWrap.style.removeProperty('--nova-fs-h');
    playerFrameWrap.style.removeProperty('--nova-fs-top');
    playerFrameWrap.style.removeProperty('--nova-fs-left');
    document.documentElement.classList.remove('nova-fs-active');
    document.body.classList.remove('nova-fs-active');
    document.documentElement.style.overflow = '';
    document.body.style.overflow = '';
    if (savedFsScrollY > 0) {
      try { window.scrollTo(0, savedFsScrollY); } catch {}
      savedFsScrollY = 0;
    }
    syncFullscreenIcon();
  };

  window.addEventListener('resize', syncCssFullscreenViewport);
  window.addEventListener('orientationchange', () => setTimeout(syncCssFullscreenViewport, 120));
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncCssFullscreenViewport);
    window.visualViewport.addEventListener('scroll', syncCssFullscreenViewport);
  }
  let isNativeFsOwned = false;
  let lastFsAttemptTs = 0;

  const enterCssFullscreenState = (preferRotated) => {
    if (!playerFrameWrap) return;
    isNativeFsOwned = false;
    try { window.scrollTo(0, 0); } catch {}
    document.documentElement.classList.add('nova-fs-active');
    document.body.classList.add('nova-fs-active');
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    const vv = window.visualViewport;
    const vw = vv ? vv.width : window.innerWidth;
    const vh = vv ? vv.height : window.innerHeight;
    const shouldRotate = typeof preferRotated === 'boolean' ? preferRotated : (vw < 900 && vh > vw);
    playerFrameWrap.classList.remove('nova-rotated-landscape', 'nova-fullscreen-flat');
    playerFrameWrap.classList.add(shouldRotate ? 'nova-rotated-landscape' : 'nova-fullscreen-flat');
    syncCssFullscreenViewport();
    setTimeout(syncCssFullscreenViewport, 120);
    setTimeout(syncCssFullscreenViewport, 350);
    syncFullscreenIcon();
    showControlsTemporarily();
  };

  const onNativeFullscreenChange = () => {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      isNativeFsOwned = true;
      syncFullscreenIcon();
      return;
    }
    if (isNativeFsOwned) {
      isNativeFsOwned = false;
      try { screen.orientation?.unlock?.(); } catch {}
      // If a browser/WebView immediately cancelled native fullscreen right after clicking (<500ms),
      // keep the user in CSS fullscreen instead of abruptly closing fullscreen.
      if (Date.now() - lastFsAttemptTs < 500) {
        enterCssFullscreenState();
        return;
      }
      exitCssFullscreenState();
    }
    syncFullscreenIcon();
  };
  document.addEventListener('fullscreenchange', onNativeFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onNativeFullscreenChange);

  const toggleWrapperFullscreen = async () => {
    if (!playerFrameWrap) return;
    if (isPlayerInFullscreenMode()) {
      isNativeFsOwned = false;
      lastFsAttemptTs = 0;
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        try {
          await Promise.race([
            document.exitFullscreen().catch(() => {}),
            new Promise((r) => setTimeout(r, 200))
          ]);
        } catch {}
      } else if (document.webkitFullscreenElement) {
        try { document.webkitExitFullscreen?.(); } catch {}
      }
      exitCssFullscreenState();
      return;
    }

    savedFsScrollY = window.scrollY || 0;
    lastFsAttemptTs = Date.now();
    const vv = window.visualViewport;
    const vw = vv ? vv.width : window.innerWidth;
    const vh = vv ? vv.height : window.innerHeight;
    const isMobilePortrait = vw < 900 && vh > vw;
    const applyPortraitRotatedIfStillPortrait = () => {
      if (!isPlayerInFullscreenMode()) return;
      const curW = window.visualViewport ? window.visualViewport.width : window.innerWidth;
      const curH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      if (curH > curW) {
        document.documentElement.classList.add('nova-fs-active');
        document.body.classList.add('nova-fs-active');
        playerFrameWrap.classList.add('nova-rotated-landscape');
        syncCssFullscreenViewport();
      }
    };
    try {
      const reqFs = playerFrameWrap.requestFullscreen || playerFrameWrap.webkitRequestFullscreen;
      if (typeof reqFs === 'function') {
        const fsRes = reqFs.call(playerFrameWrap);
        if (fsRes && typeof fsRes.then === 'function') {
          await Promise.race([
            fsRes.catch(() => {}),
            new Promise((r) => setTimeout(r, 220))
          ]);
        }
        const enteredNativeFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
        if (enteredNativeFs) {
          isNativeFsOwned = true;
          if (isMobilePortrait) {
            let lockedLandscape = false;
            if (screen.orientation && typeof screen.orientation.lock === 'function') {
              try {
                await Promise.race([
                  screen.orientation.lock('landscape').then(() => { lockedLandscape = true; }).catch(() => {}),
                  new Promise((r) => setTimeout(r, 250))
                ]);
              } catch {}
            }
            if (!lockedLandscape) {
              applyPortraitRotatedIfStillPortrait();
            } else {
              setTimeout(applyPortraitRotatedIfStillPortrait, 220);
            }
          }
          syncFullscreenIcon();
          showControlsTemporarily();
          return;
        }
      }
    } catch {}

    // Fallback CSS fullscreen (iOS Safari / WebView) — hides header/nav and sizes to exact visualViewport
    enterCssFullscreenState(isMobilePortrait);
  };

  if (barFullBtn) barFullBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleWrapperFullscreen(); });
  if ($('stageFullscreenBtn')) $('stageFullscreenBtn').addEventListener('click', () => toggleWrapperFullscreen());

  // ==================== PLAY / PAUSE / SEEK / RIPPLE / VOLUME / 2X HOLD ====================
  const triggerSeekRipple = (dirSeconds) => {
    const isLeft = dirSeconds < 0;
    const el = $(isLeft ? 'seekRippleLeft' : 'seekRippleRight');
    const other = $(isLeft ? 'seekRippleRight' : 'seekRippleLeft');
    const txt = $(isLeft ? 'seekRippleLeftText' : 'seekRippleRightText');
    if (!el) return;
    if (other) {
      other.classList.remove('active', 'pulse-hit');
      other.__accSec = 0;
    }
    el.__accSec = (el.classList.contains('active') ? (el.__accSec || 0) : 0) + Math.abs(dirSeconds);
    if (txt) txt.textContent = `${el.__accSec} seconds`;
    el.classList.remove('pulse-hit');
    void el.offsetWidth;
    el.classList.add('active', 'pulse-hit');
    clearTimeout(el.__hideTimer);
    el.__hideTimer = setTimeout(() => {
      el.classList.remove('active', 'pulse-hit');
      el.__accSec = 0;
    }, 680);
  };

  const togglePlayPause = () => {
    if (!videoEl || videoEl.hidden || isPlayerLocked) return;
    if (videoEl.paused || videoEl.ended) {
      isUserManuallyPaused = false;
      snapToBufferedStart(false);
      if (activeHlsInstance) {
        try { activeHlsInstance.startLoad(); } catch {}
      }
      videoEl.play().catch(() => {});
    } else {
      isUserManuallyPaused = true;
      videoEl.pause();
    }
    showControlsTemporarily();
  };

  const seekBySeconds = (delta) => {
    if (!videoEl || videoEl.hidden || isPlayerLocked) return;
    const dur = Number(videoEl.duration || 0);
    const next = Math.max(0, Math.min(dur > 0 ? dur : 1e9, (videoEl.currentTime || 0) + delta));
    try { videoEl.currentTime = next; } catch {}
    triggerSeekRipple(delta);
    showControlsTemporarily();
  };

  if (barPlayBtn) barPlayBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePlayPause(); });
  if (barRewBtn) barRewBtn.addEventListener('click', (e) => { e.stopPropagation(); seekBySeconds(-10); });
  if (barFwdBtn) barFwdBtn.addEventListener('click', (e) => { e.stopPropagation(); seekBySeconds(10); });

  // Single tap toggles HUD (never pauses), Double tap ±10s seek, AND Press-and-Hold 2x Speed
  if (videoEl) {
    let lastTapTs = 0;
    let singleTapTimer = null;
    let hold2xTimer = null;
    let hold2xPrevRate = 1;
    let holdStartX = 0;
    let holdStartY = 0;

    const cancelHold2x = () => {
      clearTimeout(hold2xTimer);
      hold2xTimer = null;
      if (isHold2xActive) {
        isHold2xActive = false;
        try { videoEl.playbackRate = hold2xPrevRate || 1; } catch {}
        if (hold2xBadge) hold2xBadge.hidden = true;
        suppressNextVideoClick = true;
        setTimeout(() => { suppressNextVideoClick = false; }, 350);
      }
    };

    videoEl.addEventListener('pointerdown', (e) => {
      if (isPlayerLocked || videoEl.hidden || videoEl.paused || e.button === 2) return;
      if (epDrawerEl && !epDrawerEl.hidden) return;
      if (audioSubsModal && !audioSubsModal.hidden) return;
      holdStartX = e.clientX;
      holdStartY = e.clientY;
      clearTimeout(hold2xTimer);
      hold2xTimer = setTimeout(() => {
        if (isPlayerLocked || videoEl.paused) return;
        hold2xPrevRate = Number(videoEl.playbackRate || 1);
        isHold2xActive = true;
        try { videoEl.playbackRate = 2; } catch {}
        if (hold2xBadge) hold2xBadge.hidden = false;
      }, 420);
    }, { passive: true });

    videoEl.addEventListener('pointermove', (e) => {
      if (!hold2xTimer && !isHold2xActive) return;
      const dist = Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY);
      if (dist > 18 && !isHold2xActive) {
        clearTimeout(hold2xTimer);
        hold2xTimer = null;
      }
    }, { passive: true });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => {
      videoEl.addEventListener(ev, cancelHold2x, { passive: true });
    });

    videoEl.addEventListener('click', (e) => {
      if (isPlayerLocked) return;
      if (suppressNextVideoClick) {
        suppressNextVideoClick = false;
        return;
      }
      if (audioSubsModal && !audioSubsModal.hidden) {
        audioSubsModal.hidden = true;
        showControlsTemporarily();
        return;
      }
      if (epDrawerEl && !epDrawerEl.hidden) {
        epDrawerEl.hidden = true;
        showControlsTemporarily();
        return;
      }
      if ((barSettingsMenu && !barSettingsMenu.hidden) || (barVolPopup && !barVolPopup.hidden)) {
        if (barSettingsMenu) barSettingsMenu.hidden = true;
        if (barVolPopup) barVolPopup.hidden = true;
        showControlsTemporarily();
        return;
      }
      const now = Date.now();
      const rect = videoEl.getBoundingClientRect();
      const isRot = playerFrameWrap?.classList.contains('nova-rotated-landscape');
      const relX = isRot
        ? (rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5)
        : (rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5);
      if (now - lastTapTs < 280) {
        clearTimeout(singleTapTimer);
        lastTapTs = 0;
        if (relX < 0.34) seekBySeconds(-10);
        else if (relX > 0.66) seekBySeconds(10);
        else toggleWrapperFullscreen();
        return;
      }
      lastTapTs = now;
      singleTapTimer = setTimeout(() => {
        const isHidden = !customControlBar || customControlBar.classList.contains('nova-controls-auto-hidden');
        if (isHidden) {
          showControlsTemporarily();
        } else {
          hideControlsImmediately();
        }
      }, 210);
    });

    const syncPlaybackProgressUI = () => {
      if (isDraggingSeek || !videoEl) return;
      const cur = Number(videoEl.currentTime || 0);
      const dur = Number(videoEl.duration || 0);
      if (barTimecode) {
        if (dur > 0 && Number.isFinite(dur)) {
          const rem = Math.max(0, dur - cur);
          barTimecode.textContent = `${fmtTime(cur)} / -${fmtTime(rem)}`;
        } else {
          barTimecode.textContent = `${fmtTime(cur)} / --:--`;
        }
      }
      if (seekFill && dur > 0 && Number.isFinite(dur)) {
        seekFill.style.width = `${Math.max(0, Math.min(100, (cur / dur) * 100))}%`;
      }
      if (bufferedFill && dur > 0 && videoEl.buffered && videoEl.buffered.length > 0) {
        try {
          const bEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
          bufferedFill.style.width = `${Math.max(0, Math.min(100, (bEnd / dur) * 100))}%`;
        } catch {}
      }
    };

    videoEl.addEventListener('play', () => {
      if (barPlayIcon) barPlayIcon.textContent = 'pause';
      hideTapToPlay();
      showControlsTemporarily();
    });
    videoEl.addEventListener('playing', () => {
      hasPlayedCurrentMount = true;
      if (previewImg) previewImg.hidden = true;
      if (barPlayIcon) barPlayIcon.textContent = 'pause';
      hideTapToPlay();
      hidePlayerLoading();
      syncPlaybackProgressUI();
      showControlsTemporarily();
    });
    videoEl.addEventListener('pause', () => {
      cancelHold2x();
      if (barPlayIcon) barPlayIcon.textContent = 'play_arrow';
      showControlsTemporarily();
    });
    videoEl.addEventListener('waiting', () => {
      if (!videoEl.paused) showPlayerLoading('Buffering...');
    });
    videoEl.addEventListener('loadedmetadata', () => {
      syncPlaybackProgressUI();
    });
    videoEl.addEventListener('durationchange', () => {
      syncPlaybackProgressUI();
    });
    videoEl.addEventListener('canplay', () => {
      syncPlaybackProgressUI();
      hidePlayerLoading();
    });
    videoEl.addEventListener('canplaythrough', () => hidePlayerLoading());
    videoEl.addEventListener('seeked', () => {
      if (videoEl.readyState >= 2) hidePlayerLoading();
      syncPlaybackProgressUI();
      updateCustomSubtitleDisplay();
    });

    videoEl.addEventListener('ended', () => {
      cancelHold2x();
      saveCurrentResumeTime(true);
      if (sleepTimerMode === 'end') {
        triggerSleepPauseNow();
        return;
      }
      if (hasSeasons && !trailerMode && upNextCanceledKey !== `${activeSeason}:${activeEpisode}`) {
        const nextInfo = computeNextEpisodeInfo();
        if (nextInfo && upNextCard) {
          upNextTarget = nextInfo;
          if (upNextThumb) upNextThumb.src = nextInfo.still;
          if (upNextTag) upNextTag.textContent = `UP NEXT • S${nextInfo.season}:E${nextInfo.episode}`;
          if (upNextTitle) upNextTitle.textContent = nextInfo.title;
          upNextCard.hidden = false;
          let secsLeft = 5;
          if (upNextSec) upNextSec.textContent = `${secsLeft}s`;
          if (upNextProgress) upNextProgress.style.width = '100%';
          if (upNextCountdownTimer) clearInterval(upNextCountdownTimer);
          upNextCountdownTimer = setInterval(() => {
            secsLeft--;
            if (secsLeft <= 0) {
              playUpNextNow();
            } else {
              if (upNextSec) upNextSec.textContent = `${secsLeft}s`;
              if (upNextProgress) upNextProgress.style.width = `${(secsLeft / 5) * 100}%`;
            }
          }, 1000);
        }
      }
    });

    videoEl.addEventListener('timeupdate', () => {
      if (!videoEl.paused && videoEl.readyState >= 2 && videoEl.currentTime > 0) {
        hasPlayedCurrentMount = true;
        if (previewImg) previewImg.hidden = true;
      }
      if (!videoEl.paused && videoEl.readyState >= 3) hidePlayerLoading();
      updateCustomSubtitleDisplay();
      if (isDraggingSeek) return;
      syncPlaybackProgressUI();
      const cur = Number(videoEl.currentTime || 0);
      const dur = Number(videoEl.duration || 0);
      updateUpNextAndSkipIntro(cur, dur);
      saveCurrentResumeTime();
    });
  }

  // Seekbar pointer dragging + hover timestamp preview
  if (seekTrack && videoEl) {
    const getSeekRatio = (clientX, clientY) => {
      const rect = seekTrack.getBoundingClientRect();
      const isRot = playerFrameWrap?.classList.contains('nova-rotated-landscape');
      if (isRot) {
        return rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0;
      }
      return rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    };

    const previewSeekAt = (ratio) => {
      const dur = Number(videoEl.duration || 0);
      if (seekFill) seekFill.style.width = `${ratio * 100}%`;
      if (seekTooltip && dur > 0 && Number.isFinite(dur)) {
        seekTooltip.hidden = false;
        seekTooltip.style.left = `${ratio * 100}%`;
        seekTooltip.textContent = fmtTime(ratio * dur);
      }
    };

    seekTrack.addEventListener('pointermove', (e) => {
      const ratio = getSeekRatio(e.clientX, e.clientY);
      const dur = Number(videoEl.duration || 0);
      if (seekTooltip && dur > 0 && Number.isFinite(dur)) {
        seekTooltip.hidden = false;
        seekTooltip.style.left = `${ratio * 100}%`;
        seekTooltip.textContent = fmtTime(ratio * dur);
      }
      if (isDraggingSeek) {
        e.preventDefault();
        previewSeekAt(ratio);
      }
    });

    seekTrack.addEventListener('pointerleave', () => {
      if (!isDraggingSeek && seekTooltip) seekTooltip.hidden = true;
    });

    seekTrack.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      isDraggingSeek = true;
      try { seekTrack.setPointerCapture(e.pointerId); } catch {}
      previewSeekAt(getSeekRatio(e.clientX, e.clientY));
      showControlsTemporarily();
    });

    const commitSeek = (e) => {
      if (!isDraggingSeek) return;
      isDraggingSeek = false;
      try { seekTrack.releasePointerCapture(e.pointerId); } catch {}
      const ratio = getSeekRatio(e.clientX, e.clientY);
      const dur = Number(videoEl.duration || 0);
      if (dur > 0 && Number.isFinite(dur)) {
        try { videoEl.currentTime = ratio * dur; } catch {}
      }
      if (seekTooltip) seekTooltip.hidden = true;
    };
    seekTrack.addEventListener('pointerup', commitSeek);
    seekTrack.addEventListener('pointercancel', commitSeek);
  }

  // Volume Popup & Mute/Unmute
  const applyVolumeRatio = (ratio) => {
    if (!videoEl) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    videoEl.volume = clamped;
    videoEl.muted = clamped === 0;
    const pct = Math.round(clamped * 100);
    if (barVolFill) barVolFill.style.height = `${pct}%`;
    if (barVolPctLabel) barVolPctLabel.textContent = `${pct}%`;
    if (barMuteIcon) {
      barMuteIcon.textContent = pct === 0 ? 'volume_off' : (pct < 50 ? 'volume_down' : 'volume_up');
    }
  };

  if (barMuteBtn && videoEl) {
    barMuteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (barSettingsMenu) barSettingsMenu.hidden = true;
      if (barVolPopup) {
        if (barVolPopup.hidden) {
          barVolPopup.hidden = false;
        } else {
          // Clicking volume button while popup is open toggles mute
          if (videoEl.muted || videoEl.volume === 0) applyVolumeRatio(1);
          else applyVolumeRatio(0);
        }
      }
      showControlsTemporarily();
    });
  }

  if (barVolTrack && videoEl) {
    let draggingVol = false;
    const getVolRatio = (clientX, clientY) => {
      const rect = barVolTrack.getBoundingClientRect();
      const isRot = playerFrameWrap?.classList.contains('nova-rotated-landscape');
      if (isRot) {
        return rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 1;
      }
      return rect.height > 0 ? Math.max(0, Math.min(1, 1 - ((clientY - rect.top) / rect.height))) : 1;
    };
    barVolTrack.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      draggingVol = true;
      try { barVolTrack.setPointerCapture(e.pointerId); } catch {}
      applyVolumeRatio(getVolRatio(e.clientX, e.clientY));
    });
    barVolTrack.addEventListener('pointermove', (e) => {
      if (!draggingVol) return;
      e.preventDefault();
      applyVolumeRatio(getVolRatio(e.clientX, e.clientY));
    });
    ['pointerup', 'pointercancel'].forEach(ev => {
      barVolTrack.addEventListener(ev, (e) => {
        if (!draggingVol) return;
        draggingVol = false;
        try { barVolTrack.releasePointerCapture(e.pointerId); } catch {}
      });
    });
  }

  // Mobile Gestures: Fullscreen Swipe (Left = Brightness, Right = Volume) + 2-Finger Pinch-to-Zoom!
  const showGestureHud = (type, pct) => {
    const hud = $('novaGestureHud');
    const icon = $('novaGestureHudIcon');
    const txt = $('novaGestureHudText');
    if (!hud) return;
    if (icon) icon.textContent = type === 'brightness' ? 'light_mode' : (pct === 0 ? 'volume_off' : 'volume_up');
    if (txt) txt.textContent = `${type === 'brightness' ? 'Brightness' : 'Volume'} ${pct}%`;
    hud.hidden = false;
    clearTimeout(gestureHudTimer);
    gestureHudTimer = setTimeout(() => { hud.hidden = true; }, 900);
  };

  if (playerFrameWrap && videoEl) {
    let swipeMode = null;
    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipeStartVal = 100;
    let swipeLocked = false;
    let pinchStartDist = 0;
    let pinchHandled = false;

    playerFrameWrap.addEventListener('touchstart', (e) => {
      if (isPlayerLocked || videoEl.hidden) return;
      if (e.target.closest('#novaCustomControlBar, #novaInPlayerEpDrawer, #novaAudioSubsModal, #novaPlayerTopActions, button, a')) return;
      if (e.touches.length === 2) {
        swipeMode = null;
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchStartDist = Math.hypot(dx, dy);
        pinchHandled = false;
        return;
      }
      if (!isPlayerInFullscreenMode() || e.touches.length !== 1) return;
      const t = e.touches[0];
      const rect = playerFrameWrap.getBoundingClientRect();
      const isRot = playerFrameWrap.classList.contains('nova-rotated-landscape');
      const hRatio = isRot
        ? (rect.height > 0 ? (t.clientY - rect.top) / rect.height : 0.5)
        : (rect.width > 0 ? (t.clientX - rect.left) / rect.width : 0.5);
      swipeMode = hRatio < 0.5 ? 'brightness' : 'volume';
      swipeStartX = t.clientX;
      swipeStartY = t.clientY;
      swipeStartVal = swipeMode === 'brightness'
        ? currentBrightnessPct
        : Math.round((videoEl.muted ? 0 : videoEl.volume) * 100);
      swipeLocked = false;
    }, { passive: true });

    playerFrameWrap.addEventListener('touchmove', (e) => {
      if (isPlayerLocked) return;
      if (e.touches.length === 2 && pinchStartDist > 0 && !pinchHandled) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (dist - pinchStartDist > 38) {
          pinchHandled = true;
          applyAspectMode(activeAspectMode === 'fit' ? 'fill' : 'zoom', true);
        } else if (pinchStartDist - dist > 38) {
          pinchHandled = true;
          applyAspectMode(activeAspectMode === 'zoom' ? 'fill' : 'fit', true);
        }
        return;
      }
      if (!swipeMode || e.touches.length !== 1 || !isPlayerInFullscreenMode()) return;
      const t = e.touches[0];
      const isRot = playerFrameWrap.classList.contains('nova-rotated-landscape');
      const deltaUp = isRot ? (t.clientX - swipeStartX) : (swipeStartY - t.clientY);
      const deltaCross = isRot ? (t.clientY - swipeStartY) : (t.clientX - swipeStartX);
      if (!swipeLocked) {
        if (Math.abs(deltaUp) < 12 && Math.abs(deltaCross) < 12) return;
        if (Math.abs(deltaCross) > Math.abs(deltaUp)) { swipeMode = null; return; }
        swipeLocked = true;
      }
      e.preventDefault();
      const span = Math.max(150, (isRot ? window.innerWidth : window.innerHeight) * 0.55);
      const nextPct = Math.max(15, Math.min(100, Math.round(swipeStartVal + ((deltaUp / span) * 100))));
      if (swipeMode === 'brightness') {
        currentBrightnessPct = nextPct;
        videoEl.style.filter = `brightness(${nextPct}%)`;
        showGestureHud('brightness', nextPct);
      } else {
        const volPct = Math.max(0, Math.min(100, Math.round(swipeStartVal + ((deltaUp / span) * 100))));
        applyVolumeRatio(volPct / 100);
        showGestureHud('volume', volPct);
      }
    }, { passive: false });

    ['touchend', 'touchcancel'].forEach(ev => {
      playerFrameWrap.addEventListener(ev, () => {
        swipeMode = null;
        swipeLocked = false;
        pinchStartDist = 0;
        pinchHandled = false;
      }, { passive: true });
    });
  }

  // Keyboard shortcuts: Space (Play/Pause), ArrowLeft (-10s), ArrowRight (+10s), F (Fullscreen), M (Mute), L (Lock), Z (Aspect)
  document.addEventListener('keydown', (e) => {
    if (!videoEl || videoEl.hidden) return;
    const tag = (document.activeElement?.tagName || '').toUpperCase();
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.isContentEditable) return;
    if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      setPlayerLocked(!isPlayerLocked);
      return;
    }
    if (isPlayerLocked) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekBySeconds(10);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekBySeconds(-10);
    } else if (e.key === ' ' && tag !== 'BUTTON') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleWrapperFullscreen();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      applyVolumeRatio(videoEl.muted || videoEl.volume === 0 ? 1 : 0);
    } else if (e.key === 'Escape' && (playerFrameWrap?.classList.contains('nova-rotated-landscape') || playerFrameWrap?.classList.contains('nova-fullscreen-flat'))) {
      e.preventDefault();
      exitCssFullscreenState();
    } else if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      const order = ['fit', 'fill', 'zoom'];
      applyAspectMode(order[(order.indexOf(activeAspectMode) + 1) % order.length], true);
    }
  });

  // ==================== SETTINGS GEAR MENU (AUDIO, QUALITY, SUBTITLES, SPEED, ASPECT, BOOST, SLEEP) ====================
  const syncPlayerPopupBounds = () => {
    if (!playerFrameWrap) return;
    const isRot = playerFrameWrap.classList.contains('nova-rotated-landscape');
    const stageH = playerFrameWrap.clientHeight || (isRot ? window.innerWidth : 210);
    const stageW = playerFrameWrap.clientWidth || (isRot ? window.innerHeight : 360);
    if (barSettingsMenu && !barSettingsMenu.hidden) {
      // Anchor is bottom-9 (36px) + bottom row padding (~14px) = ~50px above player bottom; keep 8px top breathing room
      const reserveBottom = stageH < 280 ? 54 : 64;
      const maxH = Math.max(112, Math.min(340, stageH - reserveBottom - 8));
      barSettingsMenu.style.maxHeight = `${maxH}px`;
      barSettingsMenu.style.maxWidth = `${Math.max(196, Math.min(280, stageW - 18))}px`;
    }
    if (barVolPopup && !barVolPopup.hidden) {
      const maxVH = Math.max(96, Math.min(168, stageH - 58));
      barVolPopup.style.maxHeight = `${maxVH}px`;
    }
  };
  window.addEventListener('resize', syncPlayerPopupBounds);
  document.addEventListener('fullscreenchange', () => setTimeout(syncPlayerPopupBounds, 80));
  document.addEventListener('webkitfullscreenchange', () => setTimeout(syncPlayerPopupBounds, 80));

  const showSettingsSubpage = (page) => {
    if ($('settingsPageMain')) $('settingsPageMain').hidden = page !== 'main';
    if ($('settingsPageAudio')) $('settingsPageAudio').hidden = page !== 'audio';
    if ($('settingsPageQuality')) $('settingsPageQuality').hidden = page !== 'quality';
    if ($('settingsPageSubs')) $('settingsPageSubs').hidden = page !== 'subs';
    if ($('settingsPageSpeed')) $('settingsPageSpeed').hidden = page !== 'speed';
    if ($('settingsPageAspect')) $('settingsPageAspect').hidden = page !== 'aspect';
    if ($('settingsPageBoost')) $('settingsPageBoost').hidden = page !== 'boost';
    if ($('settingsPageSleep')) $('settingsPageSleep').hidden = page !== 'sleep';
    if (barSettingsMenu) {
      barSettingsMenu.scrollTop = 0;
      if (!barSettingsMenu.hidden) syncPlayerPopupBounds();
    }
  };

  if (barSettingsBtn && barSettingsMenu) {
    barSettingsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (barVolPopup) barVolPopup.hidden = true;
      const opening = barSettingsMenu.hidden;
      showSettingsSubpage('main');
      barSettingsMenu.hidden = !opening;
      if (opening) {
        syncPlayerPopupBounds();
        barSettingsMenu.scrollTop = 0;
      }
      showControlsTemporarily();
    });
    const syncAudioSubsModalColumns = () => {
      const mAudio = $('ottModalAudioList');
      const mSubs = $('ottModalSubsList');
      const srcAudio = $('barAudioOptionsList');
      const srcSubs = $('barSubsOptionsList');
      const mirrorList = (srcEl, dstEl, emptyLabel) => {
        if (!dstEl) return;
        dstEl.innerHTML = '';
        const btns = srcEl ? Array.from(srcEl.querySelectorAll('button')) : [];
        if (!btns.length) {
          dstEl.innerHTML = `<div class="px-2.5 py-2 text-xs text-white/55">${emptyLabel}</div>`;
          return;
        }
        btns.forEach(origBtn => {
          const clone = document.createElement('button');
          clone.type = 'button';
          clone.className = origBtn.className;
          clone.innerHTML = origBtn.innerHTML;
          clone.addEventListener('click', (ev) => {
            ev.stopPropagation();
            origBtn.click();
            setTimeout(syncAudioSubsModalColumns, 60);
          });
          dstEl.appendChild(clone);
        });
      };
      mirrorList(srcAudio, mAudio, 'Loading audio tracks…');
      mirrorList(srcSubs, mSubs, 'No subtitles available yet');
    };
    syncAudioSubsModalColumnsFn = syncAudioSubsModalColumns;

    const toggleAudioSubsModal = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (!audioSubsModal) return;
      if (barSettingsMenu) barSettingsMenu.hidden = true;
      if (barVolPopup) barVolPopup.hidden = true;
      if (epDrawerEl) epDrawerEl.hidden = true;
      const opening = audioSubsModal.hidden;
      audioSubsModal.hidden = !opening;
      if (opening) {
        syncAudioSubsModalColumns();
      }
      showControlsTemporarily();
    };

    if (barAudioQuickBtn) barAudioQuickBtn.addEventListener('click', toggleAudioSubsModal);
    if (barSubQuickBtn) barSubQuickBtn.addEventListener('click', toggleAudioSubsModal);
    if ($('closeAudioSubsModalBtn')) {
      $('closeAudioSubsModalBtn').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (audioSubsModal) audioSubsModal.hidden = true;
        showControlsTemporarily();
      });
    }
    if ($('ottModalSubStyleBtn')) {
      $('ottModalSubStyleBtn').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (audioSubsModal) audioSubsModal.hidden = true;
        if (barSettingsMenu) {
          showSettingsSubpage('subs');
          barSettingsMenu.hidden = false;
          syncPlayerPopupBounds();
        }
        showControlsTemporarily();
      });
    }

    $('settingsNavAudio')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('audio'); });
    $('settingsNavQuality')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('quality'); });
    $('settingsNavSubs')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('subs'); });
    $('settingsNavSpeed')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('speed'); });
    $('settingsNavAspect')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('aspect'); });
    $('settingsNavBoost')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('boost'); });
    $('settingsNavSleep')?.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('sleep'); });
    barSettingsMenu.querySelectorAll('[data-settings-back]').forEach(b => {
      b.addEventListener('click', (e) => { e.stopPropagation(); showSettingsSubpage('main'); });
    });
  }

  // Subtitle Size, Color, Background, Position, Sync & Local .srt/.vtt Upload Controls
  document.querySelectorAll('.sub-size-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const sz = btn.getAttribute('data-sub-size') || 'md';
      applySubtitleFontSize(sz);
      showPlayerToast(`Subtitle Size: ${sz.toUpperCase()}`, 'subtitles');
    });
  });
  document.querySelectorAll('.sub-color-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      activeSubColor = btn.getAttribute('data-sub-color') || '#ffffff';
      persistSubStyle();
      applySubtitleStyle();
      showPlayerToast(`Subtitle Color: ${btn.title || 'Updated'}`, 'subtitles');
    });
  });
  document.querySelectorAll('.sub-bg-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      activeSubBg = btn.getAttribute('data-sub-bg') || 'dark';
      persistSubStyle();
      applySubtitleStyle();
      showPlayerToast(`Subtitle BG: ${btn.textContent}`, 'subtitles');
    });
  });
  document.querySelectorAll('.sub-pos-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      activeSubPos = btn.getAttribute('data-sub-pos') || 'bottom';
      persistSubStyle();
      applySubtitleStyle();
      showPlayerToast(`Subtitle Position: ${btn.textContent}`, 'subtitles');
    });
  });

  const customSubUploadBtn = $('customSubUploadBtn');
  const customSubFileInput = $('customSubFileInput');
  if (customSubUploadBtn && customSubFileInput) {
    customSubUploadBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      customSubFileInput.value = '';
      customSubFileInput.click();
    });
    customSubFileInput.addEventListener('change', async (e) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      try {
        const rawText = await file.text();
        const vttText = srtToVttText(rawText);
        const cues = parseVttCues(vttText);
        if (!cues.length) {
          showPlayerToast('Invalid or empty .srt/.vtt file', 'error');
          return;
        }
        const cleanName = String(file.name || 'Custom').replace(/\.(srt|vtt|txt)$/i, '').slice(0, 26);
        const key = `local:${Date.now()}`;
        const pseudoUrl = `local://${key}`;
        loadedSubCuesCache.set(pseudoUrl, { cues, vtt: vttText });
        customUploadedSubs.unshift({
          key,
          label: `Custom: ${cleanName}`,
          lang: 'bn',
          url: pseudoUrl,
          badge: 'FILE'
        });
        const epKeyNow = `${mediaType}:${tmdbId}:${activeSeason}:${activeEpisode}`;
        const osList = cachedOpenSubsForEp.epKey === epKeyNow ? cachedOpenSubsForEp.list : [];
        rebuildUnifiedSubtitlesMenu(activeResolvedBundle, osList);
        await selectSubtitleByKey(key);
        if (barSettingsMenu) barSettingsMenu.hidden = true;
      } catch {
        showPlayerToast('Failed to read subtitle file', 'error');
      }
    });
  }

  const updateDelayBadge = () => {
    const btn = $('subDelayResetBtn');
    if (btn) {
      btn.textContent = activeSubDelaySec === 0 ? '0s' : `${activeSubDelaySec > 0 ? '+' : ''}${activeSubDelaySec.toFixed(1)}s`;
    }
    updateCustomSubtitleDisplay();
  };
  $('subDelayMinusBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    activeSubDelaySec = Math.round((activeSubDelaySec - 0.5) * 10) / 10;
    updateDelayBadge();
    showPlayerToast(`Sub Sync: ${activeSubDelaySec > 0 ? '+' : ''}${activeSubDelaySec.toFixed(1)}s`, 'timer');
  });
  $('subDelayPlusBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    activeSubDelaySec = Math.round((activeSubDelaySec + 0.5) * 10) / 10;
    updateDelayBadge();
    showPlayerToast(`Sub Sync: ${activeSubDelaySec > 0 ? '+' : ''}${activeSubDelaySec.toFixed(1)}s`, 'timer');
  });
  $('subDelayResetBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    activeSubDelaySec = 0;
    updateDelayBadge();
    showPlayerToast('Sub Sync: 0.0s', 'timer');
  });

  document.addEventListener('click', (e) => {
    if (
      barSettingsMenu &&
      !barSettingsMenu.hidden &&
      !barSettingsMenu.contains(e.target) &&
      !barSettingsBtn?.contains(e.target) &&
      !barSubQuickBtn?.contains(e.target) &&
      !barAudioQuickBtn?.contains(e.target)
    ) {
      barSettingsMenu.hidden = true;
    }
    if (barVolPopup && !barVolPopup.hidden && !barVolPopup.contains(e.target) && !barMuteBtn?.contains(e.target)) {
      barVolPopup.hidden = true;
    }
    if (epDrawerEl && !epDrawerEl.hidden && !epDrawerEl.contains(e.target) && !topEpisodesBtn?.contains(e.target)) {
      epDrawerEl.hidden = true;
    }
    if (audioSubsModal && !audioSubsModal.hidden && !audioSubsModal.contains(e.target) && !barAudioQuickBtn?.contains(e.target) && !barSubQuickBtn?.contains(e.target)) {
      audioSubsModal.hidden = true;
    }
  });

  // Playback Speed handler
  $('barSpeedOptionsList')?.querySelectorAll('[data-speed-val]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const spd = Number(btn.getAttribute('data-speed-val') || 1);
      if (videoEl) videoEl.playbackRate = spd;
      if ($('settingsSpeedSummary')) $('settingsSpeedSummary').textContent = `${spd === 1 ? '1.0' : spd}x`;
      $('barSpeedOptionsList').querySelectorAll('[data-speed-val]').forEach(b => {
        const active = Number(b.getAttribute('data-speed-val')) === spd;
        b.className = active
          ? 'speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white bg-[#E50914]/25 hover:bg-white/10 transition-colors text-left cursor-pointer'
          : 'speed-option-btn flex items-center justify-between w-full px-2 py-1.5 rounded-md text-xs font-semibold text-white hover:bg-white/10 transition-colors text-left cursor-pointer';
        b.querySelector('.s-check')?.classList.toggle('hidden', !active);
      });
      if (barSettingsMenu) barSettingsMenu.hidden = true;
    });
  });

  // Dynamic Audio Tracks Menu
  const renderAudioOptions = (items, activeIdx = 0, onSelect) => {
    const listHost = $('barAudioOptionsList');
    const summaryEl = $('barAudioLabel');
    const activeItem = items[activeIdx] || items[0] || { label: 'Original', short: 'Original' };
    const activeShort = activeItem.short || activeItem.label || 'Original';
    if (summaryEl) summaryEl.textContent = activeShort;
    if (barAudioQuickText) barAudioQuickText.textContent = activeShort || 'Audio';
    if (barAudioMultiDot) barAudioMultiDot.hidden = items.length <= 1;
    syncEnginePillLabel(activeShort);
    if (!listHost) return;
    listHost.innerHTML = items.map((it, idx) => {
      const sel = idx === activeIdx;
      return `
        <button type="button" data-a-idx="${idx}" class="flex items-center justify-between gap-1.5 w-full px-2 py-1 rounded text-[11px] sm:text-xs ${sel ? 'font-bold text-white bg-white/15' : 'font-medium text-white/75 hover:text-white hover:bg-white/10'} transition-colors text-left cursor-pointer">
          <span class="truncate">${escapeHTML(it.label)}</span>
          <span class="material-symbols-outlined text-[15px] text-[#E50914] shrink-0 ${sel ? '' : 'hidden'}">check</span>
        </button>`;
    }).join('');
    listHost.querySelectorAll('[data-a-idx]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-a-idx') || 0);
        if (barSettingsMenu) barSettingsMenu.hidden = true;
        onSelect(idx);
      });
    });
    if (audioSubsModal && !audioSubsModal.hidden && syncAudioSubsModalColumnsFn) {
      syncAudioSubsModalColumnsFn();
    }
  };

  // Dynamic Quality Levels Menu
  const renderQualityOptions = (items, activeValue, onSelect) => {
    const listHost = $('barQualityMenu');
    const summaryEl = $('settingsQualitySummary');
    const activeObj = items.find(x => String(x.value) === String(activeValue)) || items[0] || { label: 'Auto', short: 'Auto' };
    if (summaryEl) summaryEl.textContent = activeObj.short || activeObj.label || 'Auto';
    if (!listHost) return;
    listHost.innerHTML = items.map(it => {
      const sel = String(it.value) === String(activeValue);
      return `
        <button type="button" data-q-val="${escapeHTML(it.value)}" class="flex items-center justify-between w-full px-2.5 py-1.5 rounded-md text-xs font-semibold ${sel ? 'text-white bg-[#E50914]/25' : 'text-white hover:bg-white/10'} transition-colors text-left cursor-pointer">
          <span>${escapeHTML(it.label)}</span>
          <span class="material-symbols-outlined text-sm ${sel ? '' : 'hidden'}">check</span>
        </button>`;
    }).join('');
    listHost.querySelectorAll('[data-q-val]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = btn.getAttribute('data-q-val');
        if (barSettingsMenu) barSettingsMenu.hidden = true;
        onSelect(val);
      });
    });
  };

  // Dynamic Subtitles Menu (Custom Renderer + OpenSubtitles v3 + Provider Subs + HLS Native)
  const syncSubButtonState = () => {
    const isOn = activeSubKey !== 'off';
    if (barSubQuickBtn) {
      barSubQuickBtn.classList.toggle('bg-[#E50914]', isOn);
      barSubQuickBtn.classList.toggle('bg-white/10', !isOn);
      barSubQuickBtn.classList.toggle('border-white/50', isOn);
    }
    const summaryEl = $('settingsSubsSummary');
    if (summaryEl) summaryEl.textContent = isOn ? activeSubLabel : 'Off';
  };

  const renderSubtitleOptions = (items, activeKey = 'off', onSelect) => {
    const listHost = $('barSubsOptionsList');
    const allItems = [{ key: 'off', label: 'Off', badge: '' }, ...items];
    const activeObj = allItems.find(x => String(x.key) === String(activeKey)) || allItems[0];
    activeSubLabel = activeObj.label || 'Off';
    syncSubButtonState();
    if (!listHost) return;
    if (items.length === 0) {
      const epKeyNow = `${mediaType}:${tmdbId}:${activeSeason}:${activeEpisode}`;
      const doneSearching = !imdbId || cachedOpenSubsForEp.epKey === epKeyNow;
      listHost.innerHTML = `
        <button type="button" data-sub-key="off" class="flex items-center justify-between w-full px-2 py-1 rounded text-[11px] sm:text-xs font-bold text-white bg-white/15 text-left cursor-pointer">
          <span>Off</span>
          <span class="material-symbols-outlined text-[15px] text-[#E50914]">check</span>
        </button>
        <div class="px-2 py-1 text-[10px] text-white/50">${doneSearching ? 'No subtitles available' : 'Loading subtitles…'}</div>`;
      if (audioSubsModal && !audioSubsModal.hidden && syncAudioSubsModalColumnsFn) {
        syncAudioSubsModalColumnsFn();
      }
      return;
    }
    listHost.innerHTML = allItems.map(it => {
      const sel = String(it.key) === String(activeKey);
      const showBadge = it.badge === 'FILE' ? 'FILE' : '';
      return `
        <button type="button" data-sub-key="${escapeHTML(it.key)}" class="flex items-center justify-between gap-1.5 w-full px-2 py-1 rounded text-[11px] sm:text-xs ${sel ? 'font-bold text-white bg-white/15' : 'font-medium text-white/75 hover:text-white hover:bg-white/10'} transition-colors text-left cursor-pointer">
          <span class="truncate">${it.key === 'off' ? 'Off' : escapeHTML(it.label)}</span>
          <span class="flex items-center gap-1 shrink-0">
            ${showBadge ? `<span class="text-[8.5px] uppercase px-1 rounded bg-white/15 text-white/80">${escapeHTML(showBadge)}</span>` : ''}
            <span class="material-symbols-outlined text-[15px] text-[#E50914] ${sel ? '' : 'hidden'}">check</span>
          </span>
        </button>`;
    }).join('');
    listHost.querySelectorAll('[data-sub-key]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const k = btn.getAttribute('data-sub-key') || 'off';
        if (barSettingsMenu) barSettingsMenu.hidden = true;
        onSelect(k);
      });
    });
    if (audioSubsModal && !audioSubsModal.hidden && syncAudioSubsModalColumnsFn) {
      syncAudioSubsModalColumnsFn();
    }
  };

  // Sync native <track> element for iOS native fullscreen (kept disabled inline so custom box never doubles)
  const attachNativeFullscreenTrack = (vttText, label, lang = 'en') => {
    if (!videoEl) return;
    videoEl.querySelectorAll('track[data-nova-sub="1"]').forEach(t => t.remove());
    if (!vttText) return;
    const blobUrl = URL.createObjectURL(new Blob([vttText], { type: 'text/vtt' }));
    activeBlobTrackUrls.push(blobUrl);
    const tr = document.createElement('track');
    tr.kind = 'subtitles';
    tr.label = label || 'Subtitle';
    tr.srclang = lang || 'en';
    tr.src = blobUrl;
    tr.setAttribute('data-nova-sub', '1');
    videoEl.appendChild(tr);
    for (let i = 0; i < videoEl.textTracks.length; i++) {
      videoEl.textTracks[i].mode = 'disabled';
    }
  };

  if (videoEl) {
    videoEl.addEventListener('webkitbeginfullscreen', () => {
      if (activeSubKey !== 'off' && videoEl.textTracks?.length) {
        const last = videoEl.textTracks[videoEl.textTracks.length - 1];
        if (last) last.mode = 'showing';
      }
    });
    videoEl.addEventListener('webkitendfullscreen', () => {
      if (videoEl.textTracks?.length) {
        for (let i = 0; i < videoEl.textTracks.length; i++) {
          videoEl.textTracks[i].mode = activeHlsMirrorSubIdx >= 0 ? 'hidden' : 'disabled';
        }
      }
      updateCustomSubtitleDisplay();
    });
  }

  const fmtVttCueTime = (sec) => {
    const s = Math.max(0, Number(sec) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const whole = Math.floor(s % 60);
    const ms = Math.round((s - Math.floor(s)) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(Math.min(999, ms)).padStart(3, '0')}`;
  };

  // Fetch & parse HLS embedded WebVTT subtitle playlist into NOVA custom caption cues
  // (guarantees instant styled captions on VegaPlay/HLS streams across Desktop, Mobile & Rotated Fullscreen!)
  const fetchHlsSubtitleTrackCues = async (trackUrl) => {
    if (!trackUrl) return { mode: 'hls_mirror' };
    const absTrackUrl = /^https?:\/\//i.test(trackUrl) ? trackUrl : new URL(trackUrl, location.origin).href;
    const res = await fetch(absTrackUrl);
    if (!res.ok) throw new Error(`HLS sub playlist HTTP ${res.status}`);
    const text = (await res.text()).replace(/^\uFEFF/, '');
    if (!/#EXTM3U/i.test(text)) {
      const vtt = srtToVttText(text);
      const cues = parseVttCues(vtt);
      if (!cues.length) throw new Error('Empty direct HLS VTT');
      return { mode: 'custom', cues, vtt };
    }
    const segUrls = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      try {
        segUrls.push(new URL(line, absTrackUrl).href);
      } catch {}
    }
    if (!segUrls.length) throw new Error('HLS sub playlist has no segments');
    if (segUrls.length > 12) {
      // Very large multi-hundred-segment HLS subtitle playlist: mirror live HLS textTracks into custom box
      return { mode: 'hls_mirror' };
    }
    const segTexts = await Promise.all(
      segUrls.map(async (u) => {
        const sr = await fetch(u);
        if (!sr.ok) throw new Error(`HLS sub seg HTTP ${sr.status}`);
        return sr.text();
      })
    );
    const mergedCues = [];
    const seenCueKey = new Set();
    for (const st of segTexts) {
      const parsed = parseVttCues(st);
      for (const c of parsed) {
        const ck = `${Math.round(c.start * 10)}|${Math.round(c.end * 10)}|${c.text}`;
        if (seenCueKey.has(ck)) continue;
        seenCueKey.add(ck);
        mergedCues.push(c);
      }
    }
    mergedCues.sort((a, b) => a.start - b.start);
    if (!mergedCues.length) throw new Error('HLS VTT segments had 0 cues');
    const mergedVtt = `WEBVTT\n\n${mergedCues.map(c => `${fmtVttCueTime(c.start)} --> ${fmtVttCueTime(c.end)}\n${c.text}`).join('\n\n')}\n`;
    return { mode: 'custom', cues: mergedCues, vtt: mergedVtt };
  };

  const bindHlsMirrorTextTracks = () => {
    if (!videoEl?.textTracks) return;
    for (let i = 0; i < videoEl.textTracks.length; i++) {
      const tr = videoEl.textTracks[i];
      try {
        tr.mode = 'hidden';
        tr.oncuechange = () => updateCustomSubtitleDisplay();
      } catch {}
    }
    updateCustomSubtitleDisplay();
  };

  const selectSubtitleByKey = async (key) => {
    activeSubKey = key || 'off';
    activeHlsMirrorSubIdx = -1;
    if (activeHlsInstance) {
      try {
        activeHlsInstance.subtitleDisplay = false;
        activeHlsInstance.subtitleTrack = -1;
      } catch {}
    }
    if (videoEl?.textTracks?.length) {
      for (let i = 0; i < videoEl.textTracks.length; i++) {
        try { videoEl.textTracks[i].mode = 'disabled'; } catch {}
      }
    }
    if (activeSubKey === 'off') {
      activeSubCues = [];
      activeSubLabel = 'Off';
      if (subCaptionBox) subCaptionBox.hidden = true;
      attachNativeFullscreenTrack('', '');
      renderSubtitleOptions(activeSubCatalog, 'off', selectSubtitleByKey);
      showPlayerToast('Subtitles: Off', 'subtitles_off');
      return;
    }

    const picked = activeSubCatalog.find(it => it.key === activeSubKey);
    if (!picked) {
      activeSubKey = 'off';
      activeSubCues = [];
      renderSubtitleOptions(activeSubCatalog, 'off', selectSubtitleByKey);
      return;
    }

    // Native HLS embedded subtitle track -> fetch VTT directly into #novaSubtitleCaptionBox (100% styled & reliable!)
    if (picked.isHlsNative && activeHlsInstance) {
      activeSubLabel = picked.label;
      renderSubtitleOptions(activeSubCatalog, activeSubKey, selectSubtitleByKey);
      showPlayerToast(`Loading ${picked.label}...`, 'subtitles');
      const hlsTrackObj = activeHlsInstance.subtitleTracks?.[picked.hlsIdx];
      const trackUrl = picked.hlsUrl || hlsTrackObj?.url || hlsTrackObj?.attrs?.URI || '';
      const cacheKey = trackUrl ? `hls_sub:${trackUrl}` : '';

      try {
        let cached = cacheKey ? loadedSubCuesCache.get(cacheKey) : null;
        if (!cached) {
          const loaded = await fetchHlsSubtitleTrackCues(trackUrl);
          if (loaded.mode === 'custom') {
            cached = { cues: loaded.cues, vtt: loaded.vtt };
            if (cacheKey) loadedSubCuesCache.set(cacheKey, cached);
          } else {
            if (activeSubKey !== picked.key) return;
            activeSubCues = [];
            activeHlsMirrorSubIdx = picked.hlsIdx;
            activeHlsInstance.subtitleDisplay = false;
            activeHlsInstance.subtitleTrack = picked.hlsIdx;
            bindHlsMirrorTextTracks();
            setTimeout(bindHlsMirrorTextTracks, 600);
            showPlayerToast(`Subtitle: ${picked.label}`, 'subtitles');
            return;
          }
        }
        if (activeSubKey !== picked.key) return;
        activeSubCues = cached.cues;
        attachNativeFullscreenTrack(cached.vtt, picked.label, picked.lang);
        updateCustomSubtitleDisplay();
        showPlayerToast(`Subtitle: ${picked.label}`, 'subtitles');
        return;
      } catch (err) {
        console.warn('[NOVA Subtitles] HLS direct VTT fallback to textTrack mirror:', err);
        if (activeSubKey !== picked.key) return;
        activeSubCues = [];
        activeHlsMirrorSubIdx = picked.hlsIdx;
        activeHlsInstance.subtitleDisplay = false;
        activeHlsInstance.subtitleTrack = picked.hlsIdx;
        bindHlsMirrorTextTracks();
        setTimeout(bindHlsMirrorTextTracks, 600);
        showPlayerToast(`Subtitle: ${picked.label}`, 'subtitles');
        return;
      }
    }

    // External WebVTT / OpenSubtitles track -> lazy-load via /api/sub-file and render cleanly in #novaSubtitleCaptionBox
    activeSubLabel = picked.label;
    renderSubtitleOptions(activeSubCatalog, activeSubKey, selectSubtitleByKey);
    showPlayerToast(`Loading ${picked.label}...`, 'subtitles');

    try {
      let cached = loadedSubCuesCache.get(picked.url);
      if (!cached) {
        const subFetchUrl = /^https?:\/\//i.test(picked.url)
          ? `/api/sub-file?url=${encodeURIComponent(picked.url)}${picked.ref ? `&ref=${encodeURIComponent(picked.ref)}` : ''}`
          : picked.url;
        const res = await fetch(subFetchUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const vttText = srtToVttText(await res.text());
        const cues = parseVttCues(vttText);
        if (!cues.length) throw new Error('Empty subtitle cues');
        cached = { cues, vtt: vttText };
        loadedSubCuesCache.set(picked.url, cached);
      }
      if (activeSubKey !== picked.key) return;
      activeSubCues = cached.cues;
      attachNativeFullscreenTrack(cached.vtt, picked.label, picked.lang);
      updateCustomSubtitleDisplay();
      showPlayerToast(`Subtitle: ${picked.label}`, 'subtitles');
    } catch (err) {
      console.warn('[NOVA Subtitles] Failed to load track:', err);
      showPlayerToast(`Failed: ${picked.label} — try another`, 'error');
    }
  };

  let cachedOpenSubsForEp = { epKey: '', list: [] };
  const rebuildUnifiedSubtitlesMenu = (bundle, openSubsList = []) => {
    const merged = [];
    const seenUrls = new Set();

    // 0. User-uploaded custom .srt / .vtt subtitle files (always stay at the top!)
    customUploadedSubs.forEach((sub) => {
      if (!sub?.url || seenUrls.has(sub.url)) return;
      seenUrls.add(sub.url);
      merged.push({ ...sub, _prio: 0 });
    });

    // 1. HLS native embedded subtitle tracks (instant same-origin proxy VTT — always highest reliability!)
    if (activeHlsInstance && Array.isArray(activeHlsInstance.subtitleTracks)) {
      activeHlsInstance.subtitleTracks.forEach((st, idx) => {
        const hlsUrl = st.url || st.attrs?.URI || '';
        merged.push({
          key: `hls:${idx}`,
          label: formatSubLangLabel(st.name || st.lang || `Subtitle ${idx + 1}`),
          lang: st.lang || 'en',
          badge: 'HLS',
          isHlsNative: true,
          hlsIdx: idx,
          hlsUrl,
          _prio: 1
        });
      });
    }

    // 2. Provider-bundled subtitles from active bundle + verified backup bundles (e.g. FlixHQ / HiAnime)
    const providerRank = (lbl) => {
      const l = String(lbl || '').toLowerCase();
      if (l.startsWith('custom:')) return 0;
      if (l.includes('bengali') || l.includes('bangla')) return 1;
      if (l.includes('english') && !l.includes('forced')) return 2;
      if (l.includes('hindi')) return 3;
      if (l.includes('urdu')) return 4;
      if (l.includes('arabic')) return 5;
      if (l.includes('spanish')) return 6;
      if (l.includes('forced')) return 50;
      return 20;
    };
    const subBundles = [];
    if (bundle) subBundles.push(bundle);
    getAllVerifiedBundles(mediaType, tmdbId, activeSeason, activeEpisode).forEach((b) => {
      if (b && !subBundles.some(x => x.provider === b.provider)) subBundles.push(b);
    });
    const provSubs = [];
    subBundles.forEach((b) => {
      if (Array.isArray(b?.subtitles)) provSubs.push(...b.subtitles);
    });
    provSubs.sort((a, b) => providerRank(a.label) - providerRank(b.label));
    provSubs.forEach((sub, idx) => {
      if (!sub?.url || seenUrls.has(sub.url)) return;
      seenUrls.add(sub.url);
      merged.push({
        key: `prov:${idx}:${sub.url.slice(-16)}`,
        label: sub.label || formatSubLangLabel(sub.lang || 'English'),
        lang: sub.lang || 'en',
        url: sub.url,
        ref: sub.ref || '',
        badge: sub.source || 'HD',
        _prio: 2
      });
    });

    // 3. OpenSubtitles v3 multi-language catalog (Bengali বাংলা, English, Hindi हिन्दी, Arabic, Spanish, etc.)
    (openSubsList || []).forEach((sub, idx) => {
      if (!sub?.url || seenUrls.has(sub.url)) return;
      seenUrls.add(sub.url);
      merged.push({
        key: `os:${idx}:${sub.url.slice(-14)}`,
        label: sub.label || formatSubLangLabel(sub.lang || 'English'),
        lang: sub.lang || 'en',
        url: sub.url,
        badge: 'OS',
        _prio: 3
      });
    });

    // Sort so Bengali & English & Hindi sit cleanly at the very top, preferring instant HLS native on ties!
    merged.sort((a, b) => (providerRank(a.label) - providerRank(b.label)) || ((a._prio ?? 9) - (b._prio ?? 9)));
    activeSubCatalog = merged;
    renderSubtitleOptions(activeSubCatalog, activeSubKey, selectSubtitleByKey);
  };

  const origMovieLang = String(details.original_language || 'en').toLowerCase();
  const detailGenreIds = Array.isArray(details.genres) ? details.genres.map(g => Number(g.id)) : [];
  const isAnimationTitle = detailGenreIds.includes(16);
  const isAnimeTitle = isAnimationTitle && ['ja', 'zh', 'ko'].includes(origMovieLang);

  const classifyAudioBucket = (rawLang) => {
    const l = String(rawLang || '').toLowerCase().trim();
    if (/hindi|\bhin\b|\bhi\b/.test(l)) return 'hindi';
    if (/english|\beng\b|\ben\b/.test(l)) return 'english';
    if (!l || l === 'original' || l === 'default' || l === 'auto' || l === 'multi-audio') {
      if (origMovieLang === 'hi') return 'hindi';
      if (origMovieLang === 'en') return 'english';
      return 'original';
    }
    return null;
  };

  const providerPriority = (prov, bucket = '') => {
    if (bucket === 'hindi') {
      if (prov === 'vegaplay') return 1;
      if (prov === 'vidrock') return 2;
      if (prov === 'castle') return 3;
      if (prov === 'animesalt') return 3;
      if (prov === 'delta') return 4;
      if (prov === 'gama') return 5;
      if (prov === 'moviebox') return 6;
      if (prov === 'beta') return 7;
      if (prov === 'lamda') return 8;
      return 9;
    }
    if (prov === 'beta') return 1;
    if (prov === 'anime') return isAnimeTitle ? 1 : 3;
    if (prov === 'anikage') return isAnimeTitle ? 2 : 5;
    if (prov === 'vegaplay') return 2;
    if (prov === 'vidrock') return 2;
    if (prov === 'castle') return 3;
    if (prov === 'lamda') return 4;
    if (prov === 'delta') return 5;
    if (prov === 'gama') return 6;
    if (prov === 'animesalt') return 6;
    if (prov === 'moviebox') return 7;
    return 9;
  };

  const rebuildUnifiedAudioMenu = (bundle, sourceIdx) => {
    const bucketBest = new Map(); // 'english' | 'hindi' | 'original' -> { label, short, isCurrent, score, action }
    let hasNativeMultiAudio = false;

    const consider = (bucket, entry) => {
      if (!bucket) return;
      const prev = bucketBest.get(bucket);
      if (!prev || (entry.isCurrent && !prev.isCurrent) || (!prev.isCurrent && entry.score < prev.score)) {
        bucketBest.set(bucket, entry);
      }
    };

    // 1. Native HLS.js multi-audio tracks (0ms switch) — keep English & Hindi
    if (activeHlsInstance && Array.isArray(activeHlsInstance.audioTracks) && activeHlsInstance.audioTracks.length > 1) {
      const curA = activeHlsInstance.audioTrack >= 0 ? activeHlsInstance.audioTrack : 0;
      activeHlsInstance.audioTracks.forEach((t, i) => {
        const bucket = classifyAudioBucket(t.name || t.lang);
        if (!bucket) return;
        hasNativeMultiAudio = true;
        const lbl = bucket === 'hindi' ? 'Hindi' : bucket === 'english' ? 'English' : 'Original';
        consider(bucket, {
          label: lbl,
          short: lbl,
          isCurrent: i === curA,
          score: 0,
          action: () => {
            if (activeHlsInstance.audioTrack === i) return;
            activeHlsInstance.audioTrack = i;
            showPlayerToast(`Audio: ${lbl}`, 'graphic_eq');
            rebuildUnifiedAudioMenu(bundle, sourceIdx);
          }
        });
      });
    } else if (videoEl?.audioTracks && videoEl.audioTracks.length > 1) {
      // 2. Apple Native HLS multi-audio tracks on Safari/iOS (0ms switch) — keep English & Hindi
      for (let i = 0; i < videoEl.audioTracks.length; i++) {
        const t = videoEl.audioTracks[i];
        const bucket = classifyAudioBucket(t.label || t.language);
        if (!bucket) continue;
        hasNativeMultiAudio = true;
        const lbl = bucket === 'hindi' ? 'Hindi' : bucket === 'english' ? 'English' : 'Original';
        consider(bucket, {
          label: lbl,
          short: lbl,
          isCurrent: Boolean(t.enabled),
          score: 0,
          action: () => {
            for (let j = 0; j < videoEl.audioTracks.length; j++) {
              videoEl.audioTracks[j].enabled = (j === i);
            }
            showPlayerToast(`Audio: ${lbl}`, 'graphic_eq');
            rebuildUnifiedAudioMenu(bundle, sourceIdx);
          }
        });
      }
    }

    // 3. Cross-engine verified English & Hindi tracks (active bundle + background-verified bundles)
    const allBundles = [];
    if (bundle) allBundles.push(bundle);
    getAllVerifiedBundles(mediaType, tmdbId, activeSeason, activeEpisode).forEach(b => {
      if (b && !allBundles.some(x => x.provider === b.provider)) allBundles.push(b);
    });

    allBundles.forEach(b => {
      (b.sources || []).forEach((s, sIdx) => {
        const isCurrent = b.provider === bundle?.provider && sIdx === sourceIdx;
        // When native multi-audio tracks already represent the active source (0ms Hindi/English switch),
        // skip the active source entry here so it never overrides the live active track!
        if (isCurrent && hasNativeMultiAudio) return;
        const bucket = classifyAudioBucket(s.language || s.label);
        if (!bucket) return;
        const lbl = bucket === 'hindi' ? 'Hindi' : bucket === 'english' ? 'English' : 'Original';
        consider(bucket, {
          label: lbl,
          short: lbl,
          isCurrent,
          score: providerPriority(b.provider, bucket),
          action: () => {
            if (isCurrent) return;
            const curPos = Number(videoEl?.currentTime || 0);
            const matchIdx = FMHY_SERVERS.findIndex(srv => srv.provider === b.provider);
            if (matchIdx >= 0) {
              activeServerIdx = matchIdx;
              renderServerButtons();
              syncHeaderStatusUI();
            }
            if (statusBadge) {
              statusBadge.textContent = hasSeasons
                ? `${lbl.toUpperCase()} • S${activeSeason}E${activeEpisode}`
                : `NOVA 4K • ${lbl.toUpperCase()}`;
            }
            showPlayerToast(`Audio: ${lbl}`, 'graphic_eq');
            mountCustomBundleSource(b, sIdx, curPos, activeStreamToken);
          }
        });
      });
    });

    // Order cleanly: Hindi first whenever available, then English.
    // For non-EN/HI titles (e.g. Korean/Japanese) where Hindi isn't available yet, keep BOTH English & Original.
    const keepOriginalAlongsideEnglish = Boolean(
      origMovieLang && origMovieLang !== 'en' && origMovieLang !== 'hi' && !bucketBest.has('hindi')
    );
    const order = ['hindi', 'english', 'original'];
    const items = [];
    order.forEach(k => {
      if (k === 'original' && bucketBest.has('hindi')) return;
      if (k === 'original' && bucketBest.has('english') && !keepOriginalAlongsideEnglish) return;
      if (bucketBest.has(k)) items.push(bucketBest.get(k));
    });

    if (!items.length) {
      const fallbackLbl = origMovieLang === 'hi' ? 'Hindi' : (origMovieLang === 'en' ? 'English' : 'Original');
      items.push({ label: fallbackLbl, short: fallbackLbl, isCurrent: true, action: () => {} });
    }

    // Keep player & metadata audio badges honest (reflects live detected tracks instead of static "Dual Audio")
    const hasHi = items.some(x => x.label === 'Hindi');
    const hasEn = items.some(x => x.label === 'English');
    const hasOrig = items.some(x => x.label === 'Original');
    const audioTag = hasHi && hasEn
      ? 'Hindi + English'
      : hasHi
        ? 'Hindi Audio'
        : hasEn && hasOrig
          ? 'English + Original'
          : hasEn
            ? 'English Audio'
            : 'Original Audio';
    const detailAudioBadgeEl = $('detailPlayerAudioBadge');
    if (detailAudioBadgeEl) detailAudioBadgeEl.textContent = `NOVA Custom Player • ${audioTag}`;
    const detailMetaAudioEl = $('detailMetaAudioText');
    if (detailMetaAudioEl) detailMetaAudioEl.textContent = `${audioTag} • Multi-Sub CC`;
    const detailSpecAudioEl = $('detailSpecAudioText');
    if (detailSpecAudioEl) detailSpecAudioEl.textContent = `${audioTag} • Multi-Sub`;

    const activeIdx = Math.max(0, items.findIndex(x => x.isCurrent));
    renderAudioOptions(items, activeIdx, (idx) => {
      items[idx]?.action?.();
    });
  };

  // ==================== MOUNT STREAM INSIDE NOVA CUSTOM HTML5 PLAYER ====================
  const mountCustomBundleSource = async (bundle, sourceIdx = 0, seekSec = 0, tokenGuard = activeStreamToken) => {
    activeResolvedBundle = bundle;
    activeSourceIndex = sourceIdx;
    const srcObj = bundle.sources[sourceIdx] || bundle.sources[0];
    if (!srcObj || !videoEl) throw new Error('Missing stream source');

    const epKey = `${mediaType}:${tmdbId}:${activeSeason}:${activeEpisode}`;
    if (lastSubEpisodeKey !== epKey) {
      lastSubEpisodeKey = epKey;
      activeSubKey = 'off';
      activeSubLabel = 'Off';
      activeSubCues = [];
      activeSubDelaySec = 0;
      updateDelayBadge();
    }

    destroyActiveHlsAndTracks();
    hasPlayedCurrentMount = false;
    selectedQualityVal = '-1';
    activeHlsMirrorSubIdx = -1;

    if (previewImg) previewImg.hidden = false;
    if (centerOverlay) centerOverlay.hidden = true;
    if (iframeHost) {
      iframeHost.hidden = true;
      iframeHost.innerHTML = '';
    }
    videoEl.hidden = false;
    if (customControlBar) customControlBar.hidden = false;
    if (topBrandEl) topBrandEl.hidden = false;
    if (topActionsEl) topActionsEl.hidden = false;
    if (audioSubsModal) audioSubsModal.hidden = true;
    hideUpNextCard();
    if (skipIntroBtn) skipIntroBtn.hidden = true;
    if (topTitleEl) {
      topTitleEl.textContent = hasSeasons
        ? `${title} • S${activeSeason}:E${activeEpisode}`
        : title;
    }
    lockMatchedServerNode(bundle.provider, bundle);

    // Build unified Audio & Quality menus immediately, and live-refresh Audio + Subtitles when background providers finish!
    rebuildUnifiedAudioMenu(bundle, sourceIdx);
    if (unsubscribeBundleWatcher) {
      try { unsubscribeBundleWatcher(); } catch {}
    }
    unsubscribeBundleWatcher = onVerifiedBundleAdded(mediaType, tmdbId, activeSeason, activeEpisode, () => {
      if (tokenGuard !== activeStreamToken) return;
      rebuildUnifiedAudioMenu(activeResolvedBundle, activeSourceIndex);
      const osNow = cachedOpenSubsForEp.epKey === epKey ? cachedOpenSubsForEp.list : [];
      rebuildUnifiedSubtitlesMenu(activeResolvedBundle, osNow);
    });

    renderQualityOptions(
      [{ value: 'auto', label: `⚡ Auto (${srcObj.quality || '1080p/4K'})`, short: 'Auto' }],
      'auto',
      () => {}
    );

    // Populate Subtitles menu immediately with provider subs + OpenSubtitles v3 (Bengali বাংলা, English, Hindi, etc.)
    const openSubsAlready = cachedOpenSubsForEp.epKey === epKey ? cachedOpenSubsForEp.list : [];
    rebuildUnifiedSubtitlesMenu(bundle, openSubsAlready);
    if (cachedOpenSubsForEp.epKey !== epKey && imdbId) {
      fetchOpenSubtitlesForTitle(mediaType, imdbId, activeSeason, activeEpisode).then((osList) => {
        if (tokenGuard !== activeStreamToken) return;
        cachedOpenSubsForEp = { epKey, list: osList };
        rebuildUnifiedSubtitlesMenu(activeResolvedBundle, osList);
      });
    }

    // Re-attach native fullscreen track if user already turned a subtitle ON before switching audio language
    if (activeSubKey !== 'off') {
      const existingSub = activeSubCatalog.find(x => x.key === activeSubKey);
      if (existingSub?.url && loadedSubCuesCache.has(existingSub.url)) {
        const c = loadedSubCuesCache.get(existingSub.url);
        attachNativeFullscreenTrack(c.vtt, existingSub.label, existingSub.lang);
      }
      updateCustomSubtitleDisplay();
    }

    const isHlsStream = Boolean(srcObj.isHls) || /\.m3u8(\?|$)/i.test(srcObj.url);
    const hasNativeAppleHls = Boolean(videoEl.canPlayType && videoEl.canPlayType('application/vnd.apple.mpegurl'));
    const useManagedMediaSource = !window.MediaSource && typeof window.ManagedMediaSource !== 'undefined';

    let hasEverProgressed = false;

    const startPlaybackWatchdog = () => {
      stopPlaybackWatchdog();
      let lastTime = Number(videoEl?.currentTime || 0);
      let stallMs = 0;
      let recoveryStage = 0;

      playbackWatchdogTimer = setInterval(() => {
        if (tokenGuard !== activeStreamToken || !videoEl || videoEl.hidden) {
          stopPlaybackWatchdog();
          return;
        }
        if (videoEl.ended || isUserManuallyPaused || (tapToPlayOverlay && !tapToPlayOverlay.hidden)) {
          stallMs = 0;
          return;
        }
        if (videoEl.paused) {
          stallMs = 0;
          return;
        }

        const cur = Number(videoEl.currentTime || 0);
        if (Math.abs(cur - lastTime) > 0.08) {
          lastTime = cur;
          stallMs = 0;
          recoveryStage = 0;
          hasEverProgressed = true;
          hasPlayedCurrentMount = true;
          if (previewImg) previewImg.hidden = true;
          hidePlayerLoading();
          return;
        }

        stallMs += 1500;

        // Stage 1 (3.0s frozen): jump past PTS/buffer hole + nudge loader WITHOUT calling pause() (keeps iOS user gesture intact!)
        if (stallMs >= 3000 && recoveryStage < 1) {
          recoveryStage = 1;
          snapToBufferedStart(true);
          if (activeHlsInstance) {
            try { activeHlsInstance.startLoad(); } catch {}
          }
          try {
            const p = videoEl.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
          return;
        }

        // Stage 2 (6.5s frozen): drop to fastest rendition + reload segment + nudge
        if (stallMs >= 6500 && recoveryStage < 2) {
          recoveryStage = 2;
          if (activeHlsInstance) {
            try {
              if (Array.isArray(activeHlsInstance.levels) && activeHlsInstance.levels.length > 1) {
                activeHlsInstance.nextLevel = 0;
                activeHlsInstance.currentLevel = 0;
              }
              activeHlsInstance.startLoad();
            } catch {}
          }
          snapToBufferedStart(true);
          try {
            const p = videoEl.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
          return;
        }

        // Stage 3 (11.0s frozen with zero frames rendered): switch iOS to Apple Native HLS or failover to backup server
        if (stallMs >= 11000 && recoveryStage < 3 && !hasEverProgressed) {
          recoveryStage = 3;
          stopPlaybackWatchdog();
          if (hasNativeAppleHls && activeHlsInstance && /^https?:\/\//i.test(srcObj.url)) {
            try { activeHlsInstance.destroy(); } catch {}
            activeHlsInstance = null;
            mountNativeDirectVideo(srcObj.url);
            return;
          }
          if (sourceIdx + 1 < bundle.sources.length) {
            mountCustomBundleSource(bundle, sourceIdx + 1, seekSec, tokenGuard);
          } else {
            if (bundle.provider) failedProviders.add(bundle.provider);
            autoFallbackToNextServer(tokenGuard);
          }
        }
      }, 1500);
    };

    const normalizeStandardQualityTier = (lv) => {
      const h = Number(lv?.height || 0);
      const w = Number(lv?.width || 0);
      if (w >= 3600 || h >= 2000) return 2160;
      if (w >= 2400 || h >= 1350) return 1440;
      if (w >= 1800 || h >= 1000) return 1080;
      if (w >= 1200 || h >= 680) return 720;
      if (w >= 820 || h >= 460) return 480;
      if (w >= 600 || h >= 300) return 360;
      return h;
    };

    const parseNativeMasterVariants = (m3u8Text, baseUrl) => {
      if (!m3u8Text || !/#EXT-X-STREAM-INF/i.test(m3u8Text)) return [];
      const lines = String(m3u8Text).split(/\r?\n/);
      const out = [];
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i].trim();
        if (!/^#EXT-X-STREAM-INF:/i.test(ln)) continue;
        let uriIdx = i + 1;
        while (uriIdx < lines.length && (!lines[uriIdx].trim() || lines[uriIdx].trim().startsWith('#'))) {
          uriIdx++;
        }
        if (uriIdx >= lines.length) continue;
        const rawUri = lines[uriIdx].trim();
        let absUri = rawUri;
        try { absUri = new URL(rawUri, new URL(baseUrl, window.location.origin)).href; } catch {}
        const resM = ln.match(/RESOLUTION=(\d+)x(\d+)/i);
        const bwM = ln.match(/BANDWIDTH=(\d+)/i);
        const width = resM ? Number(resM[1]) : 0;
        const height = resM ? Number(resM[2]) : 0;
        const bitrate = bwM ? Number(bwM[1]) : 0;
        out.push({
          idx: out.length,
          width,
          height,
          bitrate,
          stdHeight: normalizeStandardQualityTier({ width, height }),
          uri: absUri
        });
        i = uriIdx;
      }
      return out;
    };

    const buildQualityFilteredUrl = (baseDirectUrl, pickedVariant) => {
      if (!pickedVariant) return baseDirectUrl;
      const isLocalHlsProxy = /^\/api\/hls-proxy\b/i.test(baseDirectUrl) || baseDirectUrl.includes('/api/hls-proxy');
      if (isLocalHlsProxy) {
        try {
          const u = new URL(baseDirectUrl, window.location.origin);
          const qParam = pickedVariant.stdHeight > 0 ? String(pickedVariant.stdHeight) : `idx:${pickedVariant.idx}`;
          u.searchParams.set('q', qParam);
          return baseDirectUrl.startsWith('/') ? `${u.pathname}${u.search}` : u.href;
        } catch {}
      }
      return pickedVariant.uri || baseDirectUrl;
    };

    let nativeSelectedQualityVal = 'auto';

    const mountNativeDirectVideo = (directUrl, initialSeekOverride = null, skipQualityInit = false) => {
      if (tokenGuard !== activeStreamToken || !videoEl) return;
      const effectiveSeek = initialSeekOverride !== null ? Number(initialSeekOverride || 0) : seekSec;
      if (nativeAudioTrackCleanup) {
        try { nativeAudioTrackCleanup(); } catch {}
        nativeAudioTrackCleanup = null;
      }
      try { videoEl.disableRemotePlayback = false; } catch {}
      videoEl.src = directUrl;
      videoEl.load();
      startPlaybackWatchdog();

      if (!skipQualityInit && isHlsStream) {
        const baseCleanUrl = srcObj.url;
        const applyNativeVariants = (m3u8Text) => {
          if (tokenGuard !== activeStreamToken) return;
          const variants = parseNativeMasterVariants(m3u8Text, baseCleanUrl);
          if (variants.length > 1) {
            const seenHeights = new Set();
            const qItems = [{ value: 'auto', label: '⚡ Auto (Recommended)', short: 'Auto', variant: null }];
            variants
              .slice()
              .sort((a, b) => (b.stdHeight - a.stdHeight) || (b.width - a.width) || (b.bitrate - a.bitrate))
              .forEach((v) => {
                const hKey = v.stdHeight > 0 ? `${v.stdHeight}p` : `${Math.round(v.bitrate / 1000)}k`;
                if (seenHeights.has(hKey)) return;
                seenHeights.add(hKey);
                const tag = v.stdHeight >= 2000
                  ? `✨ ${v.stdHeight}p (4K UHD)`
                  : v.stdHeight >= 1080
                    ? `${v.stdHeight}p Full HD`
                    : v.stdHeight >= 720
                      ? `${v.stdHeight}p HD`
                      : `${hKey} SD`;
                qItems.push({ value: hKey, label: tag, short: hKey, variant: v });
              });
            if (qItems.length > 1) {
              const onPickNativeQuality = (val) => {
                const nextVal = String(val || 'auto');
                const picked = qItems.find(x => String(x.value) === nextVal) || qItems[0];
                if (nativeSelectedQualityVal === nextVal) return;
                nativeSelectedQualityVal = nextVal;
                renderQualityOptions(qItems, nativeSelectedQualityVal, onPickNativeQuality);
                const resumeAt = Number(videoEl?.currentTime || 0);
                const switchedUrl = nextVal === 'auto'
                  ? baseCleanUrl
                  : buildQualityFilteredUrl(baseCleanUrl, picked.variant);
                showPlayerLoading();
                showPlayerToast(`Quality: ${picked.short || picked.label}`, 'hd');
                mountNativeDirectVideo(switchedUrl, resumeAt, true);
              };
              renderQualityOptions(qItems, nativeSelectedQualityVal, onPickNativeQuality);
            }
          } else {
            const fixedQ = srcObj.quality || '720p HD';
            renderQualityOptions(
              [{ value: 'auto', label: `⚡ Auto (${fixedQ} • Single Quality)`, short: fixedQ.replace(/\s+HD$/i, '') }],
              'auto',
              () => {}
            );
          }
        };

        if (srcObj.inlineM3u8Text) {
          applyNativeVariants(srcObj.inlineM3u8Text);
        } else if (baseCleanUrl) {
          fetch(baseCleanUrl, { cache: 'force-cache' })
            .then(r => (r.ok ? r.text() : ''))
            .then(txt => { if (txt) applyNativeVariants(txt); })
            .catch(() => {});
        }
      }

      let nativeAutoHindiApplied = false;
      const syncNativeAudioTracks = () => {
        if (tokenGuard !== activeStreamToken || !videoEl) return;
        const tracks = videoEl.audioTracks;
        if (!nativeAutoHindiApplied && tracks && tracks.length > 1) {
          let hindiIdx = -1;
          for (let i = 0; i < tracks.length; i++) {
            const b = classifyAudioBucket(tracks[i]?.label || tracks[i]?.language);
            if (b === 'hindi') { hindiIdx = i; break; }
          }
          if (hindiIdx >= 0) {
            nativeAutoHindiApplied = true;
            if (!tracks[hindiIdx].enabled) {
              for (let j = 0; j < tracks.length; j++) {
                try { tracks[j].enabled = (j === hindiIdx); } catch {}
              }
            }
          }
        }
        rebuildUnifiedAudioMenu(bundle, sourceIdx);
      };

      const audioTrackList = videoEl.audioTracks;
      if (audioTrackList && typeof audioTrackList.addEventListener === 'function') {
        audioTrackList.addEventListener('addtrack', syncNativeAudioTracks);
        audioTrackList.addEventListener('change', syncNativeAudioTracks);
        nativeAudioTrackCleanup = () => {
          try { audioTrackList.removeEventListener('addtrack', syncNativeAudioTracks); } catch {}
          try { audioTrackList.removeEventListener('change', syncNativeAudioTracks); } catch {}
        };
      }

      let nativeReadyHandled = false;
      const onNativeReady = () => {
        if (nativeReadyHandled || tokenGuard !== activeStreamToken) return;
        nativeReadyHandled = true;
        syncNativeAudioTracks();
        if (effectiveSeek > 2) {
          try { videoEl.currentTime = effectiveSeek; } catch {}
        }
        snapToBufferedStart(false);
        videoEl.play().then(() => {
          hidePlayerLoading();
        }).catch(() => {
          hidePlayerLoading();
          showTapToPlay();
        });
      };
      videoEl.addEventListener('loadedmetadata', onNativeReady, { once: true });
      videoEl.addEventListener('canplay', onNativeReady, { once: true });
      videoEl.addEventListener('loadeddata', syncNativeAudioTracks, { once: true });
      videoEl.addEventListener('playing', syncNativeAudioTracks, { once: true });

      // On iOS Safari (especially Low Power / cellular mode), AVPlayer may defer metadata until the user taps Play.
      // Reveal the Play button promptly after 2.2s if still paused so Tap #1 starts hardware playback immediately!
      if (isIOSDevice) {
        setTimeout(() => {
          if (tokenGuard !== activeStreamToken || !videoEl || videoEl.hidden) return;
          if (videoEl.paused && !isUserManuallyPaused && (!tapToPlayOverlay || tapToPlayOverlay.hidden)) {
            hidePlayerLoading();
            showTapToPlay();
          }
        }, 2200);
      }

      videoEl.onerror = () => {
        if (tokenGuard !== activeStreamToken) return;
        stopPlaybackWatchdog();
        if (skipQualityInit && nativeSelectedQualityVal !== 'auto') {
          nativeSelectedQualityVal = 'auto';
          mountNativeDirectVideo(srcObj.url, Number(videoEl?.currentTime || effectiveSeek || 0), true);
          return;
        }
        if (sourceIdx + 1 < bundle.sources.length) {
          mountCustomBundleSource(bundle, sourceIdx + 1, effectiveSeek, tokenGuard);
        } else {
          if (bundle.provider) failedProviders.add(bundle.provider);
          autoFallbackToNextServer(tokenGuard);
        }
      };
    };

    // On iPhone/iPad Safari, prefer Apple's native hardware AVPlayer HLS FIRST (avoids ManagedMediaSource startup stalls & double pause/play!)
    if (isHlsStream && window.Hls && window.Hls.isSupported() && !(isIOSDevice && hasNativeAppleHls)) {
      // WebKit ManagedMediaSource on non-iOS Safari (macOS) requires disableRemotePlayback = true before attachMedia
      if (useManagedMediaSource) {
        try { videoEl.disableRemotePlayback = true; } catch {}
      }

      // Mount pre-verified absolutized M3U8 via instant 0ms Blob URL on non-iOS browsers
      let primaryLoadUrl = srcObj.url;
      if (!isIOSDevice && srcObj.inlineM3u8Text) {
        const instantBlobUrl = URL.createObjectURL(new Blob([srcObj.inlineM3u8Text], { type: 'application/vnd.apple.mpegurl' }));
        activeBlobTrackUrls.push(instantBlobUrl);
        primaryLoadUrl = instantBlobUrl;
      }

      const hls = new window.Hls({
        enableWorker: true,
        autoStartLoad: true,
        startPosition: seekSec > 2 ? seekSec : -1,
        startLevel: 0,
        abrEwmaDefaultEstimate: 1800000,
        abrBandWidthFactor: 0.85,
        abrBandWidthUpFactor: 0.7,
        maxBufferLength: 24,
        maxMaxBufferLength: 45,
        backBufferLength: 20,
        maxBufferHole: 1.5,
        nudgeOffset: 0.25,
        nudgeMaxRetry: 10,
        highBufferWatchdogPeriod: 1,
        maxFragLookUpTolerance: 0.5,
        startFragPrefetch: true,
        manifestLoadingTimeOut: 14000,
        manifestLoadingMaxRetry: 3,
        levelLoadingTimeOut: 14000,
        levelLoadingMaxRetry: 4,
        fragLoadingTimeOut: 18000,
        fragLoadingMaxRetry: 5,
        fragLoadingRetryDelay: 500
      });
      activeHlsInstance = hls;
      startPlaybackWatchdog();

      selectedQualityVal = '-1';

      const syncHlsMenus = () => {
        if (tokenGuard !== activeStreamToken) return;
        // 1. Sync Unified Multi-Audio Menu (HLS audioTracks + Cross-Engine Dubs)
        rebuildUnifiedAudioMenu(bundle, sourceIdx);

        // 2. Sync HLS Video Quality Renditions (normalizes CinemaScope 1920x804 -> 1080p, 1280x536 -> 720p, 720x302 -> 360p)
        if (Array.isArray(hls.levels) && hls.levels.length > 0) {
          const seenHeights = new Set();
          const qItems = [{ value: '-1', label: '⚡ Auto (Recommended)', short: 'Auto' }];
          const indexedLevels = hls.levels.map((lv, idx) => ({
            idx,
            stdHeight: normalizeStandardQualityTier(lv),
            height: Number(lv.height || 0),
            width: Number(lv.width || 0),
            bitrate: Number(lv.bitrate || 0)
          })).sort((a, b) => (b.stdHeight - a.stdHeight) || (b.width - a.width) || (b.bitrate - a.bitrate));
          indexedLevels.forEach(lv => {
            const hKey = lv.stdHeight > 0 ? `${lv.stdHeight}p` : `${Math.round(lv.bitrate / 1000)}k`;
            if (seenHeights.has(hKey)) return;
            seenHeights.add(hKey);
            const tag = lv.stdHeight >= 2000
              ? `✨ ${lv.stdHeight}p (4K UHD)`
              : lv.stdHeight >= 1080
                ? `${lv.stdHeight}p Full HD`
                : lv.stdHeight >= 720
                  ? `${lv.stdHeight}p HD`
                  : `${hKey} SD`;
            qItems.push({ value: String(lv.idx), label: tag, short: hKey });
          });
          const onPickQuality = (val) => {
            selectedQualityVal = String(val);
            const numVal = Number(val);
            hls.nextLevel = numVal;
            hls.currentLevel = numVal;
            renderQualityOptions(qItems, selectedQualityVal, onPickQuality);
            const pickedItem = qItems.find(x => String(x.value) === selectedQualityVal);
            if (pickedItem) showPlayerToast(`Quality: ${pickedItem.short || pickedItem.label}`, 'hd');
          };
          const activeQVal = hls.autoLevelEnabled ? '-1' : (selectedQualityVal !== '-1' ? selectedQualityVal : String(hls.currentLevel));
          renderQualityOptions(qItems, activeQVal, onPickQuality);
        }

        // 3. Sync Unified Subtitles Menu (HLS native + Provider + OpenSubtitles v3)
        if (Array.isArray(hls.subtitleTracks) && hls.subtitleTracks.length > 0) {
          const osList = cachedOpenSubsForEp.epKey === epKey ? cachedOpenSubsForEp.list : [];
          rebuildUnifiedSubtitlesMenu(bundle, osList);
        }
      };

      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (tokenGuard !== activeStreamToken) return;
        syncHlsMenus();
        if (seekSec > 2) {
          try { videoEl.currentTime = seekSec; } catch {}
        }
        snapToBufferedStart(false);
        videoEl.play().then(() => {
          if (videoEl.readyState >= 3) hidePlayerLoading();
        }).catch(() => {
          hidePlayerLoading();
          showTapToPlay();
        });
      });

      hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsMenus);
      hls.on(window.Hls.Events.AUDIO_TRACK_SWITCHED, syncHlsMenus);
      hls.on(window.Hls.Events.SUBTITLE_TRACKS_UPDATED, syncHlsMenus);
      hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
        if (tokenGuard !== activeStreamToken) return;
        snapToBufferedStart(false);
        if (!hasEverProgressed && !isUserManuallyPaused && videoEl.paused && (!tapToPlayOverlay || tapToPlayOverlay.hidden)) {
          videoEl.play().catch(() => {
            hidePlayerLoading();
            showTapToPlay();
          });
        }
        if (videoEl.readyState >= 2) hidePlayerLoading();
      });

      let retriedHttpSource = false;
      let retriedViaLocalProxy = false;
      let retriedNativeAppleHls = false;
      let mediaRecovered = false;
      let corruptFragCount = 0;

      const failoverCurrentHlsSource = () => {
        stopPlaybackWatchdog();
        try { hls.destroy(); } catch {}
        if (activeHlsInstance === hls) activeHlsInstance = null;
        if (sourceIdx + 1 < bundle.sources.length) {
          mountCustomBundleSource(bundle, sourceIdx + 1, seekSec, tokenGuard);
        } else {
          if (bundle.provider) failedProviders.add(bundle.provider);
          autoFallbackToNextServer(tokenGuard);
        }
      };

      hls.on(window.Hls.Events.ERROR, (_ev, errData) => {
        if (tokenGuard !== activeStreamToken) return;
        // Proactively recover from non-fatal HLS buffer stalls / PTS gaps without waiting on user pause/play
        if (!errData?.fatal) {
          if (errData?.details === 'bufferStalledError' || errData?.details === 'bufferNudgeOnStall') {
            snapToBufferedStart(true);
            if (!videoEl.paused && !isUserManuallyPaused) {
              videoEl.play().catch(() => {});
            }
          } else if (
            !hasEverProgressed &&
            (errData?.details === 'fragParsingError' || errData?.details === 'bufferAddCodecError' || errData?.details === 'bufferAppendError')
          ) {
            corruptFragCount++;
            if (corruptFragCount >= 2) {
              failoverCurrentHlsSource();
            }
          }
          return;
        }
        if (errData.type === window.Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered && corruptFragCount < 2) {
          mediaRecovered = true;
          try { hls.recoverMediaError(); return; } catch {}
        }
        if (!retriedHttpSource && primaryLoadUrl.startsWith('blob:') && /^https?:\/\//i.test(srcObj.url)) {
          retriedHttpSource = true;
          try {
            hls.loadSource(srcObj.url);
            hls.startLoad();
            return;
          } catch {}
        }
        if (!retriedViaLocalProxy && /^https?:\/\//i.test(srcObj.url) && !srcObj.url.includes('/api/hls-proxy')) {
          retriedViaLocalProxy = true;
          const proxied = srcObj.fallbackUrl || `/api/hls-proxy/master.m3u8?url=${encodeURIComponent(srcObj.url)}&segs=1`;
          try {
            hls.loadSource(proxied);
            hls.startLoad();
            return;
          } catch {}
        }
        // Seamless Apple Native HLS fallback on Safari / iOS using real HTTPS URL (never blob:)
        if (!retriedNativeAppleHls && hasNativeAppleHls && /^https?:\/\//i.test(srcObj.url) && corruptFragCount < 2) {
          retriedNativeAppleHls = true;
          try { hls.destroy(); } catch {}
          if (activeHlsInstance === hls) activeHlsInstance = null;
          mountNativeDirectVideo(srcObj.url);
          return;
        }
        failoverCurrentHlsSource();
      });

      hls.loadSource(primaryLoadUrl);
      hls.attachMedia(videoEl);
      return;
    }

    // Direct MP4 / MKV / Apple Native HLS playback inside #novaInlineVideo (always real HTTPS URL, never blob:)
    mountNativeDirectVideo(srcObj.url);
  };

  // ==================== SERVER STRIP & PLAYBACK ORCHESTRATION ====================
  let failedServerIds = new Set();
  let failedProviders = new Set();

  const syncHeaderStatusUI = () => {
    if (adShieldText) {
      adShieldText.textContent = trailerMode ? 'OFFICIAL TRAILER' : 'NOVA PLAY';
    }
  };

  const renderServerButtons = () => {
    // Manual server strip intentionally hidden — Smart Auto + Audio menu handle stream selection automatically
  };

  const showUnavailableInCustomPlayer = () => {
    destroyActiveHlsAndTracks();
    if (isPlayerLocked) setPlayerLocked(false);
    hideUpNextCard();
    if (skipIntroBtn) skipIntroBtn.hidden = true;
    if (epDrawerEl) epDrawerEl.hidden = true;
    if (videoEl) videoEl.hidden = true;
    if (customControlBar) customControlBar.hidden = true;
    if (topBrandEl) topBrandEl.hidden = true;
    if (topActionsEl) topActionsEl.hidden = true;
    if (audioSubsModal) audioSubsModal.hidden = true;
    if (iframeHost) {
      iframeHost.hidden = true;
      iframeHost.innerHTML = '';
    }
    if (previewImg) previewImg.hidden = false;
    if (centerOverlay) centerOverlay.hidden = true;
    if (statusBadge) {
      statusBadge.textContent = isFutureRelease ? `COMING SOON • ${releaseYear}` : 'TEMPORARY DOWN';
    }
    if (isFutureRelease) {
      showPlayerError(
        `Coming Soon (${releaseYear})`,
        `${title} is not released yet (${rawReleaseDate}). Streaming will be available after release.`,
        'event_upcoming'
      );
    } else {
      showPlayerError(
        'Temporary Down',
        'This title’s streaming server is temporarily down. It will play again automatically once back online.',
        'cloud_off'
      );
    }
  };

  const autoFallbackToNextServer = (tokenGuard, skipRemainingCustom = false) => {
    if (tokenGuard !== activeStreamToken) return;
    const curSrv = FMHY_SERVERS[activeServerIdx];
    const lastFailedProv = activeResolvedBundle?.provider || (curSrv?.provider && curSrv.provider !== 'auto' ? curSrv.provider : '');
    if (curSrv) {
      failedServerIds.add(curSrv.id);
      if (curSrv.provider && curSrv.provider !== 'auto') failedProviders.add(curSrv.provider);
    }

    // 1. If another pre-verified custom bundle already finished in the parallel background check, animate switch & mount!
    if (!skipRemainingCustom) {
      const readyBackup = getNextVerifiedBackupBundle(mediaType, tmdbId, activeSeason, activeEpisode, failedProviders);
      if (readyBackup) {
        const matchIdx = FMHY_SERVERS.findIndex(s => s.provider === readyBackup.provider);
        if (matchIdx >= 0) {
          activeServerIdx = matchIdx;
          syncHeaderStatusUI();
        }
        startServerSwitcher('Switching to backup server node...', { isFailover: true, failedProvider: lastFailedProv });
        setTimeout(() => {
          if (tokenGuard !== activeStreamToken) return;
          mountCustomBundleSource(readyBackup, 0, getSavedResumeTime(), tokenGuard).catch(() => {
            failedProviders.add(readyBackup.provider);
            autoFallbackToNextServer(tokenGuard, true);
          });
        }, 320);
        return;
      }
    }

    // 2. If Smart Auto already probed all direct engines (or skipRemainingCustom is set), stop cleanly inside Custom Player
    if (skipRemainingCustom || curSrv?.provider === 'auto') {
      showUnavailableInCustomPlayer();
      return;
    }

    const nextIdx = FMHY_SERVERS.findIndex((s, i) =>
      i !== activeServerIdx &&
      s.mode === 'custom' &&
      !failedServerIds.has(s.id) &&
      !(s.provider && failedProviders.has(s.provider))
    );
    if (nextIdx >= 0) {
      activeServerIdx = nextIdx;
      startPlayback();
    } else {
      showUnavailableInCustomPlayer();
    }
  };

  const startPlayback = async () => {
    isPlayingLive = true;
    const myToken = ++activeStreamToken;
    hidePlayerError();
    hideUpNextCard();
    if (skipIntroBtn) skipIntroBtn.hidden = true;
    syncHeaderStatusUI();

    if (hasSeasons) {
      try { localStorage.setItem(epMemKey, JSON.stringify({ s: activeSeason, e: activeEpisode })); } catch {}
      if ($('activeEpStageLabel')) $('activeEpStageLabel').textContent = `Season ${activeSeason} • Episode ${activeEpisode}`;
      if ($('primaryPlayBtnLabel')) $('primaryPlayBtnLabel').textContent = `Play S${activeSeason}:E${activeEpisode}`;
      if (topTitleEl) topTitleEl.textContent = `${title} • S${activeSeason}:E${activeEpisode}`;
      if (syncPrevNextStageButtonsFn) syncPrevNextStageButtonsFn();
      if (refreshInPlayerDrawerFn) refreshInPlayerDrawerFn();
    }

    // 1. Official YouTube Trailer Mode (only when user explicitly taps Trailer)
    if (trailerMode && trailer) {
      destroyActiveHlsAndTracks();
      if (isPlayerLocked) setPlayerLocked(false);
      if (epDrawerEl) epDrawerEl.hidden = true;
      if (videoEl) videoEl.hidden = true;
      if (customControlBar) customControlBar.hidden = true;
      if (topBrandEl) topBrandEl.hidden = true;
      if (topActionsEl) topActionsEl.hidden = true;
      if (audioSubsModal) audioSubsModal.hidden = true;
      if (previewImg) previewImg.hidden = true;
      if (centerOverlay) centerOverlay.hidden = true;
      hidePlayerLoading();
      hidePlayerError();
      if (statusBadge) statusBadge.textContent = 'OFFICIAL TRAILER';
      if (iframeHost) {
        iframeHost.hidden = false;
        iframeHost.innerHTML = `
          <iframe
            src="https://www.youtube.com/embed/${encodeURIComponent(trailer.key)}?autoplay=1&rel=0"
            class="w-full h-full border-0 bg-black"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowfullscreen
          ></iframe>`;
      }
      return;
    }

    const srv = FMHY_SERVERS[activeServerIdx] || FMHY_SERVERS[0];

    // 2. 100% Native NOVA PLAY Custom HTML5 Player Mode (Automatic Smart Source Selection)
    destroyActiveHlsAndTracks();
    if (iframeHost) {
      iframeHost.hidden = true;
      iframeHost.innerHTML = '';
    }
    if (centerOverlay) centerOverlay.hidden = true;
    if (statusBadge) {
      statusBadge.textContent = hasSeasons
        ? `NOVA 4K • S${activeSeason}E${activeEpisode}`
        : '4K ULTRA HD';
    }
    showPlayerLoading(
      hasSeasons
        ? `Matching fastest server for Season ${activeSeason} • Episode ${activeEpisode}...`
        : 'Matching fastest ad-free 4K server node...',
      { mode: 'scanner', forceRestart: true }
    );

    try {
      const streamMeta = {
        title,
        year: releaseYear,
        origLang: origMovieLang,
        isAnime: isAnimeTitle,
        isAnimation: isAnimationTitle
      };
      let bundle = null;
      const pendingEarly = (earlyStreamPromise && srv.provider === 'auto' && !trailerMode && activeSeason === earlyS && activeEpisode === earlyE)
        ? earlyStreamPromise
        : null;
      if (pendingEarly) earlyStreamPromise = null;
      try {
        bundle = pendingEarly
          ? await pendingEarly
          : await resolveNovaCustomStream(srv.provider, mediaType, tmdbId, activeSeason, activeEpisode, streamMeta);
      } catch (firstErr) {
        if (myToken !== activeStreamToken) return;
        // Automatic silent retry pass on cold-start / transient upstream failure (eliminates "reload to fix")
        if (srv.provider === 'auto' && !isFutureRelease) {
          if (scannerSublineEl) scannerSublineEl.textContent = 'Switching to secondary backup cluster...';
          await new Promise(r => setTimeout(r, 650));
          if (myToken !== activeStreamToken) return;
          bundle = await resolveNovaCustomStream('auto', mediaType, tmdbId, activeSeason, activeEpisode, {
            ...streamMeta,
            bypassCache: true
          });
        } else {
          throw firstErr;
        }
      }
      if (myToken !== activeStreamToken) return;
      if (statusBadge) {
        statusBadge.textContent = hasSeasons
          ? `4K ULTRA HD • S${activeSeason}E${activeEpisode}`
          : '4K ULTRA HD';
      }
      await mountCustomBundleSource(bundle, 0, getSavedResumeTime(), myToken);
    } catch (err) {
      console.warn('[NOVA Custom Player] Direct resolver fallback:', err);
      if (myToken !== activeStreamToken) return;
      if (srv.provider && srv.provider !== 'auto') failedProviders.add(srv.provider);
      autoFallbackToNextServer(myToken, Boolean(err?.allDirectExhausted));
    }
  };

  renderServerButtons();
  syncHeaderStatusUI();

  if (centerOverlay) centerOverlay.onclick = () => { trailerMode = false; startPlayback(); };
  if ($('centerPlayBtn')) $('centerPlayBtn').onclick = (e) => { e.stopPropagation(); trailerMode = false; startPlayback(); };
  if ($('watchPreviewBtn')) {
    $('watchPreviewBtn').onclick = (e) => {
      e.preventDefault();
      trailerMode = false;
      startPlayback();
      $('preview-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }
  if ($('heroTrailerBtn') && trailer) {
    $('heroTrailerBtn').onclick = () => {
      trailerMode = true;
      startPlayback();
      $('preview-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }
  if ($('shareTitleBtn')) {
    $('shareTitleBtn').onclick = async () => {
      const slugPart = novaSlugify(title || vRow?.id || tmdbId || 'title');
      const shareUrl = `${window.location.origin}/watch/${encodeURIComponent(slugPart)}`;
      const ratingPart = details.vote_average ? ` • ★ ${Number(details.vote_average).toFixed(1)}` : '';
      const shareTitle = `${title}${releaseYear ? ` (${releaseYear})` : ''}${ratingPart} | NOVA PLAY`;
      const shareText = `Watch ${title}${releaseYear ? ` (${releaseYear})` : ''} free in 4K HDR on NOVA PLAY:`;
      try {
        if (navigator.share) {
          await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
          return;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        const lbl = $('shareTitleBtnText');
        if (lbl) {
          lbl.textContent = 'Link Copied!';
          setTimeout(() => { lbl.textContent = 'Share'; }, 2200);
        }
        showPlayerToast('Share link copied! Poster preview ready', 'share');
      } catch {
        showPlayerToast(shareUrl, 'link');
      }
    };
  }
  if ($('novaErrorRetryBtn')) {
    $('novaErrorRetryBtn').onclick = () => {
      trailerMode = false;
      earlyStreamPromise = null;
      failedServerIds.clear();
      failedProviders.clear();
      clearStreamCacheForTitle(mediaType, tmdbId, activeSeason, activeEpisode);
      activeServerIdx = 0;
      startPlayback();
    };
  }
  if ($('novaErrorTrailerBtn') && trailer) {
    $('novaErrorTrailerBtn').onclick = () => {
      trailerMode = true;
      startPlayback();
    };
  }
  if ($('switchServerQuickBtn')) {
    $('switchServerQuickBtn').onclick = () => {
      trailerMode = false;
      earlyStreamPromise = null;
      failedServerIds.clear();
      failedProviders.clear();
      activeServerIdx = (activeServerIdx + 1) % FMHY_SERVERS.length;
      startPlayback();
    };
  }
  if ($('adShieldToggleBtn')) {
    $('adShieldToggleBtn').onclick = () => {
      if (barSettingsBtn && customControlBar && !customControlBar.hidden) {
        barSettingsBtn.click();
      }
    };
  }
  if ($('reloadStreamBtn')) {
    $('reloadStreamBtn').onclick = () => {
      trailerMode = false;
      earlyStreamPromise = null;
      failedServerIds.clear();
      failedProviders.clear();
      clearStreamCacheForTitle(mediaType, tmdbId, activeSeason, activeEpisode);
      activeServerIdx = 0;
      startPlayback();
    };
  }

  if (isPlayingLive) {
    startPlayback();
  }

  // ==================== CONTENT TABS BAR ====================
  document.querySelectorAll('#netflixDetailTabs [data-nf-tab]').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.getAttribute('data-nf-tab');
      document.querySelectorAll('#netflixDetailTabs [data-nf-tab]').forEach(b => {
        const act = b.getAttribute('data-nf-tab') === target;
        b.className = `py-3.5 text-xs sm:text-sm font-extrabold uppercase tracking-wider ${act ? 'text-white border-t-4 border-[#E50914]' : 'text-[#808080] hover:text-white border-t-4 border-transparent'} whitespace-nowrap transition-all`;
      });
      if (target === 'episodes') $('seasons-hub')?.scrollIntoView({ behavior: 'smooth' });
      else if (target === 'similar') $('similarSection')?.scrollIntoView({ behavior: 'smooth' });
      else if (target === 'cast') $('castDetailsSection')?.scrollIntoView({ behavior: 'smooth' });
    });
  });

  // ==================== MY LIST, RATE & SHARE ====================
  const syncFav = () => {
    const favs = read('nova_favorites').map(String);
    const saved = favs.includes(String(virtualId));
    if ($('heroFavIcon')) $('heroFavIcon').textContent = saved ? 'check' : 'add';
    if ($('heroFavLabel')) $('heroFavLabel').textContent = saved ? 'In My List' : 'My List';
    if ($('topFavBtn')) {
      $('topFavBtn').className = saved
        ? 'w-8 h-8 rounded bg-[#E50914] flex items-center justify-center text-white shadow border border-white/40 transition-all'
        : 'w-8 h-8 rounded bg-[#242424] hover:bg-[#333333] flex items-center justify-center text-white/80 shadow border border-white/20 transition-all';
    }
  };
  const toggleFav = () => {
    let favs = read('nova_favorites').map(String);
    const sid = String(virtualId);
    favs = favs.includes(sid) ? favs.filter(x => x !== sid) : [sid, ...favs];
    write('nova_favorites', favs);
    syncFav();
  };
  if ($('heroFavBtn')) $('heroFavBtn').onclick = toggleFav;
  if ($('topFavBtn')) $('topFavBtn').onclick = toggleFav;
  syncFav();

  if ($('heroLikeBtn')) {
    const likeKey = `nova_liked_${virtualId}`;
    const syncLike = () => {
      const liked = localStorage.getItem(likeKey) === '1';
      if ($('heroLikeIcon')) $('heroLikeIcon').style.fontVariationSettings = `'FILL' ${liked ? 1 : 0}`;
      if ($('heroLikeLabel')) $('heroLikeLabel').textContent = liked ? 'Rated' : 'Rate';
    };
    $('heroLikeBtn').onclick = () => {
      localStorage.setItem(likeKey, localStorage.getItem(likeKey) === '1' ? '0' : '1');
      syncLike();
    };
    syncLike();
  }

  if ($('heroShareBtn')) {
    $('heroShareBtn').onclick = async () => {
      try {
        if (navigator.share) await navigator.share({ title, url: location.href });
        else {
          await navigator.clipboard.writeText(location.href);
          if ($('heroShareLabel')) $('heroShareLabel').textContent = 'Copied!';
          setTimeout(() => { if ($('heroShareLabel')) $('heroShareLabel').textContent = 'Share'; }, 1800);
        }
      } catch {}
    };
  }

  // ==================== TV SEASONS, AUTHENTIC NETFLIX EPISODES & IN-PLAYER FULLSCREEN DRAWER ====================
  if (hasSeasons) {
    const seasonTabsHost = $('seasonTabsHost');
    const episodeRangeHost = $('episodeRangeHost');
    const episodesGridHost = $('episodesGridHost');
    const seasonsHubTitle = $('seasonsHubTitle');
    const drawerSeasonTabs = $('drawerSeasonTabs');
    const drawerEpisodesList = $('drawerEpisodesList');
    let viewingSeason = activeSeason;
    let drawerViewingSeason = activeSeason;
    let activeRangeIdx = 0;
    const EP_RANGE_CHUNK = 30;

    const getEpProgress = (sNum, epNum) => {
      try {
        const raw = localStorage.getItem(`nova_watch_pos_${virtualId}_s${sNum}_e${epNum}`);
        if (raw) {
          const p = JSON.parse(raw);
          const cur = Number(p?.cur || 0);
          const dur = Number(p?.dur || 0);
          if (cur > 3 && dur > 30) {
            return { pct: Math.min(100, Math.max(0, Math.round((cur / dur) * 100))), cur, dur };
          }
        }
      } catch {}
      try {
        const map = JSON.parse(localStorage.getItem('nova_watch_progress_map_v1') || '{}');
        const rec = map[String(virtualId)];
        if (rec && Number(rec.s) === Number(sNum) && Number(rec.e) === Number(epNum)) {
          const cur = Number(rec.cur || 0);
          const dur = Number(rec.dur || 0);
          if (cur > 3 && dur > 30) {
            return { pct: Math.min(100, Math.max(0, Math.round((cur / dur) * 100))), cur, dur };
          }
        }
      } catch {}
      return { pct: 0, cur: 0, dur: 0 };
    };

    const syncPrevNextStageButtons = () => {
      const prevBtn = $('prevEpStageBtn');
      const nextBtn = $('nextEpStageBtn');
      const hasPrev = Boolean(computePrevEpisodeInfo());
      const hasNext = Boolean(computeNextEpisodeInfo());
      if (prevBtn) {
        prevBtn.disabled = !hasPrev;
        prevBtn.classList.toggle('opacity-40', !hasPrev);
        prevBtn.classList.toggle('pointer-events-none', !hasPrev);
      }
      if (nextBtn) {
        nextBtn.disabled = !hasNext;
        nextBtn.classList.toggle('opacity-40', !hasNext);
        nextBtn.classList.toggle('pointer-events-none', !hasNext);
      }
    };
    syncPrevNextStageButtonsFn = syncPrevNextStageButtons;

    const fetchSeasonEpisodesCached = async (sNum) => {
      if (seasonEpisodesCache.has(sNum)) return seasonEpisodesCache.get(sNum);
      const sData = await tmdbFetch(`/tv/${tmdbId}/season/${sNum}`);
      const eps = Array.isArray(sData?.episodes) ? sData.episodes : [];
      seasonEpisodesCache.set(sNum, eps);
      return eps;
    };

    const renderInPlayerDrawer = async (sNum = drawerViewingSeason) => {
      if (!drawerSeasonTabs || !drawerEpisodesList) return;
      drawerViewingSeason = Number(sNum) || activeSeason;

      drawerSeasonTabs.innerHTML = '';
      validSeasons.forEach(s => {
        const isAct = Number(s.season_number) === drawerViewingSeason;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isAct
          ? 'px-1.5 py-0.5 rounded bg-[#E50914] text-white text-[10px] font-extrabold shrink-0 cursor-pointer'
          : 'px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white/80 text-[10px] font-bold shrink-0 cursor-pointer';
        btn.textContent = `S${s.season_number}`;
        btn.onclick = (e) => {
          e.stopPropagation();
          renderInPlayerDrawer(s.season_number);
        };
        drawerSeasonTabs.appendChild(btn);
      });

      let eps = seasonEpisodesCache.get(drawerViewingSeason);
      if (!eps) {
        drawerEpisodesList.innerHTML = `<div class="py-6 text-center text-[11px] text-white/60">Loading Season ${drawerViewingSeason}…</div>`;
        try {
          eps = await fetchSeasonEpisodesCached(drawerViewingSeason);
        } catch {
          drawerEpisodesList.innerHTML = `<div class="py-6 text-center text-[11px] text-red-400">Failed to load episodes</div>`;
          return;
        }
      }

      drawerEpisodesList.innerHTML = '';
      eps.forEach(ep => {
        const epNum = Number(ep.episode_number);
        const isNow = drawerViewingSeason === Number(activeSeason) && epNum === Number(activeEpisode);
        const still = IMG.still(ep.still_path, 'w500') || previewStillUrl;
        const dur = ep.runtime ? `${ep.runtime}m` : '';
        const prog = getEpProgress(drawerViewingSeason, epNum);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `w-full flex items-center gap-2 p-1 sm:p-1.5 rounded-md text-left transition-colors cursor-pointer ${isNow ? 'bg-[#E50914]/20 border border-[#E50914]/65' : 'bg-white/[0.04] hover:bg-white/10 border border-transparent'}`;
        item.innerHTML = `
          <div class="relative w-14 sm:w-20 aspect-video rounded overflow-hidden bg-black shrink-0 border border-white/10">
            <img src="${escapeHTML(still)}" alt="" loading="lazy" class="w-full h-full object-cover"/>
            <span class="absolute bottom-0.5 left-0.5 px-1 rounded-sm bg-black/85 text-[8.5px] font-black text-white leading-tight">E${epNum}</span>
            ${isNow ? `<span class="absolute inset-0 bg-black/45 flex items-center justify-center"><span class="material-symbols-outlined text-[#E50914] text-base">equalizer</span></span>` : ''}
            ${prog.pct > 2 ? `<div class="absolute bottom-0 inset-x-0 h-[2px] bg-white/25"><div class="h-full bg-[#E50914]" style="width:${prog.pct}%"></div></div>` : ''}
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-1">
              <p class="text-[11px] font-semibold ${isNow ? 'text-[#ff4d57]' : 'text-white/95'} truncate">${escapeHTML(ep.name || `Episode ${epNum}`)}</p>
              ${dur ? `<span class="text-[9.5px] text-white/55 shrink-0">${escapeHTML(dur)}</span>` : ''}
            </div>
            <p class="hidden sm:line-clamp-1 text-[10px] text-white/55 mt-0.5">${escapeHTML(ep.overview || `Season ${drawerViewingSeason} • Episode ${epNum}`)}</p>
          </div>
        `;
        item.onclick = (e) => {
          e.stopPropagation();
          if (epDrawerEl) epDrawerEl.hidden = true;
          switchToEpisodeFn(drawerViewingSeason, epNum, false);
        };
        drawerEpisodesList.appendChild(item);
      });
    };

    refreshInPlayerDrawerFn = () => {
      if (epDrawerEl && !epDrawerEl.hidden) {
        renderInPlayerDrawer(drawerViewingSeason);
      }
    };

    if (topEpisodesBtn && epDrawerEl) {
      topEpisodesBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (barSettingsMenu) barSettingsMenu.hidden = true;
        if (barVolPopup) barVolPopup.hidden = true;
        if (audioSubsModal) audioSubsModal.hidden = true;
        const opening = epDrawerEl.hidden;
        epDrawerEl.hidden = !opening;
        if (opening) {
          drawerViewingSeason = activeSeason;
          renderInPlayerDrawer(activeSeason);
          showControlsTemporarily();
        }
      });
    }
    if ($('closeEpDrawerBtn') && epDrawerEl) {
      $('closeEpDrawerBtn').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        epDrawerEl.hidden = true;
        showControlsTemporarily();
      });
    }

    const renderSeasonSelector = () => {
      if (!seasonTabsHost) return;
      seasonTabsHost.innerHTML = '';
      if (validSeasons.length <= 1) {
        const s0 = validSeasons[0];
        const label = document.createElement('h2');
        label.className = 'text-sm sm:text-base font-extrabold text-white tracking-tight';
        label.textContent = s0?.name || `Season ${viewingSeason}`;
        seasonTabsHost.appendChild(label);
        return;
      }
      const wrap = document.createElement('div');
      wrap.className = 'relative inline-flex items-center';
      const sel = document.createElement('select');
      sel.id = 'seasonDropdownSelect';
      sel.setAttribute('aria-label', 'Select Season');
      sel.className = 'appearance-none bg-[#222222] hover:bg-[#2c2c2c] border border-white/20 focus:border-[#E50914] focus:outline-none rounded-md pl-3.5 pr-9 py-2 text-xs sm:text-sm font-extrabold text-white cursor-pointer transition-colors';
      validSeasons.forEach(s => {
        const opt = document.createElement('option');
        opt.value = String(s.season_number);
        opt.className = 'bg-[#181818] text-white';
        const cnt = Number(s.episode_count || 0);
        opt.textContent = `${s.name || `Season ${s.season_number}`}${cnt > 0 ? ` (${cnt} Ep${cnt === 1 ? '' : 's'})` : ''}`;
        if (Number(s.season_number) === viewingSeason) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', () => {
        loadSeason(Number(sel.value) || 1);
      });
      const chev = document.createElement('span');
      chev.className = 'material-symbols-outlined text-base text-white/80 pointer-events-none absolute right-2.5';
      chev.textContent = 'expand_more';
      wrap.appendChild(sel);
      wrap.appendChild(chev);
      seasonTabsHost.appendChild(wrap);
    };

    const loadSeason = async (sNum) => {
      viewingSeason = Number(sNum) || 1;
      renderSeasonSelector();
      if (episodeRangeHost) {
        episodeRangeHost.innerHTML = '';
        episodeRangeHost.hidden = true;
      }
      episodesGridHost.innerHTML = `<div class="py-8 text-center text-xs text-[#808080]">Loading Season ${viewingSeason} episodes…</div>`;
      try {
        loadedSeasonEpisodes = await fetchSeasonEpisodesCached(viewingSeason);
        const totalInSeason = loadedSeasonEpisodes.length;
        if (seasonsHubTitle) {
          seasonsHubTitle.textContent = `${totalInSeason} Episode${totalInSeason === 1 ? '' : 's'}`;
        }
        // Auto-select the range containing the active episode for long seasons (>30 eps)
        if (viewingSeason === Number(activeSeason) && totalInSeason > EP_RANGE_CHUNK) {
          const activeIdx = loadedSeasonEpisodes.findIndex(e => Number(e.episode_number) === Number(activeEpisode));
          activeRangeIdx = activeIdx >= 0 ? Math.floor(activeIdx / EP_RANGE_CHUNK) : 0;
        } else {
          activeRangeIdx = 0;
        }
        renderEpisodesList();
        syncPrevNextStageButtons();
      } catch {
        episodesGridHost.innerHTML = `<div class="py-8 text-center text-xs text-error">Could not load Season ${viewingSeason} episodes.</div>`;
      }
    };

    const renderEpisodesList = () => {
      episodesGridHost.innerHTML = '';
      const total = loadedSeasonEpisodes.length;

      // Compact range switcher for long anime/series (>30 episodes per season)
      if (episodeRangeHost) {
        if (total > EP_RANGE_CHUNK) {
          const rangeCount = Math.ceil(total / EP_RANGE_CHUNK);
          if (activeRangeIdx >= rangeCount) activeRangeIdx = 0;
          episodeRangeHost.hidden = false;
          episodeRangeHost.innerHTML = '';
          for (let r = 0; r < rangeCount; r++) {
            const startEp = loadedSeasonEpisodes[r * EP_RANGE_CHUNK]?.episode_number ?? (r * EP_RANGE_CHUNK + 1);
            const endEp = loadedSeasonEpisodes[Math.min(total - 1, (r + 1) * EP_RANGE_CHUNK - 1)]?.episode_number ?? Math.min(total, (r + 1) * EP_RANGE_CHUNK);
            const rBtn = document.createElement('button');
            rBtn.type = 'button';
            const isAct = r === activeRangeIdx;
            rBtn.className = isAct
              ? 'px-2.5 py-1 rounded bg-[#E50914] text-white text-[11px] font-extrabold shrink-0 cursor-pointer'
              : 'px-2.5 py-1 rounded bg-[#1f1f1f] hover:bg-[#2c2c2c] border border-white/15 text-white/80 text-[11px] font-bold shrink-0 cursor-pointer';
            rBtn.textContent = `${startEp}–${endEp}`;
            rBtn.onclick = () => {
              activeRangeIdx = r;
              renderEpisodesList();
            };
            episodeRangeHost.appendChild(rBtn);
          }
        } else {
          episodeRangeHost.hidden = true;
          episodeRangeHost.innerHTML = '';
        }
      }

      const slice = total > EP_RANGE_CHUNK
        ? loadedSeasonEpisodes.slice(activeRangeIdx * EP_RANGE_CHUNK, (activeRangeIdx + 1) * EP_RANGE_CHUNK)
        : loadedSeasonEpisodes;

      slice.forEach(ep => {
        const epNum = Number(ep.episode_number);
        const isCurrent = viewingSeason === Number(activeSeason) && epNum === Number(activeEpisode);
        const still = IMG.still(ep.still_path, 'w500') || previewStillUrl;
        const dur = ep.runtime ? `${ep.runtime}m` : '';
        const prog = getEpProgress(viewingSeason, epNum);
        const isWatched = !isCurrent && prog.pct >= 90;
        const isInProgress = !isCurrent && prog.pct > 2 && prog.pct < 90;
        const cleanTitle = ep.name && ep.name.toLowerCase() !== `episode ${epNum}`
          ? `${epNum}. ${ep.name}`
          : `Episode ${epNum}`;
        const overviewText = ep.overview ? ep.overview.trim() : '';

        const row = document.createElement('div');
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.className = `group py-3 px-2.5 sm:px-3.5 rounded-lg transition-colors cursor-pointer border-l-[3px] ${
          isCurrent
            ? 'bg-[#E50914]/[0.12] border-[#E50914]'
            : 'border-transparent hover:bg-white/[0.04] active:bg-white/[0.08]'
        }`;

        row.innerHTML = `
          <div class="flex items-center gap-3 sm:gap-4">
            <div class="relative w-[124px] sm:w-[168px] aspect-video rounded-md overflow-hidden bg-[#181818] border ${isCurrent ? 'border-[#E50914]/75' : 'border-white/10'} shrink-0">
              <img src="${escapeHTML(still)}" alt="${escapeHTML(cleanTitle)}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"/>
              <div class="absolute inset-0 bg-black/30 group-hover:bg-black/15 flex items-center justify-center transition-colors">
                <span class="w-8 h-8 sm:w-9 sm:h-9 rounded-full ${isCurrent ? 'bg-[#E50914] shadow-[0_0_12px_rgba(229,9,20,0.65)]' : 'bg-black/65 border border-white/60'} text-white flex items-center justify-center">
                  <span class="material-symbols-outlined text-[18px]" style="font-variation-settings: 'FILL' 1;">${isCurrent ? 'equalizer' : 'play_arrow'}</span>
                </span>
              </div>
              <span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-sm text-[9.5px] font-black text-white/95 leading-none">E${epNum}</span>
              ${prog.pct > 2 ? `<div class="absolute bottom-0 inset-x-0 h-[3px] bg-white/25"><div class="h-full bg-[#E50914]" style="width:${prog.pct}%"></div></div>` : ''}
            </div>

            <div class="flex-1 min-w-0">
              <div class="flex items-start justify-between gap-2">
                <h4 class="text-[13px] sm:text-sm font-bold leading-snug ${isCurrent ? 'text-[#ff4d57]' : 'text-white'} line-clamp-2">${escapeHTML(cleanTitle)}</h4>
                ${dur ? `<span class="text-[11px] text-[#a3a3a3] font-semibold shrink-0 mt-0.5">${escapeHTML(dur)}</span>` : ''}
              </div>
              <div class="flex items-center flex-wrap gap-1.5 mt-1">
                ${isCurrent ? `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E50914]/20 border border-[#E50914]/45 text-[#ff4d57] text-[10px] font-extrabold uppercase tracking-wide leading-none">Now Playing</span>` : ''}
                ${isWatched ? `<span class="inline-flex items-center gap-0.5 text-[#46d369] text-[10.5px] font-bold leading-none"><span class="material-symbols-outlined text-[13px]">check_circle</span>Watched</span>` : ''}
                ${isInProgress ? `<span class="text-[10.5px] text-white/65 font-semibold leading-none">${Math.max(1, Math.floor(prog.cur / 60))}m watched • ${prog.pct}%</span>` : ''}
              </div>
              ${overviewText ? `<div class="hidden sm:block mt-1.5"><p class="text-xs text-[#a3a3a3] line-clamp-2 leading-relaxed">${escapeHTML(overviewText)}</p></div>` : ''}
            </div>
          </div>
          ${overviewText ? `<p class="sm:hidden text-[11.5px] text-[#a3a3a3] line-clamp-2 leading-snug mt-2">${escapeHTML(overviewText)}</p>` : ''}
        `;

        const triggerPlay = () => switchToEpisodeFn(viewingSeason, epNum, true);
        row.onclick = triggerPlay;
        row.onkeydown = (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerPlay();
          }
        };
        episodesGridHost.appendChild(row);
      });
    };

    switchToEpisodeFn = async (targetS, targetE, shouldScroll = false) => {
      trailerMode = false;
      earlyStreamPromise = null;
      failedServerIds.clear();
      failedProviders.clear();
      activeServerIdx = 0;
      const seasonChanged = Number(targetS) !== Number(activeSeason);
      activeSeason = Number(targetS) || 1;
      activeEpisode = Number(targetE) || 1;
      upNextCanceledKey = '';
      skipIntroDismissedKey = '';
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('s', String(activeSeason));
        u.searchParams.set('e', String(activeEpisode));
        window.history.replaceState(null, '', u.pathname + u.search + u.hash);
      } catch {}
      startPlayback();
      if (seasonChanged || viewingSeason !== activeSeason) {
        await loadSeason(activeSeason);
      } else {
        renderEpisodesList();
        syncPrevNextStageButtons();
      }
      if (shouldScroll) {
        $('preview-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    if ($('prevEpStageBtn')) {
      $('prevEpStageBtn').onclick = async () => {
        const prevInfo = computePrevEpisodeInfo();
        if (!prevInfo) return;
        let targetEp = prevInfo.episode;
        if (prevInfo.season !== activeSeason) {
          try {
            const prevEps = await fetchSeasonEpisodesCached(prevInfo.season);
            if (prevEps.length) targetEp = Number(prevEps[prevEps.length - 1].episode_number) || targetEp;
          } catch {}
        }
        switchToEpisodeFn(prevInfo.season, targetEp, false);
      };
    }
    if ($('nextEpStageBtn')) {
      $('nextEpStageBtn').onclick = () => {
        const nextInfo = computeNextEpisodeInfo();
        if (nextInfo) {
          switchToEpisodeFn(nextInfo.season, nextInfo.episode, false);
        }
      };
    }

    loadSeason(activeSeason);
  }

  // ==================== MORE LIKE THIS ====================
  const recPool = [
    ...(details.recommendations?.results || []),
    ...(details.similar?.results || [])
  ];
  const seenIds = new Set([tmdbId]);
  const simRows = [];
  for (const r of recPool) {
    if (!r.id || seenIds.has(r.id)) continue;
    seenIds.add(r.id);
    const vr = tmdbToNovaVideoRow(r, r.media_type || mediaType);
    if (vr) simRows.push(vr);
    if (simRows.length >= 10) break;
  }

  const simGrid = $('similarGrid');
  if (simGrid && simRows.length) {
    simGrid.innerHTML = '';
    simRows.forEach((vr, idx) => simGrid.appendChild(makeSimilarCard(vr, idx)));
  }
}

load();
