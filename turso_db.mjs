// Zero-dependency Turso (libSQL over HTTP /v2/pipeline) client for NOVA PLAY
// Works identically on Render (Node 22) and local environments without native C++ bindings.

function normalizeTursoPipelineUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let httpBase = trimmed;
  if (/^libsql:\/\//i.test(httpBase)) {
    httpBase = 'https://' + httpBase.slice('libsql://'.length);
  } else if (/^wss:\/\//i.test(httpBase)) {
    httpBase = 'https://' + httpBase.slice('wss://'.length);
  } else if (/^ws:\/\//i.test(httpBase)) {
    httpBase = 'http://' + httpBase.slice('ws://'.length);
  } else if (!/^https?:\/\//i.test(httpBase)) {
    httpBase = 'https://' + httpBase;
  }
  if (httpBase.endsWith('/v2/pipeline')) return httpBase;
  return `${httpBase}/v2/pipeline`;
}

function encodeTursoArg(val) {
  if (val === null || val === undefined) {
    return { type: 'null' };
  }
  if (typeof val === 'boolean') {
    return { type: 'integer', value: val ? '1' : '0' };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { type: 'null' };
    if (Number.isInteger(val)) {
      return { type: 'integer', value: String(val) };
    }
    return { type: 'float', value: val };
  }
  if (typeof val === 'bigint') {
    return { type: 'integer', value: val.toString() };
  }
  if (typeof val === 'object') {
    return { type: 'text', value: JSON.stringify(val) };
  }
  return { type: 'text', value: String(val) };
}

function decodeTursoCell(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer') {
    const n = Number(cell.value);
    return Number.isSafeInteger(n) ? n : cell.value;
  }
  if (cell.type === 'float') {
    return Number(cell.value);
  }
  return cell.value ?? null;
}

function decodeTursoResultRows(execResult) {
  const cols = Array.isArray(execResult?.cols) ? execResult.cols.map(c => c?.name || '') : [];
  const rawRows = Array.isArray(execResult?.rows) ? execResult.rows : [];
  return rawRows.map((row) => {
    const obj = {};
    for (let i = 0; i < cols.length; i++) {
      obj[cols[i]] = decodeTursoCell(row[i]);
    }
    return obj;
  });
}

export function createTursoClient({
  url = process.env.TURSO_DATABASE_URL || '',
  authToken = process.env.TURSO_AUTH_TOKEN || '',
  defaultTimeoutMs = 8500
} = {}) {
  const pipelineUrl = normalizeTursoPipelineUrl(url);
  const token = String(authToken || '').trim();
  const configured = Boolean(pipelineUrl && token);

  let hostName = '';
  if (pipelineUrl) {
    try {
      hostName = new URL(pipelineUrl).hostname;
    } catch {}
  }

  async function executeBatch(statements, timeoutMs = defaultTimeoutMs) {
    if (!configured) {
      throw new Error('Turso database is not configured (missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN)');
    }
    if (!Array.isArray(statements) || statements.length === 0) {
      return [];
    }

    const requests = statements.map((st) => {
      const sql = typeof st === 'string' ? st : st.sql;
      const args = Array.isArray(st?.args) ? st.args.map(encodeTursoArg) : [];
      return {
        type: 'execute',
        stmt: args.length > 0 ? { sql, args } : { sql }
      };
    });
    requests.push({ type: 'close' });

    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(pipelineUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ requests }),
          signal: ctrl.signal
        });
        if (!res.ok) {
          const errTxt = await res.text().catch(() => '');
          throw new Error(`Turso HTTP ${res.status}: ${errTxt.slice(0, 220)}`);
        }
        const payload = await res.json();
        const results = Array.isArray(payload?.results) ? payload.results : [];
        const out = [];
        for (let i = 0; i < statements.length; i++) {
          const r = results[i];
          if (r?.type === 'error') {
            throw new Error(`Turso SQL error: ${r?.error?.message || JSON.stringify(r.error)}`);
          }
          const execRes = r?.response?.result || {};
          out.push({
            rows: decodeTursoResultRows(execRes),
            affectedRowCount: Number(execRes.affected_row_count || 0),
            lastInsertRowid: execRes.last_insert_rowid ?? null
          });
        }
        return out;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 250));
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error('Turso pipeline request failed');
  }

  async function query(sql, args = [], timeoutMs = defaultTimeoutMs) {
    const [res] = await executeBatch([{ sql, args }], timeoutMs);
    return res || { rows: [], affectedRowCount: 0, lastInsertRowid: null };
  }

  let schemaPromise = null;
  function initSchema() {
    if (!configured) return Promise.resolve(false);
    if (schemaPromise) return schemaPromise;
    schemaPromise = (async () => {
      await executeBatch([
        {
          sql: `CREATE TABLE IF NOT EXISTS nova_catalog_items (
            item_key TEXT PRIMARY KEY,
            tmdb_id INTEGER NOT NULL,
            media_type TEXT NOT NULL,
            title TEXT,
            year TEXT,
            original_language TEXT,
            has_hindi INTEGER NOT NULL DEFAULT 0,
            has_english INTEGER NOT NULL DEFAULT 0,
            is_featured INTEGER NOT NULL DEFAULT 0,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`
        },
        {
          sql: `CREATE INDEX IF NOT EXISTS idx_nova_catalog_updated ON nova_catalog_items(updated_at)`
        },
        {
          sql: `CREATE INDEX IF NOT EXISTS idx_nova_catalog_type_id ON nova_catalog_items(media_type, tmdb_id)`
        },
        {
          sql: `CREATE TABLE IF NOT EXISTS nova_catalog_meta (
            meta_key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`
        },
        {
          sql: `CREATE TABLE IF NOT EXISTS nova_imported_streams (
            stream_key TEXT PRIMARY KEY,
            media_type TEXT NOT NULL,
            tmdb_id INTEGER NOT NULL,
            imdb_id TEXT,
            season INTEGER NOT NULL DEFAULT 1,
            episode INTEGER NOT NULL DEFAULT 1,
            title TEXT,
            year TEXT,
            orig_lang TEXT,
            primary_url TEXT,
            primary_format TEXT,
            primary_provider TEXT,
            primary_quality TEXT,
            has_hindi INTEGER NOT NULL DEFAULT 0,
            has_english INTEGER NOT NULL DEFAULT 0,
            headers_json TEXT,
            streams_json TEXT NOT NULL,
            subtitles_json TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            last_checked_at TEXT,
            updated_at TEXT NOT NULL
          )`
        },
        {
          sql: `CREATE INDEX IF NOT EXISTS idx_nova_streams_lookup ON nova_imported_streams(media_type, tmdb_id, season, episode)`
        },
        {
          sql: `CREATE INDEX IF NOT EXISTS idx_nova_streams_updated ON nova_imported_streams(updated_at)`
        }
      ], 12000);
      return true;
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
    return schemaPromise;
  }

  async function upsertCatalogItems(items = []) {
    if (!configured || !Array.isArray(items) || items.length === 0) return 0;
    await initSchema();
    const nowIso = new Date().toISOString();
    let totalWritten = 0;
    const CHUNK = 45;
    for (let i = 0; i < items.length; i += CHUNK) {
      const slice = items.slice(i, i + CHUNK).filter(it => it && it.id && it.media_type);
      if (!slice.length) continue;
      const stmts = slice.map((item) => {
        const mType = item.media_type === 'tv' ? 'tv' : 'movie';
        const tmdbId = Number(item.id);
        const itemKey = `${mType}:${tmdbId}`;
        const yr = String(item.release_date || item.first_air_date || '').slice(0, 4);
        const updatedAt = String(item.updated_at || item.verified_at || nowIso);
        return {
          sql: `INSERT INTO nova_catalog_items (
            item_key, tmdb_id, media_type, title, year, original_language,
            has_hindi, has_english, is_featured, payload_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(item_key) DO UPDATE SET
            title = excluded.title,
            year = excluded.year,
            original_language = excluded.original_language,
            has_hindi = excluded.has_hindi,
            has_english = excluded.has_english,
            is_featured = excluded.is_featured,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at`,
          args: [
            itemKey,
            tmdbId,
            mType,
            String(item.title || item.name || ''),
            yr,
            String(item.original_language || 'en'),
            item.has_hindi ? 1 : 0,
            item.has_english ? 1 : 0,
            item.is_featured ? 1 : 0,
            JSON.stringify(item),
            updatedAt
          ]
        };
      });
      await executeBatch(stmts, 12000);
      totalWritten += stmts.length;
    }
    return totalWritten;
  }

  async function deleteCatalogKeys(keys = []) {
    if (!configured || !Array.isArray(keys) || keys.length === 0) return 0;
    await initSchema();
    const CHUNK = 50;
    let deleted = 0;
    for (let i = 0; i < keys.length; i += CHUNK) {
      const slice = keys.slice(i, i + CHUNK).filter(Boolean);
      if (!slice.length) continue;
      const stmts = slice.map(k => ({
        sql: `DELETE FROM nova_catalog_items WHERE item_key = ?`,
        args: [String(k)]
      }));
      await executeBatch(stmts, 10000);
      deleted += stmts.length;
    }
    return deleted;
  }

  async function saveMeta(metaKey, valueObj) {
    if (!configured) return false;
    await initSchema();
    const nowIso = new Date().toISOString();
    await query(
      `INSERT INTO nova_catalog_meta (meta_key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(meta_key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
      [String(metaKey), JSON.stringify(valueObj ?? {}), nowIso]
    );
    return true;
  }

  async function getMeta(metaKey) {
    if (!configured) return null;
    await initSchema();
    const res = await query(`SELECT value_json FROM nova_catalog_meta WHERE meta_key = ? LIMIT 1`, [String(metaKey)]);
    const raw = res.rows[0]?.value_json;
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // Short 20s in-memory cache for imported streams so rapid segment/prewarm calls don't hit HTTP twice
  const importedStreamCache = new Map();
  const IMPORTED_STREAM_TTL_MS = 20 * 1000;

  function clearImportedStreamCache(mediaType, tmdbId, s, e) {
    if (!mediaType || !tmdbId) {
      importedStreamCache.clear();
      return;
    }
    const mType = mediaType === 'tv' ? 'tv' : 'movie';
    const sNum = Math.max(1, Number(s) || 1);
    const eNum = mType === 'tv' ? Math.max(1, Number(e) || 1) : 1;
    importedStreamCache.delete(`${mType}:${Number(tmdbId)}:${sNum}:${eNum}`);
  }

  async function getImportedStream(mediaType, tmdbId, season = 1, episode = 1, { bypassCache = false } = {}) {
    if (!configured) return null;
    const mType = mediaType === 'tv' ? 'tv' : 'movie';
    const idNum = Number(tmdbId || 0);
    if (!(idNum > 0)) return null;
    const sNum = Math.max(1, Number(season) || 1);
    const eNum = mType === 'tv' ? Math.max(1, Number(episode) || 1) : 1;
    const streamKey = `${mType}:${idNum}:${sNum}:${eNum}`;

    if (!bypassCache) {
      const hit = importedStreamCache.get(streamKey);
      if (hit && (Date.now() - hit.ts < IMPORTED_STREAM_TTL_MS)) {
        return hit.row;
      }
    }

    await initSchema();
    const res = await query(
      `SELECT stream_key, media_type, tmdb_id, imdb_id, season, episode, title, year, orig_lang,
              primary_url, primary_format, primary_provider, primary_quality,
              has_hindi, has_english, headers_json, streams_json, subtitles_json,
              status, last_checked_at, updated_at
       FROM nova_imported_streams
       WHERE stream_key = ? AND status != 'dead'
       LIMIT 1`,
      [streamKey],
      4500
    );
    const rawRow = res.rows[0] || null;
    let parsedRow = null;
    if (rawRow) {
      let streams = [];
      let subtitles = [];
      let headers = {};
      try { streams = JSON.parse(rawRow.streams_json || '[]'); } catch {}
      try { subtitles = JSON.parse(rawRow.subtitles_json || '[]'); } catch {}
      try { headers = JSON.parse(rawRow.headers_json || '{}'); } catch {}
      parsedRow = {
        ...rawRow,
        has_hindi: Boolean(rawRow.has_hindi),
        has_english: Boolean(rawRow.has_english),
        headers: headers && typeof headers === 'object' ? headers : {},
        streams: Array.isArray(streams) ? streams : [],
        subtitles: Array.isArray(subtitles) ? subtitles : []
      };
    }

    if (importedStreamCache.size > 800) importedStreamCache.clear();
    importedStreamCache.set(streamKey, { ts: Date.now(), row: parsedRow });
    return parsedRow;
  }

  async function getHealthSummary() {
    if (!configured) {
      return {
        configured: false,
        connected: false,
        host: '',
        catalogCount: 0,
        importedStreamsCount: 0
      };
    }
    try {
      await initSchema();
      const [catRes, stRes, verRes] = await Promise.all([
        query(`SELECT COUNT(*) AS cnt FROM nova_catalog_items`),
        query(`SELECT COUNT(*) AS cnt FROM nova_imported_streams`),
        query(`SELECT sqlite_version() AS ver`)
      ]);
      return {
        configured: true,
        connected: true,
        host: hostName,
        sqliteVersion: verRes.rows[0]?.ver || '',
        catalogCount: Number(catRes.rows[0]?.cnt || 0),
        importedStreamsCount: Number(stRes.rows[0]?.cnt || 0)
      };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        host: hostName,
        error: err?.message || String(err),
        catalogCount: 0,
        importedStreamsCount: 0
      };
    }
  }

  return {
    configured,
    hostName,
    pipelineUrl,
    executeBatch,
    query,
    initSchema,
    upsertCatalogItems,
    deleteCatalogKeys,
    saveMeta,
    getMeta,
    getImportedStream,
    clearImportedStreamCache,
    getHealthSummary
  };
}
