#!/usr/bin/env node
import './load_env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createLiveCatalogManager, tmdbServerFetch } from './live_verifier.mjs';
import { resolveHindiMultiAudioStream } from './hindi_hub.mjs';
import {
  resolveVidRockStream,
  resolveCastleStream,
  resolveAniKageStream,
  resolveAnimeSaltStream,
  resolveDesiHindiStream
} from './backup_hub.mjs';
import { createDeadLinkScanner, extractUrlExpiryEpochSec } from './dead_link_scanner.mjs';
import { createLiveTvAutoHeal } from './livetv_autoheal.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename);
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || process.argv[2] || 8095);
const CF_SEGMENT_PROXY_URL = String(process.env.CF_SEGMENT_PROXY_URL || '').trim().replace(/\/+$/, '');
const CF_SEGMENT_PROXY_KEY = String(process.env.CF_SEGMENT_PROXY_KEY || '').trim();
function isCfEdgeSegmentUrl(u) {
  return Boolean(CF_SEGMENT_PROXY_URL && String(u || '').startsWith(`${CF_SEGMENT_PROXY_URL}/`));
}
function canRouteSegViaCfEdge(absTargetUrl) {
  if (!CF_SEGMENT_PROXY_URL || !absTargetUrl) return false;
  // Skip IP-locked/animanga relays and manifest/audio hosts that block CF Worker IPs
  // (Heavy NetMirror freecdn*.top video segments and DesiHindi vmptp.online streams STILL route via CF Edge!)
  if (/(limtx454mso\.com|:94\.249\.|nexabloom\.top|megaplay\.buzz|animanga\.fun|tv\.imgcdn\.kim|makhi25\.top|vmpx\.online|dramiyos-cdn\.com)/i.test(absTargetUrl)) return false;
  return true;
}
function canRouteLiveTvSegViaCfEdge(absTargetUrl) {
  if (!canRouteSegViaCfEdge(absTargetUrl)) return false;
  try {
    const u = new URL(absTargetUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    // Cloudflare Workers fetch() rejects bare IPv4/IPv6 hosts and non-standard ports
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(u.hostname) || u.hostname.includes(':')) return false;
    if (u.port && u.port !== '80' && u.port !== '443') return false;
    return true;
  } catch {
    return false;
  }
}
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const liveCatalog = createLiveCatalogManager({
  seedPath: path.join(ROOT, 'data', 'verified_catalog.json'),
  runtimePath: '/tmp/nova_verified_live.json',
  firebaseConfigPath: path.join(ROOT, 'firebase-applet-config.json')
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.m3u': 'audio/x-mpegurl; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const RESTRICTED_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'host', 'content-length',
  'transfer-encoding', 'expect', 'date', 'if-modified-since', 'range',
  'upgrade', 'content-type'
]);

function setCommonHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
}

function resolveAbsoluteUrl(baseUrl, relOrAbs) {
  const trimmed = String(relOrAbs || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    return new URL(trimmed, baseUrl).href;
  } catch {
    return '';
  }
}

function compactReferer(refererUrl) {
  const ref = String(refererUrl || '').trim();
  if (!ref || ref.length <= 240) return ref;
  try {
    return `${new URL(ref).origin}/`;
  } catch {
    return '';
  }
}

function sniffMediaContentType(bytes, fallbackCt, targetUrl = '') {
  if (bytes && bytes.length >= 8) {
    const box = bytes.subarray(4, 8).toString('ascii');
    if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'moov' || box === 'sidx') {
      return 'video/mp4';
    }
    if (bytes.length >= 188 && bytes[0] === 0x47 && (bytes.length < 189 || bytes[188] === 0x47)) {
      return 'video/mp2t';
    }
    // Raw ADTS AAC or ID3-wrapped AAC audio segment
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0)
    ) {
      return 'audio/aac';
    }
    const head = bytes.subarray(0, Math.min(bytes.length, 24)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (head.startsWith('WEBVTT')) {
      return 'text/vtt; charset=utf-8';
    }
  }
  if (/\.m4s(\?|$)|\.mp4(\?|$)/i.test(targetUrl)) return 'video/mp4';
  if (/\.ts(\?|$)/i.test(targetUrl)) return 'video/mp2t';
  if (/\.vtt(\?|$)/i.test(targetUrl)) return 'text/vtt; charset=utf-8';
  return fallbackCt || 'application/octet-stream';
}

// ==================== ZERO-DEPENDENCY MPEG-2 TS MULTI-AUDIO PMT ENGINE ====================
// Unlocks muxed Hindi/English/Original audio PIDs inside Castle & VidRock TS streams on Chrome, Android & iPhone Safari!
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

function mpeg2Crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (((crc << 8) >>> 0) ^ MPEG2_CRC32_TABLE[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

const TS_AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);
const ISO2_TO_ISO3 = {
  hi: ['hin', 'hi'],
  en: ['eng', 'en'],
  ko: ['kor', 'ko'],
  ja: ['jpn', 'ja'],
  es: ['spa', 'es'],
  fr: ['fra', 'fre', 'fr'],
  de: ['deu', 'ger', 'de'],
  zh: ['zho', 'chi', 'cmn', 'zh'],
  ta: ['tam', 'ta'],
  te: ['tel', 'te'],
  kn: ['kan', 'kn'],
  ml: ['mal', 'ml'],
  bn: ['ben', 'bn'],
  tr: ['tur', 'tr'],
  ru: ['rus', 'ru'],
  it: ['ita', 'it'],
  pt: ['por', 'pt'],
  ar: ['ara', 'ar'],
  th: ['tha', 'th'],
  id: ['ind', 'id']
};

function findMpegTsStartOffset(bytes) {
  if (!bytes || bytes.length < 376) return -1;
  if (bytes[0] === 0x47 && bytes[188] === 0x47) return 0;
  const maxScan = Math.min(512, bytes.length - 377);
  for (let i = 1; i <= maxScan; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) return i;
  }
  return -1;
}

function findMpegTsPmtPid(rawBytes) {
  const startOff = findMpegTsStartOffset(rawBytes);
  if (startOff < 0) return -1;
  const bytes = startOff > 0 ? rawBytes.subarray(startOff) : rawBytes;
  const limit = Math.min(bytes.length - 188, 188 * 48);
  for (let off = 0; off <= limit; off += 188) {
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
      const progNum = (bytes[p] << 8) | bytes[p + 1];
      if (progNum !== 0) {
        return ((bytes[p + 2] & 0x1f) << 8) | bytes[p + 3];
      }
    }
  }
  return -1;
}

function inspectMpegTsAudioTracks(rawBytes) {
  const startOff = findMpegTsStartOffset(rawBytes);
  if (startOff < 0) return { pmtPid: -1, audioTracks: [] };
  const bytes = startOff > 0 ? rawBytes.subarray(startOff) : rawBytes;
  const pmtPid = findMpegTsPmtPid(bytes);
  if (pmtPid <= 0) return { pmtPid: -1, audioTracks: [] };
  const limit = Math.min(bytes.length - 188, 188 * 64);
  for (let off = 0; off <= limit; off += 188) {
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
    const audioTracks = [];
    while (p + 5 <= end) {
      const stype = bytes[p];
      const epid = ((bytes[p + 1] & 0x1f) << 8) | bytes[p + 2];
      const esInfoLen = ((bytes[p + 3] & 0x0f) << 8) | bytes[p + 4];
      if (p + 5 + esInfoLen > end) break;
      if (TS_AUDIO_STREAM_TYPES.has(stype)) {
        const desc = bytes.subarray(p + 5, p + 5 + esInfoLen);
        let lang = '';
        for (let d = 0; d + 2 <= desc.length; ) {
          const tag = desc[d];
          const dlen = desc[d + 1];
          if (tag === 0x0a && dlen >= 3 && d + 5 <= desc.length) {
            lang = desc.subarray(d + 2, d + 5).toString('ascii').toLowerCase().replace(/[^a-z]/g, '');
          }
          d += 2 + dlen;
        }
        const isAacOrMp3 = [0x0f, 0x11, 0x03, 0x04].includes(stype);
        audioTracks.push({ pid: epid, streamType: stype, lang, isAacOrMp3 });
      }
      p += 5 + esInfoLen;
    }
    return { pmtPid, audioTracks };
  }
  return { pmtPid, audioTracks: [] };
}

function selectPreferredMuxedAudioTracks(audioTracks, origLang = '') {
  if (!Array.isArray(audioTracks) || audioTracks.length < 2) return [];
  const origLow = String(origLang || '').toLowerCase();
  const origIso3 = ISO2_TO_ISO3[origLow] || [];
  const pickBest = (list) => {
    if (!list.length) return null;
    return list.find(t => t.isAacOrMp3) || list[0];
  };

  const hindiPick = pickBest(audioTracks.filter(t => t.lang === 'hin' || t.lang === 'hi'));
  const englishPick = pickBest(audioTracks.filter(t => t.lang === 'eng' || t.lang === 'en'));
  let origPick = null;
  if (origLow && origLow !== 'hi' && origLow !== 'en' && origIso3.length) {
    origPick = pickBest(audioTracks.filter(t => origIso3.includes(t.lang)));
  }

  const out = [];
  if (hindiPick) {
    out.push({ bucket: 'hindi', language: 'Hindi', label: 'Hindi', pid: hindiPick.pid, hasHindi: true, hasEnglish: false });
  }
  if (englishPick && (!hindiPick || englishPick.pid !== hindiPick.pid)) {
    out.push({ bucket: 'english', language: 'English', label: 'English', pid: englishPick.pid, hasHindi: false, hasEnglish: true });
  }
  if (origPick && !out.some(x => x.pid === origPick.pid)) {
    out.push({ bucket: 'original', language: 'Original', label: 'Original', pid: origPick.pid, hasHindi: false, hasEnglish: false });
  }
  return out;
}

function buildRewrittenPmtPacket(origPkt, dropPids) {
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

  const keptEsParts = [];
  let p = esStart;
  while (p + 5 <= esEnd) {
    const epid = ((origPkt[p + 1] & 0x1f) << 8) | origPkt[p + 2];
    const esInfoLen = ((origPkt[p + 3] & 0x0f) << 8) | origPkt[p + 4];
    const nextP = p + 5 + esInfoLen;
    if (nextP > esEnd) break;
    if (!dropPids.has(epid)) {
      keptEsParts.push(origPkt.subarray(p, nextP));
    }
    p = nextP;
  }
  if (!keptEsParts.length) return origPkt;

  const outPkt = Buffer.alloc(188, 0xff);
  origPkt.copy(outPkt, 0, 0, esStart);
  let writePos = esStart;
  for (const part of keptEsParts) {
    if (writePos + part.length + 4 > 188) return origPkt;
    part.copy(outPkt, writePos);
    writePos += part.length;
  }
  const newSecLen = (writePos - (pos + 3)) + 4;
  outPkt[pos + 1] = (origPkt[pos + 1] & 0xf0) | ((newSecLen >> 8) & 0x0f);
  outPkt[pos + 2] = newSecLen & 0xff;
  const crc = mpeg2Crc32(outPkt.subarray(pos, writePos));
  outPkt.writeUInt32BE(crc, writePos);
  return outPkt;
}

function rewriteMpegTsSingleAudioPid(rawTsBuf, keepAudioPid) {
  if (!rawTsBuf || !(keepAudioPid > 0)) return rawTsBuf;
  const startOff = findMpegTsStartOffset(rawTsBuf);
  if (startOff < 0) return rawTsBuf;
  const tsBuf = startOff > 0 ? rawTsBuf.subarray(startOff) : rawTsBuf;
  const { pmtPid, audioTracks } = inspectMpegTsAudioTracks(tsBuf);
  if (pmtPid <= 0 || audioTracks.length < 2) return rawTsBuf;
  if (!audioTracks.some(t => t.pid === keepAudioPid)) return rawTsBuf;

  const dropPids = new Set();
  for (const t of audioTracks) {
    if (t.pid !== keepAudioPid) dropPids.add(t.pid);
  }
  if (!dropPids.size) return rawTsBuf;

  const totalPkts = Math.floor(tsBuf.length / 188);
  const outBuf = Buffer.allocUnsafe(totalPkts * 188);
  let outOff = 0;

  for (let off = 0; off + 188 <= tsBuf.length; off += 188) {
    if (tsBuf[off] !== 0x47) continue;
    const pid = ((tsBuf[off + 1] & 0x1f) << 8) | tsBuf[off + 2];
    if (dropPids.has(pid)) continue;
    if (pid === pmtPid) {
      const rewritten = buildRewrittenPmtPacket(tsBuf.subarray(off, off + 188), dropPids);
      rewritten.copy(outBuf, outOff);
      outOff += 188;
    } else {
      tsBuf.copy(outBuf, outOff, off, off + 188);
      outOff += 188;
    }
  }
  return outOff > 0 ? outBuf.subarray(0, outOff) : rawTsBuf;
}

function parseHlsAttr(line, attrName) {
  const re = new RegExp(`(?:^|,)\\s*${attrName}=(?:"([^"]*)"|([^,]*))`, 'i');
  const m = String(line || '').match(re);
  return m ? String(m[1] !== undefined ? m[1] : m[2] || '').trim() : '';
}

function setHlsBoolAttr(line, attrName, boolVal) {
  const val = boolVal ? 'YES' : 'NO';
  const re = new RegExp(`((?:^|,)\\s*${attrName}=)(?:YES|NO)`, 'i');
  if (re.test(line)) {
    return line.replace(re, `$1${val}`);
  }
  return `${line},${attrName}=${val}`;
}

function optimizeMasterAudioLines(rawLines) {
  // Collect all #EXT-X-MEDIA:TYPE=AUDIO lines per GROUP-ID so we can:
  // 1) Drop 5.1/6ch AC-3/EC-3 tracks whenever a 2ch stereo track exists for the same language (prevents silent playback in Chrome/Android!)
  // 2) Keep only Hindi & English tracks when either exists (matches user preference cleanly)
  // 3) Force DEFAULT=YES,AUTOSELECT=YES on stereo Hindi (or English if no Hindi) and place default track first
  const audioIdxSet = new Set();
  const groups = new Map(); // groupId -> [{ idx, line, langBucket, isSurround, isAd }]

  for (let i = 0; i < rawLines.length; i++) {
    const trim = rawLines[i].trim();
    if (!/^#EXT-X-MEDIA:/i.test(trim) || !/TYPE=AUDIO/i.test(trim)) continue;
    audioIdxSet.add(i);
    const groupId = parseHlsAttr(trim, 'GROUP-ID') || '__default__';
    const langAttr = parseHlsAttr(trim, 'LANGUAGE').toLowerCase();
    const nameAttr = parseHlsAttr(trim, 'NAME').toLowerCase();
    const chAttr = parseHlsAttr(trim, 'CHANNELS').toLowerCase();

    let langBucket = 'other';
    if (langAttr === 'hi' || langAttr === 'hin' || /\bhindi\b|\bhin\b/i.test(nameAttr)) {
      langBucket = 'hi';
    } else if (langAttr === 'en' || langAttr === 'eng' || /\benglish\b|\beng\b/i.test(nameAttr)) {
      langBucket = 'en';
    } else if (langAttr) {
      langBucket = `other:${langAttr}`;
    } else if (nameAttr) {
      langBucket = `other:${nameAttr.replace(/\s*\(?\d\.\d\)?/g, '').trim()}`;
    }

    const chNum = parseInt(chAttr, 10);
    const isSurround = (Number.isFinite(chNum) && chNum >= 6) || /\b(5\.1|7\.1|atmos|eac3|ec-3|ac-3|ddp)\b/i.test(nameAttr);
    const isAd = /\b(audio\s*description|descriptive|commentary|\bad\b)\b/i.test(nameAttr);

    if (!groups.has(groupId)) groups.set(groupId, []);
    groups.get(groupId).push({ idx: i, line: rawLines[i], langBucket, isSurround, isAd });
  }

  if (audioIdxSet.size === 0) return rawLines;

  const replacementByFirstIdx = new Map();
  for (const [, entries] of groups.entries()) {
    const hasHiOrEn = entries.some(e => e.langBucket === 'hi' || e.langBucket === 'en');
    const filtered = hasHiOrEn
      ? entries.filter(e => e.langBucket === 'hi' || e.langBucket === 'en')
      : entries;

    // Pick best single track per language bucket: stereo (2ch) > non-AD > surround
    const bestByBucket = new Map();
    for (const e of filtered) {
      const score = (e.isSurround ? 10 : 0) + (e.isAd ? 5 : 0);
      const prev = bestByBucket.get(e.langBucket);
      if (!prev || score < prev.score) {
        bestByBucket.set(e.langBucket, { ...e, score });
      }
    }

    const chosen = Array.from(bestByBucket.values());
    const hasHi = bestByBucket.has('hi');
    const hasEn = bestByBucket.has('en');

    // Order cleanly: Hindi first, then English, then any others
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

    const firstIdx = entries[0].idx;
    replacementByFirstIdx.set(firstIdx, formatted);
  }

  const result = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (!audioIdxSet.has(i)) {
      result.push(rawLines[i]);
      continue;
    }
    if (replacementByFirstIdx.has(i)) {
      result.push(...replacementByFirstIdx.get(i));
    }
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
      while (uriIdx < lines.length && (!lines[uriIdx].trim() || lines[uriIdx].trim().startsWith('#'))) {
        uriIdx++;
      }
      if (uriIdx < lines.length) {
        seenAnyVariant = true;
        const bwM = t.match(/BANDWIDTH=(\d+)/i);
        variants.push({
          bw: bwM ? Number(bwM[1]) : 99999999,
          block: lines.slice(i, uriIdx + 1)
        });
        i = uriIdx;
        continue;
      }
    }
    if (!seenAnyVariant) otherPrefix.push(lines[i]);
    else otherSuffix.push(lines[i]);
  }
  // Apple AVPlayer always fetches variant #0 first: if variant #0 is heavy (>=2.5 Mbps) and a lighter rendition exists,
  // place the lightest rendition first so playback starts instantaneously (matches warmHlsSourceForFastStream RAM prefetch!)
  if (variants.length >= 2 && variants[0].bw >= 2500000) {
    const sorted = [...variants].sort((a, b) => a.bw - b.bw);
    if (sorted[0].bw < 1800000 && sorted[0] !== variants[0]) {
      return [...otherPrefix, ...sorted.flatMap(v => v.block), ...otherSuffix];
    }
  }
  return lines;
}

function convertM3u8ForProxy(m3u8Text, baseUrl, refererUrl, headersJson = '', proxyAllSegments = false, proxyPath = '/api/hls-proxy', audioPid = 0) {
  const shortRef = compactReferer(refererUrl);
  const refParam = shortRef ? `&ref=${encodeURIComponent(shortRef)}` : '';
  const hdrParam = headersJson ? `&headers=${encodeURIComponent(headersJson)}` : '';
  const segFlag = proxyAllSegments ? '&segs=1' : '';
  const apidParam = audioPid > 0 ? `&apid=${audioPid}` : '';
  const cfKeyParam = CF_SEGMENT_PROXY_KEY ? `&k=${encodeURIComponent(CF_SEGMENT_PROXY_KEY)}` : '';
  const cleanText = String(m3u8Text || '').replace(/^\uFEFF/, '');
  const rawLines = cleanText.split(/\r?\n/);
  const lines = proxyPath === '/api/hls-proxy'
    ? optimizeMasterStartupVariantOrder(optimizeMasterAudioLines(rawLines))
    : rawLines;
  const outLines = [];
  let prevWasStreamInf = false;
  let prevWasExtInf = false;

  for (let line of lines) {
    const trim = line.trim();
    if (!trim) {
      outLines.push('');
      continue;
    }

    if (trim.startsWith('#')) {
      const isInitMap = /^#EXT-X-MAP/i.test(trim);
      const isKey = /^#EXT-X-KEY/i.test(trim);
      const isMediaTag = /^#EXT-X-MEDIA:/i.test(trim);
      const isSubMedia = isMediaTag && /TYPE=SUBTITLES/i.test(trim);
      if (/^#EXT-X-STREAM-INF:/i.test(trim)) {
        prevWasStreamInf = true;
        prevWasExtInf = false;
      } else if (/^#EXTINF:/i.test(trim)) {
        prevWasStreamInf = false;
        prevWasExtInf = true;
      }
      if (isSubMedia && proxyPath === '/api/hls-proxy') {
        line = setHlsBoolAttr(line, 'DEFAULT', false);
        line = setHlsBoolAttr(line, 'AUTOSELECT', false);
      }
      const rewrittenTag = line.replace(/URI="([^"]+)"/g, (match, rawTarget) => {
        const absTarget = resolveAbsoluteUrl(baseUrl, rawTarget);
        if (!absTarget) return match;
        const encTarget = encodeURIComponent(absTarget);
        const suffix = isInitMap
          ? '/init.mp4'
          : isKey
            ? '/key.bin'
            : (isMediaTag || /(\.m3u8(\?|&|%3F|$)|\/playlist\/)/i.test(absTarget))
              ? '/playlist.m3u8'
              : '';
        const allowCfTag = (proxyPath === '/api/hls-proxy' && canRouteSegViaCfEdge(absTarget))
          || (proxyPath === '/api/livetv-proxy' && canRouteLiveTvSegViaCfEdge(absTarget));
        if ((isInitMap || isKey) && allowCfTag) {
          const isHeaderless = /(?:img\d*\.(?:hscow|fcxmb)\.com|vedge\.cursed\.st|free\.finepulfe\.xyz)\//i.test(absTarget);
          return `URI="${CF_SEGMENT_PROXY_URL}${suffix}?url=${encTarget}${isHeaderless ? '' : refParam}${isHeaderless ? '' : hdrParam}${cfKeyParam}"`;
        }
        const tagApid = (!isInitMap && !isKey && !isSubMedia) ? apidParam : '';
        return `URI="${proxyPath}${suffix}?url=${encTarget}${refParam}${hdrParam}${segFlag}${tagApid}"`;
      });
      outLines.push(rewrittenTag);
      continue;
    }

    const absLineUrl = resolveAbsoluteUrl(baseUrl, trim);
    const isVariantLine = prevWasStreamInf;
    const isMediaSegLine = prevWasExtInf;
    prevWasStreamInf = false;
    prevWasExtInf = false;
    if (!absLineUrl) {
      outLines.push(line);
      continue;
    }

    const looksLikePlaylist = !isMediaSegLine && (isVariantLine || /(\.m3u8(\?|&|%3F|$)|\/playlist\/)/i.test(absLineUrl));
    const isDirectVideoTsCdn =
      audioPid <= 0 &&
      proxyPath === '/api/hls-proxy' &&
      !looksLikePlaylist &&
      /free\.finepulfe\.xyz\//i.test(absLineUrl);
    const isDirectCorsCdnSeg =
      isDirectVideoTsCdn ||
      (!proxyAllSegments &&
        audioPid <= 0 &&
        proxyPath === '/api/hls-proxy' &&
        /(vix-content\.net\/|tiktokcdn\.com\/)/i.test(absLineUrl) &&
        !looksLikePlaylist);

    if (isDirectCorsCdnSeg) {
      outLines.push(absLineUrl);
    } else {
      const encUrl = encodeURIComponent(absLineUrl);
      const suffix = looksLikePlaylist ? '/playlist.m3u8' : '/seg';
      const isHeaderlessSegCdn = !looksLikePlaylist && /(?:img\d*\.(?:hscow|fcxmb)\.com|vedge\.cursed\.st|free\.finepulfe\.xyz)\//i.test(absLineUrl);
      const effRefParam = isHeaderlessSegCdn ? '' : refParam;
      const effHdrParam = isHeaderlessSegCdn ? '' : hdrParam;
      const allowCfSeg = (proxyPath === '/api/hls-proxy' && canRouteSegViaCfEdge(absLineUrl))
        || (proxyPath === '/api/livetv-proxy' && canRouteLiveTvSegViaCfEdge(absLineUrl));
      if (!looksLikePlaylist && allowCfSeg) {
        outLines.push(`${CF_SEGMENT_PROXY_URL}${suffix}?url=${encUrl}${effRefParam}${effHdrParam}${apidParam}${cfKeyParam}`);
      } else {
        outLines.push(`${proxyPath}${suffix}?url=${encUrl}${effRefParam}${effHdrParam}${segFlag}${apidParam}`);
      }
    }
  }

  return outLines.join('\n');
}

async function fastHttpGet(url, { referer = '', origin = '', extraHeaders = null, timeoutMs = 8500 } = {}) {
  const headers = { 'User-Agent': UA };
  if (referer) headers['Referer'] = referer;
  if (origin) headers['Origin'] = origin;
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const kTrim = String(k || '').trim();
      const val = String(v || '').trim();
      if (!kTrim || !val) continue;
      if (!RESTRICTED_HEADERS.has(kTrim.toLowerCase())) {
        headers[kTrim] = val;
      }
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
    }
    const arrayBuf = await resp.arrayBuffer();
    return {
      statusCode: resp.status,
      contentType: resp.headers.get('content-type') || '',
      finalUri: resp.url || url,
      bytes: Buffer.from(arrayBuf)
    };
  } finally {
    clearTimeout(timer);
  }
}

function sendBuffer(req, res, statusCode, contentType, buf) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', buf.length);
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(buf);
  }
}

async function handleVixsrcHls(req, res, searchParams) {
  const mType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = searchParams.get('id') || '';
  const season = searchParams.get('s') || '1';
  const episode = searchParams.get('e') || '1';

  if (!tmdbId.trim()) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"error":"Missing tmdb id"}'));
  }

  try {
    const pageUrl = mType === 'tv'
      ? `https://vixsrc.to/tv/${tmdbId}/${season}/${episode}`
      : `https://vixsrc.to/movie/${tmdbId}`;
    const apiUrl = mType === 'tv'
      ? `https://vixsrc.to/api/tv/${tmdbId}/${season}/${episode}`
      : `https://vixsrc.to/api/movie/${tmdbId}`;

    const apiResp = await fastHttpGet(apiUrl, { referer: pageUrl, origin: 'https://vixsrc.to', timeoutMs: 6500 });
    const apiJson = JSON.parse(apiResp.bytes.toString('utf8'));
    if (!apiJson || !apiJson.src) {
      throw new Error('VixSrc returned empty src');
    }

    const embedUrl = resolveAbsoluteUrl('https://vixsrc.to/', String(apiJson.src));
    const embResp = await fastHttpGet(embedUrl, { referer: pageUrl, origin: 'https://vixsrc.to', timeoutMs: 6500 });
    const embHtml = embResp.bytes.toString('utf8');

    const tok = (embHtml.match(/'token'\s*:\s*'([^']+)'/) || [])[1] || '';
    const exp = (embHtml.match(/'expires'\s*:\s*'([^']+)'/) || [])[1] || '';
    const basePl = (embHtml.match(/url\s*:\s*'([^']+)'/) || [])[1] || '';
    if (!tok || !basePl) {
      throw new Error('Could not extract masterPlaylist token from embed');
    }

    const canFhd = /window\.canPlayFHD\s*=\s*true/.test(embHtml);
    const hParam = canFhd ? '&h=1' : '';
    const sep = basePl.includes('?') ? '&' : '?';
    const masterUrl = `${basePl}${sep}cf=1&token=${tok}&expires=${exp}${hParam}&lang=en`;

    const mResp = await fastHttpGet(masterUrl, { referer: embedUrl, origin: 'https://vixsrc.to', timeoutMs: 7000 });
    const mText = mResp.bytes.toString('utf8').replace(/^\uFEFF/, '');
    if (!/#EXTM3U/.test(mText)) {
      throw new Error('Upstream playlist was not valid M3U8');
    }

    const rewritten = convertM3u8ForProxy(mText, mResp.finalUri, embedUrl, '', false);
    sendBuffer(req, res, 200, 'application/vnd.apple.mpegurl; charset=utf-8', Buffer.from(rewritten, 'utf8'));
  } catch (err) {
    const msg = JSON.stringify({ ok: false, error: err?.message || String(err) });
    sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from(msg, 'utf8'));
  }
}

const SERVER_HLS_RELAYS = [
  'https://megacloud.animanga.fun',
  'https://upcloud.animanga.fun'
];

const hlsManifestCache = new Map(); // key -> { ts, raw, gz }
const HLS_MANIFEST_CACHE_TTL = 90 * 1000;
const HLS_MANIFEST_CACHE_MAX = 35;

const hlsSegMemCache = new Map(); // targetUrl -> { ts, buf, ct }
const HLS_SEG_CACHE_TTL = 60 * 1000;
const HLS_SEG_CACHE_MAX = 8;
const HLS_SEG_MAX_BYTES = 1677721; // ~1.6 MB max per cached segment (keeps total seg RAM < 13 MB)

function getHlsSegCache(targetUrl) {
  if (!targetUrl) return null;
  const hit = hlsSegMemCache.get(targetUrl);
  if (!hit) return null;
  if (Date.now() - hit.ts >= HLS_SEG_CACHE_TTL) {
    hlsSegMemCache.delete(targetUrl);
    return null;
  }
  return hit;
}

function putHlsSegCache(targetUrl, buf, ct) {
  if (!targetUrl || !buf || !buf.length || buf.length > HLS_SEG_MAX_BYTES) return;
  if (hlsSegMemCache.has(targetUrl)) hlsSegMemCache.delete(targetUrl);
  while (hlsSegMemCache.size >= HLS_SEG_CACHE_MAX) {
    const oldestKey = hlsSegMemCache.keys().next().value;
    if (!oldestKey) break;
    hlsSegMemCache.delete(oldestKey);
  }
  hlsSegMemCache.set(targetUrl, { ts: Date.now(), buf, ct: ct || 'application/octet-stream' });
}

function sendCachedSegmentWithRange(req, res, entry) {
  const total = entry.buf.length;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=180');
  res.setHeader('X-Nova-Seg-Cache', 'HIT');
  const rangeHdr = String(req.headers['range'] || '').trim();
  const m = rangeHdr.match(/^bytes=(\d*)-(\d*)$/i);
  if (m && (m[1] !== '' || m[2] !== '')) {
    let start = m[1] === '' ? 0 : Number(m[1]);
    let end = m[2] === '' ? total - 1 : Number(m[2]);
    if (m[1] === '' && m[2] !== '') {
      const suffix = Number(m[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    }
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
      end = Math.min(end, total - 1);
      const slice = entry.buf.subarray(start, end + 1);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      return sendBuffer(req, res, 206, entry.ct, slice);
    }
  }
  return sendBuffer(req, res, 200, entry.ct, entry.buf);
}

function sendGzippableBuffer(req, res, statusCode, contentType, rawBuf, gzBuf, cacheControl = '') {
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (gzBuf && acceptEnc.includes('gzip')) {
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Encoding', 'gzip');
    return sendBuffer(req, res, statusCode, contentType, gzBuf);
  }
  return sendBuffer(req, res, statusCode, contentType, rawBuf);
}

function putHlsManifestCache(key, rawBuf) {
  if (!key || !rawBuf) return null;
  const gzBuf = zlib.gzipSync(rawBuf, { level: 5 });
  if (hlsManifestCache.has(key)) hlsManifestCache.delete(key);
  while (hlsManifestCache.size >= HLS_MANIFEST_CACHE_MAX) {
    const oldestKey = hlsManifestCache.keys().next().value;
    if (!oldestKey) break;
    hlsManifestCache.delete(oldestKey);
  }
  const entry = { ts: Date.now(), raw: rawBuf, gz: gzBuf };
  hlsManifestCache.set(key, entry);
  return entry;
}

async function fetchViaHlsRelay(targetUrl, extraHdrs = {}, timeoutMs = 10000) {
  const hdrJson = Object.keys(extraHdrs || {}).length ? JSON.stringify(extraHdrs) : '';
  const hdrQs = hdrJson ? `&headers=${encodeURIComponent(hdrJson)}` : '';
  const relays = /nexabloom\.top|megaplay\.buzz/i.test(targetUrl)
    ? ['https://upcloud.animanga.fun', 'https://megacloud.animanga.fun']
    : SERVER_HLS_RELAYS;
  let lastErr = null;
  for (const relay of relays) {
    try {
      const relayUrl = `${relay}/proxy?url=${encodeURIComponent(targetUrl)}${hdrQs}`;
      return await fastHttpGet(relayUrl, { timeoutMs });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('HLS relay failed');
}

function buildUpstreamHeaders(refUrl, originUrl, extraHdrs, rangeHdr = '') {
  const headers = { 'User-Agent': UA };
  if (refUrl) headers['Referer'] = refUrl;
  if (originUrl) headers['Origin'] = originUrl;
  if (extraHdrs && typeof extraHdrs === 'object') {
    for (const [k, v] of Object.entries(extraHdrs)) {
      const kTrim = String(k || '').trim();
      const val = String(v || '').trim();
      if (!kTrim || !val) continue;
      if (!RESTRICTED_HEADERS.has(kTrim.toLowerCase())) {
        headers[kTrim] = val;
      }
    }
  }
  if (rangeHdr && typeof rangeHdr === 'string') {
    headers['Range'] = rangeHdr;
  }
  return headers;
}

async function openUpstreamStream(url, headers, method, signal) {
  const resp = await fetch(url, {
    method: method === 'HEAD' ? 'HEAD' : 'GET',
    headers,
    redirect: 'follow',
    signal
  });
  if (!resp.ok && resp.status !== 206) {
    try { await resp.body?.cancel(); } catch {}
    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
  }
  return resp;
}

async function openViaHlsRelayStream(targetUrl, extraHdrs, rangeHdr, method, signal) {
  const hdrJson = Object.keys(extraHdrs || {}).length ? JSON.stringify(extraHdrs) : '';
  const hdrQs = hdrJson ? `&headers=${encodeURIComponent(hdrJson)}` : '';
  const relays = /nexabloom\.top|megaplay\.buzz/i.test(targetUrl)
    ? ['https://upcloud.animanga.fun', 'https://megacloud.animanga.fun']
    : SERVER_HLS_RELAYS;
  const reqHeaders = { 'User-Agent': UA };
  if (rangeHdr && typeof rangeHdr === 'string') reqHeaders['Range'] = rangeHdr;
  let lastErr = null;
  for (const relay of relays) {
    try {
      const relayUrl = `${relay}/proxy?url=${encodeURIComponent(targetUrl)}${hdrQs}`;
      return await openUpstreamStream(relayUrl, reqHeaders, method, signal);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('HLS relay stream failed');
}

async function readHeadFromReader(reader, minBytes = 24) {
  const chunks = [];
  let total = 0;
  let done = false;
  while (total < minBytes) {
    const step = await reader.read();
    if (step.done) {
      done = true;
      break;
    }
    if (step.value && step.value.length) {
      const b = Buffer.from(step.value.buffer, step.value.byteOffset, step.value.byteLength);
      chunks.push(b);
      total += b.length;
    }
  }
  return { head: chunks.length === 1 ? chunks[0] : Buffer.concat(chunks), done };
}

async function pumpReaderToResponse(reader, headBuf, alreadyDone, res) {
  const writeChunk = (buf) => new Promise((resolve, reject) => {
    if (res.writableEnded || res.destroyed) return resolve(false);
    if (res.write(buf)) return resolve(true);
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onErr);
    };
    const onDrain = () => { cleanup(); resolve(true); };
    const onClose = () => { cleanup(); resolve(false); };
    const onErr = (e) => { cleanup(); reject(e); };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onErr);
  });

  try {
    if (headBuf && headBuf.length > 0) {
      const ok = await writeChunk(headBuf);
      if (!ok) { try { await reader.cancel(); } catch {} return; }
    }
    if (!alreadyDone) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.length) continue;
        const ok = await writeChunk(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        if (!ok) { try { await reader.cancel(); } catch {} return; }
      }
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {
    try { await reader.cancel(); } catch {}
    if (!res.writableEnded && !res.destroyed) res.destroy();
  }
}

function normalizeMasterQualityHeight(w = 0, h = 0) {
  const width = Number(w) || 0;
  const height = Number(h) || 0;
  if (width >= 3600 || height >= 2000) return 2160;
  if (width >= 2400 || height >= 1350) return 1440;
  if (width >= 1800 || height >= 1000) return 1080;
  if (width >= 1200 || height >= 680) return 720;
  if (width >= 820 || height >= 460) return 480;
  if (width >= 600 || height >= 300) return 360;
  return height;
}

function filterMasterM3u8ByQualityTier(m3u8Text, qualityFilter) {
  const qRaw = String(qualityFilter || '').trim().toLowerCase();
  if (!qRaw || qRaw === 'auto' || qRaw === '-1' || !m3u8Text || !/#EXT-X-STREAM-INF/i.test(m3u8Text)) {
    return m3u8Text;
  }
  const lines = String(m3u8Text).split(/\r?\n/);
  const headerAndMediaLines = [];
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^#EXT-X-STREAM-INF:/i.test(ln)) {
      let uriIdx = i + 1;
      while (uriIdx < lines.length && (!lines[uriIdx].trim() || lines[uriIdx].trim().startsWith('#'))) {
        uriIdx++;
      }
      if (uriIdx < lines.length) {
        const resMatch = ln.match(/RESOLUTION=(\d+)x(\d+)/i);
        const bwMatch = ln.match(/BANDWIDTH=(\d+)/i);
        const w = resMatch ? Number(resMatch[1]) : 0;
        const h = resMatch ? Number(resMatch[2]) : 0;
        const bw = bwMatch ? Number(bwMatch[1]) : 0;
        variants.push({
          idx: variants.length,
          infLine: ln,
          uriLine: lines[uriIdx],
          stdHeight: normalizeMasterQualityHeight(w, h),
          bw
        });
        i = uriIdx;
        continue;
      }
    }
    headerAndMediaLines.push(ln);
  }
  if (!variants.length) return m3u8Text;

  let picked = null;
  const idxMatch = qRaw.match(/^idx:(\d+)$/);
  if (idxMatch) {
    picked = variants[Number(idxMatch[1])] || null;
  } else {
    const targetH = parseInt(qRaw.replace(/p$/i, ''), 10) || 0;
    if (targetH > 0) {
      const exact = variants.filter(v => v.stdHeight === targetH).sort((a, b) => b.bw - a.bw);
      if (exact.length) {
        picked = exact[0];
      } else {
        picked = variants.slice().sort((a, b) => Math.abs(a.stdHeight - targetH) - Math.abs(b.stdHeight - targetH) || b.bw - a.bw)[0];
      }
    }
  }
  if (!picked) return m3u8Text;
  const cleanHeader = headerAndMediaLines.filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''));
  return [...cleanHeader, picked.infLine, picked.uriLine, ''].join('\n');
}

function buildSynthMultiQualMasterM3u8({ v480 = '', v720 = '', headersJson = '', proxySegs = true, audioPid = 0, prefer480 = false } = {}) {
  const hdrParam = headersJson ? `&headers=${encodeURIComponent(headersJson)}` : '';
  const segFlag = proxySegs ? '&segs=1' : '';
  const apidParam = audioPid > 0 ? `&apid=${audioPid}` : '';
  const makeVarUrl = (raw) => `/api/hls-proxy/playlist.m3u8?url=${encodeURIComponent(raw)}${hdrParam}${segFlag}${apidParam}`;
  const v480Block = v480
    ? `#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480,NAME="480p"\n${makeVarUrl(v480)}`
    : '';
  const v720Block = v720
    ? `#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,NAME="720p"\n${makeVarUrl(v720)}`
    : '';
  const blocks = prefer480 ? [v480Block, v720Block] : [v720Block, v480Block];
  return ['#EXTM3U', '#EXT-X-VERSION:3', ...blocks.filter(Boolean), ''].join('\n');
}

async function handleHlsProxy(req, res, searchParams, isLiveTv = false, rawRel = '') {
  const targetUrl = searchParams.get('url') || '';
  let refUrl = searchParams.get('ref') || '';
  const headersJson = searchParams.get('headers') || '';
  const proxySegs = isLiveTv ? true : searchParams.get('segs') === '1';
  const rawMode = isLiveTv && searchParams.get('raw') === '1';
  const audioPid = !isLiveTv ? (parseInt(searchParams.get('apid') || '0', 10) || 0) : 0;
  const qualityFilter = !isLiveTv ? String(searchParams.get('q') || '').trim() : '';

  // Stateless synthetic adaptive Master M3U8 (e.g. Castle 480p + 720p Hindi/English with ?q= & &apid= support!)
  if (!isLiveTv && /\/synth-master\.m3u8$/i.test(rawRel)) {
    const v480 = String(searchParams.get('v480') || '').trim();
    const v720 = String(searchParams.get('v720') || '').trim();
    const prefer480 = searchParams.get('prefer480') === '1';
    if ((!v480 || !/^https?:\/\//i.test(v480)) && (!v720 || !/^https?:\/\//i.test(v720))) {
      return sendBuffer(req, res, 400, 'text/plain; charset=utf-8', Buffer.from('Invalid synthetic master variants'));
    }
    let m3u8 = buildSynthMultiQualMasterM3u8({
      v480: /^https?:\/\//i.test(v480) ? v480 : '',
      v720: /^https?:\/\//i.test(v720) ? v720 : '',
      headersJson,
      proxySegs: true,
      audioPid,
      prefer480
    });
    if (qualityFilter) {
      m3u8 = filterMasterM3u8ByQualityTier(m3u8, qualityFilter);
    }
    const rawBuf = Buffer.from(m3u8, 'utf8');
    const gzBuf = zlib.gzipSync(rawBuf, { level: 5 });
    return sendGzippableBuffer(req, res, 200, 'application/vnd.apple.mpegurl; charset=utf-8', rawBuf, gzBuf, 'public, max-age=30');
  }

  if (!targetUrl.trim() || !/^https?:\/\//i.test(targetUrl)) {
    return sendBuffer(req, res, 400, 'text/plain; charset=utf-8', Buffer.from('Invalid target url'));
  }

  const isAnimangaRelayUrl = /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(targetUrl);
  const needsIpRelay = !isLiveTv && !isAnimangaRelayUrl && /(limtx454mso\.com|:94\.249\.|nexabloom\.top|megaplay\.buzz)/i.test(targetUrl);
  const isSegmentPath = !rawMode && /\/(seg|init\.mp4|key\.bin)$/i.test(rawRel);

  let extraHdrs = {};
  if (!isAnimangaRelayUrl && headersJson.trim()) {
    try {
      const parsed = JSON.parse(headersJson);
      if (parsed && typeof parsed === 'object') extraHdrs = parsed;
    } catch {}
  }

  if (!isAnimangaRelayUrl && !refUrl && extraHdrs.Referer) {
    refUrl = String(extraHdrs.Referer);
  }
  // Ensure VOE Cloudflare workers always receive the required Vidnest Referer header
  if (!isAnimangaRelayUrl && !refUrl && /(web-utils\.|vidrift-cf\.)/i.test(targetUrl)) {
    refUrl = 'https://vidnest.fun/';
  }

  let originUrl = '';
  if (!isAnimangaRelayUrl && refUrl) {
    try {
      originUrl = new URL(refUrl).origin;
    } catch {}
  }

  const proxyPath = isLiveTv ? '/api/livetv-proxy' : '/api/hls-proxy';
  const manifestCacheKey = (!isLiveTv && !rawMode && !isSegmentPath)
    ? `${proxyPath}|${proxySegs ? 1 : 0}|${audioPid}|${targetUrl}|${refUrl}|${headersJson}`
    : '';

  // Fast 1ms RAM cache hit for M3U8 playlists (prevents duplicate downloads & enables 0ms iOS quality switching!)
  if (manifestCacheKey) {
    const cached = hlsManifestCache.get(manifestCacheKey);
    if (cached && (Date.now() - cached.ts < HLS_MANIFEST_CACHE_TTL)) {
      res.setHeader('X-Nova-Manifest-Cache', 'HIT');
      if (qualityFilter) {
        const filteredRaw = Buffer.from(filterMasterM3u8ByQualityTier(cached.raw.toString('utf8'), qualityFilter), 'utf8');
        const filteredGz = zlib.gzipSync(filteredRaw, { level: 5 });
        return sendGzippableBuffer(
          req, res, 200,
          'application/vnd.apple.mpegurl; charset=utf-8',
          filteredRaw, filteredGz,
          'public, max-age=25'
        );
      }
      return sendGzippableBuffer(
        req, res, 200,
        'application/vnd.apple.mpegurl; charset=utf-8',
        cached.raw, cached.gz,
        'public, max-age=25'
      );
    }
  }

  // ==================== STREAMING FAST-PATH FOR VIDEO SEGMENTS (/seg, /init.mp4, /key.bin) ====================
  if (isSegmentPath) {
    if (!isLiveTv) {
      const segHit = getHlsSegCache(targetUrl);
      if (segHit && segHit.buf?.length) {
        if (audioPid > 0) {
          const filtered = rewriteMpegTsSingleAudioPid(segHit.buf, audioPid);
          res.setHeader('X-Nova-Audio-Pid', String(audioPid));
          return sendCachedSegmentWithRange(req, res, { buf: filtered, ct: 'video/mp2t' });
        }
        return sendCachedSegmentWithRange(req, res, segHit);
      }
    }

    // Multi-audio MPEG-TS PID selection fast-path (Hindi / English / Original inside Castle & VidRock TS segments!)
    // Streams rewritten 188-byte TS packets on the fly (~50ms TTFB, <64KB RAM even on 10MB 1080p segments!)
    if (audioPid > 0 && /\/seg$/i.test(rawRel)) {
      const rangeHdr = req.headers['range'] || '';
      if (req.method === 'HEAD' || rangeHdr) {
        try {
          const up = await fetchUpstreamHlsResource(targetUrl, extraHdrs, refUrl, 18000);
          const rawBytes = up?.bytes;
          if (!rawBytes || !rawBytes.length) {
            return sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from('Empty upstream segment'));
          }
          const ct = sniffMediaContentType(rawBytes, up.contentType, targetUrl);
          if (!isLiveTv && rawBytes.length <= HLS_SEG_MAX_BYTES) {
            putHlsSegCache(targetUrl, rawBytes, ct);
          }
          const filtered = rewriteMpegTsSingleAudioPid(rawBytes, audioPid);
          res.setHeader('X-Nova-Audio-Pid', String(audioPid));
          return sendCachedSegmentWithRange(req, res, { buf: filtered, ct: 'video/mp2t' });
        } catch (err) {
          return sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from(`Upstream segment error: ${err?.message || String(err)}`));
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      const onReqClose = () => { if (!res.writableEnded) controller.abort(); };
      req.once('close', onReqClose);
      try {
        let upResp;
        if (needsIpRelay) {
          upResp = await openViaHlsRelayStream(targetUrl, extraHdrs, '', 'GET', controller.signal);
        } else {
          const upHdrs = buildUpstreamHeaders(
            isAnimangaRelayUrl ? '' : refUrl,
            isAnimangaRelayUrl ? '' : originUrl,
            isAnimangaRelayUrl ? null : extraHdrs,
            ''
          );
          try {
            upResp = await openUpstreamStream(targetUrl, upHdrs, 'GET', controller.signal);
          } catch (directErr) {
            if (!isLiveTv && !isAnimangaRelayUrl && /HTTP (403|404)/i.test(String(directErr?.message || ''))) {
              upResp = await openViaHlsRelayStream(targetUrl, extraHdrs, '', 'GET', controller.signal);
            } else {
              throw directErr;
            }
          }
        }
        if (!upResp.body) {
          return sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from('Empty upstream segment body'));
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'video/mp2t');
        res.setHeader('Cache-Control', 'public, max-age=180');
        res.setHeader('X-Nova-Audio-Pid', String(audioPid));

        let headerChunks = [];
        let headerBytes = 0;
        let initialized = false;
        let passthrough = false;
        let pmtPid = -1;
        let dropPids = null;
        let carry = Buffer.alloc(0);

        const writeOut = async (buf) => {
          if (!buf?.length || res.destroyed || res.writableEnded) return;
          if (!res.write(buf)) {
            await new Promise((resolve) => {
              const onDone = () => {
                res.off('drain', onDone);
                res.off('close', onDone);
                resolve();
              };
              res.once('drain', onDone);
              res.once('close', onDone);
            });
          }
        };

        const flushAligned = async (buf) => {
          const merged = carry.length ? Buffer.concat([carry, buf]) : buf;
          const fullLen = Math.floor(merged.length / 188) * 188;
          carry = merged.length > fullLen ? Buffer.from(merged.subarray(fullLen)) : Buffer.alloc(0);
          if (fullLen <= 0) return;
          const out = Buffer.allocUnsafe(fullLen);
          let outOff = 0;
          for (let off = 0; off < fullLen; off += 188) {
            if (merged[off] !== 0x47) continue;
            const pid = ((merged[off + 1] & 0x1f) << 8) | merged[off + 2];
            if (dropPids.has(pid)) continue;
            if (pid === pmtPid) {
              const rewritten = buildRewrittenPmtPacket(merged.subarray(off, off + 188), dropPids);
              rewritten.copy(out, outOff);
              outOff += 188;
            } else {
              merged.copy(out, outOff, off, off + 188);
              outOff += 188;
            }
          }
          if (outOff > 0) await writeOut(out.subarray(0, outOff));
        };

        const reader = upResp.body.getReader();
        try {
          while (!res.destroyed && !res.writableEnded) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            if (!chunk.length) continue;

            if (!initialized) {
              headerChunks.push(chunk);
              headerBytes += chunk.length;
              if (headerBytes < 16384) continue;
              const combined = Buffer.concat(headerChunks);
              headerChunks = [];
              const startOff = findMpegTsStartOffset(combined);
              const aligned = startOff > 0 ? combined.subarray(startOff) : combined;
              const info = startOff >= 0 ? inspectMpegTsAudioTracks(aligned) : { pmtPid: -1, audioTracks: [] };
              initialized = true;
              if (info.pmtPid > 0 && info.audioTracks.length >= 2 && info.audioTracks.some(t => t.pid === audioPid)) {
                pmtPid = info.pmtPid;
                dropPids = new Set(info.audioTracks.filter(t => t.pid !== audioPid).map(t => t.pid));
                await flushAligned(aligned);
              } else {
                passthrough = true;
                await writeOut(combined);
              }
            } else if (passthrough) {
              await writeOut(chunk);
            } else {
              await flushAligned(chunk);
            }
          }
          if (!initialized && headerChunks.length) {
            const combined = Buffer.concat(headerChunks);
            await writeOut(rewriteMpegTsSingleAudioPid(combined, audioPid));
          }
          if (!res.destroyed && !res.writableEnded) res.end();
        } finally {
          try { await reader.cancel(); } catch {}
        }
        return;
      } catch (err) {
        if (!res.headersSent) {
          return sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from(`Upstream TS stream error: ${err?.message || String(err)}`));
        }
        if (!res.writableEnded && !res.destroyed) res.destroy();
        return;
      } finally {
        clearTimeout(timer);
        req.off('close', onReqClose);
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const onReqClose = () => { if (!res.writableEnded) controller.abort(); };
    req.once('close', onReqClose);

    try {
      const rangeHdr = req.headers['range'] || '';
      let upResp;
      if (needsIpRelay) {
        upResp = await openViaHlsRelayStream(targetUrl, extraHdrs, rangeHdr, req.method, controller.signal);
      } else {
        const upHdrs = buildUpstreamHeaders(
          isAnimangaRelayUrl ? '' : refUrl,
          isAnimangaRelayUrl ? '' : originUrl,
          isAnimangaRelayUrl ? null : extraHdrs,
          rangeHdr
        );
        try {
          upResp = await openUpstreamStream(targetUrl, upHdrs, req.method, controller.signal);
        } catch (directErr) {
          if (!isLiveTv && !isAnimangaRelayUrl && /HTTP (403|404)/i.test(String(directErr?.message || ''))) {
            upResp = await openViaHlsRelayStream(targetUrl, extraHdrs, rangeHdr, req.method, controller.signal);
          } else {
            throw directErr;
          }
        }
      }

      if (req.method === 'HEAD' || !upResp.body) {
        const ct = sniffMediaContentType(null, upResp.headers.get('content-type') || '', targetUrl);
        res.statusCode = upResp.status;
        res.setHeader('Content-Type', ct);
        res.setHeader('Accept-Ranges', 'bytes');
        if (!isLiveTv) res.setHeader('Cache-Control', 'public, max-age=180');
        const cr = upResp.headers.get('content-range');
        if (cr) res.setHeader('Content-Range', cr);
        const cl = !upResp.headers.get('content-encoding') ? upResp.headers.get('content-length') : '';
        if (cl) res.setHeader('Content-Length', cl);
        res.end();
        return;
      }

      const reader = upResp.body.getReader();
      const { head, done } = await readHeadFromReader(reader, 200);

      // Edge case: upstream redirected a segment URL to an M3U8 sub-playlist -> collect & rewrite safely
      const headProbe = head.length >= 7
        ? head.subarray(0, Math.min(head.length, 64)).toString('utf8').replace(/^[\uFEFF\s]+/, '')
        : '';
      if (headProbe.startsWith('#EXTM3U')) {
        const parts = [head];
        if (!done) {
          while (true) {
            const step = await reader.read();
            if (step.done) break;
            if (step.value?.length) parts.push(Buffer.from(step.value.buffer, step.value.byteOffset, step.value.byteLength));
          }
        }
        const rawM3u8 = Buffer.concat(parts).toString('utf8');
        const usedRelay = isAnimangaRelayUrl || /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(upResp.url || '');
        const effRef = usedRelay ? '' : (refUrl || upResp.url || targetUrl);
        const effHdrs = usedRelay ? '' : headersJson;
        const rewritten = Buffer.from(convertM3u8ForProxy(rawM3u8, upResp.url || targetUrl, effRef, effHdrs, proxySegs, proxyPath, audioPid), 'utf8');
        const gz = zlib.gzipSync(rewritten, { level: 5 });
        return sendGzippableBuffer(req, res, 200, 'application/vnd.apple.mpegurl; charset=utf-8', rewritten, gz, isLiveTv ? '' : 'public, max-age=25');
      }

      const ct = sniffMediaContentType(head, upResp.headers.get('content-type') || '', targetUrl);
      res.statusCode = upResp.status;
      res.setHeader('Content-Type', ct);
      res.setHeader('Accept-Ranges', 'bytes');
      if (!isLiveTv) res.setHeader('Cache-Control', 'public, max-age=180');
      const cr = upResp.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      const cl = !upResp.headers.get('content-encoding') ? upResp.headers.get('content-length') : '';
      if (cl) res.setHeader('Content-Length', cl);

      await pumpReaderToResponse(reader, head, done, res);
    } catch (err) {
      if (!res.headersSent) {
        sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from(`Upstream segment error: ${err?.message || String(err)}`));
      } else if (!res.writableEnded && !res.destroyed) {
        res.destroy();
      }
    } finally {
      clearTimeout(timer);
      req.off('close', onReqClose);
    }
    return;
  }

  // ==================== PLAYLIST / GENERAL HLS PROXY (WITH GZIP + CACHE + RETRY) ====================
  try {
    const fetchOnce = async () => {
      if (needsIpRelay) {
        return fetchViaHlsRelay(targetUrl, extraHdrs, 11000);
      }
      try {
        return await fastHttpGet(targetUrl, {
          referer: isAnimangaRelayUrl ? '' : refUrl,
          origin: isAnimangaRelayUrl ? '' : originUrl,
          extraHeaders: isAnimangaRelayUrl ? null : extraHdrs,
          timeoutMs: 11000
        });
      } catch (directErr) {
        if (!isLiveTv && !isAnimangaRelayUrl && /HTTP (403|404)/i.test(String(directErr?.message || ''))) {
          return fetchViaHlsRelay(targetUrl, extraHdrs, 10000);
        }
        throw directErr;
      }
    };

    let up;
    const t0 = Date.now();
    try {
      up = await fetchOnce();
    } catch (firstErr) {
      // Single fast retry on transient upstream 502/503/network glitch
      if (Date.now() - t0 < 5500) {
        await new Promise(r => setTimeout(r, 280));
        up = await fetchOnce();
      } else {
        throw firstErr;
      }
    }

    const bytes = up.bytes;
    let isM3u8Payload = false;
    if (!rawMode && bytes.length >= 7 && bytes.length < 4194304) {
      const headProbe = bytes.subarray(0, Math.min(bytes.length, 64)).toString('utf8').replace(/^[\uFEFF\s]+/, '');
      if (headProbe.startsWith('#EXTM3U')) {
        isM3u8Payload = true;
      }
    }

    if (isM3u8Payload) {
      const rawM3u8 = bytes.toString('utf8');
      const usedRelay = isAnimangaRelayUrl || /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(up.finalUri || '');
      const effRef = usedRelay ? '' : (refUrl || up.finalUri);
      const effHdrs = usedRelay ? '' : headersJson;
      const rewrittenText = convertM3u8ForProxy(rawM3u8, up.finalUri, effRef, effHdrs, proxySegs, proxyPath, audioPid);
      const rewrittenBuf = Buffer.from(rewrittenText, 'utf8');
      if (manifestCacheKey) {
        const entry = putHlsManifestCache(manifestCacheKey, rewrittenBuf);
        if (qualityFilter) {
          const filteredRaw = Buffer.from(filterMasterM3u8ByQualityTier(rewrittenText, qualityFilter), 'utf8');
          const filteredGz = zlib.gzipSync(filteredRaw, { level: 5 });
          return sendGzippableBuffer(
            req, res, 200,
            'application/vnd.apple.mpegurl; charset=utf-8',
            filteredRaw, filteredGz,
            'public, max-age=25'
          );
        }
        return sendGzippableBuffer(
          req, res, 200,
          'application/vnd.apple.mpegurl; charset=utf-8',
          entry.raw, entry.gz,
          'public, max-age=25'
        );
      }
      const outBuf = qualityFilter
        ? Buffer.from(filterMasterM3u8ByQualityTier(rewrittenText, qualityFilter), 'utf8')
        : rewrittenBuf;
      const gz = zlib.gzipSync(outBuf, { level: 5 });
      return sendGzippableBuffer(req, res, 200, 'application/vnd.apple.mpegurl; charset=utf-8', outBuf, gz, '');
    } else {
      const outBytes = (!rawMode && audioPid > 0) ? rewriteMpegTsSingleAudioPid(bytes, audioPid) : bytes;
      const ct = rawMode ? (up.contentType || 'text/plain; charset=utf-8') : (audioPid > 0 ? 'video/mp2t' : sniffMediaContentType(outBytes, up.contentType, targetUrl));
      if (!rawMode && audioPid > 0) res.setHeader('X-Nova-Audio-Pid', String(audioPid));
      res.setHeader('Accept-Ranges', 'bytes');
      if (!isLiveTv) res.setHeader('Cache-Control', 'public, max-age=180');
      const rangeHdr = req.headers['range'];
      const rangeMatch = typeof rangeHdr === 'string' ? rangeHdr.match(/bytes=(\d+)-(\d*)/i) : null;
      if (rangeMatch && outBytes.length > 0) {
        const start = Math.min(Number(rangeMatch[1]), outBytes.length - 1);
        const end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), outBytes.length - 1) : outBytes.length - 1;
        if (start <= end) {
          const slice = outBytes.subarray(start, end + 1);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${outBytes.length}`);
          sendBuffer(req, res, 206, ct, slice);
          return;
        }
      }
      sendBuffer(req, res, 200, ct, outBytes);
    }
  } catch (err) {
    sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from(`Upstream proxy error: ${err?.message || String(err)}`));
  }
}

async function handleMediaProxy(req, res, searchParams) {
  const targetUrl = searchParams.get('url') || '';
  const refUrl = searchParams.get('ref') || '';

  if (!targetUrl.trim() || !/^https?:\/\//i.test(targetUrl)) {
    return sendBuffer(req, res, 400, 'text/plain; charset=utf-8', Buffer.from('Invalid media url'));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  req.on('close', () => controller.abort());

  try {
    const headers = { 'User-Agent': UA };
    if (refUrl) {
      headers['Referer'] = refUrl;
      try {
        headers['Origin'] = new URL(refUrl).origin;
      } catch {}
    }

    const rangeHdr = req.headers['range'];
    const maxChunk = 4194304; // 4 MB chunk window
    const match = typeof rangeHdr === 'string' ? rangeHdr.match(/bytes=(\d+)-(\d*)/i) : null;
    if (match) {
      const rStart = Number(match[1]);
      if (match[2]) {
        let rEnd = Number(match[2]);
        if (rEnd - rStart > maxChunk) rEnd = rStart + maxChunk - 1;
        headers['Range'] = `bytes=${rStart}-${rEnd}`;
      } else {
        headers['Range'] = `bytes=${rStart}-${rStart + maxChunk - 1}`;
      }
    } else if (req.method === 'GET') {
      headers['Range'] = `bytes=0-${maxChunk - 1}`;
    }

    const upResp = await fetch(targetUrl, {
      method: req.method,
      headers,
      redirect: 'follow',
      signal: controller.signal
    });

    res.statusCode = upResp.status;
    let upCt = upResp.headers.get('content-type') || '';
    if (/\.mkv(\?|$)/i.test(targetUrl) || /matroska/i.test(upCt)) {
      upCt = 'video/x-matroska';
    } else if (/\.webm(\?|$)/i.test(targetUrl) || /webm/i.test(upCt)) {
      upCt = 'video/webm';
    } else if (!upCt || /octet-stream/i.test(upCt)) {
      upCt = 'video/mp4';
    }
    res.setHeader('Content-Type', upCt);
    res.setHeader('Accept-Ranges', 'bytes');

    const cr = upResp.headers.get('content-range');
    if (cr) res.setHeader('Content-Range', cr);
    const cl = upResp.headers.get('content-length');
    if (cl) res.setHeader('Content-Length', cl);

    if (req.method === 'HEAD' || !upResp.body) {
      res.end();
    } else {
      Readable.fromWeb(upResp.body).pipe(res);
    }
  } catch {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end('Upstream media proxy error');
    } else {
      res.destroy();
    }
  } finally {
    clearTimeout(timer);
  }
}

const trailerCache = new Map(); // `${type}:${id}` -> { key, name, ts }
const ogMetaCache = new Map(); // slugOrKey -> { meta, ts }

function escapeHtmlAttr(val) {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function slugifyServer(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'title';
}

function decodeVirtualIdServer(rawId) {
  const n = Number(rawId);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 20000000) return { mediaType: 'tv', tmdbId: n - 20000000 };
  if (n >= 10000000) return { mediaType: 'movie', tmdbId: n - 10000000 };
  return { mediaType: 'movie', tmdbId: n };
}

function getRequestOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (host.includes('localhost') || host.startsWith('127.') ? 'http' : 'https');
  if (!host || host.includes('localhost') || host.startsWith('127.')) {
    return host ? `${proto}://${host}` : 'https://novaplay.cloud.run';
  }
  return `${proto}://${host}`;
}

function truncateText(text, maxLen = 165) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

async function handleTrailerLookup(req, res, searchParams) {
  const mType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(searchParams.get('id') || 0);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"key":""}'));
  }
  const cacheKey = `${mType}:${tmdbId}`;
  const cached = trailerCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 12 * 60 * 60 * 1000) {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, key: cached.key, name: cached.name, cached: true })));
  }

  let key = '';
  let name = '';
  try {
    const data = await tmdbServerFetch(`/${mType}/${tmdbId}/videos`, { language: 'en-US' }, 3500);
    const list = Array.isArray(data?.results) ? data.results.filter(v => String(v?.site || '').toLowerCase() === 'youtube' && v?.key) : [];
    const pick =
      list.find(v => v.type === 'Trailer' && v.official) ||
      list.find(v => v.type === 'Trailer') ||
      list.find(v => v.type === 'Teaser' && v.official) ||
      list.find(v => v.type === 'Teaser') ||
      list.find(v => v.type === 'Clip') ||
      list[0];
    if (pick?.key) {
      key = String(pick.key);
      name = String(pick.name || 'Official Trailer');
    }
  } catch {}

  trailerCache.set(cacheKey, { key, name, ts: Date.now() });
  if (trailerCache.size > 400) {
    const oldest = trailerCache.keys().next().value;
    if (oldest) trailerCache.delete(oldest);
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, key, name, cached: false })));
}

async function resolveWatchOgMeta(slug, searchParams) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  const qId = searchParams?.get?.('id') || '';
  const cacheKey = cleanSlug || `id:${qId}`;

  // 1. Instant 0ms lookup from liveCatalog (5,000+ verified items)
  let item = null;
  if (cleanSlug) {
    item = await liveCatalog.findItemBySlug(cleanSlug).catch(() => null);
  }
  if (!item && qId) {
    const decoded = decodeVirtualIdServer(qId);
    if (decoded) {
      item = await liveCatalog.findItemById(decoded.mediaType, decoded.tmdbId).catch(() => null);
    }
  }

  if (item) {
    const year = String(item.release_date || item.first_air_date || '').slice(0, 4);
    const rating = Number(item.vote_average || 0);
    return {
      title: String(item.title || item.name || 'NOVA PLAY'),
      year,
      mediaType: item.media_type === 'tv' ? 'tv' : 'movie',
      overview: String(item.overview || ''),
      rating: rating > 0 ? rating.toFixed(1) : '',
      backdropPath: String(item.backdrop_path || ''),
      posterPath: String(item.poster_path || ''),
      hasHindi: Boolean(item.has_hindi),
      hasEnglish: Boolean(item.has_english),
      releaseDate: String(item.release_date || item.first_air_date || ''),
      slug: cleanSlug || slugifyServer(item.title || item.id)
    };
  }

  // 2. Cached TMDB fallback (capped at 1.4s so normal page loads are never slowed down)
  if (cacheKey) {
    const hit = ogMetaCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < 6 * 60 * 60 * 1000) {
      return hit.meta;
    }
  }

  let resolved = null;
  try {
    if (qId) {
      const decoded = decodeVirtualIdServer(qId);
      if (decoded) {
        const d = await tmdbServerFetch(`/${decoded.mediaType}/${decoded.tmdbId}`, { language: 'en-US' }, 1400);
        if (d && (d.title || d.name)) {
          resolved = {
            title: String(d.title || d.name),
            year: String(d.release_date || d.first_air_date || '').slice(0, 4),
            mediaType: decoded.mediaType,
            overview: String(d.overview || ''),
            rating: Number(d.vote_average || 0) > 0 ? Number(d.vote_average).toFixed(1) : '',
            backdropPath: String(d.backdrop_path || ''),
            posterPath: String(d.poster_path || ''),
            hasHindi: false,
            hasEnglish: true,
            releaseDate: String(d.release_date || d.first_air_date || ''),
            slug: cleanSlug || slugifyServer(d.title || d.name)
          };
        }
      }
    } else if (cleanSlug) {
      const query = cleanSlug.replace(/-/g, ' ').trim();
      const d = await tmdbServerFetch('/search/multi', { query, include_adult: 'false', language: 'en-US' }, 1400);
      const list = Array.isArray(d?.results) ? d.results.filter(r => r.media_type === 'movie' || r.media_type === 'tv') : [];
      const exact = list.find(r => slugifyServer(r.title || r.name) === cleanSlug) || list[0];
      if (exact && (exact.title || exact.name)) {
        resolved = {
          title: String(exact.title || exact.name),
          year: String(exact.release_date || exact.first_air_date || '').slice(0, 4),
          mediaType: exact.media_type === 'tv' ? 'tv' : 'movie',
          overview: String(exact.overview || ''),
          rating: Number(exact.vote_average || 0) > 0 ? Number(exact.vote_average).toFixed(1) : '',
          backdropPath: String(exact.backdrop_path || ''),
          posterPath: String(exact.poster_path || ''),
          hasHindi: false,
          hasEnglish: true,
          releaseDate: String(exact.release_date || exact.first_air_date || ''),
          slug: cleanSlug
        };
      }
    }
  } catch {}

  if (!resolved && cleanSlug) {
    const pretty = cleanSlug
      .split('-')
      .filter(Boolean)
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
    resolved = {
      title: pretty || 'NOVA PLAY',
      year: '',
      mediaType: 'movie',
      overview: 'Watch online free in 4K HDR with Dual Audio (Hindi & English) and Bangla/English Subtitles on NOVA PLAY.',
      rating: '',
      backdropPath: '',
      posterPath: '',
      hasHindi: false,
      hasEnglish: true,
      releaseDate: '',
      slug: cleanSlug
    };
  }

  if (resolved && cacheKey) {
    ogMetaCache.set(cacheKey, { meta: resolved, ts: Date.now() });
    if (ogMetaCache.size > 300) {
      const oldest = ogMetaCache.keys().next().value;
      if (oldest) ogMetaCache.delete(oldest);
    }
  }
  return resolved;
}

function buildWatchSeoHeadTags(meta, origin) {
  if (!meta) return '';
  const titleWithYear = meta.year ? `${meta.title} (${meta.year})` : meta.title;
  const ratingBadge = meta.rating ? `★ ${meta.rating}` : '';
  const audioTag = meta.hasHindi ? 'Hindi & English Dual Audio' : '4K Ultra HD';
  const pageTitle = `${titleWithYear} — Watch Free ${audioTag} | NOVA PLAY`;
  const ogTitle = ratingBadge
    ? `${titleWithYear} • ${ratingBadge} | Watch on NOVA PLAY`
    : `${titleWithYear} | Watch Free on NOVA PLAY`;

  const descParts = [];
  if (ratingBadge) descParts.push(ratingBadge);
  descParts.push(meta.mediaType === 'tv' ? 'TV Series' : 'Movie');
  descParts.push(audioTag);
  const lead = descParts.join(' • ');
  const rawDesc = meta.overview
    ? `${lead} — ${meta.overview}`
    : `${lead} — Stream free in 4K HDR on NOVA PLAY with ad-free custom player & subtitles.`;
  const description = truncateText(rawDesc, 190);

  let ogImage = `${origin}/assets/nova-play-logo-full.jpg`;
  let ogWidth = '1280';
  let ogHeight = '720';
  if (meta.backdropPath) {
    ogImage = `https://image.tmdb.org/t/p/w1280${meta.backdropPath}`;
    ogWidth = '1280';
    ogHeight = '720';
  } else if (meta.posterPath) {
    ogImage = `https://image.tmdb.org/t/p/w780${meta.posterPath}`;
    ogWidth = '780';
    ogHeight = '1170';
  }

  const canonicalUrl = `${origin}/watch/${encodeURIComponent(meta.slug || slugifyServer(meta.title))}`;
  const ogType = meta.mediaType === 'tv' ? 'video.tv_show' : 'video.movie';

  const jsonLdObj = {
    '@context': 'https://schema.org',
    '@type': meta.mediaType === 'tv' ? 'TVSeries' : 'Movie',
    name: meta.title,
    url: canonicalUrl,
    image: ogImage,
    description
  };
  if (meta.releaseDate) jsonLdObj.datePublished = meta.releaseDate;
  if (meta.rating) {
    jsonLdObj.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: meta.rating,
      bestRating: '10',
      ratingCount: 100
    };
  }
  const safeJsonLd = JSON.stringify(jsonLdObj).replace(/<\/script/gi, '<\\/script');

  return {
    pageTitle,
    tagsHtml: [
      `<meta name="description" content="${escapeHtmlAttr(description)}"/>`,
      `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}"/>`,
      `<meta property="og:site_name" content="NOVA PLAY"/>`,
      `<meta property="og:type" content="${ogType}"/>`,
      `<meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}"/>`,
      `<meta property="og:title" content="${escapeHtmlAttr(ogTitle)}"/>`,
      `<meta property="og:description" content="${escapeHtmlAttr(description)}"/>`,
      `<meta property="og:image" content="${escapeHtmlAttr(ogImage)}"/>`,
      `<meta property="og:image:width" content="${ogWidth}"/>`,
      `<meta property="og:image:height" content="${ogHeight}"/>`,
      `<meta property="og:image:alt" content="${escapeHtmlAttr(titleWithYear)}"/>`,
      `<meta name="twitter:card" content="summary_large_image"/>`,
      `<meta name="twitter:title" content="${escapeHtmlAttr(ogTitle)}"/>`,
      `<meta name="twitter:description" content="${escapeHtmlAttr(description)}"/>`,
      `<meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}"/>`,
      `<script type="application/ld+json">${safeJsonLd}</script>`
    ].join('\n  ')
  };
}

function handleRobotsTxt(req, res) {
  const origin = getRequestOrigin(req);
  const text = `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`;
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return sendBuffer(req, res, 200, 'text/plain; charset=utf-8', Buffer.from(text, 'utf8'));
}

function handleSitemapXml(req, res) {
  const origin = getRequestOrigin(req);
  const items = liveCatalog.getSnapshotItems(500);
  const seen = new Set();
  const urls = [`  <url><loc>${escapeHtmlAttr(origin)}/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url>`];
  for (const item of items) {
    const s = slugifyServer(item.title || item.id);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    const lastmod = String(item.verified_at || item.release_date || '').slice(0, 10);
    const lmTag = /^\d{4}-\d{2}-\d{2}$/.test(lastmod) ? `<lastmod>${lastmod}</lastmod>` : '';
    urls.push(`  <url><loc>${escapeHtmlAttr(origin)}/watch/${encodeURIComponent(s)}</loc>${lmTag}<priority>0.8</priority></url>`);
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  res.setHeader('Cache-Control', 'public, max-age=1800');
  return sendBuffer(req, res, 200, 'application/xml; charset=utf-8', Buffer.from(xml, 'utf8'));
}

const STATIC_COMPRESSIBLE_EXTS = new Set([
  '.js', '.mjs', '.css', '.html', '.json', '.svg', '.webmanifest', '.m3u', '.txt', '.xml'
]);
const STATIC_MEDIA_CACHE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.svg', '.woff', '.woff2'
]);
const staticFileCache = new Map(); // fullPath -> { mtimeMs, size, rawBuf, gzBuf, etag }

function getCachedStaticAsset(fullPath, ext) {
  const st = fs.statSync(fullPath);
  const hit = staticFileCache.get(fullPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit;
  }
  const rawBuf = fs.readFileSync(fullPath);
  const gzBuf = (STATIC_COMPRESSIBLE_EXTS.has(ext) && rawBuf.length >= 1024)
    ? zlib.gzipSync(rawBuf, { level: 6 })
    : null;
  const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
  const entry = { mtimeMs: st.mtimeMs, size: st.size, rawBuf, gzBuf, etag };
  if (staticFileCache.size > 100) {
    const oldest = staticFileCache.keys().next().value;
    if (oldest) staticFileCache.delete(oldest);
  }
  staticFileCache.set(fullPath, entry);
  return entry;
}

async function handleStatic(req, res, rawRel, searchParams) {
  let relPath = rawRel || 'index.html';
  let injectBase = false;
  let watchSlug = '';

  const watchMatch = rawRel.match(/^watch\/([^/]+)$/);
  if (watchMatch) {
    relPath = 'details.html';
    injectBase = true;
    watchSlug = watchMatch[1];
  } else if (/^actor\/[^/]+$/.test(rawRel)) {
    relPath = 'actor.html';
    injectBase = true;
  } else {
    const assetMatch = rawRel.match(/^(watch|actor)\/assets\/(.+)$/);
    if (assetMatch) {
      relPath = `assets/${assetMatch[2]}`;
    }
  }

  const relNormalized = path.posix.normalize('/' + String(relPath || '').replace(/\\/g, '/')).replace(/^\/+/, '');
  const relSegments = relNormalized.split('/').filter(Boolean);
  const blockedTopDirs = new Set(['node_modules', 'backup', 'data']);
  const blockedExact = new Set(['index.js', 'package.json', 'package-lock.json', 'bun.lock', 'firestore.rules']);
  if (
    relSegments.some(seg => seg.startsWith('.')) ||
    (relSegments.length > 0 && blockedTopDirs.has(relSegments[0].toLowerCase())) ||
    blockedExact.has(relNormalized.toLowerCase()) ||
    /\.(mjs|ps1|bat|sh|lock|env)$/i.test(relNormalized) ||
    /^firebase-.*\.json$/i.test(relNormalized)
  ) {
    return sendBuffer(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('404 Not Found'));
  }

  let fullPath = path.resolve(ROOT, relNormalized);
  const rootPrefix = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;

  if (fullPath.startsWith(rootPrefix) && !fs.existsSync(fullPath) && !path.extname(fullPath)) {
    const htmlCand = `${fullPath}.html`;
    if (fs.existsSync(htmlCand) && fs.statSync(htmlCand).isFile()) {
      fullPath = htmlCand;
    }
  }

  if (!fullPath.startsWith(rootPrefix) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return sendBuffer(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('404 Not Found'));
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  const isDetailsWatchPage = ext === '.html' && (Boolean(watchSlug) || relPath === 'details.html');
  if ((injectBase || isDetailsWatchPage) && ext === '.html') {
    const cached = getCachedStaticAsset(fullPath, ext);
    let htmlText = cached.rawBuf.toString('utf8');
    if (injectBase && !/<base /i.test(htmlText)) {
      htmlText = htmlText.replace(/<head([^>]*)>/i, '<head$1><base href="/">');
    }
    if (isDetailsWatchPage && (watchSlug || searchParams?.get?.('id'))) {
      try {
        const ua = String(req.headers['user-agent'] || '');
        const isSocialBot = /facebookexternalhit|WhatsApp|TelegramBot|Twitterbot|Discordbot|Slackbot|LinkedInBot|Googlebot/i.test(ua);
        const ogPromise = resolveWatchOgMeta(watchSlug, searchParams);
        const meta = isSocialBot
          ? await ogPromise
          : await Promise.race([ogPromise, new Promise((r) => setTimeout(() => r(null), 350))]);
        const seo = meta ? buildWatchSeoHeadTags(meta, getRequestOrigin(req)) : null;
        if (seo && seo.tagsHtml) {
          htmlText = htmlText.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(seo.pageTitle)}</title>\n  ${seo.tagsHtml}`);
        }
      } catch {}
    }
    const rawBuf = Buffer.from(htmlText, 'utf8');
    const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
    const gzBuf = acceptEnc.includes('gzip') ? zlib.gzipSync(rawBuf, { level: 5 }) : null;
    return sendGzippableBuffer(req, res, 200, contentType, rawBuf, gzBuf, 'no-cache, must-revalidate');
  }

  const cached = getCachedStaticAsset(fullPath, ext);
  const isSw = relNormalized.toLowerCase() === 'service-worker.js';
  const hasVersionParam = Boolean(searchParams && searchParams.has('v'));
  let cacheControl = 'no-cache, must-revalidate';
  if (isSw) {
    cacheControl = 'no-cache, must-revalidate';
  } else if (hasVersionParam && (ext === '.js' || ext === '.css' || STATIC_MEDIA_CACHE_EXTS.has(ext) || ext === '.webmanifest')) {
    cacheControl = 'public, max-age=31536000, immutable';
  } else if (STATIC_MEDIA_CACHE_EXTS.has(ext)) {
    cacheControl = 'public, max-age=86400, stale-while-revalidate=604800';
  } else if (ext === '.js' || ext === '.css') {
    cacheControl = 'public, max-age=3600, stale-while-revalidate=86400';
  }

  res.setHeader('ETag', cached.etag);
  if (String(req.headers['if-none-match'] || '').trim() === cached.etag) {
    res.setHeader('Cache-Control', cacheControl);
    res.statusCode = 304;
    res.end();
    return;
  }

  return sendGzippableBuffer(req, res, 200, contentType, cached.rawBuf, cached.gzBuf, cacheControl);
}

async function handlePromoxProxy(req, res, searchParams) {
  const apiPath = searchParams.get('path') || '';
  if (!apiPath.startsWith('/') || apiPath.startsWith('//') || apiPath.length > 512) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"error":"Invalid promox path"}'));
  }

  const shouldRetryCore = /^\/(flixhq|primesrc)\//i.test(apiPath);
  const fetchPromoxOnce = async (pathStr, timeoutMs) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`https://promox.vidnest.fun${pathStr}`, {
        method: 'GET',
        headers: {
          'User-Agent': UA,
          'Referer': 'https://vidnest.fun/',
          'Origin': 'https://vidnest.fun',
          'Accept': 'application/json, text/plain, */*'
        },
        redirect: 'follow',
        signal: controller.signal
      });
      const bytes = Buffer.from(await resp.arrayBuffer());
      const ct = resp.headers.get('content-type') || 'application/json; charset=utf-8';
      return { status: resp.status, ct, bytes };
    } finally {
      clearTimeout(timer);
    }
  };

  const t0 = Date.now();
  try {
    let result = await fetchPromoxOnce(apiPath, 11500);
    if (shouldRetryCore && (result.status >= 500 || result.status === 429) && (Date.now() - t0 < 5500)) {
      await new Promise(r => setTimeout(r, 350));
      const freshNonce = crypto.randomBytes(16).toString('base64url');
      const retryPath = /([?&])_n=[^&]*/.test(apiPath)
        ? apiPath.replace(/([?&])_n=[^&]*/, `$1_n=${encodeURIComponent(freshNonce)}`)
        : `${apiPath}${apiPath.includes('?') ? '&' : '?'}_n=${encodeURIComponent(freshNonce)}`;
      result = await fetchPromoxOnce(retryPath, 8000);
    }
    sendBuffer(req, res, result.status, result.ct, result.bytes);
  } catch (err) {
    if (shouldRetryCore && (Date.now() - t0 < 5500)) {
      try {
        await new Promise(r => setTimeout(r, 350));
        const freshNonce = crypto.randomBytes(16).toString('base64url');
        const retryPath = /([?&])_n=[^&]*/.test(apiPath)
          ? apiPath.replace(/([?&])_n=[^&]*/, `$1_n=${encodeURIComponent(freshNonce)}`)
          : `${apiPath}${apiPath.includes('?') ? '&' : '?'}_n=${encodeURIComponent(freshNonce)}`;
        const retryRes = await fetchPromoxOnce(retryPath, 8000);
        return sendBuffer(req, res, retryRes.status, retryRes.ct, retryRes.bytes);
      } catch {}
    }
    const msg = JSON.stringify({ error: err?.message || String(err) });
    sendBuffer(req, res, 502, 'application/json; charset=utf-8', Buffer.from(msg, 'utf8'));
  }
}

const SUB_LANG_INFO = {
  ben: { name: 'Bengali (বাংলা)', code: 'bn', prio: 1 },
  eng: { name: 'English', code: 'en', prio: 2 },
  hin: { name: 'Hindi (हिन्दी)', code: 'hi', prio: 3 },
  urd: { name: 'Urdu', code: 'ur', prio: 4 },
  ara: { name: 'Arabic', code: 'ar', prio: 5 },
  spa: { name: 'Spanish', code: 'es', prio: 6 },
  fra: { name: 'French', code: 'fr', prio: 7 },
  fre: { name: 'French', code: 'fr', prio: 7 },
  tam: { name: 'Tamil', code: 'ta', prio: 8 },
  tel: { name: 'Telugu', code: 'te', prio: 9 },
  mal: { name: 'Malayalam', code: 'ml', prio: 10 },
  kan: { name: 'Kannada', code: 'kn', prio: 11 },
  ind: { name: 'Indonesian', code: 'id', prio: 12 },
  tur: { name: 'Turkish', code: 'tr', prio: 13 },
  kor: { name: 'Korean', code: 'ko', prio: 14 },
  jpn: { name: 'Japanese', code: 'ja', prio: 15 },
  deu: { name: 'German', code: 'de', prio: 16 },
  ger: { name: 'German', code: 'de', prio: 16 },
  por: { name: 'Portuguese', code: 'pt', prio: 17 },
  pob: { name: 'Portuguese (BR)', code: 'pt', prio: 18 },
  ita: { name: 'Italian', code: 'it', prio: 19 },
  rus: { name: 'Russian', code: 'ru', prio: 20 },
  zho: { name: 'Chinese', code: 'zh', prio: 21 },
  zht: { name: 'Chinese (Trad)', code: 'zh', prio: 22 },
  chi: { name: 'Chinese', code: 'zh', prio: 21 },
  tha: { name: 'Thai', code: 'th', prio: 23 },
  vie: { name: 'Vietnamese', code: 'vi', prio: 24 },
  msa: { name: 'Malay', code: 'ms', prio: 25 },
  fas: { name: 'Persian', code: 'fa', prio: 26 },
  nld: { name: 'Dutch', code: 'nl', prio: 27 },
  pol: { name: 'Polish', code: 'pl', prio: 28 },
  swe: { name: 'Swedish', code: 'sv', prio: 29 },
  ell: { name: 'Greek', code: 'el', prio: 30 },
  heb: { name: 'Hebrew', code: 'he', prio: 31 },
  ron: { name: 'Romanian', code: 'ro', prio: 32 },
  hun: { name: 'Hungarian', code: 'hu', prio: 33 },
  ces: { name: 'Czech', code: 'cs', prio: 34 },
  hrv: { name: 'Croatian', code: 'hr', prio: 35 }
};

function srtToVttServer(rawText) {
  const txt = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!txt) return 'WEBVTT\n\n';
  if (/^WEBVTT/i.test(txt)) return txt;
  const converted = txt
    .replace(/^\d+\s*\n(?=\d{1,2}:\d{2}:\d{2}[,.]\d{3})/gm, '')
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}

async function handleSubtitles(req, res, searchParams) {
  const mType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const imdb = String(searchParams.get('imdb') || '').trim();
  const season = searchParams.get('s') || '1';
  const episode = searchParams.get('e') || '1';

  if (!/^tt\d+$/i.test(imdb)) {
    return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from('{"ok":true,"subtitles":[]}'));
  }

  const osUrl = mType === 'tv'
    ? `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(imdb)}:${encodeURIComponent(season)}:${encodeURIComponent(episode)}.json`
    : `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(imdb)}.json`;

  try {
    const up = await fastHttpGet(osUrl, { timeoutMs: 8500 });
    const parsed = JSON.parse(up.bytes.toString('utf8'));
    const rawList = Array.isArray(parsed?.subtitles) ? parsed.subtitles : [];

    const byLang = new Map();
    for (const item of rawList) {
      if (!item?.url) continue;
      const rawCode = String(item.lang || 'und').toLowerCase().trim();
      const info = SUB_LANG_INFO[rawCode] || { name: rawCode.toUpperCase(), code: rawCode.slice(0, 2) || 'en', prio: 99 };
      const maxPerLang = info.prio <= 5 ? 3 : 1;
      const list = byLang.get(info.name) || [];
      if (list.length >= maxPerLang) continue;
      list.push({
        label: list.length === 0 ? info.name : `${info.name} #${list.length + 1}`,
        baseLang: info.name,
        lang: info.code,
        prio: info.prio,
        url: item.url,
        source: 'OpenSubtitles'
      });
      byLang.set(info.name, list);
    }

    const flattened = [...byLang.values()]
      .flat()
      .sort((a, b) => (a.prio - b.prio) || a.label.localeCompare(b.label))
      .slice(0, 40)
      .map(({ prio, ...rest }) => rest);

    sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, subtitles: flattened }), 'utf8'));
  } catch (err) {
    sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: false, subtitles: [], error: err?.message || String(err) }), 'utf8'));
  }
}

const PROMOX_SECRET_SERVER = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2';
const ANIME_STREAM_HDRS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:137.0) Gecko/20100101 Firefox/137.0',
  accept: '*/*',
  origin: 'https://megaplay.buzz',
  referer: 'https://megaplay.buzz/'
};
const anilistCandidateCache = new Map();

function normalizeAnimeTitleKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/\(\d{4}\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function fetchPromoxServerJson(apiPath, timeoutMs = 8500) {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const sep = apiPath.includes('?') ? '&' : '?';
  const url = `https://promox.vidnest.fun${apiPath}${sep}_n=${encodeURIComponent(nonce)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': UA,
        Referer: 'https://vidnest.fun/',
        Origin: 'https://vidnest.fun',
        Accept: 'application/json, text/plain, */*'
      },
      redirect: 'follow',
      signal: controller.signal
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const payload = await resp.json();
    if (!payload || payload.v !== 2 || !payload.d) return payload;
    const key = crypto.createHash('sha256').update(`${payload.n}|${PROMOX_SECRET_SERVER}`).digest();
    const raw = Buffer.from(String(payload.d).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } finally {
    clearTimeout(timer);
  }
}

async function searchAniListByTitle(searchText, timeoutMs = 5000) {
  const q = String(searchText || '').trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
      body: JSON.stringify({
        query: 'query ($search: String) { Page(perPage: 12) { media(search: $search, type: ANIME) { id title { romaji english native } startDate { year } episodes format } } }',
        variables: { search: q }
      }),
      signal: controller.signal
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data?.data?.Page?.media) ? data.data.Page.media : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function resolveAniListCandidates(mediaType, tmdbId, title, year, season) {
  const cacheKey = `${mediaType}:${tmdbId}:${normalizeAnimeTitleKey(title)}:${year}:${season}`;
  const cached = anilistCandidateCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts < 60 * 60 * 1000)) {
    return cached.ids;
  }

  const isMovie = mediaType === 'movie';
  const targetYear = Number(year) || 0;
  const targetSeason = Math.max(1, Number(season) || 1);
  const normTarget = normalizeAnimeTitleKey(title);

  const tasks = [];
  if (tmdbId && (!isMovie && targetSeason === 1 || isMovie)) {
    tasks.push(
      fastHttpGet(`https://api.ani.zip/mappings?themoviedb_id=${encodeURIComponent(tmdbId)}`, { timeoutMs: 4200 })
        .then(r => {
          const j = JSON.parse(r.bytes.toString('utf8'));
          const aid = Number(j?.mappings?.anilist_id || 0);
          return aid > 0 ? { kind: 'anizip', id: aid } : null;
        })
        .catch(() => null)
    );
  }
  if (title) {
    tasks.push(searchAniListByTitle(title).then(list => ({ kind: 'base', list })));
    if (!isMovie && targetSeason > 1) {
      tasks.push(searchAniListByTitle(`${title} Season ${targetSeason}`).then(list => ({ kind: 'season', list })));
    }
  }

  const results = await Promise.all(tasks);
  const scored = new Map();
  const addScore = (id, pts) => {
    const nid = Number(id || 0);
    if (!nid) return;
    scored.set(nid, Math.max(scored.get(nid) || -999, pts));
  };

  for (const res of results) {
    if (!res) continue;
    if (res.kind === 'anizip' && res.id) {
      addScore(res.id, 120);
      continue;
    }
    const list = Array.isArray(res.list) ? res.list : [];
    for (const m of list) {
      if (!m?.id) continue;
      const fmt = String(m.format || '').toUpperCase();
      if (isMovie && !['MOVIE', 'OVA', 'SPECIAL'].includes(fmt)) continue;
      if (!isMovie && !['TV', 'TV_SHORT', 'ONA', 'OVA'].includes(fmt)) continue;

      const tList = [m.title?.english, m.title?.romaji, m.title?.native].filter(Boolean);
      const normList = tList.map(normalizeAnimeTitleKey);
      const exactTitle = normList.some(n => n === normTarget);
      const prefixTitle = normList.some(n => n && normTarget && (n.startsWith(normTarget) || normTarget.startsWith(n)));
      const mYear = Number(m.startDate?.year || 0);
      const yearClose = targetYear > 0 && mYear > 0 && Math.abs(mYear - targetYear) <= 1;

      let pts = 10;
      if (exactTitle) pts += 60;
      else if (prefixTitle) pts += 30;
      if (yearClose) pts += 35;
      if (isMovie && fmt === 'MOVIE') pts += 20;
      if (!isMovie && fmt === 'TV') pts += 18;
      if (!isMovie && targetSeason > 1) {
        const seasonRe = new RegExp(`(season\\s*${targetSeason}|\\b${targetSeason}(nd|rd|th)?\\s*season|\\b${targetSeason}\\b)`, 'i');
        if (tList.some(t => seasonRe.test(String(t)))) pts += 70;
      }
      if (res.kind === 'season') pts += 15;
      if (Number(m.episodes || 0) > 1) pts += 6;
      addScore(m.id, pts);
    }
  }

  const orderedIds = [...scored.entries()]
    .filter(([, pts]) => pts >= 55)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .slice(0, 4);

  if (anilistCandidateCache.size > 400) anilistCandidateCache.clear();
  anilistCandidateCache.set(cacheKey, { ts: Date.now(), ids: orderedIds });
  return orderedIds;
}

async function fetchHiAnimeCandidate(anilistId, ep) {
  const probeMode = async (mode) => {
    for (const srv of ['hd-2', 'hd-1']) {
      try {
        const data = await fetchPromoxServerJson(`/hianime/anime/${anilistId}/${ep}/${mode}/${srv}`, 7500);
        const list = Array.isArray(data?.sources) ? data.sources : [];
        const hit = list.find(s => s && (s.file || s.url));
        const url = String(hit?.file || hit?.url || '').trim();
        if (url) {
          const tracks = Array.isArray(data?.tracks) ? data.tracks : [];
          return { mode, url, tracks };
        }
      } catch {}
    }
    return null;
  };

  const [dubRes, subRes] = await Promise.all([probeMode('dub'), probeMode('sub')]);
  const sources = [];
  if (dubRes?.url) {
    sources.push({
      url: dubRes.url,
      headers: ANIME_STREAM_HDRS,
      quality: '720p/1080p HD',
      language: 'English',
      label: 'English',
      isHls: true
    });
  }
  if (subRes?.url) {
    sources.push({
      url: subRes.url,
      headers: ANIME_STREAM_HDRS,
      quality: '720p/1080p HD',
      language: 'Original',
      label: 'Original',
      isHls: true
    });
  }
  if (!sources.length) return null;

  const seenSubUrls = new Set();
  const subtitles = [];
  const allTracks = [...(subRes?.tracks || []), ...(dubRes?.tracks || [])];
  for (const t of allTracks) {
    const file = String(t?.file || t?.url || '').trim();
    const kind = String(t?.kind || '').toLowerCase();
    const label = String(t?.label || '').trim();
    if (!file || seenSubUrls.has(file)) continue;
    if (kind === 'thumbnails' || /thumbnails/i.test(label) || /thumbnails\.vtt/i.test(file)) continue;
    seenSubUrls.add(file);
    subtitles.push({
      label: label || 'English',
      lang: label.slice(0, 2).toLowerCase() || 'en',
      url: file,
      ref: 'https://megaplay.buzz/',
      source: 'HiAnime'
    });
  }

  return { anilistId, sources, subtitles };
}

async function handleAnimeStream(req, res, searchParams) {
  const mType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = String(searchParams.get('id') || '').trim();
  const title = String(searchParams.get('title') || '').trim();
  const year = String(searchParams.get('year') || '').trim();
  const season = Math.max(1, Number(searchParams.get('s') || 1) || 1);
  const episode = mType === 'movie' ? 1 : Math.max(1, Number(searchParams.get('e') || 1) || 1);

  if (!tmdbId && !title) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Missing id or title"}'));
  }

  try {
    const candidateIds = await resolveAniListCandidates(mType, tmdbId, title, year, season);
    if (!candidateIds.length) {
      return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"sources":[],"subtitles":[]}'));
    }

    const toProbe = candidateIds.slice(0, 3);
    const probed = await Promise.all(toProbe.map(id => fetchHiAnimeCandidate(id, episode)));
    const winner = probed.find(p => p && p.sources && p.sources.length > 0);
    if (!winner) {
      return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: false, tried: toProbe, sources: [], subtitles: [] }), 'utf8'));
    }

    sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...winner }), 'utf8'));
  } catch (err) {
    sendBuffer(req, res, 502, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: false, error: err?.message || String(err) }), 'utf8'));
  }
}

// ==================== SINGLE-HOP FAST-STREAM + REAL-TIME POSTER PRE-WARM ENGINE ====================
const SERVER_VIDRIFT_WORKERS = [
  'https://vidrift-cf.earn-3.workers.dev',
  'https://vidrift-cf.earn-5.workers.dev',
  'https://vidrift-cf.earn-9.workers.dev'
];
const VOE_SERVER_HDRS = { Referer: 'https://vidnest.fun/', Origin: 'https://vidnest.fun' };

const fastStreamCache = new Map(); // titleKey -> { ts, bundle, backups, hint }
const fastStreamInFlight = new Map(); // titleKey -> Promise<{ bundle, backups, hint }>
const segPrefetchInFlight = new Set(); // targetUrl
const FAST_STREAM_CACHE_TTL = 6 * 60 * 1000;
const FAST_STREAM_CACHE_MAX = 25;
const FAST_PREWARM_MAX_CONCURRENT = 1;
let activePrewarms = 0;

function formatServerSubLabel(rawLang) {
  const s = String(rawLang || 'English').trim();
  const m = s.match(/^([a-zA-Z]+)(.*)$/);
  if (!m) return s || 'English';
  const base = m[1].toLowerCase();
  const rest = (m[2] || '').trim();
  const directMap = {
    ben: 'Bengali (বাংলা)', bn: 'Bengali (বাংলা)', bengali: 'Bengali (বাংলা)', bangla: 'Bengali (বাংলা)',
    eng: 'English', en: 'English', english: 'English',
    hin: 'Hindi (हिन्दी)', hi: 'Hindi (हिन्दी)', hindi: 'Hindi (हिन्दी)',
    urd: 'Urdu', ur: 'Urdu', urdu: 'Urdu',
    ara: 'Arabic', ar: 'Arabic', arabic: 'Arabic',
    spa: 'Spanish', es: 'Spanish', spanish: 'Spanish',
    fre: 'French', fra: 'French', fr: 'French', french: 'French',
    ger: 'German', deu: 'German', de: 'German', german: 'German',
    por: 'Portuguese', pt: 'Portuguese', pob: 'Portuguese (BR)',
    ita: 'Italian', it: 'Italian', tam: 'Tamil', ta: 'Tamil',
    tel: 'Telugu', te: 'Telugu', mal: 'Malayalam', ml: 'Malayalam',
    ind: 'Indonesian', id: 'Indonesian', tur: 'Turkish', tr: 'Turkish',
    kor: 'Korean', ko: 'Korean', jpn: 'Japanese', ja: 'Japanese',
    rus: 'Russian', ru: 'Russian', zho: 'Chinese', chi: 'Chinese'
  };
  const mapped = directMap[base] || SUB_LANG_INFO[base]?.name;
  if (!mapped) return s;
  return rest ? `${mapped} ${rest}` : mapped;
}

function sanitizeServerHeaders(headers = {}) {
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

function normalizeServerTrackLang(rawLang, origLang = '', fallbackLabel = 'Original') {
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

function serverBundleHasHindi(bundle, origLang = '') {
  if (!bundle?.sources?.length) return false;
  if (bundle.hasHindi === true) return true;
  if (bundle.sources.some(s => /hindi|\bhi\b/i.test(String(s.language || s.label || '')))) return true;
  return origLang === 'hi';
}

function makeManifestCacheKeyFromProxyUrl(proxyRelUrl) {
  try {
    const u = new URL(proxyRelUrl, 'http://localhost');
    const targetUrl = u.searchParams.get('url') || '';
    let refUrl = u.searchParams.get('ref') || '';
    const headersJson = u.searchParams.get('headers') || '';
    const proxySegs = u.searchParams.get('segs') === '1';
    const audioPid = parseInt(u.searchParams.get('apid') || '0', 10) || 0;
    const isAnimangaRelayUrl = /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(targetUrl);
    let extraHdrs = {};
    if (!isAnimangaRelayUrl && headersJson.trim()) {
      try {
        const parsed = JSON.parse(headersJson);
        if (parsed && typeof parsed === 'object') extraHdrs = parsed;
      } catch {}
    }
    if (!isAnimangaRelayUrl && !refUrl && extraHdrs.Referer) refUrl = String(extraHdrs.Referer);
    if (!isAnimangaRelayUrl && !refUrl && /(web-utils\.|vidrift-cf\.)/i.test(targetUrl)) refUrl = 'https://vidnest.fun/';
    return `/api/hls-proxy|${proxySegs ? 1 : 0}|${audioPid}|${targetUrl}|${refUrl}|${headersJson}`;
  } catch {
    return '';
  }
}

async function fetchUpstreamHlsResource(targetUrl, extraHdrs = {}, refUrl = '', timeoutMs = 8000) {
  const isAnimangaRelayUrl = /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(targetUrl);
  const needsIpRelay = !isAnimangaRelayUrl && /(limtx454mso\.com|:94\.249\.|nexabloom\.top|megaplay\.buzz)/i.test(targetUrl);
  let effRef = refUrl;
  if (!isAnimangaRelayUrl && !effRef && extraHdrs?.Referer) effRef = String(extraHdrs.Referer);
  if (!isAnimangaRelayUrl && !effRef && /(web-utils\.|vidrift-cf\.)/i.test(targetUrl)) effRef = 'https://vidnest.fun/';
  let originUrl = '';
  if (!isAnimangaRelayUrl && effRef) {
    try { originUrl = new URL(effRef).origin; } catch {}
  }

  if (needsIpRelay) {
    return fetchViaHlsRelay(targetUrl, extraHdrs, timeoutMs);
  }
  try {
    return await fastHttpGet(targetUrl, {
      referer: isAnimangaRelayUrl ? '' : effRef,
      origin: isAnimangaRelayUrl ? '' : originUrl,
      extraHeaders: isAnimangaRelayUrl ? null : extraHdrs,
      timeoutMs
    });
  } catch (directErr) {
    if (!isAnimangaRelayUrl && /HTTP (403|404)/i.test(String(directErr?.message || ''))) {
      return fetchViaHlsRelay(targetUrl, extraHdrs, timeoutMs);
    }
    throw directErr;
  }
}

function prefetchProxiedSegmentToRam(proxySegUrl) {
  if (!proxySegUrl || !proxySegUrl.startsWith('/api/hls-proxy/')) return;
  let targetUrl = '';
  let refUrl = '';
  let extraHdrs = {};
  try {
    const u = new URL(proxySegUrl, 'http://localhost');
    targetUrl = u.searchParams.get('url') || '';
    refUrl = u.searchParams.get('ref') || '';
    const hdrJson = u.searchParams.get('headers') || '';
    if (hdrJson) {
      const p = JSON.parse(hdrJson);
      if (p && typeof p === 'object') extraHdrs = p;
    }
  } catch {
    return;
  }
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return;
  if (getHlsSegCache(targetUrl) || segPrefetchInFlight.has(targetUrl)) return;
  if (segPrefetchInFlight.size >= 9) return;

  segPrefetchInFlight.add(targetUrl);
  fetchUpstreamHlsResource(targetUrl, extraHdrs, refUrl, 8500)
    .then((up) => {
      if (up?.bytes?.length > 0 && up.bytes.length <= HLS_SEG_MAX_BYTES) {
        const ct = sniffMediaContentType(up.bytes, up.contentType, targetUrl);
        putHlsSegCache(targetUrl, up.bytes, ct);
      }
    })
    .catch(() => {})
    .finally(() => {
      segPrefetchInFlight.delete(targetUrl);
    });
}

function isPlayableHlsSegmentBytes(bytes, isAesEncrypted = false) {
  if (!bytes || bytes.length < 512) return false;

  // 1. Always reject obvious image / HTML / JSON / plaintext decoy payloads (e.g. 72B WebP decoys on planetaryodyssey.xyz)
  const ascii4 = bytes.subarray(0, 4).toString('ascii');
  if (ascii4 === 'RIFF' && bytes.length >= 12 && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return false;
  if (ascii4 === 'GIF8') return false;
  if (bytes[0] === 0x3c) {
    const headTxt = bytes.subarray(0, Math.min(bytes.length, 64)).toString('utf8').trimStart().toLowerCase();
    if (headTxt.startsWith('<!doctype') || headTxt.startsWith('<html') || headTxt.startsWith('<svg') || headTxt.startsWith('<?xml')) {
      return false;
    }
  }
  if (bytes[0] === 0x7b) {
    const headTxt = bytes.subarray(0, Math.min(bytes.length, 96)).toString('utf8').toLowerCase();
    if (headTxt.includes('"error"') || headTxt.includes('"message"') || headTxt.includes('"status"')) return false;
  }

  // 2. Pure or lightly-prefixed MPEG-TS sync check (0x47 every 188 bytes within first 512 bytes)
  const maxSyncScan = Math.min(512, bytes.length - 189);
  for (let i = 0; i <= maxSyncScan; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47) {
      if (bytes.length < i + 377 || bytes[i + 376] === 0x47) return true;
    }
  }

  // 3. fMP4 / CMAF segment or init box (ftyp, styp, moov, moof, sidx, mdat, emsg, prft, free)
  if (bytes.length >= 8) {
    const box = bytes.subarray(4, 8).toString('ascii');
    if (['ftyp', 'styp', 'moov', 'moof', 'sidx', 'mdat', 'emsg', 'prft', 'free'].includes(box)) {
      return true;
    }
  }

  // 4. Raw ADTS AAC or ID3-wrapped audio segment
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0)
  ) {
    return true;
  }

  // 5. Reject unencrypted pure PNG/JPEG images that lacked MPEG-TS sync above
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return false;

  // 6. AES-128 encrypted HLS segments have random ciphertext (multiple of 16 bytes, >= 2KB)
  if (isAesEncrypted && bytes.length >= 2048) return true;

  return false;
}

function extractFirstMediaSegsFromM3u8(rewrittenMediaM3u8) {
  if (!rewrittenMediaM3u8) return { initUrl: '', segUrls: [], isAesEncrypted: false };
  const lines = String(rewrittenMediaM3u8).split(/\r?\n/);
  let initUrl = '';
  const segUrls = [];
  let sawExtInf = false;
  let isAesEncrypted = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXT-X-KEY:/i.test(line) && /METHOD=(?:AES-128|SAMPLE-AES)/i.test(line)) {
      isAesEncrypted = true;
      continue;
    }
    if (!initUrl && /^#EXT-X-MAP/i.test(line)) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m && m[1] && (m[1].startsWith('/api/hls-proxy/') || /^https?:\/\//i.test(m[1]))) initUrl = m[1];
      continue;
    }
    if (/^#EXTINF/i.test(line)) {
      sawExtInf = true;
      continue;
    }
    if (sawExtInf && !line.startsWith('#')) {
      sawExtInf = false;
      if (line.startsWith('/api/hls-proxy/') || /^https?:\/\//i.test(line)) segUrls.push(line);
      if (segUrls.length >= 2) break;
    }
  }
  return { initUrl, segUrls, isAesEncrypted };
}

function parseProxyOrDirectSegTarget(segUrl, fallbackHdrs = {}, fallbackRef = '') {
  if (!segUrl) return null;
  const isLocalProxy = segUrl.startsWith('/api/hls-proxy/');
  const isCfEdge = isCfEdgeSegmentUrl(segUrl);
  if (isLocalProxy || isCfEdge) {
    try {
      const u = new URL(segUrl, 'http://localhost');
      const targetUrl = u.searchParams.get('url') || '';
      const refUrl = u.searchParams.get('ref') || fallbackRef || '';
      const hdrJson = u.searchParams.get('headers') || '';
      let extraHdrs = {};
      if (hdrJson) {
        const p = JSON.parse(hdrJson);
        if (p && typeof p === 'object') extraHdrs = p;
      }
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return null;
      return { targetUrl, refUrl, extraHdrs, cacheable: isLocalProxy };
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(segUrl)) {
    return { targetUrl: segUrl, refUrl: fallbackRef || '', extraHdrs: fallbackHdrs || {}, cacheable: false };
  }
  return null;
}

async function fetchSegmentSampleOrFull(targetUrl, extraHdrs = {}, refUrl = '', timeoutMs = 4500, { sampleOnly: forceSampleOnly = false } = {}) {
  const isAnimangaRelayUrl = /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(targetUrl);
  const needsIpRelay = !isAnimangaRelayUrl && /(limtx454mso\.com|:94\.249\.|nexabloom\.top|megaplay\.buzz)/i.test(targetUrl);
  let effRef = refUrl;
  if (!isAnimangaRelayUrl && !effRef && extraHdrs?.Referer) effRef = String(extraHdrs.Referer);
  if (!isAnimangaRelayUrl && !effRef && /(web-utils\.|vidrift-cf\.)/i.test(targetUrl)) effRef = 'https://vidnest.fun/';
  let originUrl = '';
  if (!isAnimangaRelayUrl && effRef) {
    try { originUrl = new URL(effRef).origin; } catch {}
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    let upResp;
    const reqRange = forceSampleOnly ? 'bytes=0-65535' : '';
    if (needsIpRelay) {
      upResp = await openViaHlsRelayStream(targetUrl, extraHdrs, reqRange, 'GET', controller.signal);
    } else {
      const upHdrs = buildUpstreamHeaders(
        isAnimangaRelayUrl ? '' : effRef,
        isAnimangaRelayUrl ? '' : originUrl,
        isAnimangaRelayUrl ? null : extraHdrs,
        reqRange
      );
      try {
        upResp = await openUpstreamStream(targetUrl, upHdrs, 'GET', controller.signal);
      } catch (directErr) {
        if (!isAnimangaRelayUrl && /HTTP (403|404)/i.test(String(directErr?.message || ''))) {
          upResp = await openViaHlsRelayStream(targetUrl, extraHdrs, reqRange, 'GET', controller.signal);
        } else {
          throw directErr;
        }
      }
    }
    const contentType = upResp.headers.get('content-type') || '';
    const crHdr = upResp.headers.get('content-range') || '';
    const crTotalM = crHdr.match(/\/(\d+)$/);
    const cl = (crTotalM ? Number(crTotalM[1]) : 0) || (parseInt(upResp.headers.get('content-length') || '0', 10) || 0);
    const sampleOnly = forceSampleOnly || cl > HLS_SEG_MAX_BYTES;
    const readCap = sampleOnly ? 65536 : HLS_SEG_MAX_BYTES;

    if (!upResp.body) return { bytes: Buffer.alloc(0), complete: false, contentType };
    const reader = upResp.body.getReader();
    const chunks = [];
    let total = 0;
    let complete = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          complete = true;
          break;
        }
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        if (!buf.length) continue;
        chunks.push(buf);
        total += buf.length;
        if (total >= readCap) {
          // Large segment (e.g. 8MB 1080p multi-audio TS) or CF Edge probe: 64KB already has PAT/PMT + sync bytes!
          break;
        }
        if (cl === 0 && total >= 65536 && (Date.now() - t0) > 1200) {
          break;
        }
      }
    } finally {
      if (!complete) {
        try { await reader.cancel(); } catch {}
      }
    }
    const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
    return { bytes, complete: !forceSampleOnly && complete, contentType, segBytes: cl || bytes.length };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyAndCacheFirstMediaSegment(rewrittenMediaM3u8, fallbackHdrs = {}, fallbackRef = '', timeoutMs = 4500) {
  const { initUrl, segUrls, isAesEncrypted } = extractFirstMediaSegsFromM3u8(rewrittenMediaM3u8);
  const probeUrl = segUrls[0] || initUrl;
  if (!probeUrl) throw new Error('Media playlist has no segment URL');

  const target = parseProxyOrDirectSegTarget(probeUrl, fallbackHdrs, fallbackRef);
  if (!target) throw new Error('Invalid first segment URL');

  const cached = getHlsSegCache(target.targetUrl);
  let bytes = cached?.buf || null;
  let segBytes = bytes ? bytes.length : 0;
  let wasLargeSegment = false;
  if (!bytes) {
    const up = await fetchSegmentSampleOrFull(target.targetUrl, target.extraHdrs, target.refUrl, timeoutMs, { sampleOnly: !target.cacheable });
    bytes = up?.bytes || null;
    if (!bytes || !bytes.length) throw new Error('First video segment returned empty body');
    segBytes = Number(up.segBytes || bytes.length || 0);
    wasLargeSegment = !up.complete;
    if (target.cacheable && up.complete && bytes.length <= HLS_SEG_MAX_BYTES && isPlayableHlsSegmentBytes(bytes, isAesEncrypted)) {
      const ct = sniffMediaContentType(bytes, up.contentType, target.targetUrl);
      putHlsSegCache(target.targetUrl, bytes, ct);
    }
  }

  if (!isPlayableHlsSegmentBytes(bytes, isAesEncrypted)) {
    throw new Error(`Invalid/decoy video segment (${bytes.length} bytes, head=${bytes.subarray(0, 8).toString('hex')})`);
  }

  // Prefetch init.mp4 (if fMP4) and seg[1] in background when segments fit in RAM cache
  if (initUrl && initUrl !== probeUrl && initUrl.startsWith('/api/hls-proxy/')) {
    prefetchProxiedSegmentToRam(initUrl);
  }
  if (!wasLargeSegment && segUrls[1] && segUrls[1].startsWith('/api/hls-proxy/')) {
    prefetchProxiedSegmentToRam(segUrls[1]);
  }

  // Zero-extra-fetch MPEG-TS PMT audio track inspection (detects muxed Hindi / English / Original PIDs!)
  const tsAudio = isAesEncrypted ? { pmtPid: -1, audioTracks: [] } : inspectMpegTsAudioTracks(bytes);
  return {
    pmtPid: tsAudio.pmtPid || -1,
    detectedAudioTracks: Array.isArray(tsAudio.audioTracks) ? tsAudio.audioTracks : [],
    segBytes
  };
}

function triggerFirstSegsPrefetchFromMediaM3u8(rewrittenMediaM3u8) {
  const { initUrl, segUrls } = extractFirstMediaSegsFromM3u8(rewrittenMediaM3u8);
  if (initUrl && initUrl.startsWith('/api/hls-proxy/')) prefetchProxiedSegmentToRam(initUrl);
  for (const u of segUrls) {
    if (u.startsWith('/api/hls-proxy/')) prefetchProxiedSegmentToRam(u);
  }
}

async function warmChildPlaylistAndSegs(childProxyUrl, timeoutMs = 5500, { verifySegBytes = false } = {}) {
  if (!childProxyUrl || !childProxyUrl.startsWith('/api/hls-proxy/')) {
    throw new Error('Invalid child playlist url');
  }
  const cacheKey = makeManifestCacheKeyFromProxyUrl(childProxyUrl);
  const existing = cacheKey ? hlsManifestCache.get(cacheKey) : null;
  if (existing && (Date.now() - existing.ts < HLS_MANIFEST_CACHE_TTL)) {
    const cachedText = existing.raw.toString('utf8');
    let segInfo = null;
    if (verifySegBytes) {
      segInfo = await verifyAndCacheFirstMediaSegment(cachedText, {}, '', Math.min(4500, timeoutMs));
    } else {
      triggerFirstSegsPrefetchFromMediaM3u8(cachedText);
    }
    return { text: cachedText, detectedAudioTracks: segInfo?.detectedAudioTracks || [], segBytes: segInfo?.segBytes || 0 };
  }

  const u = new URL(childProxyUrl, 'http://localhost');
  const targetUrl = u.searchParams.get('url') || '';
  const refUrl = u.searchParams.get('ref') || '';
  const headersJson = u.searchParams.get('headers') || '';
  const proxySegs = u.searchParams.get('segs') === '1';
  const audioPid = parseInt(u.searchParams.get('apid') || '0', 10) || 0;
  const isAnimangaRelayUrl = /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(targetUrl);
  let extraHdrs = {};
  if (!isAnimangaRelayUrl && headersJson.trim()) {
    try {
      const p = JSON.parse(headersJson);
      if (p && typeof p === 'object') extraHdrs = p;
    } catch {}
  }

  const up = await fetchUpstreamHlsResource(targetUrl, extraHdrs, refUrl, timeoutMs);
  const rawM3u8 = up.bytes.toString('utf8').replace(/^\uFEFF/, '');
  if (!rawM3u8.includes('#EXTM3U') || !/#EXTINF|#EXT-X-MAP/i.test(rawM3u8)) {
    throw new Error('Child playlist has no playable segments');
  }
  const usedRelay = isAnimangaRelayUrl || /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(up.finalUri || '');
  const effRef = usedRelay ? '' : (refUrl || up.finalUri);
  const effHdrs = usedRelay ? '' : headersJson;
  const rewritten = convertM3u8ForProxy(rawM3u8, up.finalUri, effRef, effHdrs, proxySegs, '/api/hls-proxy', audioPid);
  let segInfo = null;
  if (verifySegBytes) {
    segInfo = await verifyAndCacheFirstMediaSegment(rewritten, extraHdrs, effRef, Math.min(4500, timeoutMs));
  } else {
    triggerFirstSegsPrefetchFromMediaM3u8(rewritten);
  }
  if (cacheKey) putHlsManifestCache(cacheKey, Buffer.from(rewritten, 'utf8'));
  return { text: rewritten, detectedAudioTracks: segInfo?.detectedAudioTracks || [], segBytes: segInfo?.segBytes || 0 };
}

function parseMasterVariantsAndAudio(rewrittenMaster) {
  const lines = String(rewrittenMaster || '').split(/\r?\n/);
  const variants = [];
  const audioUris = [];
  let pendingBw = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXT-X-MEDIA:/i.test(line) && /TYPE=AUDIO/i.test(line)) {
      const um = line.match(/URI="([^"]+)"/i);
      if (um && um[1] && um[1].startsWith('/api/hls-proxy/')) {
        const isDef = /DEFAULT=YES/i.test(line);
        audioUris.push({ url: um[1], isDefault: isDef });
      }
      continue;
    }
    if (/^#EXT-X-STREAM-INF:/i.test(line)) {
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      pendingBw = bwMatch ? Number(bwMatch[1]) : 99999999;
      continue;
    }
    if (pendingBw !== null && !line.startsWith('#')) {
      variants.push({ bandwidth: pendingBw, url: line });
      pendingBw = null;
    }
  }
  audioUris.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  return { variants, audioUris };
}

async function probeHlsViaCfEdge(rawUrl, cleanHdrs = {}, ref = '', timeoutMs = 6500) {
  const isHeaderless = /(?:img\d*\.(?:hscow|fcxmb)\.com|vedge\.cursed\.st|free\.finepulfe\.xyz)\//i.test(rawUrl);
  const shortRef = isHeaderless ? '' : compactReferer(ref);
  const hdrsJson = (!isHeaderless && cleanHdrs && Object.keys(cleanHdrs).length) ? JSON.stringify(cleanHdrs) : '';
  const cfKeyParam = CF_SEGMENT_PROXY_KEY ? `&k=${encodeURIComponent(CF_SEGMENT_PROXY_KEY)}` : '';
  const probeUrl = `${CF_SEGMENT_PROXY_URL}/probe?url=${encodeURIComponent(rawUrl)}${shortRef ? `&ref=${encodeURIComponent(shortRef)}` : ''}${hdrsJson ? `&headers=${encodeURIComponent(hdrsJson)}` : ''}${cfKeyParam}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 7500));
  try {
    const resp = await fetch(probeUrl, { method: 'GET', signal: controller.signal });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data?.ok) {
      const msg = data?.error || `CF Edge probe HTTP ${resp.status}`;
      const err = new Error(msg);
      err._cfEdgeUpstreamErr = Boolean(data && typeof data.error === 'string');
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function warmHlsSourceForFastStream(rawUrl, headers = {}, metaFields = {}, timeoutMs = 6500) {
  const u = String(rawUrl || '').trim();
  if (!u) throw new Error('Empty stream URL');
  const cleanHdrs = sanitizeServerHeaders(headers);
  const ref = cleanHdrs.Referer || cleanHdrs.referer || '';
  const hdrsJson = Object.keys(cleanHdrs).length ? JSON.stringify(cleanHdrs) : '';
  const proxyAllSegments = Boolean(metaFields?.proxyAllSegments);
  const segFlag = proxyAllSegments ? '&segs=1' : '';
  const proxyMasterUrl = u.startsWith('/api/')
    ? u
    : `/api/hls-proxy/master.m3u8?url=${encodeURIComponent(u)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}${hdrsJson ? `&headers=${encodeURIComponent(hdrsJson)}` : ''}${segFlag}`;

  // Zero-bottleneck Cloudflare Edge probe + full edge M3U8 delivery:
  // Bot-Keep transfers only ~300 bytes JSON (instead of 200KB M3U8 + 1-7MB segment!) and browser plays 100% from CF Edge!
  if (!u.startsWith('/api/') && canRouteSegViaCfEdge(u)) {
    const p = await probeHlsViaCfEdge(u, cleanHdrs, ref, timeoutMs);
    const isHeaderless = /(?:img\d*\.(?:hscow|fcxmb)\.com|vedge\.cursed\.st|free\.finepulfe\.xyz)\//i.test(u);
    const shortRef = isHeaderless ? '' : compactReferer(ref);
    const effHdrs = isHeaderless ? '' : hdrsJson;
    const cfKeyParam = CF_SEGMENT_PROXY_KEY ? `&k=${encodeURIComponent(CF_SEGMENT_PROXY_KEY)}` : '';
    const cfMasterUrl = `${CF_SEGMENT_PROXY_URL}/master.m3u8?url=${encodeURIComponent(u)}${shortRef ? `&ref=${encodeURIComponent(shortRef)}` : ''}${effHdrs ? `&headers=${encodeURIComponent(effHdrs)}` : ''}${segFlag}${cfKeyParam}`;
    return {
      url: cfMasterUrl,
      fallbackUrl: proxyMasterUrl,
      inlineM3u8Text: undefined,
      isHls: true,
      proxyAllSegments,
      quality: metaFields.quality || 'Auto (4K/1080p)',
      language: metaFields.language || 'Original',
      label: metaFields.label || metaFields.language || 'Original',
      _edgeProbed: true,
      _rewrittenM3u8: '',
      _hasMasterAudioRenditions: Boolean(p.hasMasterAudio),
      _masterHasHi: Boolean(p.masterHasHi),
      _masterHasEn: Boolean(p.masterHasEn),
      _detectedAudioTracks: Array.isArray(p.audioTracks) ? p.audioTracks : [],
      _seg0Bytes: Number(p.seg0Bytes || 0)
    };
  }

  const cacheKey = makeManifestCacheKeyFromProxyUrl(proxyMasterUrl);
  let rewrittenMaster = '';
  const cachedMaster = cacheKey ? hlsManifestCache.get(cacheKey) : null;
  if (cachedMaster && (Date.now() - cachedMaster.ts < HLS_MANIFEST_CACHE_TTL)) {
    rewrittenMaster = cachedMaster.raw.toString('utf8');
  } else {
    const isAnimangaRelayUrl = /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(u);
    const up = await fetchUpstreamHlsResource(u, cleanHdrs, ref, timeoutMs);
    const rawM3u8 = up.bytes.toString('utf8').replace(/^\uFEFF/, '');
    if (!rawM3u8.includes('#EXTM3U') || !/#EXT-X-STREAM-INF|#EXTINF|#EXT-X-MAP/i.test(rawM3u8)) {
      throw new Error('Upstream payload was not a valid M3U8 manifest');
    }
    if (/\/files\/220884\/|in=unknown::su::t/i.test(rawM3u8)) {
      throw new Error('NetMirror OTP decoy placeholder rejected');
    }
    const usedRelay = isAnimangaRelayUrl || /^https?:\/\/(megacloud|upcloud)\.animanga\.fun\//i.test(up.finalUri || '');
    const effRef = usedRelay ? '' : (ref || up.finalUri);
    const effHdrs = usedRelay ? '' : hdrsJson;
    rewrittenMaster = convertM3u8ForProxy(rawM3u8, up.finalUri, effRef, effHdrs, proxyAllSegments, '/api/hls-proxy');
    if (cacheKey) putHlsManifestCache(cacheKey, Buffer.from(rewrittenMaster, 'utf8'));
  }

  let detectedAudioTracks = [];
  let seg0Bytes = 0;
  const hasMasterAudioRenditions = /^#EXT-X-MEDIA:[^\n]*TYPE=AUDIO/im.test(rewrittenMaster);

  if (/#EXT-X-STREAM-INF/i.test(rewrittenMaster)) {
    const { variants, audioUris } = parseMasterVariantsAndAudio(rewrittenMaster);
    if (variants.length > 0) {
      const firstVariant = variants[0];
      const lowestVariant = variants.slice().sort((a, b) => a.bandwidth - b.bandwidth)[0];
      // Strictly verify & warm lowest-bandwidth rendition (validates real TS/fMP4 video bytes!) + default audio in parallel
      const [lowestWarm] = await Promise.all([
        warmChildPlaylistAndSegs(lowestVariant.url, 5500, { verifySegBytes: true }),
        audioUris.length > 0
          ? warmChildPlaylistAndSegs(audioUris[0].url, 5000).catch(() => {})
          : Promise.resolve()
      ]);
      seg0Bytes = Number(lowestWarm?.segBytes || 0);
      if (!hasMasterAudioRenditions && Array.isArray(lowestWarm?.detectedAudioTracks)) {
        detectedAudioTracks = lowestWarm.detectedAudioTracks;
      }
      // Warm variant 0 in background too if distinct (iOS AVPlayer often picks variant 0 first)
      if (firstVariant && firstVariant.url !== lowestVariant.url) {
        warmChildPlaylistAndSegs(firstVariant.url, 5500).catch(() => {});
      }
      // Warm secondary audio track (e.g. English) in background for instant 0ms language switch
      if (audioUris.length > 1) {
        warmChildPlaylistAndSegs(audioUris[1].url, 5000).catch(() => {});
      }
    }
  } else {
    // Single-level media playlist (e.g. Atlas 1080p, Castle, Lyra, Elara) -> strictly verify real first video segment bytes & inspect PMT audio PIDs!
    const segInfo = await verifyAndCacheFirstMediaSegment(rewrittenMaster, cleanHdrs, ref, 4500);
    seg0Bytes = Number(segInfo?.segBytes || 0);
    if (Array.isArray(segInfo?.detectedAudioTracks)) {
      detectedAudioTracks = segInfo.detectedAudioTracks;
    }
  }

  return {
    url: proxyMasterUrl,
    fallbackUrl: proxyMasterUrl,
    inlineM3u8Text: rewrittenMaster.length <= 350000 ? rewrittenMaster : undefined,
    isHls: true,
    proxyAllSegments,
    quality: metaFields.quality || 'Auto (4K/1080p)',
    language: metaFields.language || 'Original',
    label: metaFields.label || metaFields.language || 'Original',
    _rewrittenM3u8: rewrittenMaster,
    _hasMasterAudioRenditions: hasMasterAudioRenditions,
    _detectedAudioTracks: detectedAudioTracks,
    _seg0Bytes: seg0Bytes
  };
}

function addAudioPidToProxyUrl(proxyUrl, audioPid) {
  const clean = String(proxyUrl || '').replace(/([?&])apid=\d+(&?)/gi, (m, sep, trail) => {
    if (sep === '?' && trail === '&') return '?';
    if (sep === '&' && trail === '&') return '&';
    return '';
  }).replace(/[?&]$/, '');
  if (!clean || !(audioPid > 0)) return clean;
  return `${clean}${clean.includes('?') ? '&' : '?'}apid=${audioPid}`;
}

function addAudioPidToRewrittenM3u8(m3u8Text, audioPid) {
  if (!m3u8Text || !(audioPid > 0)) return m3u8Text;
  return String(m3u8Text).split(/\r?\n/).map((line) => {
    const trim = line.trim();
    if (!trim) return line;
    if (trim.startsWith('#')) {
      if (/^#EXT-X-(?:MAP|KEY)/i.test(trim) || (/^#EXT-X-MEDIA:/i.test(trim) && /TYPE=SUBTITLES/i.test(trim))) {
        return line;
      }
      return line.replace(/URI="(\/api\/hls-proxy\/[^"]+)"/gi, (_, u) => `URI="${addAudioPidToProxyUrl(u, audioPid)}"`);
    }
    if (trim.startsWith('/api/hls-proxy/') || isCfEdgeSegmentUrl(trim)) {
      return addAudioPidToProxyUrl(trim, audioPid);
    }
    return line;
  }).join('\n');
}

function stripInternalSourceMeta(src) {
  if (!src || typeof src !== 'object') return src;
  const { _edgeProbed, _rewrittenM3u8, _hasMasterAudioRenditions, _masterHasHi, _masterHasEn, _detectedAudioTracks, _seg0Bytes, ...clean } = src;
  return clean;
}

function expandMuxedAudioSources(warmedSrc, origLang = '') {
  if (!warmedSrc || typeof warmedSrc !== 'object') return [];
  const isEdgeProbed = Boolean(warmedSrc._edgeProbed);
  const fullM3u8 = String(warmedSrc._rewrittenM3u8 || warmedSrc.inlineM3u8Text || '');
  const tracks = Array.isArray(warmedSrc._detectedAudioTracks) ? warmedSrc._detectedAudioTracks : [];
  const hasMasterAudio = Boolean(warmedSrc._hasMasterAudioRenditions);
  const seg0Bytes = Number(warmedSrc._seg0Bytes || 0);
  const baseSrc = stripInternalSourceMeta(warmedSrc);
  if (seg0Bytes > 0) baseSrc.seg0Bytes = seg0Bytes;

  if (!baseSrc.isHls || (!fullM3u8 && !isEdgeProbed)) {
    return [baseSrc];
  }

  // Trust explicit #EXT-X-MEDIA:TYPE=AUDIO declarations over potentially stale Turso labels
  // (e.g. bingr/free.finepulfe.xyz streams tagged 'Hindi' that actually contain only English + French!)
  if (hasMasterAudio) {
    const masterHasHi = Boolean(warmedSrc._masterHasHi) || /TYPE=AUDIO[^\n]*(?:LANGUAGE="hi"|LANGUAGE="hin"|NAME="[^"]*hindi)/i.test(fullM3u8);
    const masterHasEn = Boolean(warmedSrc._masterHasEn) || /TYPE=AUDIO[^\n]*(?:LANGUAGE="en"|LANGUAGE="eng"|NAME="[^"]*english)/i.test(fullM3u8);
    if (masterHasHi) {
      baseSrc.language = 'Hindi';
      baseSrc.label = masterHasEn ? 'Hindi • English' : 'Hindi';
    } else if (/hindi|\bhi\b/i.test(`${baseSrc.language || ''} ${baseSrc.label || ''}`)) {
      baseSrc.language = masterHasEn ? 'English' : 'Original';
      baseSrc.label = baseSrc.language;
    }
    return [baseSrc];
  }

  // Multi-PID muxed MPEG-TS stream (e.g. Castle / VidRock img1.fcxmb.com / img1.hscow.com):
  // Split into clean single-PID Hindi, English, and Original (for non-EN/HI titles) streams!
  const hasProxiedTsLines =
    isEdgeProbed ||
    isCfEdgeSegmentUrl(baseSrc.url) ||
    /\/api\/hls-proxy\/(?:seg|playlist\.m3u8)\?/i.test(fullM3u8) ||
    (CF_SEGMENT_PROXY_URL && fullM3u8.includes(`${CF_SEGMENT_PROXY_URL}/seg?`));
  if (tracks.length >= 2 && hasProxiedTsLines) {
    const picks = selectPreferredMuxedAudioTracks(tracks, origLang);
    if (picks.length > 0) {
      return picks.map((pick) => {
        const variantUrl = addAudioPidToProxyUrl(baseSrc.url, pick.pid);
        const variantFallbackUrl = addAudioPidToProxyUrl(baseSrc.fallbackUrl || baseSrc.url, pick.pid);
        const variantM3u8 = fullM3u8 ? addAudioPidToRewrittenM3u8(fullM3u8, pick.pid) : '';
        const vCacheKey = variantM3u8 ? makeManifestCacheKeyFromProxyUrl(variantUrl) : '';
        if (vCacheKey && variantM3u8) {
          putHlsManifestCache(vCacheKey, Buffer.from(variantM3u8, 'utf8'));
        }
        return {
          ...baseSrc,
          url: variantUrl,
          fallbackUrl: variantFallbackUrl,
          inlineM3u8Text: (variantM3u8 && variantM3u8.length <= 350000) ? variantM3u8 : undefined,
          language: pick.language,
          label: pick.label,
          audioPid: pick.pid
        };
      });
    }
  }

  // Single-audio MPEG-TS stream: refine or correct from explicit ISO-639-2 PMT language tag
  if (tracks.length === 1) {
    const code = String(tracks[0].lang || '').toLowerCase();
    if (code === 'hin' || code === 'hi') {
      baseSrc.language = 'Hindi';
      baseSrc.label = 'Hindi';
    } else if (code === 'eng' || code === 'en') {
      baseSrc.language = 'English';
      baseSrc.label = 'English';
    }
  }

  return [baseSrc];
}

function langSortRank(src) {
  const txt = String(src?.language || src?.label || '');
  if (/hindi|\bhin\b|\bhi\b/i.test(txt)) return 0;
  if (/english|\beng\b|\ben\b/i.test(txt)) return 1;
  return 2;
}

function finalizeProviderHlsSources(warmedList, origLang = '', maxSources = 4) {
  const expanded = [];
  for (const s of (warmedList || [])) {
    if (!s?.url) continue;
    expanded.push(...expandMuxedAudioSources(s, origLang));
  }
  const seenUrls = new Set();
  const deduped = [];
  for (const s of expanded) {
    if (!s?.url || seenUrls.has(s.url)) continue;
    seenUrls.add(s.url);
    deduped.push(s);
  }
  // Stable sort: Hindi FIRST (0), then English (1), then Original (2), preferring fast small-seg0 streams within same language!
  const indexed = deduped.map((src, idx) => ({
    src,
    idx,
    rank: langSortRank(src),
    heavy: (Number(src?.seg0Bytes || 0) > 1500000) ? 1 : 0
  }));
  indexed.sort((a, b) => (a.rank - b.rank) || (a.heavy - b.heavy) || (a.idx - b.idx));
  const perBucketCount = new Map();
  const finalList = [];
  for (const item of indexed) {
    const count = perBucketCount.get(item.rank) || 0;
    if (count >= 2) continue;
    perBucketCount.set(item.rank, count + 1);
    finalList.push(item.src);
    if (finalList.length >= maxSources) break;
  }
  return finalList;
}

async function probeDirectMp4SourceForFastStream(rawUrl, headers = {}, metaFields = {}, timeoutMs = 4500) {
  const u = String(rawUrl || '').trim();
  if (!u || /\.(mkv|zip|rar|7z|mpd)(\?|$)/i.test(u)) throw new Error('Skip unsupported direct container');
  const cleanHdrs = sanitizeServerHeaders(headers);
  const ref = cleanHdrs.Referer || cleanHdrs.referer || '';
  let origin = '';
  if (ref) { try { origin = new URL(ref).origin; } catch {} }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(u, {
      method: 'GET',
      headers: { ...buildUpstreamHeaders(ref, origin, cleanHdrs, 'bytes=0-127') },
      redirect: 'follow',
      signal: controller.signal
    });
    if (!resp.ok && resp.status !== 206) {
      try { await resp.body?.cancel(); } catch {}
      throw new Error(`MP4 HTTP ${resp.status}`);
    }
    const ct = String(resp.headers.get('content-type') || '').toLowerCase();
    const cd = String(resp.headers.get('content-disposition') || '').toLowerCase();
    if (
      /\.(mkv|zip|rar|7z|avi|mpd)\b/i.test(cd) ||
      ct.includes('matroska') ||
      ct.includes('zip') ||
      ct.includes('rar') ||
      ct.includes('7z') ||
      ct.includes('text/html') ||
      ct.includes('application/json')
    ) {
      try { await resp.body?.cancel(); } catch {}
      throw new Error(`Unsupported direct payload (${ct || cd})`);
    }
    // Read first 128 bytes to verify real MP4/WebM magic bytes (blocks pixeldrain MKV/ZIP archives!)
    let head = Buffer.alloc(0);
    const reader = resp.body?.getReader ? resp.body.getReader() : null;
    if (reader) {
      const parts = [];
      let total = 0;
      try {
        while (total < 128) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          parts.push(Buffer.from(value));
          total += value.byteLength || value.length || 0;
        }
      } catch {} finally {
        try { await reader.cancel(); } catch {}
      }
      head = Buffer.concat(parts).subarray(0, 128);
    } else {
      try { await resp.body?.cancel(); } catch {}
    }
    if (head.length < 12) throw new Error('Empty direct payload');
    // Reject ZIP (PK..), RAR (Rar!), 7z, GZIP
    if (
      (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) ||
      head.subarray(0, 4).toString('ascii') === 'Rar!' ||
      (head[0] === 0x37 && head[1] === 0x7a && head[2] === 0xbc && head[3] === 0xaf) ||
      (head[0] === 0x1f && head[1] === 0x8b)
    ) {
      throw new Error('Archive file (ZIP/RAR/7Z) rejected');
    }
    const headAscii = head.toString('latin1').toLowerCase();
    if (headAscii.includes('<!doctype') || headAscii.includes('<html')) {
      throw new Error('HTML error page rejected');
    }
    // EBML header (0x1A 0x45 0xDF 0xA3): allow WebM ONLY, reject MKV/Matroska
    const isEbml = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (isEbml) {
      if (!headAscii.includes('webm') || headAscii.includes('matroska')) {
        throw new Error('Matroska MKV container rejected');
      }
    } else {
      const box = head.subarray(4, 8).toString('ascii');
      const isMp4Box = box === 'ftyp' || box === 'styp' || box === 'moov' || box === 'moof' || box === 'mdat' || box === 'wide';
      if (!isMp4Box) {
        throw new Error(`Non-MP4 container header (${box.replace(/[^\x20-\x7e]/g, '?')})`);
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const proxyUrl = `/api/media-proxy?url=${encodeURIComponent(u)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`;
  return {
    url: proxyUrl,
    isHls: false,
    isMkv: false,
    quality: metaFields.quality || '1080p HD',
    language: metaFields.language || 'Original',
    label: metaFields.label || metaFields.language || 'Original'
  };
}

async function fetchPromoxWithFastRetry(apiPath, timeoutMs = 7500) {
  const t0 = Date.now();
  try {
    return await fetchPromoxServerJson(apiPath, timeoutMs);
  } catch (err) {
    if (Date.now() - t0 < 3500) {
      await new Promise(r => setTimeout(r, 250));
      return fetchPromoxServerJson(apiPath, Math.max(4500, timeoutMs - 1500));
    }
    throw err;
  }
}

// System-Wide Cross-Title Duplicate Stream Firewall:
// Guarantees two DIFFERENT movies/episodes can NEVER serve the exact same upstream video URL
// (catches upstream honeypots, promo/placeholder loops, or homepage-fallback collisions automatically).
const globalStreamOwnerMap = new Map(); // canonicalMediaKey -> ownerKey (`movie:123:0:0` or `tv:123:1:1`)
const globalQuarantinedStreams = new Set();
const VOLATILE_SIGN_PARAMS = new Set(['expires', 'signature', 'key-pair-id', 'token', 'sig', 'exp', 'hdnts', '_n', 't', 'ts', 'e', 'hash', 'auth', 'policy']);

function extractCanonicalUpstreamStreamKey(rawUrl) {
  let target = String(rawUrl || '').trim();
  if (!target) return '';
  try {
    const parsed = new URL(target, 'http://localhost');
    const innerUrl = parsed.searchParams.get('url') || parsed.searchParams.get('v720') || parsed.searchParams.get('v480');
    if ((parsed.pathname.startsWith('/api/hls-proxy') || parsed.pathname.startsWith('/api/media-proxy') || isCfEdgeSegmentUrl(target)) && innerUrl) {
      target = innerUrl;
    }
    const u = new URL(target);
    const keptQs = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!VOLATILE_SIGN_PARAMS.has(k.toLowerCase())) {
        keptQs.push(`${k}=${v}`);
      }
    }
    keptQs.sort();
    return `${u.hostname.toLowerCase()}${u.pathname}${keptQs.length ? `?${keptQs.join('&')}` : ''}`;
  } catch {
    return target.split('?')[0];
  }
}

function filterCrossTitleDuplicateBundle(bundle, mediaType, tmdbId, s, e) {
  if (!bundle || !Array.isArray(bundle.sources) || !bundle.sources.length) return bundle;
  const isTv = mediaType === 'tv';
  const idNum = Number(tmdbId || 0);
  if (!idNum) return bundle;
  const ownerKey = `${isTv ? 'tv' : 'movie'}:${idNum}:${isTv ? Math.max(1, Number(s) || 1) : 0}:${isTv ? Math.max(1, Number(e) || 1) : 0}`;
  const cleanSources = [];
  for (const src of bundle.sources) {
    const canon = extractCanonicalUpstreamStreamKey(src?.url);
    if (!canon) continue;
    if (globalQuarantinedStreams.has(canon)) continue;
    const prevOwner = globalStreamOwnerMap.get(canon);
    if (prevOwner && prevOwner !== ownerKey) {
      globalQuarantinedStreams.add(canon);
      console.warn(`[NOVA Stream Firewall] Quarantined duplicate stream across titles (${prevOwner} vs ${ownerKey}) from ${bundle.provider}: ${canon.slice(0, 120)}`);
      continue;
    }
    if (!prevOwner) {
      globalStreamOwnerMap.set(canon, ownerKey);
      if (globalStreamOwnerMap.size > 4000) {
        const oldest = globalStreamOwnerMap.keys().next().value;
        if (oldest) globalStreamOwnerMap.delete(oldest);
      }
    }
    cleanSources.push(src);
  }
  if (!cleanSources.length) {
    throw new Error(`${bundle.provider || 'provider'} returned quarantined/duplicate cross-title stream`);
  }
  return { ...bundle, sources: cleanSources };
}

async function resolveFastProviderOnServer(provider, mediaType, tmdbId, s, e, meta = {}) {
  const bundle = await resolveFastProviderOnServerInner(provider, mediaType, tmdbId, s, e, meta);
  return filterCrossTitleDuplicateBundle(bundle, mediaType, tmdbId, s, e);
}

async function resolveFastProviderOnServerInner(provider, mediaType, tmdbId, s, e, meta = {}) {
  const isTv = mediaType === 'tv';
  const suffix = isTv ? `tv/${tmdbId}/${s}/${e}` : `movie/${tmdbId}`;
  const origLang = String(meta.origLang || '').toLowerCase();

  if (provider === 'beta') {
    const data = await fetchPromoxWithFastRetry(`/flixhq/${suffix}`, 7500);
    if (data?.status !== 'success' || !data?.url) throw new Error('FlixHQ empty');
    const normLang = normalizeServerTrackLang('Original', origLang, 'Original');
    const isDirectMp4 = data.type === 'mp4' || /\.(mp4|webm)(\?|$)/i.test(data.url);
    const src = isDirectMp4
      ? await probeDirectMp4SourceForFastStream(data.url, data.headers || {}, { quality: data.quality || 'Auto (4K/1080p)', language: normLang, label: normLang })
      : await warmHlsSourceForFastStream(data.url, data.headers || {}, { quality: data.quality || 'Auto (4K/1080p)', language: normLang, label: normLang });
    const sources = finalizeProviderHlsSources([src], origLang, 3);
    const subs = Array.isArray(data.subtitles)
      ? data.subtitles.filter(x => x && x.url).map(x => ({
          label: formatServerSubLabel(x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          source: 'FlixHQ'
        }))
      : [];
    return {
      provider: 'beta',
      providerLabel: 'NOVA 4K UHD (FlixHQ)',
      sources,
      subtitles: subs
    };
  }

  if (provider === 'lamda') {
    const pData = await fetchPromoxWithFastRetry(`/primesrc/${suffix}?embed=voe`, 7500);
    const rawList = Array.isArray(pData?.sources) ? pData.sources : (Array.isArray(pData?.streams) ? pData.streams : []);
    const pSources = rawList.filter(x => x && x.url).slice(0, 2);
    if (!pSources.length) throw new Error('VOE empty');
    const settled = await Promise.allSettled(pSources.map((st, idx) => {
      const fullU = /^https?:\/\//i.test(st.url)
        ? st.url
        : `${SERVER_VIDRIFT_WORKERS[idx % SERVER_VIDRIFT_WORKERS.length]}${st.url}`;
      const normLang = normalizeServerTrackLang(st.language, origLang, 'Original');
      return warmHlsSourceForFastStream(fullU, VOE_SERVER_HDRS, {
        quality: st.quality || '1080p HD',
        language: normLang,
        label: normLang
      });
    }));
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 3);
    if (!sources.length) throw new Error('VOE manifest check failed');
    return {
      provider: 'lamda',
      providerLabel: 'VOE Direct HLS',
      sources,
      subtitles: []
    };
  }

  if (provider === 'delta') {
    const data = await fetchPromoxServerJson(`/allmovies/${suffix}`, 6500);
    const list = Array.isArray(data?.streams) ? data.streams.filter(x => x && x.url) : [];
    if (!list.length) throw new Error('AllMovies empty');
    const hindiList = list.filter(x => /hindi|\bhi\b/i.test(String(x.language || ''))).slice(0, 2);
    const englishList = list.filter(x => /english|\ben\b/i.test(String(x.language || ''))).slice(0, 2);
    const finalList = [...hindiList, ...englishList].length ? [...hindiList, ...englishList] : list.slice(0, 2);
    const settled = await Promise.allSettled(finalList.map((st, idx) => {
      const normLang = normalizeServerTrackLang(st.language, origLang, `Audio ${idx + 1}`);
      const isDirectMp4 = st.type === 'mp4' || /\.(mp4|webm)(\?|$)/i.test(st.url);
      return isDirectMp4
        ? probeDirectMp4SourceForFastStream(st.url, st.headers || {}, { quality: st.quality || '1080p HD', language: normLang, label: normLang })
        : warmHlsSourceForFastStream(st.url, st.headers || {}, { quality: st.quality || '1080p HD', language: normLang, label: normLang });
    }));
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 4);
    if (!sources.length) throw new Error('AllMovies streams failed');
    return {
      provider: 'delta',
      providerLabel: 'AllMovies Hindi / English Dub',
      sources,
      subtitles: []
    };
  }

  if (provider === 'gama') {
    const data = await fetchPromoxServerJson(`/vidzee/${suffix}`, 6500);
    const list = Array.isArray(data?.streams) ? data.streams.filter(x => x && x.url) : [];
    if (!list.length) throw new Error('VidZee empty');
    const hindiList = list.filter(x => /hindi|\bhi\b/i.test(String(x.language || ''))).slice(0, 2);
    const englishList = list.filter(x => /english|\ben\b/i.test(String(x.language || ''))).slice(0, 2);
    const finalList = [...hindiList, ...englishList].length ? [...hindiList, ...englishList] : list.slice(0, 2);
    const settled = await Promise.allSettled(finalList.map((st, idx) => {
      const normLang = normalizeServerTrackLang(st.language, origLang, `Track ${idx + 1}`);
      const isDirectMp4 = (st.type || 'mp4') === 'mp4' || /\.(mp4|webm|mkv)(\?|$)/i.test(st.url);
      return isDirectMp4
        ? probeDirectMp4SourceForFastStream(st.url, st.headers || {}, { quality: st.quality || '1080p HD', language: normLang, label: normLang })
        : warmHlsSourceForFastStream(st.url, st.headers || {}, { quality: st.quality || '1080p HD', language: normLang, label: normLang });
    }));
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 4);
    if (!sources.length) throw new Error('VidZee streams failed');
    return {
      provider: 'gama',
      providerLabel: 'VidZee Hindi / Multi-Audio',
      sources,
      subtitles: []
    };
  }

  if (provider === 'anime') {
    const candidateIds = await resolveAniListCandidates(mediaType, tmdbId, meta.title || '', meta.year || '', s);
    if (!candidateIds.length) throw new Error('No AniList match');
    const ep = isTv ? Math.max(1, Number(e) || 1) : 1;
    const probed = await Promise.all(candidateIds.slice(0, 2).map(id => fetchHiAnimeCandidate(id, ep)));
    const winner = probed.find(p => p && Array.isArray(p.sources) && p.sources.length > 0);
    if (!winner) throw new Error('HiAnime empty');
    const settled = await Promise.allSettled(winner.sources.slice(0, 2).map((st, idx) =>
      warmHlsSourceForFastStream(st.url, st.headers || ANIME_STREAM_HDRS, {
        quality: st.quality || '720p/1080p HD',
        language: st.language || (idx === 0 ? 'English' : 'Original'),
        label: st.label || st.language || 'HD'
      })
    ));
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 3);
    if (!sources.length) throw new Error('HiAnime manifest check failed');
    const subs = Array.isArray(winner.subtitles)
      ? winner.subtitles.map(x => ({
          ...x,
          label: formatServerSubLabel(x.label || x.lang || 'English')
        }))
      : [];
    return {
      provider: 'anime',
      providerLabel: 'NOVA Anime HD',
      sources,
      subtitles: subs
    };
  }

  if (provider === 'vegaplay') {
    const data = await resolveHindiMultiAudioStream({
      mediaType,
      tmdbId,
      season: s,
      episode: e,
      title: meta.title || '',
      timeoutMs: 6500
    });
    if (!data?.ok || !Array.isArray(data.sources) || !data.sources.length) {
      throw new Error('VegaPlay empty');
    }
    const pick = data.sources[0];
    const warmed = await warmHlsSourceForFastStream(pick.url, pick.headers || {}, {
      quality: pick.quality || '1080p',
      language: pick.language || (data.hasHindi ? 'Hindi' : 'English'),
      label: pick.label || (data.hasHindi ? 'Hindi • English' : 'English'),
      proxyAllSegments: true
    }, 6500);
    const masterTxt = String(warmed._rewrittenM3u8 || warmed.inlineM3u8Text || '');
    const masterHasHi = Boolean(warmed._masterHasHi) || /TYPE=AUDIO[^\n]*(?:LANGUAGE="hi"|NAME="[^"]*hindi)/i.test(masterTxt);
    const masterHasEn = Boolean(warmed._masterHasEn) || /TYPE=AUDIO[^\n]*(?:LANGUAGE="en"|NAME="[^"]*english)/i.test(masterTxt);
    const hasHindi = Boolean(data.hasHindi || masterHasHi || origLang === 'hi');
    const hasEnglish = Boolean(data.hasEnglish || masterHasEn || origLang === 'en');
    const cleanWarmed = stripInternalSourceMeta(warmed);
    cleanWarmed.language = hasHindi ? 'Hindi' : (hasEnglish ? 'English' : cleanWarmed.language);
    cleanWarmed.label = hasHindi && hasEnglish ? 'Hindi • English' : (hasHindi ? 'Hindi' : cleanWarmed.label);
    return {
      provider: 'vegaplay',
      providerLabel: hasHindi ? 'NOVA Hindi HD (Multi-Audio)' : 'NOVA HD (Multi-Audio)',
      hasHindi,
      hasEnglish,
      sources: [cleanWarmed],
      subtitles: []
    };
  }

  if (provider === 'vidrock') {
    const data = await resolveVidRockStream({
      mediaType,
      tmdbId,
      season: s,
      episode: e,
      origLang,
      timeoutMs: 7500
    });
    if (!data?.ok || !Array.isArray(data.sources) || !data.sources.length) {
      throw new Error('VidRock empty');
    }
    const pickSources = meta.hindiOnly
      ? data.sources.filter(st => /hindi|\bhi\b/i.test(`${st.language || ''} ${st.label || ''}`)).slice(0, 1)
      : data.sources.slice(0, 3);
    if (!pickSources.length) {
      throw new Error('VidRock no Hindi track');
    }
    const settled = await Promise.allSettled(
      pickSources.map(st =>
        warmHlsSourceForFastStream(st.url, st.headers || {}, {
          quality: st.quality || '1080p HD',
          language: st.language || 'Original',
          label: st.label || st.language || 'Original',
          proxyAllSegments: true
        }, 7500)
      )
    );
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 4);
    if (!sources.length) throw new Error('VidRock manifest check failed');
    const hasHindi = sources.some(src => /hindi|\bhi\b/i.test(String(src.language || src.label || ''))) || origLang === 'hi';
    const hasEnglish = sources.some(src => /english|\ben\b/i.test(String(src.language || src.label || ''))) || origLang === 'en';
    return {
      provider: 'vidrock',
      providerLabel: hasHindi ? 'NOVA VidRock 4K (Hindi/HD)' : 'NOVA VidRock 4K',
      hasHindi,
      hasEnglish,
      sources,
      subtitles: []
    };
  }

  if (provider === 'castle') {
    const data = await resolveCastleStream({
      mediaType,
      tmdbId,
      season: s,
      episode: e,
      title: meta.title || '',
      year: meta.year || '',
      origLang,
      timeoutMs: 7500
    });
    if (!data?.ok || !Array.isArray(data.sources) || !data.sources.length) {
      throw new Error('Castle empty');
    }
    const pickSources = meta.hindiOnly
      ? data.sources.filter(st => /hindi|\bhi\b/i.test(`${st.language || ''} ${st.label || ''}`)).slice(0, 1)
      : data.sources.slice(0, 2);
    if (!pickSources.length) {
      throw new Error('Castle no Hindi track');
    }
    const warmCastleSource = async (st) => {
      const baseMeta = {
        quality: st.quality || '720p HD',
        language: st.language || 'Original',
        label: st.label || st.language || 'Original',
        proxyAllSegments: true
      };
      if (st.altUrl480 && st.altUrl480 !== st.url) {
        const [r720, r480] = await Promise.allSettled([
          warmHlsSourceForFastStream(st.url, st.headers || {}, { ...baseMeta, quality: '720p HD' }, 7000),
          warmHlsSourceForFastStream(st.altUrl480, st.headers || {}, { ...baseMeta, quality: '480p' }, 7000)
        ]);
        const w720 = r720.status === 'fulfilled' && r720.value?.url ? r720.value : null;
        const w480 = r480.status === 'fulfilled' && r480.value?.url ? r480.value : null;
        if (w720 && w480) {
          const seg720 = Number(w720._seg0Bytes || 0);
          const seg480 = Number(w480._seg0Bytes || 0);
          const prefer480 = !CF_SEGMENT_PROXY_URL && seg720 > 1250000 && seg480 > 0 && seg480 < seg720;
          const isHeaderless = /img\d*\.(?:hscow|fcxmb)\.com\//i.test(st.url) && /img\d*\.(?:hscow|fcxmb)\.com\//i.test(st.altUrl480);
          const cleanHdrs = isHeaderless ? {} : sanitizeServerHeaders(st.headers || {});
          const hdrsJson = Object.keys(cleanHdrs).length ? JSON.stringify(cleanHdrs) : '';
          const synthQs = `v480=${encodeURIComponent(st.altUrl480)}&v720=${encodeURIComponent(st.url)}${prefer480 ? '&prefer480=1' : ''}${hdrsJson ? `&headers=${encodeURIComponent(hdrsJson)}` : ''}&segs=1`;
          const localSynthUrl = `/api/hls-proxy/synth-master.m3u8?${synthQs}`;
          const useCfEdgeSynth = Boolean(CF_SEGMENT_PROXY_URL && canRouteSegViaCfEdge(st.url) && canRouteSegViaCfEdge(st.altUrl480));
          const cfKeyParam = CF_SEGMENT_PROXY_KEY ? `&k=${encodeURIComponent(CF_SEGMENT_PROXY_KEY)}` : '';
          const synthUrl = useCfEdgeSynth
            ? `${CF_SEGMENT_PROXY_URL}/synth-master.m3u8?${synthQs}${cfKeyParam}`
            : localSynthUrl;
          const synthM3u8 = useCfEdgeSynth
            ? ''
            : buildSynthMultiQualMasterM3u8({
                v480: st.altUrl480,
                v720: st.url,
                headersJson: hdrsJson,
                proxySegs: true,
                audioPid: 0,
                prefer480
              });
          const primaryW = prefer480 ? w480 : w720;
          const tracks = (primaryW._detectedAudioTracks?.length ? primaryW._detectedAudioTracks : (w720._detectedAudioTracks || w480._detectedAudioTracks || []));
          // Pre-seed child manifest cache with detected Hindi/English PIDs when serving via local origin proxy
          if (!useCfEdgeSynth && tracks.length >= 2 && primaryW._rewrittenM3u8) {
            const primaryRawUrl = prefer480 ? st.altUrl480 : st.url;
            const picks = selectPreferredMuxedAudioTracks(tracks, origLang);
            for (const pk of picks) {
              const childProxy = `/api/hls-proxy/playlist.m3u8?url=${encodeURIComponent(primaryRawUrl)}${hdrsJson ? `&headers=${encodeURIComponent(hdrsJson)}` : ''}&segs=1&apid=${pk.pid}`;
              const cKey = makeManifestCacheKeyFromProxyUrl(childProxy);
              if (cKey) {
                putHlsManifestCache(cKey, Buffer.from(addAudioPidToRewrittenM3u8(primaryW._rewrittenM3u8, pk.pid), 'utf8'));
              }
            }
          }
          return {
            url: synthUrl,
            fallbackUrl: localSynthUrl,
            inlineM3u8Text: synthM3u8 || undefined,
            isHls: true,
            proxyAllSegments: true,
            quality: prefer480 ? '720p/480p' : '720p HD',
            language: baseMeta.language,
            label: baseMeta.label,
            _edgeProbed: useCfEdgeSynth,
            _rewrittenM3u8: synthM3u8,
            _hasMasterAudioRenditions: false,
            _detectedAudioTracks: tracks,
            _seg0Bytes: prefer480 ? seg480 : seg720
          };
        }
        if (w480) return w480;
        if (w720) return w720;
        throw new Error('Castle both 720p and 480p failed');
      }
      return warmHlsSourceForFastStream(st.url, st.headers || {}, baseMeta, 7500);
    };
    const settled = await Promise.allSettled(pickSources.map(warmCastleSource));
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 4);
    if (!sources.length) throw new Error('Castle manifest check failed');
    const hasHindi = sources.some(src => /hindi|\bhi\b/i.test(String(src.language || src.label || ''))) || origLang === 'hi';
    const hasEnglish = sources.some(src => /english|\ben\b/i.test(String(src.language || src.label || ''))) || origLang === 'en';
    const subs = Array.isArray(data.subtitles)
      ? data.subtitles.filter(x => x && x.url).map(x => ({
          label: formatServerSubLabel(x.label || x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          source: 'Castle'
        }))
      : [];
    return {
      provider: 'castle',
      providerLabel: hasHindi ? 'NOVA Castle HD (Hindi)' : 'NOVA Castle HD',
      hasHindi,
      hasEnglish,
      sources,
      subtitles: subs
    };
  }

  if (provider === 'anikage') {
    const data = await resolveAniKageStream({
      mediaType,
      tmdbId,
      season: s,
      episode: e,
      title: meta.title || '',
      timeoutMs: 6500
    });
    if (!data?.ok || !Array.isArray(data.sources) || !data.sources.length) {
      throw new Error('AniKage empty');
    }
    const settled = await Promise.allSettled(
      data.sources.slice(0, 2).map(st =>
        warmHlsSourceForFastStream(st.url, st.headers || {}, {
          quality: st.quality || '1080p HD',
          language: st.language || 'Original',
          label: st.label || st.language || 'Original',
          proxyAllSegments: true
        }, 5500)
      )
    );
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 3);
    if (!sources.length) throw new Error('AniKage manifest check failed');
    const subs = Array.isArray(data.subtitles)
      ? data.subtitles.filter(x => x && x.url).map(x => ({
          label: formatServerSubLabel(x.label || x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          source: 'AniKage'
        }))
      : [];
    return {
      provider: 'anikage',
      providerLabel: 'NOVA AniKage HD',
      hasHindi: sources.some(src => /hindi|\bhi\b/i.test(String(src.language || src.label || ''))),
      hasEnglish: Boolean(data.hasEnglish) || sources.some(src => /english|\ben\b/i.test(String(src.language || src.label || ''))),
      sources,
      subtitles: subs
    };
  }

  if (provider === 'animesalt') {
    const data = await resolveAnimeSaltStream({
      mediaType,
      tmdbId,
      season: s,
      episode: e,
      title: meta.title || '',
      timeoutMs: 7500
    });
    if (!data?.ok || !Array.isArray(data.sources) || !data.sources.length) {
      throw new Error('AnimeSalt empty');
    }
    const settled = await Promise.allSettled(
      data.sources.slice(0, 2).map(st => {
        const isDirectMp4 = st.type === 'mp4' || /\.(mp4|webm)(\?|$)/i.test(st.url);
        return isDirectMp4
          ? probeDirectMp4SourceForFastStream(st.url, st.headers || {}, { quality: st.quality || '1080p HD', language: st.language || 'Hindi', label: st.label || 'Hindi' })
          : warmHlsSourceForFastStream(st.url, st.headers || {}, { quality: st.quality || '1080p HD', language: st.language || 'Hindi', label: st.label || 'Hindi', proxyAllSegments: true });
      })
    );
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 3);
    if (!sources.length) throw new Error('AnimeSalt streams failed');
    const hasHindi = sources.some(src => /hindi|\bhi\b/i.test(String(src.language || src.label || '')));
    return {
      provider: 'animesalt',
      providerLabel: hasHindi ? 'NOVA AnimeSalt (Hindi Dub)' : 'NOVA AnimeSalt HD',
      hasHindi,
      hasEnglish: Boolean(data.hasEnglish) || sources.some(src => /english|\ben\b/i.test(String(src.language || src.label || ''))),
      sources,
      subtitles: []
    };
  }

  if (provider === 'desihindi') {
    if (mediaType !== 'movie') throw new Error('DesiHindi movie-only');
    const data = await resolveDesiHindiStream({
      mediaType,
      tmdbId,
      title: meta.title || '',
      year: meta.year || '',
      origLang,
      timeoutMs: 7500
    });
    if (!data?.ok || !Array.isArray(data.sources) || !data.sources.length) {
      throw new Error('DesiHindi empty');
    }
    const settled = await Promise.allSettled(
      data.sources.slice(0, 2).map(st =>
        warmHlsSourceForFastStream(st.url, st.headers || {}, {
          quality: st.quality || '1080p/720p',
          language: 'Hindi',
          label: 'Hindi (Desi)',
          proxyAllSegments: true
        }, 6500)
      )
    );
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 2);
    if (!sources.length) throw new Error('DesiHindi manifest check failed');
    return {
      provider: 'desihindi',
      providerLabel: 'NOVA DesiHindi HD',
      hasHindi: true,
      hasEnglish: false,
      sources,
      subtitles: []
    };
  }

  if (provider === 'turso') {
    if (!liveCatalog?.turso?.configured) {
      throw new Error('Turso not configured');
    }
    const row = await liveCatalog.turso.getImportedStream(mediaType, tmdbId, s, e, {
      bypassCache: Boolean(meta.bypassCache)
    });
    if (!row || !Array.isArray(row.streams) || !row.streams.length) {
      throw new Error('Turso imported stream not found');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const rawFiltered = row.streams
      .filter((st) => {
        if (!st || !st.url || !/^https?:\/\//i.test(st.url)) return false;
        if (st.isEmbed || st.format === 'embed') return false;
        if (/\.(mkv|mpd|zip|rar|7z)(\?|"|$|%22)/i.test(st.url)) return false;
        if (/aoneroom\.com\/other\/|b164fbfb4347792950bdfbfb563d39d9|80da52722ee7de7a4303290af6783424|index_preview|01_erotic/i.test(st.url)) return false;
        // 0ms pre-check: skip already-expired signed tokens & CF-locked streamrip proxy URLs BEFORE slicing!
        const expSec = extractUrlExpiryEpochSec(st.url);
        if (expSec > 0 && expSec <= nowSec) return false;
        if (/proxy\.streamrip\.fun\//i.test(st.url)) return false;
        return true;
      });

    // Prioritize real Hindi HLS streams FIRST (preventing .slice() from ever dropping Hindi at index >= 5!),
    // followed by fast English/Original HLS, then free.finepulfe.xyz, then pixeldrain last.
    const scoreTursoCandidate = (st) => {
      const u = String(st.url || '');
      const isPixel = st.provider === '4khdhub' || /pixeldrain\.(dev|com)\/api\/file\//i.test(u);
      if (isPixel) return 5;
      const isFinepulfe = /free\.finepulfe\.xyz\//i.test(u);
      const isHi = Boolean(st.isHindi || /hindi|\bhi\b/i.test(`${st.language || ''} ${st.audio || ''} ${st.label || ''}`));
      const isHeavy720 = /\/hls\/[^/]+\/720\//i.test(u);
      if (isHi && !isFinepulfe && !isHeavy720) return 0;
      if (isHi && !isFinepulfe) return 1;
      if (!isFinepulfe) return 2;
      return isHi ? 3 : 4;
    };
    const ranked = rawFiltered
      .map((st, idx) => ({ st, idx, prio: scoreTursoCandidate(st) }))
      .sort((a, b) => (a.prio - b.prio) || (a.idx - b.idx))
      .map(x => x.st);

    // Pick up to 3 distinct-host/language top candidates (at least 1 Hindi + 1 English/Other when both exist)
    const playableCandidates = [];
    const hiFirst = ranked.find(st => st.isHindi || /hindi|\bhi\b/i.test(`${st.language || ''} ${st.audio || ''} ${st.label || ''}`));
    if (hiFirst) playableCandidates.push(hiFirst);
    const nonHiFirst = ranked.find(st => st !== hiFirst && !(st.isHindi || /hindi|\bhi\b/i.test(`${st.language || ''} ${st.audio || ''} ${st.label || ''}`)));
    if (nonHiFirst) playableCandidates.push(nonHiFirst);
    for (const st of ranked) {
      if (playableCandidates.length >= 3) break;
      if (!playableCandidates.includes(st)) playableCandidates.push(st);
    }
    if (!playableCandidates.length) {
      throw new Error('Turso imported stream has no live non-expired HLS/MP4 URLs');
    }

    // Probe top 2-3 Turso candidates IN PARALLEL (2-3x faster than sequential loop!)
    const warmTursoCandidate = async (st, idx) => {
      const hdrs = (st.headers && typeof st.headers === 'object' && Object.keys(st.headers).length)
        ? st.headers
        : (row.headers || {});
      const rawLang = st.language || st.audio || (st.isHindi ? 'Hindi' : (idx === 0 && row.has_hindi ? 'Hindi' : 'Original'));
      const normLang = normalizeServerTrackLang(rawLang, origLang, 'Original');
      const label = st.label || (st.provider ? `${normLang} (${st.provider})` : normLang);
      const isDirectMp4 = st.format === 'mp4' || st.type === 'mp4' || /\.(mp4|webm)(\?|$)/i.test(st.url) || /pixeldrain\.(dev|com)\/api\/file\//i.test(st.url);
      return isDirectMp4
        ? probeDirectMp4SourceForFastStream(st.url, hdrs, {
            quality: st.quality || row.primary_quality || '1080p HD',
            language: normLang,
            label
          }, 5000)
        : warmHlsSourceForFastStream(st.url, hdrs, {
            quality: st.quality || row.primary_quality || '1080p HD',
            language: normLang,
            label,
            proxyAllSegments: true
          }, 7000);
    };

    const settled = await Promise.allSettled(playableCandidates.map((st, idx) => warmTursoCandidate(st, idx)));
    const rawWarmed = settled.filter(r => r.status === 'fulfilled' && r.value?.url).map(r => r.value);
    const sources = finalizeProviderHlsSources(rawWarmed, origLang, 4);
    if (!sources.length) {
      throw new Error('Turso imported stream token expired or region-fenced on server');
    }
    const subs = Array.isArray(row.subtitles)
      ? row.subtitles.filter(x => x && x.url).map(x => ({
          label: formatServerSubLabel(x.label || x.lang || 'English'),
          lang: String(x.lang || 'en').slice(0, 2).toLowerCase(),
          url: x.url,
          source: x.source || ''
        }))
      : [];
    const hasHindi = sources.some(src => /hindi|\bhi\b/i.test(String(src.language || src.label || ''))) || origLang === 'hi';
    const hasEnglish = sources.some(src => /english|\ben\b/i.test(String(src.language || src.label || ''))) || origLang === 'en';
    const provTag = row.primary_provider ? String(row.primary_provider).toUpperCase() : 'STUDIO';
    return {
      provider: 'turso',
      providerLabel: hasHindi ? `NOVA Cloud (${provTag} • Hindi/HD)` : `NOVA Cloud (${provTag} • HD)`,
      hasHindi,
      hasEnglish,
      sources,
      subtitles: subs
    };
  }

  throw new Error(`Unknown provider: ${provider}`);
}

function rewarmCachedBundleInBackground(bundle) {
  const firstSrc = bundle?.sources?.[0];
  if (!firstSrc?.isHls || !firstSrc.url || isCfEdgeSegmentUrl(firstSrc.url)) return;
  try {
    const u = new URL(firstSrc.url, 'http://localhost');
    const isSynth = /\/synth-master\.m3u8$/i.test(u.pathname);
    const rawTarget = isSynth
      ? (u.searchParams.get('prefer480') === '1'
          ? (u.searchParams.get('v480') || u.searchParams.get('v720') || '')
          : (u.searchParams.get('v720') || u.searchParams.get('v480') || ''))
      : (u.searchParams.get('url') || '');
    const hdrJson = u.searchParams.get('headers') || '';
    const ref = u.searchParams.get('ref') || '';
    const proxyAllSegments = Boolean(firstSrc.proxyAllSegments || u.searchParams.get('segs') === '1');
    let hdrs = {};
    if (hdrJson) { try { hdrs = JSON.parse(hdrJson) || {}; } catch {} }
    if (ref && !hdrs.Referer) hdrs.Referer = ref;
    if (rawTarget) {
      warmHlsSourceForFastStream(rawTarget, hdrs, { ...firstSrc, proxyAllSegments }, 5500)
        .then((w) => {
          if (firstSrc.audioPid > 0 && w?._rewrittenM3u8) {
            const vM3u8 = addAudioPidToRewrittenM3u8(w._rewrittenM3u8, firstSrc.audioPid);
            const targetProxyUrl = isSynth
              ? `/api/hls-proxy/playlist.m3u8?url=${encodeURIComponent(rawTarget)}${hdrJson ? `&headers=${encodeURIComponent(hdrJson)}` : ''}&segs=1&apid=${firstSrc.audioPid}`
              : firstSrc.url;
            const vKey = makeManifestCacheKeyFromProxyUrl(targetProxyUrl);
            if (vKey && vM3u8) putHlsManifestCache(vKey, Buffer.from(vM3u8, 'utf8'));
          }
        })
        .catch(() => {});
    }
  } catch {}
}

function putFastStreamCache(key, entry) {
  if (fastStreamCache.has(key)) fastStreamCache.delete(key);
  while (fastStreamCache.size >= FAST_STREAM_CACHE_MAX) {
    const oldestKey = fastStreamCache.keys().next().value;
    if (!oldestKey) break;
    fastStreamCache.delete(oldestKey);
  }
  fastStreamCache.set(key, entry);
}

async function resolveFastStreamOnServer({
  mediaType = 'movie',
  tmdbId = 0,
  s = 1,
  e = 1,
  title = '',
  year = '',
  origLang = '',
  isAnime = false,
  isAnimation = false,
  bypassCache = false
}) {
  const mType = mediaType === 'tv' ? 'tv' : 'movie';
  const idNum = Number(tmdbId || 0);
  const seasonNum = Math.max(1, Number(s) || 1);
  const epNum = mType === 'tv' ? Math.max(1, Number(e) || 1) : 1;
  const key = `${mType}:${idNum}:${seasonNum}:${epNum}`;
  const t0 = Date.now();

  if (bypassCache) {
    fastStreamCache.delete(key);
  } else {
    const cached = fastStreamCache.get(key);
    if (cached && (Date.now() - cached.ts < FAST_STREAM_CACHE_TTL)) {
      rewarmCachedBundleInBackground(cached.bundle);
      return {
        bundle: cached.bundle,
        backups: cached.backups || [],
        hint: cached.hint || null,
        failedProviders: cached.failedProviders || [],
        fromCache: true,
        elapsedMs: Date.now() - t0
      };
    }
    const existingFlight = fastStreamInFlight.get(key);
    if (existingFlight) {
      const res = await existingFlight;
      return { ...res, fromCache: false, deduped: true, elapsedMs: Date.now() - t0 };
    }
  }

  const runPromise = (async () => {
    const hint = idNum > 0
      ? await Promise.race([
          liveCatalog.getItemHint(mType, idNum).catch(() => null),
          new Promise(r => setTimeout(() => r(null), 450))
        ])
      : null;
    const srvHealth = hint?.providerHealth || {};
    const knownProviders = Array.isArray(hint?.providers) ? hint.providers : [];
    const effOrigLang = String(origLang || hint?.origLang || '').toLowerCase();
    const meta = { title, year, origLang: effOrigLang, isAnime, isAnimation, bypassCache };

    const skipVega = !bypassCache && srvHealth.vegaplay === false;
    const skipVidrock = !bypassCache && srvHealth.vidrock === false;
    const skipCastle = !bypassCache && srvHealth.castle === false;
    const skipDelta = !bypassCache && srvHealth.delta === false;
    const skipGama = !bypassCache && srvHealth.gama === false;
    const bothCoreFalse = srvHealth.beta === false && srvHealth.lamda === false;
    const skipBeta = !bypassCache && !bothCoreFalse && srvHealth.beta === false;
    const skipLamda = !bypassCache && !bothCoreFalse && srvHealth.lamda === false;
    const wantAnime = Boolean(isAnime || isAnimation || knownProviders.includes('anime') || knownProviders.includes('anikage') || knownProviders.includes('animesalt'));
    const skipAnime = !wantAnime || (!bypassCache && srvHealth.anime === false);
    const skipAniKage = !wantAnime || (!bypassCache && srvHealth.anikage === false);
    const skipAnimeSalt = !wantAnime || (!bypassCache && srvHealth.animesalt === false);

    const completedBackups = [];
    const failedProviders = [];
    const recordBackup = (bundle) => {
      if (!bundle?.sources?.length) return bundle;
      if (!completedBackups.some(b => b.provider === bundle.provider)) {
        completedBackups.push(bundle);
      }
      const cachedNow = fastStreamCache.get(key);
      if (cachedNow && cachedNow.bundle?.provider !== bundle.provider) {
        if (!cachedNow.backups.some(b => b.provider === bundle.provider)) {
          cachedNow.backups.push(bundle);
        }
      }
      const bundleHasHi = serverBundleHasHindi(bundle, effOrigLang);
      if (hint?.found && (!knownProviders.includes(bundle.provider) || hint.isTemporarilyDown || (bundleHasHi && !hint.hasHindi))) {
        liveCatalog.markProviderAlive(mType, idNum, bundle.provider, {
          hasHindi: bundleHasHi,
          hasEnglish: Boolean(bundle.hasEnglish)
        }).catch(() => {});
      }
      return bundle;
    };

    const launchProv = (prov, skip) =>
      skip
        ? Promise.reject(new Error(`${prov} skipped`))
        : resolveFastProviderOnServer(prov, mType, idNum, seasonNum, epNum, meta)
            .then(recordBackup)
            .catch((err) => {
              if (!failedProviders.includes(prov)) failedProviders.push(prov);
              throw err;
            });

    // TURSO-FIRST SMART PARALLEL GATE (Hindi-Aware, Fast-Seg0 Preferred & Low-RAM):
    // 1. Peek at Turso row (~80ms). If it ALREADY has a live, fast non-CF Hindi stream, warm ONLY Turso (~400ms).
    // 2. If Turso row lacks live fast Hindi (English-only, CF-blocked proxy.streamrip, fake-Hindi finepulfe,
    //    or bloated 6.8MB /hls/720/ TS), launch Turso + lightweight hindiOnly VidRock & Castle (480p+720p)
    //    IN PARALLEL right at t=0ms! Prefer fast small-seg0 (<=1.25MB) Hindi over bloated 6.8MB TS!
    if (liveCatalog?.turso?.configured) {
      const tursoPeek = await liveCatalog.turso.getImportedStream(mType, idNum, seasonNum, epNum, {
        bypassCache
      }).catch(() => null);

      const nowPeekSec = Math.floor(Date.now() / 1000);
      const peekHasFastHindi = Boolean(
        effOrigLang === 'hi' ||
        (tursoPeek?.streams || []).some((st) => {
          if (!st?.url || st.isEmbed || st.format === 'embed') return false;
          if (/proxy\.streamrip\.fun\/|free\.finepulfe\.xyz\/|\/hls\/[^/]+\/720\//i.test(st.url)) return false;
          const exp = extractUrlExpiryEpochSec(st.url);
          if (exp > 0 && exp <= nowPeekSec) return false;
          return Boolean(st.isHindi || /hindi|\bhi\b/i.test(`${st.language || ''} ${st.label || ''}`));
        })
      );

      const tursoPromise = launchProv('turso', false).catch(() => null);

      const getBundleHindiSeg0 = (b) => {
        const hi = (b?.sources || []).find(s => /hindi|\bhi\b/i.test(`${s.language || ''} ${s.label || ''}`));
        return Number(hi?.seg0Bytes || 0);
      };

      const createHindiHitPromise = () => {
        const allowDesi = mType === 'movie';
        if (skipVidrock && skipCastle && !allowDesi) return null;
        const hindiMeta = { ...meta, hindiOnly: true };
        const launchHindiOnly = (prov) =>
          resolveFastProviderOnServer(prov, mType, idNum, seasonNum, epNum, hindiMeta)
            .then((b) => {
              if (b?.sources?.length && b.sources.some(s => /hindi|\bhi\b/i.test(`${s.language || ''} ${s.label || ''}`))) {
                return b;
              }
              throw new Error(`${prov} no Hindi`);
            });
        const vrTask = !skipVidrock ? launchHindiOnly('vidrock') : null;
        const caTask = !skipCastle ? launchHindiOnly('castle') : null;
        const dhTask = allowDesi ? launchHindiOnly('desihindi') : null;
        if (vrTask) vrTask.catch(() => {});
        if (caTask) caTask.catch(() => {});
        if (dhTask) dhTask.catch(() => {});
        const active = [
          ...(vrTask ? [vrTask.then(b => ({ prov: 'vidrock', b }))] : []),
          ...(caTask ? [caTask.then(b => ({ prov: 'castle', b }))] : []),
          ...(dhTask ? [dhTask.then(b => ({ prov: 'desihindi', b }))] : [])
        ];
        if (!active.length) return null;

        // Smart race: return immediately if winner is Castle/DesiHindi OR fast (seg0 <= 1.25 MB).
        // If VidRock wins first with a heavy >1.25 MB TS, wait up to 2.5s for Castle if running.
        const smartRace = (async () => {
          const first = await Promise.any(active);
          const firstSeg0 = getBundleHindiSeg0(first.b);
          if (first.prov !== 'vidrock' || !caTask || (firstSeg0 > 0 && firstSeg0 <= 1250000)) {
            return first.b;
          }
          const caResult = await Promise.race([
            caTask.catch(() => null),
            new Promise(r => setTimeout(() => r(null), 2500))
          ]);
          if (caResult) {
            const caSeg0 = getBundleHindiSeg0(caResult);
            if (!firstSeg0 || (caSeg0 > 0 && caSeg0 < firstSeg0)) {
              return caResult;
            }
          }
          return first.b;
        })();
        smartRace.catch(() => {});
        return smartRace;
      };

      // Start lightweight hindiOnly VidRock & Castle IN PARALLEL right away when Turso lacks fast Hindi!
      let hindiHitPromise = (tursoPeek && !peekHasFastHindi) ? createHindiHitPromise() : null;

      const tursoWinner = await tursoPromise;
      if (tursoWinner?.sources?.length) {
        const mergeHindiIntoTursoBundle = (baseBundle, hindiBundle) => {
          if (!hindiBundle?.sources?.length) return baseBundle;
          const hiSrcs = hindiBundle.sources.filter(s => /hindi|\bhi\b/i.test(`${s.language || ''} ${s.label || ''}`));
          const pickHi = hiSrcs.length ? hiSrcs.slice(0, 1) : hindiBundle.sources.slice(0, 1);
          const seenUrls = new Set(pickHi.map(s => s.url));
          // Keep clean non-Hindi backup sources from Turso (don't keep a slower heavy Hindi duplicate ahead of English)
          const enSrcs = (baseBundle.sources || [])
            .filter(s => s?.url && !seenUrls.has(s.url) && !/hindi|\bhi\b/i.test(`${s.language || ''} ${s.label || ''}`))
            .slice(0, 2);
          const fallbackSrcs = enSrcs.length
            ? enSrcs
            : (baseBundle.sources || []).filter(s => s?.url && !seenUrls.has(s.url)).slice(0, 2);
          const mergedSubs = [...(baseBundle.subtitles || [])];
          const subSeen = new Set(mergedSubs.map(x => x.url));
          for (const sub of (hindiBundle.subtitles || [])) {
            if (sub?.url && !subSeen.has(sub.url)) {
              subSeen.add(sub.url);
              mergedSubs.push(sub);
            }
          }
          return {
            ...baseBundle,
            hasHindi: true,
            hasEnglish: Boolean(baseBundle.hasEnglish) || fallbackSrcs.some(s => /english|\ben\b/i.test(`${s.language || ''} ${s.label || ''}`)),
            providerLabel: baseBundle.providerLabel.includes('Hindi')
              ? baseBundle.providerLabel
              : baseBundle.providerLabel.replace(/\)$/, ' • Hindi/EN)'),
            sources: [...pickHi, ...fallbackSrcs],
            subtitles: mergedSubs
          };
        };

        let finalBundle = tursoWinner;
        const extraBackups = [];
        const tursoHiSrc = tursoWinner.sources.find(s => /hindi|\bhi\b/i.test(`${s.language || ''} ${s.label || ''}`));
        const tursoHiSeg0 = Number(tursoHiSrc?.seg0Bytes || 0);
        const tursoHasFastHindi = Boolean(
          effOrigLang === 'hi' ||
          (tursoHiSrc && (CF_SEGMENT_PROXY_URL || !(tursoHiSeg0 > 1500000)))
        );

        if (!tursoHasFastHindi && !hindiHitPromise) {
          hindiHitPromise = createHindiHitPromise();
        }

        if (!tursoHasFastHindi && hindiHitPromise) {
          const remainingMs = Math.max(3000, 10500 - (Date.now() - t0));
          let hindiBundle = null;
          try {
            hindiBundle = await new Promise((resolve) => {
              let done = false;
              const finish = (val) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(val);
              };
              const timer = setTimeout(() => finish(null), remainingMs);
              hindiHitPromise.then(b => finish(b)).catch(() => finish(null));
            });
          } catch {}

          if (hindiBundle?.sources?.length) {
            const liveHiSeg0 = getBundleHindiSeg0(hindiBundle);
            if (!tursoHiSrc || !tursoHiSeg0 || (liveHiSeg0 > 0 && liveHiSeg0 < tursoHiSeg0)) {
              finalBundle = mergeHindiIntoTursoBundle(tursoWinner, hindiBundle);
              extraBackups.push(hindiBundle);
            }
          } else {
            // If Hindi finishes just after the cap, enrich the cached bundle automatically so next request has Hindi!
            hindiHitPromise.then((lateHi) => {
              if (!lateHi?.sources?.length) return;
              const cachedNow = fastStreamCache.get(key);
              if (cachedNow && cachedNow.bundle && (!cachedNow.bundle.hasHindi || getBundleHindiSeg0(cachedNow.bundle) > 1500000)) {
                cachedNow.bundle = mergeHindiIntoTursoBundle(cachedNow.bundle, lateHi);
                if (!cachedNow.backups.some(b => b.provider === lateHi.provider)) {
                  cachedNow.backups.push(lateHi);
                }
              }
            }).catch(() => {});
          }
        }

        putFastStreamCache(key, {
          ts: Date.now(),
          bundle: finalBundle,
          backups: extraBackups,
          hint,
          failedProviders
        });
        return { bundle: finalBundle, backups: extraBackups, hint, failedProviders };
      }
    }

    const vegaTask = launchProv('vegaplay', skipVega);
    const vidrockTask = launchProv('vidrock', skipVidrock);
    const eagerCastle = !skipCastle;
    const castleTask = eagerCastle ? launchProv('castle', false) : null;
    const deltaTask = launchProv('delta', skipDelta);
    const gamaTask = launchProv('gama', skipGama);
    const betaTask = launchProv('beta', skipBeta);
    const lamdaTask = launchProv('lamda', skipLamda);
    const animeTask = !skipAnime ? launchProv('anime', false) : null;
    const anikageTask = !skipAniKage ? launchProv('anikage', false) : null;
    const animesaltTask = !skipAnimeSalt ? launchProv('animesalt', false) : null;
    const desihindiTask = (mType === 'movie' && !isAnime) ? launchProv('desihindi', false) : null;

    [
      vegaTask, vidrockTask, deltaTask, gamaTask, betaTask, lamdaTask,
      ...(castleTask ? [castleTask] : []),
      ...(desihindiTask ? [desihindiTask] : []),
      ...(animeTask ? [animeTask] : []),
      ...(anikageTask ? [anikageTask] : []),
      ...(animesaltTask ? [animesaltTask] : [])
    ].forEach(p => p.catch(() => {}));

    const fastHlsRace = Promise.any([
      vidrockTask,
      betaTask,
      lamdaTask,
      ...(castleTask ? [castleTask] : []),
      ...(desihindiTask ? [desihindiTask] : []),
      ...(animeTask ? [animeTask] : []),
      ...(anikageTask ? [anikageTask] : [])
    ]);
    fastHlsRace.catch(() => {});

    const onlyIfHindi = (task) => task.then((b) => {
      if (serverBundleHasHindi(b, effOrigLang)) return b;
      throw new Error('No Hindi track');
    });

    let winner = null;

    if (!winner && isAnime && (animeTask || anikageTask || animesaltTask)) {
      const animeHindiPool = [];
      if (!skipVega) animeHindiPool.push(onlyIfHindi(vegaTask));
      if (!skipVidrock) animeHindiPool.push(onlyIfHindi(vidrockTask));
      if (castleTask) animeHindiPool.push(onlyIfHindi(castleTask));
      if (animesaltTask) animeHindiPool.push(onlyIfHindi(animesaltTask));
      if (animeHindiPool.length) {
        const animeHindi = Promise.any(animeHindiPool);
        animeHindi.catch(() => {});
        try {
          winner = await new Promise((resolve, reject) => {
            let settled = false;
            let graceTimer = null;
            const done = (ok, val) => {
              if (settled) return;
              settled = true;
              if (graceTimer) clearTimeout(graceTimer);
              ok ? resolve(val) : reject(val);
            };
            animeHindi.then(b => done(true, b)).catch(err => done(false, err));
            fastHlsRace.then(() => {
              if (settled) return;
              graceTimer = setTimeout(() => done(false, new Error('Anime Hindi wait cap')), 2200);
            }).catch(() => {});
          });
        } catch {}
      }
      if (!winner) {
        try {
          winner = await Promise.any([
            ...(animeTask ? [animeTask] : []),
            ...(anikageTask ? [anikageTask] : []),
            vegaTask,
            vidrockTask,
            ...(castleTask ? [castleTask] : []),
            betaTask,
            lamdaTask,
            ...(animesaltTask ? [animesaltTask] : []),
            deltaTask
          ]);
        } catch {}
      }
    } else if (!winner) {
      const legacyHindiUp = !skipDelta || !skipGama;
      const catalogSaysNoHindi = Boolean(hint?.found && !hint.hasHindi && effOrigLang !== 'hi');
      // Always give healthy VegaPlay / VidRock / Castle / DesiHindi a chance even if older catalog entry had hasHindi:false!
      const shouldWaitForHindi = !skipVega || !skipVidrock || Boolean(castleTask) || Boolean(desihindiTask) || (legacyHindiUp && !catalogSaysNoHindi);

      if (shouldWaitForHindi) {
        const hindiRace = Promise.any([
          onlyIfHindi(vegaTask),
          onlyIfHindi(vidrockTask),
          ...(castleTask ? [onlyIfHindi(castleTask)] : []),
          ...(desihindiTask ? [onlyIfHindi(desihindiTask)] : []),
          onlyIfHindi(deltaTask),
          onlyIfHindi(gamaTask)
        ]);
        hindiRace.catch(() => {});
        const graceMs = effOrigLang === 'hi' ? 4000 : 2800;
        try {
          winner = await new Promise((resolve, reject) => {
            let settled = false;
            let graceTimer = null;
            const done = (ok, val) => {
              if (settled) return;
              settled = true;
              if (graceTimer) clearTimeout(graceTimer);
              ok ? resolve(val) : reject(val);
            };
            hindiRace.then(b => done(true, b)).catch(err => done(false, err));
            fastHlsRace.then(() => {
              if (settled) return;
              graceTimer = setTimeout(() => done(false, new Error('Hindi wait cap')), graceMs);
            }).catch(() => {});
          });
        } catch {}
      }
    }

    if (!winner) {
      try {
        winner = await Promise.any([
          vegaTask,
          vidrockTask,
          betaTask,
          lamdaTask,
          ...(castleTask ? [castleTask] : []),
          ...(desihindiTask ? [desihindiTask] : []),
          deltaTask,
          ...(animeTask ? [animeTask] : []),
          ...(anikageTask ? [anikageTask] : []),
          ...(animesaltTask ? [animesaltTask] : [])
        ]);
      } catch {}
    }

    // Wave-2 Rescue: If Wave-1 engines all missed and Castle wasn't launched yet, launch Castle now!
    if (!winner && !castleTask && !skipCastle) {
      try {
        winner = await launchProv('castle', false);
      } catch {}
    }
    if (!winner) {
      try {
        winner = await gamaTask;
      } catch {}
    }

    if (!winner?.sources?.length) {
      throw new Error('All fast-stream providers unavailable');
    }

    // LAYER 1: On-Demand Instant AutoHeal — persist fresh live fallback stream back into Turso in background!
    if (liveCatalog?.turso?.configured && winner.provider !== 'turso' && typeof deadLinkScanner?.healFromLiveBundle === 'function') {
      deadLinkScanner.healFromLiveBundle({
        mediaType: mType,
        tmdbId: idNum,
        season: seasonNum,
        episode: epNum,
        bundle: winner,
        reason: 'on_demand_expired'
      }).catch(() => {});
    }

    const backups = completedBackups.filter(b => b.provider !== winner.provider);
    putFastStreamCache(key, {
      ts: Date.now(),
      bundle: winner,
      backups,
      hint,
      failedProviders
    });
    return { bundle: winner, backups, hint, failedProviders };
  })();

  if (!bypassCache) {
    fastStreamInFlight.set(key, runPromise);
  }
  try {
    const out = await runPromise;
    return { ...out, fromCache: false, elapsedMs: Date.now() - t0 };
  } finally {
    if (fastStreamInFlight.get(key) === runPromise) {
      fastStreamInFlight.delete(key);
    }
  }
}

function handlePrewarmStream(req, res, searchParams) {
  const mediaType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(searchParams.get('id') || 0);
  const s = Math.max(1, Number(searchParams.get('s') || 1) || 1);
  const e = mediaType === 'tv' ? Math.max(1, Number(searchParams.get('e') || 1) || 1) : 1;
  if (!(tmdbId > 0)) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Missing id"}'));
  }

  const key = `${mediaType}:${tmdbId}:${s}:${e}`;
  const cached = fastStreamCache.get(key);
  if (cached && (Date.now() - cached.ts < FAST_STREAM_CACHE_TTL)) {
    rewarmCachedBundleInBackground(cached.bundle);
    return sendBuffer(req, res, 202, 'application/json; charset=utf-8', Buffer.from('{"ok":true,"status":"cached"}'));
  }
  if (fastStreamInFlight.has(key)) {
    return sendBuffer(req, res, 202, 'application/json; charset=utf-8', Buffer.from('{"ok":true,"status":"inflight"}'));
  }
  if (activePrewarms >= FAST_PREWARM_MAX_CONCURRENT) {
    return sendBuffer(req, res, 202, 'application/json; charset=utf-8', Buffer.from('{"ok":true,"status":"busy"}'));
  }

  activePrewarms++;
  resolveFastStreamOnServer({
    mediaType,
    tmdbId,
    s,
    e,
    title: String(searchParams.get('title') || '').slice(0, 120),
    year: String(searchParams.get('year') || '').slice(0, 8),
    origLang: String(searchParams.get('origLang') || '').slice(0, 10),
    isAnime: searchParams.get('isAnime') === '1',
    isAnimation: searchParams.get('isAnimation') === '1',
    bypassCache: false
  })
    .catch(() => {})
    .finally(() => {
      activePrewarms = Math.max(0, activePrewarms - 1);
    });

  return sendBuffer(req, res, 202, 'application/json; charset=utf-8', Buffer.from('{"ok":true,"status":"warming"}'));
}

async function handleFastStream(req, res, searchParams) {
  const mediaType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(searchParams.get('id') || 0);
  const s = Math.max(1, Number(searchParams.get('s') || 1) || 1);
  const e = mediaType === 'tv' ? Math.max(1, Number(searchParams.get('e') || 1) || 1) : 1;
  if (!(tmdbId > 0)) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Missing id"}'));
  }
  const t0 = Date.now();
  try {
    const out = await resolveFastStreamOnServer({
      mediaType,
      tmdbId,
      s,
      e,
      title: String(searchParams.get('title') || '').slice(0, 120),
      year: String(searchParams.get('year') || '').slice(0, 8),
      origLang: String(searchParams.get('origLang') || '').slice(0, 10),
      isAnime: searchParams.get('isAnime') === '1',
      isAnimation: searchParams.get('isAnimation') === '1',
      bypassCache: searchParams.get('bypass') === '1'
    });
    const raw = Buffer.from(JSON.stringify({ ok: true, ...out }), 'utf8');
    const gz = zlib.gzipSync(raw, { level: 5 });
    return sendGzippableBuffer(req, res, 200, 'application/json; charset=utf-8', raw, gz, 'no-store');
  } catch (err) {
    const msg = JSON.stringify({ ok: false, error: err?.message || String(err), elapsedMs: Date.now() - t0 });
    return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from(msg, 'utf8'));
  }
}

async function handleHindiStream(req, res, searchParams) {
  const mediaType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(searchParams.get('id') || 0);
  const s = Math.max(1, Number(searchParams.get('s') || 1) || 1);
  const e = mediaType === 'tv' ? Math.max(1, Number(searchParams.get('e') || 1) || 1) : 1;
  const title = String(searchParams.get('title') || '').slice(0, 120);
  const origLang = String(searchParams.get('origLang') || '').slice(0, 10);
  if (!(tmdbId > 0) && !title) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Missing id or title"}'));
  }
  const t0 = Date.now();
  try {
    const bundle = await resolveFastProviderOnServer('vegaplay', mediaType, tmdbId, s, e, { title, origLang });
    const raw = Buffer.from(JSON.stringify({ ok: true, bundle, elapsedMs: Date.now() - t0 }), 'utf8');
    const gz = zlib.gzipSync(raw, { level: 5 });
    return sendGzippableBuffer(req, res, 200, 'application/json; charset=utf-8', raw, gz, 'no-store');
  } catch (err) {
    const msg = JSON.stringify({ ok: false, error: err?.message || String(err), elapsedMs: Date.now() - t0 });
    return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from(msg, 'utf8'));
  }
}

async function handleBackupStream(req, res, searchParams) {
  const provider = String(searchParams.get('provider') || 'vidrock').toLowerCase().trim();
  if (!['turso', 'vidrock', 'castle', 'desihindi', 'anikage', 'animesalt'].includes(provider)) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Unsupported backup provider"}'));
  }
  const mediaType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(searchParams.get('id') || 0);
  const s = Math.max(1, Number(searchParams.get('s') || 1) || 1);
  const e = mediaType === 'tv' ? Math.max(1, Number(searchParams.get('e') || 1) || 1) : 1;
  const title = String(searchParams.get('title') || '').slice(0, 120);
  const year = String(searchParams.get('year') || '').slice(0, 8);
  const origLang = String(searchParams.get('origLang') || '').slice(0, 10);
  const bypassCache = searchParams.get('bypass') === '1';
  if (!(tmdbId > 0) && !title) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Missing id or title"}'));
  }
  const t0 = Date.now();
  try {
    const bundle = await resolveFastProviderOnServer(provider, mediaType, tmdbId, s, e, { title, year, origLang, bypassCache });
    const raw = Buffer.from(JSON.stringify({ ok: true, bundle, elapsedMs: Date.now() - t0 }), 'utf8');
    const gz = zlib.gzipSync(raw, { level: 5 });
    return sendGzippableBuffer(req, res, 200, 'application/json; charset=utf-8', raw, gz, 'no-store');
  } catch (err) {
    const msg = JSON.stringify({ ok: false, error: err?.message || String(err), elapsedMs: Date.now() - t0 });
    return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from(msg, 'utf8'));
  }
}

async function handleTursoStream(req, res, searchParams) {
  if (!liveCatalog?.turso?.configured) {
    return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Turso not configured"}'));
  }
  const mediaType = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(searchParams.get('id') || 0);
  const s = Math.max(1, Number(searchParams.get('s') || 1) || 1);
  const e = mediaType === 'tv' ? Math.max(1, Number(searchParams.get('e') || 1) || 1) : 1;
  const bypassCache = searchParams.get('bypass') === '1';
  if (!(tmdbId > 0)) {
    return sendBuffer(req, res, 400, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"Missing id"}'));
  }
  try {
    const row = await liveCatalog.turso.getImportedStream(mediaType, tmdbId, s, e, { bypassCache });
    if (!row || !Array.isArray(row.streams) || !row.streams.length) {
      return sendBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from('{"ok":false,"error":"No imported stream in Turso"}'));
    }
    const payload = {
      ok: true,
      media_type: row.media_type,
      tmdb_id: row.tmdb_id,
      season: row.season,
      episode: row.episode,
      title: row.title || '',
      primary_provider: row.primary_provider || 'turso',
      primary_quality: row.primary_quality || '1080p HD',
      has_hindi: Boolean(row.has_hindi),
      has_english: Boolean(row.has_english),
      streams: row.streams,
      subtitles: row.subtitles || [],
      updated_at: row.updated_at || ''
    };
    return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(payload), 'utf8'));
  } catch (err) {
    return sendBuffer(req, res, 502, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: false, error: err?.message || String(err) }), 'utf8'));
  }
}

async function handleTursoSync(req, res, searchParams) {
  try {
    const mediaType = searchParams.get('type');
    const tmdbId = Number(searchParams.get('id') || 0);
    const s = Number(searchParams.get('s') || 0);
    const e = Number(searchParams.get('e') || 0);
    if (mediaType && tmdbId > 0) {
      const mType = mediaType === 'tv' ? 'tv' : 'movie';
      if (s > 0) {
        const key = `${mType}:${tmdbId}:${s}:${mType === 'tv' ? Math.max(1, e || 1) : 1}`;
        fastStreamCache.delete(key);
        liveCatalog?.turso?.clearImportedStreamCache(mType, tmdbId, s, e || 1);
      } else {
        for (const k of Array.from(fastStreamCache.keys())) {
          if (k.startsWith(`${mType}:${tmdbId}:`)) fastStreamCache.delete(k);
        }
        liveCatalog?.turso?.clearImportedStreamCache();
      }
    } else {
      fastStreamCache.clear();
      liveCatalog?.turso?.clearImportedStreamCache();
    }
    const synced = liveCatalog?.syncRecentTursoUpdates
      ? await liveCatalog.syncRecentTursoUpdates({ force: true })
      : 0;
    catalogHttpCache = { key: '', raw: null, gz: null };
    const stats = await liveCatalog.getStats();
    return sendBuffer(
      req,
      res,
      200,
      'application/json; charset=utf-8',
      Buffer.from(JSON.stringify({ ok: true, syncedCatalogItems: synced, totalVerified: stats.totalVerified }), 'utf8')
    );
  } catch (err) {
    return sendBuffer(
      req,
      res,
      500,
      'application/json; charset=utf-8',
      Buffer.from(JSON.stringify({ ok: false, error: err?.message || String(err) }), 'utf8')
    );
  }
}

const deadLinkScanner = createDeadLinkScanner({
  turso: liveCatalog?.turso,
  resolveVidRockStream,
  resolveCastleStream,
  resolveAniKageStream,
  resolveAnimeSaltStream,
  resolveHindiMultiAudioStream,
  resolveDesiHindiStream,
  onStreamUpdated: (mediaType, tmdbId, season, episode) => {
    const mType = mediaType === 'tv' ? 'tv' : 'movie';
    const idNum = Number(tmdbId || 0);
    const sNum = Math.max(1, Number(season) || 1);
    const eNum = mType === 'tv' ? Math.max(1, Number(episode) || 1) : 1;
    liveCatalog?.turso?.clearImportedStreamCache?.(mType, idNum, sNum, eNum);
    fastStreamCache.delete(`${mType}:${idNum}:${sNum}:${eNum}`);
  }
});

const liveTvAutoHeal = createLiveTvAutoHeal({
  basePath: path.join(ROOT, 'data', 'livetv_channels.json'),
  statePath: path.join(ROOT, 'data', 'livetv_healed_state.json'),
  ua: UA
});

async function handleLiveTvCatalog(req, res, searchParams) {
  const forceRefresh = searchParams.get('refresh') === '1';
  if (forceRefresh) {
    await liveTvAutoHeal.syncFamelackBangladesh();
    const st = liveTvAutoHeal.getStatus();
    const staleFull = !st.lastScanAt || (Date.now() - Date.parse(st.lastScanAt) > 20 * 60 * 1000);
    if (!st.running && staleFull) {
      liveTvAutoHeal.runFullAutoHeal({ reason: 'refresh_button' }).catch(() => {});
    }
  }
  const { rawBuf, gzBuf } = liveTvAutoHeal.getCatalogPayloadBuffers();
  return sendGzippableBuffer(
    req,
    res,
    200,
    'application/json; charset=utf-8',
    rawBuf,
    gzBuf,
    'public, max-age=120'
  );
}

async function handleLiveTvAutoHealStatus(req, res) {
  const body = JSON.stringify({ ok: true, ...liveTvAutoHeal.getStatus() }, null, 2);
  return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(body, 'utf8'));
}

async function handleLiveTvAutoHealRun(req, res, searchParams) {
  const wait = searchParams.get('wait') === '1';
  if (wait) {
    const result = await liveTvAutoHeal.runFullAutoHeal({ reason: 'manual_api' });
    return sendBuffer(
      req,
      res,
      200,
      'application/json; charset=utf-8',
      Buffer.from(JSON.stringify({ ...result, status: liveTvAutoHeal.getStatus() }, null, 2), 'utf8')
    );
  }
  const current = liveTvAutoHeal.getStatus();
  if (!current.running) {
    liveTvAutoHeal.runFullAutoHeal({ reason: 'manual_api' }).catch(() => {});
  }
  return sendBuffer(
    req,
    res,
    200,
    'application/json; charset=utf-8',
    Buffer.from(JSON.stringify({
      ok: true,
      started: !current.running,
      alreadyRunning: current.running,
      status: liveTvAutoHeal.getStatus()
    }, null, 2), 'utf8')
  );
}

async function handleDeadLinkScannerStatus(req, res) {
  const body = JSON.stringify({
    ok: true,
    ...deadLinkScanner.getStatus()
  }, null, 2);
  return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(body, 'utf8'));
}

async function handleDeadLinkScannerRun(req, res, searchParams) {
  const force = searchParams.get('force') === '1';
  const wait = searchParams.get('wait') === '1';
  const limitRaw = Number(searchParams.get('limit') || 0);
  const opts = { force, reason: 'manual_api' };
  if (limitRaw > 0) opts.limit = limitRaw;

  if (wait) {
    const result = await deadLinkScanner.runScan(opts);
    return sendBuffer(
      req,
      res,
      200,
      'application/json; charset=utf-8',
      Buffer.from(JSON.stringify({ ...result, status: deadLinkScanner.getStatus() }, null, 2), 'utf8')
    );
  }

  const current = deadLinkScanner.getStatus();
  if (!current.running) {
    deadLinkScanner.runScan(opts).catch(() => {});
  }
  return sendBuffer(
    req,
    res,
    200,
    'application/json; charset=utf-8',
    Buffer.from(JSON.stringify({
      ok: true,
      started: !current.running,
      alreadyRunning: current.running,
      status: deadLinkScanner.getStatus()
    }, null, 2), 'utf8')
  );
}

async function handleDbHealth(req, res) {
  const [tursoHealth, stats] = await Promise.all([
    liveCatalog?.turso?.getHealthSummary ? liveCatalog.turso.getHealthSummary() : { configured: false, connected: false },
    liveCatalog.getStats().catch(() => ({}))
  ]);
  const body = JSON.stringify({
    ok: Boolean(tursoHealth?.connected),
    database: 'turso',
    edgeProxy: {
      enabled: Boolean(CF_SEGMENT_PROXY_URL),
      url: CF_SEGMENT_PROXY_URL || null,
      protected: Boolean(CF_SEGMENT_PROXY_KEY)
    },
    turso: tursoHealth,
    deadLinkScanner: deadLinkScanner.getStatusSummary(),
    catalogStats: {
      totalVerified: stats.totalVerified || 0,
      moviesCount: stats.moviesCount || 0,
      seriesCount: stats.seriesCount || 0,
      hindiCount: stats.hindiCount || 0,
      dbConnected: Boolean(stats.dbConnected),
      dbEngine: stats.dbEngine || 'turso'
    }
  }, null, 2);
  return sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(body, 'utf8'));
}

async function handleSubFile(req, res, searchParams) {
  const targetUrl = searchParams.get('url') || '';
  const refUrl = searchParams.get('ref') || '';
  if (!targetUrl.trim() || !/^https?:\/\//i.test(targetUrl)) {
    return sendBuffer(req, res, 400, 'text/plain; charset=utf-8', Buffer.from('Invalid subtitle url'));
  }
  try {
    let originUrl = '';
    if (refUrl) {
      try { originUrl = new URL(refUrl).origin; } catch {}
    }
    const up = await fastHttpGet(targetUrl, { referer: refUrl, origin: originUrl, timeoutMs: 10000 });
    const vtt = srtToVttServer(up.bytes.toString('utf8'));
    sendBuffer(req, res, 200, 'text/vtt; charset=utf-8', Buffer.from(vtt, 'utf8'));
  } catch (err) {
    sendBuffer(req, res, 502, 'text/plain; charset=utf-8', Buffer.from(`Subtitle fetch error: ${err?.message || String(err)}`));
  }
}

let catalogHttpCache = { key: '', etag: '', raw: null, gz: null };

function sendCatalogJson(req, res, data) {
  const st = data?.stats || {};
  const cacheKey = `${st.totalVerified || 0}:${st.lastUploadedAt || ''}:${st.totalChecked || 0}:${st.scanning ? 1 : 0}:${st.providerHealthKey || ''}:${st.tempDownCount || 0}`;
  if (catalogHttpCache.key !== cacheKey || !catalogHttpCache.raw) {
    const raw = Buffer.from(JSON.stringify({ ok: true, ...data }), 'utf8');
    const gz = zlib.gzipSync(raw, { level: 6 });
    const etag = `W/"cat-${st.totalVerified || 0}-${Buffer.from(cacheKey).toString('base64url').slice(0, 18)}"`;
    catalogHttpCache = { key: cacheKey, etag, raw, gz };
  }
  const cacheControl = 'public, max-age=10, stale-while-revalidate=60';
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', catalogHttpCache.etag);
  res.setHeader('Vary', 'Accept-Encoding');
  if (String(req.headers['if-none-match'] || '').trim() === catalogHttpCache.etag) {
    res.statusCode = 304;
    res.end();
    return;
  }
  const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (acceptEnc.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    return sendBuffer(req, res, 200, 'application/json; charset=utf-8', catalogHttpCache.gz);
  }
  return sendBuffer(req, res, 200, 'application/json; charset=utf-8', catalogHttpCache.raw);
}

const server = http.createServer(async (req, res) => {
  try {
    setCommonHeaders(res);

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Content-Length', 0);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
    const rawPath = decodeURIComponent(parsedUrl.pathname);
    const rawRel = rawPath.replace(/^\/+|\/+$/g, '');

    if (rawRel === 'api/vixsrc-hls') {
      await handleVixsrcHls(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/db-health') {
      await handleDbHealth(req, res);
    } else if (rawRel === 'api/dead-link-scanner/status') {
      await handleDeadLinkScannerStatus(req, res);
    } else if (rawRel === 'api/dead-link-scanner/run') {
      await handleDeadLinkScannerRun(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/turso-stream') {
      await handleTursoStream(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/turso-sync') {
      await handleTursoSync(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/prewarm-stream') {
      handlePrewarmStream(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/fast-stream') {
      await handleFastStream(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/hindi-stream') {
      await handleHindiStream(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/backup-stream') {
      await handleBackupStream(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/promox-proxy') {
      await handlePromoxProxy(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/anime-stream') {
      await handleAnimeStream(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/verified-catalog') {
      const data = await liveCatalog.getCatalog();
      liveCatalog.maybeTriggerAutoUploadInBackground();
      sendCatalogJson(req, res, data);
    } else if (rawRel === 'api/verified-catalog/stats') {
      const stats = await liveCatalog.getStats();
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, stats }, null, 2), 'utf8'));
    } else if (rawRel === 'api/verified-catalog/hint') {
      const mType = parsedUrl.searchParams.get('type') === 'tv' ? 'tv' : 'movie';
      const id = Number(parsedUrl.searchParams.get('id') || 0);
      const hint = id > 0
        ? await liveCatalog.getItemHint(mType, id)
        : { found: false, providers: [], hasHindi: false, hasEnglish: false, origLang: '' };
      res.setHeader('Cache-Control', 'public, max-age=60');
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...hint }), 'utf8'));
    } else if (rawRel === 'api/verified-catalog/mark-alive') {
      const mType = parsedUrl.searchParams.get('type') === 'tv' ? 'tv' : 'movie';
      const id = Number(parsedUrl.searchParams.get('id') || 0);
      const provider = parsedUrl.searchParams.get('provider') || '';
      const out = (id > 0 && provider) ? await liveCatalog.markProviderAlive(mType, id, provider) : { updated: false };
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...out }), 'utf8'));
    } else if (rawRel === 'api/verified-catalog/recheck-down') {
      const offset = Number(parsedUrl.searchParams.get('offset') || 0) || 0;
      const limit = Number(parsedUrl.searchParams.get('limit') || 40) || 40;
      const out = await liveCatalog.recheckDownItems({ offset, limit });
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...out }, null, 2), 'utf8'));
    } else if (rawRel === 'api/verified-catalog/audit-vegaplay') {
      const out = await liveCatalog.auditAndCleanVegaPlayItems();
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...out }, null, 2), 'utf8'));
    } else if (rawRel === 'api/verified-catalog/scan') {
      const section = parsedUrl.searchParams.get('section') || 'all';
      const category = parsedUrl.searchParams.get('category') || 'all';
      const sub = parsedUrl.searchParams.get('sub') || 'all';
      const limit = Number(parsedUrl.searchParams.get('limit') || 18) || 18;
      const scanRes = await liveCatalog.scanForFilter({ section, category, sub, limit });
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...scanRes }), 'utf8'));
    } else if (rawRel === 'api/auto-upload-cron') {
      const force = parsedUrl.searchParams.get('force') === '1';
      const limit = Number(parsedUrl.searchParams.get('limit') || 12) || 12;
      const cronRes = await liveCatalog.runScheduledAutoUpload({ force, limit });
      sendBuffer(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ ok: true, ...cronRes }, null, 2), 'utf8'));
    } else if (rawRel === 'api/trailer') {
      await handleTrailerLookup(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'robots.txt') {
      handleRobotsTxt(req, res);
    } else if (rawRel === 'sitemap.xml') {
      handleSitemapXml(req, res);
    } else if (rawRel === 'api/subtitles') {
      await handleSubtitles(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/sub-file') {
      await handleSubFile(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/hls-proxy' || rawRel.startsWith('api/hls-proxy/')) {
      await handleHlsProxy(req, res, parsedUrl.searchParams, false, rawRel);
    } else if (rawRel === 'api/livetv-catalog') {
      await handleLiveTvCatalog(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/livetv-autoheal/status') {
      await handleLiveTvAutoHealStatus(req, res);
    } else if (rawRel === 'api/livetv-autoheal/run') {
      await handleLiveTvAutoHealRun(req, res, parsedUrl.searchParams);
    } else if (rawRel === 'api/livetv-proxy' || rawRel.startsWith('api/livetv-proxy/')) {
      await handleHlsProxy(req, res, parsedUrl.searchParams, true, rawRel);
    } else if (rawRel === 'api/media-proxy' || rawRel.startsWith('api/media-proxy/')) {
      await handleMediaProxy(req, res, parsedUrl.searchParams);
    } else {
      await handleStatic(req, res, rawRel, parsedUrl.searchParams);
    }
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(`Internal Server Error: ${err?.message || String(err)}`);
    }
  }
});

process.on('unhandledRejection', (err) => {
  console.warn('[NOVA Server] Unhandled rejection:', err?.message || err);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`NOVA PLAY v158 WORKING-SOURCE-FIRST AUTO-STREAM server running at http://0.0.0.0:${PORT}/`);
  deadLinkScanner.startScheduler();
  liveTvAutoHeal.startScheduler();
  // Built-in 5-min provider health & 30-min auto-upload watchdog while container is awake
  setInterval(() => {
    liveCatalog.refreshProviderHealth().catch(() => {});
    liveCatalog.maybeTriggerAutoUploadInBackground();
  }, 5 * 60 * 1000).unref();
});
