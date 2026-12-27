// NOVA PLAY Hindi-First Multi-Audio HLS Extractor (VegaPlay / Play4u / HDPlay4u mirrors)
// Sandboxed vm.createContext unsealing with zero access to Node globals, process, or filesystem.

import vm from 'node:vm';

const MIRRORS = [
  'https://vegaplay.im',
  'https://play4u.org',
  'https://hdplay4u.tv'
];
const DEFAULT_SEAL_KEY = 'pa4u-stream-seal-v1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TMDB_KEYS = [
  '8476a7ab80ad76f0936744df0430e67c',
  '69c3dee7cb70b693e8e4781d98719e34'
];

const imdbCache = new Map();       // `${type}:${tmdbId}` -> { imdbId, title, ts }
const streamCache = new Map();     // `${type}:${tmdbId}:${s}:${e}` -> { data, ts }
const inFlightMap = new Map();     // cacheKey -> Promise

function decodeSealedUrl(rawUrl, sealKey) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  if (!rawUrl.startsWith('pa!~')) return rawUrl;
  try {
    const payload = rawUrl.slice(4);
    const key = sealKey || DEFAULT_SEAL_KEY;
    let b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const bytes = Buffer.from(b64, 'base64');
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += String.fromCharCode(bytes[i] ^ key.charCodeAt(i % key.length));
    }
    return out;
  } catch {
    return '';
  }
}

async function resolveImdbId(mediaType, tmdbId, fallbackTitle = '') {
  const mType = mediaType === 'tv' ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  if (!idNum) return { imdbId: '', title: fallbackTitle || '' };

  const cKey = `${mType}:${idNum}`;
  const cached = imdbCache.get(cKey);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    return { imdbId: cached.imdbId, title: cached.title || fallbackTitle || '' };
  }

  let imdbId = '';
  let title = fallbackTitle || '';
  for (const key of TMDB_KEYS) {
    try {
      const r = await fetch(
        `https://api.themoviedb.org/3/${mType}/${idNum}?api_key=${key}&append_to_response=external_ids`,
        { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4500) }
      );
      if (!r.ok) continue;
      const d = await r.json();
      imdbId = String(d?.external_ids?.imdb_id || d?.imdb_id || '').trim();
      title = String(d?.title || d?.name || title || '').trim();
      if (imdbId || title) break;
    } catch {}
  }

  imdbCache.set(cKey, { imdbId, title, ts: Date.now() });
  if (imdbCache.size > 2000) {
    const oldest = imdbCache.keys().next().value;
    if (oldest) imdbCache.delete(oldest);
  }
  return { imdbId, title };
}

async function unsealPlayDataInSandbox(html, playData, sealKey, baseUrl, targetUrl) {
  if (playData.streams.some(s => s && (s.m3u8_url || s.m3u8_path))) return;
  if (!playData.k) return;
  try {
    const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
    const decScript = scripts.find(sc => sc.includes('_0x') && sc.length > 5000);
    if (!decScript) return;
    const idx = decScript.indexOf('function _0x');
    const code = idx !== -1 ? decScript.slice(idx) : decScript;
    const host = new URL(baseUrl).hostname;
    const sandbox = {
      __PA_REQUIRE_REFERRER__: false,
      __PA_DEV_OK__: false,
      __PA_SEAL_KEY__: sealKey,
      __PA_PLAY__: playData,
      location: { hostname: host, origin: baseUrl, href: targetUrl },
      document: { referrer: `${baseUrl}/`, querySelector: () => null, documentElement: {} },
      navigator: { userAgent: UA },
      atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
      btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
      TextDecoder,
      TextEncoder,
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.top = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(code, ctx, { timeout: 600 });
    for (let w = 0; w < 18; w++) {
      if (playData.streams.some(s => s && (s.m3u8_url || s.m3u8_path))) break;
      await new Promise(r => setTimeout(r, 25));
    }
    if (typeof sandbox.__PA_UNSEAL__ === 'function') {
      for (const s of playData.streams) {
        if (s && s.m3u8_url) {
          try { s.m3u8_url = String(sandbox.__PA_UNSEAL__(s.m3u8_url) || s.m3u8_url); } catch {}
        }
      }
    }
  } catch {}
}

// Cross-title duplicate stream guard: prevents any site-wide placeholder/featured video
// from ever being served under two different titles.
const vegaStreamOwnerMap = new Map(); // canonicalUrl -> ownerKey (`movie:tt...` or `tv:tt...:s:e`)
const vegaQuarantinedUrls = new Set();

function canonicalizeStreamUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.hostname.toLowerCase()}${u.pathname}`;
  } catch {
    return String(rawUrl || '').split('?')[0];
  }
}

function isDuplicateAcrossTitles(rawUrl, ownerKey) {
  const canon = canonicalizeStreamUrl(rawUrl);
  if (!canon) return true;
  if (vegaQuarantinedUrls.has(canon)) return true;
  const existingOwner = vegaStreamOwnerMap.get(canon);
  if (existingOwner && existingOwner !== ownerKey) {
    vegaQuarantinedUrls.add(canon);
    console.warn(`[VegaPlay Guard] Quarantined duplicate stream across titles (${existingOwner} vs ${ownerKey}): ${canon}`);
    return true;
  }
  if (!existingOwner) {
    vegaStreamOwnerMap.set(canon, ownerKey);
    if (vegaStreamOwnerMap.size > 2000) {
      const oldest = vegaStreamOwnerMap.keys().next().value;
      if (oldest) vegaStreamOwnerMap.delete(oldest);
    }
  }
  return false;
}

async function fetchFromMirror(baseUrl, { imdbId, isTv, season, episode, timeoutMs = 5500 }) {
  // Strict exact IMDb ID matching ONLY — NEVER fall back to /?q= because VegaPlay ignores ?q=
  // and returns its homepage (causing card #1 e.g. Avengers: Doomsday to play on missing movies!).
  const cleanImdb = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d{5,}$/.test(cleanImdb)) {
    return { ok: false, notFound: true, mirror: baseUrl };
  }

  const hdrs = { 'User-Agent': UA, Referer: `${baseUrl}/`, Origin: baseUrl };
  const sPad = String(season).padStart(2, '0');
  const ePad = String(episode).padStart(2, '0');
  const targetUrl = isTv
    ? `${baseUrl}/series/${cleanImdb}/s-${sPad}/ep-${ePad}`
    : `${baseUrl}/watch/${cleanImdb}`;

  let html = '';
  let mirrorResponded = false;
  try {
    const r = await fetch(targetUrl, { headers: hdrs, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 404) {
      return { ok: false, notFound: true, mirror: baseUrl };
    }
    if (r.ok) {
      mirrorResponded = true;
      const finalUrl = String(r.url || targetUrl).toLowerCase();
      // Reject any redirect away from the exact requested IMDb ID or season/episode path
      if (!finalUrl.includes(cleanImdb)) {
        return { ok: false, notFound: true, mirror: baseUrl };
      }
      if (isTv && !finalUrl.includes(`/s-${sPad}/ep-${ePad}`)) {
        return { ok: false, notFound: true, mirror: baseUrl };
      }
      html = await r.text();
    }
  } catch {}

  if (!html || !html.includes('__PA_PLAY__')) {
    return mirrorResponded ? { ok: false, notFound: true, mirror: baseUrl } : null;
  }

  // Reject explicit "Not found" HTML shell even if 200 OK
  const titleTagMatch = html.match(/<title>([^<]+)<\/title>/i);
  if (titleTagMatch && /\bnot\s*found\b/i.test(titleTagMatch[1])) {
    return { ok: false, notFound: true, mirror: baseUrl };
  }

  const keyMatch = html.match(/window\.__PA_SEAL_KEY__\s*=\s*["']([^"']+)["']/);
  const sealKey = keyMatch ? keyMatch[1] : DEFAULT_SEAL_KEY;
  const playMatch = html.match(/window\.__PA_PLAY__\s*=\s*(\{[\s\S]*?\});/);
  if (!playMatch) return { ok: false, notFound: true, mirror: baseUrl };

  let playData = null;
  try { playData = JSON.parse(playMatch[1]); } catch { return { ok: false, notFound: true, mirror: baseUrl }; }
  if (!playData || !Array.isArray(playData.streams) || !playData.streams.length) {
    return { ok: false, notFound: true, mirror: baseUrl };
  }

  await unsealPlayDataInSandbox(html, playData, sealKey, baseUrl, targetUrl);

  const ownerKey = isTv ? `tv:${cleanImdb}:${sPad}:${ePad}` : `movie:${cleanImdb}`;
  const resolvedStreams = [];
  for (let i = 0; i < playData.streams.length; i++) {
    const s = playData.streams[i];
    if (!s) continue;
    const rawM3u8 = s.m3u8_url || s.m3u8_path || '';
    const decodedUrl = decodeSealedUrl(rawM3u8, sealKey);
    if (!decodedUrl || !/^https?:\/\//i.test(decodedUrl)) continue;
    if (isDuplicateAcrossTitles(decodedUrl, ownerKey)) continue;
    const langCodes = Array.isArray(s.languages)
      ? s.languages.map(l => String(l?.code || l?.name || '').toLowerCase()).filter(Boolean)
      : [];
    const hasHindi = langCodes.some(c => c === 'hi' || c.includes('hindi'));
    const hasEnglish = langCodes.some(c => c === 'en' || c.includes('english'));
    const quals = Array.isArray(s.qualities) ? s.qualities.map(q => String(q?.label || q?.slug || '')).filter(Boolean) : [];
    const quality = quals.some(q => /2160|4k/i.test(q)) ? '4K' : quals.some(q => /1080/i.test(q)) ? '1080p' : quals.some(q => /720/i.test(q)) ? '720p' : 'HD';
    const label = hasHindi && hasEnglish
      ? 'Hindi • English'
      : hasHindi
        ? 'Hindi'
        : hasEnglish
          ? 'English'
          : 'Multi-Audio';

    resolvedStreams.push({
      url: decodedUrl,
      type: 'hls',
      quality,
      label,
      language: hasHindi ? 'Hindi' : (hasEnglish ? 'English' : 'Multi-Audio'),
      hasHindi,
      hasEnglish,
      languages: langCodes,
      headers: {
        'User-Agent': UA,
        Referer: `${baseUrl}/`,
        Origin: baseUrl
      },
      proxyAllSegments: true
    });
  }

  if (!resolvedStreams.length) return { ok: false, notFound: true, mirror: baseUrl };
  // Prefer streams with Hindi audio first, then highest quality
  resolvedStreams.sort((a, b) => (b.hasHindi ? 1 : 0) - (a.hasHindi ? 1 : 0));

  return {
    ok: true,
    mirror: baseUrl,
    imdbId: cleanImdb,
    hasHindi: resolvedStreams.some(s => s.hasHindi),
    hasEnglish: resolvedStreams.some(s => s.hasEnglish),
    sources: resolvedStreams
  };
}

export async function resolveHindiMultiAudioStream({ mediaType = 'movie', tmdbId, season = 1, episode = 1, title = '', imdbId = '', timeoutMs = 6000 } = {}) {
  const isTv = mediaType === 'tv' || mediaType === 'series';
  const mType = isTv ? 'tv' : 'movie';
  const sNum = Math.max(1, parseInt(season, 10) || 1);
  const eNum = Math.max(1, parseInt(episode, 10) || 1);
  const cKey = `${mType}:${tmdbId || imdbId}:${isTv ? sNum : 0}:${isTv ? eNum : 0}`;

  const cached = streamCache.get(cKey);
  if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
    return cached.data;
  }
  if (inFlightMap.has(cKey)) {
    return inFlightMap.get(cKey);
  }

  const job = (async () => {
    try {
      let targetImdb = String(imdbId || '').trim();
      let targetTitle = String(title || '').trim();
      if (!targetImdb && tmdbId) {
        const meta = await resolveImdbId(mType, tmdbId, targetTitle);
        targetImdb = meta.imdbId;
        if (!targetTitle) targetTitle = meta.title;
      }
      if (!/^tt\d{5,}$/i.test(targetImdb)) return null;

      for (const mirror of MIRRORS) {
        const found = await fetchFromMirror(mirror, {
          imdbId: targetImdb,
          isTv,
          season: sNum,
          episode: eNum,
          timeoutMs
        }).catch(() => null);
        if (found && found.ok && found.sources.length) {
          streamCache.set(cKey, { data: found, ts: Date.now() });
          if (streamCache.size > 300) {
            const oldest = streamCache.keys().next().value;
            if (oldest) streamCache.delete(oldest);
          }
          return found;
        }
        // Mirror responded cleanly (UP) and confirmed title isn't in the shared catalog — fail fast without polling identical mirrors
        if (found && found.notFound) {
          break;
        }
      }
      // Short 90s negative cache so missing titles don't re-hit mirrors immediately
      streamCache.set(cKey, { data: null, ts: Date.now() - (8.5 * 60 * 1000) });
      return null;
    } finally {
      inFlightMap.delete(cKey);
    }
  })();

  inFlightMap.set(cKey, job);
  return job;
}

export async function probeHindiHubHealth(timeoutMs = 6000) {
  try {
    const res = await resolveHindiMultiAudioStream({
      mediaType: 'movie',
      tmdbId: 27205,
      imdbId: 'tt1375666',
      title: 'Inception',
      timeoutMs
    });
    return Boolean(res && res.sources?.length && res.hasHindi);
  } catch {
    return false;
  }
}
