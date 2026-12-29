// NOVA PLAY Independent Multi-CDN Backup Streaming Engine
// Pure Node.js (zero npm dependencies, uses built-in node:crypto):
//   1. VidRock (vidrock.net) -> Nova (4K/1080p), Atlas (1080p MPEG-TS), Elara (Hindi), Lyra (HD)
//   2. Castle (api.hlowb.com) -> Official Hindi / OST / Shared 1080p HLS + Subtitles
//   3. AniKage (anikage.cc) -> 1080p Direct HLS Anime Backup + Subtitles

import crypto from 'node:crypto';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const TMDB_KEYS = [
  '8476a7ab80ad76f0936744df0430e67c',
  '69c3dee7cb70b693e8e4781d98719e34'
];

const tmdbMetaCache = new Map(); // `${type}:${tmdbId}` -> { title, year, origLang, ts }
const backupStreamCache = new Map(); // `${prov}:${type}:${id}:${s}:${e}` -> { data, ts }
const backupInFlight = new Map();

function putBounded(map, key, val, max = 350) {
  if (map.has(key)) map.delete(key);
  while (map.size >= max) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
  map.set(key, val);
}

async function getTmdbMeta(mediaType, tmdbId, fallbackTitle = '', fallbackYear = '') {
  const mType = mediaType === 'tv' ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  if (fallbackTitle && fallbackYear) {
    return { title: fallbackTitle, year: String(fallbackYear).slice(0, 4) };
  }
  if (!idNum) return { title: fallbackTitle || '', year: String(fallbackYear || '').slice(0, 4) };

  const cKey = `${mType}:${idNum}`;
  const hit = tmdbMetaCache.get(cKey);
  if (hit && Date.now() - hit.ts < 24 * 60 * 60 * 1000) {
    return { title: fallbackTitle || hit.title, year: String(fallbackYear || hit.year || '').slice(0, 4) };
  }

  let title = fallbackTitle || '';
  let year = String(fallbackYear || '').slice(0, 4);
  for (const key of TMDB_KEYS) {
    try {
      const r = await fetch(`https://api.themoviedb.org/3/${mType}/${idNum}?api_key=${key}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(4500)
      });
      if (!r.ok) continue;
      const d = await r.json();
      title = String(d?.title || d?.name || d?.original_title || d?.original_name || title || '').trim();
      const dt = String(d?.release_date || d?.first_air_date || '');
      if (dt && !year) year = dt.slice(0, 4);
      if (title) break;
    } catch {}
  }
  putBounded(tmdbMetaCache, cKey, { title, year, ts: Date.now() }, 1500);
  return { title, year };
}

const STRIP_EDITION_RE = /\b(hindi|english|dual\s*audio|multi\s*audio|dubbed|subbed|uncut|extended(\s*cut)?|director'?s?\s*cut|unrated|hdcam|camrip|web[\s-]?dl|bluray|4k|2160p|1080p|720p|480p|uhd|hdr|remastered)\b/gi;
const ROMAN_NUM_MAP = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
const WORD_NUM_MAP = { two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };

function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(STRIP_EDITION_RE, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractYearValue(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const num = Number(raw);
  // Castle publishTime is Unix epoch milliseconds (e.g. 1709010000000)
  if (Number.isFinite(num) && num > 100000000000) {
    const y = new Date(num).getUTCFullYear();
    return y >= 1900 && y <= 2100 ? y : 0;
  }
  if (Number.isFinite(num) && num > 1000000000 && num < 100000000000) {
    const y = new Date(num * 1000).getUTCFullYear();
    return y >= 1900 && y <= 2100 ? y : 0;
  }
  const m = String(raw).match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : 0;
}

function extractSequelMarkers(normStr) {
  const tokens = String(normStr || '').split(' ').filter(Boolean);
  const markers = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^[2-9]$|^1[0-5]$/.test(t)) {
      markers.add(t);
    } else if (ROMAN_NUM_MAP[t] && i > 0) {
      markers.add(ROMAN_NUM_MAP[t]);
    } else if (WORD_NUM_MAP[t] && i > 0 && /^(part|chapter|vol|volume|episode|season|act)$/.test(tokens[i - 1])) {
      markers.add(WORD_NUM_MAP[t]);
    }
  }
  return markers;
}

function scoreStrictTitleMatch(candidateTitle, targetTitle, { candYear = 0, targetYear = 0, isTv = false } = {}) {
  const cn = normTitle(candidateTitle);
  const tn = normTitle(targetTitle);
  if (!cn || !tn) return 0;

  // 1. Strict year guard when both years are known
  const cy = extractYearValue(candYear);
  const ty = extractYearValue(targetYear);
  if (cy && ty) {
    if (isTv) {
      // Multi-season shows may report latest season's year on Castle, so reject only if candidate is older than first_air_date - 1
      if (cy < ty - 1) return 0;
    } else {
      if (Math.abs(cy - ty) > 1) return 0;
    }
  }

  // 2. Sequel / Part number guard: prevents "Dune" matching "Dune: Part Two" or "Part Two" matching "Part Three"
  const cSeq = extractSequelMarkers(cn);
  const tSeq = extractSequelMarkers(tn);
  if (cSeq.size !== tSeq.size) return 0;
  for (const m of tSeq) {
    if (!cSeq.has(m)) return 0;
  }

  const yearBonus = cy && ty && Math.abs(cy - ty) <= 1 ? 25 : 0;

  // 3. Exact normalized title match
  if (cn === tn) return 100 + yearBonus;

  // 4. Bidirectional token overlap (word boundaries only, never loose substring .includes!)
  const stopWords = new Set(['the', 'a', 'an', 'of']);
  const cTokens = cn.split(' ').filter(w => w.length > 0 && !stopWords.has(w));
  const tTokens = tn.split(' ').filter(w => w.length > 0 && !stopWords.has(w));
  if (!cTokens.length || !tTokens.length) return 0;

  if (cTokens.join(' ') === tTokens.join(' ')) return 95 + yearBonus;

  const cSet = new Set(cTokens);
  const tSet = new Set(tTokens);
  let inter = 0;
  for (const w of tSet) if (cSet.has(w)) inter++;
  const recall = inter / tSet.size;
  const precision = inter / cSet.size;

  // Require ALL target words AND at least 80% precision (so "Avengers" NEVER matches "Avengers: Doomsday")
  if (recall >= 1 && precision >= 0.8 && tSet.size >= 2) {
    return 85 + yearBonus;
  }
  if (recall >= 0.85 && precision >= 0.85 && tSet.size >= 3) {
    return 80 + yearBonus;
  }
  return 0;
}

// ==================== 1. VIDROCK (AES-256-GCM / CTR MULTI-CDN HLS) ====================
const VIDROCK_BASE = 'https://vidrock.net';
const VIDROCK_KEY = Buffer.from('7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f', 'hex');
const VIDROCK_HDRS = {
  'User-Agent': UA,
  Referer: 'https://vidrock.net/',
  Origin: 'https://vidrock.net'
};

function decryptVidRockUrl(b64Url) {
  if (!b64Url || typeof b64Url !== 'string') return '';
  let std = b64Url.replace(/-/g, '+').replace(/_/g, '/');
  while (std.length % 4 !== 0) std += '=';
  const raw = Buffer.from(std, 'base64');
  if (raw.length <= 28) return '';
  const iv12 = raw.subarray(0, 12);
  const cipher = raw.subarray(12, raw.length - 16);
  const tag = raw.subarray(raw.length - 16);
  try {
    const dec = crypto.createDecipheriv('aes-256-gcm', VIDROCK_KEY, iv12);
    dec.setAuthTag(tag);
    return Buffer.concat([dec.update(cipher), dec.final()]).toString('utf8');
  } catch {
    // Fallback to raw CTR counter=2 (matches VidRock's custom GCM-CTR stream layout)
    try {
      const iv16 = Buffer.alloc(16, 0);
      iv12.copy(iv16, 0);
      iv16.writeUInt32BE(2, 12);
      const dec = crypto.createDecipheriv('aes-256-ctr', VIDROCK_KEY, iv16);
      return Buffer.concat([dec.update(cipher), dec.final()]).toString('utf8');
    } catch {
      return '';
    }
  }
}

export async function resolveVidRockStream({ mediaType = 'movie', tmdbId, season = 1, episode = 1, origLang = '', timeoutMs = 6000 } = {}) {
  const isTv = mediaType === 'tv' || mediaType === 'series';
  const mType = isTv ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  const sNum = Math.max(1, parseInt(season, 10) || 1);
  const eNum = Math.max(1, parseInt(episode, 10) || 1);
  if (!idNum) return null;

  const cKey = `vidrock:${mType}:${idNum}:${isTv ? sNum : 0}:${isTv ? eNum : 0}`;
  const cached = backupStreamCache.get(cKey);
  if (cached && Date.now() - cached.ts < 8 * 60 * 1000) return cached.data;
  if (backupInFlight.has(cKey)) return backupInFlight.get(cKey);

  const job = (async () => {
    try {
      const apiPath = isTv ? `/api/tv/${idNum}/${sNum}/${eNum}` : `/api/movie/${idNum}`;
      const r = await fetch(`${VIDROCK_BASE}${apiPath}`, {
        headers: { ...VIDROCK_HDRS, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!r.ok) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }
      const json = await r.json().catch(() => null);
      if (!json || typeof json !== 'object' || json.error) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }

      const candidates = [];
      const seenUrls = new Set();

      for (const [serverKey, entry] of Object.entries(json)) {
        if (!entry || typeof entry !== 'object' || !entry.url) continue;
        const url = decryptVidRockUrl(entry.url);
        if (!url || !/^https?:\/\//i.test(url) || seenUrls.has(url)) continue;
        seenUrls.add(url);

        let host = '';
        let pathStr = '';
        try {
          const uObj = new URL(url);
          host = uObj.hostname.toLowerCase();
          pathStr = uObj.pathname.toLowerCase();
        } catch { continue; }

        // Skip PNG-wrapped segments on cdn.ngcloud.app (Astra) — cdn2.ngcloud.app (Atlas) is pure MPEG-TS!
        if (host === 'cdn.ngcloud.app') continue;

        const keyLow = String(serverKey || '').toLowerCase();
        const entryLangLow = String(entry.language || '').toLowerCase().trim();
        const isRegionalOther = /^(tamil|telugu|kannada|malayalam|bengali|marathi|punjabi|gujarati)$/i.test(entryLangLow) ||
          /(?:\/|_|-)(?:tamil|telugu|tel|kannada|kan|malayalam|mal)(?:_|\d|\/|\.)/i.test(pathStr);
        // Skip regional Tamil/Telugu/Kannada/Malayalam dubs unless the title's original language is that language
        const origRegionMatch =
          (origLang === 'ta' && /tamil/.test(entryLangLow + pathStr)) ||
          (origLang === 'te' && /telugu/.test(entryLangLow + pathStr)) ||
          (origLang === 'kn' && /kannada/.test(entryLangLow + pathStr)) ||
          (origLang === 'ml' && /malayalam/.test(entryLangLow + pathStr));
        if (isRegionalOther && !origRegionMatch) continue;

        const isExplicitHindi =
          /\bhindi\b|\bhin\b|\bhi\b/i.test(entryLangLow) ||
          /(?:\/|_|-)(?:hindi|hin)(?:_|\d|\/|\.)/i.test(pathStr) ||
          /hindi/i.test(keyLow);
        const isExplicitEnglish = /\benglish\b|\beng\b|\ben\b/i.test(entryLangLow);
        const isNova = keyLow.includes('nova') || host.includes('planetaryodyssey');
        const isAtlas = keyLow.includes('atlas') || host === 'cdn2.ngcloud.app';
        const isTrustedTsEdge = host.includes('fcxmb.com') || host.includes('hscow.com');

        // Priority: Explicit Hindi (0) > Atlas 1080p MPEG-TS (1) > Trusted Multi-Audio TS Edges (2) > Other (3) > Nova/planetaryodyssey (4)
        const priority = isExplicitHindi ? 0 : isAtlas ? 1 : isTrustedTsEdge ? 2 : isNova ? 4 : 3;
        const effLang = isExplicitHindi
          ? 'Hindi'
          : isExplicitEnglish
            ? 'English'
            : origLang === 'hi'
              ? 'Hindi'
              : origLang === 'en'
                ? 'English'
                : 'Original';

        candidates.push({
          url,
          serverKey,
          host,
          priority,
          hasHindi: isExplicitHindi || origLang === 'hi',
          hasEnglish: isExplicitEnglish || (!isExplicitHindi && origLang === 'en'),
          quality: isAtlas ? '1080p HD' : isNova ? 'Auto (4K/1080p)' : '720p/1080p HD',
          language: effLang,
          label: isExplicitHindi ? 'Hindi' : effLang,
          headers: VIDROCK_HDRS,
          proxyAllSegments: true
        });
      }

      if (!candidates.length) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }

      candidates.sort((a, b) => a.priority - b.priority);

      // Keep top distinct streams: Explicit Hindi (if any) + Atlas 1080p English + independent TS edge (for multi-PID audio!)
      const picked = [];
      const hiPick = candidates.find(c => c.priority === 0);
      if (hiPick) picked.push(hiPick);
      const seenHosts = new Set(picked.map(x => x.host));
      for (const c of candidates) {
        if (picked.length >= 3) break;
        if (picked.includes(c)) continue;
        if (seenHosts.has(c.host) && picked.length >= 2) continue;
        seenHosts.add(c.host);
        picked.push(c);
      }

      const result = {
        ok: true,
        provider: 'vidrock',
        hasHindi: picked.some(s => s.hasHindi),
        hasEnglish: picked.some(s => s.hasEnglish),
        sources: picked
      };
      putBounded(backupStreamCache, cKey, { data: result, ts: Date.now() });
      return result;
    } catch {
      return null;
    } finally {
      backupInFlight.delete(cKey);
    }
  })();

  backupInFlight.set(cKey, job);
  return job;
}

// ==================== 2. CASTLE (AES-128-CBC DIRECT HLS + SUBTITLES) ====================
const CASTLE_BASE = 'https://api.hlowb.com';
const CASTLE_PKG = 'com.external.castle';
const CASTLE_CHANNEL = 'IndiaA';
const CASTLE_API_HDRS = {
  'User-Agent': 'okhttp/4.9.3',
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: CASTLE_BASE
};
const CASTLE_PLAY_HDRS = {
  'User-Agent': UA,
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9'
};

let castleSecKeyCache = { key: '', ts: 0 };

function decryptCastlePayload(encryptedB64, securityKeyB64) {
  const keyMat = Buffer.concat([Buffer.from(securityKeyB64, 'base64'), Buffer.from('T!BgJB', 'utf8')]);
  const key16 = Buffer.alloc(16, 0);
  keyMat.copy(key16, 0, 0, Math.min(16, keyMat.length));
  const dec = crypto.createDecipheriv('aes-128-cbc', key16, key16);
  let plain = dec.update(String(encryptedB64 || '').trim(), 'base64', 'utf8');
  plain += dec.final('utf8');
  // Preserve 64-bit Castle integer IDs (> Number.MAX_SAFE_INTEGER) as exact strings before JSON.parse
  const safeJson = plain.replace(/"((?:id|movieId|episodeId|redirectId|seasonId|languageId))"\s*:\s*(\d{15,})/g, '"$1":"$2"');
  return JSON.parse(safeJson);
}

async function getCastleSecurityKey(timeoutMs = 4500) {
  if (castleSecKeyCache.key && Date.now() - castleSecKeyCache.ts < 25 * 60 * 1000) {
    return castleSecKeyCache.key;
  }
  const r = await fetch(`${CASTLE_BASE}/v0.1/system/getSecurityKey/1?channel=${CASTLE_CHANNEL}&clientType=1&lang=en-US`, {
    headers: CASTLE_API_HDRS,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) throw new Error(`Castle secKey HTTP ${r.status}`);
  const j = await r.json();
  if (j?.code !== 200 || !j?.data) throw new Error('Castle secKey empty');
  castleSecKeyCache = { key: String(j.data), ts: Date.now() };
  return castleSecKeyCache.key;
}

async function castleApiCall(url, secKey, { method = 'GET', body = null, timeoutMs = 4800 } = {}) {
  const headers = { ...CASTLE_API_HDRS };
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) throw new Error(`Castle HTTP ${r.status}`);
  const txt = (await r.text()).trim();
  let cipher = txt;
  try {
    const parsed = JSON.parse(txt);
    if (parsed && typeof parsed.data === 'string') cipher = parsed.data.trim();
  } catch {}
  const dec = decryptCastlePayload(cipher, secKey);
  return dec?.data && typeof dec.data === 'object' ? dec.data : dec;
}

function pickBestCastleVideo(videoData) {
  const subs = Array.isArray(videoData?.subtitles)
    ? videoData.subtitles
        .filter(s => s && s.url)
        .map(s => ({
          url: s.url,
          lang: String(s.abbreviate || 'en').slice(0, 2).toLowerCase(),
          label: String(s.title || s.abbreviate || 'English'),
          source: 'Castle'
        }))
    : [];

  if (Array.isArray(videoData?.videos) && videoData.videos.length) {
    const sorted = [...videoData.videos]
      .filter(v => { const u = String((v && (v.url || videoData.videoUrl)) || '').toLowerCase(); return u && !u.includes('index_preview') && !u.includes('01_erotic'); })
      .sort((a, b) => {
        const qa = parseInt(String(a.resolutionDescription || a.resolution || '0').replace(/\D+/g, ''), 10) || 0;
        const qb = parseInt(String(b.resolutionDescription || b.resolution || '0').replace(/\D+/g, ''), 10) || 0;
        return qb - qa;
      });
    if (sorted[0]) {
      const q = String(sorted[0].resolutionDescription || sorted[0].resolution || '1080p').replace(/^(SD|HD|FHD)\s+/i, '').trim() || '1080p';
      return { url: sorted[0].url || videoData.videoUrl, quality: q, subtitles: subs };
    }
  }
  if (videoData?.videoUrl && !/index_preview|01_erotic/i.test(videoData.videoUrl)) {
    return { url: videoData.videoUrl, quality: '720p/1080p HD', subtitles: subs };
  }
  return null;
}

export async function resolveCastleStream({ mediaType = 'movie', tmdbId, season = 1, episode = 1, title = '', year = '', origLang = '', timeoutMs = 6000 } = {}) {
  const isTv = mediaType === 'tv' || mediaType === 'series';
  const mType = isTv ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  const sNum = Math.max(1, parseInt(season, 10) || 1);
  const eNum = Math.max(1, parseInt(episode, 10) || 1);
  if (!idNum && !title) return null;

  const cKey = `castle:${mType}:${idNum || title}:${isTv ? sNum : 0}:${isTv ? eNum : 0}`;
  const cached = backupStreamCache.get(cKey);
  if (cached && Date.now() - cached.ts < 8 * 60 * 1000) return cached.data;
  if (backupInFlight.has(cKey)) return backupInFlight.get(cKey);

  const job = (async () => {
    try {
      const meta = await getTmdbMeta(mType, idNum, title, year);
      if (!meta.title) return null;

      const secKey = await getCastleSecurityKey(Math.min(4000, timeoutMs));
      const keyword = meta.year ? `${meta.title} ${meta.year}` : meta.title;
      const searchUrl = `${CASTLE_BASE}/film-api/v1.1.0/movie/searchByKeyword?channel=${CASTLE_CHANNEL}&clientType=1&keyword=${encodeURIComponent(keyword)}&lang=en-US&mode=1&packageName=${CASTLE_PKG}&page=1&size=15`;
      const sData = await castleApiCall(searchUrl, secKey, { timeoutMs: Math.min(4500, timeoutMs) });
      const rows = Array.isArray(sData?.rows) ? sData.rows : [];
      if (!rows.length) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }

      // Strict title + movieType (1=TV, 2=Movie) + year + sequel matching to prevent wrong-movie mismatches
      let bestRow = null;
      let bestScore = 0;
      for (const row of rows) {
        const mt = Number(row.movieType || 0);
        if (mt === 1 && !isTv) continue;
        if (mt === 2 && isTv) continue;
        const score = scoreStrictTitleMatch(row.title || row.name || '', meta.title, {
          candYear: row.publishTime || row.year || 0,
          targetYear: meta.year,
          isTv
        });
        if (score > bestScore) {
          bestScore = score;
          bestRow = row;
        }
      }
      if (!bestRow || bestScore < 80) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }

      let curMovieId = String(bestRow.id || bestRow.redirectId || bestRow.redirectIdStr || '');
      if (!curMovieId) return null;

      let details = await castleApiCall(
        `${CASTLE_BASE}/film-api/v1.9.9/movie?channel=${CASTLE_CHANNEL}&clientType=1&lang=en-US&movieId=${curMovieId}&packageName=${CASTLE_PKG}`,
        secKey,
        { timeoutMs: Math.min(4500, timeoutMs) }
      );
      if (!details || !details.id) return null;

      // Double-check media type on detail payload as well
      const detType = Number(details.movieType || 0);
      if (detType === 1 && !isTv) return null;
      if (detType === 2 && isTv) return null;
      if (!isTv && Array.isArray(details.seasons) && details.seasons.length > 0) return null;

      if (isTv && Array.isArray(details?.seasons)) {
        const matchSeason = details.seasons.find(s => Number(s.number) === sNum);
        if (matchSeason?.movieId && String(matchSeason.movieId) !== curMovieId) {
          curMovieId = String(matchSeason.movieId);
          details = await castleApiCall(
            `${CASTLE_BASE}/film-api/v1.9.9/movie?channel=${CASTLE_CHANNEL}&clientType=1&lang=en-US&movieId=${curMovieId}&packageName=${CASTLE_PKG}`,
            secKey,
            { timeoutMs: Math.min(4500, timeoutMs) }
          );
        }
      }

      const episodes = Array.isArray(details?.episodes) ? details.episodes : [];
      if (!isTv && episodes.length > 1) return null;
      const epObj = isTv
        ? episodes.find(ep => Number(ep.number) === eNum)
        : episodes[0];
      if (!epObj?.id) return null;
      const episodeId = String(epObj.id);
      const tracks = Array.isArray(epObj.tracks) ? epObj.tracks : [];

      const vidApiUrl = `${CASTLE_BASE}/film-api/v2.0.1/movie/getVideo2?clientType=1&packageName=${CASTLE_PKG}&channel=${CASTLE_CHANNEL}&lang=en-US`;
      const baseBody = {
        mode: '1',
        appMarket: 'GuanWang',
        clientType: '1',
        woolUser: 'false',
        apkSignKey: 'ED0955EB04E67A1D9F3305B95454FED485261475',
        androidVersion: '13',
        movieId: curMovieId,
        episodeId,
        isNewUser: 'true',
        resolution: '2',
        packageName: CASTLE_PKG
      };

      // Only query Hindi (languageId 1018 / Hindi) and English/OST tracks — skips Tamil/Telugu/Kannada!
      const wantedTracks = tracks.filter(t => {
        if (!t?.existIndividualVideo || !t?.languageId) return false;
        const ln = String(t.languageName || t.abbreviate || '').toLowerCase();
        return Number(t.languageId) === 1018 || /hindi|\bhi\b|english|\ben\b|ost|original/i.test(ln);
      });

      const sources = [];
      const allSubs = [];

      const fetchCastleQualPair = async (reqBodyBase) => {
        const [r720, r480] = await Promise.allSettled([
          castleApiCall(vidApiUrl, secKey, {
            method: 'POST',
            body: { ...reqBodyBase, resolution: '2' },
            timeoutMs: Math.min(4500, timeoutMs)
          }),
          castleApiCall(vidApiUrl, secKey, {
            method: 'POST',
            body: { ...reqBodyBase, resolution: '1' },
            timeoutMs: Math.min(4500, timeoutMs)
          })
        ]);
        const b720 = r720.status === 'fulfilled' ? pickBestCastleVideo(r720.value) : null;
        const b480 = r480.status === 'fulfilled' ? pickBestCastleVideo(r480.value) : null;
        if (b720?.url) {
          return {
            best: b720,
            altUrl480: (b480?.url && b480.url !== b720.url) ? b480.url : ''
          };
        }
        if (b480?.url) {
          return { best: { ...b480, quality: '480p' }, altUrl480: '' };
        }
        return { best: null, altUrl480: '' };
      };

      if (wantedTracks.length > 0) {
        const fetched = await Promise.allSettled(
          wantedTracks.map(async (tr) => {
            const ln = String(tr.languageName || tr.abbreviate || '');
            const isHi = Number(tr.languageId) === 1018 || /hindi|\bhi\b/i.test(ln);
            const { best, altUrl480 } = await fetchCastleQualPair({ ...baseBody, languageId: String(tr.languageId) });
            if (!best?.url) return null;
            return {
              url: best.url,
              altUrl480,
              quality: best.quality,
              hasHindi: isHi,
              hasEnglish: !isHi,
              language: isHi ? 'Hindi' : (origLang === 'hi' ? 'Hindi' : 'English'),
              label: isHi ? 'Hindi' : (origLang === 'hi' ? 'Hindi' : 'English'),
              headers: CASTLE_PLAY_HDRS,
              proxyAllSegments: true,
              subtitles: best.subtitles
            };
          })
        );
        for (const f of fetched) {
          if (f.status === 'fulfilled' && f.value?.url) {
            if (Array.isArray(f.value.subtitles)) allSubs.push(...f.value.subtitles);
            sources.push(f.value);
          }
        }
      }

      // Fallback to Castle shared multi-audio MPEG-TS stream when tracks are muxed inside the same HLS (existIndividualVideo === false)
      if (!sources.length) {
        const { best, altUrl480 } = await fetchCastleQualPair(baseBody);
        if (best?.url) {
          if (Array.isArray(best.subtitles)) allSubs.push(...best.subtitles);
          const detailLangs = Array.isArray(details?.languages) ? details.languages.map(x => String(x || '').toLowerCase()) : [];
          const hasMuxedHindi = tracks.some(t => Number(t?.languageId) === 1018 || /hindi|\bhi\b/i.test(String(t?.languageName || t?.abbreviate || ''))) ||
            detailLangs.some(l => /hindi|\bhi\b/.test(l)) ||
            /hindi/i.test(best.url) ||
            origLang === 'hi';
          const hasMuxedEnglish = tracks.some(t => Number(t?.languageId) === 1003 || /english|\ben\b/i.test(String(t?.languageName || t?.abbreviate || ''))) ||
            detailLangs.some(l => /english|\ben\b/.test(l)) ||
            origLang === 'en';
          const labelLang = hasMuxedHindi
            ? 'Hindi'
            : hasMuxedEnglish
              ? 'English'
              : 'Original';
          sources.push({
            url: best.url,
            altUrl480,
            quality: best.quality,
            hasHindi: hasMuxedHindi,
            hasEnglish: hasMuxedEnglish,
            language: labelLang,
            label: hasMuxedHindi && hasMuxedEnglish ? 'Hindi • English' : labelLang,
            headers: CASTLE_PLAY_HDRS,
            proxyAllSegments: true
          });
        }
      }

      if (!sources.length) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }

      // Hindi first!
      sources.sort((a, b) => (b.hasHindi ? 1 : 0) - (a.hasHindi ? 1 : 0));

      const result = {
        ok: true,
        provider: 'castle',
        hasHindi: sources.some(s => s.hasHindi),
        hasEnglish: sources.some(s => s.hasEnglish),
        sources,
        subtitles: allSubs.slice(0, 10)
      };
      putBounded(backupStreamCache, cKey, { data: result, ts: Date.now() });
      return result;
    } catch {
      return null;
    } finally {
      backupInFlight.delete(cKey);
    }
  })();

  backupInFlight.set(cKey, job);
  return job;
}

// ==================== 3. ANIKAGE (1080p DIRECT HLS ANIME BACKUP) ====================
const ANIKAGE_BASE = 'https://anikage.cc';
const ANIKAGE_PROXY = 'https://og.bakayaro.live';

export async function resolveAniKageStream({ mediaType = 'tv', tmdbId, season = 1, episode = 1, title = '', timeoutMs = 6000 } = {}) {
  const isTv = mediaType === 'tv' || mediaType === 'series';
  const mType = isTv ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  const sNum = Math.max(1, parseInt(season, 10) || 1);
  const eNum = isTv ? Math.max(1, parseInt(episode, 10) || 1) : 1;
  if (!idNum && !title) return null;

  const cKey = `anikage:${mType}:${idNum || title}:${sNum}:${eNum}`;
  const cached = backupStreamCache.get(cKey);
  if (cached && Date.now() - cached.ts < 8 * 60 * 1000) return cached.data;
  if (backupInFlight.has(cKey)) return backupInFlight.get(cKey);

  const job = (async () => {
    try {
      const meta = await getTmdbMeta(mType, idNum, title);
      if (!meta.title) return null;
      const query = meta.title.replace(/[^a-zA-Z0-9\s]/g, ' ').trim();
      if (!query) return null;

      const sRes = await fetch(`${ANIKAGE_BASE}/api/media/anime/browse?q=${encodeURIComponent(query)}&limit=8`, {
        headers: { 'User-Agent': UA, Accept: 'application/json', Referer: `${ANIKAGE_BASE}/browse` },
        signal: AbortSignal.timeout(Math.min(4500, timeoutMs))
      });
      if (!sRes.ok) return null;
      const sData = await sRes.json().catch(() => null);
      const list = Array.isArray(sData?.data) ? sData.data : (Array.isArray(sData?.results) ? sData.results : []);
      if (!list.length) return null;

      let bestAnime = null;
      let bestAnimeScore = 0;
      for (const r of list) {
        const fmt = String(r?.format || r?.type || '').toUpperCase();
        if (fmt) {
          if (!isTv && /^(TV|TV_SHORT|ONA)$/.test(fmt)) continue;
          if (isTv && fmt === 'MOVIE') continue;
        }
        const candTitles = [r?.title?.english, r?.title?.romaji, r?.title?.userPreferred].filter(Boolean);
        let rowScore = 0;
        for (const ct of candTitles) {
          const sc = scoreStrictTitleMatch(ct, meta.title, {
            candYear: r?.releaseYear || r?.seasonYear || r?.year || 0,
            targetYear: meta.year,
            isTv
          });
          if (sc > rowScore) rowScore = sc;
        }
        if (rowScore > bestAnimeScore) {
          bestAnimeScore = rowScore;
          bestAnime = r;
        }
      }
      if (!bestAnime || bestAnimeScore < 80) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }
      const slug = bestAnime?.slug;
      if (!slug) return null;

      let targetEp = eNum;
      try {
        const epRes = await fetch(`${ANIKAGE_BASE}/api/media/anime/${slug}/episodes`, {
          headers: { 'User-Agent': UA, Accept: 'application/json', Referer: `${ANIKAGE_BASE}/anime/watch/${slug}` },
          signal: AbortSignal.timeout(3500)
        });
        if (epRes.ok) {
          const epData = await epRes.json().catch(() => null);
          const epList = Array.isArray(epData) ? epData : (Array.isArray(epData?.episodes) ? epData.episodes : []);
          const hit = isTv
            ? (epList.find(ep => Number(ep.seasonNumber) === sNum && Number(ep.episodeInSeason) === eNum)
                || (sNum === 1 ? epList.find(ep => Number(ep.number) === eNum) : null))
            : epList[0];
          if (isTv && !hit && epList.length > 0) return null;
          if (hit && hit.number !== undefined) targetEp = Number(hit.number);
        }
      } catch {}

      const srvRes = await fetch(`${ANIKAGE_BASE}/api/media/anime/${slug}/episodes/${targetEp}/servers`, {
        headers: { 'User-Agent': UA, Accept: 'application/json', Referer: `${ANIKAGE_BASE}/anime/watch/${slug}` },
        signal: AbortSignal.timeout(4000)
      });
      if (!srvRes.ok) return null;
      const srvData = await srvRes.json().catch(() => null);
      const servers = Array.isArray(srvData?.servers) ? srvData.servers.slice(0, 2) : [];
      if (!servers.length) return null;

      const sources = [];
      const subs = [];
      for (const s of servers) {
        try {
          const srcRes = await fetch(`${ANIKAGE_BASE}/api/media/anime/${slug}/episodes/${targetEp}/sources?provider=${encodeURIComponent(s.id)}`, {
            headers: { 'User-Agent': UA, Accept: 'application/json', Referer: `${ANIKAGE_BASE}/anime/watch/${slug}` },
            signal: AbortSignal.timeout(4500)
          });
          if (!srcRes.ok) continue;
          const srcData = await srcRes.json().catch(() => null);
          const mainSrc = Array.isArray(srcData?.sources) ? srcData.sources[0] : null;
          if (!mainSrc?.url) continue;
          const m3u8Url = /^https?:\/\//i.test(mainSrc.url) ? mainSrc.url : `${ANIKAGE_PROXY}/m3u8/${mainSrc.url}`;
          const isDub = Array.isArray(s.subTypes) && s.subTypes.some(t => /dub/i.test(String(t)));
          sources.push({
            url: m3u8Url,
            quality: '1080p HD',
            language: isDub ? 'English' : 'Original',
            label: isDub ? 'English' : 'Original',
            hasHindi: false,
            hasEnglish: isDub,
            headers: { 'User-Agent': UA, Referer: `${ANIKAGE_BASE}/` },
            proxyAllSegments: true
          });
          if (Array.isArray(srcData?.subtitles)) {
            for (const sub of srcData.subtitles) {
              let f = sub?.file || sub?.url || '';
              if (!f) continue;
              if (!/^https?:\/\//i.test(f)) f = `${ANIKAGE_PROXY}/stream/${f}`;
              subs.push({
                url: f,
                lang: String(sub.language || sub.label || 'en').slice(0, 2).toLowerCase(),
                label: String(sub.label || sub.language || 'English'),
                source: 'AniKage'
              });
            }
          }
          if (sources.length >= 2) break;
        } catch {}
      }

      if (!sources.length) return null;
      const result = {
        ok: true,
        provider: 'anikage',
        hasHindi: false,
        hasEnglish: sources.some(s => s.hasEnglish),
        sources,
        subtitles: subs.slice(0, 8)
      };
      putBounded(backupStreamCache, cKey, { data: result, ts: Date.now() });
      return result;
    } catch {
      return null;
    } finally {
      backupInFlight.delete(cKey);
    }
  })();

  backupInFlight.set(cKey, job);
  return job;
}

// ==================== 4. ANIMESALT (HINDI & ENGLISH ANIME DIRECT MP4/HLS) ====================
const ANIMESALT_BASE = 'https://animesalt.cx';
const ANIMESALT_HDRS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
  Referer: `${ANIMESALT_BASE}/`
};
const ABYSS_HDRS = {
  'User-Agent': UA,
  Origin: 'https://playhydrax.com',
  Referer: 'https://playhydrax.com/'
};

async function decodeAbyssLink(rawLink, timeoutMs = 5500) {
  try {
    const cleanUrl = String(rawLink || '').replace('https://short.icu', 'https://player.abyssplayer.com');
    if (!/^https?:\/\//i.test(cleanUrl)) return [];
    const r = await fetch(cleanUrl, { headers: ABYSS_HDRS, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return [];
    const html = await r.text();
    const m = html.match(/const\s+datas\s*=\s*"([^"]*)"/);
    if (!m || !m[1]) return [];
    const dec = await fetch('https://enc-dec.app/api/dec-abyss', {
      method: 'POST',
      headers: { ...ABYSS_HDRS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: m[1] }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!dec.ok) return [];
    const j = await dec.json().catch(() => null);
    return Array.isArray(j?.result?.sources) ? j.result.sources : [];
  } catch {
    return [];
  }
}

export async function resolveAnimeSaltStream({ mediaType = 'tv', tmdbId, season = 1, episode = 1, title = '', timeoutMs = 7500 } = {}) {
  const isTv = mediaType === 'tv' || mediaType === 'series';
  const mType = isTv ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  const sNum = Math.max(1, parseInt(season, 10) || 1);
  const eNum = isTv ? Math.max(1, parseInt(episode, 10) || 1) : 1;
  if (!idNum && !title) return null;

  const cKey = `animesalt:${mType}:${idNum || title}:${sNum}:${eNum}`;
  const cached = backupStreamCache.get(cKey);
  if (cached && Date.now() - cached.ts < 8 * 60 * 1000) return cached.data;
  if (backupInFlight.has(cKey)) return backupInFlight.get(cKey);

  const job = (async () => {
    try {
      const meta = await getTmdbMeta(mType, idNum, title);
      if (!meta.title) return null;

      const sRes = await fetch(`${ANIMESALT_BASE}/?s=${encodeURIComponent(meta.title)}`, {
        headers: ANIMESALT_HDRS,
        signal: AbortSignal.timeout(Math.min(4500, timeoutMs))
      });
      if (!sRes.ok) return null;
      const sHtml = await sRes.text();

      const articles = [...sHtml.matchAll(/<article[\s\S]*?<\/article>/gi)].map(m => m[0]);
      const candidates = [];
      for (const art of articles) {
        const hrefM = art.match(/href="(https?:\/\/[^"]+\/(?:series|movies)\/[^"]+)"/i);
        if (!hrefM) continue;
        const isSeries = hrefM[1].includes('/series/');
        if (isTv !== isSeries) continue;
        const titleM = art.match(/class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h\d>/i);
        const rawTitle = titleM ? titleM[1].replace(/<[^>]+>/g, '').trim() : '';
        const score = scoreStrictTitleMatch(rawTitle, meta.title, {
          targetYear: meta.year,
          isTv
        });
        if (score >= 80) {
          candidates.push({ url: hrefM[1], isSeries, score });
        }
      }
      if (!candidates.length) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }
      candidates.sort((a, b) => b.score - a.score);
      const matched = candidates[0];

      let targetUrl = matched.url;
      if (isTv && matched.isSeries) {
        const slugM = matched.url.match(/\/series\/([^/]+)/i);
        if (slugM) targetUrl = `${ANIMESALT_BASE}/episode/${slugM[1]}-${sNum}x${eNum}/`;
      }

      const pRes = await fetch(targetUrl, {
        headers: ANIMESALT_HDRS,
        signal: AbortSignal.timeout(Math.min(4500, timeoutMs))
      });
      if (!pRes.ok) return null;
      const pHtml = await pRes.text();

      const dataMatches = [...pHtml.matchAll(/player\.php\?[^"']*?data=([^&"']+)/gi)];
      if (!dataMatches.length) return null;

      const jobs = [];
      for (const dm of dataMatches) {
        try {
          const rawB64 = decodeURIComponent(dm[1]);
          const list = JSON.parse(Buffer.from(rawB64, 'base64').toString('utf8'));
          if (!Array.isArray(list)) continue;
          // Prioritize Hindi & English dubs only
          const wanted = list.filter(x => x?.link && /hindi|\bhi\b|english|\ben\b/i.test(String(x.language || '')));
          const pickList = wanted.length ? wanted : list.slice(0, 2);
          for (const item of pickList.slice(0, 3)) {
            jobs.push(
              decodeAbyssLink(item.link, Math.min(5000, timeoutMs)).then(arr => ({
                lang: String(item.language || ''),
                sources: arr
              }))
            );
          }
        } catch {}
      }

      const settled = await Promise.all(jobs);
      const bestByLang = new Map(); // 'Hindi' | 'English' | 'Original' -> source
      for (const batch of settled) {
        const isHi = /hindi|\bhi\b/i.test(batch.lang);
        const isEn = /english|\ben\b/i.test(batch.lang);
        const langKey = isHi ? 'Hindi' : isEn ? 'English' : 'Original';
        const valid = (batch.sources || []).filter(s => s?.url && /^https?:\/\//i.test(s.url));
        if (!valid.length) continue;
        // Sort highest resolution first (1080p > 720p > 480p > 360p)
        valid.sort((a, b) => {
          const qa = parseInt(String(a.type || '0').replace(/\D+/g, ''), 10) || 0;
          const qb = parseInt(String(b.type || '0').replace(/\D+/g, ''), 10) || 0;
          return qb - qa;
        });
        const top = valid[0];
        if (!bestByLang.has(langKey)) {
          bestByLang.set(langKey, {
            url: top.url,
            type: /\.m3u8(\?|$)/i.test(top.url) ? 'hls' : 'mp4',
            quality: top.type || '720p/1080p HD',
            language: langKey,
            label: langKey,
            hasHindi: isHi,
            hasEnglish: isEn,
            headers: { 'User-Agent': UA, Referer: 'https://playhydrax.com/' },
            proxyAllSegments: true
          });
        }
      }

      const sources = Array.from(bestByLang.values()).sort((a, b) => (b.hasHindi ? 1 : 0) - (a.hasHindi ? 1 : 0));
      if (!sources.length) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }

      const result = {
        ok: true,
        provider: 'animesalt',
        hasHindi: sources.some(s => s.hasHindi),
        hasEnglish: sources.some(s => s.hasEnglish),
        sources,
        subtitles: []
      };
      putBounded(backupStreamCache, cKey, { data: result, ts: Date.now() });
      return result;
    } catch {
      return null;
    } finally {
      backupInFlight.delete(cKey);
    }
  })();

  backupInFlight.set(cKey, job);
  return job;
}

// ==================== 5. DESIHINDI (MOVIESBAZAR + DESICINEMAS DIRECT M3U8) ====================
function unpackDeanEdwardsPacked(html) {
  const m = String(html || '').match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)\)\)/);
  if (!m) return '';
  let p = m[1];
  const a = Number(m[2]);
  let c = Number(m[3]);
  const k = m[4].split('|');
  const enc = (n) => (n < a ? '' : enc(Math.floor(n / a))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
  while (c--) {
    if (k[c]) p = p.replace(new RegExp(`\\b${enc(c)}\\b`, 'g'), k[c]);
  }
  return p;
}

function normalizeDesiTitle(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/\b(?:watch\s+online|full\s+movie|hindi\s+dubbed|hindi|dubbed|dual\s+audio|reloaded\s+version|extended|uncut|hd2?|hdrip|web-?dl|bluray|dvdrip|low\s+quality|cam|ful|full|4k|1080p|720p|480p)\b/gi, ' ')
    .replace(/\b(19\d\d|20\d\d)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function scoreDesiPostMatch(rawUrl, rawAnchorText, targetTitle, targetYear) {
  const target = normalizeDesiTitle(targetTitle);
  if (!target || target.length < 2) return 0;
  let slugRaw = '';
  try {
    slugRaw = decodeURIComponent(String(rawUrl || '').split('/movies/')[1] || '').replace(/\/.*$/, '');
  } catch {}
  // Portals occasionally prefix slugs with random 1-2 letter spam (e.g. "aastree-2-hd-x-v-z", "1pushpa-2-...")
  const slugWords = slugRaw.replace(/-/g, ' ');
  const slugClean = normalizeDesiTitle(slugWords);
  const textClean = normalizeDesiTitle(rawAnchorText);
  const targetWords = target.split(' ').filter(Boolean);

  // Reject single-word title matching multi-word unrelated movie (e.g. "Animal" vs "Party Animals")
  const checkCandidate = (cand) => {
    if (!cand) return 0;
    if (cand === target) return 100;
    // Allow 1-2 char anti-DMCA prefix before exact title (e.g. "aastree 2" / "1pushpa 2" / "vvdeadpool wolverine")
    const stripped = cand.replace(/^[a-z0-9]{1,2}(?=[a-z])/, '').trim();
    if (stripped === target) return 95;
    if (targetWords.length >= 2) {
      if (cand.startsWith(target + ' ') || stripped.startsWith(target + ' ')) return 88;
      // All target words present in order at start
      const cWords = cand.split(' ').filter(Boolean);
      const allHit = targetWords.every((w) => cWords.includes(w));
      if (allHit && cWords.length <= targetWords.length + 3) return 82;
    } else if (target.length >= 5) {
      // Single long word (e.g. "Saiyaara", "Chhaava", "Sikandar", "Animal"): only allow trailing 1-char spam tokens (like "x v z" or "p f")
      const tail = cand.startsWith(target + ' ')
        ? cand.slice(target.length).trim()
        : (stripped.startsWith(target + ' ') ? stripped.slice(target.length).trim() : null);
      if (tail !== null && tail.split(' ').every((w) => w.length <= 2)) return 90;
    }
    return 0;
  };

  let sc = Math.max(checkCandidate(textClean), checkCandidate(slugClean));
  if (sc > 0 && targetYear) {
    const yrM = `${rawAnchorText || ''} ${slugRaw}`.match(/\b(19\d\d|20\d\d)\b/);
    if (yrM && Math.abs(Number(yrM[1]) - Number(targetYear)) > 1) return 0;
  }
  return sc;
}

async function fetchDesiText(url, { headers = {}, timeoutMs = 5500 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, ...headers },
      redirect: 'follow',
      signal: ctrl.signal
    });
    if (!r.ok) return '';
    return await r.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function extractDesiM3u8FromEmbed(embedUrl, referer, timeoutMs = 5500) {
  const u = String(embedUrl || '').trim();
  if (!u || !/^https?:\/\//i.test(u)) return null;
  if (/vidmoly/i.test(u)) {
    const html = await fetchDesiText(u, { headers: { Referer: referer || 'https://www.moviesbazar.su/' }, timeoutMs });
    const m3u8 = (html.match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/i) || [])[0];
    if (m3u8) {
      return {
        url: m3u8,
        headers: { Referer: u },
        quality: '1080p/720p',
        language: 'Hindi',
        label: 'Hindi (Desi)',
        hasHindi: true,
        hasEnglish: false,
        provider: 'desihindi'
      };
    }
  } else if (/vidhide|earnvids|filelions|movearnpre|dhtpre|peytonepre/i.test(u)) {
    const html = await fetchDesiText(u, { headers: { Referer: referer || 'https://www.moviesbazar.su/' }, timeoutMs });
    const unpacked = unpackDeanEdwardsPacked(html);
    const m3u8 = (unpacked.match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/i) || html.match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/i) || [])[0];
    if (m3u8) {
      let originRef = u;
      try { originRef = `${new URL(u).origin}/`; } catch {}
      return {
        url: m3u8,
        headers: { Referer: originRef },
        quality: '1080p/720p',
        language: 'Hindi',
        label: 'Hindi (Desi)',
        hasHindi: true,
        hasEnglish: false,
        provider: 'desihindi'
      };
    }
  }
  return null;
}

async function resolveFromSingleDesiPortal(host, title, year, timeoutMs = 6500) {
  const srHtml = await fetchDesiText(`${host}/?s=${encodeURIComponent(title)}`, { timeoutMs: Math.min(timeoutMs, 5000) });
  const linkRe = /<a[^>]+href=["'](https?:\/\/[^"']+\/movies\/[^"'/]+\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let bestUrl = '';
  let bestScore = 0;
  const seen = new Set();
  let m;
  while ((m = linkRe.exec(srHtml)) !== null) {
    const url = m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    const sc = scoreDesiPostMatch(url, m[2], title, year);
    if (sc > bestScore) {
      bestScore = sc;
      bestUrl = url;
    }
  }
  if (!bestUrl || bestScore < 82) return [];

  const postHtml = await fetchDesiText(bestUrl, { timeoutMs: Math.min(timeoutMs, 5000) });
  const tridM = postHtml.match(/trid=(\d+)/i);
  const trid = tridM ? tridM[1] : '';
  const trembedUrls = new Set();
  for (const tm of postHtml.matchAll(/https?:\/\/[^"']+\?trembed=\d+[^"']*/gi)) {
    trembedUrls.add(tm[0].replace(/&#038;|&amp;/g, '&'));
  }
  if (trid) {
    for (let i = 0; i < 3; i++) {
      trembedUrls.add(`${host}/?trembed=${i}&trid=${trid}&trtype=1`);
    }
  }

  const slotList = [...trembedUrls].slice(0, 4);
  const innerSettled = await Promise.allSettled(
    slotList.map(async (trUrl) => {
      const th = await fetchDesiText(trUrl, { headers: { Referer: bestUrl }, timeoutMs: 4500 });
      const ifr = (th.match(/<iframe[^>]+src=["']([^"']+)["']/i) || [])[1];
      return ifr ? { ifr, trUrl } : null;
    })
  );

  const embeds = [];
  const seenEmb = new Set();
  for (const r of innerSettled) {
    if (r.status === 'fulfilled' && r.value?.ifr && !seenEmb.has(r.value.ifr)) {
      seenEmb.add(r.value.ifr);
      embeds.push(r.value);
    }
  }
  // Prefer vidmoly first (often CF-Edge compatible vmptp.online), then vidhide
  embeds.sort((a, b) => Number(/vidmoly/i.test(b.ifr)) - Number(/vidmoly/i.test(a.ifr)));

  const out = [];
  for (const emb of embeds.slice(0, 3)) {
    try {
      const st = await extractDesiM3u8FromEmbed(emb.ifr, emb.trUrl, 5000);
      if (st?.url) {
        out.push(st);
        if (/vmptp\.online/i.test(st.url)) break;
      }
    } catch {}
  }
  return out;
}

export async function resolveDesiHindiStream({ mediaType = 'movie', tmdbId, title = '', year = '', origLang = '', timeoutMs = 7500 } = {}) {
  const mType = mediaType === 'tv' ? 'tv' : 'movie';
  let cleanTitle = String(title || '').trim();
  let cleanYear = String(year || '').slice(0, 4);
  if (mType !== 'movie') return null;
  if (!cleanTitle && Number(tmdbId || 0) > 0) {
    const meta = await getTmdbMeta('movie', tmdbId, '', cleanYear).catch(() => null);
    cleanTitle = String(meta?.title || '').trim();
    cleanYear = cleanYear || String(meta?.year || '').slice(0, 4);
  }
  if (!cleanTitle) return null;

  const cKey = `desihindi:${tmdbId || cleanTitle.toLowerCase()}`;
  const cached = backupStreamCache.get(cKey);
  if (cached && (Date.now() - cached.ts < 8 * 60 * 1000)) return cached.data;
  if (backupInFlight.has(cKey)) return backupInFlight.get(cKey);

  const job = (async () => {
    try {
      const portals = ['https://www.moviesbazar.su', 'https://www.desicinemas.pk'];
      const settled = await Promise.allSettled(
        portals.map((host) => resolveFromSingleDesiPortal(host, cleanTitle, cleanYear, timeoutMs))
      );
      const sources = [];
      const seen = new Set();
      for (const r of settled) {
        if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
        for (const s of r.value) {
          if (!s?.url || seen.has(s.url)) continue;
          seen.add(s.url);
          sources.push(s);
        }
      }
      if (!sources.length) {
        putBounded(backupStreamCache, cKey, { data: null, ts: Date.now() - 6.5 * 60 * 1000 });
        return null;
      }
      // Prefer CF-Edge friendly vmptp.online ahead of IP-bound CDNs
      sources.sort((a, b) => Number(/vmptp\.online/i.test(b.url)) - Number(/vmptp\.online/i.test(a.url)));
      const result = {
        ok: true,
        provider: 'desihindi',
        hasHindi: true,
        hasEnglish: false,
        sources: sources.slice(0, 2),
        subtitles: []
      };
      putBounded(backupStreamCache, cKey, { data: result, ts: Date.now() });
      return result;
    } catch {
      return null;
    } finally {
      backupInFlight.delete(cKey);
    }
  })();

  backupInFlight.set(cKey, job);
  return job;
}

// ==================== HEALTH PROBES ====================
export async function probeVidRockHealth(timeoutMs = 6500) {
  try {
    const res = await resolveVidRockStream({ mediaType: 'movie', tmdbId: 27205, origLang: 'en', timeoutMs });
    return Boolean(res?.ok && res.sources?.length);
  } catch {
    return false;
  }
}

export async function probeCastleHealth(timeoutMs = 6500) {
  try {
    const res = await resolveCastleStream({ mediaType: 'movie', tmdbId: 693134, title: 'Dune: Part Two', year: '2024', origLang: 'en', timeoutMs });
    return Boolean(res?.ok && res.sources?.length);
  } catch {
    return false;
  }
}

export async function probeAniKageHealth(timeoutMs = 6500) {
  try {
    const res = await resolveAniKageStream({ mediaType: 'tv', tmdbId: 85937, season: 1, episode: 1, title: 'Demon Slayer', timeoutMs });
    return Boolean(res?.ok && res.sources?.length);
  } catch {
    return false;
  }
}

export async function probeAnimeSaltHealth(timeoutMs = 7500) {
  try {
    const res = await resolveAnimeSaltStream({ mediaType: 'tv', tmdbId: 85937, season: 1, episode: 1, title: 'Demon Slayer: Kimetsu no Yaiba', timeoutMs });
    return Boolean(res?.ok && res.sources?.length);
  } catch {
    return false;
  }
}

export async function probeDesiHindiHealth(timeoutMs = 7500) {
  try {
    const res = await resolveDesiHindiStream({ mediaType: 'movie', tmdbId: 0, title: 'Saiyaara', year: '2025', origLang: 'hi', timeoutMs });
    return Boolean(res?.ok && res.sources?.length);
  } catch {
    return false;
  }
}
