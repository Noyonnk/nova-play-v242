import { supabase, fetchAllRows } from './supabase.js?v=v257';

const $ = (id) => document.getElementById(id);

const grid = $('actorsGrid');
const countEl = $('actorCount');
const pageInfoEl = $('actorPageInfo');
const categoryBox = $('actorCategories');
const searchInput = $('actorSearchInput');
const navSearchInput = $('navActorSearch');
const sortSelect = $('actorSortSelect');
const paginationWrap = $('actorPaginationWrap');
const paginationNav = $('actorPagination');
const statTotalMovies = $('statTotalMovies');
const statTotalActors = $('statTotalActors');
const menuBtn = $('menuBtn');
const mainNav = $('mainNav');

let actors = [];
let movieCounts = {};
let gender = 'all';
let category = 'all';
let searchQuery = '';
let sortBy = 'az';
let currentPage = 1;
const PAGE_SIZE = 18;

const categories = [
  'Hollywood',
  'Marvel & DC Stars',
  'Oscar Winners',
  'Bollywood',
  'Telugu',
  'Tamil',
  'Malayalam',
  'Kannada',
  'Bangladeshi',
  'Kolkata Bangla',
  'Korean',
  'Turkish',
  'Pakistani',
  'Chinese & Japanese',
  'Spanish',
  '18+'
];

const unlocked = () => sessionStorage.getItem('nova_18plus_unlocked') === 'yes';

const PROTECTED_COMMA_CAT = 'DC, Marvel or Superhero';
const PROTECTED_PLACEHOLDER = '__DC_MARVEL_SUPERHERO__';

function parseActorCategories(rawCat) {
  return String(rawCat || '')
    .replace(/DC,\s*Marvel or Superhero(?:\s*\.\.\.)?/gi, PROTECTED_PLACEHOLDER)
    .split(',')
    .map((s) => s.trim().replace(new RegExp(PROTECTED_PLACEHOLDER, 'g'), PROTECTED_COMMA_CAT))
    .filter(Boolean);
}

function formatActorCategories(rawCat, fallback = 'Cinema') {
  const list = parseActorCategories(rawCat);
  return list.length ? list.join(' • ') : fallback;
}

function actorHasCategory(rawCat, targetCat) {
  if (!targetCat || targetCat === 'all') return true;
  const target = String(targetCat).trim().toLowerCase();
  const list = parseActorCategories(rawCat).map((c) => c.toLowerCase());
  if (list.includes(target)) return true;
  if (target === 'hollywood' && list.some((c) => c.includes('hollywood') || c === 'english')) return true;
  if (target === 'marvel & dc stars' && list.some((c) => c.includes('marvel') || c.includes('superhero') || c === 'dc')) return true;
  if (target === 'oscar winners' && list.some((c) => c.includes('oscar'))) return true;
  if (target === 'bollywood' && list.some((c) => c.includes('bollywood') || c === 'hindi')) return true;
  if (target === 'bangladeshi' && list.some((c) => c.includes('bangladesh') || c.includes('dhallywood'))) return true;
  if (target === 'kolkata bangla' && list.some((c) => c.includes('kolkata') || c.includes('indian bangla') || c === 'bengali')) return true;
  if (target === 'chinese & japanese' && list.some((c) => c.includes('chinese') || c.includes('japanese'))) return true;
  if (target === 'pakistani' && list.some((c) => c.includes('pakistan'))) return true;
  return false;
}

function isActor18Plus(rawCat) {
  return actorHasCategory(rawCat, '18+');
}

if (menuBtn && mainNav) {
  menuBtn.addEventListener('click', () => {
    mainNav.hidden = !mainNav.hidden;
  });
}

function renderCategories() {
  if (!categoryBox) return;
  categoryBox.innerHTML = '';
  ['all', ...categories].forEach((c) => {
    const isActive = category === c;
    const isRestricted = c === '18+';
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.category = c;

    if (isActive) {
      b.className = 'px-2.5 py-0.5 rounded-full bg-primary-container/15 border border-primary-container text-primary font-label-md text-[10px] font-bold whitespace-nowrap transition-all';
      b.textContent = c === 'all' ? 'All Talent' : c;
    } else if (isRestricted && !unlocked()) {
      b.className = 'px-2.5 py-0.5 rounded-full bg-surface-container hover:bg-surface-container-high border border-tertiary-container/30 text-tertiary font-label-md text-[10px] whitespace-nowrap transition-all flex items-center gap-1';
      b.innerHTML = `<span class="material-symbols-outlined text-[10px]">lock</span><span>18+</span>`;
    } else {
      b.className = 'px-2.5 py-0.5 rounded-full bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-on-surface-variant hover:text-on-surface font-label-md text-[10px] whitespace-nowrap transition-all';
      b.textContent = c === 'all' ? 'All Talent' : c;
    }

    b.addEventListener('click', () => {
      if (c === '18+' && !unlocked()) {
        openPin();
        return;
      }
      category = c;
      currentPage = 1;
      renderCategories();
      render();
    });
    categoryBox.append(b);
  });
}

function updateGenderTabs() {
  document.querySelectorAll('.actor-tab').forEach((b) => {
    const isActive = b.dataset.gender === gender;
    if (isActive) {
      b.className = 'actor-tab px-2.5 py-1 rounded-md bg-primary-container text-on-primary-container font-label-md text-[10px] font-bold whitespace-nowrap shadow-sm transition-all';
    } else {
      b.className = 'actor-tab px-2.5 py-1 rounded-md text-on-surface-variant hover:text-on-surface font-label-md text-[10px] whitespace-nowrap transition-colors';
    }
  });
}

function getFilteredActors() {
  const q = searchQuery.trim().toLowerCase();
  const isUnlocked = unlocked();
  if (q && q.includes('18+') && !isUnlocked) return [];
  const filtered = actors.filter((a) => {
    const gMatch = gender === 'all' || (a.gender || 'male') === gender;
    const cMatch = category === 'all' || actorHasCategory(a.category, category);
    const lockMatch = !isActor18Plus(a.category) || isUnlocked;
    const qMatch = !q ||
      (a.name && a.name.toLowerCase().includes(q)) ||
      (a.category && a.category.toLowerCase().includes(q)) ||
      (a.biography && a.biography.toLowerCase().includes(q));
    return gMatch && cMatch && lockMatch && qMatch;
  });

  filtered.sort((a, b) => {
    const countA = movieCounts[a.id] || 0;
    const countB = movieCounts[b.id] || 0;
    if (sortBy === 'movies' || sortBy === 'popular') {
      if (countB !== countA) return countB - countA;
    }
    return (a.name || '').localeCompare(b.name || '');
  });

  return filtered;
}

function renderPagination(totalPages) {
  if (!paginationWrap || !paginationNav) return;
  if (totalPages <= 1) {
    paginationWrap.hidden = true;
    paginationNav.innerHTML = '';
    return;
  }
  paginationWrap.hidden = false;
  paginationNav.innerHTML = '';

  const goPage = (p) => {
    currentPage = Math.max(1, Math.min(totalPages, p));
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.disabled = currentPage <= 1;
  prevBtn.className = 'h-9 px-2.5 sm:px-3 rounded-lg flex items-center justify-center gap-1 text-xs font-bold text-on-surface-variant hover:text-white hover:bg-white/10 transition-colors disabled:opacity-35 shrink-0';
  prevBtn.innerHTML = '<span class="material-symbols-outlined text-[18px]">chevron_left</span><span class="hidden sm:inline">Prev</span>';
  prevBtn.addEventListener('click', () => goPage(currentPage - 1));
  paginationNav.append(prevBtn);

  // Build compact windowed page list: [1, '...', cur-1, cur, cur+1, '...', totalPages]
  const pageTokens = [];
  if (totalPages <= 5) {
    for (let p = 1; p <= totalPages; p++) pageTokens.push(p);
  } else {
    pageTokens.push(1);
    const start = Math.max(2, currentPage - 1);
    const end = Math.min(totalPages - 1, currentPage + 1);
    if (start > 2) pageTokens.push('...');
    for (let p = start; p <= end; p++) pageTokens.push(p);
    if (end < totalPages - 1) pageTokens.push('...');
    pageTokens.push(totalPages);
  }

  pageTokens.forEach((tok) => {
    if (tok === '...') {
      const dots = document.createElement('span');
      dots.className = 'px-1.5 text-xs text-outline select-none';
      dots.textContent = '…';
      paginationNav.append(dots);
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    if (tok === currentPage) {
      btn.className = 'h-9 min-w-[36px] px-2.5 rounded-lg bg-primary-container text-white font-label-md text-xs font-extrabold shadow-md shadow-primary-container/25 shrink-0';
    } else {
      btn.className = 'h-9 min-w-[36px] px-2.5 rounded-lg text-on-surface-variant hover:text-white hover:bg-white/10 font-label-md text-xs font-semibold transition-colors shrink-0';
    }
    btn.textContent = String(tok);
    btn.addEventListener('click', () => goPage(tok));
    paginationNav.append(btn);
  });

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.disabled = currentPage >= totalPages;
  nextBtn.className = 'h-9 px-2.5 sm:px-3 rounded-lg flex items-center justify-center gap-1 text-xs font-bold text-on-surface-variant hover:text-white hover:bg-white/10 transition-colors disabled:opacity-35 shrink-0';
  nextBtn.innerHTML = '<span class="hidden sm:inline">Next</span><span class="material-symbols-outlined text-[18px]">chevron_right</span>';
  nextBtn.addEventListener('click', () => goPage(currentPage + 1));
  paginationNav.append(nextBtn);
}

function render() {
  const rows = getFilteredActors();
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const startIdx = (currentPage - 1) * PAGE_SIZE;
  const pageRows = rows.slice(startIdx, startIdx + PAGE_SIZE);

  if (countEl) {
    countEl.textContent = `SHOWING ${rows.length} TALENT ${rows.length === 1 ? 'PROFILE' : 'PROFILES'}`;
  }
  if (pageInfoEl) {
    pageInfoEl.textContent = `PAGE ${currentPage} OF ${totalPages}`;
  }

  grid.innerHTML = '';

  if (!pageRows.length) {
    grid.innerHTML = `
      <div class="col-span-full py-16 text-center bg-surface-container-low/60 border border-outline-variant/20 rounded-xl">
        <span class="material-symbols-outlined text-primary-container text-[36px] mb-2">person_search</span>
        <p class="text-on-surface font-title-sm text-sm font-bold">No actor profiles found</p>
        <p class="text-outline font-body-sm text-xs mt-1">Try adjusting your search query or category filter.</p>
      </div>`;
    renderPagination(0);
    return;
  }

  pageRows.forEach((a) => {
    const mCount = movieCounts[a.id] || 0;
    const catLabel = formatActorCategories(a.category, 'Cinema');
    const genderLabel = (a.gender || 'male') === 'female' ? 'Female Actor' : 'Male Actor';
    const bioSnippet = a.biography
      ? `"${a.biography.trim()}"`
      : `"Featured ${catLabel} talent in the NOVA PLAY Ultra HD catalog."`;

    const article = document.createElement('article');
    article.className = 'group relative bg-surface-container-low rounded-lg overflow-hidden border border-outline-variant/25 transition-all duration-300 hover:-translate-y-1 hover-card-glow flex flex-col cursor-pointer';
    const slugifyActor = (n) => String(n || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'actor';
    article.addEventListener('click', () => {
      window.location.href = `/actor/${slugifyActor(a.name)}`;
    });

    const portraitWrap = document.createElement('div');
    portraitWrap.className = 'relative aspect-[3/4] w-full overflow-hidden bg-surface-container-lowest';

    if (a.photo_url) {
      const img = document.createElement('img');
      img.src = a.photo_url;
      img.alt = a.name || 'Actor portrait';
      img.loading = 'lazy';
      img.className = 'w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-500';
      portraitWrap.append(img);
    } else {
      const fallback = document.createElement('div');
      fallback.className = 'w-full h-full flex items-center justify-center bg-gradient-to-br from-surface-container-high to-surface-container-lowest text-primary font-display-xl text-4xl font-extrabold';
      fallback.textContent = (a.name || 'A').slice(0, 1).toUpperCase();
      portraitWrap.append(fallback);
    }

    const gradOverlay = document.createElement('div');
    gradOverlay.className = 'absolute inset-0 bg-gradient-to-t from-surface-container-low via-surface-container-low/20 to-transparent';
    portraitWrap.append(gradOverlay);

    const topBadges = document.createElement('div');
    topBadges.className = 'absolute top-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1';

    const primaryCat = parseActorCategories(a.category)[0] || 'Cinema';
    const leftBadge = document.createElement('span');
    if (primaryCat === '18+') {
      leftBadge.className = 'px-1.5 py-0.5 rounded bg-error-container/85 backdrop-blur-md border border-error/40 text-error font-badge-sm text-[8px] uppercase tracking-wider truncate max-w-[58%] whitespace-nowrap';
    } else {
      leftBadge.className = 'px-1.5 py-0.5 rounded bg-surface-container-lowest/85 backdrop-blur-md border border-outline-variant/40 text-primary font-badge-sm text-[8px] uppercase tracking-wider truncate max-w-[58%] whitespace-nowrap';
    }
    leftBadge.textContent = primaryCat;

    const rightBadge = document.createElement('span');
    rightBadge.className = 'px-1.5 py-0.5 rounded bg-primary-container text-on-primary-container font-badge-sm text-[8px] font-bold flex items-center gap-0.5 shrink-0 whitespace-nowrap';
    rightBadge.innerHTML = `<span class="material-symbols-outlined text-[9px]" style="font-variation-settings: 'FILL' 1;">movie</span> ${mCount} ${mCount === 1 ? 'Movie' : 'Movies'}`;

    topBadges.append(leftBadge, rightBadge);
    portraitWrap.append(topBadges);

    const quoteOverlay = document.createElement('div');
    quoteOverlay.className = 'absolute inset-x-2 bottom-2 translate-y-2 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-300';
    const quoteP = document.createElement('p');
    quoteP.className = 'text-[9px] font-body-sm text-on-surface line-clamp-2 bg-surface-container-lowest/90 backdrop-blur-md p-1.5 rounded border border-primary-container/30';
    quoteP.textContent = bioSnippet;
    quoteOverlay.append(quoteP);
    portraitWrap.append(quoteOverlay);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'p-2 flex-1 flex flex-col justify-between space-y-1.5';

    const topInfo = document.createElement('div');
    const titleH3 = document.createElement('h3');
    titleH3.className = 'text-xs font-title-sm font-bold text-on-surface group-hover:text-primary transition-colors truncate';
    titleH3.textContent = a.name || 'Unnamed Talent';

    const subP = document.createElement('p');
    subP.className = 'text-[9px] font-body-sm text-outline truncate';
    subP.textContent = `${genderLabel} • ${catLabel}`;

    topInfo.append(titleH3, subP);

    const bottomInfo = document.createElement('div');
    bottomInfo.className = 'space-y-1.5 pt-1 border-t border-outline-variant/20';

    const tagsRow = document.createElement('div');
    tagsRow.className = 'flex flex-wrap gap-1';
    const tag1 = document.createElement('span');
    tag1.className = 'text-[8px] font-label-md px-1.5 py-0.2 bg-surface-container rounded text-on-surface-variant truncate max-w-[110px]';
    tag1.textContent = catLabel;
    const tag2 = document.createElement('span');
    tag2.className = 'text-[8px] font-label-md px-1.5 py-0.2 bg-surface-container rounded text-on-surface-variant';
    tag2.textContent = '4K Vault';
    tagsRow.append(tag1, tag2);

    const actionLink = document.createElement('a');
    actionLink.href = `actor?id=${encodeURIComponent(a.id)}`;
    actionLink.className = 'w-full py-1 px-2 rounded bg-surface-container-high group-hover:bg-primary-container text-on-surface group-hover:text-on-primary-container font-label-md text-[9px] font-bold transition-all flex items-center justify-center gap-1 no-underline';
    actionLink.innerHTML = `<span>Filmography</span><span class="material-symbols-outlined text-[11px]">arrow_forward</span>`;
    actionLink.addEventListener('click', (e) => e.stopPropagation());

    bottomInfo.append(tagsRow, actionLink);
    bodyWrap.append(topInfo, bottomInfo);

    article.append(portraitWrap, bodyWrap);
    grid.append(article);
  });

  renderPagination(totalPages);
}

// Event Listeners
document.querySelectorAll('.actor-tab').forEach((b) => {
  b.addEventListener('click', () => {
    gender = b.dataset.gender || 'all';
    currentPage = 1;
    updateGenderTabs();
    render();
  });
});

let actorTmdbTimer = null;
function triggerLiveActorHydration(q) {
  clearTimeout(actorTmdbTimer);
  if (q && q.trim().length >= 2 && typeof window.__novaHydrateActorSearch === 'function') {
    actorTmdbTimer = setTimeout(async () => {
      try {
        const updated = await window.__novaHydrateActorSearch(q.trim());
        if (Array.isArray(updated) && updated.length) {
          actors = updated;
          render();
        }
      } catch {}
    }, 280);
  }
}

if (searchInput) {
  searchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    if (navSearchInput && navSearchInput.value !== searchQuery) {
      navSearchInput.value = searchQuery;
    }
    currentPage = 1;
    render();
    triggerLiveActorHydration(searchQuery);
  });
}

if (navSearchInput) {
  navSearchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    if (searchInput && searchInput.value !== searchQuery) {
      searchInput.value = searchQuery;
    }
    currentPage = 1;
    render();
    triggerLiveActorHydration(searchQuery);
  });
}

if (sortSelect) {
  sortSelect.addEventListener('change', (e) => {
    sortBy = e.target.value || 'az';
    currentPage = 1;
    render();
  });
}

const yearEl = $('year');
if (yearEl) yearEl.textContent = new Date().getFullYear();

// 18+ PIN Modal Logic
const modal = $('actorPinModal');
const pinInput = $('actorPinInput');

function openPin() {
  if (!modal) return;
  modal.hidden = false;
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  if (pinInput) {
    pinInput.value = '';
    setTimeout(() => pinInput.focus(), 50);
  }
  const msg = $('actorPinMessage');
  if (msg) msg.textContent = '';
}

function closePin() {
  if (!modal) return;
  modal.hidden = true;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

const pinCloseBtn = $('actorPinClose');
if (pinCloseBtn) pinCloseBtn.addEventListener('click', closePin);
if (modal) {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePin();
  });
}

const pinForm = $('actorPinForm');
if (pinForm) {
  pinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = (pinInput?.value || '').trim();
    const msgEl = $('actorPinMessage');
    if (!/^[0-9]{4,8}$/.test(pin)) {
      if (msgEl) msgEl.textContent = 'Enter a 4–8 digit PIN.';
      return;
    }
    const btn = pinForm.querySelector('button[type="submit"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'VERIFYING…';
    }
    const { data, error } = await supabase.rpc('verify_18plus_pin', { p_pin: pin });
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'UNLOCK CATEGORY';
    }
    if (error) {
      if (msgEl) msgEl.textContent = 'PIN verification is not configured. Ask admin to run the 18+ SQL.';
      return;
    }
    if (data === true) {
      sessionStorage.setItem('nova_18plus_unlocked', 'yes');
      category = '18+';
      currentPage = 1;
      renderCategories();
      render();
      closePin();
    } else {
      if (msgEl) msgEl.textContent = 'Incorrect PIN. Try again.';
      if (pinInput) {
        pinInput.value = '';
        pinInput.focus();
      }
    }
  });
}

// Initial Data Load from Supabase (Unlimited batch loading — no 1,000-row cap)
async function initActorsPage() {
  const [actorsRes, linksRes, videosRes] = await Promise.all([
    fetchAllRows(() => supabase.from('nova_actors').select('id,name,photo_url,biography,gender,category').order('name')),
    fetchAllRows(() => supabase.from('nova_actor_movies').select('actor_id,video_id')),
    supabase.from('videos').select('id', { count: 'exact', head: true }).eq('visibility', 'visible')
  ]);

  if (linksRes.data) {
    linksRes.data.forEach((row) => {
      if (row.actor_id) {
        movieCounts[row.actor_id] = (movieCounts[row.actor_id] || 0) + 1;
      }
    });
  }

  if (actorsRes.error) {
    grid.innerHTML = '<div class="col-span-full py-12 text-center text-error font-label-md text-xs">Could not load actors. Run the actor category SQL in Supabase, then refresh.</div>';
    if (countEl) countEl.textContent = '0 TALENT PROFILES';
    return;
  }

  actors = actorsRes.data || [];
  if (statTotalActors && actors.length > 0) {
    statTotalActors.textContent = `${actors.length}+`;
  }
  if (statTotalMovies && typeof videosRes.count === 'number' && videosRes.count > 0) {
    statTotalMovies.textContent = `${videosRes.count}+`;
  }

  renderCategories();
  updateGenderTabs();
  render();
}

initActorsPage();
