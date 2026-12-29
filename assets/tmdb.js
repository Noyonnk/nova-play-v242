// NOVA PLAY AUTO-STREAM (v158 Working-Source-First Edition) — 100% Database-Free TMDB + Pre-Verified Multi-Server Core
// Zero Supabase connection. Pre-verifies live M3U8 manifests & <video> metadata in parallel so a working source ALWAYS plays first.

const TMDB_KEYS = [
  (typeof localStorage !== 'undefined' && localStorage.getItem('nova_custom_tmdb_key')) || '',
  '8476a7ab80ad76f0936744df0430e67c',
  '69c3dee7cb70b693e8e4781d98719e34'
].filter(Boolean);

const TMDB_BASE = 'https://api.themoviedb.org/3';
const CACHE_PREFIX = 'nova_v158_tmdb_cache:';
const CACHE_TTL = 20 * 60 * 1000; // 20 minutes

export const IMG = {
  poster: (p, size = 'w500') => (p ? `https://image.tmdb.org/t/p/${size}${p}` : ''),
  backdrop: (p, size = 'w1280') => (p ? `https://image.tmdb.org/t/p/${size}${p}` : ''),
  original: (p) => (p ? `https://image.tmdb.org/t/p/original${p}` : ''),
  profile: (p, size = 'w500') => (p ? `https://image.tmdb.org/t/p/${size}${p}` : ''),
  still: (p, size = 'w500') => (p ? `https://image.tmdb.org/t/p/${size}${p}` : '')
};

export function novaSlugify(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'title';
}

// Deterministic Virtual ID encoding:
// Movie -> 10,000,000 + tmdbId
// TV    -> 20,000,000 + tmdbId
export function encodeVirtualId(mediaType, tmdbId) {
  const n = Number(tmdbId);
  return (mediaType === 'tv' ? 20000000 : 10000000) + n;
}

export function decodeVirtualId(virtualId) {
  const n = Number(virtualId);
  if (n >= 20000000) return { mediaType: 'tv', tmdbId: n - 20000000 };
  if (n >= 10000000) return { mediaType: 'movie', tmdbId: n - 10000000 };
  return { mediaType: 'movie', tmdbId: n };
}

export const GENRE_MAP = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation & Cartoon Movies',
  35: 'Comedy',
  80: 'Crime',
  99: 'Documentary',
  18: 'Drama',
  10751: 'Comedy',
  14: 'Fantasy',
  36: 'Biography',
  27: 'Horror',
  10402: 'Drama',
  9648: 'Mystery',
  10749: 'Romance',
  878: 'Sci-Fi',
  10770: 'Drama',
  53: 'Thriller',
  10752: 'War',
  37: 'Western',
  10759: 'Action',
  10762: 'Animation & Cartoon Movies',
  10765: 'Sci-Fi',
  10768: 'War'
};

// Active Direct NOVA Custom HTML5 Player Engines (100% Native Custom Player — Hindi-First Priority)
export const FMHY_SERVERS = [
  {
    id: 'nova_auto',
    name: 'NOVA Custom 1 (Smart Hindi/4K)',
    badge: 'VERIFIED WORKING • TURSO + HINDI PRIORITY',
    mode: 'custom',
    provider: 'auto',
    recommended: true
  },
  {
    id: 'nova_turso',
    name: 'NOVA Cloud Studio (Turso Imported)',
    badge: 'EXTENSION SYNC • DIRECT HD/4K',
    mode: 'custom',
    provider: 'turso',
    recommended: true
  },
  {
    id: 'nova_delta',
    name: 'NOVA Custom 2 (AllMovies Hindi)',
    badge: 'CUSTOM PLAYER • HINDI / ENGLISH',
    mode: 'custom',
    provider: 'delta',
    recommended: true
  },
  {
    id: 'nova_gama',
    name: 'NOVA Custom 3 (VidZee Hindi/Multi)',
    badge: 'CUSTOM PLAYER • BOLLYWOOD / HINDI',
    mode: 'custom',
    provider: 'gama',
    recommended: true
  },
  {
    id: 'nova_beta',
    name: 'NOVA Custom 4 (FlixHQ 4K UHD)',
    badge: 'CUSTOM PLAYER • 2160P/1080P',
    mode: 'custom',
    provider: 'beta',
    recommended: true
  },
  {
    id: 'nova_lamda',
    name: 'NOVA Custom 5 (VOE Direct HLS)',
    badge: 'CUSTOM PLAYER • BACKUP HLS',
    mode: 'custom',
    provider: 'lamda',
    recommended: true
  }
];

// ==================== PRE-VERIFIED DIRECT HLS / MP4 STREAM RESOLVER ====================
const PROMOX_BASE = 'https://promox.vidnest.fun';
const PROMOX_SECRET = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2';
const CF_HLS_PROXIES = [
  'https://megacloud.animanga.fun',
  'https://upcloud.animanga.fun',
  'https://vidproxy.earn-9.workers.dev',
  'https://vidproxy.earn-10.workers.dev',
  'https://vidproxy.earn-11.workers.dev'
];
const VIDRIFT_CF_WORKERS = [
  'https://vidrift-cf.earn-3.workers.dev',
  'https://vidrift-cf.earn-5.workers.dev',
  'https://vidrift-cf.earn-9.workers.dev'
];

const directStreamMemCache = new Map();
const verifiedBackupBundlesMap = new Map(); // titleKey -> Bundle[]
const verifiedBundleListenersMap = new Map(); // titleKey -> Set<Function>
const openSubtitlesCache = new Map();
const providerHealthMap = new Map(); // provider -> { lastOkTs, lastFailTs, failStreak }
const catalogHintMemCache = new Map(); // `${mediaType}:${tmdbId}` -> { ts, data }

function markProviderOk(prov) {
  if (!prov) return;
  providerHealthMap.set(prov, { lastOkTs: Date.now(), lastFailTs: 0, failStreak: 0 });
}

function markProviderFail(prov) {
  if (!prov) return;
  const prev = providerHealthMap.get(prov) || { lastOkTs: 0, lastFailTs: 0, failStreak: 0 };
  providerHealthMap.set(prov, {
    lastOkTs: prev.lastOkTs,
    lastFailTs: Date.now(),
    failStreak: (prev.failStreak || 0) + 1
  });
}

function isProviderRecentlyDown(prov) {
  const st = providerHealthMap.get(prov);
  if (!st || !st.lastFailTs) return false;
  if (st.lastOkTs && st.lastOkTs >= st.lastFailTs) return false;
  return (Date.now() - st.lastFailTs) < 2 * 60 * 1000;
}

export function clearStreamCacheForTitle(mediaType, tmdbId, s = 1, e = 1) {
  const titleKey = makeTitleKey(mediaType, tmdbId, s, e);
  for (const k of Array.from(directStreamMemCache.keys())) {
    if (k.endsWith(`:${titleKey}`)) directStreamMemCache.delete(k);
  }
  verifiedBackupBundlesMap.delete(titleKey);
}

async function fetchCatalogHintQuick(mediaType, tmdbId) {
  const k = `${mediaType}:${tmdbId}`;
  const cached = catalogHintMemCache.get(k);
  if (cached && (Date.now() - cached.ts < 5 * 60 * 1000)) return cached.data;
  try {
    const res = await fetchWithTimeout(`/api/verified-catalog/hint?type=${encodeURIComponent(mediaType)}&id=${encodeURIComponent(tmdbId)}`, {}, 650);
    if (!res.ok) return null;
    const data = await res.json();
    catalogHintMemCache.set(k, { ts: Date.now(), data });
    return data;
  } catch {
    return null;
  }
}

function makeTitleKey(mediaType, tmdbId, s = 1, e = 1) {
  return `${mediaType}:${tmdbId}:${s}:${e}`;
}

function recordVerifiedBackupBundle(titleKey, bundle) {
  if (!titleKey || !bundle?.sources?.length) return;
  const list = verifiedBackupBundlesMap.get(titleKey) || [];
  const existingIdx = list.findIndex(b => b.provider === bundle.provider);
  if (existingIdx >= 0) {
    list[existingIdx] = bundle;
  } else {
    list.push(bundle);
  }
  verifiedBackupBundlesMap.set(titleKey, list);
  const listeners = verifiedBundleListenersMap.get(titleKey);
  if (listeners) {
    listeners.forEach(fn => {
      try { fn(list); } catch {}
    });
  }
}

export function getAllVerifiedBundles(mediaType, tmdbId, s = 1, e = 1) {
  return verifiedBackupBundlesMap.get(makeTitleKey(mediaType, tmdbId, s, e)) || [];
}

export function onVerifiedBundleAdded(mediaType, tmdbId, s = 1, e = 1, callback) {
  const key = makeTitleKey(mediaType, tmdbId, s, e);
  let set = verifiedBundleListenersMap.get(key);
  if (!set) {
    set = new Set();
    verifiedBundleListenersMap.set(key, set);
  }
  set.add(callback);
  return () => {
    set.delete(callback);
    if (set.size === 0) verifiedBundleListenersMap.delete(key);
  };
}

export function getNextVerifiedBackupBundle(mediaType, tmdbId, s = 1, e = 1, excludedProviders = new Set()) {
  const list = verifiedBackupBundlesMap.get(makeTitleKey(mediaType, tmdbId, s, e)) || [];
  return list.find(b => b?.sources?.length && !excludedProviders.has(b.provider)) || null;
}

const streamSwitchListeners = new Set();
function emitStreamSwitchEvent(evt) {
  streamSwitchListeners.forEach((fn) => {
    try { fn(evt); } catch {}
  });
}
export function subscribeStreamSwitchEvents(fn) {
  if (typeof fn !== 'function') return () => {};
  streamSwitchListeners.add(fn);
  return () => streamSwitchListeners.delete(fn);
}

const PROVIDER_SUB_LANG_MAP = {
  ben: 'Bengali (বাংলা)', bn: 'Bengali (বাংলা)', bengali: 'Bengali (বাংলা)', bangla: 'Bengali (বাংলা)',
  eng: 'English', en: 'English', english: 'English',
  hin: 'Hindi (हिन्दी)', hi: 'Hindi (हिन्दी)', hindi: 'Hindi (हिन्दी)',
  urd: 'Urdu', ur: 'Urdu', urdu: 'Urdu',
  ara: 'Arabic', ar: 'Arabic', arabic: 'Arabic',
  spa: 'Spanish', es: 'Spanish', spanish: 'Spanish',
  fre: 'French', fra: 'French', fr: 'French', french: 'French',
  ger: 'German', deu: 'German', de: 'German', german: 'German',
  por: 'Portuguese', pt: 'Portuguese', pob: 'Portuguese (BR)',
  ita: 'Italian', it: 'Italian',
  tam: 'Tamil', ta: 'Tamil',
  tel: 'Telugu', te: 'Telugu',
  mal: 'Malayalam', ml: 'Malayalam',
  ind: 'Indonesian', id: 'Indonesian',
  tur: 'Turkish', tr: 'Turkish',
  kor: 'Korean', ko: 'Korean',
  jpn: 'Japanese', ja: 'Japanese',
  rus: 'Russian', ru: 'Russian',
  zho: 'Chinese', zht: 'Chinese (Trad)', chi: 'Chinese',
  tha: 'Thai', vie: 'Vietnamese', msa: 'Malay', nld: 'Dutch', pol: 'Polish', dan: 'Danish', fin: 'Finnish', swe: 'Swedish', ice: 'Icelandic'
};

export function formatSubLangLabel(rawLang) {
  const s = String(rawLang || 'English').trim();
  const m = s.match(/^([a-zA-Z]+)(.*)$/);
  if (!m) return s || 'English';
  const base = m[1].toLowerCase();
  const rest = (m[2] || '').trim();
  const mapped = PROVIDER_SUB_LANG_MAP[base];
  if (!mapped) return s;
  return rest ? `${mapped} ${rest}` : mapped;
}

export async function fetchOpenSubtitlesForTitle(mediaType, imdbId, s = 1, e = 1) {
  const cleanImdb = String(imdbId || '').trim();
  if (!/^tt\d+$/i.test(cleanImdb)) return [];
  const cacheKey = `${mediaType}:${cleanImdb}:${s}:${e}`;
  if (openSubtitlesCache.has(cacheKey)) return openSubtitlesCache.get(cacheKey);
  try {
    const qs = new URLSearchParams({ type: mediaType === 'tv' ? 'tv' : 'movie', imdb: cleanImdb, s: String(s), e: String(e) });
    const res = await fetchWithTimeout(`/api/subtitles?${qs.toString()}`, {}, 9000);
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.subtitles) ? data.subtitles : [];
    openSubtitlesCache.set(cacheKey, list);
    return list;
  } catch {
    return [];
  }
}

function makePromoxNonce() {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sanitizeProxyHeaders(headers = {}) {
  const clean = {};
  const blocked = new Set(['connection', 'keep-alive', 'proxy-connection', 'host', 'content-length', 'transfer-encoding', 'upgrade']);
  for (const [k, v] of Object.entries(headers || {})) {
    const kt = String(k || '').trim();
    const vt = String(v || '').trim();
    if (!kt || !vt || blocked.has(kt.toLowerCase())) continue;
    clean[kt] = vt;
  }
  return clean;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPromoxDecrypted(path, timeoutMs = 9500) {
  const sep = path.includes('?') ? '&' : '?';
  const pathWithNonce = `${path}${sep}_n=${encodeURIComponent(makePromoxNonce())}`;
  const proxyUrl = `/api/promox-proxy?path=${encodeURIComponent(pathWithNonce)}`;
  let res = await fetchWithTimeout(proxyUrl, {}, timeoutMs);
  if (res.status === 404) {
    // Fallback for legacy Windows server.ps1 without /api/promox-proxy
    res = await fetchWithTimeout(`${PROMOX_BASE}${pathWithNonce}`, {}, timeoutMs);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();
  if (!payload || payload.v !== 2 || !payload.d) return payload;

  const keySeed = new TextEncoder().encode(`${payload.n}|${PROMOX_SECRET}`);
  const digest = await crypto.subtle.digest('SHA-256', keySeed);
  const aesKey = await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['decrypt']);

  let b64 = String(payload.d).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const rawStr = atob(b64);
  const bytes = new Uint8Array(rawStr.length);
  for (let i = 0; i < rawStr.length; i++) bytes[i] = rawStr.charCodeAt(i);

  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12) },
    aesKey,
    bytes.slice(12)
  );
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

// Convert relative paths & URI="..." attributes inside an M3U8 into full absolute URLs
// so cached M3U8 text mounts instantly via Blob URL in 0ms without a duplicate manifest request!
function absolutizeM3u8Text(m3u8Text, baseUrl) {
  const baseHref = /^https?:\/\//i.test(baseUrl)
    ? baseUrl
    : new URL(baseUrl, typeof location !== 'undefined' ? location.origin : 'http://localhost:8095').href;

  const toAbs = (raw) => {
    const t = String(raw || '').trim();
    if (!t) return '';
    try { return new URL(t, baseHref).href; } catch { return t; }
  };

  const lines = String(m3u8Text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const firstMediaUrls = [];
  const out = lines.map((line) => {
    const trim = line.trim();
    if (!trim) return '';
    if (trim.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_m, p1) => `URI="${toAbs(p1)}"`);
    }
    const abs = toAbs(trim);
    if (abs) firstMediaUrls.push(abs);
    return abs;
  });

  return { text: out.join('\n'), childUrls: firstMediaUrls };
}

// Build candidate URLs (Local /api/hls-proxy/master.m3u8 for guaranteed CORS, MIME fixing & iOS AVPlayer support)
function buildCandidateDescriptor(rawUrl, headers = {}, explicitType = '') {
  const u = String(rawUrl || '').trim();
  if (!u) return null;
  const cleanHdrs = sanitizeProxyHeaders(headers);
  const ref = cleanHdrs.Referer || cleanHdrs.referer || '';
  const hdrsJson = Object.keys(cleanHdrs).length ? JSON.stringify(cleanHdrs) : '';

  const looksDirectVideo = explicitType === 'mp4' || /\.(mp4|mkv|webm)(\?|$)/i.test(u);
  if (looksDirectVideo) {
    const localMediaProxy = `/api/media-proxy?url=${encodeURIComponent(u)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`;
    const candidates = [localMediaProxy, u];
    return {
      url: candidates[0],
      candidates,
      isHls: false,
      isMkv: /\.mkv(\?|$)/i.test(u)
    };
  }

  const localHlsProxy = `/api/hls-proxy/master.m3u8?url=${encodeURIComponent(u)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}${hdrsJson ? `&headers=${encodeURIComponent(hdrsJson)}` : ''}`;

  const candidates = u.startsWith('/api/')
    ? [u]
    : [localHlsProxy];

  return {
    url: candidates[0],
    candidates,
    fallbackUrl: localHlsProxy,
    isHls: true
  };
}

// Deep Pre-Flight HLS Verifier: confirms HTTP 200 + CORS + #EXTM3U + live child variant playlist with segments!
async function verifySingleHlsUrl(candidateUrl, timeoutMs = 11000) {
  const fetchTextWithRetry = async (url, tMs) => {
    try {
      const r = await fetchWithTimeout(url, {}, tMs);
      if (!r.ok) throw new Error(`HLS HTTP ${r.status}`);
      return { url: r.url || url, text: (await r.text()).replace(/^\uFEFF/, '') };
    } catch (firstErr) {
      await new Promise(r => setTimeout(r, 300));
      const r2 = await fetchWithTimeout(url, {}, tMs);
      if (!r2.ok) throw new Error(`HLS HTTP ${r2.status}`);
      return { url: r2.url || url, text: (await r2.text()).replace(/^\uFEFF/, '') };
    }
  };

  const master = await fetchTextWithRetry(candidateUrl, timeoutMs);
  const rawText = master.text;
  if (!rawText.includes('#EXTM3U') || !/#EXT-X-STREAM-INF|#EXTINF|#EXT-X-MAP/i.test(rawText)) {
    throw new Error('Not a valid M3U8 manifest');
  }

  const baseForAbs = master.url || candidateUrl;
  const { text: absMasterText, childUrls } = absolutizeM3u8Text(rawText, baseForAbs);

  // If Master Playlist (#EXT-X-STREAM-INF), verify & warm the server cache for first variant playlist
  if (/#EXT-X-STREAM-INF/i.test(rawText) && childUrls.length > 0) {
    try {
      const child = await fetchTextWithRetry(childUrls[0], 8500);
      if (!child.text.includes('#EXTM3U') || !/#EXTINF|#EXT-X-MAP/i.test(child.text)) {
        throw new Error('Variant playlist has no playable segments');
      }
    } catch (childErr) {
      // If master was valid but variant check timed out on a slow network, let HLS.js still try all renditions
      if (childErr?.name !== 'AbortError') throw childErr;
    }
  }

  const resolvedHttpUrl = /^https?:\/\//i.test(candidateUrl)
    ? candidateUrl
    : new URL(candidateUrl, typeof location !== 'undefined' ? location.origin : 'http://localhost:8095').href;

  return {
    url: resolvedHttpUrl,
    inlineM3u8Text: absMasterText,
    isHls: true
  };
}

// Offscreen <video preload="metadata"> Pre-Flight Verifier for direct MP4/MKV streams:
// Confirms actual browser demuxer & codec readiness (duration > 0 && videoWidth > 0) BEFORE mounting on screen!
async function verifySingleDirectVideoUrl(candidateUrl, isMkv = false, timeoutMs = 5200) {
  if (typeof document === 'undefined') {
    const res = await fetchWithTimeout(candidateUrl, { headers: { Range: 'bytes=0-1023' } }, timeoutMs);
    if (!res.ok && res.status !== 206) throw new Error(`Video HTTP ${res.status}`);
    return { url: candidateUrl, isHls: false };
  }

  return new Promise((resolve, reject) => {
    const probeVid = document.createElement('video');
    probeVid.muted = true;
    probeVid.playsInline = true;
    probeVid.preload = 'metadata';
    probeVid.referrerPolicy = 'no-referrer';

    let settled = false;
    const cleanup = () => {
      probeVid.onloadedmetadata = null;
      probeVid.onerror = null;
      try {
        probeVid.pause();
        probeVid.removeAttribute('src');
        probeVid.load();
      } catch {}
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Direct video metadata timeout'));
    }, timeoutMs);

    probeVid.onloadedmetadata = () => {
      if (settled) return;
      const dur = Number(probeVid.duration || 0);
      const vw = Number(probeVid.videoWidth || 0);
      // Reject container/codec mismatches (e.g. HEVC/unsupported video track where videoWidth === 0 on MKV)
      if (!(dur > 0) || (isMkv && vw === 0)) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new Error('Unsupported video codec or zero duration'));
        return;
      }
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve({ url: candidateUrl, isHls: false });
    };

    probeVid.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error('Direct video demuxer error'));
    };

    probeVid.src = candidateUrl;
    try { probeVid.load(); } catch (err) {
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(err);
    }
  });
}

async function verifySourceDescriptor(desc) {
  if (!desc) throw new Error('Empty descriptor');
  const candidates = Array.isArray(desc.candidates) && desc.candidates.length ? desc.candidates : [desc.url];
  let lastErr = null;

  for (const cand of candidates) {
    if (!cand) continue;
    try {
      const verified = desc.isHls
        ? await verifySingleHlsUrl(cand)
        : await verifySingleDirectVideoUrl(cand, Boolean(desc.isMkv));
      return {
        ...desc,
        ...verified,
        candidates: undefined
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('All candidate URLs failed pre-verification');
}

// Verify a provider bundle: keeps ONLY playable sources and ensures Hindi tracks & sources[0] are 100% verified ready to play!
async function verifyProviderBundle(bundle) {
  if (!bundle || !Array.isArray(bundle.sources) || !bundle.sources.length) {
    throw new Error('Empty bundle');
  }

  // Sort Hindi tracks FIRST, then HLS > MP4 > MKV for maximum cross-browser audio/video compatibility
  const ordered = [...bundle.sources].sort((a, b) => {
    const hiScore = (s) => (/hindi|\bhi\b/i.test(String(s.language || s.label || '')) ? 10 : 0);
    const fmtScore = (s) => (s.isHls ? 3 : (s.isMkv ? 1 : 2));
    return (hiScore(b) + fmtScore(b)) - (hiScore(a) + fmtScore(a));
  });

  // Verify up to 6 tracks in parallel and preserve working Hindi-first audio/language tracks in order
  const toCheck = ordered.slice(0, 6);
  const results = await Promise.allSettled(toCheck.map(src => verifySourceDescriptor(src)));
  const verifiedSources = results
    .filter(r => r.status === 'fulfilled' && r.value?.url)
    .map(r => r.value);

  if (!verifiedSources.length) {
    const reason = results.find(r => r.status === 'rejected')?.reason;
    throw reason || new Error(`${bundle.provider} stream failed verification`);
  }

  return {
    ...bundle,
    sources: verifiedSources
  };
}

function normalizeTrackLanguage(rawLang, origLang = '', fallbackLabel = 'Original') {
  const s = String(rawLang || '').trim();
  if (/hindi|\bhin\b|\bhi\b/i.test(s)) return 'Hindi';
  if (/english|\beng\b|\ben\b/i.test(s)) return 'English';
  if (!s || /^(original|default|auto|multi-audio|unknown)$/i.test(s)) {
    if (origLang === 'hi') return 'Hindi';
    if (origLang === 'en') return 'English';
    return fallbackLabel;
  }
  return s;
}

async function resolveSingleDirectProvider(provider, mediaType, tmdbId, s = 1, e = 1, opts = {}) {
  const isTv = mediaType === 'tv';
  const suffix = isTv ? `tv/${tmdbId}/${s}/${e}` : `movie/${tmdbId}`;
  const origLang = String(opts?.origLang || '').toLowerCase();

  if (provider === 'beta') {
    const data = await fetchPromoxDecrypted(`/flixhq/${suffix}`, 12000);
    if (data?.status !== 'success' || !data?.url) throw new Error('FlixHQ empty');
    const desc = buildCandidateDescriptor(data.url, data.headers || {}, data.type === 'mp4' ? 'mp4' : 'hls');
    const subs = Array.isArray(data.subtitles)
      ? data.subtitles.filter(x => x && x.url).map(x => ({
          label: formatSubLangLabel(x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          source: 'FlixHQ'
        }))
      : [];
    const normLang = normalizeTrackLanguage('Original', origLang, 'Original');
    return verifyProviderBundle({
      provider: 'beta',
      providerLabel: 'NOVA 4K UHD (FlixHQ)',
      sources: [{ ...desc, quality: data.quality || 'Auto (4K/1080p)', language: normLang, label: normLang }],
      subtitles: subs
    });
  }

  if (provider === 'lamda') {
    // Active VOE Direct HLS worker (?embed=voe) — pass required Vidnest Referer header
    const pData = await fetchPromoxDecrypted(`/primesrc/${suffix}?embed=voe`, 10500);
    const rawList = Array.isArray(pData?.sources) ? pData.sources : (Array.isArray(pData?.streams) ? pData.streams : []);
    const pSources = rawList.filter(x => x && x.url);
    if (!pSources.length) throw new Error('VOE empty');
    const voeHdrs = { Referer: 'https://vidnest.fun/', Origin: 'https://vidnest.fun' };
    const mapped = pSources.map((st, idx) => {
      const fullU = /^https?:\/\//i.test(st.url)
        ? st.url
        : `${VIDRIFT_CF_WORKERS[idx % VIDRIFT_CF_WORKERS.length]}${st.url}`;
      const normLang = normalizeTrackLanguage(st.language, origLang, 'Original');
      return {
        ...buildCandidateDescriptor(fullU, voeHdrs, 'hls'),
        quality: st.quality || '1080p HD',
        language: normLang,
        label: normLang
      };
    });
    return verifyProviderBundle({
      provider: 'lamda',
      providerLabel: 'VOE Direct HLS',
      sources: mapped,
      subtitles: []
    });
  }

  if (provider === 'gama') {
    const data = await fetchPromoxDecrypted(`/vidzee/${suffix}`, 9500);
    const list = Array.isArray(data?.streams) ? data.streams.filter(x => x && x.url) : [];
    if (!list.length) throw new Error('VidZee empty');
    const hindiList = list.filter(x => /hindi|\bhi\b/i.test(String(x.language || ''))).slice(0, 2);
    const englishList = list.filter(x => /english|\ben\b/i.test(String(x.language || ''))).slice(0, 2);
    const picked = [...hindiList, ...englishList];
    const finalList = picked.length ? picked : list.slice(0, 2);
    const sources = finalList.map((st, idx) => {
      const desc = buildCandidateDescriptor(st.url, st.headers || {}, st.type || 'mp4');
      const normLang = normalizeTrackLanguage(st.language, origLang, `Track ${idx + 1}`);
      return {
        ...desc,
        quality: st.quality || '1080p HD',
        language: normLang,
        label: normLang
      };
    }).filter(Boolean);
    return verifyProviderBundle({
      provider: 'gama',
      providerLabel: 'VidZee Hindi / Multi-Audio',
      sources,
      subtitles: []
    });
  }

  if (provider === 'delta') {
    const tryAllMovies = (async () => {
      const data = await fetchPromoxDecrypted(`/allmovies/${suffix}`, 8500);
      const list = Array.isArray(data?.streams) ? data.streams.filter(x => x && x.url) : [];
      if (!list.length) throw new Error('AllMovies empty');
      const hindiList = list.filter(x => /hindi|\bhi\b/i.test(String(x.language || ''))).slice(0, 2);
      const englishList = list.filter(x => /english|\ben\b/i.test(String(x.language || ''))).slice(0, 2);
      const filtered = [...hindiList, ...englishList];
      const finalList = filtered.length ? filtered : list.slice(0, 2);
      const sources = finalList.map((st, idx) => {
        const normLang = normalizeTrackLanguage(st.language, origLang, `Audio ${idx + 1}`);
        return {
          ...buildCandidateDescriptor(st.url, st.headers || {}, st.type || 'hls'),
          quality: st.quality || '1080p HD',
          language: normLang,
          label: normLang
        };
      }).filter(Boolean);
      return verifyProviderBundle({
        provider: 'delta',
        providerLabel: 'AllMovies Hindi / English Dub',
        sources,
        subtitles: []
      });
    })();

    try {
      return await tryAllMovies;
    } catch (err) {
      if (opts.noFallback) throw err;
    }

    const gamaFallback = await resolveSingleDirectProvider('gama', mediaType, tmdbId, s, e, opts);
    return { ...gamaFallback, provider: 'delta', providerLabel: 'NOVA Hindi / Multi-Audio' };
  }

  if (provider === 'anime') {
    const qs = new URLSearchParams({
      type: mediaType,
      id: String(tmdbId || ''),
      title: String(opts.title || ''),
      year: String(opts.year || ''),
      s: String(s || 1),
      e: String(e || 1)
    });
    const res = await fetchWithTimeout(`/api/anime-stream?${qs.toString()}`, {}, 14000);
    if (!res.ok) throw new Error(`Anime HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data?.sources) ? data.sources.filter(x => x && x.url) : [];
    if (!list.length) throw new Error('Anime stream empty');
    const sources = list.map((st, idx) => ({
      ...buildCandidateDescriptor(st.url, st.headers || {}, 'hls'),
      quality: st.quality || '720p/1080p HD',
      language: st.language || (idx === 0 ? 'English' : 'Original'),
      label: st.label || st.language || 'HD'
    })).filter(Boolean);
    const subs = Array.isArray(data.subtitles)
      ? data.subtitles.filter(x => x && x.url).map(x => ({
          label: formatSubLangLabel(x.label || x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          ref: x.ref || 'https://megaplay.buzz/',
          source: x.source || 'HiAnime'
        }))
      : [];
    return verifyProviderBundle({
      provider: 'anime',
      providerLabel: 'NOVA Anime HD',
      sources,
      subtitles: subs
    });
  }

  if (provider === 'vegaplay') {
    const qs = new URLSearchParams({
      type: mediaType === 'tv' ? 'tv' : 'movie',
      id: String(tmdbId || ''),
      s: String(s || 1),
      e: String(e || 1)
    });
    if (opts?.title) qs.set('title', String(opts.title).slice(0, 120));
    if (origLang) qs.set('origLang', origLang);
    const res = await fetchWithTimeout(`/api/hindi-stream?${qs.toString()}`, {}, 9500);
    if (!res.ok) throw new Error(`HindiHub HTTP ${res.status}`);
    const data = await res.json();
    const hydrated = data?.ok ? hydrateServerFastBundle(data.bundle) : null;
    if (!hydrated?.sources?.length) throw new Error('HindiHub stream empty');
    return hydrated;
  }

  if (provider === 'turso') {
    const qs = new URLSearchParams({
      provider: 'turso',
      type: mediaType === 'tv' ? 'tv' : 'movie',
      id: String(tmdbId || ''),
      s: String(s || 1),
      e: String(e || 1)
    });
    if (opts?.title) qs.set('title', String(opts.title).slice(0, 120));
    if (opts?.year) qs.set('year', String(opts.year).slice(0, 8));
    if (origLang) qs.set('origLang', origLang);
    if (opts?.bypassCache) qs.set('bypass', '1');

    // 1. Try server-warmed & proxied Turso bundle first
    try {
      const res = await fetchWithTimeout(`/api/backup-stream?${qs.toString()}`, {}, 7500);
      if (res.ok) {
        const data = await res.json();
        const hydrated = data?.ok ? hydrateServerFastBundle(data.bundle) : null;
        if (hydrated?.sources?.length) return hydrated;
      }
    } catch {}

    // 2. Client-side regional fallback (for Bangladesh/India IP-bound CDNs like MovieBox/NetMirror imported via Extension)
    const rawRes = await fetchWithTimeout(`/api/turso-stream?${qs.toString()}`, {}, 6500);
    if (!rawRes.ok) throw new Error(`Turso stream HTTP ${rawRes.status}`);
    const rawData = await rawRes.json();
    const list = Array.isArray(rawData?.streams) ? rawData.streams : [];
    const playable = list.filter(st => {
      const u = String(st?.url || '').trim();
      if (!u || !/^https?:\/\//i.test(u) || st.isEmbed || st.format === 'embed') return false;
      if (/\.(mkv|mpd|zip|rar|7z)(\?|$)/i.test(u)) return false;
      if (st.provider === '4khdhub' || /pixeldrain\.(dev|com)\/api\/file\//i.test(u)) return false;
      return true;
    });
    if (!playable.length) throw new Error('Turso stream empty');
    const sources = playable.slice(0, 5).map((st, idx) => {
      const isDirectMp4 = st.format === 'mp4' || st.type === 'mp4' || /\.(mp4|webm)(\?|$)/i.test(st.url);
      const desc = buildCandidateDescriptor(st.url, st.headers || {}, isDirectMp4 ? 'mp4' : 'hls');
      if (!desc) return null;
      // Avoid raw browser XHR to known no-CORS / referer-locked CDNs (always use /api/hls-proxy for them)
      const isNoCorsHost = /streamrip\.fun|fcxmb\.com|hscow\.com|cursed\.st|ngcloud\.app|zephyrine\.top/i.test(st.url);
      if (desc.isHls && !isNoCorsHost && !desc.candidates.includes(st.url)) {
        desc.candidates = [...desc.candidates, st.url];
      } else if (!desc.isHls && !isNoCorsHost) {
        desc.candidates = [st.url, ...desc.candidates.filter(u => u !== st.url)];
      }
      const normLang = normalizeTrackLanguage(st.language || st.audio || (st.isHindi ? 'Hindi' : ''), origLang, idx === 0 && rawData.has_hindi ? 'Hindi' : 'Original');
      return {
        ...desc,
        quality: st.quality || rawData.primary_quality || '1080p HD',
        language: normLang,
        label: st.label || (st.provider ? `${normLang} (${st.provider})` : normLang)
      };
    }).filter(Boolean);
    const subs = Array.isArray(rawData.subtitles)
      ? rawData.subtitles.filter(x => x && x.url).map(x => ({
          label: formatSubLangLabel(x.label || x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          source: x.source || ''
        }))
      : [];
    const provTag = rawData.primary_provider ? String(rawData.primary_provider).toUpperCase() : 'STUDIO';
    return verifyProviderBundle({
      provider: 'turso',
      providerLabel: rawData.has_hindi ? `NOVA Cloud (${provTag} • Hindi/HD)` : `NOVA Cloud (${provTag} • HD)`,
      hasHindi: Boolean(rawData.has_hindi),
      hasEnglish: Boolean(rawData.has_english),
      sources,
      subtitles: subs
    });
  }

  if (['vidrock', 'castle', 'anikage', 'animesalt'].includes(provider)) {
    const qs = new URLSearchParams({
      provider,
      type: mediaType === 'tv' ? 'tv' : 'movie',
      id: String(tmdbId || ''),
      s: String(s || 1),
      e: String(e || 1)
    });
    if (opts?.title) qs.set('title', String(opts.title).slice(0, 120));
    if (opts?.year) qs.set('year', String(opts.year).slice(0, 8));
    if (origLang) qs.set('origLang', origLang);
    const res = await fetchWithTimeout(`/api/backup-stream?${qs.toString()}`, {}, 9500);
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}`);
    const data = await res.json();
    const hydrated = data?.ok ? hydrateServerFastBundle(data.bundle) : null;
    if (!hydrated?.sources?.length) throw new Error(`${provider} stream empty`);
    return hydrated;
  }

  if (provider === 'moviebox') {
    // Experimental BD/Asia Browser-Side CORS Fallback:
    // MovieBox H5 allows direct CORS from novaplay.cloud.run so users in BD/India/Asia can resolve streams from their own IP!
    const rawTitle = String(opts?.title || '').trim();
    if (!rawTitle) throw new Error('MovieBox missing title');
    const isTv = mediaType === 'tv';
    const stripTagRe = /\b(hindi|english|dual\s*audio|dubbed|subbed|4k|1080p|720p|extended|uncut)\b/gi;
    const norm = (str) => String(str || '').toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(stripTagRe, ' ').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
    const targetNorm = norm(rawTitle);
    const targetYear = Number(String(opts?.year || '').slice(0, 4)) || 0;
    const hosts = ['https://h5.aoneroom.com', 'https://movieboxapp.in'];
    let matchedItems = [];
    let activeHost = hosts[0];

    for (const host of hosts) {
      try {
        const sr = await fetchWithTimeout(`${host}/wefeed-h5-bff/web/subject/search`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'x-client-info': '{"timezone":"Asia/Dhaka"}'
          },
          body: JSON.stringify({ keyword: rawTitle, page: 1, perPage: 12, subjectType: isTv ? 2 : 1 })
        }, 5500);
        if (!sr.ok) continue;
        const sj = await sr.json();
        const items = Array.isArray(sj?.data?.items) ? sj.data.items : [];
        if (items.length > 0) {
          activeHost = host;
          matchedItems = items.filter(it => {
            if (!it?.subjectId) return false;
            const tn = norm(it.title || '');
            if (!tn || !targetNorm) return false;
            const itemYear = Number(String(it.releaseDate || '').slice(0, 4)) || 0;
            if (!isTv && targetYear && itemYear && Math.abs(itemYear - targetYear) > 1) return false;
            if (tn === targetNorm) return true;
            const cTokens = tn.split(' ').filter(Boolean);
            const tTokens = targetNorm.split(' ').filter(Boolean);
            if (tTokens.length < 2 || cTokens.length !== tTokens.length) return false;
            return tTokens.every(w => cTokens.includes(w));
          });
          break;
        }
      } catch {}
    }

    if (!matchedItems.length) throw new Error('MovieBox no regional match');
    const hindiItem = matchedItems.find(it => /hindi/i.test(String(it.title || '')));
    const origItem = matchedItems.find(it => !/hindi|tamil|telugu|kannada|malayalam/i.test(String(it.title || '')) && (!targetYear || String(it.releaseDate || '').startsWith(String(targetYear)))) || matchedItems[0];
    const picks = [hindiItem, origItem].filter((x, i, a) => x && a.findIndex(y => y?.subjectId === x.subjectId) === i);

    const sources = [];
    for (const it of picks) {
      try {
        const pr = await fetchWithTimeout(
          `${activeHost}/wefeed-h5-bff/web/subject/play?subjectId=${encodeURIComponent(it.subjectId)}&se=${isTv ? s : 0}&ep=${isTv ? e : 0}`,
          { headers: { Accept: 'application/json', 'x-client-info': '{"timezone":"Asia/Dhaka"}' } },
          5500
        );
        if (!pr.ok) continue;
        const pj = await pr.json();
        const rawStreams = Array.isArray(pj?.data?.streams) ? pj.data.streams : [];
        // Keep browser-playable HLS (.m3u8) or MP4 (.mp4) only (skip DASH .mpd / .mkv)
        const playable = rawStreams
          .filter(st => st?.url && /^https?:\/\//i.test(st.url) && !/\.(mpd|mkv)(\?|$)/i.test(st.url))
          .sort((a, b) => (parseInt(String(b.resolutions || b.resolution || '0'), 10) || 0) - (parseInt(String(a.resolutions || a.resolution || '0'), 10) || 0));
        const top = playable[0];
        if (!top?.url) continue;
        const isHi = /hindi/i.test(String(it.title || '')) || origLang === 'hi';
        const isHls = /\.m3u8(\?|$)/i.test(top.url) || String(top.format || '').toUpperCase() === 'HLS';
        const mbHdrs = { Referer: `${activeHost}/`, Origin: activeHost };
        const desc = buildCandidateDescriptor(top.url, mbHdrs, isHls ? 'hls' : 'mp4');
        sources.push({
          ...desc,
          quality: top.resolutions ? `${top.resolutions}p` : '1080p HD',
          language: isHi ? 'Hindi' : (origLang === 'en' ? 'English' : 'Original'),
          label: isHi ? 'Hindi' : (origLang === 'en' ? 'English' : 'Original')
        });
      } catch {}
    }

    if (!sources.length) throw new Error('MovieBox play empty');
    return verifyProviderBundle({
      provider: 'moviebox',
      providerLabel: 'NOVA MovieBox (Asia Direct)',
      hasHindi: sources.some(x => x.language === 'Hindi'),
      hasEnglish: sources.some(x => x.language === 'English'),
      sources,
      subtitles: []
    });
  }

  throw new Error(`Unknown direct provider: ${provider}`);
}

function bundleHasHindiTrack(bundle, origLang = '') {
  if (!bundle?.sources?.length) return false;
  if (bundle.hasHindi === true) return true;
  if (bundle.sources.some(s => /hindi|\bhi\b/i.test(String(s.language || s.label || '')))) return true;
  return origLang === 'hi';
}

function hydrateServerFastBundle(rawBundle) {
  if (!rawBundle || !Array.isArray(rawBundle.sources) || !rawBundle.sources.length) return null;
  const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost:8095';
  const hydratedSources = rawBundle.sources
    .filter(s => s && s.url)
    .map((src) => {
      const absUrl = /^https?:\/\//i.test(src.url) ? src.url : new URL(src.url, origin).href;
      const absFallback = src.fallbackUrl
        ? (/^https?:\/\//i.test(src.fallbackUrl) ? src.fallbackUrl : new URL(src.fallbackUrl, origin).href)
        : absUrl;
      let inlineM3u8Text = src.inlineM3u8Text;
      if (src.isHls && inlineM3u8Text && typeof inlineM3u8Text === 'string') {
        try {
          inlineM3u8Text = absolutizeM3u8Text(inlineM3u8Text, absUrl).text;
        } catch {}
      }
      return {
        ...src,
        url: absUrl,
        fallbackUrl: absFallback,
        inlineM3u8Text
      };
    });
  if (!hydratedSources.length) return null;
  return {
    ...rawBundle,
    sources: hydratedSources,
    subtitles: Array.isArray(rawBundle.subtitles) ? rawBundle.subtitles : []
  };
}

export async function resolveNovaCustomStream(provider, mediaType, tmdbId, s = 1, e = 1, meta = {}) {
  const titleKey = makeTitleKey(mediaType, tmdbId, s, e);
  const cacheKey = `${provider}:${titleKey}`;
  if (meta?.bypassCache) {
    clearStreamCacheForTitle(mediaType, tmdbId, s, e);
  } else {
    const cached = directStreamMemCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts < 4 * 60 * 1000)) {
      return cached.data;
    }
  }

  // Specific direct server chosen by user -> resolve & pre-verify THAT exact provider cleanly
  if (provider !== 'auto') {
    emitStreamSwitchEvent({ type: 'probe', titleKey, provider });
    const res = await resolveSingleDirectProvider(provider, mediaType, tmdbId, s, e, meta).catch((err) => {
      emitStreamSwitchEvent({ type: 'fail', titleKey, provider });
      throw err;
    });
    if (res?.sources?.length) {
      markProviderOk(provider);
      directStreamMemCache.set(cacheKey, { ts: Date.now(), data: res });
      recordVerifiedBackupBundle(titleKey, res);
      emitStreamSwitchEvent({ type: 'match', titleKey, provider: res.provider || provider, bundle: res, failedProviders: [] });
      return res;
    }
    emitStreamSwitchEvent({ type: 'fail', titleKey, provider });
    throw new Error(`No verified stream on ${provider}`);
  }

  // ==================== SINGLE-HOP SERVER FAST-STREAM (REUSES POSTER PRE-WARM + RAM SEG CACHE) ====================
  try {
    const fastQs = new URLSearchParams({
      type: mediaType === 'tv' ? 'tv' : 'movie',
      id: String(tmdbId || ''),
      s: String(s || 1),
      e: String(e || 1)
    });
    if (meta?.title) fastQs.set('title', String(meta.title).slice(0, 120));
    if (meta?.year) fastQs.set('year', String(meta.year).slice(0, 8));
    if (meta?.origLang) fastQs.set('origLang', String(meta.origLang).slice(0, 10));
    if (meta?.isAnime) fastQs.set('isAnime', '1');
    if (meta?.isAnimation) fastQs.set('isAnimation', '1');
    if (meta?.bypassCache) fastQs.set('bypass', '1');

    const fastRes = await fetchWithTimeout(`/api/fast-stream?${fastQs.toString()}`, {}, 11500);
    if (fastRes.ok) {
      const fastData = await fastRes.json();
      const hydratedMain = fastData?.ok ? hydrateServerFastBundle(fastData.bundle) : null;
      if (hydratedMain) {
        if (fastData.hint) {
          catalogHintMemCache.set(`${mediaType}:${tmdbId}`, { ts: Date.now(), data: fastData.hint });
        }
        markProviderOk(hydratedMain.provider);
        directStreamMemCache.set(cacheKey, { ts: Date.now(), data: hydratedMain });
        directStreamMemCache.set(`${hydratedMain.provider}:${titleKey}`, { ts: Date.now(), data: hydratedMain });
        recordVerifiedBackupBundle(titleKey, hydratedMain);

        if (Array.isArray(fastData.backups)) {
          fastData.backups.forEach((b) => {
            const hb = hydrateServerFastBundle(b);
            if (hb) {
              markProviderOk(hb.provider);
              directStreamMemCache.set(`${hb.provider}:${titleKey}`, { ts: Date.now(), data: hb });
              recordVerifiedBackupBundle(titleKey, hb);
            }
          });
        }
        emitStreamSwitchEvent({
          type: 'match',
          titleKey,
          provider: hydratedMain.provider,
          bundle: hydratedMain,
          failedProviders: Array.isArray(fastData.failedProviders) ? fastData.failedProviders : []
        });
        return hydratedMain;
      }
    }
  } catch {}

  // ==================== FALLBACK: CLIENT-SIDE MULTI-ENGINE RESOLVER ====================
  const origLang = String(meta?.origLang || '').toLowerCase();
  const hint = await fetchCatalogHintQuick(mediaType, tmdbId);
  const srvHealth = hint?.providerHealth || {};
  const knownProviders = Array.isArray(hint?.providers) ? hint.providers : [];

  const selfHealIfNeeded = (provName) => {
    if (!provName || !hint?.found) return;
    if (!knownProviders.includes(provName) || hint.isTemporarilyDown) {
      fetch(`/api/verified-catalog/mark-alive?type=${encodeURIComponent(mediaType)}&id=${encodeURIComponent(tmdbId)}&provider=${encodeURIComponent(provName)}`)
        .catch(() => {});
    }
  };

  const wrapAndRecord = (provName, opts = {}) => {
    emitStreamSwitchEvent({ type: 'probe', titleKey, provider: provName });
    return resolveSingleDirectProvider(provName, mediaType, tmdbId, s, e, opts)
      .then((bundle) => {
        markProviderOk(provName);
        directStreamMemCache.set(`${provName}:${titleKey}`, { ts: Date.now(), data: bundle });
        recordVerifiedBackupBundle(titleKey, bundle);
        selfHealIfNeeded(provName);
        emitStreamSwitchEvent({ type: 'match', titleKey, provider: bundle.provider || provName, bundle, failedProviders: [] });
        return bundle;
      })
      .catch((err) => {
        markProviderFail(provName);
        emitStreamSwitchEvent({ type: 'fail', titleKey, provider: provName });
        throw err;
      });
  };

  // Skip server-confirmed dead engines on Pass 1 so hanging sockets NEVER clog iOS Safari's connection pool!
  const skipVega = !meta?.bypassCache && (srvHealth.vegaplay === false || isProviderRecentlyDown('vegaplay'));
  const skipVidrock = !meta?.bypassCache && (srvHealth.vidrock === false || isProviderRecentlyDown('vidrock'));
  const skipCastle = !meta?.bypassCache && (srvHealth.castle === false || isProviderRecentlyDown('castle'));
  const skipDelta = !meta?.bypassCache && (srvHealth.delta === false || isProviderRecentlyDown('delta'));
  const skipGama = !meta?.bypassCache && (srvHealth.gama === false || isProviderRecentlyDown('gama'));

  const tursoTask = wrapAndRecord('turso', meta);
  const vegaTask = skipVega ? Promise.reject(new Error('VegaPlay temporarily down')) : wrapAndRecord('vegaplay', meta);
  const vidrockTask = skipVidrock ? Promise.reject(new Error('VidRock temporarily down')) : wrapAndRecord('vidrock', meta);
  const castleTask = skipCastle ? Promise.reject(new Error('Castle temporarily down')) : wrapAndRecord('castle', meta);
  const deltaTask = skipDelta ? Promise.reject(new Error('AllMovies temporarily down')) : wrapAndRecord('delta', { ...meta, noFallback: true });
  const gamaTask = skipGama ? Promise.reject(new Error('VidZee temporarily down')) : wrapAndRecord('gama', meta);
  const betaTask = wrapAndRecord('beta', meta);
  const lamdaTask = wrapAndRecord('lamda', meta);
  const isAnimeOrAnim = Boolean(meta?.isAnime || meta?.isAnimation);
  const animeTask = isAnimeOrAnim ? wrapAndRecord('anime', meta) : null;
  const anikageTask = isAnimeOrAnim ? wrapAndRecord('anikage', meta) : null;
  const animesaltTask = isAnimeOrAnim ? wrapAndRecord('animesalt', meta) : null;

  const allTasks = [
    tursoTask, vegaTask, vidrockTask, castleTask, deltaTask, gamaTask, betaTask, lamdaTask,
    ...(animeTask ? [animeTask] : []),
    ...(anikageTask ? [anikageTask] : []),
    ...(animesaltTask ? [animesaltTask] : [])
  ];
  allTasks.forEach(p => p.catch(() => {}));

  try {
    const tursoWinner = await tursoTask;
    if (tursoWinner?.sources?.length) {
      directStreamMemCache.set(cacheKey, { ts: Date.now(), data: tursoWinner });
      return tursoWinner;
    }
  } catch {}

  // Fast HLS pool
  const fastHlsRace = Promise.any([
    vidrockTask, betaTask, lamdaTask, castleTask,
    ...(animeTask ? [animeTask] : []),
    ...(anikageTask ? [anikageTask] : [])
  ]);
  fastHlsRace.catch(() => {});

  // Anime titles: race HiAnime + AniKage + AnimeSalt + VegaPlay + VidRock + FlixHQ + VOE
  if (meta?.isAnime && (animeTask || anikageTask || animesaltTask)) {
    try {
      const animeWinner = await Promise.any([
        ...(animeTask ? [animeTask] : []),
        ...(anikageTask ? [anikageTask] : []),
        ...(animesaltTask ? [animesaltTask] : []),
        vegaTask, vidrockTask, betaTask, lamdaTask, deltaTask
      ]);
      if (animeWinner?.sources?.length) {
        directStreamMemCache.set(cacheKey, { ts: Date.now(), data: animeWinner });
        return animeWinner;
      }
    } catch {}
  } else {
    const legacyHindiDown = (skipDelta || srvHealth.delta === false || isProviderRecentlyDown('delta')) &&
      (skipGama || srvHealth.gama === false || isProviderRecentlyDown('gama'));
    const catalogSaysNoHindi = Boolean(hint?.found && !hint.hasHindi && origLang !== 'hi');
    const shouldWaitForHindi = !skipVega || !skipVidrock || !skipCastle || (!legacyHindiDown && !catalogSaysNoHindi);

    if (shouldWaitForHindi) {
      const onlyIfHindi = (task) =>
        task.then((bundle) => {
          if (bundleHasHindiTrack(bundle, origLang)) return bundle;
          throw new Error('No Hindi track');
        });

      const hindiRace = Promise.any([
        onlyIfHindi(vegaTask),
        onlyIfHindi(vidrockTask),
        onlyIfHindi(castleTask),
        onlyIfHindi(deltaTask),
        onlyIfHindi(gamaTask)
      ]);
      hindiRace.catch(() => {});

      const graceMs = origLang === 'hi' ? 4000 : 2800;
      try {
        const hindiWinner = await new Promise((resolve, reject) => {
          let settled = false;
          let graceTimer = null;
          const done = (ok, val) => {
            if (settled) return;
            settled = true;
            if (graceTimer) clearTimeout(graceTimer);
            ok ? resolve(val) : reject(val);
          };
          hindiRace.then(b => done(true, b)).catch(err => done(false, err));
          // Start short grace cap as soon as ANY fast stream is ready to play
          fastHlsRace.then(() => {
            if (settled) return;
            graceTimer = setTimeout(() => done(false, new Error('Hindi wait cap reached')), graceMs);
          }).catch(() => {});
        });

        if (hindiWinner?.sources?.length) {
          directStreamMemCache.set(cacheKey, { ts: Date.now(), data: hindiWinner });
          return hindiWinner;
        }
      } catch {}
    }
  }

  // Tier 2: Fastest verified 4K/1080p HLS (VegaPlay, VidRock, Castle, FlixHQ, VOE, AllMovies, or Anime)
  try {
    const hlsTasks = [
      vegaTask, vidrockTask, castleTask, betaTask, lamdaTask, deltaTask,
      ...(animeTask ? [animeTask] : []),
      ...(anikageTask ? [anikageTask] : []),
      ...(animesaltTask ? [animesaltTask] : [])
    ];
    const tier2Winner = await Promise.any(hlsTasks);
    if (tier2Winner?.sources?.length) {
      directStreamMemCache.set(cacheKey, { ts: Date.now(), data: tier2Winner });
      return tier2Winner;
    }
  } catch {}

  // Tier 3: Verified VidZee fallback (English / Direct MP4)
  try {
    const verifiedDirect = await gamaTask;
    if (verifiedDirect?.sources?.length) {
      directStreamMemCache.set(cacheKey, { ts: Date.now(), data: verifiedDirect });
      return verifiedDirect;
    }
  } catch {}

  // Tier 4: Experimental Browser-Side MovieBox H5 Fallback (runs directly from BD/India/Asia visitor IP via CORS!)
  if (meta?.title && !isProviderRecentlyDown('moviebox')) {
    try {
      const mbBundle = await wrapAndRecord('moviebox', meta);
      if (mbBundle?.sources?.length) {
        directStreamMemCache.set(cacheKey, { ts: Date.now(), data: mbBundle });
        return mbBundle;
      }
    } catch {}
  }

  const exhaustedErr = new Error('All direct custom player engines unavailable for this title');
  exhaustedErr.allDirectExhausted = true;
  throw exhaustedErr;
}

const tmdbMemCache = new Map();

export async function tmdbFetch(endpoint, params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  });
  const cacheKey = `${CACHE_PREFIX}${endpoint}?${qs.toString()}`;

  const memHit = tmdbMemCache.get(cacheKey);
  if (memHit && Date.now() - memHit.ts < CACHE_TTL) {
    return memHit.data;
  }

  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && Date.now() - parsed.ts < CACHE_TTL) {
        tmdbMemCache.set(cacheKey, parsed);
        return parsed.data;
      }
    }
  } catch {}

  let lastErr = null;
  for (const key of TMDB_KEYS) {
    try {
      const reqParams = new URLSearchParams(qs);
      reqParams.set('api_key', key);
      const res = await fetch(`${TMDB_BASE}${endpoint}?${reqParams.toString()}`);
      if (!res.ok) {
        lastErr = new Error(`TMDB HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const entry = { ts: Date.now(), data };
      if (tmdbMemCache.size > 600) tmdbMemCache.clear();
      tmdbMemCache.set(cacheKey, entry);
      try {
        sessionStorage.setItem(cacheKey, JSON.stringify(entry));
      } catch {}
      return data;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('TMDB request failed');
}

// Convert raw TMDB Movie or TV item into NOVA PLAY v158's exact video row schema
export function tmdbToNovaVideoRow(raw, forcedType = null, extraTags = [], isFeatured = false) {
  if (!raw || !raw.id) return null;
  const mediaType = forcedType || raw.media_type || (raw.first_air_date || raw.name ? 'tv' : 'movie');
  if (mediaType === 'person') return null;
  if (!raw.poster_path && !raw.backdrop_path) return null;

  const vid = encodeVirtualId(mediaType, raw.id);
  const title = raw.title || raw.name || raw.original_title || raw.original_name || 'Untitled';
  const dateStr = raw.release_date || raw.first_air_date || '';
  const year = dateStr ? dateStr.slice(0, 4) : String(new Date().getFullYear());
  const isFuture = dateStr ? new Date(dateStr) > new Date() : false;

  const genreIds = Array.isArray(raw.genre_ids)
    ? raw.genre_ids
    : Array.isArray(raw.genres)
      ? raw.genres.map(g => g.id)
      : [];

  const tokens = [mediaType === 'tv' ? 'TV Web Series' : 'Movies'];
  if (mediaType === 'tv') tokens.push('Tv & Web Series');

  const lang = (raw.original_language || 'en').toLowerCase();
  const isAnime = genreIds.includes(16) && (lang === 'ja' || lang === 'zh');

  if (isAnime) {
    tokens.push('Anime', 'Japanese & Chinese', 'Animation & Cartoon Movies', 'Dual Audio');
  } else if (lang === 'bn') {
    tokens.push('Bangla', 'Bengali');
  } else if (lang === 'hi') {
    tokens.push('Bollywood', 'Bollywood Hindi', 'Hindi Dubbed', 'Dual Audio');
  } else if (lang === 'ta') {
    tokens.push('Tamil', 'Hindi Dubbed', 'Dual Audio');
  } else if (lang === 'te') {
    tokens.push('Telugu', 'Hindi Dubbed', 'Dual Audio');
  } else if (lang === 'ml') {
    tokens.push('Malayalam', 'Dual Audio');
  } else if (lang === 'kn') {
    tokens.push('Kannada', 'Dual Audio');
  } else if (lang === 'ko') {
    tokens.push('Korean', 'Dual Audio');
  } else if (lang === 'ja' || lang === 'zh') {
    tokens.push('Japanese & Chinese');
  } else if (lang === 'tr') {
    tokens.push('Turkish');
  } else if (lang === 'es') {
    tokens.push('Spanish');
  } else if (lang === 'ur') {
    tokens.push('Pakistani Movies');
  } else {
    tokens.push('Hollywood', 'English (Hollywood)', 'Dual Audio');
  }

  if (genreIds.includes(16)) {
    tokens.push('Animation & Cartoon Movies');
  }

  genreIds.forEach(gid => {
    if (GENRE_MAP[gid]) tokens.push(GENRE_MAP[gid]);
  });

  extraTags.forEach(t => { if (t) tokens.push(t); });
  tokens.push(`year:${year}`, 'quality:4K UHD');

  const uniqueTokens = [...new Set(tokens)];
  let customBadge = mediaType === 'tv' ? 'SERIES • 4K' : '4K STREAM';
  if (isAnime) customBadge = 'ANIME';
  else if (lang === 'hi') customBadge = 'HINDI 4K';
  else if (lang === 'ko') customBadge = 'K-DRAMA';
  else if (['ta', 'te', 'ml', 'kn'].includes(lang)) customBadge = 'DUAL AUDIO';
  else if (lang === 'bn') customBadge = 'BANGLA';

  const slug = novaSlugify(title);
  registerSlugMapping(slug, vid);

  const createdIso = dateStr && !Number.isNaN(new Date(dateStr).getTime())
    ? new Date(dateStr).toISOString()
    : new Date().toISOString();

  return {
    id: vid,
    tmdb_id: Number(raw.id),
    media_type: mediaType,
    title,
    category: uniqueTokens.join(', '),
    description: raw.overview || 'Stream instantly in crystal-clear 4K Ultra HD & 1080p inside NOVA PLAY Custom Player with English/Hindi audio & subtitle support.',
    thumbnail_url: IMG.poster(raw.poster_path || raw.backdrop_path, 'w500'),
    backdrop_url: IMG.backdrop(raw.backdrop_path || raw.poster_path, 'w1280'),
    created_at: createdIso,
    is_featured: Boolean(isFeatured && !isFuture && raw.backdrop_path),
    vote_average: Number(raw.vote_average || 0),
    views_count: Math.round(Number(raw.popularity || 10) * 100),
    visibility: 'visible',
    badge: 'CUSTOM',
    custom_badge: customBadge,
    stream_url: `https://vidnest.fun/${mediaType}/${raw.id}`,
    terabox_url: '',
    drive_file_id: '',
    is_coming_soon: isFuture
  };
}

export function tmdbPersonToActorRow(p) {
  if (!p || !p.id || !p.name) return null;
  const known = p.known_for || p.combined_credits?.cast?.slice(0, 12) || [];
  const langs = known.map(k => k.original_language).filter(Boolean);
  let cat = 'Hollywood';
  if (langs.filter(l => l === 'hi').length >= 2 || langs[0] === 'hi') cat = 'Bollywood';
  else if (langs.includes('ko')) cat = 'Korean';
  else if (langs.includes('ja')) cat = 'Anime';
  else if (langs.some(l => ['ta', 'te', 'ml', 'kn'].includes(l))) cat = 'South Indian';

  const slug = novaSlugify(p.name);
  registerActorSlugMapping(slug, Number(p.id));

  return {
    id: Number(p.id),
    name: p.name,
    photo_url: IMG.profile(p.profile_path, 'w500'),
    biography: p.biography || '',
    gender: p.gender === 1 ? 'female' : 'male',
    category: cat
  };
}

const SLUG_STORAGE_KEY = 'nova_v158_slug_map';
const ACTOR_SLUG_KEY = 'nova_v158_actor_slug_map';

export function registerSlugMapping(slug, virtualId) {
  if (!slug || !virtualId) return;
  try {
    const m = window.__novaSlugMem || (window.__novaSlugMem = JSON.parse(localStorage.getItem(SLUG_STORAGE_KEY) || '{}'));
    if (m[slug] !== virtualId) {
      m[slug] = virtualId;
      const keys = Object.keys(m);
      if (keys.length > 1500) delete m[keys[0]];
      localStorage.setItem(SLUG_STORAGE_KEY, JSON.stringify(m));
    }
  } catch {}
}

export function lookupVirtualIdBySlug(slug) {
  if (!slug) return null;
  try {
    const m = window.__novaSlugMem || JSON.parse(localStorage.getItem(SLUG_STORAGE_KEY) || '{}');
    if (m[slug]) return m[slug];
    const hitKey = Object.keys(m).find(k => k === slug || k.startsWith(slug));
    return hitKey ? m[hitKey] : null;
  } catch {
    return null;
  }
}

export function registerActorSlugMapping(slug, actorId) {
  if (!slug || !actorId) return;
  try {
    const m = window.__novaActorSlugMem || (window.__novaActorSlugMem = JSON.parse(localStorage.getItem(ACTOR_SLUG_KEY) || '{}'));
    if (m[slug] !== actorId) {
      m[slug] = actorId;
      localStorage.setItem(ACTOR_SLUG_KEY, JSON.stringify(m));
    }
  } catch {}
}

export function lookupActorIdBySlug(slug) {
  if (!slug) return null;
  try {
    const m = window.__novaActorSlugMem || JSON.parse(localStorage.getItem(ACTOR_SLUG_KEY) || '{}');
    if (m[slug]) return m[slug];
    const hitKey = Object.keys(m).find(k => k === slug || k.startsWith(slug));
    return hitKey ? m[hitKey] : null;
  } catch {
    return null;
  }
}
