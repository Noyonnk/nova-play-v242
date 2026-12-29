// NOVA PLAY High-Speed Edge HLS Proxy v2 (Cloudflare Workers Free Tier)
// - /probe: Ultra-fast edge manifest + 64KB Range segment & MPEG-TS PMT Hindi/English PID detector (~300B JSON -> zero server bottleneck!)
// - /master.m3u8, /playlist.m3u8, /synth-master.m3u8: Full edge M3U8 rewriting (zero M3U8 bytes through origin server!)
// - /seg, /init.mp4, /key.bin: Zero-copy streaming segments + Uint8Array MPEG-TS single-audio-PID filtering (&apid=257/258)
// - Automatic magic-byte Content-Type correction for iPhone/iPad Safari AVPlayer (.jpg/.png/.css -> video/mp2t)
// - Protected by env.PROXY_KEY (&k=...) so third parties cannot abuse your 100k/day free quota

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RESTRICTED_HDRS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'x-forwarded-for',
  'x-forwarded-proto', 'x-real-ip', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'
]);

const TS_AUDIO_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);
const HEADERLESS_CDN_RE = /(?:img\d*\.(?:hscow|fcxmb)\.com|vedge\.cursed\.st|free\.finepulfe\.xyz)\//i;

const MPEG2_CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = (i << 24) >>> 0;
    for (let b = 0; b < 8; b++) {
      c = (c & 0x80000000) ? (((c << 1) ^ 0x04c11db7) >>> 0) : ((c << 1) >>> 0);
    }
    tbl[i] = c;
  }
  return tbl;
})();

function mpeg2Crc32(bytes, start, end) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = (((crc << 8) >>> 0) ^ MPEG2_CRC32_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

function findTsStart(bytes) {
  if (!bytes || bytes.length < 376) return -1;
  if (bytes[0] === 0x47 && bytes[188] === 0x47) return 0;
  const maxScan = Math.min(512, bytes.length - 377);
  for (let i = 1; i <= maxScan; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) return i;
  }
  return -1;
}

export function inspectTsPmtDetailed(rawBytes) {
  const startOff = findTsStart(rawBytes);
  if (startOff < 0) return { pmtPid: -1, audioPids: [], audioTracks: [] };
  const bytes = startOff > 0 ? rawBytes.subarray(startOff) : rawBytes;
  let pmtPid = -1;
  const limitPat = Math.min(bytes.length - 188, 188 * 48);
  for (let off = 0; off <= limitPat; off += 188) {
    if (bytes[off] !== 0x47) continue;
    const pid = ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
    if (pid !== 0) continue;
    const pusi = (bytes[off + 1] & 0x40) !== 0;
    const afc = (bytes[off + 3] >> 4) & 3;
    if (afc === 0 || afc === 2) continue;
    let pos = off + 4;
    if (afc === 3) pos += 1 + bytes[pos];
    if (pusi) pos += 1 + bytes[pos];
    if (pos + 12 >= off + 188 || bytes[pos] !== 0x00) continue;
    const secLen = ((bytes[pos + 1] & 0x0f) << 8) | bytes[pos + 2];
    const end = Math.min(off + 188, pos + 3 + secLen - 4);
    for (let p = pos + 8; p + 4 <= end; p += 4) {
      if (((bytes[p] << 8) | bytes[p + 1]) !== 0) {
        pmtPid = ((bytes[p + 2] & 0x1f) << 8) | bytes[p + 3];
        break;
      }
    }
    if (pmtPid > 0) break;
  }
  if (pmtPid <= 0) return { pmtPid: -1, audioPids: [], audioTracks: [] };

  const limitPmt = Math.min(bytes.length - 188, 188 * 64);
  for (let off = 0; off <= limitPmt; off += 188) {
    if (bytes[off] !== 0x47) continue;
    const pid = ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
    if (pid !== pmtPid) continue;
    const pusi = (bytes[off + 1] & 0x40) !== 0;
    const afc = (bytes[off + 3] >> 4) & 3;
    if (afc === 0 || afc === 2) continue;
    let pos = off + 4;
    if (afc === 3) pos += 1 + bytes[pos];
    if (pusi) pos += 1 + bytes[pos];
    if (pos + 12 >= off + 188 || bytes[pos] !== 0x02) continue;
    const secLen = ((bytes[pos + 1] & 0x0f) << 8) | bytes[pos + 2];
    const progInfoLen = ((bytes[pos + 10] & 0x0f) << 8) | bytes[pos + 11];
    let p = pos + 12 + progInfoLen;
    const end = Math.min(off + 188, pos + 3 + secLen - 4);
    const audioPids = [];
    const audioTracks = [];
    while (p + 5 <= end) {
      const stype = bytes[p];
      const epid = ((bytes[p + 1] & 0x1f) << 8) | bytes[p + 2];
      const esInfoLen = ((bytes[p + 3] & 0x0f) << 8) | bytes[p + 4];
      if (p + 5 + esInfoLen > end) break;
      if (TS_AUDIO_TYPES.has(stype)) {
        audioPids.push(epid);
        let lang = '';
        const dStart = p + 5;
        const dEnd = dStart + esInfoLen;
        for (let d = dStart; d + 2 <= dEnd; ) {
          const tag = bytes[d];
          const dlen = bytes[d + 1];
          if (tag === 0x0a && dlen >= 3 && d + 5 <= dEnd) {
            lang = String.fromCharCode(bytes[d + 2], bytes[d + 3], bytes[d + 4])
              .toLowerCase()
              .replace(/[^a-z]/g, '');
          }
          d += 2 + dlen;
        }
        const isAacOrMp3 = stype === 0x0f || stype === 0x11 || stype === 0x03 || stype === 0x04;
        audioTracks.push({ pid: epid, streamType: stype, lang, isAacOrMp3 });
      }
      p += 5 + esInfoLen;
    }
    return { pmtPid, audioPids, audioTracks };
  }
  return { pmtPid, audioPids: [], audioTracks: [] };
}

function rewritePmtPacket(origPkt, dropMask) {
  const pusi = (origPkt[1] & 0x40) !== 0;
  const afc = (origPkt[3] >> 4) & 3;
  if (afc === 0 || afc === 2) return origPkt;
  let pos = 4;
  if (afc === 3) pos += 1 + origPkt[pos];
  if (pusi) pos += 1 + origPkt[pos];
  if (pos + 12 >= 188 || origPkt[pos] !== 0x02) return origPkt;

  const secLen = ((origPkt[pos + 1] & 0x0f) << 8) | origPkt[pos + 2];
  const progInfoLen = ((origPkt[pos + 10] & 0x0f) << 8) | origPkt[pos + 11];
  const esStart = pos + 12 + progInfoLen;
  const esEnd = Math.min(188, pos + 3 + secLen - 4);
  if (esStart >= esEnd) return origPkt;

  const kept = [];
  let p = esStart;
  while (p + 5 <= esEnd) {
    const epid = ((origPkt[p + 1] & 0x1f) << 8) | origPkt[p + 2];
    const esInfoLen = ((origPkt[p + 3] & 0x0f) << 8) | origPkt[p + 4];
    const nextP = p + 5 + esInfoLen;
    if (nextP > esEnd) break;
    if (!dropMask[epid]) kept.push(origPkt.subarray(p, nextP));
    p = nextP;
  }
  if (!kept.length) return origPkt;

  const out = new Uint8Array(188);
  out.fill(0xff);
  out.set(origPkt.subarray(0, esStart), 0);
  let wp = esStart;
  for (const part of kept) {
    if (wp + part.length + 4 > 188) return origPkt;
    out.set(part, wp);
    wp += part.length;
  }
  const newSecLen = (wp - (pos + 3)) + 4;
  out[pos + 1] = (origPkt[pos + 1] & 0xf0) | ((newSecLen >> 8) & 0x0f);
  out[pos + 2] = newSecLen & 0xff;
  const crc = mpeg2Crc32(out, pos, wp);
  out[wp] = (crc >>> 24) & 0xff;
  out[wp + 1] = (crc >>> 16) & 0xff;
  out[wp + 2] = (crc >>> 8) & 0xff;
  out[wp + 3] = crc & 0xff;
  return out;
}

function concatU8(chunks, totalLen) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export function filterMpegTsFull(rawBytes, keepAudioPid) {
  const startOff = findTsStart(rawBytes);
  if (startOff < 0) return rawBytes;
  const ts = startOff > 0 ? rawBytes.subarray(startOff) : rawBytes;
  const { pmtPid, audioPids } = inspectTsPmtDetailed(ts);
  if (pmtPid <= 0 || audioPids.length < 2 || !audioPids.includes(keepAudioPid)) return rawBytes;

  const dropMask = new Uint8Array(8192);
  let dropCount = 0;
  for (const pid of audioPids) {
    if (pid !== keepAudioPid && pid < 8192) {
      dropMask[pid] = 1;
      dropCount++;
    }
  }
  if (!dropCount) return rawBytes;

  const fullLen = Math.floor(ts.length / 188) * 188;
  const out = new Uint8Array(fullLen);
  let outOff = 0;
  for (let off = 0; off < fullLen; off += 188) {
    if (ts[off] !== 0x47) continue;
    const pid = ((ts[off + 1] & 0x1f) << 8) | ts[off + 2];
    if (dropMask[pid]) continue;
    if (pid === pmtPid) {
      out.set(rewritePmtPacket(ts.subarray(off, off + 188), dropMask), outOff);
      outOff += 188;
    } else {
      out.set(ts.subarray(off, off + 188), outOff);
      outOff += 188;
    }
  }
  return outOff > 0 ? out.subarray(0, outOff) : rawBytes;
}

function createTsAudioFilterTransform(keepAudioPid) {
  let headerChunks = [];
  let headerBytes = 0;
  let initialized = false;
  let passthrough = false;
  let pmtPid = -1;
  let dropMask = null;
  let carry = null;

  const processAligned = (buf, controller) => {
    let merged = buf;
    if (carry && carry.length) {
      merged = new Uint8Array(carry.length + buf.length);
      merged.set(carry, 0);
      merged.set(buf, carry.length);
      carry = null;
    }
    const fullLen = Math.floor(merged.length / 188) * 188;
    if (merged.length > fullLen) {
      carry = merged.slice(fullLen);
    }
    if (fullLen <= 0) return;

    const out = new Uint8Array(fullLen);
    let outOff = 0;
    for (let off = 0; off < fullLen; off += 188) {
      if (merged[off] !== 0x47) continue;
      const pid = ((merged[off + 1] & 0x1f) << 8) | merged[off + 2];
      if (dropMask[pid]) continue;
      if (pid === pmtPid) {
        out.set(rewritePmtPacket(merged.subarray(off, off + 188), dropMask), outOff);
        outOff += 188;
      } else {
        out.set(merged.subarray(off, off + 188), outOff);
        outOff += 188;
      }
    }
    if (outOff > 0) controller.enqueue(out.subarray(0, outOff));
  };

  return new TransformStream({
    transform(chunk, controller) {
      const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      if (!u8.length) return;
      if (!initialized) {
        headerChunks.push(u8);
        headerBytes += u8.length;
        if (headerBytes < 16384) return;
        const combined = concatU8(headerChunks, headerBytes);
        headerChunks = [];
        const startOff = findTsStart(combined);
        const aligned = startOff > 0 ? combined.subarray(startOff) : combined;
        const info = startOff >= 0 ? inspectTsPmtDetailed(aligned) : { pmtPid: -1, audioPids: [] };
        initialized = true;
        if (info.pmtPid > 0 && info.audioPids.length >= 2 && info.audioPids.includes(keepAudioPid)) {
          pmtPid = info.pmtPid;
          dropMask = new Uint8Array(8192);
          for (const p of info.audioPids) {
            if (p !== keepAudioPid && p < 8192) dropMask[p] = 1;
          }
          processAligned(aligned, controller);
        } else {
          passthrough = true;
          controller.enqueue(combined);
        }
      } else if (passthrough) {
        controller.enqueue(u8);
      } else {
        processAligned(u8, controller);
      }
    },
    flush(controller) {
      if (!initialized && headerChunks.length) {
        const combined = concatU8(headerChunks, headerBytes);
        controller.enqueue(filterMpegTsFull(combined, keepAudioPid));
      }
    }
  });
}

function isPlayableSegmentBytes(bytes, isAesEncrypted = false) {
  if (!bytes || bytes.length < 16) return false;
  if (isAesEncrypted) {
    // Reject obvious HTML/JSON error pages even when AES-128 encrypted
    const headTxt = String.fromCharCode(...bytes.subarray(0, Math.min(32, bytes.length))).trimStart().toLowerCase();
    if (/^(?:<!doctype|<html|<head|<body|\{"error"|\{"status"|error\b)/i.test(headTxt)) return false;
    return bytes.length >= 32;
  }
  if (findTsStart(bytes) >= 0) return true;
  if (bytes.length >= 12) {
    const b4 = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (b4 === 'ftyp' || b4 === 'styp' || b4 === 'moof' || b4 === 'moov' || b4 === 'sidx') return true;
  }
  if ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0)) {
    return true;
  }
  // WebVTT / PNG-disguised TS handled by findTsStart (already scans up to 512 bytes)
  return false;
}

function sniffContentType(head, upstreamCt, targetUrl, pathname) {
  if (/\/init\.mp4$/i.test(pathname)) return 'video/mp4';
  if (/\/key\.bin$/i.test(pathname)) return 'application/octet-stream';
  if (head && head.length >= 8) {
    if (findTsStart(head) >= 0 || head[0] === 0x47) return 'video/mp2t';
    const b4 = String.fromCharCode(head[4], head[5], head[6], head[7]);
    if (b4 === 'ftyp' || b4 === 'styp' || b4 === 'moof' || b4 === 'moov' || b4 === 'sidx') return 'video/mp4';
    if ((head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xff && (head[1] & 0xf6) === 0xf0)) {
      return 'audio/aac';
    }
  }
  const ctLow = String(upstreamCt || '').toLowerCase();
  if (/^(?:video|audio)\//i.test(ctLow)) return upstreamCt;
  if (/\.(?:m4s|mp4)(\?|$)/i.test(targetUrl)) return 'video/mp4';
  if (/\.aac(\?|$)/i.test(targetUrl)) return 'audio/aac';
  return 'video/mp2t';
}

function isBlockedTargetHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)) return true;
  if (h === '::1' || h.startsWith('[')) return true;
  return false;
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Origin, Accept, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Nova-Edge, X-Nova-Audio-Pid',
    ...extra
  };
}

function buildUpstreamHeaders(refUrl, headersJson, rangeHdr = '') {
  const upHdrs = new Headers();
  upHdrs.set('User-Agent', DEFAULT_UA);
  let effRef = String(refUrl || '').trim();
  if (headersJson) {
    try {
      const parsed = JSON.parse(headersJson);
      if (parsed && typeof parsed === 'object') {
        for (const [hk, hv] of Object.entries(parsed)) {
          const kLow = String(hk || '').trim().toLowerCase();
          const vStr = String(hv || '').trim();
          if (!kLow || !vStr || RESTRICTED_HDRS.has(kLow)) continue;
          if (kLow === 'referer' && !effRef) effRef = vStr;
          upHdrs.set(hk.trim(), vStr);
        }
      }
    } catch {}
  }
  if (effRef) {
    upHdrs.set('Referer', effRef);
    if (!upHdrs.has('Origin')) {
      try { upHdrs.set('Origin', new URL(effRef).origin); } catch {}
    }
  }
  if (rangeHdr) upHdrs.set('Range', rangeHdr);
  return { upHdrs, effRef };
}

function compactReferer(refererUrl) {
  const raw = String(refererUrl || '').trim();
  if (!raw) return '';
  try {
    return `${new URL(raw).origin}/`;
  } catch {
    return raw.length > 120 ? raw.slice(0, 120) : raw;
  }
}

function resolveAbsUrl(baseUrl, maybeRel) {
  try {
    return new URL(maybeRel, baseUrl).href;
  } catch {
    return '';
  }
}

function setHlsBoolAttr(line, attrName, valBool) {
  const valStr = valBool ? 'YES' : 'NO';
  const re = new RegExp(`(${attrName}=)(?:YES|NO)`, 'i');
  if (re.test(line)) return line.replace(re, `$1${valStr}`);
  return `${line},${attrName}=${valStr}`;
}

function cleanAudioMediaTracks(rawLines) {
  const groups = new Map();
  const audioIdxSet = new Set();
  for (let i = 0; i < rawLines.length; i++) {
    const t = rawLines[i].trim();
    if (!/^#EXT-X-MEDIA:/i.test(t) || !/TYPE=AUDIO/i.test(t)) continue;
    const gm = t.match(/GROUP-ID="([^"]+)"/i);
    const groupId = gm ? gm[1] : '__default__';
    const lm = t.match(/LANGUAGE="([^"]*)"/i);
    const nm = t.match(/NAME="([^"]*)"/i);
    const chm = t.match(/CHANNELS="([^"]*)"/i);
    const langLow = String(lm?.[1] || '').toLowerCase();
    const nameLow = String(nm?.[1] || '').toLowerCase();
    const chStr = String(chm?.[1] || '');
    const isHi = /^hi\b|^hin\b|hindi/i.test(langLow) || /\bhindi\b/i.test(nameLow);
    const isEn = /^en\b|^eng\b|english/i.test(langLow) || /\benglish\b/i.test(nameLow);
    const langBucket = isHi ? 'hi' : (isEn ? 'en' : (langLow || nameLow || `trk_${i}`));
    const isSurround = /^(?:6|8)\b/.test(chStr) || /5\.1|7\.1|atmos|surround|eac3|ac3/i.test(nameLow);
    const isAd = /\b(?:ad|audio\s*description|descriptive)\b/i.test(nameLow) || /public\.accessibility\.describes-video/i.test(t);
    audioIdxSet.add(i);
    if (!groups.has(groupId)) groups.set(groupId, []);
    groups.get(groupId).push({ idx: i, line: rawLines[i], langBucket, isSurround, isAd });
  }
  if (!groups.size) return rawLines;

  const replacementByFirstIdx = new Map();
  for (const entries of groups.values()) {
    const hasHiOrEn = entries.some(e => e.langBucket === 'hi' || e.langBucket === 'en');
    const filtered = (entries.length > 4 && hasHiOrEn)
      ? entries.filter(e => e.langBucket === 'hi' || e.langBucket === 'en')
      : entries;

    const bestByBucket = new Map();
    for (const e of filtered) {
      const score = (e.isSurround ? 10 : 0) + (e.isAd ? 5 : 0);
      const prev = bestByBucket.get(e.langBucket);
      if (!prev || score < prev.score) bestByBucket.set(e.langBucket, { ...e, score });
    }
    const chosen = Array.from(bestByBucket.values());
    const hasHi = bestByBucket.has('hi');
    const hasEn = bestByBucket.has('en');
    chosen.sort((a, b) => {
      const rank = (x) => (x.langBucket === 'hi' ? 0 : x.langBucket === 'en' ? 1 : 2);
      return rank(a) - rank(b);
    });
    const formatted = chosen.map((e, idx) => {
      const makeDefault = hasHi ? e.langBucket === 'hi' : (hasEn ? e.langBucket === 'en' : idx === 0);
      let out = setHlsBoolAttr(e.line, 'DEFAULT', makeDefault);
      out = setHlsBoolAttr(out, 'AUTOSELECT', true);
      return out;
    });
    replacementByFirstIdx.set(entries[0].idx, formatted);
  }

  const result = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (!audioIdxSet.has(i)) {
      result.push(rawLines[i]);
      continue;
    }
    if (replacementByFirstIdx.has(i)) result.push(...replacementByFirstIdx.get(i));
  }
  return result;
}

function optimizeMasterStartupVariantOrder(lines) {
  if (!Array.isArray(lines) || lines.length < 4) return lines;
  const variants = [];
  const otherPrefix = [];
  const otherSuffix = [];
  let seenAnyVariant = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#EXT-X-STREAM-INF:/i.test(t)) {
      let uriIdx = i + 1;
      while (uriIdx < lines.length && (!lines[uriIdx].trim() || lines[uriIdx].trim().startsWith('#'))) uriIdx++;
      if (uriIdx < lines.length) {
        seenAnyVariant = true;
        const bwM = t.match(/BANDWIDTH=(\d+)/i);
        variants.push({ bw: bwM ? Number(bwM[1]) : 99999999, block: lines.slice(i, uriIdx + 1) });
        i = uriIdx;
        continue;
      }
    }
    if (!seenAnyVariant) otherPrefix.push(lines[i]);
    else otherSuffix.push(lines[i]);
  }
  if (variants.length >= 2 && variants[0].bw >= 2500000) {
    const sorted = [...variants].sort((a, b) => a.bw - b.bw);
    if (sorted[0].bw < 1800000 && sorted[0] !== variants[0]) {
      return [...otherPrefix, ...sorted.flatMap(v => v.block), ...otherSuffix];
    }
  }
  return lines;
}

function normalizeStdHeight(w, h) {
  if (w >= 3400 || h >= 1800) return 2160;
  if (w >= 2300 || h >= 1300) return 1440;
  if (w >= 1700 || h >= 950) return 1080;
  if (w >= 1150 || h >= 620) return 720;
  if (w >= 760 || h >= 440) return 480;
  if (w >= 580 || h >= 320) return 360;
  return h || 0;
}

function filterMasterM3u8ByQuality(m3u8Text, qualityFilter) {
  const qStr = String(qualityFilter || '').trim().toLowerCase();
  if (!qStr || qStr === 'auto' || qStr === '-1') return m3u8Text;
  const lines = String(m3u8Text || '').split(/\r?\n/);
  const headerAndMedia = [];
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#EXT-X-STREAM-INF:/i.test(t)) {
      let uriIdx = i + 1;
      while (uriIdx < lines.length && (!lines[uriIdx].trim() || lines[uriIdx].trim().startsWith('#'))) uriIdx++;
      if (uriIdx < lines.length) {
        const resM = t.match(/RESOLUTION=(\d+)x(\d+)/i);
        const bwM = t.match(/BANDWIDTH=(\d+)/i);
        const w = resM ? Number(resM[1]) : 0;
        const h = resM ? Number(resM[2]) : 0;
        variants.push({
          idx: variants.length,
          stdHeight: normalizeStdHeight(w, h),
          bw: bwM ? Number(bwM[1]) : 0,
          infLine: lines[i],
          uriLine: lines[uriIdx]
        });
        i = uriIdx;
        continue;
      }
    }
    headerAndMedia.push(lines[i]);
  }
  if (variants.length <= 1) return m3u8Text;

  let picked = null;
  if (qStr.startsWith('idx:')) {
    const targetIdx = Number(qStr.slice(4));
    picked = variants.find(v => v.idx === targetIdx) || null;
  } else {
    const targetH = parseInt(qStr.replace(/[^0-9]/g, ''), 10) || 0;
    if (targetH > 0) {
      picked = variants
        .slice()
        .sort((a, b) => Math.abs(a.stdHeight - targetH) - Math.abs(b.stdHeight - targetH) || b.bw - a.bw)[0];
    }
  }
  if (!picked) return m3u8Text;
  const cleanHeader = headerAndMedia.filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''));
  return [...cleanHeader, picked.infLine, picked.uriLine, ''].join('\n');
}

function rewriteM3u8OnEdge(m3u8Text, baseUrl, refererUrl, headersJson, proxyAllSegments, audioPid, workerOrigin, keyParam) {
  const shortRef = compactReferer(refererUrl);
  const refParam = shortRef ? `&ref=${encodeURIComponent(shortRef)}` : '';
  const hdrParam = headersJson ? `&headers=${encodeURIComponent(headersJson)}` : '';
  const segFlag = proxyAllSegments ? '&segs=1' : '';
  const apidParam = audioPid > 0 ? `&apid=${audioPid}` : '';
  const cleanText = String(m3u8Text || '').replace(/^\uFEFF/, '');
  const rawLines = cleanText.split(/\r?\n/);
  const lines = optimizeMasterStartupVariantOrder(cleanAudioMediaTracks(rawLines));
  const outLines = [];
  let prevWasStreamInf = false;
  let prevWasExtInf = false;

  for (const line of lines) {
    const trim = line.trim();
    if (!trim) {
      outLines.push('');
      continue;
    }
    if (trim.startsWith('#')) {
      if (/^#EXT-X-STREAM-INF:/i.test(trim)) prevWasStreamInf = true;
      else if (/^#EXTINF:/i.test(trim)) prevWasExtInf = true;

      const isInitMap = /^#EXT-X-MAP:/i.test(trim);
      const isKey = /^#EXT-X-KEY:/i.test(trim);
      const isMediaTag = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF):/i.test(trim);
      const isSubMedia = /^#EXT-X-MEDIA:/i.test(trim) && /TYPE=SUBTITLES/i.test(trim);

      const rewrittenTag = line.replace(/URI="([^"]+)"/gi, (_m, rawUri) => {
        const absTarget = resolveAbsUrl(baseUrl, rawUri);
        if (!absTarget) return `URI="${rawUri}"`;
        const encTarget = encodeURIComponent(absTarget);
        const isHeaderless = HEADERLESS_CDN_RE.test(absTarget);
        const effRef = isHeaderless ? '' : refParam;
        const effHdr = isHeaderless ? '' : hdrParam;
        if (isInitMap) return `URI="${workerOrigin}/init.mp4?url=${encTarget}${effRef}${effHdr}${keyParam}"`;
        if (isKey) return `URI="${workerOrigin}/key.bin?url=${encTarget}${effRef}${effHdr}${keyParam}"`;
        const suffix = (isMediaTag || /(\.m3u8(\?|&|%3F|$)|\/playlist\/)/i.test(absTarget)) ? '/playlist.m3u8' : '/seg';
        const tagApid = !isSubMedia ? apidParam : '';
        return `URI="${workerOrigin}${suffix}?url=${encTarget}${effRef}${effHdr}${segFlag}${tagApid}${keyParam}"`;
      });
      outLines.push(rewrittenTag);
      continue;
    }

    const absLineUrl = resolveAbsUrl(baseUrl, trim);
    const isVariantLine = prevWasStreamInf;
    const isMediaSegLine = prevWasExtInf;
    prevWasStreamInf = false;
    prevWasExtInf = false;
    if (!absLineUrl) {
      outLines.push(line);
      continue;
    }

    const looksLikePlaylist = !isMediaSegLine && (isVariantLine || /(\.m3u8(\?|&|%3F|$)|\/playlist\/)/i.test(absLineUrl));
    const isDirectVideoTsCdn = audioPid <= 0 && !looksLikePlaylist && /free\.finepulfe\.xyz\//i.test(absLineUrl);
    const isDirectCorsCdnSeg =
      isDirectVideoTsCdn ||
      (!proxyAllSegments && audioPid <= 0 && !looksLikePlaylist && /(vix-content\.net\/|tiktokcdn\.com\/)/i.test(absLineUrl));

    if (isDirectCorsCdnSeg) {
      outLines.push(absLineUrl);
    } else {
      const encUrl = encodeURIComponent(absLineUrl);
      const suffix = looksLikePlaylist ? '/playlist.m3u8' : '/seg';
      const isHeaderless = HEADERLESS_CDN_RE.test(absLineUrl);
      const effRef = isHeaderless ? '' : refParam;
      const effHdr = isHeaderless ? '' : hdrParam;
      const extraFlag = looksLikePlaylist ? segFlag : '';
      outLines.push(`${workerOrigin}${suffix}?url=${encUrl}${effRef}${effHdr}${extraFlag}${apidParam}${keyParam}`);
    }
  }
  return outLines.join('\n');
}

function parseFirstMediaSegFromRawM3u8(rawM3u8, baseUrl) {
  const lines = String(rawM3u8 || '').split(/\r?\n/);
  let initUrl = '';
  let segUrl = '';
  let isAesEncrypted = false;
  let sawExtInf = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXT-X-KEY:/i.test(line) && /METHOD=(?:AES-128|SAMPLE-AES)/i.test(line)) {
      isAesEncrypted = true;
      continue;
    }
    if (!initUrl && /^#EXT-X-MAP:/i.test(line)) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m && m[1]) initUrl = resolveAbsUrl(baseUrl, m[1]);
      continue;
    }
    if (/^#EXTINF:/i.test(line)) {
      sawExtInf = true;
      continue;
    }
    if (sawExtInf && !line.startsWith('#')) {
      segUrl = resolveAbsUrl(baseUrl, line);
      break;
    }
  }
  return { probeUrl: segUrl || initUrl, isAesEncrypted };
}

function pickLowestMasterVariant(rawM3u8, baseUrl) {
  const lines = String(rawM3u8 || '').split(/\r?\n/);
  const variants = [];
  let pendingBw = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXT-X-STREAM-INF:/i.test(line)) {
      const bwM = line.match(/BANDWIDTH=(\d+)/i);
      pendingBw = bwM ? Number(bwM[1]) : 99999999;
      continue;
    }
    if (pendingBw !== null && !line.startsWith('#')) {
      const abs = resolveAbsUrl(baseUrl, line);
      if (abs) variants.push({ bw: pendingBw, url: abs });
      pendingBw = null;
    }
  }
  variants.sort((a, b) => a.bw - b.bw);
  return variants[0]?.url || '';
}

async function readUpToBytes(body, maxBytes) {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (!u8.length) continue;
      if (total + u8.length > maxBytes) {
        chunks.push(u8.subarray(0, maxBytes - total));
        total = maxBytes;
        break;
      }
      chunks.push(u8);
      total += u8.length;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  return concatU8(chunks, total);
}

async function handleProbe(reqUrl, colo) {
  const targetUrl = String(reqUrl.searchParams.get('url') || '').trim();
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid url' }), {
      status: 400, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }
  let parsed;
  try { parsed = new URL(targetUrl); } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid url' }), {
      status: 400, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }
  if (isBlockedTargetHost(parsed.hostname)) {
    return new Response(JSON.stringify({ ok: false, error: 'Blocked host' }), {
      status: 403, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const refUrl = String(reqUrl.searchParams.get('ref') || '').trim();
  const headersJson = String(reqUrl.searchParams.get('headers') || '').trim();
  const { upHdrs, effRef } = buildUpstreamHeaders(refUrl, headersJson);

  let mResp;
  try {
    mResp = await fetch(targetUrl, { method: 'GET', headers: upHdrs, redirect: 'follow' });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: `Manifest fetch failed: ${err?.message || String(err)}` }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }
  if (!mResp.ok) {
    try { await mResp.body?.cancel(); } catch {}
    return new Response(JSON.stringify({ ok: false, error: `Manifest HTTP ${mResp.status}` }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }
  const finalMasterUrl = mResp.url || targetUrl;
  const rawMaster = (await mResp.text()).replace(/^\uFEFF/, '');
  if (!rawMaster.includes('#EXTM3U') || !/#EXT-X-STREAM-INF|#EXTINF|#EXT-X-MAP/i.test(rawMaster)) {
    return new Response(JSON.stringify({ ok: false, error: 'Upstream payload was not a valid M3U8 manifest' }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const isMaster = /#EXT-X-STREAM-INF/i.test(rawMaster);
  const hasMasterAudio = /^#EXT-X-MEDIA:[^\n]*TYPE=AUDIO/im.test(rawMaster);
  const masterHasHi = hasMasterAudio && /TYPE=AUDIO[^\n]*(?:LANGUAGE="hi"|LANGUAGE="hin"|NAME="[^"]*hindi)/i.test(rawMaster);
  const masterHasEn = hasMasterAudio && /TYPE=AUDIO[^\n]*(?:LANGUAGE="en"|LANGUAGE="eng"|NAME="[^"]*english)/i.test(rawMaster);

  let mediaText = rawMaster;
  let mediaBaseUrl = finalMasterUrl;
  if (isMaster) {
    const lowestVarUrl = pickLowestMasterVariant(rawMaster, finalMasterUrl);
    if (!lowestVarUrl) {
      return new Response(JSON.stringify({ ok: false, error: 'Master playlist has no variants' }), {
        status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
      });
    }
    const childHdrs = buildUpstreamHeaders(effRef || finalMasterUrl, headersJson).upHdrs;
    const cResp = await fetch(lowestVarUrl, { method: 'GET', headers: childHdrs, redirect: 'follow' });
    if (!cResp.ok) {
      try { await cResp.body?.cancel(); } catch {}
      return new Response(JSON.stringify({ ok: false, error: `Child playlist HTTP ${cResp.status}` }), {
        status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
      });
    }
    mediaBaseUrl = cResp.url || lowestVarUrl;
    mediaText = (await cResp.text()).replace(/^\uFEFF/, '');
    if (!mediaText.includes('#EXTM3U') || !/#EXTINF|#EXT-X-MAP/i.test(mediaText)) {
      return new Response(JSON.stringify({ ok: false, error: 'Child playlist has no playable segments' }), {
        status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
      });
    }
  }

  const { probeUrl, isAesEncrypted } = parseFirstMediaSegFromRawM3u8(mediaText, mediaBaseUrl);
  if (!probeUrl) {
    return new Response(JSON.stringify({ ok: false, error: 'Media playlist has no segment URL' }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const segHdrs = buildUpstreamHeaders(
    HEADERLESS_CDN_RE.test(probeUrl) ? '' : (effRef || mediaBaseUrl),
    HEADERLESS_CDN_RE.test(probeUrl) ? '' : headersJson,
    'bytes=0-65535'
  ).upHdrs;

  let sResp;
  try {
    sResp = await fetch(probeUrl, { method: 'GET', headers: segHdrs, redirect: 'follow' });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: `Segment probe failed: ${err?.message || String(err)}` }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }
  if (!sResp.ok && sResp.status !== 206) {
    try { await sResp.body?.cancel(); } catch {}
    return new Response(JSON.stringify({ ok: false, error: `Segment HTTP ${sResp.status}` }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const sample = await readUpToBytes(sResp.body, 65536);
  if (!isPlayableSegmentBytes(sample, isAesEncrypted)) {
    return new Response(JSON.stringify({ ok: false, error: `Invalid/decoy segment (${sample.length}B)` }), {
      status: 502, headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  let seg0Bytes = sample.length;
  const cr = sResp.headers.get('content-range') || '';
  const crM = cr.match(/\/(\d+)$/);
  if (crM) seg0Bytes = Number(crM[1]) || seg0Bytes;
  else {
    const cl = parseInt(sResp.headers.get('content-length') || '0', 10) || 0;
    if (cl > 0) seg0Bytes = cl;
  }

  const pmtInfo = (isAesEncrypted || hasMasterAudio)
    ? { pmtPid: -1, audioTracks: [] }
    : inspectTsPmtDetailed(sample);

  return new Response(JSON.stringify({
    ok: true,
    edge: colo,
    finalUrl: finalMasterUrl,
    isMaster,
    hasMasterAudio,
    masterHasHi,
    masterHasEn,
    seg0Bytes,
    pmtPid: pmtInfo.pmtPid,
    audioTracks: pmtInfo.audioTracks || []
  }), {
    status: 200,
    headers: corsHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Nova-Edge': colo
    })
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders({ 'Access-Control-Max-Age': '86400' }) });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);
    const colo = String(request.cf?.colo || 'EDGE');

    if (reqUrl.pathname === '/' || reqUrl.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'nova-hls-edge', version: 2, edge: colo }), {
        status: 200,
        headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      });
    }

    const keyVal = reqUrl.searchParams.get('k') || '';
    if (env?.PROXY_KEY && keyVal !== env.PROXY_KEY) {
      return new Response('Forbidden', { status: 403, headers: corsHeaders() });
    }
    const keyParam = keyVal ? `&k=${encodeURIComponent(keyVal)}` : '';

    // Route 1: Ultra-fast edge manifest + 64KB Range segment & PMT audio PID probe
    if (reqUrl.pathname === '/probe') {
      return handleProbe(reqUrl, colo);
    }

    // Route 2: Stateless synthetic adaptive 480p + 720p Master M3U8 on Edge
    if (/\/synth-master\.m3u8$/i.test(reqUrl.pathname)) {
      const v480 = String(reqUrl.searchParams.get('v480') || '').trim();
      const v720 = String(reqUrl.searchParams.get('v720') || '').trim();
      const prefer480 = reqUrl.searchParams.get('prefer480') === '1';
      const headersJson = String(reqUrl.searchParams.get('headers') || '').trim();
      const audioPid = parseInt(reqUrl.searchParams.get('apid') || '0', 10) || 0;
      const qualityFilter = String(reqUrl.searchParams.get('q') || '').trim();
      if ((!v480 || !/^https?:\/\//i.test(v480)) && (!v720 || !/^https?:\/\//i.test(v720))) {
        return new Response('Invalid synthetic master variants', { status: 400, headers: corsHeaders() });
      }
      const hdrParam = headersJson ? `&headers=${encodeURIComponent(headersJson)}` : '';
      const apidParam = audioPid > 0 ? `&apid=${audioPid}` : '';
      const makeVarUrl = (raw) => `${reqUrl.origin}/playlist.m3u8?url=${encodeURIComponent(raw)}${hdrParam}&segs=1${apidParam}${keyParam}`;
      const b480 = /^https?:\/\//i.test(v480)
        ? `#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480,NAME="480p"\n${makeVarUrl(v480)}`
        : '';
      const b720 = /^https?:\/\//i.test(v720)
        ? `#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,NAME="720p"\n${makeVarUrl(v720)}`
        : '';
      let m3u8 = ['#EXTM3U', '#EXT-X-VERSION:3', ...(prefer480 ? [b480, b720] : [b720, b480]).filter(Boolean), ''].join('\n');
      if (qualityFilter) m3u8 = filterMasterM3u8ByQuality(m3u8, qualityFilter);
      return new Response(request.method === 'HEAD' ? null : m3u8, {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Cache-Control': 'public, max-age=60',
          'X-Nova-Edge': colo
        })
      });
    }

    const targetUrl = String(reqUrl.searchParams.get('url') || '').trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return new Response('Invalid url', { status: 400, headers: corsHeaders() });
    }
    let targetParsed;
    try {
      targetParsed = new URL(targetUrl);
    } catch {
      return new Response('Invalid url', { status: 400, headers: corsHeaders() });
    }
    if (isBlockedTargetHost(targetParsed.hostname)) {
      return new Response('Blocked host', { status: 403, headers: corsHeaders() });
    }

    const refUrl = String(reqUrl.searchParams.get('ref') || '').trim();
    const headersJson = String(reqUrl.searchParams.get('headers') || '').trim();
    const audioPid = parseInt(reqUrl.searchParams.get('apid') || '0', 10) || 0;

    // Route 3: Full Edge M3U8 Master & Media Playlist Rewriter (/master.m3u8, /playlist.m3u8)
    if (/\/(?:master|playlist)\.m3u8$/i.test(reqUrl.pathname)) {
      const proxyAllSegs = reqUrl.searchParams.get('segs') === '1';
      const qualityFilter = String(reqUrl.searchParams.get('q') || '').trim();
      const { upHdrs, effRef } = buildUpstreamHeaders(refUrl, headersJson);
      let upResp;
      try {
        upResp = await fetch(targetUrl, { method: 'GET', headers: upHdrs, redirect: 'follow' });
      } catch (err) {
        return new Response(`Playlist fetch failed: ${err?.message || String(err)}`, { status: 502, headers: corsHeaders() });
      }
      if (!upResp.ok) {
        try { await upResp.body?.cancel(); } catch {}
        return new Response(`Upstream HTTP ${upResp.status}`, { status: upResp.status === 404 ? 404 : 502, headers: corsHeaders() });
      }
      const rawText = await upResp.text();
      if (!rawText.includes('#EXTM3U')) {
        return new Response('Invalid upstream M3U8', { status: 502, headers: corsHeaders() });
      }
      let rewritten = rewriteM3u8OnEdge(
        rawText,
        upResp.url || targetUrl,
        effRef || upResp.url || targetUrl,
        headersJson,
        proxyAllSegs,
        audioPid,
        reqUrl.origin,
        keyParam
      );
      if (qualityFilter) rewritten = filterMasterM3u8ByQuality(rewritten, qualityFilter);
      return new Response(request.method === 'HEAD' ? null : rewritten, {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Cache-Control': 'public, max-age=120',
          'X-Nova-Edge': colo,
          ...(audioPid > 0 ? { 'X-Nova-Audio-Pid': String(audioPid) } : {})
        })
      });
    }

    // Route 4: High-Speed Video Segments (/seg, /init.mp4, /key.bin)
    const rangeHdr = request.headers.get('Range') || '';
    const { upHdrs } = buildUpstreamHeaders(refUrl, headersJson, (rangeHdr && !(audioPid > 0)) ? rangeHdr : '');

    let upResp;
    try {
      upResp = await fetch(targetUrl, {
        method: (audioPid > 0 && request.method === 'HEAD') ? 'GET' : request.method,
        headers: upHdrs,
        redirect: 'follow'
      });
    } catch (err) {
      return new Response(`Upstream fetch failed: ${err?.message || String(err)}`, { status: 502, headers: corsHeaders() });
    }

    if (!upResp.ok && upResp.status !== 206) {
      try { await upResp.body?.cancel(); } catch {}
      return new Response(`Upstream HTTP ${upResp.status}`, { status: upResp.status === 404 ? 404 : 502, headers: corsHeaders() });
    }

    // Fast-path A: Multi-audio MPEG-TS single-PID filter (Castle/VidRock Hindi & English!)
    if (audioPid > 0 && /\/seg$/i.test(reqUrl.pathname)) {
      if (request.method === 'HEAD' || rangeHdr) {
        const raw = new Uint8Array(await upResp.arrayBuffer());
        const filtered = filterMpegTsFull(raw, audioPid);
        const total = filtered.length;
        const baseHdrs = corsHeaders({
          'Content-Type': 'video/mp2t',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=180',
          'X-Nova-Edge': colo,
          'X-Nova-Audio-Pid': String(audioPid)
        });
        if (request.method === 'HEAD') {
          baseHdrs['Content-Length'] = String(total);
          return new Response(null, { status: 200, headers: baseHdrs });
        }
        const m = rangeHdr.match(/^bytes=(\d*)-(\d*)$/i);
        if (m && (m[1] !== '' || m[2] !== '')) {
          let start = m[1] === '' ? 0 : Number(m[1]);
          let end = m[2] === '' ? total - 1 : Number(m[2]);
          if (m[1] === '' && m[2] !== '') {
            start = Math.max(0, total - Number(m[2]));
            end = total - 1;
          }
          if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
            end = Math.min(end, total - 1);
            const slice = filtered.subarray(start, end + 1);
            baseHdrs['Content-Range'] = `bytes ${start}-${end}/${total}`;
            baseHdrs['Content-Length'] = String(slice.length);
            return new Response(slice, { status: 206, headers: baseHdrs });
          }
        }
        baseHdrs['Content-Length'] = String(total);
        return new Response(filtered, { status: 200, headers: baseHdrs });
      }

      if (!upResp.body) {
        return new Response('Empty upstream body', { status: 502, headers: corsHeaders() });
      }
      const filteredStream = upResp.body.pipeThrough(createTsAudioFilterTransform(audioPid));
      return new Response(filteredStream, {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'video/mp2t',
          'Cache-Control': 'public, max-age=180',
          'X-Nova-Edge': colo,
          'X-Nova-Audio-Pid': String(audioPid)
        })
      });
    }

    // Fast-path B: Zero-copy streaming for all normal HLS segments, init.mp4, and key.bin
    const respHdrs = new Headers(corsHeaders({
      'Cache-Control': 'public, max-age=180',
      'Accept-Ranges': 'bytes',
      'X-Nova-Edge': colo
    }));
    const upCt = upResp.headers.get('Content-Type') || '';
    const upCl = upResp.headers.get('Content-Length');
    const upCr = upResp.headers.get('Content-Range');
    if (upCl && !upResp.headers.get('Content-Encoding')) respHdrs.set('Content-Length', upCl);
    if (upCr) respHdrs.set('Content-Range', upCr);

    if (request.method === 'HEAD' || !upResp.body) {
      respHdrs.set('Content-Type', sniffContentType(null, upCt, targetUrl, reqUrl.pathname));
      return new Response(null, { status: upResp.status, headers: respHdrs });
    }

    // Peek ONLY first chunk to accurately sniff disguised .jpg/.png/.css MIME types for iPhone Safari AVPlayer
    const reader = upResp.body.getReader();
    let first;
    try {
      first = await reader.read();
    } catch (err) {
      try { await reader.cancel(); } catch {}
      return new Response(`Stream read error: ${err?.message || String(err)}`, { status: 502, headers: corsHeaders() });
    }
    const firstChunk = first.value ? (first.value instanceof Uint8Array ? first.value : new Uint8Array(first.value)) : new Uint8Array(0);
    respHdrs.set('Content-Type', sniffContentType(firstChunk, upCt, targetUrl, reqUrl.pathname));

    const passthroughStream = new ReadableStream({
      start(controller) {
        if (firstChunk.length) controller.enqueue(firstChunk);
        if (first.done) controller.close();
      },
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
          } else if (value && value.length) {
            controller.enqueue(value);
          }
        } catch (err) {
          controller.error(err);
        }
      },
      cancel() {
        return reader.cancel().catch(() => {});
      }
    });

    return new Response(passthroughStream, {
      status: upResp.status,
      headers: respHdrs
    });
  }
};
