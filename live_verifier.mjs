// NOVA PLAY Live-Check Auto-Upload Verification Engine
// Verifies actual playable HLS/MP4 stream manifests before admitting ANY movie/series/anime to the catalog.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { resolveHindiMultiAudioStream, probeHindiHubHealth } from './hindi_hub.mjs';
import {
  resolveVidRockStream,
  resolveCastleStream,
  resolveAniKageStream,
  resolveAnimeSaltStream,
  probeVidRockHealth,
  probeCastleHealth,
  probeAniKageHealth,
  probeAnimeSaltHealth
} from './backup_hub.mjs';

const TMDB_KEYS = [
  '8476a7ab80ad76f0936744df0430e67c',
  '69c3dee7cb70b693e8e4781d98719e34'
];
const TMDB_BASE = 'https://api.themoviedb.org/3';
const PROMOX_SECRET = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ANIME_HDRS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:137.0) Gecko/20100101 Firefox/137.36',
  accept: '*/*',
  origin: 'https://megaplay.buzz',
  referer: 'https://megaplay.buzz/'
};

export async function tmdbServerFetch(endpoint, params = {}, timeoutMs = 8000) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  });
  let lastErr = null;
  for (const key of TMDB_KEYS) {
    try {
      const reqQs = new URLSearchParams(qs);
      reqQs.set('api_key', key);
      const r = await fetch(`${TMDB_BASE}${endpoint}?${reqQs.toString()}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!r.ok) {
        lastErr = new Error(`TMDB HTTP ${r.status}`);
        continue;
      }
      return await r.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('TMDB fetch failed');
}

async function fetchPromox(apiPath, timeoutMs = 6000) {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const sep = apiPath.includes('?') ? '&' : '?';
  const r = await fetch(`https://promox.vidnest.fun${apiPath}${sep}_n=${encodeURIComponent(nonce)}`, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://vidnest.fun/',
      Origin: 'https://vidnest.fun',
      Accept: 'application/json, text/plain, */*'
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) return null;
  const payload = await r.json();
  if (!payload || payload.v !== 2 || !payload.d) return payload;
  const key = crypto.createHash('sha256').update(`${payload.n}|${PROMOX_SECRET}`).digest();
  const raw = Buffer.from(String(payload.d).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8'));
}

async function verifyStreamUrlLive(rawUrl, headers = {}, explicitType = '', timeoutMs = 5500) {
  const u = String(rawUrl || '').trim();
  if (!u || !/^https?:\/\//i.test(u)) return false;

  const isDirectVideo = explicitType === 'mp4' || /\.(mp4|mkv|webm)(\?|$)/i.test(u);
  if (isDirectVideo) {
    try {
      const r = await fetch(u, {
        method: 'GET',
        headers: { 'User-Agent': UA, Range: 'bytes=0-1023', ...(headers || {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!r.ok && r.status !== 206) return false;
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      return ct.includes('video/') || ct.includes('octet-stream') || r.status === 206;
    } catch {
      return false;
    }
  }

  const needsRelay = /(limtx454mso\.com|:94\.249\.|nexabloom\.top|megaplay\.buzz)/i.test(u);
  const relays = /nexabloom\.top|megaplay\.buzz/i.test(u)
    ? ['https://upcloud.animanga.fun', 'https://megacloud.animanga.fun']
    : ['https://megacloud.animanga.fun', 'https://upcloud.animanga.fun'];

  const checkM3u8Response = async (fetchUrl, reqHeaders) => {
    const r = await fetch(fetchUrl, {
      headers: reqHeaders,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) return false;
    const txt = (await r.text()).replace(/^\uFEFF/, '');
    return txt.includes('#EXTM3U') && /#EXT-X-STREAM-INF|#EXTINF|#EXT-X-MAP/i.test(txt);
  };

  if (needsRelay) {
    const hdrQs = headers && Object.keys(headers).length ? `&headers=${encodeURIComponent(JSON.stringify(headers))}` : '';
    for (const relay of relays) {
      try {
        if (await checkM3u8Response(`${relay}/proxy?url=${encodeURIComponent(u)}${hdrQs}`, { 'User-Agent': UA })) {
          return true;
        }
      } catch {}
    }
    return false;
  }

  try {
    return await checkM3u8Response(u, { 'User-Agent': UA, ...(headers || {}) });
  } catch {
    return false;
  }
}

async function resolveQuickAniListId(tmdbId, title, isMovie) {
  try {
    if (tmdbId) {
      const r = await fetch(`https://api.ani.zip/mappings?themoviedb_id=${encodeURIComponent(tmdbId)}`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(3500)
      });
      if (r.ok) {
        const j = await r.json();
        const aid = Number(j?.mappings?.anilist_id || 0);
        if (aid > 0) return [aid];
      }
    }
  } catch {}
  try {
    const cleanQ = String(title || '').trim();
    if (!cleanQ) return [];
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const qNorm = norm(cleanQ);
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
      body: JSON.stringify({
        query: 'query ($s: String) { Page(perPage: 6) { media(search: $s, type: ANIME) { id format title { romaji english } } } }',
        variables: { s: cleanQ }
      }),
      signal: AbortSignal.timeout(4000)
    });
    if (r.ok) {
      const j = await r.json();
      const list = Array.isArray(j?.data?.Page?.media) ? j.data.Page.media : [];
      const wanted = isMovie ? ['MOVIE', 'OVA', 'SPECIAL'] : ['TV', 'TV_SHORT', 'ONA'];
      return list
        .filter(m => {
          if (!wanted.includes(String(m.format || '').toUpperCase())) return false;
          const en = norm(m?.title?.english || '');
          const ro = norm(m?.title?.romaji || '');
          return (en && en === qNorm) || (ro && ro === qNorm);
        })
        .map(m => m.id)
        .slice(0, 2);
    }
  } catch {}
  return [];
}

// Live-verifies whether a TMDB movie/TV/anime title has at least one REAL working stream manifest right now
export async function verifyTitleLivePlayable(raw, forcedType = null, health = null) {
  if (!raw || !raw.id) return { ok: false };
  const mediaType = forcedType || raw.media_type || (raw.first_air_date || raw.name ? 'tv' : 'movie');
  if (mediaType !== 'movie' && mediaType !== 'tv') return { ok: false };
  if (!raw.poster_path) return { ok: false };

  const today = new Date().toISOString().slice(0, 10);
  const dateStr = raw.release_date || raw.first_air_date || '';
  if (dateStr && dateStr > today) return { ok: false, reason: 'unreleased' };

  const suf = mediaType === 'tv' ? `tv/${raw.id}/1/1` : `movie/${raw.id}`;
  const genreIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
  const origLang = String(raw.original_language || 'en').toLowerCase();
  const isAnime = genreIds.includes(16) && ['ja', 'zh', 'ko'].includes(origLang);

  const vegaSkip = health && health.vegaplay === false;
  const vidrockSkip = health && health.vidrock === false;
  const castleSkip = health && health.castle === false;
  const deltaMs = health && health.delta === false ? 1500 : 3500;
  const gamaMs = health && health.gama === false ? 1500 : 3500;
  const betaMs = 3500;

  const [vega, vidr, allm, vidz, flix] = await Promise.all([
    vegaSkip
      ? null
      : resolveHindiMultiAudioStream({
          mediaType,
          tmdbId: raw.id,
          season: 1,
          episode: 1,
          title: raw.title || raw.name || '',
          timeoutMs: 4200
        }).catch(() => null),
    vidrockSkip
      ? null
      : resolveVidRockStream({
          mediaType,
          tmdbId: raw.id,
          season: 1,
          episode: 1,
          origLang,
          timeoutMs: 4200
        }).catch(() => null),
    fetchPromox(`/allmovies/${suf}`, deltaMs).catch(() => null),
    fetchPromox(`/vidzee/${suf}`, gamaMs).catch(() => null),
    fetchPromox(`/flixhq/${suf}`, betaMs).catch(() => null)
  ]);

  const providers = [];
  let hasHindi = false;
  let hasEnglish = false;

  const verifyTasks = [];

  // 0. VegaPlay / Play4u (vegaplay) — Primary Hindi + English Multi-Audio HLS engine
  if (vega?.ok && Array.isArray(vega.sources) && vega.sources.length) {
    const pick = vega.sources[0];
    verifyTasks.push(
      verifyStreamUrlLive(pick.url, pick.headers || {}, 'hls', 4000).then(ok => {
        if (ok) {
          providers.push('vegaplay');
          if (vega.hasHindi || origLang === 'hi') hasHindi = true;
          if (vega.hasEnglish || origLang === 'en') hasEnglish = true;
        }
      })
    );
  }

  // 0b. VidRock (vidrock) — Fast Independent 4K/1080p/Hindi Multi-CDN HLS Backup
  if (vidr?.ok && Array.isArray(vidr.sources) && vidr.sources.length) {
    const pick = vidr.sources[0];
    verifyTasks.push(
      verifyStreamUrlLive(pick.url, pick.headers || {}, 'hls', 4000).then(ok => {
        if (ok) {
          providers.push('vidrock');
          if (vidr.hasHindi || origLang === 'hi') hasHindi = true;
          if (vidr.hasEnglish || origLang === 'en') hasEnglish = true;
        }
      })
    );
  }

  // 1. AllMovies (delta) — Hindi / English dub HLS source
  const allmList = Array.isArray(allm?.streams) ? allm.streams.filter(s => s && s.url) : [];
  if (allmList.length) {
    const hiStream = allmList.find(s => /hindi|\bhi\b/i.test(String(s.language || '')));
    const enStream = allmList.find(s => /english|\ben\b/i.test(String(s.language || '')));
    const pick = hiStream || enStream || allmList[0];
    verifyTasks.push(
      verifyStreamUrlLive(pick.url, pick.headers || {}, pick.type || 'hls', 4000).then(ok => {
        if (ok) {
          providers.push('delta');
          if (hiStream || origLang === 'hi') hasHindi = true;
          if (enStream || origLang === 'en') hasEnglish = true;
        }
      })
    );
  }

  // 2. VidZee (gama) — ALWAYS check in parallel (critical for Bollywood & Hindi dub tracks when AllMovies returns 502)
  const vidzList = Array.isArray(vidz?.streams) ? vidz.streams.filter(s => s && s.url) : [];
  if (vidzList.length) {
    const hiStream = vidzList.find(s => /hindi|\bhi\b/i.test(String(s.language || '')));
    const enStream = vidzList.find(s => /english|\ben\b/i.test(String(s.language || '')));
    const pick = hiStream || enStream || vidzList[0];
    verifyTasks.push(
      verifyStreamUrlLive(pick.url, pick.headers || {}, pick.type || 'mp4', 4000).then(ok => {
        if (ok) {
          providers.push('gama');
          if (hiStream || origLang === 'hi') hasHindi = true;
          if (enStream || origLang === 'en') hasEnglish = true;
        }
      })
    );
  }

  // 3. FlixHQ (beta) — 4K/1080p Original/English HLS backup
  if (flix?.status === 'success' && flix?.url) {
    verifyTasks.push(
      verifyStreamUrlLive(flix.url, flix.headers || {}, flix.type || 'hls', 4000).then(ok => {
        if (ok) {
          providers.push('beta');
          if (origLang === 'en') hasEnglish = true;
          if (origLang === 'hi') hasHindi = true;
        }
      })
    );
  }

  await Promise.all(verifyTasks);

  // 4. Castle + VOE backups if first wave didn't verify
  if (providers.length === 0) {
    const [castleRes, voe] = await Promise.all([
      castleSkip
        ? null
        : resolveCastleStream({
            mediaType,
            tmdbId: raw.id,
            season: 1,
            episode: 1,
            title: raw.title || raw.name || '',
            year: dateStr.slice(0, 4),
            origLang,
            timeoutMs: 4500
          }).catch(() => null),
      fetchPromox(`/primesrc/${suf}?embed=voe`, 4000).catch(() => null)
    ]);

    const wave2Tasks = [];
    if (castleRes?.ok && Array.isArray(castleRes.sources) && castleRes.sources.length) {
      const pick = castleRes.sources[0];
      wave2Tasks.push(
        verifyStreamUrlLive(pick.url, pick.headers || {}, 'hls', 4000).then(ok => {
          if (ok) {
            providers.push('castle');
            if (castleRes.hasHindi || origLang === 'hi') hasHindi = true;
            if (castleRes.hasEnglish || origLang === 'en') hasEnglish = true;
          }
        })
      );
    }
    const rawVoe = Array.isArray(voe?.sources) ? voe.sources : (Array.isArray(voe?.streams) ? voe.streams : []);
    const voeList = rawVoe.filter(s => s && s.url);
    if (voeList.length) {
      const st = voeList[0];
      const fullUrl = /^https?:\/\//i.test(st.url) ? st.url : `https://vidrift-cf.earn-3.workers.dev${st.url}`;
      wave2Tasks.push(
        verifyStreamUrlLive(fullUrl, { Referer: 'https://vidnest.fun/', Origin: 'https://vidnest.fun' }, 'hls', 4000).then(ok => {
          if (ok) {
            providers.push('lamda');
            if (origLang === 'hi') hasHindi = true;
            if (origLang === 'en') hasEnglish = true;
          }
        })
      );
    }
    await Promise.all(wave2Tasks);
  }

  // 5. If Anime and Western providers didn't verify, verify HiAnime + AniKage + AnimeSalt!
  if (providers.length === 0 && isAnime) {
    const [aids, akRes, asRes] = await Promise.all([
      resolveQuickAniListId(raw.id, raw.title || raw.name, mediaType === 'movie'),
      health?.anikage === false
        ? null
        : resolveAniKageStream({ mediaType, tmdbId: raw.id, season: 1, episode: 1, title: raw.title || raw.name || '', timeoutMs: 4500 }).catch(() => null),
      health?.animesalt === false
        ? null
        : resolveAnimeSaltStream({ mediaType, tmdbId: raw.id, season: 1, episode: 1, title: raw.title || raw.name || '', timeoutMs: 5000 }).catch(() => null)
    ]);

    if (akRes?.ok && akRes.sources?.[0]?.url) {
      const ok = await verifyStreamUrlLive(akRes.sources[0].url, akRes.sources[0].headers || {}, 'hls', 4000);
      if (ok) {
        providers.push('anikage');
        if (akRes.hasEnglish) hasEnglish = true;
      }
    }
    if (asRes?.ok && asRes.sources?.[0]?.url) {
      const pick = asRes.sources[0];
      const ok = await verifyStreamUrlLive(pick.url, pick.headers || {}, pick.type || 'mp4', 4000);
      if (ok) {
        providers.push('animesalt');
        if (asRes.hasHindi) hasHindi = true;
        if (asRes.hasEnglish) hasEnglish = true;
      }
    }
    if (providers.length === 0) {
      for (const aid of aids) {
        const [dubD, subD] = await Promise.all([
          fetchPromox(`/hianime/anime/${aid}/1/dub/hd-2`, 4000).catch(() => null),
          fetchPromox(`/hianime/anime/${aid}/1/sub/hd-2`, 4000).catch(() => null)
        ]);
        const dubUrl = dubD?.sources?.[0]?.file || dubD?.sources?.[0]?.url || '';
        const subUrl = subD?.sources?.[0]?.file || subD?.sources?.[0]?.url || '';
        const targetUrl = dubUrl || subUrl;
        if (targetUrl) {
          const liveOk = await verifyStreamUrlLive(targetUrl, ANIME_HDRS, 'hls');
          if (liveOk) {
            providers.push('anime');
            if (dubUrl) hasEnglish = true;
            break;
          }
        }
      }
    }
  }

  if (!providers.length) {
    return { ok: false, reason: 'no_live_stream' };
  }

  // Keep Hindi-capable & fastest multi-CDN providers listed first
  const provOrder = { vegaplay: 0, vidrock: 1, castle: 2, delta: 3, gama: 4, beta: 5, lamda: 6, anime: 7, anikage: 8, animesalt: 9 };
  const sortedProvs = [...new Set(providers)].sort((a, b) => (provOrder[a] || 99) - (provOrder[b] || 99));

  return {
    ok: true,
    providers: sortedProvs,
    hasHindi,
    hasEnglish: hasEnglish || origLang === 'en'
  };
}

export function compactVerifiedEntry(raw, mediaType, extraTags = [], isFeatured = false, checkRes = {}) {
  const mType = mediaType || raw.media_type || (raw.first_air_date || raw.name ? 'tv' : 'movie');
  return {
    id: Number(raw.id),
    media_type: mType,
    title: raw.title || raw.name || raw.original_title || raw.original_name || 'Untitled',
    overview: String(raw.overview || '').slice(0, 420),
    poster_path: raw.poster_path || '',
    backdrop_path: raw.backdrop_path || '',
    release_date: mType === 'movie' ? (raw.release_date || '') : undefined,
    first_air_date: mType === 'tv' ? (raw.first_air_date || '') : undefined,
    genre_ids: Array.isArray(raw.genre_ids) ? raw.genre_ids : [],
    original_language: raw.original_language || 'en',
    popularity: Number(raw.popularity || 10),
    vote_average: Number(raw.vote_average || 0),
    extra_tags: [...new Set((extraTags || []).filter(Boolean))],
    is_featured: Boolean(isFeatured && raw.backdrop_path),
    verified_at: new Date().toISOString(),
    verified_providers: checkRes.providers || [],
    has_hindi: Boolean(checkRes.hasHindi),
    has_english: Boolean(checkRes.hasEnglish)
  };
}

const GENRE_ID_MOVIE = {
  action: '28', adventure: '12', animation: '16', 'animation & cartoon movies': '16',
  comedy: '35', crime: '80', documentary: '99', drama: '18', fantasy: '14',
  horror: '27', mystery: '9648', romance: '10749', 'sci-fi': '878', thriller: '53',
  war: '10752', western: '37', biography: '36', psychological: '53', sports: '18'
};
const GENRE_ID_TV = {
  action: '10759', adventure: '10759', animation: '16', 'animation & cartoon movies': '16',
  comedy: '35', crime: '80', documentary: '99', drama: '18', fantasy: '10765',
  horror: '9648', mystery: '9648', romance: '18', 'sci-fi': '10765', thriller: '80',
  war: '10768', western: '37', biography: '99', psychological: '9648', sports: '18'
};

function sanitizeForFirestore(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function hasGcpCredentialsOrRuntime() {
  if (process.env.NOVA_FORCE_FIRESTORE === '1') return true;
  if (
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.FIRESTORE_EMULATOR_HOST ||
    process.env.K_SERVICE ||
    process.env.CLOUD_RUN_JOB ||
    process.env.GAE_ENV ||
    process.env.FUNCTION_TARGET ||
    process.env.GOOGLE_CLOUD_PROJECT
  ) {
    return true;
  }
  const homeDir = process.env.HOME || '';
  if (homeDir && fs.existsSync(path.join(homeDir, '.config', 'gcloud', 'application_default_credentials.json'))) {
    return true;
  }
  const appData = process.env.APPDATA || '';
  if (appData && fs.existsSync(path.join(appData, 'gcloud', 'application_default_credentials.json'))) {
    return true;
  }
  return false;
}

function initNamedFirestore(firebaseConfigPath) {
  try {
    if (!hasGcpCredentialsOrRuntime()) {
      console.log('[NOVA Firestore] No GCP credentials/runtime detected — running in local catalog mode.');
      return { db: null, dbName: '' };
    }
    if (!firebaseConfigPath || !fs.existsSync(firebaseConfigPath)) return { db: null, dbName: '' };
    const cfg = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));
    const projectId = String(cfg?.projectId || '').trim();
    const databaseId = String(cfg?.firestoreDatabaseId || '').trim();
    if (!projectId || !databaseId) return { db: null, dbName: '' };
    const app = getApps().length ? getApps()[0] : initializeApp({ projectId });
    const db = getFirestore(app, databaseId);
    try { db.settings({ ignoreUndefinedProperties: true }); } catch {}
    return { db, dbName: databaseId };
  } catch (err) {
    console.warn('[NOVA Firestore] Init skipped:', err?.message || err);
    return { db: null, dbName: '' };
  }
}

export function createLiveCatalogManager({ seedPath, runtimePath, firebaseConfigPath }) {
  const verifiedMap = new Map();   // "movie:123" -> entry
  const rejectedMap = new Map();   // "movie:123" -> ts
  const scanCursors = new Map();   // filterKey -> nextPage
  let bgScanQueueIdx = 0;
  let activeScans = 0;
  let lastScanStartTs = 0;
  let cronInFlight = false;
  let cronStartedAt = 0;
  const isScanning = () => {
    const now = Date.now();
    if (cronInFlight && cronStartedAt > 0 && now - cronStartedAt > 90000) {
      cronInFlight = false;
      cronStartedAt = 0;
    }
    if (activeScans > 0 && lastScanStartTs > 0 && now - lastScanStartTs > 90000) {
      activeScans = 0;
      lastScanStartTs = 0;
    }
    return activeScans > 0 || cronInFlight;
  };
  let lastBgRunTs = 0;
  let totalChecked = 0;
  let totalRejected = 0;
  let lastUploadedTitle = '';
  let lastUploadedAt = '';

  const SHARD_SIZE = 250;
  const { db, dbName } = initNamedFirestore(firebaseConfigPath);
  let dbConnected = false;
  let dbInitPromise = null;
  let lastCronRunAt = '';

  const keyOf = (mType, id) => `${mType}:${Number(id)}`;

  const loadFromDisk = (filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
      for (const item of list) {
        if (!item?.id || !item?.media_type) continue;
        verifiedMap.set(keyOf(item.media_type, item.id), item);
      }
      if (parsed?.stats) {
        totalChecked = Math.max(totalChecked, Number(parsed.stats.totalChecked || list.length));
        totalRejected = Math.max(totalRejected, Number(parsed.stats.totalRejected || 0));
        if (parsed.stats.lastUploadedTitle) lastUploadedTitle = parsed.stats.lastUploadedTitle;
        if (parsed.stats.lastUploadedAt) lastUploadedAt = parsed.stats.lastUploadedAt;
      }
    } catch {}
  };

  loadFromDisk(seedPath);
  loadFromDisk(runtimePath);
  if (!totalChecked) totalChecked = verifiedMap.size;

  // ==================== LIVE UPSTREAM PROVIDER HEALTH MONITOR ====================
  const providerHealth = {
    vegaplay: true,  // VegaPlay / Play4u Multi-Audio Hindi HLS
    vidrock: true,   // VidRock 4K/1080p/Hindi Multi-CDN HLS
    castle: true,    // Castle Hindi/OST 1080p HLS
    delta: true,     // AllMovies
    gama: true,      // VidZee
    beta: true,      // FlixHQ
    lamda: true,     // VOE
    anime: true,     // HiAnime
    anikage: true,   // AniKage 1080p Anime HLS
    animesalt: true  // AnimeSalt Hindi Dub Anime
  };
  let providerHealthCheckedAt = '';
  let lastHealthCheckTs = 0;
  let healthCheckInFlight = null;

  const getProviderHealthKey = () =>
    ['vegaplay', 'vidrock', 'castle', 'delta', 'gama', 'beta', 'lamda', 'anime', 'anikage', 'animesalt']
      .map(k => `${k}:${providerHealth[k] ? 1 : 0}`).join(',');

  const refreshProviderHealth = async ({ force = false } = {}) => {
    const now = Date.now();
    if (!force && lastHealthCheckTs && (now - lastHealthCheckTs < 5 * 60 * 1000)) {
      return { ...providerHealth };
    }
    if (healthCheckInFlight) return healthCheckInFlight;

    const probeOnce = async (apiPath, validator, timeoutMs = 8000, retryOnFail = false) => {
      const run = async () => {
        const d = await fetchPromox(apiPath, timeoutMs).catch(() => null);
        return Boolean(validator(d));
      };
      const ok = await run();
      if (ok || !retryOnFail) return ok;
      await new Promise(r => setTimeout(r, 350));
      return run();
    };

    healthCheckInFlight = (async () => {
      try {
        const [vegaOk, vidrockOk, castleOk, deltaOk, gamaOk, betaOk, lamdaOk, animeOk, anikageOk, animesaltOk] = await Promise.all([
          probeHindiHubHealth(7500).catch(() => false),
          probeVidRockHealth(6500).catch(() => false),
          probeCastleHealth(6500).catch(() => false),
          probeOnce('/allmovies/movie/27205', d => Array.isArray(d?.streams) && d.streams.length > 0, 7000, false),
          probeOnce('/vidzee/movie/27205', d => Array.isArray(d?.streams) && d.streams.length > 0, 7000, false),
          probeOnce('/flixhq/movie/27205', d => d?.status === 'success' && Boolean(d?.url), 8500, true),
          probeOnce('/primesrc/movie/27205?embed=voe', d => (Array.isArray(d?.sources) && d.sources.length > 0) || (Array.isArray(d?.streams) && d.streams.length > 0), 8500, true),
          probeOnce('/hianime/anime/21/1/sub/hd-2', d => Array.isArray(d?.sources) && d.sources.length > 0, 8500, true),
          probeAniKageHealth(6500).catch(() => false),
          probeAnimeSaltHealth(7500).catch(() => false)
        ]);

        // Sanity guard: if ALL 10 providers failed simultaneously, treat as transient container/network blip and retry soon
        if (!vegaOk && !vidrockOk && !castleOk && !deltaOk && !gamaOk && !betaOk && !lamdaOk && !animeOk && !anikageOk && !animesaltOk) {
          console.warn('[NOVA Health] All 10 probes failed simultaneously — ignoring transient blip and retrying in 20s');
          lastHealthCheckTs = Date.now() - (5 * 60 * 1000) + 20 * 1000;
          return { ...providerHealth };
        }

        providerHealth.vegaplay = vegaOk;
        providerHealth.vidrock = vidrockOk;
        providerHealth.castle = castleOk;
        providerHealth.delta = deltaOk;
        providerHealth.gama = gamaOk;
        providerHealth.beta = betaOk;
        providerHealth.lamda = lamdaOk;
        providerHealth.anime = animeOk;
        providerHealth.anikage = anikageOk;
        providerHealth.animesalt = animesaltOk;
        lastHealthCheckTs = Date.now();
        providerHealthCheckedAt = new Date(lastHealthCheckTs).toISOString();
        console.log(`[NOVA Health] ${getProviderHealthKey()} @ ${providerHealthCheckedAt}`);
      } catch (err) {
        console.warn('[NOVA Health] Probe error:', err?.message || err);
      } finally {
        healthCheckInFlight = null;
      }
      return { ...providerHealth };
    })();

    return healthCheckInFlight;
  };

  const ensureHealthChecked = async () => {
    if (lastHealthCheckTs > 0) {
      if (Date.now() - lastHealthCheckTs >= 5 * 60 * 1000) {
        refreshProviderHealth({ force: false }).catch(() => {});
      }
      return;
    }
    // Run on-demand during an active HTTP request (full Cloud Run CPU) so badges are accurate on first load
    await Promise.race([
      refreshProviderHealth({ force: true }),
      new Promise(r => setTimeout(r, 8500))
    ]).catch(() => {});
  };

  const isItemTemporarilyDown = (item) => {
    if (!lastHealthCheckTs) return false;
    const provs = Array.isArray(item?.verified_providers) ? item.verified_providers.filter(Boolean) : [];
    if (!provs.length) return false;
    if (!provs.every(p => providerHealth[p] === false)) return false;
    const genreIds = Array.isArray(item?.genre_ids) ? item.genre_ids.map(Number) : [];
    const isAnime = String(item?.original_language || '').toLowerCase() === 'ja' && genreIds.includes(16);
    const hasHealthyUniversalHub = isAnime
      ? Boolean(providerHealth.anikage || providerHealth.animesalt || providerHealth.anime || providerHealth.castle)
      : Boolean(providerHealth.castle || providerHealth.vegaplay || providerHealth.vidrock);
    return !hasHealthyUniversalHub;
  };

  const getStats = () => {
    let moviesCount = 0;
    let seriesCount = 0;
    let hindiCount = 0;
    let tempDownCount = 0;
    for (const item of verifiedMap.values()) {
      if (item.media_type === 'tv') seriesCount++;
      else moviesCount++;
      if (item.has_hindi || item.original_language === 'hi') hindiCount++;
      if (isItemTemporarilyDown(item)) tempDownCount++;
    }
    return {
      totalVerified: verifiedMap.size,
      moviesCount,
      seriesCount,
      hindiCount,
      tempDownCount,
      providerHealth: { ...providerHealth },
      providerHealthKey: getProviderHealthKey(),
      providerHealthCheckedAt,
      totalChecked,
      totalRejected,
      scanning: isScanning(),
      lastUploadedTitle,
      lastUploadedAt,
      lastCronRunAt,
      shardCount: Math.max(1, Math.ceil(verifiedMap.size / SHARD_SIZE)),
      dbConnected,
      dbName: dbConnected ? dbName : '',
      writeQuotaCooldown: Date.now() < firestoreWriteBlockedUntil
    };
  };

  let firestoreWriteBlockedUntil = 0;

  const runFirestoreWrite = async (label, fn, timeoutMs = 6000) => {
    if (!db) return false;
    if (Date.now() < firestoreWriteBlockedUntil) return false;
    try {
      await Promise.race([
        fn(),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`Firestore ${label} timeout after ${timeoutMs}ms`)), timeoutMs))
      ]);
      dbConnected = true;
      return true;
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (/RESOURCE_EXHAUSTED|Quota|timeout/i.test(msg)) {
        firestoreWriteBlockedUntil = Date.now() + 15 * 60 * 1000;
        console.warn(`[NOVA Firestore] ${label} paused 15m (quota/timeout): ${msg.slice(0, 160)}`);
      } else {
        console.warn(`[NOVA Firestore] ${label} error:`, msg.slice(0, 180));
      }
      return false;
    }
  };

  const saveRuntime = () => {
    if (!runtimePath) return;
    try {
      fs.writeFileSync(runtimePath, JSON.stringify({
        updatedAt: new Date().toISOString(),
        stats: getStats(),
        items: Array.from(verifiedMap.values())
      }));
    } catch {}
  };

  const buildMetaPayload = () => {
    const cursorsObj = {};
    for (const [k, v] of scanCursors.entries()) cursorsObj[k] = Number(v);
    return sanitizeForFirestore({
      totalVerified: verifiedMap.size,
      totalChecked,
      totalRejected,
      lastUploadedTitle,
      lastUploadedAt,
      lastCronRunAt,
      bgScanQueueIdx,
      shardCount: Math.max(1, Math.ceil(verifiedMap.size / SHARD_SIZE)),
      scanCursors: cursorsObj,
      updatedAt: new Date().toISOString()
    });
  };

  // Ultra-low-quota persistence: writes ONLY newly verified items (~2-6 KiB) to catalog_deltas
  // instead of rewriting a full 150 KiB shard on every cron run (~30x-50x fewer daily write units!).
  const persistDeltaToFirestore = async (newItems = [], saveMeta = true) => {
    if (!db || Date.now() < firestoreWriteBlockedUntil) return false;
    const cleanNew = (Array.isArray(newItems) ? newItems : []).map(sanitizeForFirestore);
    if (!cleanNew.length && !saveMeta) return true;
    return runFirestoreWrite('delta-write', async () => {
      const batch = db.batch();
      if (cleanNew.length > 0) {
        const docId = `d_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        batch.set(db.collection('catalog_deltas').doc(docId), {
          createdAt: new Date().toISOString(),
          count: cleanNew.length,
          items: cleanNew
        });
      }
      if (saveMeta) {
        batch.set(db.collection('catalog_meta').doc('stats'), buildMetaPayload(), { merge: true });
      }
      await batch.commit();
    }, 6500);
  };

  const persistShardsToFirestore = async ({ startShardIdx = 0, shardIndices = null, writeAllShards = false, writeShards = true, saveMeta = true } = {}) => {
    if (!db || Date.now() < firestoreWriteBlockedUntil) return false;
    return runFirestoreWrite('shard-write', async () => {
      if (writeShards) {
        const allItems = Array.from(verifiedMap.values()).map(sanitizeForFirestore);
        const totalShards = Math.max(1, Math.ceil(allItems.length / SHARD_SIZE));
        let targetIndices = [];
        if (shardIndices && (Array.isArray(shardIndices) || shardIndices instanceof Set)) {
          targetIndices = [...new Set(Array.from(shardIndices).map(Number))]
            .filter(idx => Number.isInteger(idx) && idx >= 0 && idx < totalShards)
            .sort((a, b) => a - b);
        } else {
          const fromIdx = writeAllShards ? 0 : Math.max(0, Math.min(startShardIdx, totalShards - 1));
          for (let idx = fromIdx; idx < totalShards; idx++) targetIndices.push(idx);
        }
        const col = db.collection('catalog_shards');
        for (let c = 0; c < targetIndices.length; c += 4) {
          const batch = db.batch();
          const chunk = targetIndices.slice(c, c + 4);
          for (const idx of chunk) {
            const slice = allItems.slice(idx * SHARD_SIZE, (idx + 1) * SHARD_SIZE);
            batch.set(col.doc(`shard_${idx}`), {
              index: idx,
              count: slice.length,
              items: slice,
              updatedAt: new Date().toISOString()
            });
          }
          await batch.commit();
        }
      }
      if (saveMeta) {
        await db.collection('catalog_meta').doc('stats').set(buildMetaPayload(), { merge: true });
      }
    }, 8000);
  };

  const ensureDbLoaded = () => {
    if (!db) return Promise.resolve();
    if (dbInitPromise) return dbInitPromise;
    dbInitPromise = (async () => {
      try {
        const [metaSnap, shardsSnap, deltasSnap] = await Promise.all([
          db.collection('catalog_meta').doc('stats').get(),
          db.collection('catalog_shards').get(),
          db.collection('catalog_deltas').get().catch(() => null)
        ]);
        dbConnected = true;

        if (metaSnap.exists) {
          const m = metaSnap.data() || {};
          totalChecked = Math.max(totalChecked, Number(m.totalChecked || 0));
          totalRejected = Math.max(totalRejected, Number(m.totalRejected || 0));
          if (m.lastUploadedTitle) lastUploadedTitle = String(m.lastUploadedTitle);
          if (m.lastUploadedAt) lastUploadedAt = String(m.lastUploadedAt);
          if (m.lastCronRunAt) lastCronRunAt = String(m.lastCronRunAt);
          if (Number.isFinite(Number(m.bgScanQueueIdx))) bgScanQueueIdx = Number(m.bgScanQueueIdx);
          if (m.scanCursors && typeof m.scanCursors === 'object') {
            for (const [ck, cv] of Object.entries(m.scanCursors)) {
              const pn = Number(cv);
              if (Number.isFinite(pn) && pn >= 1) scanCursors.set(ck, pn);
            }
          }
        }

        if (!shardsSnap.empty) {
          const orderedShards = [];
          shardsSnap.forEach(doc => {
            const d = doc.data() || {};
            orderedShards.push({ index: Number(d.index || 0), items: Array.isArray(d.items) ? d.items : [] });
          });
          orderedShards.sort((a, b) => a.index - b.index);
          const dbSeedMerged = new Map();
          for (const sh of orderedShards) {
            for (const item of sh.items) {
              if (!item?.id || !item?.media_type) continue;
              dbSeedMerged.set(keyOf(item.media_type, item.id), item);
            }
          }
          if (deltasSnap && !deltasSnap.empty) {
            const orderedDeltas = [];
            deltasSnap.forEach(doc => {
              const d = doc.data() || {};
              orderedDeltas.push({ createdAt: String(d.createdAt || ''), items: Array.isArray(d.items) ? d.items : [] });
            });
            orderedDeltas.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
            for (const dl of orderedDeltas) {
              for (const item of dl.items) {
                if (!item?.id || !item?.media_type) continue;
                dbSeedMerged.set(keyOf(item.media_type, item.id), item);
              }
            }
          }
          // Preserve all Firestore shard/delta items first, then append any newer bundled seed items not yet in Firestore
          let missingSeedCount = 0;
          const missingSeedItems = [];
          for (const [k, item] of verifiedMap.entries()) {
            if (!dbSeedMerged.has(k)) {
              dbSeedMerged.set(k, item);
              missingSeedItems.push(item);
              missingSeedCount++;
            }
          }
          verifiedMap.clear();
          for (const [k, item] of dbSeedMerged.entries()) verifiedMap.set(k, item);
          if (missingSeedCount > 0) {
            // Non-blocking background sync so startup is always <1s even if daily free write quota is cooling down
            const prevCount = verifiedMap.size - missingSeedCount;
            const bgSync = missingSeedItems.length <= 60
              ? persistDeltaToFirestore(missingSeedItems, true)
              : persistShardsToFirestore({ startShardIdx: Math.floor(prevCount / SHARD_SIZE), writeShards: true, saveMeta: true });
            bgSync.catch(() => {});
          }
        } else {
          // One-time migration from legacy verified_titles collection + local seed into compact catalog_shards
          const legacySnap = await db.collection('verified_titles').get().catch(() => null);
          if (legacySnap && !legacySnap.empty) {
            legacySnap.forEach(doc => {
              const item = doc.data();
              if (!item?.id || !item?.media_type) return;
              verifiedMap.set(keyOf(item.media_type, item.id), item);
            });
          }
          console.log(`[NOVA Firestore] Migrating ${verifiedMap.size} verified titles into compact catalog_shards on ${dbName}...`);
          await persistShardsToFirestore({ writeAllShards: true, writeShards: true, saveMeta: true });
        }
        console.log(`[NOVA Firestore] Ready (${dbName}): ${verifiedMap.size} permanent verified playable titles across ${Math.max(1, Math.ceil(verifiedMap.size / SHARD_SIZE))} shard(s).`);
      } catch (err) {
        console.warn('[NOVA Firestore] Startup load failed (continuing with local seed):', err?.message || err);
        dbConnected = false;
      }
    })();
    return dbInitPromise;
  };

  // Start loading permanent database immediately on server boot
  ensureDbLoaded().catch(() => {});

  const upsertVerified = (entry) => {
    const k = keyOf(entry.media_type, entry.id);
    const prev = verifiedMap.get(k);
    if (prev) {
      verifiedMap.set(k, {
        ...prev,
        ...entry,
        extra_tags: [...new Set([...(prev.extra_tags || []), ...(entry.extra_tags || [])])],
        verified_providers: [...new Set([...(prev.verified_providers || []), ...(entry.verified_providers || [])])],
        has_hindi: Boolean(prev.has_hindi || entry.has_hindi),
        has_english: Boolean(prev.has_english || entry.has_english),
        is_featured: Boolean(prev.is_featured || entry.is_featured)
      });
      return false;
    }
    verifiedMap.set(k, entry);
    lastUploadedTitle = entry.title || '';
    lastUploadedAt = entry.verified_at || new Date().toISOString();
    return true;
  };

  const verifyAndIngestBatch = async (candidates, concurrency = 8) => {
    const newItems = [];
    let checked = 0;
    let rejected = 0;
    const now = Date.now();
    const queue = candidates.filter(c => {
      if (!c?.raw?.id) return false;
      const k = keyOf(c.type, c.raw.id);
      if (verifiedMap.has(k)) return false;
      const rejTs = rejectedMap.get(k);
      if (rejTs && (now - rejTs < 6 * 60 * 60 * 1000)) return false;
      return true;
    });

    for (let i = 0; i < queue.length; i += concurrency) {
      const slice = queue.slice(i, i + concurrency);
      const resList = await Promise.all(
        slice.map(async c => {
          const check = await Promise.race([
            verifyTitleLivePlayable(c.raw, c.type, providerHealth).catch(() => ({ ok: false })),
            new Promise((r) => setTimeout(() => r({ ok: false, reason: 'timeout' }), 9000))
          ]);
          return { c, check };
        })
      );
      for (const { c, check } of resList) {
        checked++;
        totalChecked++;
        const k = keyOf(c.type, c.raw.id);
        if (check.ok) {
          const entry = compactVerifiedEntry(c.raw, c.type, c.tags, c.featured, check);
          if (upsertVerified(entry)) {
            newItems.push(entry);
          }
        } else {
          rejected++;
          totalRejected++;
          rejectedMap.set(k, Date.now());
        }
      }
    }

    if (newItems.length > 0) {
      saveRuntime();
      await persistDeltaToFirestore(newItems, true);
    } else if (checked > 0) {
      await persistDeltaToFirestore([], true);
    }
    return { checked, uploaded: newItems.length, rejected, newItems };
  };

  const buildFilterJobs = ({ section = 'all', category = 'all', sub = 'all' }, page) => {
    const today = new Date().toISOString().slice(0, 10);
    const cat = String(category || 'all').trim().toLowerCase();
    const subLow = String(sub || 'all').trim().toLowerCase();
    const wantMov = section === 'movie' || section === 'all';
    const wantTv = section === 'series' || section === 'all';

    const movP = { sort_by: 'popularity.desc', 'primary_release_date.lte': today, 'vote_count.gte': 15, page };
    const tvP = { sort_by: 'popularity.desc', without_genres: '10763,10767,10764,10766', 'first_air_date.lte': today, 'vote_count.gte': 15, page };
    const tags = [];

    if (section === 'movie' && subLow !== 'all') {
      if (subLow === 'bollywood hindi') { movP.with_original_language = 'hi'; movP['vote_count.gte'] = 5; tags.push('Bollywood', 'Bollywood Hindi', 'Hindi Dubbed', 'Dual Audio'); }
      else if (subLow === 'bangla' || subLow === 'bengali') { movP.with_original_language = 'bn'; movP['vote_count.gte'] = 2; tags.push('Bangla', 'Bengali'); }
      else if (subLow === 'english (hollywood)') { movP.with_original_language = 'en'; tags.push('Hollywood', 'English (Hollywood)'); }
      else if (subLow === 'tamil') { movP.with_original_language = 'ta'; movP['vote_count.gte'] = 5; tags.push('Tamil', 'Dual Audio', 'Hindi Dubbed'); }
      else if (subLow === 'telugu') { movP.with_original_language = 'te'; movP['vote_count.gte'] = 5; tags.push('Telugu', 'Dual Audio', 'Hindi Dubbed'); }
      else if (subLow === 'malayalam') { movP.with_original_language = 'ml'; movP['vote_count.gte'] = 5; tags.push('Malayalam', 'Dual Audio'); }
      else if (subLow === 'kannada') { movP.with_original_language = 'kn'; movP['vote_count.gte'] = 5; tags.push('Kannada', 'Dual Audio'); }
      else if (subLow === 'korean') { movP.with_original_language = 'ko'; tags.push('Korean', 'Dual Audio'); }
      else if (subLow === 'japanese & chinese') { movP.with_original_language = 'ja|zh'; tags.push('Japanese & Chinese'); }
      else if (subLow === 'turkish') { movP.with_original_language = 'tr'; movP['vote_count.gte'] = 5; tags.push('Turkish'); }
      else if (subLow === 'spanish') { movP.with_original_language = 'es'; tags.push('Spanish'); }
      else if (subLow === 'pakistani movies') { movP.with_original_language = 'ur'; movP['vote_count.gte'] = 2; tags.push('Pakistani Movies'); }
      else if (subLow === 'dc, marvel or superhero') { movP.with_keywords = '9715|180547'; tags.push('DC, Marvel or Superhero'); }
      else if (subLow === 'oscar winning movies') { movP.sort_by = 'vote_average.desc'; movP['vote_count.gte'] = 1500; tags.push('Oscar Winning Movies'); }
      else if (subLow === 'hindi dubbed' || subLow === 'dual audio') { movP.with_original_language = 'hi|ta|te|en'; tags.push('Hindi Dubbed', 'Dual Audio'); }
    }

    if (cat !== 'all' && cat !== '18+') {
      if (cat === 'anime') {
        movP.with_genres = '16'; movP.with_original_language = 'ja';
        tvP.with_genres = '16'; tvP.with_original_language = 'ja';
        tags.push('Anime', 'Japanese & Chinese', 'Animation & Cartoon Movies');
      } else if (cat === 'bollywood') {
        movP.with_original_language = 'hi'; movP['vote_count.gte'] = 5;
        tvP.with_original_language = 'hi'; tvP['vote_count.gte'] = 3;
        tags.push('Bollywood', 'Bollywood Hindi', 'Hindi Dubbed', 'Dual Audio');
      } else if (cat === 'hollywood') {
        movP.with_original_language = 'en';
        tvP.with_original_language = 'en';
        tags.push('Hollywood', 'English (Hollywood)');
      } else if (cat === 'korean') {
        movP.with_original_language = 'ko';
        tvP.with_original_language = 'ko';
        tags.push('Korean', 'Dual Audio');
      } else {
        if (GENRE_ID_MOVIE[cat]) movP.with_genres = GENRE_ID_MOVIE[cat];
        if (GENRE_ID_TV[cat]) tvP.with_genres = GENRE_ID_TV[cat];
        tags.push(category);
      }
    }

    const jobs = [];
    if (wantMov) jobs.push({ ep: '/discover/movie', params: movP, type: 'movie', tags });
    if (wantTv) jobs.push({ ep: '/discover/tv', params: tvP, type: 'tv', tags });
    return jobs;
  };

  const scanForFilter = async ({ section = 'all', category = 'all', sub = 'all', limit = 18 } = {}) => {
    await ensureDbLoaded();
    const fKey = `${section}|${category}|${sub}`.toLowerCase();
    const maxCandidates = Math.max(8, Math.min(28, Number(limit) || 18));
    let page = scanCursors.get(fKey) || 1;
    const candidates = [];
    const seenInRun = new Set();

    // Pull up to 4 TMDB pages until we gather enough unchecked candidates to live-verify
    for (let step = 0; step < 4 && candidates.length < maxCandidates && page <= 500; step++) {
      const jobs = buildFilterJobs({ section, category, sub }, page);
      const feeds = await Promise.all(jobs.map(j => tmdbServerFetch(j.ep, j.params).catch(() => ({ results: [] }))));
      jobs.forEach((j, idx) => {
        for (const r of (feeds[idx]?.results || [])) {
          if (!r?.id || !r?.poster_path) continue;
          const k = keyOf(j.type, r.id);
          if (verifiedMap.has(k) || seenInRun.has(k)) continue;
          const rejTs = rejectedMap.get(k);
          if (rejTs && (Date.now() - rejTs < 6 * 60 * 60 * 1000)) continue;
          seenInRun.add(k);
          candidates.push({ raw: r, type: j.type, tags: j.tags, featured: false });
          if (candidates.length >= maxCandidates) break;
        }
      });
      page++;
    }
    scanCursors.set(fKey, page);

    activeScans++;
    lastScanStartTs = Date.now();
    let outcome;
    try {
      outcome = await verifyAndIngestBatch(candidates.slice(0, maxCandidates), 12);
    } finally {
      activeScans = Math.max(0, activeScans - 1);
      if (activeScans === 0) lastScanStartTs = 0;
    }
    return { ...outcome, stats: getStats() };
  };

  const CRON_ROTATION = [
    { label: 'Bollywood Movies', section: 'movie', category: 'all', sub: 'Bollywood Hindi' },
    { label: 'Popular Movies', section: 'movie', category: 'all', sub: 'all' },
    { label: 'Hindi Web Series', section: 'series', category: 'Bollywood', sub: 'all' },
    { label: 'Tamil Hindi Dubbed Movies', section: 'movie', category: 'all', sub: 'Tamil' },
    { label: 'Telugu Hindi Dubbed Movies', section: 'movie', category: 'all', sub: 'Telugu' },
    { label: 'Anime Series', section: 'series', category: 'Anime', sub: 'all' },
    { label: 'Action Movies', section: 'movie', category: 'Action', sub: 'all' },
    { label: 'Bollywood Movies', section: 'movie', category: 'all', sub: 'Bollywood Hindi' },
    { label: 'Popular TV & Web Series', section: 'series', category: 'all', sub: 'all' },
    { label: 'Thriller Movies', section: 'movie', category: 'Thriller', sub: 'all' },
    { label: 'Anime Movies', section: 'movie', category: 'Anime', sub: 'all' },
    { label: 'Malayalam Movies', section: 'movie', category: 'all', sub: 'Malayalam' },
    { label: 'Crime Movies', section: 'movie', category: 'Crime', sub: 'all' },
    { label: 'Korean K-Drama', section: 'series', category: 'Korean', sub: 'all' },
    { label: 'Horror Movies', section: 'movie', category: 'Horror', sub: 'all' },
    { label: 'Comedy Movies', section: 'movie', category: 'Comedy', sub: 'all' },
    { label: 'Adventure Movies', section: 'movie', category: 'Adventure', sub: 'all' },
    { label: 'Sci-Fi & Fantasy Series', section: 'series', category: 'Sci-Fi', sub: 'all' },
    { label: 'Crime & Thriller Series', section: 'series', category: 'Crime', sub: 'all' },
    { label: 'Bangla Movies', section: 'movie', category: 'all', sub: 'Bangla' }
  ];

  const runScheduledAutoUpload = async ({ force = false, limit = 12 } = {}) => {
    await ensureDbLoaded();
    if (isScanning()) {
      return { skipped: true, reason: 'already_scanning', stats: getStats() };
    }
    if (!force && lastCronRunAt) {
      const elapsedMs = Date.now() - new Date(lastCronRunAt).getTime();
      if (Number.isFinite(elapsedMs) && elapsedMs < 10 * 60 * 1000) {
        return { skipped: true, reason: 'cooldown', nextEligibleInSec: Math.ceil((10 * 60 * 1000 - elapsedMs) / 1000), stats: getStats() };
      }
    }

    cronInFlight = true;
    cronStartedAt = Date.now();
    const perSlotLimit = Math.max(8, Math.min(24, Number(limit) || 12));
    const startedAt = Date.now();
    const rolloverDeadline = startedAt + 14000; // Keep total HTTP response well under free cron-job.org 30s timeout
    const slotsRan = [];
    let totalCheckedRun = 0;
    let totalUploadedRun = 0;
    let totalRejectedRun = 0;
    const allNewTitles = [];

    try {
      // Run slot 1 in a single fast parallel wave; roll over to slot 2 if < 3 uploads and time budget allows
      for (let attempt = 0; attempt < 2 && totalUploadedRun < 3; attempt++) {
        if (attempt > 0 && Date.now() > rolloverDeadline) break;
        const slot = CRON_ROTATION[bgScanQueueIdx % CRON_ROTATION.length];
        bgScanQueueIdx++;
        lastCronRunAt = new Date().toISOString();
        slotsRan.push(slot.label);
        const res = await scanForFilter({
          section: slot.section,
          category: slot.category,
          sub: slot.sub,
          limit: perSlotLimit
        });
        totalCheckedRun += Number(res.checked || 0);
        totalUploadedRun += Number(res.uploaded || 0);
        totalRejectedRun += Number(res.rejected || 0);
        if (Array.isArray(res.newItems)) {
          res.newItems.forEach(x => { if (x?.title) allNewTitles.push(x.title); });
        }
      }
      if (totalCheckedRun === 0) {
        await persistShardsToFirestore({ writeShards: false, saveMeta: true });
      }
    } finally {
      cronInFlight = false;
      cronStartedAt = 0;
    }

    return {
      skipped: false,
      elapsedMs: Date.now() - startedAt,
      slot: slotsRan.join(' → '),
      checked: totalCheckedRun,
      uploaded: totalUploadedRun,
      rejected: totalRejectedRun,
      newTitles: allNewTitles,
      stats: getStats()
    };
  };

  let bgWatchdogRunning = false;
  const maybeTriggerAutoUploadInBackground = () => {
    if (bgWatchdogRunning || isScanning()) return false;
    const now = Date.now();
    if (lastCronRunAt) {
      const elapsedMs = now - new Date(lastCronRunAt).getTime();
      if (Number.isFinite(elapsedMs) && elapsedMs < 30 * 60 * 1000) return false;
    }
    if (now - lastBgRunTs < 5 * 60 * 1000) return false;
    lastBgRunTs = now;
    bgWatchdogRunning = true;
    runScheduledAutoUpload({ force: false, limit: 20 })
      .then((res) => {
        if (res && !res.skipped) {
          console.log(`[NOVA Auto-Upload] Slot "${res.slot}": checked ${res.checked}, uploaded ${res.uploaded}, total ${res.stats?.totalVerified}.`);
        }
      })
      .catch((err) => {
        console.warn('[NOVA Auto-Upload] Background cycle error:', err?.message || err);
      })
      .finally(() => {
        bgWatchdogRunning = false;
      });
    return true;
  };

  return {
    async getCatalog() {
      await Promise.all([ensureDbLoaded(), ensureHealthChecked()]);
      const items = Array.from(verifiedMap.values()).map(item => ({
        ...item,
        is_temporarily_down: isItemTemporarilyDown(item)
      }));
      return {
        items,
        stats: getStats()
      };
    },
    scanForFilter,
    runScheduledAutoUpload,
    maybeTriggerAutoUploadInBackground,
    refreshProviderHealth,
    verifyTitleLivePlayable,
    async getStats() {
      await Promise.all([ensureDbLoaded(), ensureHealthChecked()]);
      return getStats();
    },
    async getItemHint(mediaType, id) {
      await Promise.all([ensureDbLoaded(), ensureHealthChecked()]);
      const mType = mediaType === 'tv' ? 'tv' : 'movie';
      const item = verifiedMap.get(keyOf(mType, id));
      if (!item) {
        return {
          found: false,
          providers: [],
          hasHindi: false,
          hasEnglish: false,
          origLang: '',
          isTemporarilyDown: false,
          providerHealth: { ...providerHealth }
        };
      }
      return {
        found: true,
        providers: Array.isArray(item.verified_providers) ? item.verified_providers : [],
        hasHindi: Boolean(item.has_hindi),
        hasEnglish: Boolean(item.has_english),
        origLang: String(item.original_language || ''),
        isTemporarilyDown: isItemTemporarilyDown(item),
        providerHealth: { ...providerHealth }
      };
    },
    async findItemBySlug(rawSlug) {
      // Never block HTML delivery on cold Firestore sync; wait at most 450ms if DB isn't loaded yet
      if (db && !dbConnected) {
        await Promise.race([
          ensureDbLoaded().catch(() => {}),
          new Promise((r) => setTimeout(r, 450))
        ]);
      }
      const target = String(rawSlug || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (!target) return null;
      for (const item of verifiedMap.values()) {
        const s = String(item?.title || item?.id || '')
          .toLowerCase()
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
        if (s === target) return item;
      }
      return null;
    },
    async findItemById(mediaType, id) {
      if (db && !dbConnected) {
        await Promise.race([
          ensureDbLoaded().catch(() => {}),
          new Promise((r) => setTimeout(r, 450))
        ]);
      }
      const mType = mediaType === 'tv' ? 'tv' : 'movie';
      return verifiedMap.get(keyOf(mType, id)) || null;
    },
    getSnapshotItems(limit = 500) {
      const out = [];
      for (const item of verifiedMap.values()) {
        if (item && item.title) {
          out.push(item);
          if (out.length >= limit) break;
        }
      }
      return out;
    },
    async markProviderAlive(mediaType, id, provider, extra = {}) {
      await ensureDbLoaded();
      const prov = String(provider || '').trim().toLowerCase();
      if (!['vegaplay', 'vidrock', 'castle', 'delta', 'gama', 'beta', 'lamda', 'anime', 'anikage', 'animesalt'].includes(prov)) {
        return { updated: false };
      }
      const mType = mediaType === 'tv' ? 'tv' : 'movie';
      const k = keyOf(mType, id);
      const item = verifiedMap.get(k);
      if (!item) return { updated: false };
      const prevProvs = Array.isArray(item.verified_providers) ? item.verified_providers : [];
      const wantHindi = Boolean(extra?.hasHindi) && !item.has_hindi;
      const wantEnglish = Boolean(extra?.hasEnglish) && !item.has_english;
      if (prevProvs.includes(prov) && !wantHindi && !wantEnglish) {
        return { updated: false, providers: prevProvs };
      }
      const provOrder = { vegaplay: 0, vidrock: 1, castle: 2, delta: 3, gama: 4, beta: 5, lamda: 6, anime: 7, anikage: 8, animesalt: 9 };
      const nextProvs = [...new Set([...prevProvs, prov])].sort((a, b) => (provOrder[a] || 99) - (provOrder[b] || 99));
      const updatedEntry = {
        ...item,
        verified_providers: nextProvs,
        has_hindi: Boolean(item.has_hindi || extra?.hasHindi),
        has_english: Boolean(item.has_english || extra?.hasEnglish)
      };
      verifiedMap.set(k, updatedEntry);
      saveRuntime();
      persistDeltaToFirestore([updatedEntry], false).catch(() => {});
      return { updated: true, providers: nextProvs, has_hindi: updatedEntry.has_hindi };
    },
    async recheckDownItems({ offset = 0, limit = 40 } = {}) {
      await Promise.all([ensureDbLoaded(), ensureHealthChecked()]);
      const allEntries = Array.from(verifiedMap.entries());
      const downIndices = [];
      for (let i = 0; i < allEntries.length; i++) {
        if (isItemTemporarilyDown(allEntries[i][1])) downIndices.push(i);
      }
      const start = Math.max(0, Number(offset) || 0);
      const maxBatch = Math.max(5, Math.min(60, Number(limit) || 40));
      const slice = downIndices.slice(start, start + maxBatch);
      let checked = 0;
      let healed = 0;
      const healedTitles = [];
      const healedEntries = [];

      const checkActiveProvidersForItem = async (item) => {
        const mediaType = item.media_type === 'tv' ? 'tv' : 'movie';
        const suf = mediaType === 'tv' ? `tv/${item.id}/1/1` : `movie/${item.id}`;
        const origLang = String(item.original_language || 'en').toLowerCase();
        const genreIds = Array.isArray(item.genre_ids) ? item.genre_ids : [];
        const isAnime = genreIds.includes(16) && ['ja', 'zh', 'ko'].includes(origLang);
        const yr = String(item.release_date || item.first_air_date || '').slice(0, 4);
        const found = [];
        let foundHindi = false;
        let foundEnglish = false;

        const [vega, vidr, castleRes, flix, voe] = await Promise.all([
          providerHealth.vegaplay
            ? resolveHindiMultiAudioStream({
                mediaType,
                tmdbId: item.id,
                season: 1,
                episode: 1,
                title: item.title || '',
                timeoutMs: 4000
              }).catch(() => null)
            : null,
          providerHealth.vidrock
            ? resolveVidRockStream({
                mediaType,
                tmdbId: item.id,
                season: 1,
                episode: 1,
                origLang,
                timeoutMs: 3800
              }).catch(() => null)
            : null,
          providerHealth.castle
            ? resolveCastleStream({
                mediaType,
                tmdbId: item.id,
                season: 1,
                episode: 1,
                title: item.title || '',
                year: yr,
                origLang,
                timeoutMs: 4200
              }).catch(() => null)
            : null,
          providerHealth.beta ? fetchPromox(`/flixhq/${suf}`, 3800).catch(() => null) : null,
          providerHealth.lamda ? fetchPromox(`/primesrc/${suf}?embed=voe`, 3800).catch(() => null) : null
        ]);

        const verifyTasks = [];
        if (vega?.ok && Array.isArray(vega.sources) && vega.sources.length) {
          const pick = vega.sources[0];
          verifyTasks.push(
            verifyStreamUrlLive(pick.url, pick.headers || {}, 'hls', 3800).then(ok => {
              if (ok) {
                found.push('vegaplay');
                if (vega.hasHindi) foundHindi = true;
                if (vega.hasEnglish) foundEnglish = true;
              }
            })
          );
        }
        if (vidr?.ok && Array.isArray(vidr.sources) && vidr.sources.length) {
          const pick = vidr.sources[0];
          verifyTasks.push(
            verifyStreamUrlLive(pick.url, pick.headers || {}, 'hls', 3800).then(ok => {
              if (ok) {
                found.push('vidrock');
                if (vidr.hasHindi) foundHindi = true;
                if (vidr.hasEnglish) foundEnglish = true;
              }
            })
          );
        }
        if (castleRes?.ok && Array.isArray(castleRes.sources) && castleRes.sources.length) {
          const pick = castleRes.sources[0];
          verifyTasks.push(
            verifyStreamUrlLive(pick.url, pick.headers || {}, 'hls', 3800).then(ok => {
              if (ok) {
                found.push('castle');
                if (castleRes.hasHindi) foundHindi = true;
                if (castleRes.hasEnglish) foundEnglish = true;
              }
            })
          );
        }
        if (flix?.status === 'success' && flix?.url) {
          verifyTasks.push(
            verifyStreamUrlLive(flix.url, flix.headers || {}, flix.type || 'hls', 3800).then(ok => {
              if (ok) found.push('beta');
            })
          );
        }
        const rawVoe = Array.isArray(voe?.sources) ? voe.sources : (Array.isArray(voe?.streams) ? voe.streams : []);
        const voeHit = rawVoe.find(s => s && s.url);
        if (voeHit?.url) {
          const fullUrl = /^https?:\/\//i.test(voeHit.url) ? voeHit.url : `https://vidrift-cf.earn-3.workers.dev${voeHit.url}`;
          verifyTasks.push(
            verifyStreamUrlLive(fullUrl, { Referer: 'https://vidnest.fun/', Origin: 'https://vidnest.fun' }, 'hls', 3800).then(ok => {
              if (ok) found.push('lamda');
            })
          );
        }
        await Promise.all(verifyTasks);

        if (!found.length && isAnime) {
          if (providerHealth.anikage) {
            const ak = await resolveAniKageStream({ mediaType, tmdbId: item.id, season: 1, episode: 1, title: item.title || '', timeoutMs: 4000 }).catch(() => null);
            if (ak?.ok && ak.sources?.[0]?.url && await verifyStreamUrlLive(ak.sources[0].url, ak.sources[0].headers || {}, 'hls', 3500)) {
              found.push('anikage');
            }
          }
          if (!found.length && providerHealth.animesalt) {
            const asRes = await resolveAnimeSaltStream({ mediaType, tmdbId: item.id, season: 1, episode: 1, title: item.title || '', timeoutMs: 4500 }).catch(() => null);
            if (asRes?.ok && asRes.sources?.[0]?.url && await verifyStreamUrlLive(asRes.sources[0].url, asRes.sources[0].headers || {}, asRes.sources[0].type || 'mp4', 3500)) {
              found.push('animesalt');
              if (asRes.hasHindi) foundHindi = true;
            }
          }
          if (!found.length && providerHealth.anime) {
            const aids = await resolveQuickAniListId(item.id, item.title, mediaType === 'movie');
            for (const aid of aids.slice(0, 1)) {
              const [dubD, subD] = await Promise.all([
                fetchPromox(`/hianime/anime/${aid}/1/dub/hd-2`, 3500).catch(() => null),
                fetchPromox(`/hianime/anime/${aid}/1/sub/hd-2`, 3500).catch(() => null)
              ]);
              const targetUrl = dubD?.sources?.[0]?.file || dubD?.sources?.[0]?.url || subD?.sources?.[0]?.file || subD?.sources?.[0]?.url || '';
              if (targetUrl && await verifyStreamUrlLive(targetUrl, ANIME_HDRS, 'hls', 3500)) {
                found.push('anime');
                break;
              }
            }
          }
        }
        return { found, foundHindi, foundEnglish };
      };

      const provOrder = { vegaplay: 0, vidrock: 1, castle: 2, delta: 3, gama: 4, beta: 5, lamda: 6, anime: 7, anikage: 8, animesalt: 9 };
      activeScans++;
      try {
        for (let i = 0; i < slice.length; i += 12) {
          const chunk = slice.slice(i, i + 12);
          const results = await Promise.all(
            chunk.map(async (idx) => {
              const [k, item] = allEntries[idx];
              const res = await Promise.race([
                checkActiveProvidersForItem(item).catch(() => ({ found: [], foundHindi: false, foundEnglish: false })),
                new Promise(r => setTimeout(() => r({ found: [], foundHindi: false, foundEnglish: false }), 8500))
              ]);
              return { idx, k, item, ...res };
            })
          );
          for (const { k, item, found: newlyFound, foundHindi, foundEnglish } of results) {
            checked++;
            if (newlyFound.length > 0) {
              const prevProvs = Array.isArray(item.verified_providers) ? item.verified_providers : [];
              const merged = [...new Set([...prevProvs, ...newlyFound])].sort((a, b) => (provOrder[a] || 99) - (provOrder[b] || 99));
              const updatedEntry = {
                ...item,
                verified_providers: merged,
                has_hindi: Boolean(item.has_hindi || foundHindi),
                has_english: Boolean(item.has_english || foundEnglish)
              };
              verifiedMap.set(k, updatedEntry);
              healed++;
              healedTitles.push(item.title);
              healedEntries.push(updatedEntry);
            }
          }
        }
        if (healed > 0) {
          saveRuntime();
          await persistDeltaToFirestore(healedEntries, true);
        }
      } finally {
        activeScans = Math.max(0, activeScans - 1);
      }

      return {
        checked,
        healed,
        remainingDownInBatch: checked - healed,
        totalDownBefore: downIndices.length,
        nextOffset: start + (checked - healed),
        healedSample: healedTitles.slice(0, 12),
        stats: getStats()
      };
    },

    async auditAndCleanVegaPlayItems() {
      await ensureDbLoaded();
      const targets = [];
      for (const [k, item] of verifiedMap.entries()) {
        const provs = Array.isArray(item?.verified_providers) ? item.verified_providers : [];
        if (provs.includes('vegaplay')) {
          targets.push([k, item]);
        }
      }

      let audited = 0;
      let keptRealVega = 0;
      let strippedVegaKeptOther = 0;
      let rescuedByOther = 0;
      let removedUnplayable = 0;
      const removedTitles = [];
      const rescuedTitles = [];

      const provOrder = { vegaplay: 0, vidrock: 1, castle: 2, delta: 3, gama: 4, beta: 5, lamda: 6, anime: 7, anikage: 8, animesalt: 9 };
      activeScans++;
      try {
        for (let i = 0; i < targets.length; i += 6) {
          const chunk = targets.slice(i, i + 6);
          await Promise.all(
            chunk.map(async ([k, item]) => {
              audited++;
              const mType = item.media_type === 'tv' ? 'tv' : 'movie';
              const realVega = await resolveHindiMultiAudioStream({
                mediaType: mType,
                tmdbId: item.id,
                season: 1,
                episode: 1,
                title: item.title || '',
                timeoutMs: 5500
              }).catch(() => null);

              if (realVega?.ok && Array.isArray(realVega.sources) && realVega.sources.length) {
                keptRealVega++;
                return;
              }

              // VegaPlay does NOT actually have this title — strip false 'vegaplay' provider!
              const remainingProvs = (Array.isArray(item.verified_providers) ? item.verified_providers : []).filter(p => p !== 'vegaplay');
              const origLang = String(item.original_language || 'en').toLowerCase();

              if (remainingProvs.length > 0) {
                const updated = {
                  ...item,
                  verified_providers: remainingProvs,
                  has_hindi: origLang === 'hi' || remainingProvs.some(p => p === 'delta' || p === 'gama')
                };
                verifiedMap.set(k, updated);
                strippedVegaKeptOther++;
                return;
              }

              // Previously vegaplay-ONLY: re-verify against all fixed engines (VidRock, Castle, FlixHQ, VOE, AniKage, Anime)
              const rawCandidate = {
                id: item.id,
                media_type: mType,
                title: item.title,
                name: item.title,
                poster_path: item.poster_path,
                release_date: item.release_date,
                first_air_date: item.first_air_date,
                genre_ids: item.genre_ids || [],
                original_language: item.original_language || 'en'
              };
              const recheck = await Promise.race([
                verifyTitleLivePlayable(rawCandidate, mType, providerHealth).catch(() => ({ ok: false })),
                new Promise(r => setTimeout(() => r({ ok: false }), 10000))
              ]);

              if (recheck?.ok && Array.isArray(recheck.providers) && recheck.providers.length) {
                const sorted = [...new Set(recheck.providers)].sort((a, b) => (provOrder[a] || 99) - (provOrder[b] || 99));
                verifiedMap.set(k, {
                  ...item,
                  verified_providers: sorted,
                  has_hindi: Boolean(recheck.hasHindi),
                  has_english: Boolean(recheck.hasEnglish),
                  verified_at: new Date().toISOString()
                });
                rescuedByOther++;
                rescuedTitles.push(`${item.title} [${sorted.join(',')}]`);
              } else {
                verifiedMap.delete(k);
                rejectedMap.set(k, Date.now());
                removedUnplayable++;
                removedTitles.push(item.title);
              }
            })
          );
        }

        if (strippedVegaKeptOther > 0 || rescuedByOther > 0 || removedUnplayable > 0) {
          saveRuntime();
          // Rewrite all Firestore shards cleanly and purge stale delta docs so removed items stay gone
          await persistShardsToFirestore({ writeAllShards: true, writeShards: true, saveMeta: true });
          if (db) {
            try {
              const deltasSnap = await db.collection('catalog_deltas').get();
              if (!deltasSnap.empty) {
                const docs = deltasSnap.docs;
                for (let d = 0; d < docs.length; d += 20) {
                  const batch = db.batch();
                  for (const doc of docs.slice(d, d + 20)) batch.delete(doc.ref);
                  await batch.commit();
                }
              }
            } catch {}
          }
        }
      } finally {
        activeScans = Math.max(0, activeScans - 1);
      }

      return {
        audited,
        keptRealVega,
        strippedVegaKeptOther,
        rescuedByOther,
        removedUnplayable,
        rescuedTitles: rescuedTitles.slice(0, 20),
        removedTitles: removedTitles.slice(0, 30),
        stats: getStats()
      };
    }
  };
}
