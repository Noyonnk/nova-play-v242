import { supabase } from './supabase.js?v=v264';

const $ = (id) => document.getElementById(id);

const videoEl = $('liveVideoEl');
const ytFrame = $('liveYoutubeFrame');
const playerWrap = $('livePlayerWrap');
const broadcastGrid = $('broadcastGrid');
const overlay = $('livePlayerOverlay');
const spinner = $('liveSpinner');
const overlayTitle = $('liveOverlayTitle');
const overlaySub = $('liveOverlaySub');
const overlayActions = $('liveOverlayActions');
const overlayProxyBtn = $('overlayProxyBtn');
const overlayNextBtn = $('overlayNextBtn');

const liveNowBadge = $('liveNowBadge');
const liveResBadge = $('liveResBadge');
const nowPlayingTitle = $('nowPlayingTitle');
const nowPlayingQuality = $('nowPlayingQuality');
const nowPlayingMeta = $('nowPlayingMeta');
const nowPlayingLogoWrap = $('nowPlayingLogoWrap');

const categoryPillsEl = $('liveCategoryPills');
const channelsGridEl = $('liveChannelsGrid');
const guideListEl = $('liveGuideList');
const channelCountEl = $('liveChannelCount');
const directoryHeading = $('directoryHeading');
const directorySub = $('directorySub');
const directoryShownCount = $('directoryShownCount');

const searchInput = $('liveSearchInput');
const searchClearBtn = $('liveSearchClearBtn');
const favToggleBtn = $('liveFavToggleBtn');
const favIcon = $('liveFavIcon');
const favLabel = $('liveFavLabel');
const serverCycleBtn = $('liveServerCycleBtn');
const serverLabel = $('liveServerLabel');
const retryBtn = $('liveRetryBtn');
const fullscreenBtn = $('liveFullscreenBtn');
const prevChBtn = $('livePrevChBtn');
const nextChBtn = $('liveNextChBtn');
const syncSourcesBtn = $('liveSyncSourcesBtn');
const syncLabel = $('liveSyncLabel');

// Custom Broadcast Controls
const ctrlPlayBtn = $('ctrlPlayBtn');
const ctrlPlayIcon = $('ctrlPlayIcon');
const ctrlPrevBtn = $('ctrlPrevBtn');
const ctrlNextBtn = $('ctrlNextBtn');
const ctrlMuteBtn = $('ctrlMuteBtn');
const ctrlMuteIcon = $('ctrlMuteIcon');
const ctrlVolSlider = $('ctrlVolSlider');
const ctrlLiveSyncBtn = $('ctrlLiveSyncBtn');
const ctrlLiveDot = $('ctrlLiveDot');
const ctrlLiveLabel = $('ctrlLiveLabel');
const ctrlQualityBtn = $('ctrlQualityBtn');
const ctrlQualityLabel = $('ctrlQualityLabel');
const ctrlQualityMenu = $('ctrlQualityMenu');
const ctrlQualityList = $('ctrlQualityList');
const ctrlFullscreenBtn = $('ctrlFullscreenBtn');
const ctrlFsIcon = $('ctrlFsIcon');
const pipBtn = $('livePipBtn');
const theaterTopBtn = $('liveTheaterTopBtn');

// Smart TV Remote OSD
const tvOsdEl = $('liveTvOsd');
const tvOsdNumEl = $('liveTvOsdNum');
const tvOsdNameEl = $('liveTvOsdName');
const tvOsdCatEl = $('liveTvOsdCat');
const tvNumOsdEl = $('liveTvNumOsd');

const STORAGE_FAVS = 'nova_livetv_favs_v1';
const STORAGE_RECENT = 'nova_livetv_recent_v1';
const STORAGE_LAST = 'nova_livetv_last_v1';
const STORAGE_VOL = 'nova_livetv_vol_v1';

let allChannels = [];
let activeCategory = 'All';
let guideMode = 'all'; // 'all' | 'fav' | 'recent'
let searchQuery = '';
let currentChannel = null;
let currentCandidates = [];
let currentCandidateIdx = 0;
let hlsInstance = null;
let playbackToken = 0;
let stallWatchdog = null;
let controlsHideTimer = null;
let tvOsdTimer = null;
let tvNumBuffer = '';
let tvNumTimer = null;
let favoriteIds = loadJsonSet(STORAGE_FAVS);
let recentIds = loadJsonArray(STORAGE_RECENT);

function loadJsonSet(key) {
  try {
    const arr = JSON.parse(localStorage.getItem(key) || '[]');
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

function loadJsonArray(key) {
  try {
    const arr = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

function saveFavorites() {
  try { localStorage.setItem(STORAGE_FAVS, JSON.stringify([...favoriteIds])); } catch {}
}

function pushRecent(ch) {
  if (!ch || !ch.id) return;
  recentIds = [ch.id, ...recentIds.filter((id) => id !== ch.id)].slice(0, 18);
  try {
    localStorage.setItem(STORAGE_RECENT, JSON.stringify(recentIds));
    localStorage.setItem(STORAGE_LAST, ch.id);
  } catch {}
}

function escapeHTML(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function getInitials(name) {
  const words = String(name || 'TV').replace(/[^a-zA-Z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 'TV';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function renderLogoHtml(ch, imgClass = 'w-full h-full object-contain p-1') {
  const initials = escapeHTML(getInitials(ch?.name));
  if (ch && ch.logo) {
    return `<img src="${escapeHTML(ch.logo)}" alt="${escapeHTML(ch.name)}" loading="lazy" class="${imgClass}" onerror="this.remove();this.parentNode.querySelector('.logo-fallback')?.removeAttribute('hidden');"><span class="logo-fallback font-headline-md font-extrabold text-xs tracking-wider text-zinc-300" hidden>${initials}</span>`;
  }
  return `<span class="logo-fallback font-headline-md font-extrabold text-xs tracking-wider text-zinc-300">${initials}</span>`;
}

function showOverlay(title, sub, loading = true, showRecovery = false) {
  if (!overlay) return;
  overlay.hidden = false;
  if (spinner) spinner.hidden = !loading;
  if (overlayTitle) overlayTitle.textContent = title;
  if (overlaySub) overlaySub.textContent = sub || '';
  if (overlayActions) overlayActions.hidden = !showRecovery;
}

function hideOverlay() {
  if (overlay) overlay.hidden = true;
  if (overlayActions) overlayActions.hidden = true;
}

function isYoutubeUrl(u) {
  return /^https?:\/\/(?:www\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(String(u || ''));
}

function toYoutubeEmbedUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  const embedMatch = u.match(/\/embed\/([a-zA-Z0-9_-]{6,})/);
  const watchMatch = u.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
  const shortMatch = u.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/);
  const vid = embedMatch?.[1] || watchMatch?.[1] || shortMatch?.[1] || '';
  if (!vid) return u;
  return `https://www.youtube-nocookie.com/embed/${vid}?autoplay=1&rel=0&modestbranding=1&playsinline=1`;
}

function buildCandidatesForChannel(ch) {
  const list = [];
  const seen = new Set();
  const addUrl = (rawUrl, serverNum) => {
    const u = String(rawUrl || '').trim();
    if (!u) return;
    if (isYoutubeUrl(u)) {
      const k = `yt|${u}`;
      if (!seen.has(k)) {
        seen.add(k);
        list.push({ type: 'youtube', url: u, proxy: false, label: serverNum === 1 ? 'Live Embed' : `Server ${serverNum} (Live)` });
      }
      return;
    }
    const isHttpOnHttps = location.protocol === 'https:' && /^http:\/\//i.test(u);
    if (!isHttpOnHttps) {
      const kd = `hls|d|${u}`;
      if (!seen.has(kd)) {
        seen.add(kd);
        list.push({ type: 'hls', url: u, proxy: false, label: serverNum === 1 ? 'Direct HD' : `Server ${serverNum}` });
      }
    }
    const kp = `hls|p|${u}`;
    if (!seen.has(kp)) {
      seen.add(kp);
      list.push({ type: 'hls', url: u, proxy: true, label: serverNum === 1 ? 'Edge Relay' : `Server ${serverNum} Relay` });
    }
  };

  addUrl(ch.url, 1);
  if (Array.isArray(ch.backups)) {
    ch.backups.forEach((b, i) => addUrl(b, i + 2));
  }
  return list;
}

function teardownPlayback() {
  clearTimeout(stallWatchdog);
  stallWatchdog = null;
  if (hlsInstance) {
    try { hlsInstance.destroy(); } catch {}
    hlsInstance = null;
  }
  if (videoEl) {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }
  if (ytFrame) {
    ytFrame.hidden = true;
    ytFrame.src = 'about:blank';
  }
  if (playerWrap) playerWrap.classList.remove('is-youtube');
  if (ctrlQualityMenu) ctrlQualityMenu.hidden = true;
  if (ctrlQualityList) ctrlQualityList.innerHTML = '';
  if (ctrlQualityLabel) ctrlQualityLabel.textContent = 'Auto';
  if (liveResBadge) liveResBadge.hidden = true;
}

function updateNowPlayingHeader(ch, cand) {
  if (!ch) return;
  if (liveNowBadge) liveNowBadge.textContent = ch.name;
  if (nowPlayingTitle) nowPlayingTitle.textContent = ch.name;
  if (nowPlayingQuality) nowPlayingQuality.textContent = ch.quality || (cand?.type === 'youtube' ? '1080p' : 'HD');
  const routeText = cand ? cand.label : 'Live Stream';
  const extraParts = [ch.category || 'Live TV', routeText];
  if (ch.country && ch.country !== 'INTL' && ch.country !== 'SPORTS') extraParts.push(ch.country);
  if (nowPlayingMeta) nowPlayingMeta.textContent = extraParts.join(' • ');
  if (nowPlayingLogoWrap) nowPlayingLogoWrap.innerHTML = renderLogoHtml(ch, 'w-full h-full object-contain p-1.5');
  if (serverLabel) serverLabel.textContent = cand ? cand.label : 'Server 1';

  updateFavButtonUi();
}

function updateFavButtonUi() {
  if (!favToggleBtn || !currentChannel) return;
  const isFav = favoriteIds.has(currentChannel.id);
  if (favIcon) {
    favIcon.style.fontVariationSettings = isFav ? "'FILL' 1" : "'FILL' 0";
    favIcon.classList.toggle('text-[#E50914]', isFav);
  }
  if (favLabel) favLabel.textContent = isFav ? 'Saved' : 'Favorite';
  favToggleBtn.classList.toggle('border-[#E50914]/60', isFav);
  favToggleBtn.classList.toggle('bg-[#E50914]/15', isFav);
}

function populateQualityMenu(hls) {
  if (!ctrlQualityList || !hls) return;
  const levels = Array.isArray(hls.levels) ? hls.levels : [];
  if (levels.length <= 1) {
    const h = levels[0]?.height;
    if (h) {
      if (ctrlQualityLabel) ctrlQualityLabel.textContent = `${h}p`;
      if (liveResBadge) {
        liveResBadge.textContent = `${h}p`;
        liveResBadge.hidden = false;
      }
    }
    ctrlQualityList.innerHTML = `<div class="px-2.5 py-1.5 text-[11px] text-zinc-400">Single stream (${h ? `${h}p` : 'HD'})</div>`;
    return;
  }

  const renderItems = () => {
    const cur = hls.currentLevel;
    const isAuto = hls.autoLevelEnabled;
    if (ctrlQualityLabel) {
      const curH = cur >= 0 && levels[cur]?.height ? `${levels[cur].height}p` : '';
      ctrlQualityLabel.textContent = isAuto ? (curH ? `Auto (${curH})` : 'Auto') : (curH || 'Manual');
    }
    if (liveResBadge && cur >= 0 && levels[cur]?.height) {
      const mbps = levels[cur].bitrate ? ` • ${(levels[cur].bitrate / 1e6).toFixed(1)}M` : '';
      liveResBadge.textContent = `${levels[cur].height}p${mbps}`;
      liveResBadge.hidden = false;
    }

    const sorted = levels
      .map((lv, idx) => ({ idx, height: lv.height || 0, bitrate: lv.bitrate || 0 }))
      .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

    const seenH = new Set();
    const uniqueLevels = [];
    for (const lv of sorted) {
      const k = lv.height || Math.round(lv.bitrate / 100000);
      if (seenH.has(k)) continue;
      seenH.add(k);
      uniqueLevels.push(lv);
    }

    ctrlQualityList.innerHTML = '';
    const addOpt = (label, levelIdx, active) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors ${active ? 'bg-[#E50914] text-white' : 'text-zinc-200 hover:bg-white/10'}`;
      b.innerHTML = `<span>${escapeHTML(label)}</span>${active ? '<span class="material-symbols-outlined text-[14px]">check</span>' : ''}`;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        hls.currentLevel = levelIdx;
        if (ctrlQualityMenu) ctrlQualityMenu.hidden = true;
        renderItems();
      });
      ctrlQualityList.append(b);
    };

    addOpt('Auto (Best)', -1, isAuto);
    uniqueLevels.forEach((lv) => {
      const label = lv.height ? `${lv.height}p${lv.height >= 1080 ? ' FHD' : lv.height >= 720 ? ' HD' : ''}` : `${Math.round(lv.bitrate / 1000)}k`;
      addOpt(label, lv.idx, !isAuto && cur === lv.idx);
    });
  };

  renderItems();
  hls.on(window.Hls.Events.LEVEL_SWITCHED, renderItems);
}

function playCandidateAt(ch, candIdx, token) {
  if (token !== playbackToken) return;
  const cand = currentCandidates[candIdx];
  if (!cand) {
    showOverlay(
      'Stream Currently Offline',
      `${ch.name} did not respond on any active server. Try Edge Relay or jump to the next channel.`,
      false,
      true
    );
    return;
  }

  currentCandidateIdx = candIdx;
  teardownPlayback();
  updateNowPlayingHeader(ch, cand);

  // YouTube 24/7 Official Broadcast Embed
  if (cand.type === 'youtube') {
    if (playerWrap) playerWrap.classList.add('is-youtube');
    if (liveResBadge) {
      liveResBadge.textContent = '24/7 LIVE';
      liveResBadge.hidden = false;
    }
    if (ytFrame) {
      ytFrame.src = toYoutubeEmbedUrl(cand.url);
      ytFrame.hidden = false;
    }
    hideOverlay();
    return;
  }

  showOverlay(
    `Tuning ${ch.name}...`,
    cand.proxy ? 'Streaming via NOVA Edge Relay...' : 'Connecting directly to live broadcast...',
    true,
    false
  );

  const streamUrl = cand.proxy
    ? `/api/livetv-proxy?url=${encodeURIComponent(cand.url)}`
    : cand.url;

  const advanceFailover = () => {
    if (token !== playbackToken) return;
    const nextIdx = candIdx + 1;
    if (nextIdx < currentCandidates.length) {
      playCandidateAt(ch, nextIdx, token);
    } else {
      showOverlay(
        'Stream Currently Offline',
        `${ch.name} is temporarily unreachable on all servers. Tap Try Edge Relay or Next Channel.`,
        false,
        true
      );
    }
  };

  // Watchdog: if initial tune stalls for >12s with zero video frames, auto-failover
  stallWatchdog = setTimeout(() => {
    if (token !== playbackToken) return;
    if (videoEl && videoEl.readyState < 2) {
      advanceFailover();
    }
  }, 12500);

  if (window.Hls && window.Hls.isSupported()) {
    const hls = new window.Hls({
      enableWorker: true,
      lowLatencyMode: true,
      backBufferLength: 30,
      maxBufferLength: 24,
      manifestLoadingTimeOut: 9000,
      levelLoadingTimeOut: 9000,
      fragLoadingTimeOut: 11000
    });
    hlsInstance = hls;
    hls.loadSource(streamUrl);
    hls.attachMedia(videoEl);

    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      if (token !== playbackToken) return;
      clearTimeout(stallWatchdog);
      hideOverlay();
      populateQualityMenu(hls);
      videoEl.play().catch(() => {
        // Autoplay with sound blocked by browser -> start muted cleanly so broadcast plays instantly
        videoEl.muted = true;
        syncVolumeUi();
        videoEl.play().catch(() => {});
      });
    });

    hls.on(window.Hls.Events.ERROR, (_ev, data) => {
      if (token !== playbackToken) return;
      if (data && data.fatal) {
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          clearTimeout(stallWatchdog);
          advanceFailover();
        }
      }
    });
  } else if (videoEl && videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    videoEl.src = streamUrl;
    videoEl.onloadedmetadata = () => {
      if (token !== playbackToken) return;
      clearTimeout(stallWatchdog);
      hideOverlay();
      videoEl.play().catch(() => {
        videoEl.muted = true;
        syncVolumeUi();
        videoEl.play().catch(() => {});
      });
    };
    videoEl.onerror = () => advanceFailover();
  } else if (videoEl) {
    videoEl.src = streamUrl;
    videoEl.play().then(() => {
      clearTimeout(stallWatchdog);
      hideOverlay();
    }).catch(() => advanceFailover());
  }
}

function playChannel(ch, preferProxy = false) {
  if (!ch || !ch.url) return;
  currentChannel = ch;
  pushRecent(ch);
  currentCandidates = buildCandidatesForChannel(ch);
  playbackToken += 1;
  const tok = playbackToken;

  let startIdx = 0;
  if (preferProxy) {
    const pIdx = currentCandidates.findIndex((c) => c.proxy);
    if (pIdx >= 0) startIdx = pIdx;
  }

  // Update URL query cleanly without page reload
  try {
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.set('ch', ch.id);
    history.replaceState(null, '', nextUrl.toString());
  } catch {}

  renderGuideList();
  renderChannelsGrid();
  playCandidateAt(ch, startIdx, tok);
}

function getFilteredChannels(ignoreGuideMode = false) {
  const q = searchQuery.trim().toLowerCase();
  let list = allChannels;

  if (!ignoreGuideMode) {
    if (guideMode === 'fav') {
      list = list.filter((ch) => favoriteIds.has(ch.id));
    } else if (guideMode === 'recent') {
      const byId = new Map(allChannels.map((c) => [c.id, c]));
      list = recentIds.map((id) => byId.get(id)).filter(Boolean);
    }
  }

  return list.filter((ch) => {
    const catOk = activeCategory === 'All' || (ch.category || 'Live TV').toLowerCase() === activeCategory.toLowerCase();
    const qOk = !q ||
      ch.name.toLowerCase().includes(q) ||
      (ch.category || '').toLowerCase().includes(q) ||
      (ch.country || '').toLowerCase().includes(q);
    return catOk && qOk;
  });
}

function getCategoryCounts() {
  const counts = new Map();
  counts.set('All', allChannels.length);
  allChannels.forEach((ch) => {
    const c = (ch.category || 'Live TV').trim();
    counts.set(c, (counts.get(c) || 0) + 1);
  });
  return counts;
}

function renderCategories() {
  if (!categoryPillsEl) return;
  const counts = getCategoryCounts();
  categoryPillsEl.innerHTML = '';

  for (const [cat, cnt] of counts.entries()) {
    const isAct = activeCategory === cat;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-tab px-3.5 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-2 shrink-0 ${isAct ? 'active' : ''}`;
    btn.innerHTML = `<span>${escapeHTML(cat)}</span><span class="text-[10px] px-1.5 py-0.5 rounded ${isAct ? 'bg-black/25 text-white' : 'bg-white/[0.07] text-zinc-400'}">${cnt}</span>`;
    btn.addEventListener('click', () => {
      activeCategory = cat;
      renderCategories();
      renderGuideList();
      renderChannelsGrid();
    });
    categoryPillsEl.append(btn);
  }
}

function renderGuideList() {
  if (!guideListEl) return;
  const list = getFilteredChannels(false);
  if (channelCountEl) channelCountEl.textContent = String(list.length);
  guideListEl.innerHTML = '';

  if (!list.length) {
    const emptyMsg = guideMode === 'fav'
      ? 'Tap the Favorite button on any channel to pin it here.'
      : guideMode === 'recent'
        ? 'Channels you watch will appear here automatically.'
        : 'No channels match your current filter.';
    guideListEl.innerHTML = `
      <div class="p-8 text-center">
        <span class="material-symbols-outlined text-3xl text-zinc-600 mb-2">tv_off</span>
        <p class="text-xs font-bold text-zinc-300">No Channels Here</p>
        <p class="text-[11px] text-zinc-500 mt-1">${escapeHTML(emptyMsg)}</p>
      </div>
    `;
    return;
  }

  const frag = document.createDocumentFragment();
  list.forEach((ch, idx) => {
    const isPlaying = Boolean(currentChannel && currentChannel.id === ch.id);
    const isFav = favoriteIds.has(ch.id);
    const num = String(idx + 1).padStart(2, '0');

    const row = document.createElement('div');
    row.role = 'button';
    row.tabIndex = 0;
    row.className = `guide-row group rounded-lg px-2.5 py-2 flex items-center gap-2.5 cursor-pointer ${isPlaying ? 'active' : ''}`;
    row.innerHTML = `
      <span class="w-5 text-[10px] font-bold text-zinc-500 text-right shrink-0 tabular-nums">${num}</span>
      <div class="w-9 h-9 rounded-lg logo-plate flex items-center justify-center overflow-hidden shrink-0">
        ${renderLogoHtml(ch, 'w-full h-full object-contain p-1')}
      </div>
      <div class="min-w-0 flex-1">
        <div class="text-xs font-bold ${isPlaying ? 'text-white' : 'text-zinc-200 group-hover:text-white'} truncate">${escapeHTML(ch.name)}</div>
        <div class="flex items-center gap-1.5 mt-0.5 text-[10px] text-zinc-500">
          <span class="truncate">${escapeHTML(ch.category || 'Live TV')}</span>
          ${ch.quality ? `<span class="px-1 py-px rounded bg-white/[0.06] text-zinc-400 font-bold text-[9px] shrink-0">${escapeHTML(ch.quality)}</span>` : ''}
        </div>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        ${isPlaying ? '<span class="eq-bars mr-1" aria-label="Now Playing"><span></span><span></span><span></span></span>' : ''}
        <button type="button" data-fav-id="${escapeHTML(ch.id)}" aria-label="Toggle favorite" class="w-7 h-7 rounded-md flex items-center justify-center ${isFav ? 'text-[#E50914]' : 'text-zinc-600 opacity-0 group-hover:opacity-100 hover:text-white'} transition-all">
          <span class="material-symbols-outlined text-[16px]" style="font-variation-settings:'FILL' ${isFav ? 1 : 0};">favorite</span>
        </button>
      </div>
    `;

    row.addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav-id]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(ch.id);
        return;
      }
      playChannel(ch, false);
      showTvChannelOsd(ch, idx + 1);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        playChannel(ch, false);
        showTvChannelOsd(ch, idx + 1);
      }
    });
    frag.append(row);
  });

  guideListEl.append(frag);
}

function renderChannelsGrid() {
  if (!channelsGridEl) return;
  const list = getFilteredChannels(true);

  if (directoryHeading) {
    directoryHeading.textContent = searchQuery.trim()
      ? `Search Results for "${searchQuery.trim()}"`
      : (activeCategory === 'All' ? 'All Live Channels' : activeCategory);
  }
  if (directorySub) {
    directorySub.textContent = activeCategory === 'Bangladesh TV'
      ? 'Live Bangladesh News, Entertainment & National Broadcast Channels'
      : activeCategory === 'Cricket & Sports'
        ? 'Live Cricket, Football, Motorsport & International Sports Networks'
        : 'Live verified streams from Bangladesh, Sports, India & Global networks';
  }
  if (directoryShownCount) {
    directoryShownCount.textContent = `${list.length} ${list.length === 1 ? 'channel' : 'channels'}`;
  }

  channelsGridEl.innerHTML = '';
  if (!list.length) {
    channelsGridEl.innerHTML = `
      <div class="col-span-full rounded-xl bg-[#121216] border border-white/[0.08] p-12 text-center">
        <span class="material-symbols-outlined text-4xl text-[#E50914] mb-2">live_tv</span>
        <p class="text-sm font-headline-md font-bold text-white">No Channels Found</p>
        <p class="text-xs text-zinc-400 mt-1">Try clearing your search filter or selecting another category.</p>
      </div>
    `;
    return;
  }

  const frag = document.createDocumentFragment();
  list.forEach((ch, idx) => {
    const isPlaying = Boolean(currentChannel && currentChannel.id === ch.id);
    const isFav = favoriteIds.has(ch.id);
    const chNum = String(idx + 1).padStart(2, '0');

    const card = document.createElement('div');
    card.role = 'button';
    card.tabIndex = 0;
    card.dataset.chIndex = String(idx);
    card.className = `channel-card group relative rounded-xl p-3 flex flex-col gap-3 cursor-pointer ${isPlaying ? 'active' : ''}`;
    card.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div class="w-12 h-12 rounded-xl logo-plate flex items-center justify-center overflow-hidden shrink-0">
          ${renderLogoHtml(ch, 'w-full h-full object-contain p-1.5')}
        </div>
        <div class="flex items-center gap-1">
          <span class="text-[10px] font-bold text-zinc-500 tabular-nums">CH ${chNum}</span>
          <button type="button" data-fav-id="${escapeHTML(ch.id)}" aria-label="Toggle favorite" class="w-6 h-6 rounded-md flex items-center justify-center ${isFav ? 'text-[#E50914]' : 'text-zinc-500 hover:text-white'} transition-colors">
            <span class="material-symbols-outlined text-[15px]" style="font-variation-settings:'FILL' ${isFav ? 1 : 0};">favorite</span>
          </button>
        </div>
      </div>

      <div class="min-w-0">
        <div class="text-xs sm:text-[13px] font-headline-md font-bold text-white truncate">${escapeHTML(ch.name)}</div>
        <div class="flex items-center justify-between gap-1.5 mt-1.5">
          <div class="flex items-center gap-1.5 min-w-0">
            ${isPlaying
              ? '<span class="eq-bars shrink-0"><span></span><span></span><span></span></span><span class="text-[10px] font-bold text-[#ff4d57] truncate">Playing</span>'
              : `<span class="w-1.5 h-1.5 rounded-full bg-[#E50914] shrink-0"></span><span class="text-[10px] text-zinc-400 truncate">${escapeHTML(ch.category || 'Live TV')}</span>`
            }
          </div>
          <span class="px-1.5 py-0.5 rounded bg-white/[0.06] text-[9px] font-bold text-zinc-300 uppercase shrink-0">${escapeHTML(ch.quality || 'HD')}</span>
        </div>
      </div>
    `;

    card.addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav-id]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(ch.id);
        return;
      }
      playChannel(ch, false);
      showTvChannelOsd(ch, idx + 1);
      if (playerWrap) playerWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        playChannel(ch, false);
        showTvChannelOsd(ch, idx + 1);
      }
    });
    frag.append(card);
  });

  channelsGridEl.append(frag);
}

function toggleFavorite(chId) {
  if (!chId) return;
  if (favoriteIds.has(chId)) favoriteIds.delete(chId);
  else favoriteIds.add(chId);
  saveFavorites();
  updateFavButtonUi();
  renderGuideList();
  renderChannelsGrid();
}

// ==================== CUSTOM BROADCAST CONTROLS ====================
function syncPlayUi() {
  if (!videoEl || !ctrlPlayIcon) return;
  ctrlPlayIcon.textContent = videoEl.paused ? 'play_arrow' : 'pause';
}

function syncVolumeUi() {
  if (!videoEl) return;
  const muted = videoEl.muted || videoEl.volume === 0;
  if (ctrlMuteIcon) {
    ctrlMuteIcon.textContent = muted ? 'volume_off' : (videoEl.volume < 0.5 ? 'volume_down' : 'volume_up');
  }
  if (ctrlVolSlider) {
    ctrlVolSlider.value = muted ? '0' : String(videoEl.volume);
  }
}

function wakeControls() {
  if (!playerWrap) return;
  playerWrap.classList.remove('controls-hidden');
  clearTimeout(controlsHideTimer);
  if (videoEl && !videoEl.paused && !playerWrap.classList.contains('is-youtube')) {
    controlsHideTimer = setTimeout(() => {
      if (ctrlQualityMenu && !ctrlQualityMenu.hidden) return;
      if (videoEl && !videoEl.paused) playerWrap.classList.add('controls-hidden');
    }, 3200);
  }
}

if (playerWrap) {
  playerWrap.addEventListener('mousemove', wakeControls);
  playerWrap.addEventListener('touchstart', wakeControls, { passive: true });
  playerWrap.addEventListener('mouseleave', () => {
    if (videoEl && !videoEl.paused && (!ctrlQualityMenu || ctrlQualityMenu.hidden)) {
      playerWrap.classList.add('controls-hidden');
    }
  });
}

if (videoEl) {
  try {
    const savedVol = parseFloat(localStorage.getItem(STORAGE_VOL) || '1');
    if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) videoEl.volume = savedVol;
  } catch {}
  syncVolumeUi();

  videoEl.addEventListener('play', () => { syncPlayUi(); wakeControls(); });
  videoEl.addEventListener('pause', () => { syncPlayUi(); playerWrap?.classList.remove('controls-hidden'); });
  videoEl.addEventListener('volumechange', syncVolumeUi);
  videoEl.addEventListener('waiting', () => {
    if (ctrlLiveLabel) ctrlLiveLabel.textContent = 'BUFFERING';
    if (ctrlLiveDot) ctrlLiveDot.classList.replace('bg-[#E50914]', 'bg-amber-400');
  });
  videoEl.addEventListener('playing', () => {
    hideOverlay();
    if (ctrlLiveLabel) ctrlLiveLabel.textContent = 'LIVE';
    if (ctrlLiveDot) {
      ctrlLiveDot.classList.remove('bg-amber-400');
      ctrlLiveDot.classList.add('bg-[#E50914]');
    }
  });
  videoEl.addEventListener('click', () => {
    if (ctrlQualityMenu && !ctrlQualityMenu.hidden) {
      ctrlQualityMenu.hidden = true;
      return;
    }
    if (videoEl.paused) videoEl.play().catch(() => {});
    else videoEl.pause();
  });
  videoEl.addEventListener('dblclick', () => toggleLiveFullscreen());
}

if (ctrlPlayBtn) {
  ctrlPlayBtn.addEventListener('click', () => {
    if (!videoEl) return;
    if (videoEl.paused) videoEl.play().catch(() => {});
    else videoEl.pause();
  });
}
if (ctrlMuteBtn) {
  ctrlMuteBtn.addEventListener('click', () => {
    if (!videoEl) return;
    if (videoEl.muted || videoEl.volume === 0) {
      videoEl.muted = false;
      if (videoEl.volume === 0) videoEl.volume = 0.8;
    } else {
      videoEl.muted = true;
    }
  });
}
if (ctrlVolSlider) {
  ctrlVolSlider.addEventListener('input', () => {
    if (!videoEl) return;
    const v = parseFloat(ctrlVolSlider.value);
    videoEl.volume = v;
    videoEl.muted = v === 0;
    try { localStorage.setItem(STORAGE_VOL, String(v)); } catch {}
  });
}
if (ctrlLiveSyncBtn) {
  ctrlLiveSyncBtn.addEventListener('click', () => {
    if (hlsInstance && Number.isFinite(hlsInstance.liveSyncPosition) && videoEl) {
      videoEl.currentTime = hlsInstance.liveSyncPosition;
      videoEl.play().catch(() => {});
    } else if (videoEl && videoEl.seekable && videoEl.seekable.length) {
      videoEl.currentTime = videoEl.seekable.end(videoEl.seekable.length - 1);
      videoEl.play().catch(() => {});
    }
  });
}
if (ctrlQualityBtn && ctrlQualityMenu) {
  ctrlQualityBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ctrlQualityMenu.hidden = !ctrlQualityMenu.hidden;
  });
  document.addEventListener('click', () => {
    if (ctrlQualityMenu) ctrlQualityMenu.hidden = true;
  });
}
if (pipBtn) {
  pipBtn.addEventListener('click', async () => {
    if (!videoEl) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled) await videoEl.requestPictureInPicture();
    } catch {}
  });
}
function toggleTheaterMode() {
  if (!broadcastGrid) return;
  broadcastGrid.classList.toggle('theater-mode');
}
if (theaterTopBtn) theaterTopBtn.addEventListener('click', toggleTheaterMode);

// ==================== ACTION DECK & GUIDE EVENTS ====================
if (searchInput) {
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value || '';
    if (searchClearBtn) searchClearBtn.hidden = !searchQuery.trim();
    renderGuideList();
    renderChannelsGrid();
  });
}
if (searchClearBtn) {
  searchClearBtn.addEventListener('click', () => {
    searchQuery = '';
    if (searchInput) searchInput.value = '';
    searchClearBtn.hidden = true;
    renderGuideList();
    renderChannelsGrid();
  });
}

document.querySelectorAll('.guide-mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    guideMode = btn.dataset.guideMode || 'all';
    document.querySelectorAll('.guide-mode-btn').forEach((b) => {
      const act = (b.dataset.guideMode || 'all') === guideMode;
      b.classList.toggle('bg-[#E50914]', act);
      b.classList.toggle('text-white', act);
      b.classList.toggle('text-zinc-400', !act);
    });
    renderGuideList();
  });
});

if (favToggleBtn) {
  favToggleBtn.addEventListener('click', () => {
    if (currentChannel) toggleFavorite(currentChannel.id);
  });
}

if (serverCycleBtn) {
  serverCycleBtn.addEventListener('click', () => {
    if (!currentChannel || !currentCandidates.length) return;
    const nextIdx = (currentCandidateIdx + 1) % currentCandidates.length;
    playbackToken += 1;
    playCandidateAt(currentChannel, nextIdx, playbackToken);
  });
}

if (retryBtn) {
  retryBtn.addEventListener('click', () => {
    if (!currentChannel) return;
    playbackToken += 1;
    playCandidateAt(currentChannel, currentCandidateIdx, playbackToken);
  });
}

if (overlayProxyBtn) {
  overlayProxyBtn.addEventListener('click', () => {
    if (currentChannel) playChannel(currentChannel, true);
  });
}
if (overlayNextBtn) {
  overlayNextBtn.addEventListener('click', () => switchChannelByOffset(1));
}

if (prevChBtn) prevChBtn.addEventListener('click', () => switchChannelByOffset(-1));
if (nextChBtn) nextChBtn.addEventListener('click', () => switchChannelByOffset(1));
if (ctrlPrevBtn) ctrlPrevBtn.addEventListener('click', () => switchChannelByOffset(-1));
if (ctrlNextBtn) ctrlNextBtn.addEventListener('click', () => switchChannelByOffset(1));
if (fullscreenBtn) fullscreenBtn.addEventListener('click', toggleLiveFullscreen);
if (ctrlFullscreenBtn) ctrlFullscreenBtn.addEventListener('click', toggleLiveFullscreen);

if (syncSourcesBtn) {
  syncSourcesBtn.addEventListener('click', async () => {
    if (syncLabel) syncLabel.textContent = 'Syncing...';
    await loadLiveTvConfig(true);
    if (syncLabel) syncLabel.textContent = 'Synced!';
    setTimeout(() => { if (syncLabel) syncLabel.textContent = 'Refresh Feeds'; }, 2200);
  });
}

function showTvChannelOsd(ch, chNumber) {
  if (!tvOsdEl || !ch) return;
  if (tvOsdNumEl) tvOsdNumEl.textContent = `CH ${String(chNumber || 1).padStart(2, '0')}`;
  if (tvOsdNameEl) tvOsdNameEl.textContent = ch.name || 'Live Channel';
  if (tvOsdCatEl) tvOsdCatEl.textContent = `${ch.category || 'Live TV'} • CH+/CH- to zap • 0-9 to dial`;
  tvOsdEl.hidden = false;
  clearTimeout(tvOsdTimer);
  tvOsdTimer = setTimeout(() => {
    if (tvOsdEl) tvOsdEl.hidden = true;
  }, 2600);
}

function switchChannelByOffset(delta) {
  const list = getFilteredChannels(true);
  if (!list.length) return;
  let curIdx = list.findIndex((c) => currentChannel && c.id === currentChannel.id);
  if (curIdx < 0) curIdx = 0;
  const nextIdx = (curIdx + delta + list.length) % list.length;
  const nextCh = list[nextIdx];
  playChannel(nextCh, false);
  showTvChannelOsd(nextCh, nextIdx + 1);
}

function switchChannelByNumber(num1Based) {
  const list = getFilteredChannels(true);
  if (!list.length) return;
  const idx = Math.max(0, Math.min(list.length - 1, num1Based - 1));
  const target = list[idx];
  if (!target) return;
  playChannel(target, false);
  showTvChannelOsd(target, idx + 1);
}

function toggleLiveFullscreen() {
  if (!playerWrap) return;
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  } else if (playerWrap.requestFullscreen) {
    playerWrap.requestFullscreen().catch(() => {});
  } else if (playerWrap.webkitRequestFullscreen) {
    playerWrap.webkitRequestFullscreen();
  } else if (videoEl && videoEl.webkitEnterFullscreen) {
    videoEl.webkitEnterFullscreen();
  }
}

document.addEventListener('fullscreenchange', () => {
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  if (ctrlFsIcon) ctrlFsIcon.textContent = isFs ? 'fullscreen_exit' : 'fullscreen';
});

// ==================== SMART TV REMOTE & KEYBOARD SHORTCUTS ====================
document.addEventListener('keydown', (e) => {
  const tag = (document.activeElement?.tagName || '').toUpperCase();
  const isTyping = (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable);
  if (isTyping) {
    if (e.key === 'Escape') document.activeElement.blur();
    return;
  }

  const key = e.key || '';
  const code = e.keyCode || e.which || 0;
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);

  if (key === '/' && searchInput) {
    e.preventDefault();
    searchInput.focus();
    return;
  }
  if (key === 'ChannelUp' || key === 'PageUp' || key === 'MediaTrackNext' || code === 166 || code === 427) {
    e.preventDefault();
    switchChannelByOffset(1);
    return;
  }
  if (key === 'ChannelDown' || key === 'PageDown' || key === 'MediaTrackPrevious' || code === 167 || code === 428) {
    e.preventDefault();
    switchChannelByOffset(-1);
    return;
  }

  if (/^[0-9]$/.test(key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    tvNumBuffer = (tvNumBuffer + key).slice(-3);
    if (tvNumOsdEl) {
      tvNumOsdEl.textContent = `CH ${tvNumBuffer}`;
      tvNumOsdEl.hidden = false;
    }
    clearTimeout(tvNumTimer);
    tvNumTimer = setTimeout(() => {
      const targetNum = parseInt(tvNumBuffer, 10);
      tvNumBuffer = '';
      if (tvNumOsdEl) tvNumOsdEl.hidden = true;
      if (targetNum > 0) switchChannelByNumber(targetNum);
    }, 1100);
    return;
  }

  if (key === 'MediaPlayPause' || key === 'MediaPlay' || key === 'MediaPause' || code === 179 || code === 415 || code === 19 || key === 'k' || key === 'K') {
    if (videoEl && !playerWrap?.classList.contains('is-youtube')) {
      e.preventDefault();
      if (videoEl.paused) videoEl.play().catch(() => {});
      else videoEl.pause();
    }
    return;
  }

  if (key === 'm' || key === 'M') {
    if (videoEl && !playerWrap?.classList.contains('is-youtube')) {
      e.preventDefault();
      videoEl.muted = !videoEl.muted;
    }
    return;
  }

  if (key === 't' || key === 'T') {
    e.preventDefault();
    toggleTheaterMode();
    return;
  }

  if (key === 'f' || key === 'F' || code === 403) {
    e.preventDefault();
    toggleLiveFullscreen();
    return;
  }

  if (isFs) {
    if (key === 'ArrowUp' || key === 'ArrowRight') { e.preventDefault(); switchChannelByOffset(1); return; }
    if (key === 'ArrowDown' || key === 'ArrowLeft') { e.preventDefault(); switchChannelByOffset(-1); return; }
    if (key === 'Enter' || key === ' ') {
      e.preventDefault();
      const list = getFilteredChannels(true);
      const idx = list.findIndex((c) => currentChannel && c.id === currentChannel.id);
      if (currentChannel) showTvChannelOsd(currentChannel, idx >= 0 ? idx + 1 : 1);
      return;
    }
    if (key === 'Backspace' || key === 'BrowserBack') { e.preventDefault(); toggleLiveFullscreen(); return; }
    return;
  }

  // Smooth 2D Smart TV D-Pad Grid Navigation
  const cards = channelsGridEl ? [...channelsGridEl.querySelectorAll('.channel-card')] : [];
  if (!cards.length) return;
  const activeCardIdx = cards.indexOf(document.activeElement);

  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
    if (activeCardIdx === -1) {
      if (document.activeElement === videoEl || document.activeElement === document.body) {
        e.preventDefault();
        if (key === 'ArrowDown') {
          const playingIdx = cards.findIndex((c) => c.classList.contains('active'));
          const focusEl = cards[playingIdx >= 0 ? playingIdx : 0];
          if (focusEl) {
            focusEl.focus();
            focusEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        } else if (key === 'ArrowRight' || key === 'ArrowUp') {
          switchChannelByOffset(1);
        } else if (key === 'ArrowLeft') {
          switchChannelByOffset(-1);
        }
      }
      return;
    }

    e.preventDefault();
    const gridStyle = window.getComputedStyle(channelsGridEl);
    const cols = Math.max(1, gridStyle.gridTemplateColumns.split(' ').filter(Boolean).length);
    let nextIdx = activeCardIdx;
    if (key === 'ArrowRight') nextIdx = Math.min(cards.length - 1, activeCardIdx + 1);
    else if (key === 'ArrowLeft') nextIdx = Math.max(0, activeCardIdx - 1);
    else if (key === 'ArrowDown') nextIdx = Math.min(cards.length - 1, activeCardIdx + cols);
    else if (key === 'ArrowUp') {
      if (activeCardIdx - cols < 0) {
        if (fullscreenBtn) fullscreenBtn.focus();
        return;
      }
      nextIdx = activeCardIdx - cols;
    }
    if (cards[nextIdx]) {
      cards[nextIdx].focus();
      cards[nextIdx].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
});

// ==================== CATALOG LOADER ====================
function parseM3UContent(m3uText) {
  const lines = String(m3uText || '').split(/\r?\n/);
  const parsed = [];
  let pendingMeta = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const idMatch = line.match(/tvg-id="([^"]*)"/i);
      const commaIdx = line.lastIndexOf(',');
      const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Live Channel';
      const qualMatch = rawName.match(/\[(1080p|720p|480p|FHD|HD)\]/i);
      const name = rawName.replace(/\s*\[[^\]]+\]/g, '').trim() || 'Live Channel';
      pendingMeta = {
        id: (idMatch && idMatch[1].trim()) || `m3u_${parsed.length}`,
        name,
        logo: logoMatch ? logoMatch[1].trim() : '',
        category: (groupMatch && groupMatch[1].trim()) ? groupMatch[1].trim() : 'Live TV',
        quality: qualMatch ? qualMatch[1] : 'HD'
      };
    } else if (!line.startsWith('#') && /^https?:\/\//i.test(line)) {
      const meta = pendingMeta || { id: `m3u_${parsed.length}`, name: `Channel ${parsed.length + 1}`, logo: '', category: 'Live TV', quality: 'HD' };
      parsed.push({
        id: meta.id,
        name: meta.name,
        logo: meta.logo,
        category: meta.category,
        quality: meta.quality,
        country: '',
        type: isYoutubeUrl(line) ? 'youtube' : 'hls',
        url: line,
        backups: []
      });
      pendingMeta = null;
    }
  }
  return parsed;
}

async function loadLiveTvConfig(forceRefresh = false) {
  if (!forceRefresh) {
    showOverlay('Loading Live TV Channels...', 'Connecting to NOVA PLAY Broadcast Catalog...', true, false);
  }

  // 1. Primary: Fetch verified catalog from /api/livetv-catalog (Famelack + FreeTVGarden + Curated)
  const catalogPromise = fetch(`/api/livetv-catalog${forceRefresh ? '?refresh=1' : ''}`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j && Array.isArray(j.channels) ? j.channels : []))
    .catch(() => []);

  // 2. Fallback M3U if API unavailable
  const fallbackM3uPromise = fetch('./assets/top_tv_channels.m3u?v=v270', { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((txt) => parseM3UContent(txt))
    .catch(() => []);

  // 3. Optional custom channels from Admin settings (non-blocking)
  const adminPromise = (async () => {
    try {
      const { data, error } = await supabase
        .from('nova_site_settings')
        .select('value')
        .eq('key', 'livetv')
        .maybeSingle();
      if (error || !data?.value) return [];
      const cfg = data.value;
      const manual = Array.isArray(cfg.channels)
        ? cfg.channels.filter((c) => c && c.url).map((c, idx) => ({
            id: c.id || `admin_${idx}`,
            name: c.name || `Live Channel ${idx + 1}`,
            logo: c.logo || '',
            category: c.category || 'Live TV',
            quality: c.quality || 'HD',
            country: c.country || '',
            type: isYoutubeUrl(c.url) ? 'youtube' : 'hls',
            url: c.url,
            backups: Array.isArray(c.backups) ? c.backups : []
          }))
        : [];
      const urls = Array.isArray(cfg.m3u_playlists) ? cfg.m3u_playlists.filter((u) => /^https?:\/\//i.test(String(u || '').trim())) : [];
      const remoteLists = await Promise.all(urls.map(async (u) => {
        try {
          const r = await fetch(`/api/livetv-proxy?raw=1&url=${encodeURIComponent(u.trim())}`, { cache: 'no-store' });
          return r.ok ? parseM3UContent(await r.text()) : [];
        } catch { return []; }
      }));
      return [...manual, ...remoteLists.flat()];
    } catch {
      return [];
    }
  })();

  const [apiChannels, adminChannels] = await Promise.all([catalogPromise, adminPromise]);
  const primaryList = apiChannels.length > 0 ? apiChannels : await fallbackM3uPromise;

  const seenUrls = new Set();
  allChannels = [];
  [...adminChannels, ...primaryList].forEach((ch, idx) => {
    const key = String(ch?.url || '').trim();
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    allChannels.push({
      ...ch,
      id: ch.id || `ch_${idx}`
    });
  });

  // Apply URL query category filter if present on first load
  const qs = new URLSearchParams(location.search);
  const qsCat = qs.get('cat');
  const qsCh = qs.get('ch');
  if (!forceRefresh && qsCat) {
    const matchedCat = [...getCategoryCounts().keys()].find((c) => c.toLowerCase() === qsCat.toLowerCase());
    if (matchedCat) activeCategory = matchedCat;
  }

  renderCategories();
  renderGuideList();
  renderChannelsGrid();

  if (forceRefresh && currentChannel) {
    const updated = allChannels.find((c) => c.id === currentChannel.id);
    if (updated) currentChannel = updated;
    return;
  }

  if (allChannels.length > 0) {
    const lastId = (() => { try { return localStorage.getItem(STORAGE_LAST) || ''; } catch { return ''; } })();
    const initial =
      (qsCh && allChannels.find((c) => c.id === qsCh || c.name.toLowerCase() === qsCh.toLowerCase())) ||
      (lastId && allChannels.find((c) => c.id === lastId)) ||
      allChannels[0];
    playChannel(initial, false);
  } else {
    showOverlay('No Live TV Channels Available', 'Unable to load the broadcast channel list. Tap Refresh Feeds to try again.', false, false);
  }
}

loadLiveTvConfig(false);
