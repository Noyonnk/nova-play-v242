// NOVA PLAY 24/7 Cloud Expired-Token & Dead-Link Auto-Scanner (Turso)
// Zero npm dependencies, Node 18+ compatible.
// Periodically probes `nova_imported_streams` primary URLs and auto-refreshes expired/dead links
// via strict non-Cloudflare server providers (VidRock, Castle, AniKage, AnimeSalt, VegaPlay).

const SCAN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const BLOCKED_STREAM_RE = /aoneroom\.com\/other\/|b164fbfb4347792950bdfbfb563d39d9|80da52722ee7de7a4303290af6783424|index_preview|01_erotic|\.(mkv|mpd|zip|rar|7z)(\?|"|$|%22)/i;
const HTML_ERROR_RE = /<!doctype\s+html|<html[\s>]|just a moment|attention required|cloudflare|access denied|403 forbidden|404 not found|token expired|link expired/i;
const VOLATILE_TOKEN_URL_RE = /[?&](expires|exp|signature|sig|token|keyname|hdnts|hash|auth)=|streamrip\.fun|fcxmb\.com|hscow\.com|ngcloud\.app|zephyrine\.top|imgcdn\.kim/i;

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function isUsableDirectUrl(url) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  if (BLOCKED_STREAM_RE.test(u)) return false;
  return true;
}

// Zero-network Expires= / exp= Unix timestamp extractor (handles seconds, ms, and hdnts=exp=...)
export function extractUrlExpiryEpochSec(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s || !/^https?:\/\//i.test(s)) return 0;
  try {
    const u = new URL(s);
    const keys = ['Expires', 'expires', 'exp', 'e'];
    for (const k of keys) {
      const val = u.searchParams.get(k);
      if (!val || !/^\d{9,14}$/.test(val)) continue;
      let num = Number(val);
      if (num > 1e12) num = Math.floor(num / 1000);
      if (num >= 1600000000 && num <= 2500000000) return num;
    }
    const hdnts = u.searchParams.get('hdnts') || '';
    const hm = hdnts.match(/(?:^|~)exp=(\d{9,13})(?:~|$)/i);
    if (hm) {
      let num = Number(hm[1]);
      if (num > 1e12) num = Math.floor(num / 1000);
      if (num >= 1600000000 && num <= 2500000000) return num;
    }
  } catch {}
  return 0;
}

export function isVolatileTokenUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  return extractUrlExpiryEpochSec(s) > 0 || VOLATILE_TOKEN_URL_RE.test(s);
}

function extractRawSourceFromProxyUrl(rawOrProxyUrl) {
  const s = String(rawOrProxyUrl || '').trim();
  if (!s) return null;
  if (/^\/api\/(hls-proxy|media-proxy|livetv-proxy)\b/i.test(s)) {
    try {
      const u = new URL(s, 'http://localhost');
      const target = String(u.searchParams.get('url') || '').trim();
      if (!isUsableDirectUrl(target)) return null;
      let hdrs = {};
      const hdrJson = u.searchParams.get('headers') || '';
      if (hdrJson) hdrs = safeJsonParse(hdrJson, {}) || {};
      const ref = u.searchParams.get('ref') || '';
      if (ref && !hdrs.Referer && !hdrs.referer) hdrs.Referer = ref;
      return { url: target, headers: sanitizeHeaders(hdrs) };
    } catch {
      return null;
    }
  }
  if (!isUsableDirectUrl(s)) return null;
  return { url: s, headers: {} };
}

function inferFormat(url, declared = '') {
  const d = String(declared || '').toLowerCase();
  if (d === 'hls' || d === 'm3u8') return 'hls';
  if (d === 'mp4' || d === 'webm') return 'mp4';
  if (/\.m3u8(\?|$)|\/hls\/|playlist|master|manifest/i.test(url)) return 'hls';
  if (/\.(mp4|webm)(\?|$)/i.test(url)) return 'mp4';
  return 'hls';
}

function sanitizeHeaders(rawHdrs) {
  const out = {};
  if (!rawHdrs || typeof rawHdrs !== 'object') return out;
  for (const [k, v] of Object.entries(rawHdrs)) {
    const key = String(k || '').trim();
    const val = String(v || '').trim();
    if (!key || !val) continue;
    const lk = key.toLowerCase();
    if (lk === 'referer' || lk === 'origin' || lk === 'user-agent' || lk === 'cookie' || lk === 'authorization') {
      out[key] = val;
    }
  }
  return out;
}

async function readHeadChunk(res, maxBytes = 4096) {
  if (!res?.body) return Buffer.alloc(0);
  const reader = res.body.getReader ? res.body.getReader() : null;
  if (!reader) {
    try {
      const ab = await res.arrayBuffer();
      return Buffer.from(ab.slice(0, maxBytes));
    } catch {
      return Buffer.alloc(0);
    }
  }
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(Buffer.from(value));
      total += value.byteLength || value.length || 0;
    }
  } catch {
    // ignore partial abort errors
  } finally {
    try { await reader.cancel(); } catch {}
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

export async function checkStreamUrlAlive(url, headers = {}, timeoutMs = 7000) {
  const target = String(url || '').trim();
  if (!isUsableDirectUrl(target)) {
    return { alive: false, reason: 'invalid_or_blocked_url' };
  }

  const cleanHdrs = sanitizeHeaders(headers);
  const reqHeaders = {
    'User-Agent': cleanHdrs['User-Agent'] || cleanHdrs['user-agent'] || SCAN_UA,
    Accept: '*/*',
    Range: 'bytes=0-2047'
  };
  const ref = cleanHdrs.Referer || cleanHdrs.referer;
  const orig = cleanHdrs.Origin || cleanHdrs.origin;
  const cookie = cleanHdrs.Cookie || cleanHdrs.cookie;
  if (ref) reqHeaders.Referer = ref;
  if (orig) reqHeaders.Origin = orig;
  if (cookie) reqHeaders.Cookie = cookie;

  const attemptFetch = async (useRange) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const hdrs = { ...reqHeaders };
    if (!useRange) delete hdrs.Range;
    try {
      const res = await fetch(target, {
        method: 'GET',
        headers: hdrs,
        redirect: 'follow',
        signal: ctrl.signal
      });
      return { res, timer };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  };

  let res = null;
  let timer = null;
  try {
    ({ res, timer } = await attemptFetch(true));
    if (res.status === 405 || res.status === 416) {
      try { await res.body?.cancel?.(); } catch {}
      clearTimeout(timer);
      ({ res, timer } = await attemptFetch(false));
    }

    if (res.status < 200 || res.status >= 300) {
      try { await res.body?.cancel?.(); } catch {}
      return { alive: false, status: res.status, reason: `http_${res.status}` };
    }

    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    const cd = String(res.headers.get('content-disposition') || '').toLowerCase();
    if (/\.(mkv|zip|rar|7z|mpd)\b/i.test(cd) || ct.includes('matroska') || ct.includes('zip') || ct.includes('rar')) {
      try { await res.body?.cancel?.(); } catch {}
      return { alive: false, status: res.status, reason: 'unsupported_mkv_or_archive' };
    }

    const chunk = await readHeadChunk(res, 4096);
    const headText = chunk.toString('utf8');
    const trimmedText = headText.replace(/^\uFEFF/, '').trimStart();

    if (ct.includes('text/html') || HTML_ERROR_RE.test(trimmedText.slice(0, 600))) {
      return { alive: false, status: res.status, reason: 'html_or_blocked' };
    }

    // Reject ZIP/RAR/7z archives & Matroska MKV files (e.g. Pixeldrain 4KHDHub downloads)
    if (chunk.length >= 4) {
      if (
        (chunk[0] === 0x50 && chunk[1] === 0x4b && (chunk[2] === 0x03 || chunk[2] === 0x05)) ||
        chunk.subarray(0, 4).toString('ascii') === 'Rar!' ||
        (chunk[0] === 0x37 && chunk[1] === 0x7a && chunk[2] === 0xbc && chunk[3] === 0xaf)
      ) {
        return { alive: false, status: res.status, reason: 'archive_zip_rar' };
      }
      if (chunk[0] === 0x1a && chunk[1] === 0x45 && chunk[2] === 0xdf && chunk[3] === 0xa3) {
        const hdrLower = chunk.subarray(0, 96).toString('latin1').toLowerCase();
        if (!hdrLower.includes('webm') || hdrLower.includes('matroska')) {
          return { alive: false, status: res.status, reason: 'unsupported_mkv_container' };
        }
        return { alive: true, status: res.status, format: 'mp4' };
      }
    }

    const expectsM3u8 = /\.m3u8(\?|$)/i.test(target) || ct.includes('mpegurl');
    if (expectsM3u8) {
      if (!trimmedText.includes('#EXTM3U')) {
        return { alive: false, status: res.status, reason: 'invalid_m3u8' };
      }
      return { alive: true, status: res.status, format: 'hls' };
    }

    if (trimmedText.includes('#EXTM3U')) {
      return { alive: true, status: res.status, format: 'hls' };
    }

    if (chunk.length >= 16) {
      const box = chunk.subarray(4, 8).toString('ascii');
      const isMp4Box = box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'moov' || box === 'mdat' || box === 'wide';
      const isTs = chunk[0] === 0x47;
      if (isMp4Box || isTs) {
        return { alive: true, status: res.status, format: isTs ? 'hls' : 'mp4' };
      }
    }

    if (ct.includes('text/plain') && trimmedText.length < 200) {
      return { alive: false, status: res.status, reason: 'tiny_text_response' };
    }

    return { alive: false, status: res.status, reason: 'unrecognized_media_header' };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'network_error');
    return { alive: false, reason: String(msg).slice(0, 80) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createDeadLinkScanner({
  turso,
  resolveVidRockStream,
  resolveCastleStream,
  resolveAniKageStream,
  resolveAnimeSaltStream,
  resolveHindiMultiAudioStream,
  resolveDesiHindiStream,
  onStreamUpdated = null
} = {}) {
  const enabled = process.env.DEAD_LINK_SCAN_ENABLED !== '0';
  const intervalMinutes = Math.max(10, Number(process.env.DEAD_LINK_SCAN_INTERVAL_MIN || 30) || 30);
  const defaultBatch = Math.max(10, Math.min(300, Number(process.env.DEAD_LINK_SCAN_BATCH || 120) || 120));
  const concurrency = Math.max(1, Math.min(3, Number(process.env.DEAD_LINK_SCAN_CONCURRENCY || 2) || 2));
  const staticRecheckHours = Math.max(2, Math.min(72, Number(process.env.DEAD_LINK_SCAN_STATIC_HOURS || 12) || 12));
  const preemptWindowMin = Math.max(5, Math.min(120, Number(process.env.DEAD_LINK_SCAN_PREEMPT_MIN || 30) || 30));
  const onDemandHealCooldown = new Map(); // stream_key -> ts

  const state = {
    enabled: Boolean(enabled && turso?.configured),
    mode: '3-layer-smart-priority',
    intervalMinutes,
    batchSize: defaultBatch,
    staticRecheckHours,
    preemptWindowMin,
    running: false,
    schedulerStarted: false,
    runCount: 0,
    onDemandHealedTotal: 0,
    lastOnDemandHealAt: null,
    lastRunReason: null,
    lastRunStartedAt: null,
    lastRunFinishedAt: null,
    lastRunDurationMs: 0,
    nextRunAt: null,
    lastStats: {
      totalScanned: 0,
      expiringChecked: 0,
      staticChecked: 0,
      preemptiveRefreshed: 0,
      alive: 0,
      refreshed: 0,
      promoted: 0,
      unresolvable: 0,
      errors: 0
    },
    recentLogs: []
  };

  function pushLog(msg) {
    const entry = `[${new Date().toISOString()}] ${msg}`;
    state.recentLogs.push(entry);
    if (state.recentLogs.length > 40) {
      state.recentLogs.splice(0, state.recentLogs.length - 40);
    }
  }

  function normalizeCandidateStream(st, providerName, origLang = 'en') {
    const url = String(st?.url || '').trim();
    if (!isUsableDirectUrl(url)) return null;
    if (st?.isEmbed || st?.format === 'embed') return null;
    const rawLang = String(st?.language || st?.audio || '').trim();
    const rawLabel = String(st?.label || rawLang || providerName || 'HD').trim();
    const isHindi = Boolean(
      st?.isHindi ||
      /hindi|\bhi\b/i.test(`${rawLang} ${rawLabel}`) ||
      origLang === 'hi'
    );
    const isEnglish = Boolean(
      /english|\ben\b/i.test(`${rawLang} ${rawLabel}`) ||
      origLang === 'en'
    );
    return {
      url,
      format: inferFormat(url, st?.format || st?.type),
      provider: String(st?.provider || providerName || 'server').toLowerCase(),
      quality: String(st?.quality || '1080p HD'),
      language: rawLang || (isHindi ? 'Hindi' : (isEnglish ? 'English' : 'Original')),
      label: rawLabel,
      isHindi,
      headers: sanitizeHeaders(st?.headers || {})
    };
  }

  async function resolveFreshStreamsForRow(row) {
    const mediaType = row.media_type === 'tv' ? 'tv' : 'movie';
    const tmdbId = Number(row.tmdb_id || 0);
    const season = Math.max(1, Number(row.season) || 1);
    const episode = mediaType === 'tv' ? Math.max(1, Number(row.episode) || 1) : 1;
    const title = String(row.title || '').trim();
    const year = String(row.year || '').slice(0, 4);
    const origLang = String(row.orig_lang || 'en').toLowerCase();
    const isAnime = origLang === 'ja';

    const tasks = [];
    if (typeof resolveVidRockStream === 'function') {
      tasks.push({
        name: 'vidrock',
        promise: resolveVidRockStream({ mediaType, tmdbId, season, episode, origLang, timeoutMs: 7000 })
      });
    }
    if (typeof resolveCastleStream === 'function') {
      tasks.push({
        name: 'castle',
        promise: resolveCastleStream({ mediaType, tmdbId, season, episode, title, year, origLang, timeoutMs: 7500 })
      });
    }
    if (isAnime && typeof resolveAniKageStream === 'function') {
      tasks.push({
        name: 'anikage',
        promise: resolveAniKageStream({ mediaType, tmdbId, season, episode, title, timeoutMs: 7500 })
      });
    }
    if (isAnime && typeof resolveAnimeSaltStream === 'function') {
      tasks.push({
        name: 'animesalt',
        promise: resolveAnimeSaltStream({ mediaType, tmdbId, season, episode, title, timeoutMs: 8000 })
      });
    }

    const collected = [];
    const subtitles = [];
    const seenUrls = new Set();
    const seenSubs = new Set();

    const ingestResult = (provName, data) => {
      if (!data?.ok || !Array.isArray(data.sources)) return;
      for (const s of data.sources) {
        const norm = normalizeCandidateStream(s, provName, origLang);
        if (!norm || seenUrls.has(norm.url)) continue;
        seenUrls.add(norm.url);
        collected.push(norm);
      }
      if (Array.isArray(data.subtitles)) {
        for (const sub of data.subtitles) {
          const u = String(sub?.url || '').trim();
          if (!u || seenSubs.has(u)) continue;
          seenSubs.add(u);
          subtitles.push({
            label: String(sub.label || sub.lang || 'English'),
            lang: String(sub.lang || 'en').slice(0, 2).toLowerCase(),
            url: u,
            source: sub.source || provName
          });
        }
      }
    };

    const settled = await Promise.allSettled(tasks.map(t => t.promise));
    settled.forEach((r, idx) => {
      if (r.status === 'fulfilled') ingestResult(tasks[idx].name, r.value);
    });

    const hasHindiYet = collected.some(s => s.isHindi);
    if (
      mediaType === 'movie' &&
      !hasHindiYet &&
      (origLang === 'hi' || Boolean(row.has_hindi) || !collected.length) &&
      typeof resolveDesiHindiStream === 'function'
    ) {
      try {
        const dh = await resolveDesiHindiStream({ mediaType, tmdbId, title, year, origLang, timeoutMs: 7500 });
        ingestResult('desihindi', dh);
      } catch {}
    }

    if (!collected.length && process.env.DEAD_LINK_SCAN_USE_VEGA === '1' && typeof resolveHindiMultiAudioStream === 'function') {
      try {
        const vp = await resolveHindiMultiAudioStream({ mediaType, tmdbId, season, episode, title, timeoutMs: 7000 });
        ingestResult('vegaplay', vp);
      } catch {}
    }

    if (!collected.length) return { streams: [], subtitles: [] };

    const preferHindi = Boolean(row.has_hindi) || origLang === 'hi';
    const scoreStream = (s) => {
      let sc = 0;
      if (preferHindi && s.isHindi) sc += 50;
      else if (s.isHindi) sc += 25;
      if (/4k|2160/i.test(s.quality)) sc += 20;
      else if (/1080/i.test(s.quality)) sc += 15;
      else if (/720/i.test(s.quality)) sc += 8;
      if (s.format === 'hls') sc += 5;
      if (s.provider === 'vidrock') sc += 4;
      if (s.provider === 'castle') sc += 3;
      return sc;
    };
    collected.sort((a, b) => scoreStream(b) - scoreStream(a));

    // Probe top candidates so we only persist live, playable streams
    const verified = [];
    for (const cand of collected.slice(0, 6)) {
      const check = await checkStreamUrlAlive(cand.url, cand.headers, 6500);
      if (check.alive) {
        verified.push({ ...cand, format: check.format || cand.format });
        if (verified.length >= 4) break;
      }
    }

    return { streams: verified, subtitles };
  }

  async function processRow(row, { force = false, stats }) {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const nowIso = new Date(nowMs).toISOString();
    const preemptSec = preemptWindowMin * 60;
    const curUrl = String(row.primary_url || '').trim();
    const storedHeaders = safeJsonParse(row.headers_json, {});
    const storedStreams = safeJsonParse(row.streams_json, []);
    const storedSubs = safeJsonParse(row.subtitles_json, []);
    const label = row.media_type === 'tv'
      ? `${row.title || 'TV'} S${String(row.season || 1).padStart(2, '0')}E${String(row.episode || 1).padStart(2, '0')} [${row.tmdb_id}]`
      : `${row.title || 'Movie'} (${row.year || ''}) [${row.tmdb_id}]`;

    // 1. LAYER 3: Zero-network Expires= pre-check BEFORE sending any HTTP probe!
    let failReason = 'force_refresh';
    if (!force && curUrl) {
      const expSec = extractUrlExpiryEpochSec(curUrl);
      if (expSec > 0 && expSec <= nowSec + preemptSec) {
        failReason = expSec <= nowSec ? 'token_expired_precheck' : 'token_expiring_soon_precheck';
        stats.preemptiveRefreshed++;
      } else {
        const check = await checkStreamUrlAlive(curUrl, storedHeaders, 7000);
        if (check.alive) {
          await turso.query(
            `UPDATE nova_imported_streams SET last_checked_at = ?, status = 'active' WHERE stream_key = ?`,
            [nowIso, row.stream_key],
            6000
          ).catch(() => {});
          stats.alive++;
          return;
        }
        failReason = check.reason || 'dead';
      }
    } else if (!curUrl) {
      failReason = 'empty_primary_url';
    }

    // 2. Before re-resolving externally, check if any non-expiring fallback stream already saved in row.streams is alive
    if (!force && Array.isArray(storedStreams) && storedStreams.length > 1) {
      for (let i = 0; i < storedStreams.length; i++) {
        const cand = storedStreams[i];
        if (!cand?.url || cand.url === curUrl || !isUsableDirectUrl(cand.url)) continue;
        const candExp = extractUrlExpiryEpochSec(cand.url);
        if (candExp > 0 && candExp <= nowSec + preemptSec) continue;
        const candHdrs = (cand.headers && Object.keys(cand.headers).length) ? cand.headers : storedHeaders;
        const check = await checkStreamUrlAlive(cand.url, candHdrs, 6500);
        if (check.alive) {
          const reordered = [cand, ...storedStreams.filter((_, idx) => idx !== i)];
          await turso.query(
            `UPDATE nova_imported_streams
             SET primary_url = ?, primary_format = ?, primary_provider = ?, primary_quality = ?,
                 headers_json = ?, streams_json = ?, status = 'active', last_checked_at = ?, updated_at = ?
             WHERE stream_key = ?`,
            [
              cand.url,
              inferFormat(cand.url, cand.format || cand.type),
              String(cand.provider || row.primary_provider || 'turso'),
              String(cand.quality || row.primary_quality || '1080p HD'),
              JSON.stringify(sanitizeHeaders(candHdrs)),
              JSON.stringify(reordered),
              nowIso,
              nowIso,
              row.stream_key
            ],
            8000
          );
          if (typeof onStreamUpdated === 'function') {
            onStreamUpdated(row.media_type, row.tmdb_id, row.season, row.episode);
          }
          stats.promoted++;
          stats.refreshed++;
          pushLog(`PROMOTED fallback for ${label} (was ${failReason} -> ${cand.provider || 'backup'})`);
          return;
        }
      }
    }

    // 3. Re-resolve fresh direct streams via server providers (VidRock / Castle / AniKage / AnimeSalt)
    const fresh = await resolveFreshStreamsForRow(row);
    if (fresh.streams.length > 0) {
      const primary = fresh.streams[0];
      const mergedSubs = [];
      const seenSubUrls = new Set();
      for (const s of [...fresh.subtitles, ...(Array.isArray(storedSubs) ? storedSubs : [])]) {
        if (!s?.url || seenSubUrls.has(s.url)) continue;
        seenSubUrls.add(s.url);
        mergedSubs.push(s);
      }
      const hasHindi = fresh.streams.some(s => s.isHindi) || String(row.orig_lang || '').toLowerCase() === 'hi';
      const hasEnglish = fresh.streams.some(s => /english|\ben\b/i.test(`${s.language} ${s.label}`)) || String(row.orig_lang || '').toLowerCase() === 'en';

      await turso.query(
        `UPDATE nova_imported_streams
         SET primary_url = ?, primary_format = ?, primary_provider = ?, primary_quality = ?,
             has_hindi = ?, has_english = ?, headers_json = ?, streams_json = ?, subtitles_json = ?,
             status = 'active', last_checked_at = ?, updated_at = ?
         WHERE stream_key = ?`,
        [
          primary.url,
          primary.format,
          primary.provider,
          primary.quality,
          hasHindi ? 1 : 0,
          hasEnglish ? 1 : 0,
          JSON.stringify(primary.headers || {}),
          JSON.stringify(fresh.streams),
          JSON.stringify(mergedSubs),
          nowIso,
          nowIso,
          row.stream_key
        ],
        8000
      );
      if (typeof onStreamUpdated === 'function') {
        onStreamUpdated(row.media_type, row.tmdb_id, row.season, row.episode);
      }
      stats.refreshed++;
      pushLog(`REFRESHED ${label} (was ${failReason} -> ${primary.provider} ${primary.quality}, ${fresh.streams.length} live)`);
      return;
    }

    // 4. Server IP could not find a replacement (e.g. Cloudflare-gated source).
    // Tag as status='needs_browser' (keeps row visible & fallback-playable on site, while surfacing it in the Extension Unresolvable Queue!).
    await turso.query(
      `UPDATE nova_imported_streams SET status = 'needs_browser', last_checked_at = ? WHERE stream_key = ?`,
      [nowIso, row.stream_key],
      6000
    ).catch(() => {});
    stats.unresolvable++;
    pushLog(`NEEDS_BROWSER ${label} (${failReason}; queued for Extension browser-IP refresh)`);
  }

  // LAYER 1: On-Demand Instant AutoHeal (scales to 5,000–500,000+ titles!)
  // Whenever a viewer hits an expired Turso stream and a live fallback succeeds,
  // immediately persist the fresh live URL back into Turso in the background!
  async function healFromLiveBundle({ mediaType, tmdbId, season = 1, episode = 1, bundle, reason = 'on_demand_expired' } = {}) {
    if (!turso?.configured || !bundle?.sources?.length) return false;
    const mType = mediaType === 'tv' ? 'tv' : 'movie';
    const idNum = Number(tmdbId || 0);
    if (!(idNum > 0)) return false;
    const sNum = Math.max(1, Number(season) || 1);
    const eNum = mType === 'tv' ? Math.max(1, Number(episode) || 1) : 1;
    const streamKey = `${mType}:${idNum}:${sNum}:${eNum}`;

    // 5-min per-title write cooldown so concurrent viewers only heal Turso once
    const nowMs = Date.now();
    const lastTs = onDemandHealCooldown.get(streamKey) || 0;
    if (nowMs - lastTs < 5 * 60 * 1000) return false;
    if (onDemandHealCooldown.size > 500) {
      const oldest = onDemandHealCooldown.keys().next().value;
      if (oldest) onDemandHealCooldown.delete(oldest);
    }
    onDemandHealCooldown.set(streamKey, nowMs);

    try {
      await turso.initSchema();
      // Only heal titles that ALREADY exist in nova_imported_streams (never auto-insert unimported titles)
      const existingRes = await turso.query(
        `SELECT stream_key, title, orig_lang, subtitles_json FROM nova_imported_streams WHERE stream_key = ? LIMIT 1`,
        [streamKey],
        5000
      );
      const existing = existingRes?.rows?.[0];
      if (!existing) return false;

      const origLang = String(existing.orig_lang || 'en').toLowerCase();
      const nowSec = Math.floor(nowMs / 1000);
      const freshStreams = [];
      const seenUrls = new Set();
      for (const s of bundle.sources) {
        const extracted = extractRawSourceFromProxyUrl(s?.url || '');
        if (!extracted || seenUrls.has(extracted.url)) continue;
        const expSec = extractUrlExpiryEpochSec(extracted.url);
        if (expSec > 0 && expSec <= nowSec + 300) continue;
        seenUrls.add(extracted.url);
        const rawLang = String(s.language || s.label || '').trim();
        const isHindi = /hindi|\bhi\b/i.test(rawLang) || origLang === 'hi';
        freshStreams.push({
          url: extracted.url,
          format: inferFormat(extracted.url, s.isHls ? 'hls' : 'mp4'),
          provider: String(bundle.provider || 'server').toLowerCase(),
          quality: String(s.quality || '1080p HD'),
          language: rawLang || (isHindi ? 'Hindi' : 'Original'),
          label: String(s.label || rawLang || bundle.provider || 'HD'),
          isHindi,
          headers: extracted.headers || {}
        });
        if (freshStreams.length >= 4) break;
      }
      if (!freshStreams.length) return false;

      const storedSubs = safeJsonParse(existing.subtitles_json, []);
      const mergedSubs = [];
      const seenSubs = new Set();
      for (const sub of [...(Array.isArray(bundle.subtitles) ? bundle.subtitles : []), ...(Array.isArray(storedSubs) ? storedSubs : [])]) {
        if (!sub?.url || seenSubs.has(sub.url)) continue;
        seenSubs.add(sub.url);
        mergedSubs.push({
          label: String(sub.label || sub.lang || 'English'),
          lang: String(sub.lang || 'en').slice(0, 2).toLowerCase(),
          url: sub.url,
          source: sub.source || bundle.provider || ''
        });
      }

      const primary = freshStreams[0];
      const hasHindi = freshStreams.some(s => s.isHindi) || origLang === 'hi';
      const hasEnglish = freshStreams.some(s => /english|\ben\b/i.test(`${s.language} ${s.label}`)) || origLang === 'en';
      const nowIso = new Date(nowMs).toISOString();

      await turso.query(
        `UPDATE nova_imported_streams
         SET primary_url = ?, primary_format = ?, primary_provider = ?, primary_quality = ?,
             has_hindi = ?, has_english = ?, headers_json = ?, streams_json = ?, subtitles_json = ?,
             status = 'active', last_checked_at = ?, updated_at = ?
         WHERE stream_key = ?`,
        [
          primary.url,
          primary.format,
          primary.provider,
          primary.quality,
          hasHindi ? 1 : 0,
          hasEnglish ? 1 : 0,
          JSON.stringify(primary.headers || {}),
          JSON.stringify(freshStreams),
          JSON.stringify(mergedSubs),
          nowIso,
          nowIso,
          streamKey
        ],
        8000
      );

      if (typeof onStreamUpdated === 'function') {
        onStreamUpdated(mType, idNum, sNum, eNum);
      }
      state.onDemandHealedTotal++;
      state.lastOnDemandHealAt = nowIso;
      pushLog(`ON-DEMAND HEALED ${existing.title || streamKey} [${streamKey}] (${reason} -> ${primary.provider}, ${freshStreams.length} live)`);
      console.log(`[NOVA AutoHeal] On-demand healed ${streamKey} via ${primary.provider}`);
      return true;
    } catch (err) {
      pushLog(`ON-DEMAND HEAL ERR on ${streamKey}: ${err?.message || err}`);
      return false;
    }
  }

  // LAYER 2: Smart 2-Tier Token-Priority Batch Scanner
  // Tier 1 (Priority): Signed / Expiring / Volatile URLs scanned every cycle (sorted earliest expiry first!).
  // Tier 2 (Backfill): Static long-lived URLs (e.g. vedge.cursed.st) checked once every `staticRecheckHours` (12h).
  const SELECT_STREAM_COLS = `
    stream_key, media_type, tmdb_id, imdb_id, season, episode, title, year, orig_lang,
    primary_url, primary_format, primary_provider, primary_quality,
    has_hindi, has_english, headers_json, streams_json, subtitles_json,
    status, last_checked_at, updated_at
  `;
  const VOLATILE_SQL_PREDICATE = `(
    primary_url LIKE '%Expires=%' OR primary_url LIKE '%expires=%' OR primary_url LIKE '%exp=%'
    OR primary_url LIKE '%Signature=%' OR primary_url LIKE '%sig=%' OR primary_url LIKE '%token=%'
    OR primary_url LIKE '%KeyName=%' OR primary_url LIKE '%hdnts=%'
    OR primary_url LIKE '%streamrip.fun%' OR primary_url LIKE '%fcxmb.com%'
    OR primary_url LIKE '%hscow.com%' OR primary_url LIKE '%ngcloud.app%'
    OR primary_url LIKE '%zephyrine.top%' OR primary_url LIKE '%imgcdn.kim%'
  )`;

  async function runScan({ force = false, limit = defaultBatch, reason = 'scheduled' } = {}) {
    if (!turso?.configured) {
      return { ok: false, skipped: true, reason: 'turso_not_configured' };
    }
    if (state.running) {
      return { ok: true, skipped: true, reason: 'already_running', status: getStatus() };
    }

    state.running = true;
    state.lastRunReason = reason;
    state.lastRunStartedAt = new Date().toISOString();
    const t0 = Date.now();
    const stats = {
      totalScanned: 0,
      expiringChecked: 0,
      staticChecked: 0,
      preemptiveRefreshed: 0,
      alive: 0,
      refreshed: 0,
      promoted: 0,
      unresolvable: 0,
      errors: 0
    };

    try {
      await turso.initSchema();
      const lim = Math.max(1, Math.min(300, Number(limit) || defaultBatch));
      let rows = [];

      if (force) {
        const res = await turso.query(
          `SELECT ${SELECT_STREAM_COLS}
           FROM nova_imported_streams
           WHERE status != 'dead'
           ORDER BY COALESCE(last_checked_at, '') ASC, updated_at ASC
           LIMIT ?`,
          [lim],
          12000
        );
        rows = Array.isArray(res?.rows) ? res.rows : [];
        for (const r of rows) {
          if (isVolatileTokenUrl(r.primary_url)) stats.expiringChecked++;
          else stats.staticChecked++;
        }
      } else {
        const nowMs = Date.now();
        const volatileCutoffIso = new Date(nowMs - Math.max(5, intervalMinutes - 5) * 60 * 1000).toISOString();
        const staticCutoffIso = new Date(nowMs - staticRecheckHours * 60 * 60 * 1000).toISOString();

        // Tier 1: Expiring / volatile-token active URLs (always checked first, even if static catalog has 5,000+ rows!)
        const t1Res = await turso.query(
          `SELECT ${SELECT_STREAM_COLS}
           FROM nova_imported_streams
           WHERE status = 'active'
             AND ${VOLATILE_SQL_PREDICATE}
             AND (last_checked_at IS NULL OR last_checked_at = '' OR last_checked_at < ?)
           ORDER BY COALESCE(last_checked_at, '') ASC, updated_at ASC
           LIMIT ?`,
          [volatileCutoffIso, lim],
          12000
        );
        const tier1Rows = Array.isArray(t1Res?.rows) ? t1Res.rows : [];
        // Sort Tier 1 so URLs with the earliest Expires= timestamp are checked VERY FIRST
        tier1Rows.sort((a, b) => {
          const ea = extractUrlExpiryEpochSec(a.primary_url) || Number.MAX_SAFE_INTEGER;
          const eb = extractUrlExpiryEpochSec(b.primary_url) || Number.MAX_SAFE_INTEGER;
          return ea - eb;
        });
        stats.expiringChecked = tier1Rows.length;

        // Tier 2: Static non-expiring URLs + needs_browser retries due for their 12h periodic check
        let tier2Rows = [];
        const remaining = lim - tier1Rows.length;
        if (remaining > 0) {
          const t2Res = await turso.query(
            `SELECT ${SELECT_STREAM_COLS}
             FROM nova_imported_streams
             WHERE status != 'dead'
               AND (status = 'needs_browser' OR NOT ${VOLATILE_SQL_PREDICATE})
               AND (last_checked_at IS NULL OR last_checked_at = '' OR last_checked_at < ?)
             ORDER BY COALESCE(last_checked_at, '') ASC, updated_at ASC
             LIMIT ?`,
            [staticCutoffIso, remaining],
            12000
          );
          tier2Rows = Array.isArray(t2Res?.rows) ? t2Res.rows : [];
          stats.staticChecked = tier2Rows.length;
        }
        rows = [...tier1Rows, ...tier2Rows];
      }

      stats.totalScanned = rows.length;
      pushLog(`Started 3-layer scan (${reason}, force=${force ? 1 : 0}, expiring=${stats.expiringChecked}, static=${stats.staticChecked})`);

      let cursor = 0;
      const worker = async () => {
        while (cursor < rows.length) {
          const idx = cursor++;
          const row = rows[idx];
          try {
            await processRow(row, { force, stats });
          } catch (err) {
            stats.errors++;
            pushLog(`ERROR on ${row?.stream_key}: ${err?.message || err}`);
          }
        }
      };

      const workers = [];
      const nWorkers = Math.min(concurrency, Math.max(1, rows.length));
      for (let w = 0; w < nWorkers; w++) workers.push(worker());
      await Promise.all(workers);

      state.runCount++;
      state.lastStats = stats;
      state.lastRunFinishedAt = new Date().toISOString();
      state.lastRunDurationMs = Date.now() - t0;
      const summary = `Done in ${(state.lastRunDurationMs / 1000).toFixed(1)}s: scanned=${stats.totalScanned} (expiring=${stats.expiringChecked}, static=${stats.staticChecked}, preemptive=${stats.preemptiveRefreshed}), alive=${stats.alive}, refreshed=${stats.refreshed} (promoted=${stats.promoted}), unresolvable=${stats.unresolvable}, errors=${stats.errors}`;
      pushLog(summary);
      console.log(`[NOVA Dead-Link Scanner] ${summary}`);
      return { ok: true, stats, durationMs: state.lastRunDurationMs };
    } catch (err) {
      stats.errors++;
      state.lastStats = stats;
      state.lastRunFinishedAt = new Date().toISOString();
      state.lastRunDurationMs = Date.now() - t0;
      pushLog(`FATAL scan error: ${err?.message || err}`);
      console.warn('[NOVA Dead-Link Scanner] Fatal error:', err?.message || err);
      return { ok: false, error: err?.message || String(err), stats };
    } finally {
      state.running = false;
      if (state.schedulerStarted) {
        state.nextRunAt = new Date(Date.now() + intervalMinutes * 60 * 1000).toISOString();
      }
    }
  }

  function startScheduler() {
    if (!state.enabled || state.schedulerStarted) return false;
    state.schedulerStarted = true;
    const initialDelayMs = 90 * 1000;
    const intervalMs = intervalMinutes * 60 * 1000;
    state.nextRunAt = new Date(Date.now() + initialDelayMs).toISOString();

    console.log(`[NOVA Dead-Link Scanner] 3-Layer 24/7 AutoHeal armed: every ${intervalMinutes}m (batch=${defaultBatch}, staticRecheck=${staticRecheckHours}h, preempt=${preemptWindowMin}m).`);
    pushLog(`3-Layer AutoHeal armed: every ${intervalMinutes}m (batch=${defaultBatch}, static=${staticRecheckHours}h, preempt=${preemptWindowMin}m)`);

    setTimeout(() => {
      runScan({ force: false, limit: defaultBatch, reason: 'startup_auto' }).catch(() => {});
      setInterval(() => {
        runScan({ force: false, limit: defaultBatch, reason: 'interval_auto' }).catch(() => {});
      }, intervalMs).unref();
    }, initialDelayMs).unref();

    return true;
  }

  function getStatusSummary() {
    return {
      enabled: state.enabled,
      mode: state.mode,
      running: state.running,
      intervalMinutes: state.intervalMinutes,
      staticRecheckHours: state.staticRecheckHours,
      preemptWindowMin: state.preemptWindowMin,
      runCount: state.runCount,
      onDemandHealedTotal: state.onDemandHealedTotal,
      lastOnDemandHealAt: state.lastOnDemandHealAt,
      lastRunStartedAt: state.lastRunStartedAt,
      lastRunFinishedAt: state.lastRunFinishedAt,
      lastRunDurationMs: state.lastRunDurationMs,
      nextRunAt: state.nextRunAt,
      lastStats: { ...state.lastStats }
    };
  }

  function getStatus() {
    return {
      ...getStatusSummary(),
      batchSize: state.batchSize,
      lastRunReason: state.lastRunReason,
      recentLogs: [...state.recentLogs]
    };
  }

  return {
    startScheduler,
    runScan,
    healFromLiveBundle,
    getStatus,
    getStatusSummary,
    checkStreamUrlAlive
  };
}
