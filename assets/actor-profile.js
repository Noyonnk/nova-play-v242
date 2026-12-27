import { supabase, fetchAllRows } from './supabase.js?v=v246';

const $ = (id) => document.getElementById(id);

const yearEl = $('year');
if (yearEl) yearEl.textContent = new Date().getFullYear();

const menuBtn = $('menuBtn');
const mainNav = $('mainNav');
if (menuBtn && mainNav) {
  menuBtn.addEventListener('click', () => {
    mainNav.hidden = !mainNav.hidden;
  });
}

const unlocked = () => sessionStorage.getItem('nova_18plus_unlocked') === 'yes';

const SECTION_MARKERS = ['Movies', 'Movie', 'TV Web Series', 'Web Series', 'Series'];
const PROTECTED_COMMA_CAT = 'DC, Marvel or Superhero';
const PROTECTED_PLACEHOLDER = '__DC_MARVEL_SUPERHERO__';

function parseRawTokens(rawCat) {
  return String(rawCat || '')
    .replace(/DC,\s*Marvel or Superhero(?:\s*\.\.\.)?/gi, PROTECTED_PLACEHOLDER)
    .split(',')
    .map((s) => s.trim().replace(new RegExp(PROTECTED_PLACEHOLDER, 'g'), PROTECTED_COMMA_CAT))
    .filter(Boolean);
}

function parseCategories(rawCat) {
  return parseRawTokens(rawCat)
    .filter((c) => !SECTION_MARKERS.some((m) => m.toLowerCase() === c.toLowerCase()) && !/^(year|quality|uploader):/i.test(c));
}

function getMovieYear(v) {
  const yrToken = parseRawTokens(v?.category).find((t) => /^year:\d{4}$/i.test(t));
  if (yrToken) return yrToken.split(':')[1];
  const m = String(v?.title || '').match(/\b(19\d{2}|20\d{2})\b/);
  if (m) return m[1];
  if (!v?.created_at) return new Date().getFullYear();
  const d = new Date(v.created_at);
  return Number.isNaN(d.getFullYear()) ? new Date().getFullYear() : d.getFullYear();
}

function getMovieQuality(v) {
  const qToken = parseRawTokens(v?.category).find((t) => /^quality:/i.test(t));
  if (qToken) {
    const val = qToken.slice(8).trim().toLowerCase();
    if (val === '720p') return '720p';
    if (val === '1080p') return '1080p';
    return '4K UHD';
  }
  return '4K UHD';
}

function formatCategories(rawCat, fallback = 'Cinema') {
  const list = parseCategories(rawCat);
  return list.length ? list.join(' • ') : fallback;
}

function hasCategory(rawCat, targetCat) {
  if (!targetCat || targetCat === 'all') return true;
  const target = String(targetCat).trim().toLowerCase();
  return parseCategories(rawCat).some((c) => c.toLowerCase() === target);
}

function is18PlusCat(rawCat) {
  return hasCategory(rawCat, '18+');
}

let currentActor = null;
let allMovies = [];
let activeCategory = 'all';
let sortMode = 'newest';
let searchQuery = '';
let visibleLimit = 10;

// Follow Actor persistence
function getFollowedActors() {
  try {
    return JSON.parse(localStorage.getItem('nova_followed_actors') || '[]').map(String);
  } catch {
    return [];
  }
}

function toggleFollowActor(actorId) {
  const sid = String(actorId);
  const list = getFollowedActors();
  const next = list.includes(sid) ? list.filter((x) => x !== sid) : [sid, ...list];
  localStorage.setItem('nova_followed_actors', JSON.stringify(next));
  return next.includes(sid);
}

function updateFollowBtnUI(isFollowed) {
  const favoriteBtn = $('favoriteBtn');
  if (!favoriteBtn) return;
  const labelSpan = favoriteBtn.querySelector('span:last-child');
  if (isFollowed) {
    favoriteBtn.classList.remove('bg-primary-container');
    favoriteBtn.classList.add('bg-[#262626]', 'border', 'border-white/25');
    if (labelSpan) labelSpan.textContent = 'Following';
  } else {
    favoriteBtn.classList.add('bg-primary-container', 'text-white');
    favoriteBtn.classList.remove('bg-[#262626]', 'border', 'border-white/25');
    if (labelSpan) labelSpan.textContent = 'Follow Actor';
  }
}

// Biography Read-More Toggle
const bioText = $('bioText');
const bioToggle = $('bioToggle');
let isBioExpanded = false;
if (bioToggle && bioText) {
  bioToggle.addEventListener('click', () => {
    isBioExpanded = !isBioExpanded;
    if (isBioExpanded) {
      bioText.classList.remove('line-clamp-2');
      bioToggle.innerHTML = '<span>Show less</span><span class="material-symbols-outlined text-[14px]">expand_less</span>';
    } else {
      bioText.classList.add('line-clamp-2');
      bioToggle.innerHTML = '<span>Read complete bio</span><span class="material-symbols-outlined text-[14px]">expand_more</span>';
    }
  });
}

// Share & Notification Buttons
const shareActorBtn = $('shareActorBtn');
if (shareActorBtn) {
  shareActorBtn.addEventListener('click', async () => {
    const shareUrl = window.location.href;
    const shareTitle = currentActor ? `${currentActor.name} — NOVA PLAY` : 'NOVA PLAY Actor Profile';
    if (navigator.share) {
      try {
        await navigator.share({ title: shareTitle, url: shareUrl });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      const lbl = $('shareActorLabel');
      if (lbl) {
        const prev = lbl.textContent;
        lbl.textContent = 'Copied!';
        setTimeout(() => { lbl.textContent = prev; }, 1600);
      }
    } catch {
      // ignore
    }
  });
}

const notifyActorBtn = $('notifyActorBtn');
if (notifyActorBtn) {
  notifyActorBtn.addEventListener('click', () => {
    notifyActorBtn.classList.toggle('text-primary');
    notifyActorBtn.classList.toggle('border-primary-container');
  });
}

function getMovieRating(v, idx) {
  const seed = String(v.id || idx).split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return (8.5 + (seed % 9) * 0.1).toFixed(1);
}

function createMovieCard(v, idx) {
  const card = document.createElement('div');
  card.className = 'group relative rounded-xl bg-surface-container-low border border-outline-variant/20 overflow-hidden flex flex-col hover:border-primary-container/50 glow-cyan-card transition-all duration-300 cursor-pointer';
  const detailsUrl = `details?id=${encodeURIComponent(v.id)}`;
  const downloadUrl = `download?id=${encodeURIComponent(v.id)}`;

  card.addEventListener('click', () => {
    window.location.href = detailsUrl;
  });

  const rating = getMovieRating(v, idx);
  const year = getMovieYear(v);
  const cat = formatCategories(v.category, 'Cinema');
  const badge1 = v.custom_badge || v.badge || getMovieQuality(v);
  const shortName = currentActor?.name ? currentActor.name.trim().split(/\s+/).slice(-1)[0] : 'Star';
  const desc = (v.description || '').trim() || `Stream or download ${v.title || 'this feature release'} in master Ultra HD quality on NOVA PLAY.`;

  const bannerWrap = document.createElement('div');
  bannerWrap.className = 'relative aspect-[16/8] overflow-hidden bg-surface-container-lowest';

  if (v.thumbnail_url) {
    const img = document.createElement('img');
    img.src = v.thumbnail_url;
    img.alt = v.title || 'Movie Banner';
    img.loading = 'lazy';
    img.className = 'w-full h-full object-cover group-hover:scale-105 transition-transform duration-500';
    bannerWrap.append(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'w-full h-full flex items-center justify-center bg-gradient-to-br from-surface-container-high to-surface-container-lowest text-primary font-headline-md text-sm font-bold';
    ph.textContent = 'NOVA 4K';
    bannerWrap.append(ph);
  }

  const grad = document.createElement('div');
  grad.className = 'absolute inset-0 bg-gradient-to-t from-surface-container-low via-transparent to-black/30';
  bannerWrap.append(grad);

  const leftBadges = document.createElement('div');
  leftBadges.className = 'absolute top-1.5 left-1.5 flex gap-1';
  leftBadges.innerHTML = `
    <span class="px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/20 text-white font-badge-sm text-[10px] font-bold">${badge1}</span>
    <span class="px-1.5 py-0.5 rounded bg-primary-container/20 backdrop-blur-md border border-primary-container/40 text-primary font-badge-sm text-[10px] font-bold">HDR10+</span>
  `;
  bannerWrap.append(leftBadges);

  const rightScore = document.createElement('div');
  rightScore.className = 'absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-md border border-white/10 flex items-center gap-1 text-primary';
  rightScore.innerHTML = `
    <span class="material-symbols-outlined text-[11px]" style="font-variation-settings: 'FILL' 1;">star</span>
    <span class="font-label-md text-[11px] font-bold text-on-surface">${rating}</span>
  `;
  bannerWrap.append(rightScore);

  const contentWrap = document.createElement('div');
  contentWrap.className = 'p-2.5 flex-1 flex flex-col justify-between';

  const topBlock = document.createElement('div');
  const metaRow = document.createElement('div');
  metaRow.className = 'flex items-center justify-between text-body-sm text-outline mb-1';
  const metaLeft = document.createElement('span');
  metaLeft.className = 'truncate text-[10px]';
  metaLeft.textContent = `${year} • ${cat}`;
  const metaRight = document.createElement('span');
  metaRight.className = 'text-primary-fixed-dim text-[10px] font-medium truncate';
  metaRight.textContent = `Lead: ${shortName}`;
  metaRow.append(metaLeft, metaRight);

  const titleEl = document.createElement('h3');
  titleEl.className = 'text-[12px] font-bold text-on-surface group-hover:text-primary transition-colors truncate';
  titleEl.textContent = v.title || 'Untitled Release';

  const descEl = document.createElement('p');
  descEl.className = 'text-[11px] text-on-surface-variant line-clamp-2 mt-0.5 leading-snug';
  descEl.textContent = desc;

  topBlock.append(metaRow, titleEl, descEl);

  const bottomBar = document.createElement('div');
  bottomBar.className = 'mt-2 pt-2 border-t border-outline-variant/20 flex items-center justify-between';

  const resTag = document.createElement('div');
  resTag.className = 'flex items-center gap-1 text-outline text-[11px]';
  resTag.innerHTML = `<span class="material-symbols-outlined text-[13px] text-primary">cloud_done</span><span class="text-[10px]">${getMovieQuality(v)}</span>`;

  const btnGroup = document.createElement('div');
  btnGroup.className = 'flex items-center gap-1';

  const dlBtn = document.createElement('a');
  dlBtn.href = downloadUrl;
  dlBtn.title = 'Download Offline';
  dlBtn.className = 'p-1 rounded-lg bg-surface-container hover:bg-surface-bright text-on-surface hover:text-primary transition-colors no-underline flex items-center justify-center';
  dlBtn.innerHTML = `<span class="material-symbols-outlined text-[14px]">download</span>`;
  dlBtn.addEventListener('click', (e) => e.stopPropagation());

  const streamBtn = document.createElement('a');
  streamBtn.href = detailsUrl;
  streamBtn.className = 'px-2.5 py-0.5 rounded bg-primary-container text-white font-label-md text-[11px] font-bold flex items-center gap-1 hover:bg-[#f6121d] glow-cyan-sm transition-all no-underline';
  streamBtn.innerHTML = `<span class="material-symbols-outlined text-[13px]" style="font-variation-settings: 'FILL' 1;">play_arrow</span><span>Watch</span>`;
  streamBtn.addEventListener('click', (e) => e.stopPropagation());

  btnGroup.append(dlBtn, streamBtn);
  bottomBar.append(resTag, btnGroup);

  contentWrap.append(topBlock, bottomBar);
  card.append(bannerWrap, contentWrap);

  return card;
}

function renderFilterTabs() {
  const tabsWrap = $('filmographyFilterTabs');
  if (!tabsWrap) return;
  const uniqueCats = [...new Set(allMovies.flatMap((m) => parseCategories(m.category)).filter(Boolean))].slice(0, 5);
  const tabList = ['all', ...(uniqueCats.length ? uniqueCats : ['Sci-Fi', 'Thriller', 'Action'])];

  tabsWrap.innerHTML = '';
  tabList.forEach((cat) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = activeCategory === cat;
    btn.className = isActive
      ? 'px-3.5 py-1.5 rounded-lg bg-surface-container-highest text-primary font-label-md text-label-md font-semibold transition-all whitespace-nowrap'
      : 'px-3.5 py-1.5 rounded-lg hover:text-on-surface text-outline font-label-md text-label-md transition-all whitespace-nowrap';
    btn.textContent = cat === 'all' ? 'All' : cat;
    btn.addEventListener('click', () => {
      activeCategory = cat;
      visibleLimit = 10;
      renderFilterTabs();
      renderMovies();
    });
    tabsWrap.append(btn);
  });
}

function renderMovies() {
  const grid = $('actorMoviesGrid');
  if (!grid) return;

  const q = searchQuery.trim().toLowerCase();
  const isUnlocked = unlocked();
  const filtered = allMovies.filter((v) => {
    if (is18PlusCat(v.category) && !isUnlocked) return false;
    if (q && q.includes('18+') && !isUnlocked) return false;
    const catOk = activeCategory === 'all' || hasCategory(v.category, activeCategory);
    const qOk = !q ||
      (v.title && v.title.toLowerCase().includes(q)) ||
      (v.category && v.category.toLowerCase().includes(q)) ||
      (v.description && v.description.toLowerCase().includes(q));
    return catOk && qOk;
  });

  filtered.sort((a, b) => {
    if (sortMode === 'rating') {
      return parseFloat(getMovieRating(b, 0)) - parseFloat(getMovieRating(a, 0));
    }
    if (sortMode === 'views') {
      return (b.views_count || 0) - (a.views_count || 0);
    }
    return new Date(b.created_at || 0) - new Date(a.created_at || 0);
  });

  const countBadge = $('actorMovieCount');
  if (countBadge) {
    countBadge.textContent = `${filtered.length} ${filtered.length === 1 ? 'Title' : 'Titles'} Available`;
  }

  grid.innerHTML = '';
  if (!filtered.length) {
    grid.innerHTML = `
      <div class="col-span-full py-12 text-center bg-surface-container-low/60 border border-outline-variant/20 rounded-xl">
        <span class="material-symbols-outlined text-primary-container text-[32px] mb-2">movie_off</span>
        <p class="text-on-surface font-title-sm text-sm font-bold">No titles available in this filter</p>
        <p class="text-outline font-body-sm text-xs mt-1">Try switching category tabs or clearing your search filter.</p>
      </div>`;
  } else {
    filtered.slice(0, visibleLimit).forEach((v, idx) => {
      grid.append(createMovieCard(v, idx));
    });
  }

  const loadMoreText = $('loadMoreMoviesText');
  const loadMoreBtn = $('loadMoreMoviesBtn');
  if (loadMoreText && loadMoreBtn) {
    const remaining = filtered.length - visibleLimit;
    if (remaining > 0) {
      loadMoreText.textContent = `Show Remaining ${remaining} ${remaining === 1 ? 'Title' : 'Titles'} in ${currentActor?.name || 'Actor'} Universe`;
      loadMoreBtn.onclick = () => {
        visibleLimit += 10;
        renderMovies();
      };
    } else {
      loadMoreText.textContent = `Explore Full NOVA PLAY Library`;
      loadMoreBtn.onclick = () => {
        window.location.href = './#library';
      };
    }
  }
}

async function renderCollaborators(currentActorId, currentCategory) {
  const collabGrid = $('collaboratorsGrid');
  if (!collabGrid) return;

  const [actorsRes, linksRes] = await Promise.all([
    supabase.from('nova_actors').select('id,name,photo_url,category,gender').neq('id', currentActorId).limit(20),
    supabase.from('nova_actor_movies').select('actor_id')
  ]);

  const counts = {};
  (linksRes.data || []).forEach((r) => {
    if (r.actor_id) counts[r.actor_id] = (counts[r.actor_id] || 0) + 1;
  });

  const pool = (actorsRes.data || []).filter((a) => !is18PlusCat(a.category) || unlocked());
  pool.sort((a, b) => {
    const sameCatA = a.category === currentCategory ? 1 : 0;
    const sameCatB = b.category === currentCategory ? 1 : 0;
    if (sameCatB !== sameCatA) return sameCatB - sameCatA;
    return (counts[b.id] || 0) - (counts[a.id] || 0);
  });

  const selected = pool.slice(0, 4);
  collabGrid.innerHTML = '';

  if (!selected.length) {
    collabGrid.innerHTML = `<div class="col-span-full text-outline text-xs py-2">Explore more stars in the Actors directory.</div>`;
    return;
  }

  selected.forEach((c) => {
    const tCount = counts[c.id] || 1;
    const item = document.createElement('a');
    item.href = `actor?id=${encodeURIComponent(c.id)}`;
    item.className = 'flex items-center gap-2.5 p-2 rounded-lg bg-surface-container/40 hover:bg-surface-container border border-outline-variant/20 transition-all cursor-pointer group no-underline';

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'w-9 h-9 rounded-full overflow-hidden border border-outline-variant/40 group-hover:border-primary transition-colors flex-shrink-0 bg-surface-container-lowest flex items-center justify-center';
    if (c.photo_url) {
      const img = document.createElement('img');
      img.src = c.photo_url;
      img.alt = c.name || 'Co-Star';
      img.loading = 'lazy';
      img.className = 'w-full h-full object-cover object-top';
      avatarWrap.append(img);
    } else {
      const span = document.createElement('span');
      span.className = 'text-xs font-bold text-primary';
      span.textContent = (c.name || 'A').slice(0, 1).toUpperCase();
      avatarWrap.append(span);
    }

    const textWrap = document.createElement('div');
    textWrap.className = 'overflow-hidden';
    const nameP = document.createElement('p');
    nameP.className = 'font-label-md text-[12px] font-semibold text-on-surface truncate group-hover:text-primary leading-tight';
    nameP.textContent = c.name || 'Featured Co-Star';
    const subP = document.createElement('p');
    subP.className = 'font-body-sm text-[10px] text-outline truncate mt-0.5';
    subP.textContent = `${formatCategories(c.category, 'Co-Star')} • ${tCount} ${tCount === 1 ? 'Title' : 'Titles'}`;
    textWrap.append(nameP, subP);

    item.append(avatarWrap, textWrap);
    collabGrid.append(item);
  });
}

function promptPinModal() {
  return new Promise((resolve) => {
    const modal = $('actorPinModal');
    const pinInput = $('actorPinInput');
    const pinForm = $('actorPinForm');
    const msgEl = $('actorPinMessage');
    if (!modal || !pinForm) {
      resolve(false);
      return;
    }
    modal.hidden = false;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    if (pinInput) {
      pinInput.value = '';
      setTimeout(() => pinInput.focus(), 50);
    }
    if (msgEl) msgEl.textContent = '';

    pinForm.onsubmit = async (e) => {
      e.preventDefault();
      const pin = (pinInput?.value || '').trim();
      if (!/^[0-9]{4,8}$/.test(pin)) {
        if (msgEl) msgEl.textContent = 'Enter a 4–8 digit PIN.';
        return;
      }
      const btn = pinForm.querySelector('button[type="submit"]');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'VERIFYING…';
      }
      const check = await supabase.rpc('verify_18plus_pin', { p_pin: pin });
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'UNLOCK PROFILE';
      }
      if (check.error) {
        if (msgEl) msgEl.textContent = 'PIN verification is not configured.';
        return;
      }
      if (check.data === true) {
        sessionStorage.setItem('nova_18plus_unlocked', 'yes');
        modal.hidden = true;
        modal.classList.add('hidden');
        modal.classList.remove('flex');
        resolve(true);
      } else {
        if (msgEl) msgEl.textContent = 'Incorrect PIN. Try again.';
        if (pinInput) {
          pinInput.value = '';
          pinInput.focus();
        }
      }
    };
  });
}

// Search & Sort Listeners
const searchInput = $('filmographySearchInput');
if (searchInput) {
  searchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    visibleLimit = 10;
    renderMovies();
  });
}

const sortSelect = $('filmographySortSelect');
if (sortSelect) {
  sortSelect.addEventListener('change', (e) => {
    sortMode = e.target.value || 'newest';
    renderMovies();
  });
}

async function main() {
  let id = new URLSearchParams(location.search).get('id');
  const slugifyText = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'actor';
  const actorSlugMatch = (location.pathname || '').match(/^\/actor\/([^/]+)\/?$/i);
  const actorUrlSlug = actorSlugMatch ? decodeURIComponent(actorSlugMatch[1]).toLowerCase() : '';

  if (!id && actorUrlSlug) {
    const { data: allActors } = await fetchAllRows(() => supabase.from('nova_actors').select('id,name'));
    const exact = (allActors || []).find((a) => slugifyText(a.name) === actorUrlSlug);
    const partial = exact || (allActors || []).find((a) => slugifyText(a.name).startsWith(actorUrlSlug));
    if (partial) id = partial.id;
  }

  if (!id && !actorUrlSlug) {
    const firstRes = await supabase.from('nova_actors').select('id').neq('category', '18+').order('name').limit(1).maybeSingle();
    if (firstRes.data?.id) {
      id = firstRes.data.id;
    }
  }

  if (!id) {
    if ($('actorName')) $('actorName').textContent = 'Actor Not Found';
    if ($('bioText')) $('bioText').textContent = 'Please select an actor profile from the Actors Explorer.';
    if ($('actorMoviesGrid')) $('actorMoviesGrid').innerHTML = '';
    return;
  }

  const { data: actor, error } = await supabase
    .from('nova_actors')
    .select('id,name,photo_url,biography,gender,category')
    .eq('id', id)
    .maybeSingle();

  if (error || !actor) {
    if ($('actorName')) $('actorName').textContent = 'Could Not Load Actor Profile';
    if ($('bioText')) $('bioText').textContent = 'The requested actor profile could not be found in the database.';
    if ($('actorMoviesGrid')) $('actorMoviesGrid').innerHTML = '';
    return;
  }

  const cleanActorPath = `/actor/${slugifyText(actor.name)}`;
  if (location.pathname !== cleanActorPath || location.search) {
    try { history.replaceState(null, '', cleanActorPath); } catch {}
  }

  if (is18PlusCat(actor.category) && !unlocked()) {
    const ok = await promptPinModal();
    if (!ok) return;
  }

  currentActor = actor;
  const formattedActorCat = formatCategories(actor.category, 'Cinema');
  document.title = `${actor.name} - Actor Profile & Filmography | NOVA PLAY`;

  if ($('breadcrumbActorName')) $('breadcrumbActorName').textContent = actor.name;
  if ($('actorName')) $('actorName').textContent = actor.name;
  if ($('actorCategoryBadge')) $('actorCategoryBadge').textContent = formattedActorCat.toUpperCase();
  if ($('actorGenderBadge')) {
    $('actorGenderBadge').textContent = (actor.gender || 'male') === 'female' ? 'LEADING ACTRESS' : 'LEADING ACTOR';
  }
  if ($('actorRoleTelemetry')) {
    const gText = (actor.gender || 'male') === 'female' ? 'Female Actor' : 'Male Actor';
    $('actorRoleTelemetry').textContent = `${formattedActorCat} • ${gText}`;
  }
  if ($('accoladeTitle1')) {
    $('accoladeTitle1').textContent = `${formattedActorCat} Spotlight Star`;
  }

  const portraitWrap = $('actorPortraitWrap');
  const portraitImg = $('actorPortraitImg');
  if (actor.photo_url && portraitImg) {
    portraitImg.src = actor.photo_url;
    portraitImg.alt = actor.name;
  } else if (portraitWrap) {
    portraitWrap.innerHTML = `<span class="font-display-xl text-3xl font-extrabold text-primary">${(actor.name || 'A').slice(0, 1).toUpperCase()}</span>`;
  }

  const defaultBio = `Widely recognized for captivating performances in ${formattedActorCat} cinema, ${actor.name} brings depth and screen presence to the NOVA PLAY Ultra HD catalog. Stream or download their complete master filmography below.`;
  const bioContent = (actor.biography || '').trim() || defaultBio;
  if (bioText) bioText.textContent = bioContent;
  if (bioToggle) {
    bioToggle.hidden = bioContent.length <= 160;
  }

  // Follow button state & click handler
  const favoriteBtn = $('favoriteBtn');
  updateFollowBtnUI(getFollowedActors().includes(String(actor.id)));
  if (favoriteBtn) {
    favoriteBtn.onclick = () => {
      const nowFollowed = toggleFollowActor(actor.id);
      updateFollowBtnUI(nowFollowed);
    };
  }

  // Load linked movies
  const rel = await supabase.from('nova_actor_movies').select('video_id').eq('actor_id', actor.id);
  const ids = (rel.data || []).map((x) => x.video_id).filter(Boolean);

  if (ids.length) {
    const r = await supabase
      .from('videos')
      .select('id,title,category,description,thumbnail_url,created_at,views_count,visibility,badge,custom_badge,stream_url,terabox_url,drive_file_id')
      .in('id', ids)
      .eq('visibility', 'visible')
      .order('created_at', { ascending: false });

    if (!r.error && r.data) {
      allMovies = r.data.filter((v) => !is18PlusCat(v.category) || unlocked());
    }
  }

  // Update Hero Backdrop from first movie thumbnail or actor photo
  const heroBackdrop = $('actorHeroBackdrop');
  if (heroBackdrop) {
    const bgUrl = allMovies[0]?.thumbnail_url || actor.photo_url;
    if (bgUrl) {
      heroBackdrop.style.backgroundImage = `url('${bgUrl.replace(/'/g, "\\'")}')`;
    }
  }

  // Update Telemetry & Career Stats
  const totalCount = allMovies.length;
  if ($('actorFeatureCountChip')) {
    $('actorFeatureCountChip').textContent = `${totalCount} ${totalCount === 1 ? 'Feature Film' : 'Feature Films'}`;
  }
  if ($('metricTotalFilms')) $('metricTotalFilms').textContent = String(totalCount);
  if ($('metricOfflineReady')) $('metricOfflineReady').textContent = `${totalCount} / ${totalCount}`;

  const totalMinutes = totalCount * 132;
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if ($('metricStreamingHours')) {
    $('metricStreamingHours').textContent = totalCount > 0 ? `${hrs}h ${String(mins).padStart(2, '0')}m` : '0h 00m';
  }

  if (totalCount > 0 && $('metricAvgScore')) {
    const avg = allMovies.reduce((sum, v, i) => sum + parseFloat(getMovieRating(v, i)), 0) / totalCount;
    $('metricAvgScore').textContent = avg.toFixed(1);
  }

  if ($('actorMoviesHeading')) {
    $('actorMoviesHeading').textContent = `Filmography & Releases`;
  }

  renderFilterTabs();
  renderMovies();
  renderCollaborators(actor.id, actor.category);
}

main();
