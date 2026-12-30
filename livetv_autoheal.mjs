import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FAMELACK_FEEDS = [
  'https://data.famelack.com/v2/tv/countries/bd.json',
  'https://data.famelack.com/v2/tv/countries/in.json',
  'https://data.famelack.com/v2/tv/countries/pk.json',
  'https://data.famelack.com/v2/tv/categories/sports.json',
  'https://data.famelack.com/v2/tv/categories/movies.json',
  'https://data.famelack.com/v2/tv/categories/news.json',
  'https://data.famelack.com/v2/tv/categories/kids.json',
  'https://data.famelack.com/v2/tv/categories/music.json'
];

const IPTV_ORG_FEEDS = [
  'https://iptv-org.github.io/iptv/countries/bd.m3u',
  'https://iptv-org.github.io/iptv/countries/in.m3u',
  'https://iptv-org.github.io/iptv/countries/pk.m3u',
  'https://iptv-org.github.io/iptv/categories/sports.m3u',
  'https://iptv-org.github.io/iptv/categories/movies.m3u'
];

function normName(s) {
  return String(s || '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/\s*\([^)]*\)/g, '')
    .toLowerCase()
    .replace(/\s+(hd|fhd|sd|live|tv)$/i, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function strictNormName(s) {
  return String(s || '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/\s*\([^)]*\)/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function isYoutubeEmbedUrl(u) {
  return /^https?:\/\/(?:www\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(String(u || '').trim());
}

function extractYoutubeId(u) {
  const s = String(u || '').trim();
  return (
    s.match(/\/embed\/([a-zA-Z0-9_-]{6,})/)?.[1] ||
    s.match(/[?&]v=([a-zA-Z0-9_-]{6,})/)?.[1] ||
    s.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/)?.[1] ||
    ''
  );
}

async function fetchTextSafe(url, timeoutMs = 8000, ua = DEFAULT_UA) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': ua, Accept: '*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) return '';
    return await r.text();
  } catch {
    return '';
  }
}

async function fetchJsonSafe(url, timeoutMs = 8000, ua = DEFAULT_UA) {
  const txt = await fetchTextSafe(url, timeoutMs, ua);
  if (!txt) return null;
  try { return JSON.parse(txt); } catch { return null; }
}

async function probeYoutubeLive(ytUrl) {
  const vid = extractYoutubeId(ytUrl);
  if (!vid) return false;
  try {
    const r = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${vid}&format=json`, {
      signal: AbortSignal.timeout(5000)
    });
    return r.ok;
  } catch {
    return false;
  }
}

async function probeHlsLive(rawUrl, ua = DEFAULT_UA) {
  const u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u) || /\.(mpd|rtmp|rtsp)(\?|$)/i.test(u)) return { alive: false };
  try {
    const r = await fetch(u, {
      headers: { 'User-Agent': ua, Accept: '*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(5500)
    });
    if (!r.ok) return { alive: false, status: r.status };
    const text = await r.text();
    if (!/#EXTM3U/i.test(text) || text.length < 40) return { alive: false };
    const finalUrl = r.url || u;
    const cors = Boolean(r.headers.get('access-control-allow-origin'));

    const lines = text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
    if (!lines.length) return { alive: false };

    if (/#EXT-X-STREAM-INF/i.test(text)) {
      let subUrl = lines[0];
      try { subUrl = new URL(subUrl, finalUrl).href; } catch {}
      const r2 = await fetch(subUrl, {
        headers: { 'User-Agent': ua, Accept: '*/*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(4500)
      });
      if (!r2.ok) return { alive: false, status: r2.status };
      const t2 = await r2.text();
      if (!/#EXTM3U/i.test(t2) || (!/#EXTINF/i.test(t2) && !/#EXT-X-STREAM-INF/i.test(t2))) {
        return { alive: false };
      }
    } else if (!/#EXTINF/i.test(text)) {
      return { alive: false };
    }

    return { alive: true, cors };
  } catch {
    return { alive: false };
  }
}

async function probeAnyStream(rawUrl, ua = DEFAULT_UA) {
  if (!rawUrl) return { alive: false, type: 'hls' };
  if (isYoutubeEmbedUrl(rawUrl)) {
    const ok = await probeYoutubeLive(rawUrl);
    return { alive: ok, type: 'youtube', cors: true };
  }
  const res = await probeHlsLive(rawUrl, ua);
  return { alive: res.alive, type: 'hls', cors: Boolean(res.cors) };
}

function parseM3uFeedIntoIndex(m3uText, indexMap) {
  let pendingName = '';
  for (const raw of String(m3uText || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const comma = line.lastIndexOf(',');
      pendingName = comma >= 0 ? line.slice(comma + 1).trim() : '';
    } else if (!line.startsWith('#') && /^https?:\/\//i.test(line)) {
      if (pendingName && !/\.(mpd|rtmp|rtsp)(\?|$)/i.test(line)) {
        addCandidateToIndex(indexMap, pendingName, line, 'FreeTVGarden');
      }
      pendingName = '';
    }
  }
}

function addCandidateToIndex(indexMap, name, url, source) {
  const keys = new Set([strictNormName(name), normName(name)].filter(Boolean));
  for (const k of keys) {
    if (!indexMap.has(k)) indexMap.set(k, { hls: [], yt: [] });
    const bucket = indexMap.get(k);
    if (isYoutubeEmbedUrl(url)) {
      if (!bucket.yt.some((x) => x.url === url)) bucket.yt.push({ url, source });
    } else {
      if (!bucket.hls.some((x) => x.url === url)) bucket.hls.push({ url, source });
    }
  }
}

async function buildUpstreamReplacementIndex(ua = DEFAULT_UA) {
  const indexMap = new Map();

  // Fetch Famelack feeds in small parallel batches
  for (let i = 0; i < FAMELACK_FEEDS.length; i += 4) {
    const slice = FAMELACK_FEEDS.slice(i, i + 4);
    const lists = await Promise.all(slice.map((u) => fetchJsonSafe(u, 8500, ua)));
    for (const arr of lists) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (item?.isGeoBlocked) continue;
        const name = String(item?.name || '').trim();
        if (!name) continue;
        const streams = Array.isArray(item?.sources?.streams) ? item.sources.streams : [];
        for (const st of streams) {
          const su = String(st?.url || '').trim();
          if (/^https?:\/\//i.test(su) && !/\.(mpd|rtmp|rtsp)(\?|$)/i.test(su)) {
            addCandidateToIndex(indexMap, name, su, 'Famelack');
          }
        }
        const yts = Array.isArray(item?.sources?.youtube) ? item.sources.youtube : [];
        for (const yu of yts) {
          const s = String(yu || '').trim();
          if (isYoutubeEmbedUrl(s)) addCandidateToIndex(indexMap, name, s, 'Famelack');
        }
      }
    }
  }

  // Fetch FreeTVGarden (iptv-org) M3Us
  for (let i = 0; i < IPTV_ORG_FEEDS.length; i += 3) {
    const slice = IPTV_ORG_FEEDS.slice(i, i + 3);
    const texts = await Promise.all(slice.map((u) => fetchTextSafe(u, 9000, ua)));
    for (const txt of texts) {
      if (txt) parseM3uFeedIntoIndex(txt, indexMap);
    }
  }

  return indexMap;
}

export function createLiveTvAutoHeal({
  basePath,
  statePath,
  ua = DEFAULT_UA,
  fullIntervalMs = 3 * 60 * 60 * 1000,   // Full 205-channel AutoHeal every 3 hours
  bdSyncIntervalMs = 30 * 60 * 1000,     // Fast Famelack BD live sync every 30 min
  startupDelayMs = 2 * 60 * 1000         // First background scan 2 min after boot
} = {}) {
  let baseCache = { mtimeMs: 0, data: null };
  let overrides = loadPersistedState();
  let cachedResponse = { rawBuf: null, gzBuf: null };

  let status = {
    enabled: true,
    running: false,
    bdSyncing: false,
    startedAt: null,
    lastScanAt: overrides._meta?.lastScanAt || null,
    lastBdSyncAt: overrides._meta?.lastBdSyncAt || null,
    nextScanAt: null,
    fullIntervalMinutes: Math.round(fullIntervalMs / 60000),
    bdSyncIntervalMinutes: Math.round(bdSyncIntervalMs / 60000),
    lastDurationMs: overrides._meta?.lastDurationMs || 0,
    totalBase: 0,
    activeCount: 0,
    hiddenCount: 0,
    healedCount: overrides._meta?.healedCount || 0,
    restoredCount: overrides._meta?.restoredCount || 0,
    recentHeals: Array.isArray(overrides._meta?.recentHeals) ? overrides._meta.recentHeals : [],
    lastError: null
  };

  function loadPersistedState() {
    if (!statePath) return { _meta: {}, channels: {} };
    try {
      if (!fs.existsSync(statePath)) return { _meta: {}, channels: {} };
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          _meta: parsed._meta && typeof parsed._meta === 'object' ? parsed._meta : {},
          channels: parsed.channels && typeof parsed.channels === 'object' ? parsed.channels : {}
        };
      }
    } catch {}
    return { _meta: {}, channels: {} };
  }

  function savePersistedState() {
    if (!statePath) return;
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      const tmp = `${statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(overrides, null, 2));
      fs.renameSync(tmp, statePath);
    } catch (err) {
      console.warn('[LiveTV AutoHeal] Failed to save state:', err?.message || err);
    }
  }

  function loadBaseCatalog() {
    try {
      const st = fs.statSync(basePath);
      if (baseCache.data && baseCache.mtimeMs === st.mtimeMs) return baseCache.data;
      const parsed = JSON.parse(fs.readFileSync(basePath, 'utf8'));
      baseCache = { mtimeMs: st.mtimeMs, data: parsed };
      invalidateCache();
      return parsed;
    } catch {
      return { version: 'v272', updatedAt: new Date().toISOString(), sources: ['Famelack', 'FreeTVGarden', 'Curated'], count: 0, channels: [] };
    }
  }

  function invalidateCache() {
    cachedResponse.rawBuf = null;
    cachedResponse.gzBuf = null;
  }

  function applyOverrides(baseChannels) {
    const map = overrides.channels || {};
    const active = [];
    let hiddenCnt = 0;

    for (const ch of baseChannels) {
      const ov = map[ch.id];
      if (!ov) {
        active.push(ch);
        continue;
      }
      if (ov.hidden) {
        hiddenCnt += 1;
        continue;
      }
      active.push({
        ...ch,
        url: ov.url || ch.url,
        type: ov.type || ch.type || (isYoutubeEmbedUrl(ov.url || ch.url) ? 'youtube' : 'hls'),
        source: ov.source || ch.source,
        backups: Array.isArray(ov.backups) ? ov.backups : ch.backups
      });
    }

    status.totalBase = baseChannels.length;
    status.activeCount = active.length;
    status.hiddenCount = hiddenCnt;
    return active;
  }

  function getCatalogPayloadBuffers() {
    const base = loadBaseCatalog();
    if (cachedResponse.rawBuf && cachedResponse.gzBuf) {
      return cachedResponse;
    }
    const baseChannels = Array.isArray(base.channels) ? base.channels : [];
    const activeChannels = applyOverrides(baseChannels);
    const payload = {
      ok: true,
      version: base.version || 'v272',
      updatedAt: base.updatedAt || new Date().toISOString(),
      famelackSyncedAt: status.lastBdSyncAt,
      sources: base.sources || ['Famelack', 'FreeTVGarden', 'Curated'],
      count: activeChannels.length,
      autoHeal: {
        lastScanAt: status.lastScanAt,
        activeCount: status.activeCount,
        hiddenCount: status.hiddenCount,
        healedCount: status.healedCount
      },
      channels: activeChannels
    };
    const rawBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const gzBuf = zlib.gzipSync(rawBuf, { level: 5 });
    cachedResponse = { rawBuf, gzBuf };
    return cachedResponse;
  }

  // Fast 30-min sync for Famelack Bangladesh 24/7 YouTube & HLS channels
  async function syncFamelackBangladesh() {
    if (status.bdSyncing) return { ok: true, skipped: true };
    status.bdSyncing = true;
    try {
      const list = await fetchJsonSafe('https://data.famelack.com/v2/tv/countries/bd.json', 6000, ua);
      if (!Array.isArray(list) || !list.length) return { ok: false };

      const byName = new Map();
      for (const item of list) {
        const key = String(item?.name || '').trim().toLowerCase();
        if (!key) continue;
        const yt = Array.isArray(item?.sources?.youtube)
          ? item.sources.youtube.find((u) => isYoutubeEmbedUrl(u))
          : '';
        const hls = Array.isArray(item?.sources?.streams)
          ? item.sources.streams.map((s) => String(s?.url || '').trim()).filter((u) => /^https?:\/\//i.test(u))
          : [];
        byName.set(key, { yt: yt || '', hls });
      }

      const base = loadBaseCatalog();
      const baseChannels = Array.isArray(base.channels) ? base.channels : [];
      let changed = 0;

      for (const ch of baseChannels) {
        if (!ch.famelackName) continue;
        const hit = byName.get(String(ch.famelackName).trim().toLowerCase());
        if (!hit) continue;
        const curOv = overrides.channels[ch.id] || {};
        const curUrl = curOv.url || ch.url;
        const curType = curOv.type || ch.type;

        if (curType === 'youtube' && hit.yt && hit.yt !== curUrl) {
          overrides.channels[ch.id] = {
            ...curOv,
            url: hit.yt,
            type: 'youtube',
            source: 'Famelack',
            hidden: false,
            failStreak: 0,
            healedAt: new Date().toISOString()
          };
          changed += 1;
        } else if (curType === 'hls' && hit.yt) {
          const curBackups = Array.isArray(curOv.backups) ? curOv.backups : (Array.isArray(ch.backups) ? ch.backups : []);
          const cleanBackups = curBackups.filter((u) => !isYoutubeEmbedUrl(u));
          if (!curBackups.includes(hit.yt)) {
            overrides.channels[ch.id] = {
              ...curOv,
              backups: [...cleanBackups, hit.yt]
            };
            changed += 1;
          }
        }
      }

      const nowIso = new Date().toISOString();
      status.lastBdSyncAt = nowIso;
      overrides._meta = { ...(overrides._meta || {}), lastBdSyncAt: nowIso };
      if (changed > 0) {
        savePersistedState();
        invalidateCache();
      }
      return { ok: true, changed };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      status.bdSyncing = false;
    }
  }

  // Full 205-channel AutoHeal pass (gentle batching so Bot-Keep stays silky fast)
  async function runFullAutoHeal({ reason = 'scheduled' } = {}) {
    if (status.running) {
      return { ok: true, skipped: true, reason: 'already_running' };
    }
    status.running = true;
    status.startedAt = new Date().toISOString();
    status.lastError = null;
    const t0 = Date.now();

    let checked = 0;
    let alive = 0;
    let healed = 0;
    let hidden = 0;
    let restored = 0;
    const recentHeals = [];

    try {
      // 1. Always sync Famelack BD first
      await syncFamelackBangladesh();

      const base = loadBaseCatalog();
      const baseChannels = Array.isArray(base.channels) ? base.channels : [];
      if (!baseChannels.length) {
        return { ok: true, checked: 0 };
      }

      // Lazy-fetch upstream replacement index ONLY when at least one channel actually fails!
      let upstreamIndex = null;
      let upstreamIndexPromise = null;
      const getUpstreamIndex = async () => {
        if (upstreamIndex) return upstreamIndex;
        if (!upstreamIndexPromise) {
          upstreamIndexPromise = buildUpstreamReplacementIndex(ua).then((idx) => {
            upstreamIndex = idx;
            return idx;
          });
        }
        return upstreamIndexPromise;
      };

      const BATCH_SIZE = 6;
      for (let i = 0; i < baseChannels.length; i += BATCH_SIZE) {
        const batch = baseChannels.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(async (ch) => {
          checked += 1;
          const prevOv = overrides.channels[ch.id] || {};
          const curUrl = prevOv.url || ch.url;
          const curBackups = Array.isArray(prevOv.backups)
            ? prevOv.backups
            : (Array.isArray(ch.backups) ? ch.backups : []);
          const wasHidden = Boolean(prevOv.hidden);

          // Step A: Probe current active URL
          const primaryProbe = await probeAnyStream(curUrl, ua);
          if (primaryProbe.alive) {
            alive += 1;
            if (wasHidden) {
              restored += 1;
              recentHeals.push({ name: ch.name, action: 'restored', source: prevOv.source || ch.source, at: new Date().toISOString() });
            }
            if (wasHidden || (prevOv.failStreak || 0) > 0) {
              overrides.channels[ch.id] = {
                ...prevOv,
                hidden: false,
                failStreak: 0,
                lastCheckedAt: new Date().toISOString()
              };
            }
            return;
          }

          // Step B: Primary failed -> try base original URL (if different) + existing backups
          const localCandidates = [];
          if (ch.url && ch.url !== curUrl) localCandidates.push({ url: ch.url, source: ch.source || 'Curated' });
          for (const b of curBackups) {
            if (b && b !== curUrl && !localCandidates.some((x) => x.url === b)) {
              localCandidates.push({ url: b, source: prevOv.source || ch.source || 'Backup' });
            }
          }

          for (const cand of localCandidates) {
            const p = await probeAnyStream(cand.url, ua);
            if (p.alive) {
              alive += 1;
              healed += 1;
              if (wasHidden) restored += 1;
              const remainingBackups = [
                ...curBackups.filter((u) => u !== cand.url),
                ...(curUrl && curUrl !== cand.url ? [curUrl] : [])
              ].slice(0, 2);
              overrides.channels[ch.id] = {
                ...prevOv,
                url: cand.url,
                type: p.type,
                source: cand.source,
                backups: remainingBackups,
                hidden: false,
                failStreak: 0,
                healedAt: new Date().toISOString(),
                lastCheckedAt: new Date().toISOString()
              };
              recentHeals.push({ name: ch.name, action: 'promoted_backup', source: cand.source, at: new Date().toISOString() });
              return;
            }
          }

          // Step C: Search fresh Famelack + FreeTVGarden index by normalized channel name
          const idx = await getUpstreamIndex();
          const bucket =
            idx.get(strictNormName(ch.name)) ||
            idx.get(normName(ch.name)) ||
            (ch.famelackName ? (idx.get(strictNormName(ch.famelackName)) || idx.get(normName(ch.famelackName))) : null);

          const triedUrls = new Set([curUrl, ch.url, ...curBackups]);
          const freshCandidates = [];
          if (bucket) {
            for (const item of [...bucket.hls, ...bucket.yt]) {
              if (!triedUrls.has(item.url) && !freshCandidates.some((x) => x.url === item.url)) {
                freshCandidates.push(item);
              }
            }
          }

          for (const cand of freshCandidates.slice(0, 4)) {
            const p = await probeAnyStream(cand.url, ua);
            if (p.alive) {
              alive += 1;
              healed += 1;
              if (wasHidden) restored += 1;
              overrides.channels[ch.id] = {
                ...prevOv,
                url: cand.url,
                type: p.type,
                source: cand.source,
                backups: curBackups.slice(0, 2),
                hidden: false,
                failStreak: 0,
                healedAt: new Date().toISOString(),
                lastCheckedAt: new Date().toISOString()
              };
              recentHeals.push({ name: ch.name, action: 'replaced_fresh', source: cand.source, at: new Date().toISOString() });
              return;
            }
          }

          // Step D: All sources offline right now -> increment failStreak; soft-hide after 2 misses (or immediately on manual run)
          const nextStreak = (prevOv.failStreak || 0) + 1;
          const shouldHide = reason === 'manual_api' ? true : nextStreak >= 2;
          if (shouldHide) hidden += 1;
          overrides.channels[ch.id] = {
            ...prevOv,
            failStreak: nextStreak,
            hidden: shouldHide,
            lastCheckedAt: new Date().toISOString()
          };
        }));

        // Yield gently between batches so Bot-Keep serves HTTP requests with zero stutter
        await new Promise((r) => setTimeout(r, 120));
      }

      const nowIso = new Date().toISOString();
      const durationMs = Date.now() - t0;
      status.lastScanAt = nowIso;
      status.lastDurationMs = durationMs;
      status.healedCount = (status.healedCount || 0) + healed;
      status.restoredCount = (status.restoredCount || 0) + restored;
      status.recentHeals = [...recentHeals, ...(status.recentHeals || [])].slice(0, 25);

      overrides._meta = {
        ...(overrides._meta || {}),
        lastScanAt: nowIso,
        lastDurationMs: durationMs,
        healedCount: status.healedCount,
        restoredCount: status.restoredCount,
        recentHeals: status.recentHeals
      };

      savePersistedState();
      invalidateCache();
      // Recalculate active/hidden counts cleanly
      getCatalogPayloadBuffers();

      console.log(`[LiveTV AutoHeal] Done (${reason}) in ${Math.round(durationMs / 1000)}s: alive=${alive}/${checked}, healed=${healed}, restored=${restored}, hidden=${status.hiddenCount}`);
      return {
        ok: true,
        reason,
        durationMs,
        checked,
        alive,
        healed,
        restored,
        hidden: status.hiddenCount,
        activeCount: status.activeCount,
        recentHeals
      };
    } catch (err) {
      status.lastError = err?.message || String(err);
      console.warn('[LiveTV AutoHeal] Error:', status.lastError);
      return { ok: false, error: status.lastError };
    } finally {
      status.running = false;
      status.nextScanAt = new Date(Date.now() + fullIntervalMs).toISOString();
    }
  }

  function startScheduler() {
    // Initialize counts immediately from base + persisted overrides
    getCatalogPayloadBuffers();
    status.nextScanAt = new Date(Date.now() + startupDelayMs).toISOString();

    // Fast BD Famelack overlay every 30 min
    setInterval(() => {
      syncFamelackBangladesh().catch(() => {});
    }, bdSyncIntervalMs).unref();

    // Gentle full Live TV AutoHeal 2 min after boot, then every 3 hours
    setTimeout(() => {
      runFullAutoHeal({ reason: 'boot_warmup' }).catch(() => {});
      setInterval(() => {
        runFullAutoHeal({ reason: 'scheduled_3h' }).catch(() => {});
      }, fullIntervalMs).unref();
    }, startupDelayMs).unref();
  }

  function getStatus() {
    getCatalogPayloadBuffers();
    return { ...status };
  }

  return {
    startScheduler,
    syncFamelackBangladesh,
    runFullAutoHeal,
    getCatalogPayloadBuffers,
    getStatus
  };
}
