// NOVA PLAY High-Speed Edge HLS Segment Proxy (Cloudflare Workers Free Tier)
// - Zero-copy streaming for normal segments (<0.3ms CPU, 50-100+ MB/s from Dhaka/Global Edge!)
// - Ultra-fast Uint8Array MPEG-TS single-audio-PID filtering for Castle/VidRock Hindi & English (&apid=257/258)
// - Automatic magic-byte Content-Type correction for iPhone/iPad Safari AVPlayer (.jpg/.png/.css -> video/mp2t)
// - Protected by env.PROXY_KEY (&k=...) so third parties cannot abuse your 100k/day free quota

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RESTRICTED_HDRS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'x-forwarded-for',
  'x-forwarded-proto', 'x-real-ip', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'
]);

const TS_AUDIO_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);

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

function inspectTsPmt(bytes) {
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
  if (pmtPid <= 0) return { pmtPid: -1, audioPids: [] };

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
    while (p + 5 <= end) {
      const stype = bytes[p];
      const epid = ((bytes[p + 1] & 0x1f) << 8) | bytes[p + 2];
      const esInfoLen = ((bytes[p + 3] & 0x0f) << 8) | bytes[p + 4];
      if (p + 5 + esInfoLen > end) break;
      if (TS_AUDIO_TYPES.has(stype)) audioPids.push(epid);
      p += 5 + esInfoLen;
    }
    return { pmtPid, audioPids };
  }
  return { pmtPid, audioPids: [] };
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
  const { pmtPid, audioPids } = inspectTsPmt(ts);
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
        const info = startOff >= 0 ? inspectTsPmt(aligned) : { pmtPid: -1, audioPids: [] };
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
      return new Response(JSON.stringify({ ok: true, service: 'nova-hls-edge', edge: colo }), {
        status: 200,
        headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      });
    }

    if (env?.PROXY_KEY) {
      const k = reqUrl.searchParams.get('k') || '';
      if (k !== env.PROXY_KEY) {
        return new Response('Forbidden', { status: 403, headers: corsHeaders() });
      }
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

    let refUrl = String(reqUrl.searchParams.get('ref') || '').trim();
    const headersJson = String(reqUrl.searchParams.get('headers') || '').trim();
    const audioPid = parseInt(reqUrl.searchParams.get('apid') || '0', 10) || 0;

    const upHdrs = new Headers();
    upHdrs.set('User-Agent', DEFAULT_UA);
    if (headersJson) {
      try {
        const parsed = JSON.parse(headersJson);
        if (parsed && typeof parsed === 'object') {
          for (const [hk, hv] of Object.entries(parsed)) {
            const kLow = String(hk || '').trim().toLowerCase();
            const vStr = String(hv || '').trim();
            if (!kLow || !vStr || RESTRICTED_HDRS.has(kLow)) continue;
            if (kLow === 'referer' && !refUrl) refUrl = vStr;
            upHdrs.set(hk.trim(), vStr);
          }
        }
      } catch {}
    }
    if (refUrl) {
      upHdrs.set('Referer', refUrl);
      if (!upHdrs.has('Origin')) {
        try { upHdrs.set('Origin', new URL(refUrl).origin); } catch {}
      }
    }

    const rangeHdr = request.headers.get('Range') || '';
    if (rangeHdr && !(audioPid > 0)) {
      upHdrs.set('Range', rangeHdr);
    }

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
