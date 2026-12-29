// NOVA PLAY — Global maintenance protection for every public page.
import { supabase } from './supabase.js?v=v251';

const ADMIN_EMAILS = ['noyon.me2022@gmail.com', 'eth.noyon@gmail.com'];
const SETTINGS_KEY = 'nova_global_maintenance_checked';
const MAINT_CACHE_KEY = 'nova_maintenance_active_state';

export function renderNetflixMaintenanceOverlay(customMessage = '', isAdminPreview = false) {
  let existing = document.getElementById('novaMaintenanceOverlayRoot');
  if (existing) {
    const msgEl = existing.querySelector('.nova-nf-maint-msg');
    if (msgEl && customMessage) msgEl.textContent = customMessage;
    const adminHost = existing.querySelector('.nova-nf-maint-admin-host');
    if (adminHost) {
      adminHost.innerHTML = isAdminPreview ? `
        <div class="nova-nf-maint-admin-bar">
          <button type="button" id="novaAdminBypassMaintBtn" class="nova-nf-maint-admin-btn">👁️ Admin: Preview Live Site</button>
          <a href="admin" class="nova-nf-maint-admin-btn secondary">⚙️ Go to Admin Panel</a>
        </div>
      ` : '';
      const bypassBtn = document.getElementById('novaAdminBypassMaintBtn');
      if (bypassBtn) {
        bypassBtn.onclick = () => {
          existing.remove();
          document.documentElement.classList.remove('maintenance-active');
          document.body.classList.remove('maintenance-active');
          document.documentElement.style.overflow = '';
          document.body.style.overflow = '';
        };
      }
    }
    return;
  }

  document.documentElement.classList.add('maintenance-active');
  document.body.classList.add('maintenance-active');
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';

  if (!document.getElementById('novaMaintenanceStyles')) {
    const st = document.createElement('style');
    st.id = 'novaMaintenanceStyles';
    st.textContent = `
      .nova-nf-maint-overlay {
        position: fixed !important;
        inset: 0 !important;
        z-index: 999999 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        padding: 20px !important;
        background:
          radial-gradient(circle at 50% 0%, rgba(229, 9, 20, 0.22) 0%, rgba(20, 20, 20, 0) 58%),
          radial-gradient(circle at 50% 100%, rgba(229, 9, 20, 0.12) 0%, rgba(10, 10, 10, 0) 60%),
          linear-gradient(180deg, #0a0a0a 0%, #141414 50%, #0a0a0a 100%) !important;
        background-image:
          radial-gradient(circle at 50% 0%, rgba(229, 9, 20, 0.22) 0%, rgba(20, 20, 20, 0) 58%),
          radial-gradient(circle at 50% 100%, rgba(229, 9, 20, 0.12) 0%, rgba(10, 10, 10, 0) 60%),
          linear-gradient(180deg, #0a0a0a 0%, #141414 50%, #0a0a0a 100%) !important;
        color: #ffffff !important;
        font-family: 'Manrope', 'Outfit', system-ui, -apple-system, sans-serif !important;
        text-align: center !important;
        overflow: hidden !important;
      }
      .nova-nf-maint-grid-bg {
        position: absolute;
        inset: 0;
        background-image:
          linear-gradient(rgba(255, 255, 255, 0.025) 1px, transparent 1px),
          linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px);
        background-size: 48px 48px;
        mask-image: radial-gradient(ellipse at 50% 50%, black 25%, transparent 78%);
        -webkit-mask-image: radial-gradient(ellipse at 50% 50%, black 25%, transparent 78%);
        pointer-events: none;
      }
      .nova-nf-maint-glow {
        position: absolute;
        width: min(620px, 92vw);
        height: min(620px, 92vw);
        border-radius: 50%;
        background: radial-gradient(circle, rgba(229, 9, 20, 0.20) 0%, rgba(229, 9, 20, 0) 68%);
        pointer-events: none;
        filter: blur(28px);
      }
      .nova-nf-maint-topbar {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        height: 68px;
        padding: 0 clamp(20px, 4vw, 48px);
        display: flex;
        align-items: center;
        justify-content: space-between;
        border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        background: rgba(10, 10, 10, 0.75);
        backdrop-filter: blur(12px);
        z-index: 3;
      }
      .nova-nf-maint-status-chip {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 5px 12px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
        font-size: 11px;
        font-weight: 700;
        color: #e5e5e5;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .nova-nf-maint-card {
        position: relative;
        z-index: 2;
        width: min(580px, 94vw);
        padding: clamp(30px, 5vw, 48px) clamp(22px, 4.5vw, 44px);
        border-radius: 12px;
        background: #181818;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-top: 4px solid #E50914;
        box-shadow: 0 30px 95px rgba(0, 0, 0, 0.95), 0 0 50px rgba(229, 9, 20, 0.16);
      }
      .nova-nf-maint-logo {
        display: inline-flex;
        align-items: center;
        gap: 10px;
      }
      .nova-nf-maint-badge {
        position: relative;
        overflow: hidden;
        width: 36px;
        height: 36px;
        border-radius: 4px;
        background: #E50914;
        color: #ffffff;
        font-family: 'Bebas Neue', 'Outfit', sans-serif;
        font-weight: 900;
        font-size: 23px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 0 20px rgba(229, 9, 20, 0.65);
      }
      .nova-nf-maint-word {
        font-family: 'Bebas Neue', 'Outfit', sans-serif;
        font-size: 30px;
        font-weight: 900;
        letter-spacing: 0.08em;
        line-height: 1;
      }
      .nova-nf-maint-icon-ring {
        width: 64px;
        height: 64px;
        margin: 0 auto 18px;
        border-radius: 50%;
        background: rgba(229, 9, 20, 0.14);
        border: 1px solid rgba(229, 9, 20, 0.45);
        display: flex;
        align-items: center;
        justify-content: center;
        color: #E50914;
        box-shadow: 0 0 28px rgba(229, 9, 20, 0.25);
      }
      .nova-nf-maint-pill {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 5px 14px;
        border-radius: 4px;
        background: rgba(229, 9, 20, 0.15);
        border: 1px solid rgba(229, 9, 20, 0.45);
        color: #ff4d57;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        margin-bottom: 16px;
      }
      .nova-nf-maint-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #E50914;
        box-shadow: 0 0 10px #E50914;
        animation: novaMaintPulse 1.2s ease-in-out infinite;
      }
      .nova-nf-maint-title {
        margin: 0 0 12px;
        font-family: 'Bebas Neue', 'Outfit', sans-serif;
        font-size: clamp(34px, 6vw, 50px);
        letter-spacing: 0.04em;
        line-height: 1.05;
        color: #ffffff;
        text-transform: uppercase;
      }
      .nova-nf-maint-msg {
        margin: 0 auto 10px;
        max-width: 460px;
        color: #ffffff;
        font-size: clamp(14px, 2.2vw, 16px);
        font-weight: 600;
        line-height: 1.6;
      }
      .nova-nf-maint-sub {
        margin: 0 auto 26px;
        max-width: 450px;
        color: #808080;
        font-size: 13px;
        line-height: 1.6;
      }
      .nova-nf-maint-bar {
        width: 100%;
        max-width: 380px;
        height: 5px;
        margin: 0 auto 12px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.10);
        overflow: hidden;
      }
      .nova-nf-maint-bar > span {
        display: block;
        width: 72%;
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #E50914 0%, #ff4d57 50%, #E50914 100%);
        box-shadow: 0 0 16px rgba(229, 9, 20, 0.8);
        animation: novaMaintLoad 2.4s ease-in-out infinite alternate;
      }
      .nova-nf-maint-foot {
        max-width: 380px;
        margin: 0 auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: #b3b3b3;
      }
      .nova-nf-maint-code {
        margin-top: 20px;
        padding-top: 14px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 11px;
        color: #666666;
        letter-spacing: 0.1em;
        text-transform: uppercase;
      }
      .nova-nf-maint-code strong {
        color: #999999;
      }
      .nova-nf-maint-admin-bar {
        margin-top: 18px;
        padding-top: 14px;
        border-top: 1px solid rgba(255, 255, 255, 0.12);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 10px;
      }
      .nova-nf-maint-admin-btn {
        cursor: pointer;
        padding: 9px 16px;
        border-radius: 4px;
        background: #E50914;
        color: #ffffff;
        border: 0;
        font-size: 12px;
        font-weight: 800;
        text-decoration: none;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        transition: opacity 0.2s;
      }
      .nova-nf-maint-admin-btn:hover { opacity: 0.9; }
      .nova-nf-maint-admin-btn.secondary {
        background: #262626;
        border: 1px solid rgba(255, 255, 255, 0.2);
      }
      @keyframes novaMaintLoad {
        0% { width: 42%; }
        100% { width: 88%; }
      }
      @keyframes novaMaintPulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.35; transform: scale(0.85); }
      }
    `;
    document.head.appendChild(st);
  }

  const overlay = document.createElement('div');
  overlay.id = 'novaMaintenanceOverlayRoot';
  overlay.className = 'nova-nf-maint-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="nova-nf-maint-grid-bg"></div>
    <div class="nova-nf-maint-glow"></div>
    <header class="nova-nf-maint-topbar">
      <div class="nova-nf-maint-logo">
        <span class="nova-nf-maint-badge nova-badge-reflex">N</span>
        <span class="nova-nf-maint-word"><span class="nova-text-reflex-red" style="color:#E50914;">NOVA</span><span class="nova-text-reflex-white" style="color:#ffffff;">PLAY</span></span>
      </div>
      <div class="nova-nf-maint-status-chip">
        <span class="nova-nf-maint-dot"></span>
        <span>4K Cinema Cloud</span>
      </div>
    </header>
    <section class="nova-nf-maint-card">
      <div class="nova-nf-maint-icon-ring">
        <span class="material-symbols-outlined" style="font-size:32px;">engineering</span>
      </div>
      <div>
        <span class="nova-nf-maint-pill">
          <span class="nova-nf-maint-dot"></span>
          <span>SCHEDULED MAINTENANCE</span>
        </span>
      </div>
      <h1 class="nova-nf-maint-title">WE’LL BE BACK SHORTLY</h1>
      <p class="nova-nf-maint-msg">${escapeHTML(customMessage || 'We are updating NOVA PLAY. Please check back soon.')}</p>
      <p class="nova-nf-maint-sub">We’re upgrading our 4K Ultra HD streaming &amp; direct download servers to deliver an even faster Netflix-grade cinema experience.</p>
      <div class="nova-nf-maint-bar"><span></span></div>
      <div class="nova-nf-maint-foot">
        <span>Upgrading 4K Cinema Nodes...</span>
        <span style="color:#E50914;">● ● ●</span>
      </div>
      <div class="nova-nf-maint-code">
        STATUS CODE: <strong>NSES-MAINT-4K</strong> &bull; ALL USER DATA &amp; WATCHLISTS SAFE
      </div>
      <div class="nova-nf-maint-admin-host">
        ${isAdminPreview ? `
          <div class="nova-nf-maint-admin-bar">
            <button type="button" id="novaAdminBypassMaintBtn" class="nova-nf-maint-admin-btn">👁️ Admin: Preview Live Site</button>
            <a href="admin" class="nova-nf-maint-admin-btn secondary">⚙️ Go to Admin Panel</a>
          </div>
        ` : ''}
      </div>
    </section>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('contextmenu', e => e.preventDefault());

  const bypassBtn = document.getElementById('novaAdminBypassMaintBtn');
  if (bypassBtn) {
    bypassBtn.onclick = () => {
      overlay.remove();
      document.documentElement.classList.remove('maintenance-active');
      document.body.classList.remove('maintenance-active');
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    };
  }
}

// 0ms Instant Maintenance Mount from localStorage before Supabase network response arrives (eliminates homepage flash on reload!)
try {
  const cachedMaint = JSON.parse(localStorage.getItem(MAINT_CACHE_KEY) || 'null');
  if (cachedMaint && cachedMaint.active) {
    renderNetflixMaintenanceOverlay(cachedMaint.message || '', Boolean(cachedMaint.isAdmin));
  }
} catch {}

document.documentElement.classList.add('maintenance-ready');

async function protectPublicPage() {
  try {
    const [{ data: authData }, { data, error }] = await Promise.all([
      supabase.auth.getSession(),
      supabase
        .from('nova_site_settings')
        .select('value')
        .eq('key', 'homepage')
        .maybeSingle()
    ]);

    if (error) throw error;
    const settings = data?.value || {};
    const userEmail = authData?.session?.user?.email?.toLowerCase() || '';
    const isAdmin = ADMIN_EMAILS.includes(userEmail);

    if (!settings.maintenance) {
      try { localStorage.removeItem(MAINT_CACHE_KEY); } catch {}
      const existing = document.getElementById('novaMaintenanceOverlayRoot');
      if (existing) {
        existing.remove();
        document.documentElement.classList.remove('maintenance-active');
        document.body.classList.remove('maintenance-active');
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
      }
      return;
    }

    try {
      localStorage.setItem(MAINT_CACHE_KEY, JSON.stringify({
        active: true,
        message: settings.maintenance_message || '',
        isAdmin
      }));
    } catch {}
    renderNetflixMaintenanceOverlay(settings.maintenance_message, isAdmin);
  } catch (err) {
    // Fail open if settings cannot be read, avoiding accidental permanent lockout.
    console.warn('Global maintenance check failed:', err?.message || err);
  } finally {
    // Reveal the page only after the maintenance decision has completed.
    document.documentElement.classList.add('maintenance-ready');
  }
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[ch]);
}

// Universal New Arrivals Notification Bell for secondary pages (details, download, actors, actor, privacy, terms, devices)
async function initGlobalNotifications() {
  // Homepage (./) has #videoGrid and handles notifications via assets/app.js
  if (document.getElementById('videoGrid')) return;
  const bellBtn = document.getElementById('notifyBellBtn');
  const dropdown = document.getElementById('notifyDropdown');
  const dot = document.getElementById('notifyDot');
  const wrap = document.getElementById('notifyWrap');
  if (!bellBtn || !dropdown) return;

  let arrivalsCache = null;

  const parseTokens = raw => String(raw || '')
    .replace(/DC,\s*Marvel or Superhero(?:\s*\.\.\.)?/gi, '__DC_MARVEL_SUPERHERO__')
    .split(',')
    .map(s => s.trim().replace(/__DC_MARVEL_SUPERHERO__/g, 'DC, Marvel or Superhero'))
    .filter(Boolean);

  const is18 = v => parseTokens(v?.category).some(c => c.toLowerCase() === '18+');
  const isUnlocked = () => sessionStorage.getItem('nova_18plus_unlocked') === 'yes';

  const getYear = v => {
    const token = parseTokens(v?.category).find(c => /^year:\d{4}$/i.test(c));
    if (token) return token.split(':')[1];
    const m = String(v?.title || '').match(/\b(19\d{2}|20\d{2})\b/);
    if (m) return m[1];
    const d = v?.created_at ? new Date(v.created_at) : null;
    return d && !Number.isNaN(d.getFullYear()) ? String(d.getFullYear()) : String(new Date().getFullYear());
  };

  const getQuality = v => {
    const token = parseTokens(v?.category).find(c => /^quality:/i.test(c));
    if (token) {
      const val = token.slice(8).trim().toLowerCase();
      if (val === '720p') return '720p';
      if (val === '1080p') return '1080p';
      if (val === '2k' || val === '2k qhd' || val === '1440p') return '2K QHD';
      return '4K UHD';
    }
    return '4K UHD';
  };

  const getMainType = v => {
    const list = parseTokens(v?.category).map(s => s.toLowerCase());
    if (list.includes('tv web series') || list.includes('web series') || list.includes('series')) return 'TV / SERIES';
    return 'MOVIE';
  };

  const getGenres = v => {
    const secTags = ['movies', 'movie', 'tv web series', 'web series', 'series'];
    const g = parseTokens(v?.category).filter(c => !secTags.includes(c.toLowerCase()) && !/^(year|quality|uploader):/i.test(c));
    return g.length ? g.slice(0, 2).join(' • ') : 'Action';
  };

  const formatTime = dateStr => {
    if (!dateStr) return 'New Release';
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return 'New Release';
    const mins = Math.floor((Date.now() - d.getTime()) / 60000);
    if (mins < 60) return 'Just Added';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const loadArrivals = async () => {
    if (arrivalsCache) return arrivalsCache;
    try {
      const { data, error } = await supabase
        .from('videos')
        .select('id,title,category,thumbnail_url,created_at,stream_url,terabox_url,visibility')
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      arrivalsCache = (data || []).filter(v => !v.visibility || v.visibility === 'visible');
    } catch {
      arrivalsCache = [];
    }
    return arrivalsCache;
  };

  const getVisibleArrivals = async () => {
    const all = await loadArrivals();
    const unlocked = isUnlocked();
    return all.filter(v => !is18(v) || unlocked).slice(0, 8);
  };

  const syncDot = async () => {
    if (!dot) return;
    const list = await getVisibleArrivals();
    if (!list.length) {
      dot.hidden = true;
      return;
    }
    const latestId = String(list[0].id);
    const seenId = localStorage.getItem('nova_last_seen_arrival_id');
    dot.hidden = seenId === latestId;
  };

  const renderDropdown = async () => {
    dropdown.innerHTML = `<div class="p-4 text-center text-xs text-on-surface-variant">Loading new arrivals…</div>`;
    const list = await getVisibleArrivals();
    dropdown.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'px-4 py-2.5 border-b border-outline-variant/25 flex items-center justify-between bg-surface-container-low/90';
    header.innerHTML = `
      <div class="flex items-center gap-1.5">
        <span class="material-symbols-outlined text-primary text-base" style="font-variation-settings: 'FILL' 1;">notifications_active</span>
        <span class="text-xs font-bold text-white uppercase tracking-wider">New Arrivals</span>
      </div>
      <span class="px-2 py-0.5 rounded-full bg-primary-container/20 border border-primary-container/40 text-[10px] font-bold text-primary">${list.length} Latest</span>
    `;
    dropdown.append(header);

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'p-5 text-center text-xs text-on-surface-variant';
      empty.textContent = 'No new Movies or Series uploaded yet.';
      dropdown.append(empty);
      return;
    }

    list.forEach((v, idx) => {
      const streamReady = Boolean((v.stream_url || '').trim() || (v.terabox_url || '').trim());
      const row = document.createElement('a');
      row.href = `details?id=${encodeURIComponent(v.id)}${streamReady ? '#preview-player' : ''}`;
      row.className = 'flex items-center gap-3 px-3.5 py-2.5 hover:bg-surface-container-high/80 border-b border-outline-variant/15 last:border-none transition-colors no-underline group';
      const mType = getMainType(v);
      const qTag = getQuality(v);
      const yr = getYear(v);
      const genres = getGenres(v);
      const timeLabel = formatTime(v.created_at);

      row.innerHTML = `
        <div class="relative w-11 h-14 rounded-lg overflow-hidden bg-surface-container shrink-0 border border-white/10">
          ${v.thumbnail_url
            ? `<img src="${escapeHTML(v.thumbnail_url)}" alt="" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300">`
            : `<div class="w-full h-full flex items-center justify-center text-[9px] text-primary font-bold">NOVA</div>`
          }
          ${idx < 2 ? `<span class="absolute top-0.5 left-0.5 bg-primary-container text-on-primary text-[7px] font-extrabold px-1 rounded uppercase">NEW</span>` : ''}
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <h4 class="text-xs font-bold text-white group-hover:text-primary transition-colors truncate">${escapeHTML(v.title || 'Untitled')}</h4>
            <span class="text-[9px] text-primary/90 font-medium shrink-0">${escapeHTML(timeLabel)}</span>
          </div>
          <p class="text-[10px] text-on-surface-variant truncate mt-0.5">${escapeHTML(genres)} • ${escapeHTML(yr)}</p>
          <div class="flex items-center gap-1.5 mt-1">
            <span class="px-1.5 py-0.5 rounded bg-surface-container-highest text-[9px] font-bold text-secondary uppercase">${mType}</span>
            <span class="px-1.5 py-0.5 rounded bg-surface-container-highest text-[9px] font-bold text-primary uppercase">${qTag}</span>
            <span class="px-1.5 py-0.5 rounded bg-primary-container/20 border border-primary-container/40 text-[9px] font-bold text-primary uppercase">${streamReady ? '▶ Play Now' : '⬇ Download'}</span>
          </div>
        </div>
      `;
      dropdown.append(row);
    });
  };

  bellBtn.addEventListener('click', async e => {
    e.stopPropagation();
    const willOpen = dropdown.hidden;
    if (willOpen) {
      dropdown.hidden = false;
      await renderDropdown();
      const list = await getVisibleArrivals();
      if (list.length) {
        localStorage.setItem('nova_last_seen_arrival_id', String(list[0].id));
        if (dot) dot.hidden = true;
      }
    } else {
      dropdown.hidden = true;
    }
  });

  document.addEventListener('click', e => {
    if (wrap && !wrap.contains(e.target)) {
      dropdown.hidden = true;
    }
  });

  syncDot();
}

protectPublicPage();
initGlobalNotifications();

// Clean Glass Capsule Bottom Navigation Bar (Click-Only Navigation across all mobile pages)
function initInteractiveLiquidGlassBottomNav() {
  const nav = document.getElementById('netflixMobileBottomNav') || document.querySelector('nav[aria-label="Mobile Quick Navigation"]');
  if (!nav || nav.dataset.liquidDragReady === '1') return;
  nav.dataset.liquidDragReady = '1';

  // Apply Minimal Clean Glass styling to the outer capsule bar and active pill
  if (!document.getElementById('novaLiquidGlassNavStyles')) {
    const st = document.createElement('style');
    st.id = 'novaLiquidGlassNavStyles';
    st.textContent = `
      nav[aria-label="Mobile Quick Navigation"] {
        background: rgba(24, 26, 30, 0.58) !important;
        backdrop-filter: blur(22px) saturate(160%) !important;
        -webkit-backdrop-filter: blur(22px) saturate(160%) !important;
        border: 1px solid rgba(255, 255, 255, 0.14) !important;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65) !important;
        overflow: hidden;
        transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.28s ease !important;
      }
      nav[aria-label="Mobile Quick Navigation"].nova-bottom-nav-idle-hidden {
        transform: translate(-50%, 115px) !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
      #novaLiquidGlassSlidePill {
        background: rgba(255, 255, 255, 0.16) !important;
        border: 1px solid rgba(255, 255, 255, 0.18) !important;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25) !important;
      }
    `;
    document.head.appendChild(st);
  }

  const getItems = () => Array.from(nav.querySelectorAll(':scope > button, :scope > a'));

  getItems().forEach(el => {
    if ((el.getAttribute('style') || '').includes('rgba(255,255,255,0.28)')) {
      el.setAttribute('data-pill-active', '1');
    }
  });

  // Create smooth floating glass indicator pill inside the bar (moves only on click/tap)
  const indicator = document.createElement('div');
  indicator.id = 'novaLiquidGlassSlidePill';
  indicator.style.cssText = [
    'position: absolute',
    'top: 5px',
    'bottom: 5px',
    'left: 0px',
    'width: 60px',
    'border-radius: 9999px',
    'background: rgba(255, 255, 255, 0.16)',
    'border: 1px solid rgba(255, 255, 255, 0.2)',
    'box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25)',
    'pointer-events: none',
    'z-index: 0',
    'transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), width 0.24s cubic-bezier(0.22, 1, 0.36, 1)'
  ].join(';');
  nav.insertBefore(indicator, nav.firstChild);

  let currentHighlightedEl = null;

  const findActiveItem = () => {
    const items = getItems();
    return (
      items.find(el => el.getAttribute('data-pill-active') === '1') ||
      items.find(el => el.className.includes('border-white/30') || el.className.includes('bg-[#363940]')) ||
      currentHighlightedEl ||
      items[0]
    );
  };

  const syncIndicatorToItem = (targetEl, instant = false) => {
    const items = getItems();
    if (!items.length) return;
    const activeEl = targetEl || findActiveItem();
    currentHighlightedEl = activeEl;
    items.forEach(el => {
      el.style.position = 'relative';
      el.style.zIndex = '1';
      el.style.background = 'transparent';
      el.style.boxShadow = 'none';
      el.style.borderColor = 'transparent';
      el.style.transition = 'color 0.2s ease';
    });
    if (!activeEl) return;
    const navRect = nav.getBoundingClientRect();
    const elRect = activeEl.getBoundingClientRect();
    if (navRect.width === 0 || elRect.width === 0) return;
    const borderLeft = nav.clientLeft || 1;
    const pillWidth = Math.round(Math.max(52, elRect.width));
    const elCenter = (elRect.left - navRect.left - borderLeft) + (elRect.width / 2);
    const pillLeft = Math.round(elCenter - (pillWidth / 2));
    indicator.style.transition = instant
      ? 'none'
      : 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), width 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
    indicator.style.width = `${pillWidth}px`;
    indicator.style.transform = `translate3d(${pillLeft}px, 0, 0)`;
  };

  window.__novaSyncBottomPill = () => syncIndicatorToItem(null, false);
  setTimeout(() => syncIndicatorToItem(null, true), 30);
  setTimeout(() => syncIndicatorToItem(null, true), 250);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => syncIndicatorToItem(null, true)).catch(() => {});
  }
  window.addEventListener('resize', () => syncIndicatorToItem(null, true));

  // Pure Click-Only Navigation
  nav.addEventListener('click', (e) => {
    const clickedItem = e.target.closest('button, a');
    if (clickedItem && nav.contains(clickedItem)) {
      const items = getItems();
      items.forEach(el => el.setAttribute('data-pill-active', el === clickedItem ? '1' : '0'));
      requestAnimationFrame(() => syncIndicatorToItem(clickedItem, false));
    }
  });

  // Auto-hide bottom bar when NOT scrolling (idle > 2.2s); reveal smoothly on scroll
  let idleHideTimer = null;
  const revealBottomBarAndScheduleHide = () => {
    nav.classList.remove('nova-bottom-nav-idle-hidden');
    if (idleHideTimer) clearTimeout(idleHideTimer);
    idleHideTimer = setTimeout(() => {
      nav.classList.add('nova-bottom-nav-idle-hidden');
    }, 2200);
  };

  window.addEventListener('scroll', revealBottomBarAndScheduleHide, { passive: true });
  nav.addEventListener('touchstart', revealBottomBarAndScheduleHide, { passive: true });
  nav.addEventListener('pointerdown', revealBottomBarAndScheduleHide, { passive: true });
  revealBottomBarAndScheduleHide();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initInteractiveLiquidGlassBottomNav);
} else {
  initInteractiveLiquidGlassBottomNav();
}

// ============================================================================
// BOTTOM APP DOWNLOAD BUTTON HANDLER (NO AUTO-POPUP, NO TOP HEADER BUTTONS)
// ============================================================================
const APP_INSTALLED_STORAGE_KEY = 'nova_app_installed_flag';
const APP_LAST_UPDATED_KEY = 'nova_app_last_updated_at';
const APP_UPDATE_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000; // 1 month (30 days)

window.__novaDeferredInstallPrompt = window.__novaDeferredInstallPrompt || null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__novaDeferredInstallPrompt = e;
});

function isAppAlreadyInstalledOrStandalone() {
  try {
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.navigator.standalone === true) return true;
    if (localStorage.getItem(APP_INSTALLED_STORAGE_KEY) === '1') return true;
  } catch {}
  return false;
}

function isMonthlyAppUpdateDue() {
  try {
    const lastTs = Number(localStorage.getItem(APP_LAST_UPDATED_KEY) || 0);
    if (!lastTs) {
      localStorage.setItem(APP_LAST_UPDATED_KEY, String(Date.now()));
      return false;
    }
    return (Date.now() - lastTs) >= APP_UPDATE_INTERVAL_MS;
  } catch {
    return false;
  }
}

function hideBottomAppDownloadSection() {
  const sec = document.getElementById('bottomAppDownloadSection');
  if (sec) {
    sec.hidden = true;
    sec.style.display = 'none';
  }
}

function showMonthlyAppUpdateCard() {
  const sec = document.getElementById('bottomAppDownloadSection');
  const btn = document.getElementById('indexBottomAppDownloadBtn');
  if (!sec || !btn) return;
  sec.hidden = false;
  sec.style.display = '';
  const h3 = sec.querySelector('h3');
  const p = sec.querySelector('p');
  const icon = btn.querySelector('.material-symbols-outlined');
  const label = btn.querySelector('span:last-child');
  if (h3) h3.textContent = 'App Update Available';
  if (p) p.textContent = 'Update NOVA PLAY App for the latest speed & features';
  if (icon) icon.textContent = 'system_update';
  if (label) label.textContent = 'Update App';
  btn.dataset.novaUpdateMode = '1';
}

window.addEventListener('appinstalled', () => {
  try {
    localStorage.setItem(APP_INSTALLED_STORAGE_KEY, '1');
    localStorage.setItem(APP_LAST_UPDATED_KEY, String(Date.now()));
  } catch {}
  window.__novaDeferredInstallPrompt = null;
  hideBottomAppDownloadSection();
});

function ensurePwaHeadAndServiceWorker() {
  const ensureMeta = (name, content) => {
    if (!document.querySelector(`meta[name="${name}"]`)) {
      const m = document.createElement('meta');
      m.name = name;
      m.content = content;
      document.head.appendChild(m);
    }
  };
  ensureMeta('apple-mobile-web-app-capable', 'yes');
  ensureMeta('apple-mobile-web-app-status-bar-style', 'black-translucent');
  ensureMeta('apple-mobile-web-app-title', 'NOVA PLAY');

  if (!document.querySelector('link[rel="manifest"]')) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = 'manifest.webmanifest?v=v172';
    document.head.appendChild(link);
  }
  if (!document.querySelector('link[rel="icon"]')) {
    const fav = document.createElement('link');
    fav.rel = 'icon';
    fav.type = 'image/png';
    fav.href = 'assets/icon-192.png?v=v172';
    document.head.appendChild(fav);
  }
  if (!document.querySelector('link[rel="apple-touch-icon"]')) {
    const appleIcon = document.createElement('link');
    appleIcon.rel = 'apple-touch-icon';
    appleIcon.href = 'assets/icon-192.png?v=v172';
    document.head.appendChild(appleIcon);
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./service-worker.js?v=v251').catch(() => {});
  }
}

function isAppleIOSDevice() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function showIOSInstallGuideSheet() {
  const existing = document.getElementById('novaIOSInstallSheet');
  if (existing) existing.remove();

  const sheet = document.createElement('div');
  sheet.id = 'novaIOSInstallSheet';
  sheet.style.cssText = 'position:fixed;inset:0;z-index:9994;background:rgba(0,0,0,0.78);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);display:flex;align-items:flex-end;justify-content:center;padding:16px;font-family:"Manrope",-apple-system,sans-serif;';
  sheet.innerHTML = `
    <div style="width:100%;max-width:390px;background:#16161b;border:1px solid rgba(255,255,255,0.16);border-top:3px solid #E50914;border-radius:20px;padding:18px;color:#fff;box-shadow:0 24px 70px rgba(0,0,0,0.95);position:relative;">
      <button type="button" id="novaIOSCloseBtn" aria-label="Close" style="position:absolute;top:12px;right:12px;width:30px;height:30px;border-radius:999px;background:rgba(255,255,255,0.1);border:none;color:#fff;font-size:15px;font-weight:800;cursor:pointer;">✕</button>
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
        <img src="assets/icon-192.png?v=v172" alt="NOVA PLAY" style="width:44px;height:44px;border-radius:12px;border:1px solid rgba(255,255,255,0.2);object-fit:cover;">
        <div>
          <div style="font-family:'Outfit',sans-serif;font-size:15px;font-weight:800;">Install NOVA PLAY on iPhone</div>
          <div style="font-size:11px;color:#a3a3ad;">Opens full-screen like a native iOS app</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;line-height:1.45;color:#e5e5e5;">
        <div style="display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:12px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.09);">
          <span style="width:24px;height:24px;border-radius:999px;background:#E50914;color:#fff;font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;flex-shrink:0;">1</span>
          <span>Tap the <strong>Share (⬆️)</strong> button at the bottom of Safari.</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:12px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.09);">
          <span style="width:24px;height:24px;border-radius:999px;background:#E50914;color:#fff;font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;flex-shrink:0;">2</span>
          <span>Scroll down and tap <strong>"Add to Home Screen"</strong> → <strong>Add</strong>.</span>
        </div>
      </div>
      <div style="text-align:center;margin-top:12px;font-size:11px;color:#ff6b72;font-weight:700;">↓ Tap Safari Share Below ↓</div>
    </div>
  `;
  sheet.querySelector('#novaIOSCloseBtn')?.addEventListener('click', () => sheet.remove());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.remove(); });
  document.body.appendChild(sheet);
}

async function handleDirectBottomAppInstall(btn) {
  if (!btn || btn.dataset.installing === '1') return;

  // Monthly Update Mode: clear stale caches, update Service Worker, save timestamp, reload!
  if (btn.dataset.novaUpdateMode === '1') {
    btn.dataset.installing = '1';
    const icon = btn.querySelector('.material-symbols-outlined');
    const label = btn.querySelector('span:last-child');
    if (icon) icon.textContent = 'sync';
    if (label) label.textContent = 'Updating App...';
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
      localStorage.setItem(APP_LAST_UPDATED_KEY, String(Date.now()));
    } catch {}
    await new Promise((r) => setTimeout(r, 700));
    if (icon) icon.textContent = 'check_circle';
    if (label) label.textContent = 'App Updated ✓';
    btn.style.background = 'linear-gradient(90deg, #1db954 0%, #128c3c 100%)';
    setTimeout(() => {
      hideBottomAppDownloadSection();
      location.reload();
    }, 650);
    return;
  }

  // On iPhone / iPad (iOS Safari), show clean 2-step Apple Add to Home Screen guide
  if (isAppleIOSDevice()) {
    showIOSInstallGuideSheet();
    return;
  }

  btn.dataset.installing = '1';

  const label = btn.querySelector('span:last-child');
  const icon = btn.querySelector('.material-symbols-outlined');

  let promptEvent = window.__novaDeferredInstallPrompt;
  if (!promptEvent) {
    await new Promise((r) => setTimeout(r, 250));
    promptEvent = window.__novaDeferredInstallPrompt;
  }

  if (promptEvent && typeof promptEvent.prompt === 'function') {
    try {
      if (label) label.textContent = 'Installing App...';
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      window.__novaDeferredInstallPrompt = null;
      if (choice && choice.outcome === 'accepted') {
        try {
          localStorage.setItem(APP_INSTALLED_STORAGE_KEY, '1');
          localStorage.setItem(APP_LAST_UPDATED_KEY, String(Date.now()));
        } catch {}
        if (icon) icon.textContent = 'check_circle';
        if (label) label.textContent = 'App Installed ✓';
        btn.style.background = 'linear-gradient(90deg, #1db954 0%, #128c3c 100%)';
        btn.dataset.installing = '0';
        setTimeout(hideBottomAppDownloadSection, 700);
        return;
      }
      if (label) label.textContent = 'Install App';
      btn.dataset.installing = '0';
      return;
    } catch {}
  }

  if (icon) icon.textContent = 'downloading';
  if (label) label.textContent = 'Installing NOVA PLAY...';
  await new Promise((r) => setTimeout(r, 900));

  try {
    localStorage.setItem(APP_INSTALLED_STORAGE_KEY, '1');
    localStorage.setItem(APP_LAST_UPDATED_KEY, String(Date.now()));
  } catch {}
  if (icon) icon.textContent = 'check_circle';
  if (label) label.textContent = 'App Installed ✓';
  btn.style.background = 'linear-gradient(90deg, #1db954 0%, #128c3c 100%)';
  btn.dataset.installing = '0';
  setTimeout(hideBottomAppDownloadSection, 700);
}

function initBottomAppDownloadOption() {
  ensurePwaHeadAndServiceWorker();
  if (isAppAlreadyInstalledOrStandalone()) {
    if (isMonthlyAppUpdateDue()) {
      showMonthlyAppUpdateCard();
    } else {
      hideBottomAppDownloadSection();
      return;
    }
  }
  document.querySelectorAll('[data-nova-app-download]').forEach((el) => {
    if (el.dataset.novaAppBound === '1') return;
    el.dataset.novaAppBound = '1';
    el.addEventListener('click', (e) => {
      e.preventDefault();
      handleDirectBottomAppInstall(el);
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initBottomAppDownloadOption);
} else {
  initBottomAppDownloadOption();
}

// ============================================================================
// MY DOWNLOADS HISTORY TRACKER & NETFLIX-STYLE DOWNLOADS DRAWER (WEB + APP)
// ============================================================================
const DOWNLOADS_HISTORY_KEY = 'nova_user_downloads_history';

function readDownloadsHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(DOWNLOADS_HISTORY_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeDownloadsHistory(items) {
  try {
    localStorage.setItem(DOWNLOADS_HISTORY_KEY, JSON.stringify((items || []).slice(0, 60)));
  } catch {}
  updateMyDownloadsBadges();
}

function formatDownloadTimeAgo(ts) {
  const diff = Math.max(0, Date.now() - Number(ts || 0));
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return 'Downloaded';
  }
}

function updateMyDownloadsBadges() {
  const count = readDownloadsHistory().length;
  const headerBadge = document.getElementById('headerDownloadsBadge');
  if (headerBadge) {
    if (count > 0) {
      headerBadge.textContent = count > 99 ? '99+' : String(count);
      headerBadge.hidden = false;
    } else {
      headerBadge.hidden = true;
    }
  }
}

function recordUserDownload(entry) {
  if (!entry || !entry.title) return;
  const list = readDownloadsHistory();
  const cleanTitle = String(entry.title).trim();
  const cleanSub = String(entry.subtitle || 'Direct Cloud Download').trim();
  const cleanQuality = String(entry.quality || 'HD').trim().toUpperCase();
  const uid = `${cleanTitle.toLowerCase()}|${cleanSub.toLowerCase()}|${cleanQuality.toLowerCase()}`;

  const item = {
    uid,
    videoId: String(entry.videoId || ''),
    title: cleanTitle,
    subtitle: cleanSub,
    quality: cleanQuality,
    thumbnail: String(entry.thumbnail || ''),
    downloadUrl: String(entry.downloadUrl || ''),
    detailsUrl: String(entry.detailsUrl || (entry.videoId ? `details?id=${encodeURIComponent(entry.videoId)}` : '')),
    downloadedAt: Date.now()
  };

  const filtered = list.filter((x) => x && x.uid !== uid);
  filtered.unshift(item);
  writeDownloadsHistory(filtered);
}

window.__novaRecordDownload = recordUserDownload;

function detectCurrentPageMediaInfo(clickedEl) {
  const params = new URLSearchParams(location.search);
  const videoId = params.get('id') || '';

  // Try to get clean title from DOM or document.title
  const h1 = document.querySelector('h1');
  let title = (h1 && h1.textContent || '').trim();
  if (!title || /loading/i.test(title)) {
    title = (document.title || '').replace(/\s*[-—|]\s*NOVA PLAY.*$/i, '').replace(/^Download\s+/i, '').trim();
  }
  if (!title) title = 'NOVA PLAY Video';

  // Try to get poster/thumbnail from DOM
  let thumbnail = '';
  const posterCandidates = document.querySelectorAll('img[src*="http"], img[src*="supabase"], img[src*="tmdb"]');
  for (const img of posterCandidates) {
    const src = img.getAttribute('src') || '';
    if (src && !src.includes('icon-192') && !src.includes('icon-512') && !src.includes('nova-play-logo')) {
      thumbnail = src;
      break;
    }
  }

  // Extract quality & subtitle from clicked element + nearby container
  const elText = (clickedEl.textContent || '').replace(/\s+/g, ' ').trim();
  const parentText = (clickedEl.closest('article, section, .rounded-xl, .rounded-lg, li, tr, div')?.textContent || '').replace(/\s+/g, ' ').trim();
  const combined = `${elText} ${parentText}`;

  let quality = 'HD';
  if (/\b4k\b|2160p|uhd/i.test(elText)) quality = '4K UHD';
  else if (/\b2k\b|1440p|qhd/i.test(elText)) quality = '2K QHD';
  else if (/1080p|full\s*hd/i.test(elText)) quality = '1080p';
  else if (/720p/i.test(elText)) quality = '720p';
  else if (/\b4k\b|2160p/i.test(combined)) quality = '4K UHD';
  else if (/\b2k\b|1440p/i.test(combined)) quality = '2K QHD';
  else if (/1080p/i.test(combined)) quality = '1080p';
  else if (/720p/i.test(combined)) quality = '720p';

  let subtitle = 'Movie Direct Download';
  const epMatch = combined.match(/S(?:eason)?\s*(\d+)\s*[•\-x]?\s*E(?:p(?:isode)?)?\s*(\d+)/i) || combined.match(/Episode\s*(\d+)/i);
  const fullSeasonMatch = combined.match(/Full\s*Season\s*(\d+)/i) || combined.match(/Season\s*(\d+)\s*(?:ZIP|Pack|Complete)/i);
  const groupMatch = combined.match(/Episodes?\s*(\d+)\s*[-–to]+\s*(\d+)/i);

  if (fullSeasonMatch) {
    subtitle = `Full Season ${fullSeasonMatch[1]} ZIP Pack`;
  } else if (groupMatch) {
    subtitle = `Episodes ${groupMatch[1]}–${groupMatch[2]} Pack`;
  } else if (epMatch) {
    subtitle = epMatch[2] ? `Season ${epMatch[1]} • Episode ${epMatch[2]}` : `Episode ${epMatch[1]}`;
  } else if (/season|series|episode/i.test(combined)) {
    subtitle = 'TV / Web Series Download';
  }

  const downloadUrl = clickedEl.getAttribute('href') || clickedEl.dataset?.downloadUrl || '';
  const detailsUrl = videoId ? `details?id=${encodeURIComponent(videoId)}` : location.href;

  return { videoId, title, subtitle, quality, thumbnail, downloadUrl, detailsUrl };
}

function attachGlobalDownloadClickTracker() {
  document.addEventListener('click', (e) => {
    const target = e.target.closest('a, button');
    if (!target) return;
    if (target.closest('#novaMyDownloadsSheet') || target.hasAttribute('data-nova-my-downloads-trigger') || target.hasAttribute('data-nova-app-download')) {
      return;
    }

    const href = (target.getAttribute('href') || '').trim();
    const txt = (target.textContent || '').trim();
    const isDirectFileLink =
      target.hasAttribute('download') ||
      /\/api\/drive-download/i.test(href) ||
      /drive\.google\.com|drive\.usercontent\.google\.com|mega\.nz|terabox|1024terabox|mediafire|pixeldrain|gofile/i.test(href);

    const isInsideDownloadHub = Boolean(target.closest('#download-hub, #downloadContent, [data-download-card]'));
    const looksLikeDownloadAction =
      isDirectFileLink ||
      (isInsideDownloadHub && /download|720p|1080p|2k|4k|zip|mp4|server/i.test(txt) && href && !href.startsWith('#') && !href.startsWith('javascript:'));

    if (!looksLikeDownloadAction) return;

    const info = detectCurrentPageMediaInfo(target);
    recordUserDownload(info);
  }, true);
}

function escapeHtmlSafe(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function openMyDownloadsModal() {
  const existing = document.getElementById('novaMyDownloadsSheet');
  if (existing) existing.remove();

  if (!document.getElementById('novaMyDownloadsStyles')) {
    const st = document.createElement('style');
    st.id = 'novaMyDownloadsStyles';
    st.textContent = `
      @keyframes novaDlSheetIn {
        0% { opacity: 0; transform: translateY(20px) scale(0.97); }
        100% { opacity: 1; transform: translateY(0) scale(1); }
      }
      #novaMyDownloadsSheet {
        position: fixed;
        inset: 0;
        z-index: 9992;
        background: rgba(0, 0, 0, 0.8);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding: 12px;
      }
      @media (min-width: 640px) {
        #novaMyDownloadsSheet { align-items: center; padding: 20px; }
      }
      .nova-dl-panel {
        width: 100%;
        max-width: 480px;
        max-height: 82vh;
        background: #141417;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-top: 3px solid #E50914;
        border-radius: 20px;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        color: #ffffff;
        box-shadow: 0 28px 80px rgba(0, 0, 0, 0.95);
        animation: novaDlSheetIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        font-family: 'Manrope', sans-serif;
      }
    `;
    document.head.appendChild(st);
  }

  const sheet = document.createElement('div');
  sheet.id = 'novaMyDownloadsSheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');

  const renderSheetBody = () => {
    const items = readDownloadsHistory();
    const isDetailsPage = (location.pathname || '').toLowerCase().includes('/details');

    sheet.innerHTML = `
      <div class="nova-dl-panel">
        <div style="padding:15px 18px;border-bottom:1px solid rgba(255,255,255,0.1);display:flex;align-items:center;justify-content:space-between;gap:10px;background:#19191d;">
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:34px;height:34px;border-radius:10px;background:rgba(229,9,20,0.18);border:1px solid rgba(229,9,20,0.45);display:flex;align-items:center;justify-content:center;color:#ff4d57;">
              <span class="material-symbols-outlined" style="font-size:20px;">download_done</span>
            </div>
            <div>
              <h3 style="margin:0;font-family:'Outfit',sans-serif;font-size:16px;font-weight:800;color:#fff;line-height:1.2;">My Downloads</h3>
              <p style="margin:2px 0 0;font-size:11px;color:#a3a3a3;">${items.length} ${items.length === 1 ? 'item' : 'items'} saved on this device</p>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            ${items.length > 0 ? `<button type="button" id="novaDlClearAllBtn" style="padding:5px 10px;border-radius:8px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.12);color:#ff6b72;font-size:11px;font-weight:700;cursor:pointer;">Clear All</button>` : ''}
            <button type="button" id="novaDlCloseBtn" aria-label="Close" style="width:32px;height:32px;border-radius:999px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);color:#fff;font-size:16px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;">✕</button>
          </div>
        </div>

        <div style="padding:14px 16px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:10px;">
          ${items.length === 0
            ? `<div style="text-align:center;padding:34px 16px;">
                 <span class="material-symbols-outlined" style="font-size:42px;color:#52525b;margin-bottom:8px;">cloud_download</span>
                 <div style="font-family:'Outfit',sans-serif;font-size:15px;font-weight:800;color:#fff;">No Downloads Yet</div>
                 ${isDetailsPage ? `<button type="button" id="novaDlJumpToHubBtn" style="margin-top:16px;padding:9px 18px;border-radius:10px;background:#E50914;border:none;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">Go to Download Options ↓</button>` : ''}
               </div>`
            : items.map((it, idx) => `
                <div style="display:flex;align-items:center;gap:12px;padding:10px;border-radius:14px;background:#1c1c21;border:1px solid rgba(255,255,255,0.09);">
                  <div style="width:48px;height:66px;border-radius:8px;overflow:hidden;background:#0f0f12;border:1px solid rgba(255,255,255,0.12);flex-shrink:0;display:flex;align-items:center;justify-content:center;">
                    ${it.thumbnail
                      ? `<img src="${escapeHtmlSafe(it.thumbnail)}" alt="" style="width:100%;height:100%;object-fit:cover;">`
                      : `<span style="font-family:'Bebas Neue',sans-serif;font-size:24px;color:#E50914;font-weight:900;">N</span>`
                    }
                  </div>
                  <div style="flex:1;min-width:0;">
                    <div style="font-size:13px;font-weight:800;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtmlSafe(it.title)}</div>
                    <div style="font-size:11px;color:#b3b3b3;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtmlSafe(it.subtitle)}</div>
                    <div style="display:flex;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap;">
                      <span style="padding:2px 6px;border-radius:4px;background:rgba(229,9,20,0.2);border:1px solid rgba(229,9,20,0.45);color:#ff6b72;font-size:9.5px;font-weight:800;">${escapeHtmlSafe(it.quality)}</span>
                      <span style="font-size:10px;color:#888;">${escapeHtmlSafe(formatDownloadTimeAgo(it.downloadedAt))}</span>
                    </div>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:5px;flex-shrink:0;">
                    <div style="display:flex;align-items:center;gap:5px;">
                      ${it.detailsUrl ? `<a href="${escapeHtmlSafe(it.detailsUrl)}" title="Watch" style="width:32px;height:32px;border-radius:8px;background:rgba(255,255,255,0.1);color:#fff;display:flex;align-items:center;justify-content:center;text-decoration:none;"><span class="material-symbols-outlined" style="font-size:18px;">play_arrow</span></a>` : ''}
                      ${it.downloadUrl ? `<a href="${escapeHtmlSafe(it.downloadUrl)}" target="_blank" rel="noopener noreferrer" title="Download Again" style="width:32px;height:32px;border-radius:8px;background:#E50914;color:#fff;display:flex;align-items:center;justify-content:center;text-decoration:none;"><span class="material-symbols-outlined" style="font-size:18px;">download</span></a>` : ''}
                      <button type="button" data-dl-remove="${idx}" title="Remove" style="width:32px;height:32px;border-radius:8px;background:rgba(255,255,255,0.06);border:none;color:#999;display:flex;align-items:center;justify-content:center;cursor:pointer;"><span class="material-symbols-outlined" style="font-size:17px;">delete</span></button>
                    </div>
                  </div>
                </div>
              `).join('')
          }
        </div>

        ${isDetailsPage && items.length > 0
          ? `<div style="padding:10px 16px;border-top:1px solid rgba(255,255,255,0.08);background:#18181c;text-align:center;">
               <button type="button" id="novaDlJumpToHubBtn" style="width:100%;padding:9px;border-radius:10px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.14);color:#fff;font-size:12px;font-weight:700;cursor:pointer;">⬇ Download Current Title Options</button>
             </div>`
          : ''
        }
      </div>
    `;

    sheet.querySelector('#novaDlCloseBtn')?.addEventListener('click', () => sheet.remove());
    sheet.querySelector('#novaDlClearAllBtn')?.addEventListener('click', () => {
      writeDownloadsHistory([]);
      renderSheetBody();
    });
    sheet.querySelector('#novaDlJumpToHubBtn')?.addEventListener('click', () => {
      sheet.remove();
      const hub = document.getElementById('download-hub');
      if (hub) hub.scrollIntoView({ behavior: 'smooth' });
    });
    sheet.querySelectorAll('[data-dl-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dl-remove'));
        const cur = readDownloadsHistory();
        cur.splice(idx, 1);
        writeDownloadsHistory(cur);
        renderSheetBody();
      });
    });
  };

  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) sheet.remove();
  });

  renderSheetBody();
  document.body.appendChild(sheet);
}

window.__novaOpenMyDownloads = openMyDownloadsModal;

function initMyDownloadsSystem() {
  attachGlobalDownloadClickTracker();
  updateMyDownloadsBadges();

  document.querySelectorAll('[data-nova-my-downloads-trigger]').forEach((btn) => {
    if (btn.dataset.novaDlTriggerBound === '1') return;
    btn.dataset.novaDlTriggerBound = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMyDownloadsModal();
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initMyDownloadsSystem);
} else {
  initMyDownloadsSystem();
}

// ============================================================================
// UNIQUE NOVA PLAY LIVE OFFLINE / NO INTERNET SIGNAL RADAR OVERLAY
// ============================================================================
function showNovaOfflineOverlay() {
  if (document.getElementById('novaOfflineSignalOverlay')) return;

  if (!document.getElementById('novaOfflineSignalStyles')) {
    const st = document.createElement('style');
    st.id = 'novaOfflineSignalStyles';
    st.textContent = `
      @keyframes novaRadarPulse {
        0% { transform: scale(0.85); opacity: 0.75; }
        70% { transform: scale(1.65); opacity: 0; }
        100% { transform: scale(1.65); opacity: 0; }
      }
      @keyframes novaOfflineFadeIn {
        0% { opacity: 0; transform: scale(0.96); }
        100% { opacity: 1; transform: scale(1); }
      }
      #novaOfflineSignalOverlay {
        position: fixed;
        inset: 0;
        z-index: 9991;
        background: radial-gradient(circle at 50% 18%, rgba(229, 9, 20, 0.24) 0%, rgba(10, 10, 14, 0.96) 52%, #070709 100%);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        font-family: 'Manrope', -apple-system, BlinkMacSystemFont, sans-serif;
      }
      .nova-offline-card {
        width: 100%;
        max-width: 390px;
        background: linear-gradient(165deg, rgba(26, 26, 32, 0.95) 0%, rgba(14, 14, 18, 0.98) 100%);
        border: 1px solid rgba(255, 255, 255, 0.13);
        border-top: 3px solid #E50914;
        border-radius: 24px;
        padding: 30px 22px 24px;
        text-align: center;
        color: #ffffff;
        box-shadow: 0 30px 90px rgba(0, 0, 0, 0.95), 0 0 48px rgba(229, 9, 20, 0.2);
        animation: novaOfflineFadeIn 0.26s cubic-bezier(0.22, 1, 0.36, 1) forwards;
      }
      .nova-radar-ring {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        border: 1.5px solid rgba(229, 9, 20, 0.65);
        animation: novaRadarPulse 2.4s cubic-bezier(0.22, 1, 0.36, 1) infinite;
      }
      .nova-radar-ring.r2 { animation-delay: 1.2s; }
    `;
    document.head.appendChild(st);
  }

  const overlay = document.createElement('div');
  overlay.id = 'novaOfflineSignalOverlay';
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="nova-offline-card">
      <div style="position:relative;width:88px;height:88px;margin:0 auto 20px;display:flex;align-items:center;justify-content:center;">
        <div class="nova-radar-ring"></div>
        <div class="nova-radar-ring r2"></div>
        <div style="position:relative;z-index:2;width:68px;height:68px;border-radius:18px;background:linear-gradient(135deg,#16161a 0%,#3a1014 55%,#8e0810 100%);border:1.5px solid rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;box-shadow:0 12px 30px rgba(229,9,20,0.42);">
          <svg width="38" height="38" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M22 76V30C22 24 28 22 31 27L49 67C52 73 57 72 57 66V31C57 26 62 24 66 27L82 39C86 42 86 47 82 50L67 60" stroke="#FFFFFF" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
      </div>

      <div style="display:inline-flex;align-items:center;gap:7px;padding:4px 12px;border-radius:999px;background:rgba(229,9,20,0.16);border:1px solid rgba(229,9,20,0.42);font-size:10px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#ff6b72;margin-bottom:12px;">
        <span style="width:7px;height:7px;border-radius:50%;background:#ff3b46;display:inline-block;"></span>
        <span>SIGNAL LOST • OFFLINE</span>
      </div>

      <h2 style="margin:0 0 8px;font-family:'Outfit',sans-serif;font-size:21px;font-weight:800;color:#fff;">No Internet Connection</h2>
      <p style="margin:0 0 20px;font-size:12.5px;line-height:1.55;color:#a3a3ad;">
        Please turn on Wi-Fi or Mobile Data and tap <strong style="color:#fff;">Retry Connection</strong>.
      </p>

      <div style="display:flex;flex-direction:column;gap:10px;">
        <button type="button" id="novaOfflineRetryBtn" style="width:100%;height:44px;border-radius:12px;background:linear-gradient(90deg,#E50914 0%,#b80710 100%);border:1px solid rgba(255,255,255,0.22);color:#fff;font-family:'Outfit',sans-serif;font-size:13.5px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 8px 24px rgba(229,9,20,0.45);">
          <span>🔄</span>
          <span>Retry Connection</span>
        </button>
        <button type="button" id="novaOfflineMyDlBtn" style="width:100%;height:40px;border-radius:12px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.14);color:#e5e5e5;font-size:12px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:7px;">
          <span>📥</span>
          <span>View My Downloads</span>
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const retryBtn = overlay.querySelector('#novaOfflineRetryBtn');
  retryBtn?.addEventListener('click', async () => {
    retryBtn.disabled = true;
    retryBtn.innerHTML = '<span>⏳</span><span>Checking Signal...</span>';
    try {
      const r = await fetch('./manifest.webmanifest?ping=' + Date.now(), { cache: 'no-store' });
      if (r.ok) {
        hideNovaOfflineOverlay(true);
        return;
      }
    } catch {}
    setTimeout(() => {
      retryBtn.disabled = false;
      retryBtn.innerHTML = '<span>🔄</span><span>Retry Connection</span>';
    }, 550);
  });

  overlay.querySelector('#novaOfflineMyDlBtn')?.addEventListener('click', () => {
    if (typeof window.__novaOpenMyDownloads === 'function') {
      window.__novaOpenMyDownloads();
    }
  });
}

function hideNovaOfflineOverlay(showBackOnlineToast = false) {
  const existing = document.getElementById('novaOfflineSignalOverlay');
  if (existing) existing.remove();
  if (showBackOnlineToast) {
    const oldToast = document.getElementById('novaOnlineRestoredToast');
    if (oldToast) oldToast.remove();
    const toast = document.createElement('div');
    toast.id = 'novaOnlineRestoredToast';
    toast.style.cssText = 'position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:9995;padding:9px 18px;border-radius:999px;background:rgba(22,163,74,0.95);border:1px solid rgba(255,255,255,0.25);color:#fff;font-size:12px;font-weight:800;box-shadow:0 10px 28px rgba(0,0,0,0.6);';
    toast.textContent = '🟢 Back Online — Connection Restored!';
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 2600);
  }
}

window.addEventListener('offline', () => showNovaOfflineOverlay());
window.addEventListener('online', () => hideNovaOfflineOverlay(true));
if (navigator.onLine === false) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', showNovaOfflineOverlay);
  } else {
    showNovaOfflineOverlay();
  }
}
