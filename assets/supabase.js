// NOVA PLAY AUTO-STREAM — 100% Zero-Database Virtual Supabase Adapter (Powered Live by TMDB API)
// Keeps 100% of NOVA PLAY v158 UI (Top 10, Billboard, Netflix Rows, Actors, Mobile Capsule Bar) untouched
// while making ZERO network requests to Supabase!

import {
  tmdbFetch,
  tmdbToNovaVideoRow,
  tmdbPersonToActorRow,
  decodeVirtualId,
  novaSlugify,
  lookupActorIdBySlug,
  IMG
} from './tmdb.js?v=v264';

export function clearNovaCache() {}

function getSharedStore() {
  if (window.__novaVirtualDb) return window.__novaVirtualDb;
  window.__novaVirtualDb = {
    initialized: false,
    initPromise: null,
    videosMap: new Map(),      // virtualId -> videoRow
    seasonsMap: new Map(),     // virtualId -> seasonRows[]
    actorsMap: new Map(),      // actorId -> actorRow
    actorMovies: [],           // { actor_id, video_id }
    comingSoon: []             // { id, title, poster_url, release_date, description }
  };
  return window.__novaVirtualDb;
}

function upsertVideo(store, row) {
  if (!row || !row.id) return;
  const key = Number(row.id);
  const existing = store.videosMap.get(key);
  if (existing) {
    // Merge category tokens & keep featured flag if true
    const mergedCats = [...new Set([
      ...existing.category.split(',').map(s => s.trim()),
      ...row.category.split(',').map(s => s.trim())
    ].filter(Boolean))].join(', ');
    store.videosMap.set(key, {
      ...existing,
      ...row,
      category: mergedCats,
      is_featured: existing.is_featured || row.is_featured,
      is_verified_playable: Boolean(existing.is_verified_playable || row.is_verified_playable),
      has_hindi: Boolean(existing.has_hindi || row.has_hindi),
      has_english: Boolean(existing.has_english || row.has_english),
      verified_at: row.verified_at || existing.verified_at || '',
      is_temporarily_down: typeof row.is_temporarily_down === 'boolean'
        ? row.is_temporarily_down
        : Boolean(existing.is_temporarily_down)
    });
  } else {
    store.videosMap.set(key, row);
    if (row.media_type === 'tv') {
      store.seasonsMap.set(key, [{
        id: key * 10 + 1,
        video_id: key,
        season_number: 1,
        title: 'Season 1',
        created_at: row.created_at,
        nova_series_episodes: [{ id: key * 100 + 1, episode_number: 1, stream_url: row.stream_url }]
      }]);
    }
  }
}

function upsertActor(store, actorRow, knownForRaw = [], injectKnownVideos = true) {
  if (!actorRow || !actorRow.id) return;
  const aid = Number(actorRow.id);
  const prev = store.actorsMap.get(aid);
  store.actorsMap.set(aid, {
    ...prev,
    ...actorRow,
    biography: actorRow.biography || prev?.biography || ''
  });
  if (!injectKnownVideos) return;
  for (const k of knownForRaw) {
    const vRow = tmdbToNovaVideoRow(k, k.media_type);
    if (vRow) {
      if (!store.videosMap.has(Number(vRow.id))) {
        upsertVideo(store, { ...vRow, is_verified_playable: false });
      }
      if (!store.actorMovies.some(x => x.actor_id === aid && x.video_id === vRow.id)) {
        store.actorMovies.push({ actor_id: aid, video_id: vRow.id });
      }
    }
  }
}

function ingestVerifiedCatalogItems(store, items = []) {
  let changed = 0;
  for (const item of (items || [])) {
    if (!item || !item.id) continue;
    const mType = item.media_type === 'tv' ? 'tv' : 'movie';
    const extraTags = Array.isArray(item.extra_tags) ? [...item.extra_tags] : [];
    if (item.has_hindi) extraTags.push('Hindi Dubbed', 'Dual Audio');
    const row = tmdbToNovaVideoRow(item, mType, extraTags, Boolean(item.is_featured));
    if (!row) continue;
    row.is_verified_playable = true;
    row.has_hindi = Boolean(item.has_hindi);
    row.has_english = Boolean(item.has_english);
    row.verified_at = item.verified_at || item.updated_at || '';
    row.verified_providers = Array.isArray(item.verified_providers) ? item.verified_providers : [];
    row.is_temporarily_down = Boolean(item.is_temporarily_down);
    row.is_coming_soon = false;
    const before = store.videosMap.size;
    const prev = store.videosMap.get(Number(row.id));
    const prevDown = Boolean(prev?.is_temporarily_down);
    const prevVerifiedAt = String(prev?.verified_at || '');
    upsertVideo(store, row);
    if (store.videosMap.size > before || (prev && (!prev.is_verified_playable || prevDown !== row.is_temporarily_down || prevVerifiedAt !== row.verified_at))) {
      changed++;
    }
  }
  return changed;
}

const CATALOG_SNAP_KEY = 'nova_verified_catalog_snap_v1';
const CATALOG_SNAP_MAX_AGE_MS = 30 * 60 * 1000;

function readCatalogSnapshot() {
  try {
    const raw = localStorage.getItem(CATALOG_SNAP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) return null;
    if (Date.now() - Number(parsed.ts || 0) > CATALOG_SNAP_MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCatalogSnapshot(items, stats) {
  try {
    if (!Array.isArray(items) || !items.length) return;
    localStorage.setItem(CATALOG_SNAP_KEY, JSON.stringify({
      ts: Date.now(),
      items,
      stats: stats || null
    }));
  } catch {}
}

let comingSoonPromise = null;
function ensureComingSoonLoaded(store) {
  if (store.comingSoonLoaded) return Promise.resolve(store.comingSoon);
  if (comingSoonPromise) return comingSoonPromise;
  comingSoonPromise = (async () => {
    try {
      if (store.videosMap.size === 0) {
        store.comingSoon = [];
        store.comingSoonLoaded = true;
        return store.comingSoon;
      }
      const pad2 = n => String(n).padStart(2, '0');
      const toLocalIsoDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      const minUpcomingDate = toLocalIsoDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
      const maxUpcomingDate = toLocalIsoDate(new Date(Date.now() + 240 * 24 * 60 * 60 * 1000));
      const upcomingMovies = await tmdbFetch('/discover/movie', {
        include_adult: 'false',
        sort_by: 'popularity.desc',
        'primary_release_date.gte': minUpcomingDate,
        'primary_release_date.lte': maxUpcomingDate,
        page: 1
      }).catch(() => ({ results: [] }));

      const nowCutoffMs = Date.now() + 60 * 60 * 1000;
      const verifiedTmdbMovieIds = new Set(
        Array.from(store.videosMap.values())
          .filter(v => v && v.media_type === 'movie' && v.is_verified_playable !== false)
          .map(v => Number(v.tmdb_id || 0))
          .filter(Boolean)
      );
      store.comingSoon = (upcomingMovies.results || [])
        .filter(r => {
          if (!r || !r.poster_path || !r.release_date) return false;
          if (verifiedTmdbMovieIds.has(Number(r.id))) return false;
          const ts = Date.parse(`${r.release_date}T00:00:00`);
          return Number.isFinite(ts) && ts > nowCutoffMs;
        })
        .slice(0, 14)
        .map(r => ({
          id: r.id,
          title: r.title || 'Upcoming Release',
          poster_url: IMG.poster(r.poster_path, 'w500'),
          release_date: r.release_date,
          description: r.overview || ''
        }));
      store.comingSoonLoaded = true;
    } catch {
      store.comingSoon = [];
    } finally {
      comingSoonPromise = null;
    }
    return store.comingSoon;
  })();
  return comingSoonPromise;
}

let popularActorsPromise = null;
function ensurePopularActorsLoaded(store) {
  if (store.popularActorsLoaded) return Promise.resolve();
  if (popularActorsPromise) return popularActorsPromise;
  popularActorsPromise = (async () => {
    try {
      if (store.videosMap.size === 0) {
        store.popularActorsLoaded = true;
        return;
      }
      const emptyRes = { results: [] };
      const [peopleP1, peopleP2] = await Promise.all([
        tmdbFetch('/person/popular', { page: 1 }).catch(() => emptyRes),
        tmdbFetch('/person/popular', { page: 2 }).catch(() => emptyRes)
      ]);
      [...(peopleP1.results || []), ...(peopleP2.results || [])].forEach(p => {
        const aRow = tmdbPersonToActorRow(p);
        if (aRow) upsertActor(store, aRow, p.known_for || [], false);
      });
      store.popularActorsLoaded = true;
    } catch {} finally {
      popularActorsPromise = null;
    }
  })();
  return popularActorsPromise;
}

const catalogRefreshCallbacks = new Set();

async function refreshVerifiedCatalogFromServer(store) {
  try {
    const r = await fetch('/api/verified-catalog', { cache: 'no-cache' });
    if (!r.ok) return 0;
    const data = await r.json();
    if (!data?.ok || !Array.isArray(data.items)) return 0;
    writeCatalogSnapshot(data.items, data.stats);
    store.liveStats = data.stats || store.liveStats;
    const prevCount = store.videosMap.size;
    // Also remove any items deleted from Turso so snapshot never keeps stale deleted rows
    const freshVids = new Set();
    for (const item of data.items) {
      if (!item || !item.id) continue;
      const mt = item.media_type === 'tv' ? 'tv' : 'movie';
      freshVids.add(mt === 'tv' ? 200000000 + Number(item.id) : 100000000 + Number(item.id));
    }
    let removed = 0;
    for (const [k, val] of Array.from(store.videosMap.entries())) {
      if (val && val.is_verified_playable && !freshVids.has(k)) {
        store.videosMap.delete(k);
        removed++;
      }
    }
    const changed = ingestVerifiedCatalogItems(store, data.items) + removed;
    if ((changed > 0 || store.videosMap.size !== prevCount) && catalogRefreshCallbacks.size > 0) {
      const allVids = Array.from(store.videosMap.values());
      const allSeasons = Array.from(store.seasonsMap.values()).flat();
      for (const cb of catalogRefreshCallbacks) {
        try { cb(allVids, allSeasons); } catch {}
      }
    }
    return changed;
  } catch {
    return 0;
  }
}

async function ensureCatalogInitialized() {
  const store = getSharedStore();
  if (store.initialized) return store;
  if (store.initPromise) return store.initPromise;

  store.initPromise = (async () => {
    // Instant First Paint: if we have a recent localStorage snapshot, hydrate in <5ms and refresh silently in background!
    const snap = readCatalogSnapshot();
    if (snap && Array.isArray(snap.items) && snap.items.length > 0) {
      ingestVerifiedCatalogItems(store, snap.items);
      store.liveStats = snap.stats || null;
      store.initialized = true;
      store.hydratedFromSnapshot = true;
      // Silent background refresh right away so any new uploads appear within ~200ms without blocking initial render
      refreshVerifiedCatalogFromServer(store).catch(() => {});
      // Warm actors lazily in the background (non-blocking)
      setTimeout(() => { ensurePopularActorsLoaded(store).catch(() => {}); }, 1200);
      return store;
    }

    const verifiedRes = await fetch('/api/verified-catalog', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
    if (verifiedRes && Array.isArray(verifiedRes.items)) {
      if (verifiedRes.items.length > 0) {
        ingestVerifiedCatalogItems(store, verifiedRes.items);
        writeCatalogSnapshot(verifiedRes.items, verifiedRes.stats);
      }
      store.liveStats = verifiedRes.stats || null;
    } else {
      // Emergency fallback if /api/verified-catalog isn't present (e.g. legacy Windows server.ps1)
      const [popM, popT] = await Promise.all([
        tmdbFetch('/movie/popular', { page: 1 }).catch(() => ({ results: [] })),
        tmdbFetch('/trending/tv/week', { page: 1 }).catch(() => ({ results: [] }))
      ]);
      for (const r of (popM.results || [])) {
        const row = tmdbToNovaVideoRow(r, 'movie');
        if (row && !row.is_coming_soon) upsertVideo(store, { ...row, is_verified_playable: true });
      }
      for (const r of (popT.results || [])) {
        const row = tmdbToNovaVideoRow(r, 'tv');
        if (row && !row.is_coming_soon) upsertVideo(store, { ...row, is_verified_playable: true });
      }
    }

    store.initialized = true;
    // Lazy-warm popular actors in background after primary catalog paints (never blocks homepage render!)
    setTimeout(() => { ensurePopularActorsLoaded(store).catch(() => {}); }, 1200);
    return store;
  })();

  return store.initPromise;
}

window.__novaGetLiveStats = function() {
  return getSharedStore().liveStats || null;
};

// Quietly sync newly auto-uploaded verified titles & live server health from the database if the page stays open
let livePollerStarted = false;
window.__novaExpandCatalogInBackground = async function(onBatch) {
  if (typeof onBatch === 'function') catalogRefreshCallbacks.add(onBatch);
  if (livePollerStarted) return;
  livePollerStarted = true;
  const store = await ensureCatalogInitialized();

  const pollOnce = async () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    await refreshVerifiedCatalogFromServer(store);
  };

  setInterval(pollOnce, 3 * 60 * 1000);
};

// Live Global TMDB Search Hydrator — pulls matching movies/series/anime from TMDB into NOVA PLAY's live catalog
window.__novaHydrateTmdbSearch = async function(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return { newVideos: [] };
  const store = await ensureCatalogInitialized();
  const [res1, res2] = await Promise.all([
    tmdbFetch('/search/multi', { query: q, page: 1, include_adult: 'false' }).catch(() => ({ results: [] })),
    tmdbFetch('/search/multi', { query: q, page: 2, include_adult: 'false' }).catch(() => ({ results: [] }))
  ]);

  const newVideos = [];
  for (const r of [...(res1.results || []), ...(res2.results || [])]) {
    if (r.media_type === 'movie' || r.media_type === 'tv') {
      const vRow = tmdbToNovaVideoRow(r, r.media_type);
      if (vRow) {
        upsertVideo(store, { ...vRow, is_verified_playable: false });
        newVideos.push(vRow);
      }
    }
  }
  return {
    allVideos: Array.from(store.videosMap.values()),
    newVideos
  };
};

window.__novaHydrateActorSearch = async function(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const store = await ensureCatalogInitialized();
  const res = await tmdbFetch('/search/person', { query: q, page: 1, include_adult: 'false' }).catch(() => ({ results: [] }));
  for (const p of (res.results || [])) {
    const aRow = tmdbPersonToActorRow(p);
    if (aRow) upsertActor(store, aRow, p.known_for || []);
  }
  return Array.from(store.actorsMap.values());
};

async function ensureActorHydrated(store, actorId) {
  const aid = Number(actorId);
  if (!aid) return null;
  const existing = store.actorsMap.get(aid);
  if (existing && existing._fullCreditsLoaded) return existing;

  try {
    const p = await tmdbFetch(`/person/${aid}`, { append_to_response: 'combined_credits' });
    const baseRow = tmdbPersonToActorRow(p) || {
      id: aid,
      name: p.name || 'Actor',
      photo_url: IMG.profile(p.profile_path, 'w500'),
      biography: p.biography || '',
      gender: p.gender === 1 ? 'female' : 'male',
      category: 'Hollywood'
    };
    baseRow.biography = p.biography || baseRow.biography || '';
    baseRow._fullCreditsLoaded = true;

    const credits = [
      ...(p.combined_credits?.cast || []),
      ...(p.combined_credits?.crew || []).filter(c => c.job === 'Director')
    ].sort((a, b) => Number(b.popularity || 0) - Number(a.popularity || 0)).slice(0, 48);

    upsertActor(store, baseRow, credits);
    return store.actorsMap.get(aid);
  } catch {
    return existing || null;
  }
}

async function ensureVideoHydrated(store, virtualId) {
  const vid = Number(virtualId);
  if (!vid) return null;
  const existing = store.videosMap.get(vid);
  if (existing) return existing;

  const { mediaType, tmdbId } = decodeVirtualId(vid);
  try {
    const raw = await tmdbFetch(`/${mediaType}/${tmdbId}`);
    const row = tmdbToNovaVideoRow(raw, mediaType);
    if (row) upsertVideo(store, row);
    return store.videosMap.get(vid) || null;
  } catch {
    return null;
  }
}

class VirtualQueryBuilder {
  constructor(table) {
    this.table = table;
    this.filters = [];
    this.orders = [];
    this.rangeFrom = null;
    this.rangeTo = null;
    this.limitNum = null;
    this.isMaybeSingle = false;
    this.isHeadCount = false;
  }

  select(_cols = '*', opts = {}) {
    if (opts && opts.head) this.isHeadCount = true;
    return this;
  }
  eq(col, val) { this.filters.push({ op: 'eq', col, val }); return this; }
  neq(col, val) { this.filters.push({ op: 'neq', col, val }); return this; }
  in(col, vals) { this.filters.push({ op: 'in', col, vals: Array.isArray(vals) ? vals.map(String) : [] }); return this; }
  order(col, opts = {}) { this.orders.push({ col, asc: opts.ascending !== false }); return this; }
  range(from, to) { this.rangeFrom = from; this.rangeTo = to; return this; }
  limit(n) { this.limitNum = n; return this; }
  maybeSingle() { this.isMaybeSingle = true; return this; }
  single() { this.isMaybeSingle = true; return this; }

  then(resolve, reject) {
    return this._execute().then(resolve, reject);
  }

  async _execute() {
    if (this.table === 'nova_site_settings') {
      return { data: [], error: null };
    }
    if (this.table === 'nova_series_download_groups' || this.table === 'nova_series_download_group_files') {
      return { data: [], error: null };
    }

    const store = await ensureCatalogInitialized();

    // Dynamic hydration for direct /actor/:slug, /actors directory, or ?id= actor profile visits
    if (this.table === 'nova_actors') {
      const eqId = this.filters.find(f => f.op === 'eq' && f.col === 'id');
      if (eqId) {
        await ensureActorHydrated(store, eqId.val);
      } else {
        const curPath = location.pathname || '';
        const m = curPath.match(/^\/actor\/([^/]+)\/?$/i);
        if (m) {
          const slug = decodeURIComponent(m[1]).toLowerCase();
          const knownId = lookupActorIdBySlug(slug);
          if (knownId) {
            await ensureActorHydrated(store, knownId);
          } else {
            const qName = slug.replace(/-/g, ' ');
            const pSearch = await tmdbFetch('/search/person', { query: qName, page: 1 }).catch(() => ({ results: [] }));
            if (pSearch.results?.[0]) {
              await ensureActorHydrated(store, pSearch.results[0].id);
            }
          }
        } else if (/^\/actors(?:\.html)?\/?$/i.test(curPath)) {
          await ensurePopularActorsLoaded(store);
        }
      }
    }

    if (this.table === 'nova_coming_soon') {
      await ensureComingSoonLoaded(store);
    }

    if (this.table === 'nova_actor_movies') {
      const eqActor = this.filters.find(f => f.op === 'eq' && f.col === 'actor_id');
      if (eqActor) await ensureActorHydrated(store, eqActor.val);
    }

    if (this.table === 'videos') {
      const eqId = this.filters.find(f => f.op === 'eq' && f.col === 'id');
      if (eqId) await ensureVideoHydrated(store, eqId.val);
    }

    let rows = [];
    if (this.table === 'videos') rows = Array.from(store.videosMap.values());
    else if (this.table === 'nova_series_seasons') rows = Array.from(store.seasonsMap.values()).flat();
    else if (this.table === 'nova_actors') rows = Array.from(store.actorsMap.values());
    else if (this.table === 'nova_actor_movies') rows = store.actorMovies.slice();
    else if (this.table === 'nova_coming_soon') rows = store.comingSoon.slice();

    for (const f of this.filters) {
      if (f.op === 'eq') rows = rows.filter(r => String(r[f.col]) === String(f.val));
      else if (f.op === 'neq') rows = rows.filter(r => String(r[f.col]) !== String(f.val));
      else if (f.op === 'in') rows = rows.filter(r => f.vals.includes(String(r[f.col])));
    }

    for (const o of this.orders) {
      rows.sort((a, b) => {
        const va = a[o.col] ?? '';
        const vb = b[o.col] ?? '';
        if (typeof va === 'number' && typeof vb === 'number') return o.asc ? va - vb : vb - va;
        return o.asc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
      });
    }

    const totalCount = rows.length;

    if (this.rangeFrom !== null && this.rangeTo !== null) {
      rows = rows.slice(this.rangeFrom, this.rangeTo + 1);
    }
    if (this.limitNum !== null) {
      rows = rows.slice(0, this.limitNum);
    }

    if (this.isHeadCount) {
      return { data: null, count: totalCount, error: null };
    }
    if (this.isMaybeSingle) {
      return { data: rows[0] || null, error: null };
    }
    return { data: rows, count: totalCount, error: null };
  }
}

export const supabase = {
  from(table) {
    return new VirtualQueryBuilder(table);
  },
  async rpc(fnName) {
    if (fnName === 'verify_18plus_pin') return { data: true, error: null };
    return { data: null, error: null };
  },
  auth: {
    async getSession() {
      return { data: { session: null }, error: null };
    },
    onAuthStateChange() {
      return { data: { subscription: { unsubscribe() {} } } };
    }
  }
};

export async function fetchAllRows(buildQuery, pageSize = 1000, maxPages = 10) {
  const all = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await buildQuery().range(from, to);
    if (error) return { data: all.length ? all : null, error };
    const rows = Array.isArray(data) ? data : [];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return { data: all, error: null };
}
