import { supabase } from './supabase.js?v=v262';

const $ = (id) => document.getElementById(id);

const videoEl = $('liveVideoEl');
const playerWrap = $('livePlayerWrap');
const overlay = $('livePlayerOverlay');
const spinner = $('liveSpinner');
const overlayTitle = $('liveOverlayTitle');
const overlaySub = $('liveOverlaySub');
const liveNowBadge = $('liveNowBadge');
const nowPlayingTitle = $('nowPlayingTitle');
const nowPlayingMeta = $('nowPlayingMeta');
const nowPlayingLogoWrap = $('nowPlayingLogoWrap');
const categoryPillsEl = $('liveCategoryPills');
const channelsGridEl = $('liveChannelsGrid');
const channelCountEl = $('liveChannelCount');
const searchInput = $('liveSearchInput');
const retryBtn = $('liveRetryBtn');
const fullscreenBtn = $('liveFullscreenBtn');
const prevChBtn = $('livePrevChBtn');
const nextChBtn = $('liveNextChBtn');
const tvOsdEl = $('liveTvOsd');
const tvOsdNumEl = $('liveTvOsdNum');
const tvOsdNameEl = $('liveTvOsdName');
const tvOsdCatEl = $('liveTvOsdCat');
const tvNumOsdEl = $('liveTvNumOsd');

let tvOsdTimer = null;
let tvNumBuffer = '';
let tvNumTimer = null;

let allChannels = [];
let activeCategory = 'All';
let searchQuery = '';
let currentChannel = null;
let hlsInstance = null;

function escapeHTML(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function showOverlay(title, sub, loading = true) {
  if (!overlay) return;
  overlay.hidden = false;
  if (spinner) spinner.hidden = !loading;
  if (overlayTitle) overlayTitle.textContent = title;
  if (overlaySub) overlaySub.textContent = sub || '';
}

function hideOverlay() {
  if (overlay) overlay.hidden = true;
}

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
      const commaIdx = line.lastIndexOf(',');
      const name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Live Channel';
      pendingMeta = {
        name: name || 'Live Channel',
        logo: logoMatch ? logoMatch[1].trim() : '',
        category: (groupMatch && groupMatch[1].trim()) ? groupMatch[1].trim() : 'Live TV'
      };
    } else if (!line.startsWith('#') && /^https?:\/\//i.test(line)) {
      const meta = pendingMeta || { name: `Channel ${parsed.length + 1}`, logo: '', category: 'Live TV' };
      parsed.push({
        id: `m3u_${parsed.length}_${line.slice(-16)}`,
        name: meta.name,
        logo: meta.logo,
        category: meta.category,
        url: line
      });
      pendingMeta = null;
    }
  }
  return parsed;
}

function playChannel(ch, forceProxy = false) {
  if (!ch || !ch.url || !videoEl) return;
  currentChannel = ch;
  renderChannels();

  const needsProxyForHttps = location.protocol === 'https:' && /^http:\/\//i.test(ch.url);
  const useProxy = Boolean(forceProxy || needsProxyForHttps);

  if (liveNowBadge) liveNowBadge.textContent = ch.name;
  if (nowPlayingTitle) nowPlayingTitle.textContent = ch.name;
  if (nowPlayingMeta) nowPlayingMeta.textContent = `${ch.category || 'Live TV'} • ${useProxy ? 'Cloud Proxy Relay' : 'Direct Live Stream'}`;
  if (nowPlayingLogoWrap) {
    nowPlayingLogoWrap.innerHTML = ch.logo
      ? `<img src="${escapeHTML(ch.logo)}" alt="${escapeHTML(ch.name)}" class="w-full h-full object-contain p-1">`
      : `<span class="material-symbols-outlined text-[#E50914] text-2xl">live_tv</span>`;
  }

  showOverlay(`Connecting to ${ch.name}...`, useProxy ? 'Routing via NOVA PLAY Live Proxy...' : 'Starting live HLS stream...', true);

  if (hlsInstance) {
    try { hlsInstance.destroy(); } catch {}
    hlsInstance = null;
  }

  const streamUrl = useProxy
    ? `/api/livetv-proxy?url=${encodeURIComponent(ch.url)}`
    : ch.url;

  const tryFallbackToProxy = () => {
    if (!useProxy) {
      playChannel(ch, true);
    } else {
      showOverlay('Stream Offline or Unavailable', 'This channel stream is currently offline. Please try another channel or tap Reload.', false);
    }
  };

  if (window.Hls && window.Hls.isSupported()) {
    const hls = new window.Hls({
      enableWorker: true,
      lowLatencyMode: true,
      backBufferLength: 30,
      maxBufferLength: 20
    });
    hlsInstance = hls;
    hls.loadSource(streamUrl);
    hls.attachMedia(videoEl);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      hideOverlay();
      videoEl.play().catch(() => {});
    });
    hls.on(window.Hls.Events.ERROR, (_ev, data) => {
      if (data && data.fatal) {
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          try { hls.destroy(); } catch {}
          hlsInstance = null;
          tryFallbackToProxy();
        }
      }
    });
  } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    videoEl.src = streamUrl;
    videoEl.onloadedmetadata = () => {
      hideOverlay();
      videoEl.play().catch(() => {});
    };
    videoEl.onerror = () => tryFallbackToProxy();
  } else {
    videoEl.src = streamUrl;
    videoEl.play().then(hideOverlay).catch(() => tryFallbackToProxy());
  }
}

function getFilteredChannels() {
  const q = searchQuery.trim().toLowerCase();
  return allChannels.filter((ch) => {
    const catOk = activeCategory === 'All' || (ch.category || 'Live TV').toLowerCase() === activeCategory.toLowerCase();
    const qOk = !q || ch.name.toLowerCase().includes(q) || (ch.category || '').toLowerCase().includes(q);
    return catOk && qOk;
  });
}

function renderCategories() {
  if (!categoryPillsEl) return;
  const catSet = new Set(['All']);
  allChannels.forEach((ch) => {
    if (ch.category && ch.category.trim()) catSet.add(ch.category.trim());
  });
  const cats = [...catSet];
  categoryPillsEl.innerHTML = '';
  cats.forEach((c) => {
    const isAct = activeCategory === c;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isAct
      ? 'px-3 py-1 rounded-full bg-[#E50914] text-white text-[11px] font-bold transition-all'
      : 'px-3 py-1 rounded-full bg-white/5 hover:bg-white/15 border border-white/10 text-[#d4d4d8] text-[11px] font-semibold transition-all';
    btn.textContent = c === 'All' ? `All (${allChannels.length})` : c;
    btn.addEventListener('click', () => {
      activeCategory = c;
      renderCategories();
      renderChannels();
    });
    categoryPillsEl.append(btn);
  });
}

function renderChannels() {
  if (!channelsGridEl) return;
  const list = getFilteredChannels();
  if (channelCountEl) {
    channelCountEl.textContent = `${list.length} ${list.length === 1 ? 'Channel' : 'Channels'}`;
  }
  channelsGridEl.innerHTML = '';

  if (!list.length) {
    channelsGridEl.innerHTML = `
      <div class="col-span-full rounded-2xl bg-[#18181c] border border-white/10 p-10 text-center">
        <span class="material-symbols-outlined text-4xl text-[#E50914] mb-2">live_tv</span>
        <p class="text-sm font-bold text-white">No Live TV Channels Found</p>
        <p class="text-xs text-[#a3a3a3] mt-1">Admin Panel → Live TV (M3U) সেকশনে গিয়ে আপনার .m3u প্লেলিস্ট লিংক অথবা চ্যানেল লিংক সেভ করুন।</p>
      </div>
    `;
    return;
  }

  list.slice(0, 240).forEach((ch, idx) => {
    const isPlaying = currentChannel && currentChannel.url === ch.url && currentChannel.name === ch.name;
    const chNum = String(idx + 1).padStart(2, '0');
    const card = document.createElement('button');
    card.type = 'button';
    card.dataset.chIndex = String(idx);
    card.className = `channel-card relative text-left rounded-xl bg-[#18181c] hover:bg-[#222228] border border-white/10 p-3 flex items-center gap-3 transition-all cursor-pointer ${isPlaying ? 'active' : ''}`;
    card.innerHTML = `
      <span class="absolute top-1.5 right-2 text-[9px] font-black text-white/35 tracking-wider">${chNum}</span>
      <div class="w-11 h-11 rounded-lg bg-black/80 border border-white/10 flex items-center justify-center overflow-hidden shrink-0">
        ${ch.logo
          ? `<img src="${escapeHTML(ch.logo)}" alt="${escapeHTML(ch.name)}" loading="lazy" class="w-full h-full object-contain p-1" onerror="this.style.display='none'">`
          : `<span class="material-symbols-outlined text-[#E50914] text-xl">tv</span>`
        }
      </div>
      <div class="min-w-0 flex-1 pr-4">
        <div class="text-xs font-bold text-white truncate">${escapeHTML(ch.name)}</div>
        <div class="flex items-center gap-1.5 mt-1">
          <span class="w-1.5 h-1.5 rounded-full ${isPlaying ? 'bg-[#46d369]' : 'bg-[#E50914]'} live-dot"></span>
          <span class="text-[10px] text-[#a3a3a3] truncate">${escapeHTML(ch.category || 'Live TV')}</span>
        </div>
      </div>
    `;
    card.addEventListener('click', () => {
      playChannel(ch, false);
      showTvChannelOsd(ch, idx + 1);
      if (playerWrap) playerWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    channelsGridEl.append(card);
  });
}

if (searchInput) {
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value || '';
    renderChannels();
  });
}

if (retryBtn) {
  retryBtn.addEventListener('click', () => {
    if (currentChannel) playChannel(currentChannel, true);
  });
}

function showTvChannelOsd(ch, chNumber) {
  if (!tvOsdEl || !ch) return;
  if (tvOsdNumEl) tvOsdNumEl.textContent = `CH ${String(chNumber || 1).padStart(2, '0')}`;
  if (tvOsdNameEl) tvOsdNameEl.textContent = ch.name || 'Live Channel';
  if (tvOsdCatEl) tvOsdCatEl.textContent = `${ch.category || 'Live TV'} • CH+ / CH- to switch • 0-9 to dial`;
  tvOsdEl.hidden = false;
  clearTimeout(tvOsdTimer);
  tvOsdTimer = setTimeout(() => {
    if (tvOsdEl) tvOsdEl.hidden = true;
  }, 2800);
}

function switchChannelByOffset(delta) {
  const list = getFilteredChannels();
  if (!list.length) return;
  let curIdx = list.findIndex((c) => currentChannel && c.url === currentChannel.url && c.name === currentChannel.name);
  if (curIdx < 0) curIdx = 0;
  const nextIdx = (curIdx + delta + list.length) % list.length;
  const nextCh = list[nextIdx];
  playChannel(nextCh, false);
  showTvChannelOsd(nextCh, nextIdx + 1);
}

function switchChannelByNumber(num1Based) {
  const list = getFilteredChannels();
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

if (prevChBtn) {
  prevChBtn.addEventListener('click', () => switchChannelByOffset(-1));
}
if (nextChBtn) {
  nextChBtn.addEventListener('click', () => switchChannelByOffset(1));
}

if (fullscreenBtn && playerWrap) {
  fullscreenBtn.addEventListener('click', toggleLiveFullscreen);
}

// Android TV Remote / Smart TV D-Pad & Channel Keys Support
document.addEventListener('keydown', (e) => {
  const tag = (document.activeElement?.tagName || '').toUpperCase();
  const isTyping = (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable);
  if (isTyping) return;

  const key = e.key || '';
  const code = e.keyCode || e.which || 0;
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);

  // Dedicated TV Remote Channel Up / Down keys (Android TV / Samsung / LG / WebOS / PC PageUp/Down)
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

  // Numeric channel dialing (0-9 on TV Remote)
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

  // Media Play/Pause on TV Remote
  if (key === 'MediaPlayPause' || key === 'MediaPlay' || key === 'MediaPause' || code === 179 || code === 415 || code === 19) {
    if (videoEl) {
      e.preventDefault();
      if (videoEl.paused) videoEl.play().catch(() => {});
      else videoEl.pause();
    }
    return;
  }

  // Fullscreen shortcut (F key or Red TV button 403)
  if (key === 'f' || key === 'F' || code === 403) {
    e.preventDefault();
    toggleLiveFullscreen();
    return;
  }

  // In Fullscreen: Up/Right = Next Channel, Down/Left = Prev Channel, OK/Enter = Show OSD or Toggle Play, Back = Exit Fullscreen
  if (isFs) {
    if (key === 'ArrowUp' || key === 'ArrowRight') {
      e.preventDefault();
      switchChannelByOffset(1);
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowLeft') {
      e.preventDefault();
      switchChannelByOffset(-1);
      return;
    }
    if (key === 'Enter' || key === ' ') {
      e.preventDefault();
      const list = getFilteredChannels();
      const idx = list.findIndex((c) => currentChannel && c.url === currentChannel.url);
      if (currentChannel) showTvChannelOsd(currentChannel, idx >= 0 ? idx + 1 : 1);
      return;
    }
    if (key === 'Backspace' || key === 'BrowserBack') {
      e.preventDefault();
      toggleLiveFullscreen();
      return;
    }
    return;
  }

  // Outside Fullscreen: Smooth 2D D-Pad Grid Navigation across channel cards
  const cards = channelsGridEl ? [...channelsGridEl.querySelectorAll('.channel-card')] : [];
  if (!cards.length) return;
  const activeCardIdx = cards.indexOf(document.activeElement);

  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
    if (activeCardIdx === -1) {
      // If user presses Up/Down while player is active (not focused on a card), switch channel directly or focus active card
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

async function loadLiveTvConfig() {
  showOverlay('Loading Live TV Channels...', 'Fetching M3U playlists & live channels...', true);
  let cfg = { m3u_playlists: [], channels: [] };
  try {
    const { data, error } = await supabase
      .from('nova_site_settings')
      .select('value')
      .eq('key', 'livetv')
      .maybeSingle();
    if (!error && data && data.value) {
      cfg = data.value;
    }
  } catch {}

  const manualChannels = Array.isArray(cfg.channels) ? cfg.channels.filter(c => c && c.url) : [];
  const playlistUrls = Array.isArray(cfg.m3u_playlists) ? cfg.m3u_playlists.filter(u => /^https?:\/\//i.test(String(u || '').trim())) : [];

  // Load built-in top_tv_channels.m3u playlist + any Admin M3U playlist URLs in parallel
  const defaultM3uPromise = fetch('./assets/top_tv_channels.m3u?v=v192', { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((txt) => parseM3UContent(txt))
    .catch(() => []);

  const remoteM3uPromises = playlistUrls.map(async (u) => {
    try {
      const r = await fetch(`/api/livetv-proxy?raw=1&url=${encodeURIComponent(u.trim())}`, { cache: 'no-store' });
      if (!r.ok) return [];
      const text = await r.text();
      return parseM3UContent(text);
    } catch {
      return [];
    }
  });

  const [defaultChannels, ...remoteResults] = await Promise.all([defaultM3uPromise, ...remoteM3uPromises]);
  const fetchedM3uChannels = [];
  remoteResults.forEach((arr) => fetchedM3uChannels.push(...arr));

  // Deduplicate by URL while keeping Manual Admin channels -> Remote Admin M3U -> Built-in Top TV Channels
  const seenUrls = new Set();
  allChannels = [];
  [...manualChannels, ...fetchedM3uChannels, ...defaultChannels].forEach((ch) => {
    const key = String(ch?.url || '').trim();
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    allChannels.push(ch);
  });

  renderCategories();
  renderChannels();

  if (allChannels.length > 0) {
    playChannel(allChannels[0], false);
  } else {
    showOverlay('No Live TV Channels Added Yet', 'Go to Admin Panel → Live TV (M3U) section to add your M3U playlist or channel stream links.', false);
  }
}

loadLiveTvConfig();
