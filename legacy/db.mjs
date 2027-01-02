// SQLite persistence, FTS5 Chinese-aware search, concept canonicalization,
// and automatic migration from legacy meta.json files using Node built-in node:sqlite.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SEED_CONCEPT_GROUPS,
  charBigrams,
  cleanExtractedText,
  extractChapterIntent,
  extractChapterNumbers,
  extractConceptCandidates,
  extractQueryTerms,
  isValidConceptLabel,
  normalizeConceptKey,
  overlapScore,
  tokenizeForFts
} from './text.mjs';

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS materials (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ext TEXT NOT NULL,
  kind TEXT NOT NULL,
  course TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER,
  duration REAL,
  video_stream INTEGER,
  outline_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  heading_path TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  locator_type TEXT NOT NULL,
  page INTEGER,
  start_sec REAL,
  end_sec REAL,
  section_anchor TEXT,
  has_image INTEGER NOT NULL DEFAULT 0,
  token_estimate INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_chunks_material_idx ON chunks(material_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_materials_course ON materials(course);
CREATE INDEX IF NOT EXISTS idx_materials_sha256 ON materials(sha256);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  chunk_id UNINDEXED,
  material_id UNINDEXED,
  heading_tokens,
  body_tokens,
  concept_tokens
);

CREATE TABLE IF NOT EXISTS concepts (
  id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL UNIQUE,
  normalized_name TEXT NOT NULL UNIQUE,
  confidence TEXT NOT NULL DEFAULT 'EXTRACTED',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS concept_aliases (
  alias_norm TEXT PRIMARY KEY,
  alias_raw TEXT NOT NULL,
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_concept_aliases_concept ON concept_aliases(concept_id);

CREATE TABLE IF NOT EXISTS chunk_concepts (
  chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  confidence TEXT NOT NULL DEFAULT 'EXTRACTED',
  weight REAL NOT NULL DEFAULT 1.0,
  PRIMARY KEY (chunk_id, concept_id)
);

CREATE INDEX IF NOT EXISTS idx_chunk_concepts_concept ON chunk_concepts(concept_id);
`;

export function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function ftsQuote(term) {
  return '"' + term.replaceAll('"', '""') + '"';
}

function hydrateMaterialRow(row) {
  if (!row) return null;
  const meta = JSON.parse(row.meta_json || '{}');
  return {
    id: row.id,
    name: row.name,
    ext: row.ext,
    kind: row.kind,
    series: row.course || '',
    course: row.course || '',
    sha256: row.sha256 || '',
    sizeBytes: row.size_bytes || 0,
    pages: meta.pages,
    pageCount: row.page_count ?? meta.pages?.length ?? null,
    duration: row.duration,
    stream: row.video_stream,
    cues: meta.cues ?? [],
    transcript: meta.transcript ?? [],
    transcriptMeta: meta.transcriptMeta ?? null,
    sections: meta.sections,
    sample: Boolean(meta.sample),
    outline: JSON.parse(row.outline_json || '[]'),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatLocator(row) {
  if (row.locator_type === 'pdf_page') {
    return { type: 'pdf_page', page: row.page, label: `第 ${row.page} 页` };
  }
  if (row.locator_type === 'video_segment') {
    return {
      type: 'video_segment',
      start: row.start_sec,
      end: row.end_sec,
      label: `${Math.round(row.start_sec)}–${Math.round(row.end_sec)} 秒`
    };
  }
  return {
    type: 'markdown_section',
    section: row.section_anchor || `s${row.chunk_index + 1}`,
    label: row.heading_path || row.section_anchor || `片段 ${row.chunk_index + 1}`
  };
}

export class KnowFlowStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA_SQL);
    this.#prepareStatements();
    this.#seedAliases();
  }

  #prepareStatements() {
    const db = this.db;
    this.stmt = {
      upsertMaterial: db.prepare(`
        INSERT INTO materials (id, name, ext, kind, course, sha256, size_bytes, page_count, duration, video_stream, outline_json, meta_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name, ext=excluded.ext, kind=excluded.kind, course=excluded.course,
          sha256=excluded.sha256, size_bytes=excluded.size_bytes, page_count=excluded.page_count,
          duration=excluded.duration, video_stream=excluded.video_stream,
          outline_json=excluded.outline_json, meta_json=excluded.meta_json,
          updated_at=excluded.updated_at
      `),
      getMaterial: db.prepare('SELECT * FROM materials WHERE id = ?'),
      listMaterials: db.prepare('SELECT * FROM materials ORDER BY created_at ASC, name ASC'),
      listMaterialsByCourse: db.prepare('SELECT * FROM materials WHERE course = ? ORDER BY created_at ASC, name ASC'),
      updateCourse: db.prepare('UPDATE materials SET course = ?, updated_at = ? WHERE id = ?'),
      findBySha256: db.prepare('SELECT * FROM materials WHERE sha256 = ? AND sha256 != \'\' LIMIT 1'),
      deleteMaterial: db.prepare('DELETE FROM materials WHERE id = ?'),
      deleteChunksByMaterial: db.prepare('DELETE FROM chunks WHERE material_id = ?'),
      deleteFtsByMaterial: db.prepare('DELETE FROM chunks_fts WHERE material_id = ?'),
      insertChunk: db.prepare(`
        INSERT INTO chunks (id, material_id, chunk_index, heading_path, text, locator_type, page, start_sec, end_sec, section_anchor, has_image, token_estimate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      insertFts: db.prepare(`
        INSERT INTO chunks_fts (chunk_id, material_id, heading_tokens, body_tokens, concept_tokens)
        VALUES (?, ?, ?, ?, ?)
      `),
      listChunksByMaterial: db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course
        FROM chunks c JOIN materials m ON m.id = c.material_id
        WHERE c.material_id = ? ORDER BY c.chunk_index ASC
      `),
      getChunk: db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course
        FROM chunks c JOIN materials m ON m.id = c.material_id
        WHERE c.id = ?
      `),
      getNeighborChunks: db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course
        FROM chunks c JOIN materials m ON m.id = c.material_id
        WHERE c.material_id = ? AND c.chunk_index BETWEEN ? AND ?
        ORDER BY c.chunk_index ASC
      `),
      countChunksByMaterial: db.prepare('SELECT COUNT(*) AS count FROM chunks WHERE material_id = ?'),
      findConceptByNorm: db.prepare('SELECT * FROM concepts WHERE normalized_name = ?'),
      findConceptByAlias: db.prepare(`
        SELECT c.* FROM concept_aliases a JOIN concepts c ON c.id = a.concept_id WHERE a.alias_norm = ?
      `),
      insertConcept: db.prepare(`
        INSERT INTO concepts (id, canonical_name, normalized_name, confidence, created_at)
        VALUES (?, ?, ?, ?, ?)
      `),
      upsertAlias: db.prepare(`
        INSERT INTO concept_aliases (alias_norm, alias_raw, concept_id)
        VALUES (?, ?, ?)
        ON CONFLICT(alias_norm) DO UPDATE SET alias_raw=excluded.alias_raw, concept_id=excluded.concept_id
      `),
      upsertChunkConcept: db.prepare(`
        INSERT INTO chunk_concepts (chunk_id, concept_id, confidence, weight)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(chunk_id, concept_id) DO UPDATE SET weight=MAX(chunk_concepts.weight, excluded.weight)
      `),
      getAliasesForConcept: db.prepare('SELECT alias_raw FROM concept_aliases WHERE concept_id = ? ORDER BY alias_raw ASC'),
      getConceptsForChunk: db.prepare(`
        SELECT c.id, c.canonical_name, cc.confidence, cc.weight
        FROM chunk_concepts cc JOIN concepts c ON c.id = cc.concept_id
        WHERE cc.chunk_id = ?
        ORDER BY cc.weight DESC, c.canonical_name ASC
      `),
      getChunksByConcept: db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course, cc.weight AS concept_weight
        FROM chunk_concepts cc
        JOIN chunks c ON c.id = cc.chunk_id
        JOIN materials m ON m.id = c.material_id
        WHERE cc.concept_id = ?
      `)
    };
  }

  #seedAliases() {
    const now = Date.now();
    this.transaction(() => {
      for (const group of SEED_CONCEPT_GROUPS) {
        const canonical = group[0];
        const concept = this.#ensureConcept(canonical, 'EXTRACTED', now);
        for (const alias of group.slice(1)) {
          const norm = normalizeConceptKey(alias);
          if (norm) this.stmt.upsertAlias.run(norm, alias, concept.id);
        }
      }
    });
  }

  transaction(fn) {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  close() {
    this.db.close();
  }

  #ensureConcept(name, confidence = 'EXTRACTED', now = Date.now()) {
    const norm = normalizeConceptKey(name);
    if (!norm) return null;
    const byAlias = this.stmt.findConceptByAlias.get(norm);
    if (byAlias) return byAlias;
    const byNorm = this.stmt.findConceptByNorm.get(norm);
    if (byNorm) return byNorm;
    const id = 'c_' + randomUUID().slice(0, 12);
    this.stmt.insertConcept.run(id, name.trim(), norm, confidence, now);
    this.stmt.upsertAlias.run(norm, name.trim(), id);
    return { id, canonical_name: name.trim(), normalized_name: norm, confidence, created_at: now };
  }

  registerAlias({ canonicalName, alias, confidence = 'EXTRACTED' }) {
    if (!isValidConceptLabel(canonicalName)) throw new Error('规范概念名无效。');
    if (alias && !isValidConceptLabel(alias)) throw new Error('别名无效。');

    return this.transaction(() => {
      const now = Date.now();
      const target = this.#ensureConcept(canonicalName, confidence, now);
      if (alias) {
        const aliasNorm = normalizeConceptKey(alias);
        const existing = this.stmt.findConceptByAlias.get(aliasNorm) || this.stmt.findConceptByNorm.get(aliasNorm);
        if (existing && existing.id !== target.id) {
          // Merge duplicate concept into target canonical concept.
          const oldId = existing.id;
          this.db.prepare(`
            INSERT OR IGNORE INTO chunk_concepts (chunk_id, concept_id, confidence, weight)
            SELECT chunk_id, ?, confidence, weight FROM chunk_concepts WHERE concept_id = ?
          `).run(target.id, oldId);
          this.db.prepare('DELETE FROM chunk_concepts WHERE concept_id = ?').run(oldId);
          this.db.prepare('UPDATE concept_aliases SET concept_id = ? WHERE concept_id = ?').run(target.id, oldId);
          this.db.prepare('DELETE FROM concepts WHERE id = ?').run(oldId);
        }
        this.stmt.upsertAlias.run(aliasNorm, alias.trim(), target.id);
      }
      // Refresh FTS concept_tokens for chunks linked to this concept.
      const affected = this.db.prepare('SELECT chunk_id FROM chunk_concepts WHERE concept_id = ?').all(target.id);
      for (const { chunk_id } of affected) {
        this.#refreshChunkFts(chunk_id);
      }
      return this.getConceptDetail(target.id);
    });
  }

  #refreshChunkFts(chunkId) {
    const chunk = this.stmt.getChunk.get(chunkId);
    if (!chunk) return;
    const conceptRows = this.stmt.getConceptsForChunk.all(chunkId);
    const conceptTerms = [];
    for (const c of conceptRows) {
      conceptTerms.push(c.canonical_name);
      for (const a of this.stmt.getAliasesForConcept.all(c.id)) {
        conceptTerms.push(a.alias_raw);
      }
    }
    this.db.prepare('DELETE FROM chunks_fts WHERE chunk_id = ?').run(chunkId);
    this.stmt.insertFts.run(
      chunk.id,
      chunk.material_id,
      tokenizeForFts(`${chunk.material_name} ${chunk.heading_path}`),
      tokenizeForFts(chunk.text),
      tokenizeForFts(conceptTerms.join(' '))
    );
  }

  saveMaterial(item, chunks = []) {
    const now = Date.now();
    const existing = this.stmt.getMaterial.get(item.id);
    const createdAt = existing?.created_at ?? item.createdAt ?? now;
    const meta = {
      ...(item.pages ? { pages: item.pages } : {}),
      ...(item.cues ? { cues: item.cues } : {}),
      ...(item.transcript?.length ? { transcript: item.transcript } : {}),
      ...(item.transcriptMeta ? { transcriptMeta: item.transcriptMeta } : {}),
      ...(item.sections ? { sections: item.sections } : {}),
      ...(item.sample ? { sample: true } : {})
    };

    return this.transaction(() => {
      const seriesValue = item.series ?? item.course ?? existing?.course ?? '';
      this.stmt.upsertMaterial.run(
        item.id,
        item.name,
        item.ext,
        item.kind,
        seriesValue,
        item.sha256 ?? existing?.sha256 ?? '',
        item.sizeBytes ?? existing?.size_bytes ?? 0,
        item.pages?.length ?? item.pageCount ?? null,
        item.duration ?? null,
        item.stream ?? null,
        JSON.stringify(item.outline ?? []),
        JSON.stringify(meta),
        createdAt,
        now
      );

      this.stmt.deleteChunksByMaterial.run(item.id);
      this.stmt.deleteFtsByMaterial.run(item.id);

      for (const [idx, ch] of chunks.entries()) {
        const cleanText = cleanExtractedText(ch.text ?? '');
        const headingPath = (ch.headingPath ?? '').trim();
        const chunkId = ch.id ?? `${item.id}:c${idx + 1}`;
        const tokenEstimate = Math.ceil((cleanText.length + headingPath.length) / 2);

        this.stmt.insertChunk.run(
          chunkId,
          item.id,
          idx,
          headingPath,
          cleanText,
          ch.locatorType,
          ch.page ?? null,
          ch.startSec ?? null,
          ch.endSec ?? null,
          ch.sectionAnchor ?? null,
          ch.hasImage ? 1 : 0,
          tokenEstimate
        );

        const candidates = extractConceptCandidates(cleanText, headingPath);
        const conceptTokens = [];
        for (const cand of candidates) {
          const concept = this.#ensureConcept(cand.name, cand.confidence, now);
          if (!concept) continue;
          conceptTokens.push(concept.canonical_name);
          for (const alias of cand.aliases) {
            const aliasNorm = normalizeConceptKey(alias);
            if (!aliasNorm) continue;
            // Only bind new alias if it doesn't already point to another canonical concept.
            const taken = this.stmt.findConceptByAlias.get(aliasNorm);
            if (!taken) this.stmt.upsertAlias.run(aliasNorm, alias, concept.id);
            conceptTokens.push(alias);
          }
          for (const a of this.stmt.getAliasesForConcept.all(concept.id)) {
            conceptTokens.push(a.alias_raw);
          }
          this.stmt.upsertChunkConcept.run(chunkId, concept.id, cand.confidence, cand.weight);
        }

        this.stmt.insertFts.run(
          chunkId,
          item.id,
          tokenizeForFts(`${item.name} ${headingPath}`),
          tokenizeForFts(cleanText),
          tokenizeForFts(conceptTokens.join(' '))
        );
      }

      return this.getMaterial(item.id);
    });
  }

  getMaterial(id) {
    return hydrateMaterialRow(this.stmt.getMaterial.get(id));
  }

  findBySha256(sha256) {
    return hydrateMaterialRow(this.stmt.findBySha256.get(sha256));
  }

  listMaterials({ series = '', course = '' } = {}) {
    const scope = series || course;
    const rows = scope
      ? this.stmt.listMaterialsByCourse.all(scope)
      : this.stmt.listMaterials.all();
    return rows.map(row => {
      const m = hydrateMaterialRow(row);
      m.chunkCount = this.stmt.countChunksByMaterial.get(m.id).count;
      return m;
    });
  }

  updateMaterialSeries(id, series) {
    this.stmt.updateCourse.run((series ?? '').trim(), Date.now(), id);
    return this.getMaterial(id);
  }
  updateMaterialCourse(id, course) {
    return this.updateMaterialSeries(id, course);
  }

  deleteMaterial(id) {
    return this.transaction(() => {
      this.stmt.deleteFtsByMaterial.run(id);
      this.stmt.deleteMaterial.run(id);
    });
  }

  getMaterialChunks(materialId) {
    return this.stmt.listChunksByMaterial.all(materialId).map(row => ({
      id: row.id,
      materialId: row.material_id,
      materialName: row.material_name,
      kind: row.material_kind,
      series: row.material_course,
      course: row.material_course,
      chunkIndex: row.chunk_index,
      headingPath: row.heading_path,
      text: row.text,
      locator: formatLocator(row),
      page: row.page,
      start: row.start_sec,
      end: row.end_sec,
      section: row.section_anchor,
      hasImage: Boolean(row.has_image),
      concepts: this.stmt.getConceptsForChunk.all(row.id).map(c => c.canonical_name)
    }));
  }

  getNeighborChunks(materialId, chunkIndex, radius = 1) {
    return this.stmt.getNeighborChunks.all(materialId, Math.max(0, chunkIndex - radius), chunkIndex + radius);
  }

  getConceptDetail(conceptId) {
    const row = this.db.prepare('SELECT * FROM concepts WHERE id = ?').get(conceptId);
    if (!row) return null;
    const aliases = this.stmt.getAliasesForConcept.all(conceptId).map(r => r.alias_raw);
    const sources = this.db.prepare(`
      SELECT DISTINCT m.id, m.name, m.kind, m.course
      FROM chunk_concepts cc
      JOIN chunks c ON c.id = cc.chunk_id
      JOIN materials m ON m.id = c.material_id
      WHERE cc.concept_id = ?
      ORDER BY m.name ASC
    `).all(conceptId);
    const chunkCount = this.db.prepare('SELECT COUNT(*) AS n FROM chunk_concepts WHERE concept_id = ?').get(conceptId).n;
    return {
      id: row.id,
      canonicalName: row.canonical_name,
      aliases,
      confidence: row.confidence,
      chunkCount,
      materials: sources
    };
  }

  listConcepts({ series = '', course = '', materialId = '', limit = 50 } = {}) {
    const conds = [];
    const params = [];
    const scope = series || course;
    if (scope) { conds.push('m.course = ?'); params.push(scope); }
    if (materialId) { conds.push('m.id = ?'); params.push(materialId); }
    const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
    const rows = this.db.prepare(`
      SELECT c.id, c.canonical_name, c.confidence,
             COUNT(DISTINCT cc.chunk_id) AS chunk_count,
             COUNT(DISTINCT m.id) AS material_count,
             SUM(cc.weight) AS total_weight
      FROM concepts c
      JOIN chunk_concepts cc ON cc.concept_id = c.id
      JOIN chunks ch ON ch.id = cc.chunk_id
      JOIN materials m ON m.id = ch.material_id
      ${where}
      GROUP BY c.id
      ORDER BY material_count DESC, chunk_count DESC, total_weight DESC
      LIMIT ?
    `).all(...params, Math.max(1, Math.min(200, Number(limit) || 50)));

    return rows.map(r => ({
      id: r.id,
      canonicalName: r.canonical_name,
      confidence: r.confidence,
      chunkCount: r.chunk_count,
      materialCount: r.material_count,
      aliases: this.stmt.getAliasesForConcept.all(r.id).map(a => a.alias_raw)
    }));
  }

  searchChunks({ query, materialIds = null, series = '', course = '', limit = 12 } = {}) {
    const cleanQuery = (query ?? '').trim();
    if (!cleanQuery) return { results: [], matchedConcepts: [], disambiguation: null };
    const scopeCourse = series || course;
    const cap = Math.max(1, Math.min(50, Number(limit) || 12));
    const allowedIds = Array.isArray(materialIds) && materialIds.length ? new Set(materialIds) : null;

    const terms = extractQueryTerms(cleanQuery);
    const chapterIntent = extractChapterIntent(cleanQuery);

    // 1. Resolve concepts mentioned in query (alias expansion).
    const matchedConcepts = new Map();
    const probeTerms = new Set([cleanQuery, ...terms]);
    // Also probe 2-term combinations for multi-word English aliases like "dynamic programming".
    for (let i = 0; i < terms.length - 1; i++) {
      probeTerms.add(`${terms[i]} ${terms[i + 1]}`);
    }
    for (const probe of probeTerms) {
      const norm = normalizeConceptKey(probe);
      if (!norm || norm.length < 2) continue;
      const concept = this.stmt.findConceptByAlias.get(norm) || this.stmt.findConceptByNorm.get(norm);
      if (concept && !matchedConcepts.has(concept.id)) {
        matchedConcepts.set(concept.id, concept);
      }
    }

    const candidates = new Map(); // chunk_id -> { row, score, reasons: Set }
    const addCandidate = (row, score, reason) => {
      if (allowedIds && !allowedIds.has(row.material_id)) return;
      if (scopeCourse && row.material_course !== scopeCourse) return;
      const prev = candidates.get(row.id);
      if (prev) {
        prev.score += score;
        prev.reasons.add(reason);
      } else {
        candidates.set(row.id, { row, score, reasons: new Set([reason]) });
      }
    };

    // 2. Direct concept-graph recall (guarantees cross-file / cross-language alias hits).
    for (const concept of matchedConcepts.values()) {
      for (const row of this.stmt.getChunksByConcept.all(concept.id)) {
        addCandidate(row, 3.0 * (row.concept_weight || 1.0), `概念:${concept.canonical_name}`);
      }
    }

    // 3. FTS5 BM25 recall with expanded query terms.
    const ftsTerms = new Set(terms);
    for (const concept of matchedConcepts.values()) {
      for (const t of extractQueryTerms(concept.canonical_name)) ftsTerms.add(t);
    }
    if (ftsTerms.size) {
      const matchExpr = [...ftsTerms].slice(0, 24).map(ftsQuote).join(' OR ');
      const rows = this.db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course,
               bm25(chunks_fts, 0.0, 0.0, 4.0, 1.0, 3.0) AS rank
        FROM chunks_fts
        JOIN chunks c ON c.id = chunks_fts.chunk_id
        JOIN materials m ON m.id = c.material_id
        WHERE chunks_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?
      `).all(matchExpr, cap * 5);

      for (const row of rows) {
        // bm25 returns negative values (more negative = better match).
        const score = Math.max(0.2, -Number(row.rank || 0));
        addCandidate(row, score, '全文检索');
      }
    }

    // 4. Chapter-intent boost & ambiguity detection across different materials.
    const chapterMaterials = new Map();
    if (chapterIntent !== null) {
      const allChunks = this.db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course
        FROM chunks c JOIN materials m ON m.id = c.material_id
      `).all();
      for (const row of allChunks) {
        if (allowedIds && !allowedIds.has(row.material_id)) continue;
        if (scopeCourse && row.material_course !== scopeCourse) continue;
        const headingNums = extractChapterNumbers(row.heading_path);
        const nameNums = extractChapterNumbers(row.material_name);
        if (headingNums.includes(chapterIntent) || nameNums.includes(chapterIntent)) {
          addCandidate(row, 4.5, `章号:第${chapterIntent}章`);
          if (!chapterMaterials.has(row.material_id)) {
            chapterMaterials.set(row.material_id, {
              materialId: row.material_id,
              materialName: row.material_name,
              headingPath: row.heading_path
            });
          }
        }
      }
    }

    // 5. Lightweight colloquial fallback rerank when recall is sparse.
    const qBigrams = charBigrams(cleanQuery);
    if (candidates.size < cap) {
      const pool = this.db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_course
        FROM chunks c JOIN materials m ON m.id = c.material_id
        LIMIT 800
      `).all();
      for (const row of pool) {
        if (allowedIds && !allowedIds.has(row.material_id)) continue;
        if (scopeCourse && row.material_course !== scopeCourse) continue;
        if (candidates.has(row.id)) continue;
        const sim = overlapScore(qBigrams, charBigrams(`${row.heading_path} ${row.text.slice(0, 800)}`));
        if (sim >= 0.14) {
          addCandidate(row, sim * 2.5, '语义相似兜底');
        }
      }
    }

    // Boost exact substring / bigram overlap on top of FTS score for precision.
    const lowerQuery = cleanQuery.toLowerCase();
    for (const entry of candidates.values()) {
      const hay = `${entry.row.heading_path} ${entry.row.text}`.toLowerCase();
      if (lowerQuery.length >= 2 && hay.includes(lowerQuery)) entry.score += 2.5;
      const sim = overlapScore(qBigrams, charBigrams(`${entry.row.heading_path} ${entry.row.text.slice(0, 800)}`));
      entry.score += sim * 1.5;
    }

    const sorted = [...candidates.values()]
      .sort((a, b) => b.score - a.score || a.row.chunk_index - b.row.chunk_index)
      .slice(0, cap);

    const results = sorted.map(({ row, score, reasons }) => ({
      chunkId: row.id,
      materialId: row.material_id,
      materialName: row.material_name,
      kind: row.material_kind,
      series: row.material_course,
      course: row.material_course,
      chunkIndex: row.chunk_index,
      headingPath: row.heading_path,
      snippet: row.text.replace(/\s+/g, ' ').slice(0, 260),
      text: row.text,
      locator: formatLocator(row),
      page: row.page,
      start: row.start_sec,
      end: row.end_sec,
      section: row.section_anchor,
      hasImage: Boolean(row.has_image),
      score: Number(score.toFixed(3)),
      reasons: [...reasons],
      concepts: this.stmt.getConceptsForChunk.all(row.id).map(c => c.canonical_name)
    }));

    const disambiguation = (chapterIntent !== null && chapterMaterials.size >= 2 && (!allowedIds || allowedIds.size > 1))
      ? {
          reason: `检测到多份资料均包含“第 ${chapterIntent} 章”，请指定目标资料或课程以缩小范围。`,
          chapter: chapterIntent,
          materials: [...chapterMaterials.values()]
        }
      : null;

    return {
      results,
      matchedConcepts: [...matchedConcepts.values()].map(c => c.canonical_name),
      disambiguation
    };
  }

  async migrateLegacyDirectory(directory, buildChunks) {
    let migrated = 0;
    for (const entry of await readdir(directory).catch(() => [])) {
      if (!/^[\da-f-]{36}$/.test(entry)) continue;
      if (this.stmt.getMaterial.get(entry)) continue;
      try {
        const raw = await readFile(join(directory, entry, 'meta.json'), 'utf8');
        const item = JSON.parse(raw);
        if (item?.id !== entry || !item.ext || !item.kind) continue;
        const built = buildChunks(item);
        this.saveMaterial({ ...item, outline: built.outline }, built.chunks);
        migrated++;
      } catch (e) {
        console.warn(`跳过无法迁移的旧资料目录 ${entry}（${e.code ?? e.message}）`);
      }
    }
    return migrated;
  }
}
